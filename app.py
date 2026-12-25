#!/usr/bin/env python3
"""Microscope Lab desktop app: starts the server, opens the browser, shows a small status window.

This is what the downloadable app runs. `python3 app.py` works too.
"""
import json
import os
import subprocess
import sys
import threading
import tkinter as tk
import urllib.request
import webbrowser

import linux_wifi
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
    wifi_row = tk.Frame(frame)
    wifi_msg = tk.Label(wifi_row, text="", justify="left", wraplength=320, fg="#555")
    wifi_btn = tk.Button(wifi_row, text="Join microscope and keep home WiFi")
    wifi_btn.pack(anchor="w")
    wifi_msg.pack(anchor="w", pady=(4, 0))
    busy = threading.Event()

    def join_wifi():
        busy.set()
        wifi_btn.config(state="disabled")
        wifi_msg.config(text="Connecting… (asks for your password)")

        def work():
            msg = linux_wifi.connect()
            root.after(0, lambda: (wifi_msg.config(text=msg), wifi_btn.config(state="normal"), busy.clear()))
        threading.Thread(target=work, daemon=True).start()

    wifi_btn.config(command=join_wifi)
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
        show_wifi = linux_wifi.available() and (busy.is_set() or not server.scope.connected)
        if show_wifi and not wifi_row.winfo_manager():
            wifi_row.pack(anchor="w", pady=(0, 10), before=buttons)
        elif not show_wifi and wifi_row.winfo_manager():
            wifi_row.pack_forget()
        root.after(1000, refresh)

    refresh()
    root.protocol("WM_DELETE_WINDOW", root.destroy)
    try:
        root.mainloop()
    finally:
        server.shutdown(httpd)


if __name__ == "__main__":
    main()
