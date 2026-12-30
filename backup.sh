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

mkdir -p backups
# The plain copy lives only in this directory, next to the backups (not /tmp), and is removed on exit.
tmp=$(mktemp -d "$PWD/backups/.tmp-XXXXXX")
trap 'rm -rf -- "${tmp:?}"' EXIT

# pg_dump takes a consistent snapshot while the app writes. cds_model is the schema record the app always creates.
docker exec saps4hana-postgres pg_dump -U saps4hana -Fc saps4hana > "$tmp/db.dump"
docker exec -i saps4hana-postgres pg_restore --list < "$tmp/db.dump" > "$tmp/contents"
grep -q 'TABLE DATA public cds_model' "$tmp/contents" || { echo "the database dump does not contain the application's tables" >&2; exit 1; }
age -R "$recipients" -o "backups/db-$d.dump.age" "$tmp/db.dump"
# docker/state (the active backend, tools/docker/stack.sh) exists only after the first start with it.
state=""
[ ! -d docker/state ] || state=docker/state
tar czf - .env certs docker-compose.yml docker/proxy ${state:+"$state"} | age -R "$recipients" -o "backups/config-$d.tgz.age"

# Only this run's files: a chmod on a file of another user fails and would stop the script before the cleanup.
chmod 600 "backups/db-$d.dump.age" "backups/config-$d.tgz.age"
find backups -maxdepth 1 -type f -name '*.age' -mtime +14 -delete
