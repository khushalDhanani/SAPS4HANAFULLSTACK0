#!/bin/bash
# Encrypted backup of the self-hosted stack (decision 2026-12-11): the database and the configuration (.env with the SAP
# connection password, certs/ with the TLS key) are encrypted with age to the public key(s) in BACKUP_AGE_RECIPIENTS.
# The server can write backups but not read them: restoring needs the private key, kept off the server
# (docs/deployment/docker.md, "Backups and restore drill").
set -euo pipefail
umask 077
cd "${BACKUP_ROOT:-/opt/sap}"
recipients=${BACKUP_AGE_RECIPIENTS:-$PWD/backup-recipients.txt}
d=$(date +%F-%H%M)

command -v age >/dev/null || { echo "age is not installed (apt install age)" >&2; exit 1; }
[ -s "$recipients" ] || { echo "$recipients is missing or empty: put the backup public key (age1...) there" >&2; exit 1; }
# data/ is the directory docker-compose.yml mounts into the container (audit S-5). sqlite3 would create and back up an
# empty database if the file were missing, so stop instead.
[ -f data/db.sqlite ] || { echo "data/db.sqlite not found: see docs/deployment/docker.md (Database directory)" >&2; exit 1; }

mkdir -p backups
# The plain copy lives only in this directory, next to the backups (not /tmp), and is removed on exit.
tmp=$(mktemp -d "$PWD/backups/.tmp-XXXXXX")
trap 'rm -rf -- "${tmp:?}"' EXIT

# .backup is SQLite's online backup: consistent while the app writes (WAL mode).
sqlite3 data/db.sqlite ".backup '$tmp/db.sqlite'"
[ "$(sqlite3 "$tmp/db.sqlite" 'PRAGMA integrity_check')" = ok ] || { echo "backup copy failed the integrity check" >&2; exit 1; }
age -R "$recipients" -o "backups/db-$d.sqlite.age" "$tmp/db.sqlite"
tar czf - .env certs docker-compose.yml docker/proxy/Caddyfile | age -R "$recipients" -o "backups/config-$d.tgz.age"

chmod 600 backups/*
find backups -maxdepth 1 -type f -mtime +14 -delete
