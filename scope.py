"""WTM-W1 WiFi microscope driver (standard library only).

Protocol (same family as czietz/wifimicroscope):
  - Microscope is at 192.168.29.1 on its own open WiFi (WTM-W1-xxxxxxx).
  - Commands are 7-byte UDP packets "JHCMD" + 2 bytes, sent to port 20000.
      10 00, 20 00  = init     d0 01 = start / keep-alive     d0 02 = stop
  - Video arrives as UDP on local port 10900, one JPEG (1280x720) split over
    many packets. 8-byte header per packet:
      [0..1] frame number (little endian)  [2] packets in frame  [3] packet index
    Packet 0 carries 16 extra bytes before the JPEG data.
"""
import socket
import threading
import time

SCOPE_ADDR = ("192.168.29.1", 20000)
DATA_PORT = 10900


class Microscope(threading.Thread):
    """Background thread that keeps the newest complete JPEG frame in `latest`.

    Readers call wait_frame(last_id) to block until a newer frame arrives.
    """

    def __init__(self, on_frame=None):
        super().__init__(daemon=True, name="microscope")
        self.on_frame = on_frame
        self.running = True
        self.latest: bytes | None = None
        self.frame_id = 0
        self.last_frame_time = 0.0
        self.fps = 0.0
        self._cond = threading.Condition()
        self.cmd = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.data = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.data.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
        self.data.bind(("", DATA_PORT))
        self.data.settimeout(0.1)

    @property
    def connected(self) -> bool:
        return time.time() - self.last_frame_time < 3

    def _send(self, b: bytes):
        try:
            self.cmd.sendto(b"JHCMD" + b, SCOPE_ADDR)
        except OSError:
            pass  # network not up (microscope off / WiFi not joined); retry later

    def _start_stream(self):
        for c in (b"\x10\x00", b"\x20\x00", b"\xd0\x01", b"\xd0\x01"):
            self._send(c)

    def wait_frame(self, last_id: int, timeout: float = 5.0):
        """Return (frame_id, jpeg) newer than last_id, or (last_id, None) on timeout."""
        with self._cond:
            self._cond.wait_for(lambda: self.frame_id != last_id, timeout)
            if self.frame_id == last_id:
                return last_id, None
            return self.frame_id, self.latest

    def stop(self):
        self.running = False

    def run(self):
        parts: dict[int, dict[int, bytes]] = {}
        last_hb = last_init = 0.0
        count, t0 = 0, time.time()
        while self.running:
            now = time.time()
            # (Re)start the stream when nothing is arriving, e.g. scope turned on later.
            if not self.connected and now - last_init > 2:
                self._start_stream()
                last_init = last_hb = now
            elif now - last_hb > 0.5:  # keep-alive, otherwise the stream stops
                self._send(b"\xd0\x01")
                last_hb = now
            if now - t0 >= 1:
                self.fps, count, t0 = count / (now - t0), 0, now
            try:
                d = self.data.recv(2048)
            except (socket.timeout, OSError):
                continue
            if len(d) <= 8:
                continue
            fn, total, idx = d[0] | d[1] << 8, d[2], d[3]
            p = parts.setdefault(fn, {})
            p[idx] = d[24:] if idx == 0 else d[8:]
            if len(p) == total:
                del parts[fn]
                jpg = b"".join(p[i] for i in range(total))
                if jpg[:2] == b"\xff\xd8":
                    count += 1
                    with self._cond:
                        self.latest = jpg
                        self.frame_id += 1
                        self.last_frame_time = time.time()
                        self._cond.notify_all()
                    if self.on_frame:
                        self.on_frame(jpg)
            if len(parts) > 4:  # drop stale half-frames (lost packets)
                for k in sorted(parts)[:-2]:
                    del parts[k]
        self._send(b"\xd0\x02")
