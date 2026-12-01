#!/bin/bash
ts=$(date '+%F %T')
curl -sf http://127.0.0.1:4004/health >/dev/null || echo "$ts APP DOWN"
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80 ] || echo "$ts DISK OVER 80%"
