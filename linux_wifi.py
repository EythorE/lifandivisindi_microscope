"""Linux only: join the microscope WiFi while staying on the home WiFi.

Adds a second virtual interface 'wlmicro' on the same WiFi card (asks for the
password with the desktop's normal password window via pkexec) and connects it
to the WTM-W1 network with NetworkManager. Nothing is installed: the interface
disappears at the next restart.
"""
import os
import shutil
import subprocess
import sys
import time

IFACE = "wlmicro"
PROFILE = "microscope"


def _run(*cmd, timeout=30):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def available():
    """True if this computer can do it (Linux with NetworkManager, iw and pkexec)."""
    return sys.platform.startswith("linux") and all(shutil.which(c) for c in ("iw", "nmcli", "pkexec"))


def active():
    """True if the second interface already exists."""
    return os.path.exists(f"/sys/class/net/{IFACE}")


def _wifi_card():
    out = _run("iw", "dev").stdout.split()
    names = [out[i + 1] for i, w in enumerate(out[:-1]) if w == "Interface"]
    names = [n for n in names if n != IFACE]
    return names[0] if names else None


def _second_mac(card):
    """The card's own address with the last digit changed, so the two interfaces differ."""
    mac = open(f"/sys/class/net/{card}/address").read().strip()
    return mac[:-1] + format((int(mac[-1], 16) + 2) % 16, "x")


def _find_microscope():
    for _ in range(8):
        _run("nmcli", "device", "wifi", "rescan", "ifname", IFACE)
        time.sleep(3)
        for ssid in _run("nmcli", "-t", "-f", "SSID", "device", "wifi", "list", "ifname", IFACE).stdout.splitlines():
            if ssid.startswith("WTM-"):
                return ssid
    return None


def connect():
    """Create the interface (if needed) and join the microscope. Returns a message for the user."""
    if not active():
        card = _wifi_card()
        if not card:
            return "No WiFi card found."
        iw, ip = shutil.which("iw"), shutil.which("ip") or "/usr/sbin/ip"
        mac = _second_mac(card)
        script = (f"{iw} dev {card} interface add {IFACE} type managed && "
                  f"{ip} link set {IFACE} address {mac} && {ip} link set {IFACE} up")
        r = _run("pkexec", "/bin/sh", "-c", script, timeout=120)
        if r.returncode in (126, 127):
            return "Cancelled."
        if r.returncode != 0 or not active():
            return "Your WiFi card can't join two networks at once. Join the WTM-W1 WiFi in the normal WiFi menu instead."
        time.sleep(2)  # let NetworkManager notice the new interface

    if _run("nmcli", "-t", "-f", "NAME", "connection", "show").stdout.splitlines().count(PROFILE) == 0:
        ssid = _find_microscope()
        if not ssid:
            return "Microscope WiFi not found. Is the microscope switched on?"
        _run("nmcli", "connection", "add", "type", "wifi", "con-name", PROFILE, "ifname", IFACE,
             "ssid", ssid, "ipv4.never-default", "yes", "ipv6.method", "disabled")
    r = _run("nmcli", "--wait", "30", "connection", "up", PROFILE, timeout=40)
    if r.returncode != 0:
        return "Could not join the microscope WiFi. Is the microscope switched on?"
    return "Connected to the microscope. Your home WiFi is still on."
