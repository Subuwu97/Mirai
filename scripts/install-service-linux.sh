#!/usr/bin/env bash
# Installs the Mirai suite as a systemd service that starts at boot and restarts if it crashes,
# plus a daily backup (npm run backup) at 03:30. Run from the project folder:
#
#   sudo ./scripts/install-service-linux.sh            install / update
#   sudo ./scripts/install-service-linux.sh --remove   uninstall
#   sudo ./scripts/install-service-linux.sh --no-backup   install without the daily backup
#
# Logs:    journalctl -u mirai -f
# Control: sudo systemctl restart mirai | stop | status
set -euo pipefail

SERVICE=mirai
UNIT="/etc/systemd/system/${SERVICE}.service"
BACKUP_UNIT="/etc/systemd/system/${SERVICE}-backup.service"
BACKUP_TIMER="/etc/systemd/system/${SERVICE}-backup.timer"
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
  systemctl disable --now "$SERVICE" "${SERVICE}-backup.timer" 2>/dev/null || true
  rm -f "$UNIT" "$BACKUP_UNIT" "$BACKUP_TIMER"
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

if [[ " $* " != *" --no-backup "* ]]; then
  cat > "$BACKUP_UNIT" <<EOF
[Unit]
Description=Mirai suite backup
After=${SERVICE}.service

[Service]
Type=oneshot
User=${RUN_USER}
WorkingDirectory=${ROOT}
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=${NODE_BIN} scripts/backup.mjs --quiet
Nice=10
IOSchedulingClass=idle
EOF
  cat > "$BACKUP_TIMER" <<EOF
[Unit]
Description=Daily Mirai suite backup

[Timer]
OnCalendar=*-*-* 03:30
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
else
  systemctl disable --now "${SERVICE}-backup.timer" 2>/dev/null || true
  rm -f "$BACKUP_UNIT" "$BACKUP_TIMER"
fi

systemctl daemon-reload
systemctl enable --now "$SERVICE"
if [[ -f "$BACKUP_TIMER" ]]; then systemctl enable --now "${SERVICE}-backup.timer"; fi

# HTTPS: setup writes ./Caddyfile when the suite has https:// URLs (npm run setup -- --domain example.com).
CADDY_MSG=""
if [[ -f "$ROOT/Caddyfile" ]]; then
  if command -v caddy >/dev/null && [[ -d /etc/caddy ]]; then
    MAIN=/etc/caddy/Caddyfile
    # A copy, because the caddy user usually can't read files inside a home folder. Re-run after setup changes URLs.
    install -m 644 "$ROOT/Caddyfile" /etc/caddy/mirai.caddy
    LINE="import /etc/caddy/mirai.caddy"
    if ! grep -qxF "$LINE" "$MAIN" 2>/dev/null; then
      # Replace the package's placeholder ":80" site, keep anything else that's already configured.
      if [[ -f "$MAIN" ]] && grep -q "^:80" "$MAIN" && ! grep -q "^import" "$MAIN"; then cp "$MAIN" "${MAIN}.before-mirai"; : > "$MAIN"; fi
      printf '%s\n' "# Mirai suite (managed by ${ROOT}/scripts/install-service-linux.sh)" "$LINE" >> "$MAIN"
    fi
    caddy validate --config "$MAIN" --adapter caddyfile >/dev/null && systemctl reload-or-restart caddy
    CADDY_MSG="  HTTPS:    Caddy serves the suite (/etc/caddy/mirai.caddy, copied from ${ROOT}/Caddyfile); certificates are automatic"
  else
    CADDY_MSG="  HTTPS:    install Caddy (sudo apt install caddy — see caddyserver.com/docs/install) and run this installer again"
  fi
fi
sleep 2
systemctl --no-pager --lines=0 status "$SERVICE" || true

echo
echo "Installed. The servers now start at boot."
echo "  Logs:     journalctl -u ${SERVICE} -f"
echo "  Restart:  sudo systemctl restart ${SERVICE}"
[[ -n "$CADDY_MSG" ]] && echo "$CADDY_MSG"
if [[ -f "$BACKUP_TIMER" ]]; then
  echo "  Backups:  daily at 03:30 into ${ROOT}/backups (change in backup.json) · run now: sudo systemctl start ${SERVICE}-backup"
  echo "            logs: journalctl -u ${SERVICE}-backup · to keep a copy off this machine, see README → Backups"
fi
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  echo
  echo "ufw is active. To open the ports, run (skip any you don't use):"
  [[ -f "$ROOT/Caddyfile" ]] && echo "  sudo ufw allow 80,443/tcp                # HTTPS through Caddy (then the 4000-4600 ports can stay closed)"
  echo "  sudo ufw allow 4000:4700/tcp           # web apps, WebDAV, CalDAV/CardDAV, Hikari (or only expose your reverse proxy's 80/443)"
  echo "  sudo ufw allow 40000:40100/udp         # Hikari's bigger calls (SFU; RTC_MIN_PORT-RTC_MAX_PORT in hikari/server/.env)"
  echo "  sudo ufw allow 40000:40100/tcp         # the same, for networks that block UDP"
  echo "  sudo ufw allow 1935/tcp                # RTMP for OBS"
  echo "  sudo ufw allow 25,465,587,993,143/tcp  # mail (or 2525,1465,2587,1993,1143 without --standard-ports)"
fi
