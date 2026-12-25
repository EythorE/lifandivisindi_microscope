#!/usr/bin/env python3
"""Microscope Lab: web server for the WTM-W1 WiFi microscope.

Run:   python3 server.py [--port 8080] [--host 0.0.0.0]
Open:  http://<this computer's IP>:8080  from any device on the home network.

Standard library only. Cannot run at the same time as microscope.py
(both need UDP port 10900).
"""
import argparse
import base64
import datetime
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

from scope import Microscope

ROOT = os.path.dirname(os.path.abspath(__file__))
if getattr(sys, "frozen", False):
    # Packaged app: the web files are bundled, saved files go in the user's Pictures folder.
    WEB_DIR = os.path.join(sys._MEIPASS, "web")
    _pics = os.path.join(os.path.expanduser("~"), "Pictures")
    USER_DIR = os.path.join(_pics if os.path.isdir(_pics) else os.path.expanduser("~"), "Microscope Lab")
else:
    WEB_DIR = os.path.join(ROOT, "web")
    USER_DIR = ROOT
CAPTURES = os.path.join(USER_DIR, "captures")
DATA_DIR = os.path.join(USER_DIR, "data")
CALIB_FILE = os.path.join(DATA_DIR, "calibrations.json")
SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+$")

scope: Microscope  # set in main()
data_lock = threading.Lock()


def stamp() -> str:
    return datetime.datetime.now().strftime("%Y%m%d-%H%M%S")


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def decode_data_url(s: str) -> bytes:
    if not s.startswith("data:image/jpeg;base64,"):
        raise ValueError("expected a JPEG data URL")
    return base64.b64decode(s.split(",", 1)[1])


# --------------------------------------------------------------------------
# Time-lapse
# --------------------------------------------------------------------------
class TimeLapse:
    def __init__(self):
        self.thread = None
        self.stop_evt = threading.Event()
        self.folder = None
        self.count = 0
        self.interval = 0.0
        self.max_frames = 0
        self.video = None  # "making" | file name | None

    @property
    def running(self):
        return self.thread is not None and self.thread.is_alive()

    def status(self):
        return {
            "running": self.running,
            "folder": os.path.basename(self.folder) if self.folder else None,
            "count": self.count,
            "interval": self.interval,
            "max_frames": self.max_frames,
            "video": self.video,
        }

    def start(self, interval: float, max_frames: int):
        if self.running:
            raise ValueError("a time-lapse is already running")
        self.interval = max(0.2, float(interval))
        self.max_frames = max(0, int(max_frames))
        self.folder = os.path.join(CAPTURES, f"timelapse-{stamp()}")
        os.makedirs(self.folder)
        self.count = 0
        self.video = None
        self.stop_evt.clear()
        self.thread = threading.Thread(target=self._run, daemon=True, name="timelapse")
        self.thread.start()

    def stop(self):
        self.stop_evt.set()

    def _run(self):
        next_t = time.time()
        while not self.stop_evt.is_set():
            if scope.latest and scope.connected:
                with open(os.path.join(self.folder, f"{self.count:05d}.jpg"), "wb") as f:
                    f.write(scope.latest)
                self.count += 1
                if self.max_frames and self.count >= self.max_frames:
                    break
            next_t += self.interval
            self.stop_evt.wait(max(0, next_t - time.time()))
        self._make_video()

    def _make_video(self):
        if self.count < 2 or not shutil.which("ffmpeg"):
            return
        self.video = "making"
        out = os.path.join(self.folder, "timelapse.mp4")
        r = subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-y", "-framerate", "12",
             "-i", os.path.join(self.folder, "%05d.jpg"),
             "-c:v", "libx264", "-pix_fmt", "yuv420p", out],
            capture_output=True)
        self.video = "timelapse.mp4" if r.returncode == 0 else None


timelapse = TimeLapse()


# --------------------------------------------------------------------------
# Gallery
# --------------------------------------------------------------------------
def gallery():
    items = []
    if not os.path.isdir(CAPTURES):
        return items
    for name in os.listdir(CAPTURES):
        path = os.path.join(CAPTURES, name)
        if name.endswith(".json") and name.startswith("snap-"):
            meta = load_json(path, {})
            base = name[:-5]
            items.append({
                "type": "snapshot", "id": base,
                "raw": f"/captures/{base}.jpg",
                "annotated": f"/captures/{base}-annotated.jpg"
                if os.path.exists(os.path.join(CAPTURES, base + "-annotated.jpg")) else None,
                "time": meta.get("time"), "note": meta.get("note", ""),
                "measurements": meta.get("measurements", []),
                "calibration": meta.get("calibration"),
            })
        elif name.startswith("timelapse-") and os.path.isdir(path):
            frames = sorted(f for f in os.listdir(path) if f.endswith(".jpg"))
            if not frames:
                continue
            items.append({
                "type": "timelapse", "id": name,
                "raw": f"/captures/{name}/{frames[-1]}",
                "frames": len(frames),
                "video": f"/captures/{name}/timelapse.mp4"
                if os.path.exists(os.path.join(path, "timelapse.mp4")) else None,
                "time": datetime.datetime.fromtimestamp(os.path.getmtime(path)).isoformat(timespec="seconds"),
            })
    items.sort(key=lambda i: i.get("time") or "", reverse=True)
    return items


def delete_item(item_id: str):
    if not SAFE_NAME.match(item_id):
        raise ValueError("bad id")
    if item_id.startswith("snap-"):
        for suffix in (".jpg", "-annotated.jpg", ".json"):
            p = os.path.join(CAPTURES, item_id + suffix)
            if os.path.exists(p):
                os.remove(p)
    elif item_id.startswith("timelapse-"):
        if timelapse.running and timelapse.folder and os.path.basename(timelapse.folder) == item_id:
            raise ValueError("stop the time-lapse first")
        shutil.rmtree(os.path.join(CAPTURES, item_id), ignore_errors=True)
    else:
        raise ValueError("bad id")


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "MicroscopeLab/1.0"

    def log_message(self, fmt, *args):  # keep the console quiet
        pass

    # ---- helpers ----
    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, msg, status=400):
        self.send_json({"error": msg}, status)

    def read_json(self, limit=20 << 20):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("request too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def send_file(self, path):
        if not os.path.isfile(path):
            return self.send_error_json("not found", 404)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile)

    def safe_join(self, base, rel):
        path = os.path.realpath(os.path.join(base, rel))
        if not path.startswith(os.path.realpath(base) + os.sep):
            return None
        return path

    # ---- routes ----
    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path in ("/", "/index.html"):
                return self.send_file(os.path.join(WEB_DIR, "index.html"))
            if path.startswith("/static/"):
                p = self.safe_join(WEB_DIR, path[len("/static/"):])
                return self.send_file(p) if p else self.send_error_json("not found", 404)
            if path.startswith("/captures/"):
                p = self.safe_join(CAPTURES, path[len("/captures/"):])
                return self.send_file(p) if p else self.send_error_json("not found", 404)
            if path == "/stream.mjpg":
                return self.stream()
            if path == "/frame.jpg":
                jpg = scope.latest
                if not jpg:
                    return self.send_error_json("no picture yet", 503)
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(jpg)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return self.wfile.write(jpg)
            if path == "/api/status":
                return self.send_json({
                    "connected": scope.connected, "fps": round(scope.fps, 1),
                    "timelapse": timelapse.status(),
                })
            if path == "/api/calibrations":
                with data_lock:
                    return self.send_json(load_json(CALIB_FILE, []))
            if path == "/api/gallery":
                return self.send_json(gallery())
            return self.send_error_json("not found", 404)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_PUT(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/calibrations":
                cal = self.read_json()
                if not isinstance(cal, list) or not all(
                        isinstance(c, dict) and isinstance(c.get("name"), str)
                        and isinstance(c.get("px_per_mm"), (int, float)) and c["px_per_mm"] > 0
                        for c in cal):
                    return self.send_error_json("expected a list of {name, px_per_mm}")
                cal = [{"name": c["name"][:60], "px_per_mm": float(c["px_per_mm"])} for c in cal]
                with data_lock:
                    save_json(CALIB_FILE, cal)
                return self.send_json(cal)
            return self.send_error_json("not found", 404)
        except ValueError as e:
            return self.send_error_json(str(e))

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/snapshot":
                body = self.read_json()
                base = f"snap-{stamp()}"
                n = 1
                while os.path.exists(os.path.join(CAPTURES, base + ".json")):
                    n += 1
                    base = f"snap-{stamp()}-{n}"
                raw = decode_data_url(body["raw"]) if body.get("raw") else scope.latest
                if not raw:
                    return self.send_error_json("no picture to save", 503)
                with open(os.path.join(CAPTURES, base + ".jpg"), "wb") as f:
                    f.write(raw)
                if body.get("annotated"):
                    with open(os.path.join(CAPTURES, base + "-annotated.jpg"), "wb") as f:
                        f.write(decode_data_url(body["annotated"]))
                save_json(os.path.join(CAPTURES, base + ".json"), {
                    "time": datetime.datetime.now().isoformat(timespec="seconds"),
                    "note": str(body.get("note", ""))[:2000],
                    "measurements": body.get("measurements", []),
                    "calibration": body.get("calibration"),
                })
                return self.send_json({"id": base})
            if path == "/api/timelapse/start":
                body = self.read_json()
                timelapse.start(body.get("interval", 5), body.get("max_frames", 0))
                return self.send_json(timelapse.status())
            if path == "/api/timelapse/stop":
                timelapse.stop()
                return self.send_json(timelapse.status())
            return self.send_error_json("not found", 404)
        except (ValueError, KeyError) as e:
            return self.send_error_json(str(e))

    def do_DELETE(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path.startswith("/api/gallery/"):
                delete_item(path[len("/api/gallery/"):])
                return self.send_json({"ok": True})
            return self.send_error_json("not found", 404)
        except ValueError as e:
            return self.send_error_json(str(e))

    def stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        last = -1
        while True:
            last, jpg = scope.wait_frame(last, timeout=5)
            if jpg is None:
                continue
            self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                             + str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n")


def lan_ips():
    """This computer's home-network IPv4 addresses (works on Windows, macOS and Linux)."""
    ips = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    try:  # the address used for the default route (no packet is actually sent)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith(("127.", "192.168.29.")))


def wifi_watchdog():
    """If no video for a while, ask NetworkManager to rejoin the microscope WiFi.

    Needs no root: the 'microscope' profile belongs to the logged-in user's NM.
    Harmless if the scope is just switched off (nmcli fails quietly)."""
    lost_since = None
    last_try = 0.0
    while True:
        time.sleep(5)
        if scope.connected:
            lost_since = None
            continue
        now = time.time()
        lost_since = lost_since or now
        if now - lost_since > 15 and now - last_try > 30:
            last_try = now
            try:
                subprocess.run(["nmcli", "--wait", "15", "connection", "up", "microscope"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
            except (OSError, subprocess.TimeoutExpired):
                pass


def start(host="0.0.0.0", port=8080):
    """Start the microscope reader and web server in background threads; returns the server."""
    global scope
    os.makedirs(CAPTURES, exist_ok=True)
    os.makedirs(DATA_DIR, exist_ok=True)
    httpd = ThreadingHTTPServer((host, port), Handler)  # fails first if the port is taken
    httpd.daemon_threads = True
    try:
        scope = Microscope()
    except OSError as e:
        httpd.server_close()
        raise OSError(f"Cannot open UDP port 10900 ({e}). Is Microscope Lab already running?") from e
    scope.start()
    threading.Thread(target=wifi_watchdog, daemon=True, name="wifi-watchdog").start()
    threading.Thread(target=httpd.serve_forever, daemon=True, name="http").start()
    return httpd


def shutdown(httpd):
    timelapse.stop()
    scope.stop()
    httpd.shutdown()
    scope.join(timeout=1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="0.0.0.0", help="address to listen on (default: all)")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    try:
        httpd = start(args.host, args.port)
    except OSError as e:
        raise SystemExit(str(e))
    print("Microscope Lab is running. Open one of:", flush=True)
    print(f"  http://localhost:{args.port}")
    for ip in lan_ips():
        print(f"  http://{ip}:{args.port}", flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
    finally:
        shutdown(httpd)


if __name__ == "__main__":
    main()
