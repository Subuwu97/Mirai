#!/usr/bin/env bash
# Installs Tsunami + Mirai Mail + Mirai Account as a systemd service that starts at boot
# and restarts if it crashes. Run from the project folder:
#
#   sudo ./scripts/install-service-linux.sh            install / update
#   sudo ./scripts/install-service-linux.sh --remove   uninstall
#
# Logs:    journalctl -u mirai -f
# Control: sudo systemctl restart mirai | stop | status
set -euo pipefail

SERVICE=mirai
UNIT="/etc/systemd/system/${SERVICE}.service"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Please run with sudo:  sudo $0 $*" >&2
  exit 1
fi

# Earlier versions installed the service as "hyrain" or "minami"; replace them.
for old in hyrain minami; do
  if [[ -f "/etc/systemd/system/${old}.service" ]]; then
    systemctl disable --now "$old" 2>/dev/null || true
    rm -f "/etc/systemd/system/${old}.service"
  fi
done

if [[ "${1:-}" == "--remove" ]]; then
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl daemon-reload
  echo "Removed the ${SERVICE} service. Your data folders were not touched."
  exit 0
fi

# Run as the user who owns the project (not root).
RUN_USER="${SUDO_USER:-$(stat -c '%U' "$ROOT")}"
if [[ "$RUN_USER" == "root" ]]; then
  echo "Warning: the service will run as root. Consider moving the project to a normal user's folder." >&2
fi

NODE_BIN="$(sudo -u "$RUN_USER" bash -lc 'command -v node' || true)"
NPM_BIN="$(sudo -u "$RUN_USER" bash -lc 'command -v npm' || true)"
if [[ -z "$NODE_BIN" || -z "$NPM_BIN" ]]; then
  echo "Couldn't find node/npm for user ${RUN_USER}. Install Node.js 20.19+ first." >&2
  exit 1
fi
if ! sudo -u "$RUN_USER" bash -lc 'command -v ffmpeg' >/dev/null; then
  echo "Warning: ffmpeg not found on PATH (needed for video). Install it with: sudo apt install ffmpeg" >&2
fi

if [[ ! -f "$ROOT/accounts/.env" ]]; then
  echo "Run setup first:  npm run setup   (as ${RUN_USER}, in ${ROOT})" >&2
  exit 1
fi

cat > "$UNIT" <<EOF
[Unit]
Description=Mirai suite (Account, Tsunami, Mail, Minami Cloud, Photos, Calendar, Contacts)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${ROOT}
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
ExecStart=${NPM_BIN} start
Restart=always
RestartSec=5
# Lets the mail server use ports 25, 143, 465, 587 and 993 without running as root.
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now "$SERVICE"
sleep 2
systemctl --no-pager --lines=0 status "$SERVICE" || true

echo
echo "Installed. The servers now start at boot."
echo "  Logs:     journalctl -u ${SERVICE} -f"
echo "  Restart:  sudo systemctl restart ${SERVICE}"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  echo
  echo "ufw is active. To open the ports, run (skip any you don't use):"
  echo "  sudo ufw allow 4000:4600/tcp           # web apps, WebDAV, CalDAV/CardDAV (or only expose your reverse proxy's 80/443)"
  echo "  sudo ufw allow 1935/tcp                # RTMP for OBS"
  echo "  sudo ufw allow 25,465,587,993,143/tcp  # mail (or 2525,1465,2587,1993,1143 without --standard-ports)"
fi
