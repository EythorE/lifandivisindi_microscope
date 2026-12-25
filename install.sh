#!/usr/bin/env bash
# One-time setup so Microscope Lab starts by itself.
#   ./install.sh            (asks for your password once, for the WiFi part)
#   ./install.sh --remove   (undo)
#
# Installs:
#  1. microscope-wifi.service (system): creates the second WiFi interface
#     'wlmicro' at boot, so the laptop can join the microscope and home WiFi together.
#  2. microscope-lab.service (your user): runs server.py whenever you are logged in,
#     restarting it if it ever stops.
# The NetworkManager profile 'microscope' auto-joins the scope's WiFi when it is on.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
DIR=$PWD
# Your WiFi card (first one found) and a separate MAC address for the second interface.
# Override if needed:  PHY_IF=wlan0 ./install.sh
PHY_IF=${PHY_IF:-$(iw dev | awk '/Interface/ && $2 != "wlmicro" {print $2; exit}')}
[[ -n $PHY_IF ]] || { echo "No WiFi card found (is 'iw' installed?)"; exit 1; }
REAL_MAC=$(cat /sys/class/net/$PHY_IF/address)
MAC=${MAC:-${REAL_MAC%?}$(printf %x $(( (0x${REAL_MAC: -1} + 2) % 16 )))}
USER_UNIT=$HOME/.config/systemd/user/microscope-lab.service

if [[ ${1:-} == --remove ]]; then
  systemctl --user disable --now microscope-lab.service 2>/dev/null || true
  rm -f "$USER_UNIT"; systemctl --user daemon-reload
  sudo systemctl disable --now microscope-wifi.service 2>/dev/null || true
  sudo rm -f /etc/systemd/system/microscope-wifi.service; sudo systemctl daemon-reload
  echo "Removed."; exit 0
fi

echo "== 1/2 WiFi interface at boot (needs your password)"
sudo tee /etc/systemd/system/microscope-wifi.service >/dev/null <<EOF
[Unit]
Description=Second WiFi interface (wlmicro) for the WTM-W1 microscope
After=sys-subsystem-net-devices-$PHY_IF.device
Requires=sys-subsystem-net-devices-$PHY_IF.device
Before=NetworkManager.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'ip link show wlmicro >/dev/null 2>&1 || iw dev $PHY_IF interface add wlmicro type managed; ip link set wlmicro address $MAC; ip link set wlmicro up'

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now microscope-wifi.service

echo "== 2/2 Microscope Lab server at login"
mkdir -p "$(dirname "$USER_UNIT")"
cat >"$USER_UNIT" <<EOF
[Unit]
Description=Microscope Lab web server

[Service]
WorkingDirectory=$DIR
ExecStart=/usr/bin/python3 $DIR/server.py
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now microscope-lab.service
if ! nmcli -t -f NAME connection show | grep -qx microscope; then
  echo "== Looking for the microscope WiFi (switch the microscope on)"
  SSID=""
  for _ in 1 2 3 4 5 6; do
    SSID=$(nmcli -t -f SSID device wifi list --rescan yes ifname wlmicro 2>/dev/null | grep -m1 '^WTM-' || true)
    [[ -n $SSID ]] && break; sleep 5
  done
  if [[ -n $SSID ]]; then
    nmcli connection add type wifi con-name microscope ifname wlmicro ssid "$SSID" \
      ipv4.never-default yes ipv6.method disabled >/dev/null
    echo "   found $SSID"
  else
    echo "   not found. Switch the microscope on and run ./install.sh again."
  fi
fi
nmcli connection modify microscope connection.autoconnect yes connection.autoconnect-retries 0 2>/dev/null || true

echo
echo "Done. Microscope Lab: http://localhost:8080 (and your LAN IP, port 8080)."
echo "Just switch the microscope on; it connects by itself."
echo "Logs:  journalctl --user -u microscope-lab -f"
