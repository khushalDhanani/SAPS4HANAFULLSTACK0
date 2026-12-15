# Docker deployment

The Docker deployment reuses the CAP application and existing integration
clients without changing the BTP MTA, BTP approuter configuration, or BTP
service bindings. The `dev` profile is deliberately local-only; `qa` and `prod`
retain XSUAA and external HANA/HDI.

## Local development profile

The local profile uses the repository's `NODE_ENV=test` configuration: mocked
CAP auth, a local development login, and in-memory SQLite. Data is discarded on
restart. It does not mount BTP bindings or the RFC SDK, and its CAP container
does not join the SAP egress network. The router and CAP API are published only
through the loopback-bound local approuter; this profile must not be used for
shared or deployed environments.

Create a separate local login secret file. Do not pass the project `.env` into
the container because it may contain SAP credentials:

```sh
umask 077
printf 'LOCAL_AUTH_SECRET=%s\nLOCAL_DEV_PASSWORD=%s\nAPP_USER_ROLES=%s\n' \
  "$(openssl rand -hex 32)" \
  "$(openssl rand -hex 24)" \
  '{"LOCALDEV":["Viewer","PurchasingManager","SalesManager","WarehouseManager"]}' > .env.docker.local
```

The generated password is the local login password for `LOCALDEV`; it is not an
SAP password. The local password is never accepted for a user who holds Admin
(`khushal`), so the administration screens are not reachable in this isolated profile. The JWT signing secret stays in that ignored host file and is
never baked into the image or printed by the startup code. Start the local app:

```sh
docker compose --env-file .env.example --profile dev up --build
```

Set `PLATFORM`, `ROUTER_PLATFORM`, and `ROUTER_PORT` in a separate non-secret Compose env file as
needed. In local development (`dev` profile), `approuter-dev` defaults to the host's native
architecture (e.g. `linux/arm64` on Apple Silicon) so it runs natively without emulation. Open
`http://127.0.0.1:5000` and log in with username `LOCALDEV` and the generated local password.

## QA and production profiles

### Opt-in SAP-connected local development

The default local profile cannot load real SAP dashboard data. To enable OData
and RFC reads, set `S4_DESTINATION_URL`, `S4_USERNAME`, `S4_PASSWORD`, `S4_CLIENT`,
and the verified `S4_RFC_SYSNR` in
the ignored `.env.docker.local`, and place the approved SAP CA bundle (PEM) at
`certs/ca-bundle.pem`. Compose mounts `./certs` read-only at `/run/certs`, and
`compose.sap-dev.yaml` sets `CUSTOM_CA_CERT_FILE=/run/certs/ca-bundle.pem`, so
the file must exist before the connected profile starts. Set `RFC_SDK_HOST_PATH` to your existing
Linux x86-64 SDK directory (including `include/` and `lib/`). Use `PLATFORM=linux/amd64`
for the packaged node-rfc 3.3.1 Linux prebuilt binary. macOS dylib libraries are not compatible.
Do not disable TLS verification.

Use the explicit override for all commands against this connected local stack:

```sh
docker compose --env-file .env.example -f compose.yaml -f compose.sap-dev.yaml --profile dev up --build -d --force-recreate cap-dev approuter-dev
```

Recreation reloads the environment file and clears the local in-memory database.
This override adds SAP egress and a read-only CA mount; local authentication,
loopback-only browser access, and the test database remain unchanged. The
existing server bootstrap replaces test service URLs with the configured SAP
destination. This is local development only, not QA/production deployment.
The SDK stays on the host and is mounted read-only, never copied into the image.
The override retains the lockfile-pinned node-rfc prebuilt during npm installation;
its SDK load test is deferred to the startup guard, which checks architecture,
module loading and required RFC settings. Other npm install scripts still run.
The offline profile remains SDK-free. Connecting to
SAP does not authorize any business write; live writes require a specific go.

### Deployed profiles

For QA or production, obtain protected `xsuaa.json`, `destination.json`, and
`hana.json` binding files as described in [`secrets/README.md`](../../secrets/README.md).
Do not put binding files in source control. Place the licensed RFC SDK at the
read-only mount path when RFC is required, and optionally install the approved
CA bundle as `certs/ca-bundle.pem`. Then start only the matching profile, for
example:

```sh
docker compose --env-file .env --profile qa up --build -d
# or --profile prod for the separately approved production target
```

The production approuter is published only on
`127.0.0.1:${ROUTER_PORT:-5000}`. Put the approved TLS-terminating reverse
proxy in front of it for remote access. CAP is not published on a host port.
The `application` network is internal; QA/production CAP also joins
`sap-egress` to reach external HANA and SAP endpoints. Docker networking does
not create a VPN or private route; host routing and egress controls must provide
those paths.

After the intended non-production SAP target, bindings, network, and RFC SDK
have been confirmed, the existing RFC preflight can be run with the runtime
binding loader. This is a **READ-ONLY** SAP T000 check and still requires the
repository's explicit live-tool gate and user authorization for the target:

```sh
docker compose exec -e ALLOW_LIVE_SAP_TOOLS=1 cap \
  node tools/docker/runtime.js node tools/rfc-preflight.js --allow-live-sap
```

## Architecture and RFC SDK

`PLATFORM` defaults to `linux/amd64` and is used as the Compose target and
Docker build argument. To select ARM64, set `PLATFORM=linux/arm64` in `.env`
before building. The container checks that Node and
`/usr/sap/nwrfcsdk/lib/libsapnwrfc.so` match the selected architecture and
attempts to load `node-rfc` before CAP starts. Missing SDK files, ELF
architecture mismatches, and native module load errors fail startup without
printing credentials.

The licensed SAP NW RFC SDK is deliberately not copied into either image. Mount
the host SDK read-only at `/usr/sap/nwrfcsdk`; `.env.example` provides
`RFC_SDK_HOST_PATH` for the source directory. Compose creates the host directory
if it is missing, so the container can start its preflight and report a clear
missing-library error rather than failing before container startup. Replace that
empty directory with the licensed SDK. Use an SDK supported for the selected
Linux architecture and verify that the host's network can reach SAP. The image
build does not prove SDK or SAP connectivity.

## Bindings and CA certificates

The entrypoint reads individual, read-only binding files from `/run/secrets`,
validates their service labels, and builds `VCAP_SERVICES` for the existing CAP,
Cloud SDK, and XSUAA consumers. CAP requires `xsuaa`, `destination`, and `hana`;
the approuter requires `xsuaa`. Missing or malformed files stop startup with a
service-specific message. File values are never logged.

Custom CA material is optional. Mount `certs/ca-bundle.pem` read-only under
`/run/certs`; the entrypoint sets `NODE_EXTRA_CA_CERTS` only when the file is
present. An explicitly configured `CUSTOM_CA_CERT_FILE` must exist.

## Container safety and limits of verification

Both images use exact Node base-image tags, run as the unprivileged `node` user,
drop Linux capabilities, use a read-only root filesystem with a small `/tmp`,
and define health checks. The production approuter's `localDir` route serves
the built Fiori application; its API routes require XSUAA and forward the token
to CAP. In contrast, the `dev` profile uses a separate router config with auth
disabled and must remain loopback-only. Its mock/test roles are for local
development, not an authorization or production-security validation. A
successful image build or health check does not verify XSUAA login, role
enforcement, HANA persistence, SAP TLS, or RFC connectivity.

## Standalone stack (`docker-compose.yml`) and its TLS proxy

`docker-compose.yml` is the self-hosted production stack (ADR-0005, 2026-12-11). It always runs
`NODE_ENV=production` with the CAP profile `selfhosted` (`CDS_ENV=selfhosted`); `.env` cannot change either.
The profile signs users in with their SAP user and password (session cookie), keeps the database in SQLite under
`/home/node/data`, takes roles from the app database, and keeps every production check on: it refuses
`ENABLE_DEV_TOKEN_ISSUER`, mocked users and the other development flags. Development runs only through
`docker-compose.dev.yml`. It speaks plain HTTP, so it is published on `127.0.0.1` only and must never
be bound to a network interface. Remote users reach it through the `proxy` service:

1. Set `SERVER_NAME` in `.env` to the host name on the certificate.
2. Place `certs/server.crt` (certificate and chain) and `certs/server.key` on the host.
3. Start both services, naming the file because `compose.yaml` otherwise takes precedence:

```sh
docker compose -f docker-compose.yml --profile tls up -d --build
```

4. Allow only the HTTPS port (default 443) through the host firewall.

The app sends a Content Security Policy (`srv/common/contentSecurityPolicy.js`): report-only by default, so
violations are only logged (`[csp] - CSP violation` in `docker compose logs backend`). After a period of normal use
with no such lines, set `CSP_ENFORCE=true` in `.env` and recreate the backend to enforce it.
The proxy adds HSTS and basic security headers and forwards the client address;
`TRUST_PROXY_HOPS` defaults to 1 in this file so the failed sign-in limit counts it.
Sign-in stays the SAP password login, with no single sign-on, until the corporate IdP step (roadmap M5). The BTP
`qa`/`prod` profiles above are frozen (ADR-0005) and are not a supported production target.

### Sign-in passwords in memory

This stack checks each user's own SAP password at sign-in and keeps it for the session
(8 hours at most, 1 hour idle) in the server process's memory, encrypted with AES-256-GCM. The key is in the same
process, so the encryption protects the password from being read out of logs, files or an accidental dump of the
session table, not from someone who can read the process's memory (audit F-09, 2026-12-09). Nothing is written to
disk and a restart signs everybody out. What limits the exposure: the container runs as the unprivileged `node`
user with all capabilities dropped and `no-new-privileges`, and `docker-compose.yml` disables core dumps
(`ulimits.core: 0`), so a crash leaves no memory image on the host. Keep access to the Docker daemon and to the host
account that owns it (`docker` group, root) to the administrators; anyone with it can read the process's memory.
The sign-in action is refused only on BTP (`NODE_ENV=production` without the `selfhosted` profile, srv/auth-service.js).
Sessions stay in memory on purpose (decision 2026-12-11): no SAP password is ever written to disk or to a backup.

### Database directory (`./data`)

The stack keeps its SQLite database in `./data/db.sqlite` on the host, mounted at `/home/node/data`
(`CDS_REQUIRES_DB_CREDENTIALS_URL` points the application there). An earlier version mounted only the
file `./db.sqlite`. CAP runs SQLite in WAL mode, so writes first go to `db.sqlite-wal`; with a single-file
mount that file lived inside the container, where `docker compose up --force-recreate`, `down` or an image
update discards it, and where the host `backup.sh` could not see it (audit S-5, 2026-12-09). A directory
mount keeps the database, `-wal` and `-shm` together on the host.

First start, before `docker compose up`: Docker would otherwise create `data` owned by root, and the
container user (uid 1000) could not write to it (the server then stops at start with a message that names the
directory and this command).

```sh
mkdir -p data && chown 1000:1000 data && chmod 700 data
```

Moving an existing server from the single-file mount (`/opt/sap` is the path `backup.sh` uses; the old
`db.sqlite` is left where it is; for going back see "Updating the stack on the server" below):

```sh
cd /opt/sap
docker compose -f docker-compose.yml stop backend          # a clean stop checkpoints and removes the WAL
mkdir -p data && chown 1000:1000 data && chmod 700 data
cp -p db.sqlite data/db.sqlite
# Writes that were never checkpointed stayed in the old container: bring them next to the copy (fails if there are none).
docker compose -f docker-compose.yml cp backend:/home/node/app/db.sqlite-wal data/db.sqlite-wal || true
sqlite3 data/db.sqlite "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA integrity_check;"   # last line must be: ok
chown 1000:1000 data/db.sqlite*
# a snapshot with the stranded writes included (the old db.sqlite does not have them):
mkdir -p backups && cp -p data/db.sqlite backups/db-before-data-dir.sqlite && chmod 600 backups/db-before-data-dir.sqlite
# now update the repository files (docker-compose.yml, Dockerfile, backup.sh), then:
docker compose -f docker-compose.yml --profile tls up -d --build
ls -l data/                                                 # db.sqlite, and -wal/-shm while the app runs
```

A new, empty `data/` needs no deployment step: when the database file has no table at all, the server deploys the
CDS schema once at start (`srv/common/sqliteFirstDeploy.js`; the image has no `cds` command). A database that has any
table is never redeployed, because `cds deploy` drops and recreates tables. A table that a release adds (a new
entity, for example `saps4hana_tx_TransactionAttempt`) is created at start; existing tables and their rows are not
changed. When a release changes the columns of an existing table, the release notes give the additive migration, and
the authorization tables are upgraded automatically (`sqliteSchemaBootstrap.js`).

After a week of good backups, remove the old `db.sqlite*` files from the project root. `backup.sh` now
reads `data/db.sqlite` and stops with an error if it is missing; test a backup with the restore drill below. Keep `data/` on a local disk of the Linux
server: SQLite's WAL mode needs every process that opens the database (the container and the host
`sqlite3`) on the same machine and does not work over NFS or SMB.

### Backups and restore drill

`backup.sh` (run as root from cron, for example daily) writes two files per run into `backups/`, both encrypted with
[age](https://age-encryption.org) to a public key (decision 2026-12-11):

- `db-<date>.sqlite.age`: an online SQLite backup of `data/db.sqlite`, checked with `PRAGMA integrity_check` first;
- `config-<date>.tgz.age`: `.env` (holds the SAP connection password), `certs/` (holds the TLS key),
  `docker-compose.yml` and the Caddyfile.

The server holds only the public key, so it can write backups but cannot read them: a break-in on the server does
not expose old backups. Files older than 14 days are deleted. Backups stay on the server's disk; copying them to
another machine is up to IT (they are safe to copy, being encrypted).

One-time setup, with the private key created **off the server** (an admin workstation) and kept there, plus a
second copy in a safe place. Without it no backup can be restored:

```sh
age-keygen -o backup-key.txt          # on the admin workstation; prints the public key "age1..."
# on the server, as root:
apt install age sqlite3
echo 'age1...' > /opt/sap/backup-recipients.txt   # the public key only
/opt/sap/backup.sh && ls -l /opt/sap/backups
```

`BACKUP_ROOT` (default `/opt/sap`) and `BACKUP_AGE_RECIPIENTS` (default `backup-recipients.txt` there) change the
paths. Backups written by an earlier `backup.sh` (`db-*.sqlite`, `config-*.tgz`) are not encrypted: delete them
once the first encrypted backups exist.

Restore drill, at least once after setup and then regularly, on the admin workstation (never decrypt on the server):

```sh
age -d -i backup-key.txt -o restored.sqlite db-<date>.sqlite.age
sqlite3 restored.sqlite "PRAGMA integrity_check"      # must print: ok
age -d -i backup-key.txt config-<date>.tgz.age | tar tzf -
```

To restore on the server: stop the backend, move the current `data/db.sqlite`, `data/db.sqlite-wal` and
`data/db.sqlite-shm` aside (a leftover `-wal` file would be applied to the restored database), copy the decrypted
database to `data/db.sqlite` (owned by 1000:1000, mode 600) and start it again; restore `.env` and `certs/` from the config archive only if they were lost.

### Updating the stack on the server

Next update of SAPSERVER: use [`sapserver-update-checklist.md`](sapserver-update-checklist.md) together with these steps.

Steps for a server that already runs this stack, in this order. The first update after audit S-5 also moves the
database into `./data` (step 4); later updates skip that step.

1. Put the new version of the repository on the server, the way you usually do (git pull of the merged branch, or a
   copy). Do not restart anything yet.
2. Check `.env` against `.env.docker.example`. These must hold, and none of the values is printed by this command,
   which lists only variable names the example has and your `.env` lacks (active or commented):

   ```sh
   cd /opt/sap
   comm -23 <(grep -oE '^#? ?[A-Z][A-Z0-9_]+=' .env.docker.example | tr -d '# =' | sort -u) \
            <(grep -oE '^#? ?[A-Z][A-Z0-9_]+=' .env | tr -d '# =' | sort -u)
   ```

   - `ENABLE_DEV_TOKEN_ISSUER` is removed or commented out: production refuses to start with it. A `NODE_ENV` line has
     no effect any more (the stack always runs `NODE_ENV=production` with `CDS_ENV=selfhosted`).
   - `S4_DESTINATION_URL` starts with `https://` (the server refuses plain http except to loopback).
   - `LOCAL_AUTH_SECRET`, if set, is your own random value of 32 bytes or more (it is optional).
   - Optional: `LOGIN_MAX_FAILURES_PER_USER_TOTAL`, set below SAP's `login/fails_to_user_lock` (audit S-3).
3. Take a backup in the layout the server still has. `backup.sh` of the new version reads `data/db.sqlite`, which
   does not exist yet on the first update, so stop the backend and copy the files by hand:

   ```sh
   docker compose -f docker-compose.yml stop backend
   mkdir -p backups && cp -p db.sqlite backups/db-before-update.sqlite && chmod 600 backups/db-before-update.sqlite
   cp -p .env backups/env-before-update && chmod 600 backups/env-before-update
   ```
4. First update only: move the database into `./data` with the commands under "Database directory" above (they
   continue from the stopped backend).
5. Build and start, then recreate the proxy:

   ```sh
   docker compose -f docker-compose.yml --profile tls up -d --build
   docker run --rm -e SERVER_NAME="$(grep -E '^SERVER_NAME=' .env | cut -d= -f2-)" \
     -v "$PWD/docker/proxy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/certs:/run/certs:ro" \
     caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile     # last line: Valid configuration
   docker compose -f docker-compose.yml --profile tls up -d --force-recreate --no-deps proxy
   ```

   The proxy mounts `docker/proxy/Caddyfile` as a single file. A `git pull` or copy replaces that file, but the
   running proxy keeps the old one, and `up -d` does not recreate the proxy because its own settings did not change.
   Without the recreate the proxy keeps serving the old configuration (on the 2026-12-09 update it still answered
   `/health` with 200). Recreating it interrupts HTTPS for a few seconds.
6. Check:

   ```sh
   docker compose -f docker-compose.yml ps                       # backend: healthy
   curl -fsS http://127.0.0.1:4004/health/ready                  # {"status":"UP"}
   docker compose -f docker-compose.yml logs --tail 80 backend   # none of: "no such table", "cannot be written", "refused"
   ls -l data/                                                   # db.sqlite, -wal and -shm while the app runs
   SN=$(grep -E '^SERVER_NAME=' .env | cut -d= -f2-)
   curl -sk -o /dev/null -w '%{http_code}\n' --resolve "$SN:443:127.0.0.1" "https://$SN/health"   # 404
   ```

   From another machine, `https://<SERVER_NAME>/health` must answer 404 (the proxy hides it on purpose), and a sign-in
   with a real SAP user must work. `/health/ready` also answers 503 when the database has no schema, which
   `/health` (the container's own check) does not notice.
7. Going back (the old `db.sqlite` in the project root lacks everything written since step 5, so carry it over):

   ```sh
   docker compose -f docker-compose.yml stop backend
   sqlite3 data/db.sqlite "PRAGMA wal_checkpoint(TRUNCATE);"
   cp -p data/db.sqlite db.sqlite              # the old mount needs this file to exist, or Docker creates a directory
   # restore the previous docker-compose.yml, Dockerfile, backup.sh, docker/proxy/Caddyfile and .env
   # (backups/env-before-update), then:
   docker compose -f docker-compose.yml --profile tls up -d --build
   docker compose -f docker-compose.yml --profile tls up -d --force-recreate --no-deps proxy
   ```

   The new `CatalogueSeedLedger` table stays in the database; the previous version ignores it.

Steps 1 to 6 were run once on the self-hosted server on 2026-12-09, including the first-update move into `./data`;
the proxy recreate in step 5 was added after that run showed it was missing. Step 7 has not been run. Run the steps
with someone watching, and keep the backups until a week of normal use has passed.
