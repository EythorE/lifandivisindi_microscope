#!/usr/bin/env python3
"""Desktop live viewer for the WTM-W1 WiFi microscope (protocol: see scope.py).
Cannot run at the same time as server.py (both use UDP port 10900).

Keys:  s / space = snapshot   r = start/stop recording   q / Esc = quit
"""
import datetime
import os
import queue
import shutil
import subprocess
import time
import tkinter as tk
from io import BytesIO

from PIL import Image, ImageTk

from scope import Microscope

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "captures")


class Receiver(Microscope):
    """Microscope driver that also pushes each frame onto a small queue for the GUI."""

    def __init__(self, frames: queue.Queue):
        def push(jpg):
            if frames.full():
                try:
                    frames.get_nowait()
                except queue.Empty:
                    pass
            frames.put(jpg)
        super().__init__(on_frame=push)


class Viewer:
    def __init__(self):
        os.makedirs(OUT_DIR, exist_ok=True)
        self.frames: queue.Queue = queue.Queue(maxsize=2)
        self.rx = Receiver(self.frames)
        self.last_jpg = None
        self.rec = None  # ffmpeg process while recording

        self.root = tk.Tk()
        self.root.title("WTM-W1 microscope")
        self.label = tk.Label(self.root, bg="black")
        self.label.pack(fill="both", expand=True)
        bar = tk.Frame(self.root)
        bar.pack(fill="x")
        tk.Button(bar, text="📷 Snapshot (s)", command=self.snapshot).pack(side="left")
        self.rec_btn = tk.Button(bar, text="⏺ Record (r)", command=self.toggle_record)
        self.rec_btn.pack(side="left")
        self.status = tk.Label(bar, anchor="w")
        self.status.pack(side="left", fill="x", expand=True, padx=8)
        self.root.bind("<s>", lambda e: self.snapshot())
        self.root.bind("<space>", lambda e: self.snapshot())
        self.root.bind("<r>", lambda e: self.toggle_record())
        self.root.bind("<q>", lambda e: self.close())
        self.root.bind("<Escape>", lambda e: self.close())
        self.root.protocol("WM_DELETE_WINDOW", self.close)
        self.root.geometry("1280x760")
        self.msg, self.msg_until = "", 0.0

    def flash(self, text):
        self.msg, self.msg_until = text, time.time() + 3

    def stamp(self):
        return datetime.datetime.now().strftime("%Y%m%d-%H%M%S")

    def snapshot(self):
        if self.last_jpg:
            path = os.path.join(OUT_DIR, f"snap-{self.stamp()}.jpg")
            with open(path, "wb") as f:
                f.write(self.last_jpg)
            self.flash(f"Saved {path}")

    def toggle_record(self):
        if self.rec:
            self.rec.stdin.close()
            self.rec.wait()
            self.rec = None
            self.rec_btn.config(text="⏺ Record (r)")
            self.flash(f"Saved {self.rec_path}")
            return
        if not shutil.which("ffmpeg"):
            self.flash("ffmpeg not found, cannot record")
            return
        self.rec_path = os.path.join(OUT_DIR, f"video-{self.stamp()}.mp4")
        self.rec = subprocess.Popen(
            ["ffmpeg", "-loglevel", "error", "-f", "mjpeg", "-use_wallclock_as_timestamps", "1",
             "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-fps_mode", "vfr", self.rec_path],
            stdin=subprocess.PIPE)
        self.rec_btn.config(text="⏹ Stop (r)")

    def tick(self):
        jpg = None
        while True:
            try:
                jpg = self.frames.get_nowait()
            except queue.Empty:
                break
        if jpg:
            self.last_jpg = jpg
            if self.rec:
                try:
                    self.rec.stdin.write(jpg)
                except BrokenPipeError:
                    self.rec = None
            try:
                img = Image.open(BytesIO(jpg))
                w, h = max(self.label.winfo_width(), 2), max(self.label.winfo_height(), 2)
                img.thumbnail((w, h))
                self.photo = ImageTk.PhotoImage(img)
                self.label.config(image=self.photo)
            except Exception:
                pass
        text = self.msg if time.time() < self.msg_until else (
            f"{self.rx.fps:4.1f} fps" if self.last_jpg else "Waiting for microscope… (is the WTM-W1 WiFi connected?)")
        if self.rec:
            text = "● REC  " + text
        self.status.config(text=text)
        self.root.after(15, self.tick)

    def close(self):
        if self.rec:
            self.toggle_record()
        self.rx.stop()
        self.rx.join(timeout=1)
        self.root.destroy()

    def run(self):
        self.rx.start()
        self.tick()
        self.root.mainloop()


if __name__ == "__main__":
    Viewer().run()
