#!/bin/bash
ts=$(date '+%F %T')
curl -sf http://127.0.0.1:4004/health >/dev/null || echo "$ts APP DOWN"
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80 ] || echo "$ts DISK OVER 80%"

backup_dir="${BACKUP_ROOT:-/opt/sap}/backups"
if [ ! -r "$backup_dir" ]; then
  echo "$ts BACKUP DIR UNREADABLE"
elif ! find "$backup_dir" -maxdepth 1 -name 'db-*.dump.age' -mmin -1560 2>/dev/null | grep -q .; then
  echo "$ts BACKUP STALE OR MISSING"
fi
