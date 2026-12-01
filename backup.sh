#!/bin/bash
set -euo pipefail
cd /opt/sap
d=$(date +%F-%H%M)
mkdir -p backups
sqlite3 db.sqlite ".backup 'backups/db-$d.sqlite'"
tar czf backups/config-$d.tgz .env certs docker-compose.yml docker/proxy/Caddyfile
chmod 600 backups/*
find backups -type f -mtime +14 -delete
