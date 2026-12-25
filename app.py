#!/usr/bin/env python3
"""Microscope Lab desktop app: starts the server, opens the browser, shows a small status window.

This is what the downloadable app runs. `python3 app.py` works too.
"""
import json
import os
import subprocess
import sys
import tkinter as tk
import urllib.request
import webbrowser

import server

PORTS = range(8080, 8090)


def running_elsewhere(port):
    """True if Microscope Lab already answers on this port (e.g. the app was opened twice)."""
    try:
        with urllib.request.urlopen(f"http://localhost:{port}/api/status", timeout=1) as r:
            return "connected" in json.load(r)
    except (OSError, ValueError):
        return False


def open_folder(path):
    os.makedirs(path, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(path)
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


def error_window(msg):
    root = tk.Tk()
    root.title("Microscope Lab")
    tk.Label(root, text=msg, wraplength=360, justify="left", padx=20, pady=20).pack()
    tk.Button(root, text="OK", width=10, command=root.destroy).pack(pady=(0, 16))
    root.mainloop()


def main():
    for port in PORTS:
        if running_elsewhere(port):
            webbrowser.open(f"http://localhost:{port}")
            return
    httpd = err = None
    for port in PORTS:
        try:
            httpd = server.start("0.0.0.0", port)
            break
        except OSError as e:
            err = e
            if "10900" in str(e):
                break
    if httpd is None:
        return error_window(f"Microscope Lab could not start.\n\n{err}")

    url = f"http://localhost:{port}"
    webbrowser.open(url)

    root = tk.Tk()
    root.title("Microscope Lab")
    root.resizable(False, False)
    frame = tk.Frame(root, padx=20, pady=16)
    frame.pack()
    tk.Label(frame, text="Microscope Lab is running", font=("TkDefaultFont", 13, "bold")).pack(anchor="w")
    status = tk.Label(frame, text="", justify="left", wraplength=320)
    status.pack(anchor="w", pady=(6, 4))
    others = [f"http://{ip}:{port}" for ip in server.lan_ips()]
    if others:
        tk.Label(frame, text="Other devices at home can open:\n" + "\n".join(others),
                 justify="left", fg="#555").pack(anchor="w", pady=(0, 10))
    buttons = tk.Frame(frame)
    buttons.pack(fill="x", pady=(6, 0))
    tk.Button(buttons, text="Open microscope", command=lambda: webbrowser.open(url)).pack(side="left")
    tk.Button(buttons, text="Saved pictures", command=lambda: open_folder(server.CAPTURES)).pack(side="left", padx=6)
    tk.Button(buttons, text="Quit", command=root.destroy).pack(side="right")

    def refresh():
        if server.scope.connected:
            status.config(text=f"● Microscope connected ({server.scope.fps:.0f} pictures/s)", fg="#1a7f37")
        else:
            status.config(text="● Microscope not found.\nSwitch it on and join this computer to the "
                               "WiFi named WTM-W1-… (no password).", fg="#b35900")
        root.after(1000, refresh)

    refresh()
    root.protocol("WM_DELETE_WINDOW", root.destroy)
    try:
        root.mainloop()
    finally:
        server.shutdown(httpd)


if __name__ == "__main__":
    main()
