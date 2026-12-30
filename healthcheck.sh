#!/bin/bash
ts=$(date '+%F %T')
# One of the two backends runs (tools/docker/stack.sh); about 2 minutes cover a restart by hand.
up=""
for _ in $(seq 1 13); do
  for port in 4004 4005; do curl -sf --max-time 10 "http://127.0.0.1:$port/health" >/dev/null && up=1; done
  [ -n "$up" ] && break
  sleep 10
done
[ -n "$up" ] || echo "$ts APP DOWN"
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80 ] || echo "$ts DISK OVER 80%"

backup_dir="${BACKUP_ROOT:-/opt/sap}/backups"
if [ ! -r "$backup_dir" ]; then
  echo "$ts BACKUP DIR UNREADABLE"
elif ! find "$backup_dir" -maxdepth 1 -name 'db-*.dump.age' -mmin -1560 2>/dev/null | grep -q .; then
  echo "$ts BACKUP STALE OR MISSING"
fi
