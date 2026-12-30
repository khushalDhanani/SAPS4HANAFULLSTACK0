#!/bin/bash
ts=$(date '+%F %T')
root="${BACKUP_ROOT:-/opt/sap}"
setting() { sed -nE "s/^$1=//p" "$root/.env" 2>/dev/null | tail -1 | tr -d "\r\"'"; }

# The page users open, through the proxy: it can be down while the backend runs (server reboot of 2026-12-30). The proxy
# answers /health itself with 404. Without SERVER_NAME there is no proxy (tools/docker/stack.sh). -k: only whether it answers.
https_up() {
  local port
  [ -n "$(setting SERVER_NAME)" ] || return 0
  port=$(setting HTTPS_PORT)
  curl -skf -o /dev/null --max-time 10 "https://127.0.0.1:${port:-443}/fiori-app/webapp/index.html"
}

# One of the two backends runs (tools/docker/stack.sh); about 2 minutes cover a restart by hand.
for _ in $(seq 1 13); do
  down="APP DOWN"
  for port in 4004 4005; do curl -sf --max-time 10 "http://127.0.0.1:$port/health" >/dev/null && down=""; done
  [ -n "$down" ] || https_up || down="HTTPS DOWN"
  [ -n "$down" ] || break
  sleep 10
done
[ -z "$down" ] || echo "$ts $down"
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80 ] || echo "$ts DISK OVER 80%"

backup_dir="$root/backups"
if [ ! -r "$backup_dir" ]; then
  echo "$ts BACKUP DIR UNREADABLE"
elif ! find "$backup_dir" -maxdepth 1 -name 'db-*.dump.age' -mmin -1560 2>/dev/null | grep -q .; then
  echo "$ts BACKUP STALE OR MISSING"
fi
