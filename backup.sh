#!/bin/bash
set -euo pipefail
cd /opt/sap
d=$(date +%F-%H%M)
mkdir -p backups
# data/ is the directory docker-compose.yml mounts into the container (audit S-5). sqlite3 would create and back up an
# empty database if the file were missing, so stop instead.
[ -f data/db.sqlite ] || { echo "data/db.sqlite not found: see docs/deployment/docker.md (Database directory)" >&2; exit 1; }
sqlite3 data/db.sqlite ".backup 'backups/db-$d.sqlite'"
tar czf backups/config-$d.tgz .env certs docker-compose.yml docker/proxy/Caddyfile
chmod 600 backups/*
find backups -type f -mtime +14 -delete
