# Docker deployment

Production is the self-hosted Docker stack (`docker-compose.yml`) with PostgreSQL 18
([ADR-0005](../decisions/ADR-0005-self-hosted-production.md)).

## RFC SDK and CA certificate

`PLATFORM` defaults to `linux/amd64`, the only platform with a packaged node-rfc build (`INSTALL_RFC_PREBUILD=true`).
The licensed SAP NW RFC SDK is never copied into the image. Mount the host directory read-only with `RFC_SDK_HOST_PATH`
(default `./nwrfcsdk`, holding `lib/libsapnwrfc.so`). While it is empty the server starts, RFC-based functions answer
503 and `/health/dependencies` shows `rfcSdk` as `DOWN`. See [`rfc-production-readiness.md`](rfc-production-readiness.md).

Place the CA certificate bundle (PEM) of SAP at `certs/ca-bundle.pem`; `docker-compose.yml` mounts `./certs` at
`/run/certs` and points `NODE_EXTRA_CA_CERTS` to it. Do not switch certificate checks off.

## Standalone stack (`docker-compose.yml`) and its TLS proxy

`docker-compose.yml` is the self-hosted production stack (ADR-0005, 2026-12-11). It always runs
`NODE_ENV=production` with the CAP profile `selfhosted` (`CDS_ENV=selfhosted`); `.env` cannot change either.
The profile signs users in with their SAP user and password (session cookie), keeps its data in PostgreSQL
(service `postgres`), takes roles from the app database, and keeps every production check on: it refuses
`ENABLE_DEV_TOKEN_ISSUER`, mocked users and the other development flags. Development runs only through
`docker-compose.dev.yml`. It speaks plain HTTP, so it is published on `127.0.0.1` only and must never
be bound to a network interface. Remote users reach it through the `proxy` service:

1. Set `SERVER_NAME` in `.env` to the host name on the certificate.
   Set `POSTGRES_PASSWORD` there too (`openssl rand -hex 24`); the stack does not start without it.
2. Place `certs/server.crt` (certificate and chain) and `certs/server.key` on the host.
3. Start both services:

```sh
docker compose -f docker-compose.yml --profile tls up -d --build
```

4. Allow only the HTTPS port (default 443) through the host firewall.

The app sends a Content Security Policy (`srv/common/contentSecurityPolicy.js`): report-only by default, so
violations are only logged (`[csp] - CSP violation` in `docker compose logs backend`). After a period of normal use
with no such lines, set `CSP_ENFORCE=true` in `.env` and recreate the backend to enforce it.
The proxy adds HSTS and basic security headers and forwards the client address;
`TRUST_PROXY_HOPS` defaults to 1 in this file so the failed sign-in limit counts it.
Sign-in stays the SAP password login, with no single sign-on, until the corporate IdP step (roadmap M5).

### Sign-in passwords in memory

This stack checks each user's own SAP password at sign-in and keeps it for the session
(8 hours at most, 1 hour idle; `SESSION_MAX_HOURS` and `SESSION_IDLE_MINUTES` change these) in the server process's
memory, encrypted with AES-256-GCM. The key is in the same
process, so the encryption protects the password from being read out of logs, files or an accidental dump of the
session table, not from someone who can read the process's memory (audit F-09, 2026-12-09). The password is never
written to disk; after a restart users stay signed in but enter it again (below). What limits the exposure: the container runs as the unprivileged `node`
user with all capabilities dropped and `no-new-privileges`, and `docker-compose.yml` disables core dumps
(`ulimits.core: 0`), so a crash leaves no memory image on the host. Keep access to the Docker daemon and to the host
account that owns it (`docker` group, root) to the administrators; anyone with it can read the process's memory.
Sessions stay in memory on purpose (decision 2026-12-11): no SAP password is ever written to disk or to a backup.

A restart no longer signs users out (2026-12-19, `docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md`
Phase 1). Each session is also saved in PostgreSQL (table `saps4hana_auth_AppSession`) **without** the SAP password and
without the session id (only its SHA-256). After a restart or deployment the user is still signed in. The first action
that needs SAP opens a dialog asking for the SAP password again; a list that failed is read again once it is given.
The password check counts toward the failed sign-in limits like a sign-in. The release that brings this in signs everybody
out one last time. Logout, the SAP lock and expiry sync, and the idle and absolute limits delete the saved session.

Sign-in fails closed (2026-12-21). While PostgreSQL cannot read or save the failed sign-in counters, or cannot save the
new session, sign-in and the SAP password dialog answer "Sign-in is temporarily unavailable. Please try again in a few
minutes." When the counters are the problem, no password is sent to SAP. The reason is in the backend log (`auth`).
Sign-in works again on the first attempt after the database is back; no restart is needed.

Sign-out always clears the cookie and the session in memory. When the saved session cannot be deleted, the server answers
503 and the login page shows an error. The old cookie does not sign in again, and the server retries the delete every
minute; only if the server restarts first does the saved row stay until the idle or absolute limit ends it.
A PostgreSQL that accepts connections but does not answer counts as down after 5 seconds.

### Database

The stack keeps its data in PostgreSQL 18: service `postgres`, container `saps4hana-postgres`, volume `postgres-data`. It is
published on `127.0.0.1` only. `docker compose down` keeps the volume; **`down -v` deletes the data**. The app creates and
upgrades the schema at start; see [`postgresql.md`](postgresql.md).

### Backups and restore drill

`backup.sh` (run as root from cron, for example daily) writes two files per run into `backups/`, both encrypted with
[age](https://age-encryption.org) to a public key (decision 2026-12-11):

- `db-<date>.dump.age`: a consistent `pg_dump` of the running database, checked to be readable and to hold the app's tables;
- `config-<date>.tgz.age`: `.env` (holds the SAP connection password), `certs/` (holds the TLS key),
  `docker-compose.yml` and the Caddyfile.

The server holds only the public key, so it can write backups but cannot read them: a break-in on the server does
not expose old backups. Backup files (`*.age`) older than 14 days are deleted; other files in `backups/` are kept.

**Backup policy, targets & alerting (H5):**
- **Owner:** Repository Owner + IT / Server Admin (shared).
- **Recovery targets:** **RPO 24 hours** (daily backup), **RTO 2 hours**.
- **Off-server copy:** IT copies `/opt/sap/backups/*.age` off-server daily (they are safe to copy, being encrypted with `age`).
- **Failure alerting:** Run `backup.sh` and `healthcheck.sh` from cron through `tools/docker/run-with-alert.sh`, so any non-zero exit or output, such as an alert line (`APP DOWN`, `DISK OVER 80%`, `BACKUP DIR UNREADABLE`, or `BACKUP STALE OR MISSING` when no `db-*.dump.age` is newer than 26 hours), sends an email to `LOCK_NOTIFY_TO` with the SMTP settings in `.env`:
  one when a problem starts or changes, one a day while it lasts, one when it ends. It cannot report that the whole server is down.

  ```cron
  0 2 * * * /opt/sap/tools/docker/run-with-alert.sh backup /opt/sap/backup.sh >> /opt/sap/backups/backup.log 2>&1
  */5 * * * * /opt/sap/tools/docker/run-with-alert.sh health /opt/sap/healthcheck.sh >> /opt/sap/backups/health.log 2>&1
  ```

One-time setup, with the private key created **off the server** (an admin workstation) and kept there, plus a
second copy in a safe place. Without it no backup can be restored:

```sh
age-keygen -o backup-key.txt          # on the admin workstation; prints the public key "age1..."
# on the server, as root:
apt install age
echo 'age1...' > /opt/sap/backup-recipients.txt   # the public key only
/opt/sap/backup.sh && ls -l /opt/sap/backups
```

`BACKUP_ROOT` (default `/opt/sap`) and `BACKUP_AGE_RECIPIENTS` (default `backup-recipients.txt` there) change the
paths.

Restore drill, at least once after setup and then regularly, on the admin workstation (never decrypt on the server):

```sh
age -d -i backup-key.txt -o restored.dump db-<date>.dump.age
docker run -d --name restore-drill -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=saps4hana postgres:18 && sleep 10
docker exec -i restore-drill pg_restore -U saps4hana -d saps4hana --exit-on-error < restored.dump && echo restored
docker exec restore-drill psql -U saps4hana -c 'select count(*) from saps4hana_authorization_userrole'   # not 0
docker rm -fv restore-drill && rm restored.dump
age -d -i backup-key.txt config-<date>.tgz.age | tar tzf -
```

To restore on the server, put the decrypted dump there for as long as it is needed and load it into an empty database. The
current one is kept under another name:

```sh
docker compose -f docker-compose.yml stop backend
docker exec saps4hana-postgres psql -U saps4hana -d postgres -c 'ALTER DATABASE saps4hana RENAME TO saps4hana_before_restore'
docker exec saps4hana-postgres createdb -U saps4hana saps4hana
docker exec -i saps4hana-postgres pg_restore -U saps4hana -d saps4hana --exit-on-error < restored.dump
docker compose -f docker-compose.yml start backend && rm restored.dump
```

Restore `.env` and `certs/` from the config archive only if they were lost.

### Updating the stack on the server

Steps for `sapserver`, in this order:

1. Put the new version of the repository on the server, the way you usually do (git pull of the merged branch, or a
   copy). Do not restart anything yet.
2. Check `.env` against `.env.docker.example`. These must hold, and none of the values is printed by this command,
   which lists only variable names the example has and your `.env` lacks (active or commented):

   ```sh
   cd /opt/sap
   comm -23 <(grep -oE '^#? ?[A-Z][A-Z0-9_]+=' .env.docker.example | tr -d '# =' | sort -u) \
            <(grep -oE '^#? ?[A-Z][A-Z0-9_]+=' .env | tr -d '# =' | sort -u)
   ```

   - Lines for `NODE_ENV`, `ENABLE_DEV_TOKEN_ISSUER` and `LOCAL_AUTH_SECRET` have no effect: `docker-compose.yml` always sets
     production, off and empty.
   - `S4_DESTINATION_URL` starts with `https://` (the server refuses plain http except to loopback).
   - `APP_USER_ROLE_SOURCE` and `CAP_SCOPE_ROW_MODE` are unset (or `database` and `enforce`): with another value the
     server refuses to start.
   - `ROLE_MAP_PATH` is not read any more since 2026-12-26: a custom role map is named with `APP_ROLE_MAP_FILE`.
   - Optional: `LOGIN_MAX_FAILURES_PER_USER_TOTAL`, set below SAP's `login/fails_to_user_lock` (audit S-3).
3. Take a backup: run `backup.sh`, and copy `.env` to `backups/env-before-update` (mode 600).
4. Keep the running image for going back: `docker tag saps4hana-fullstack:latest saps4hana-fullstack:before-update`.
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
   docker compose -f docker-compose.yml logs --tail 80 backend   # none of: "does not exist", "refused"
   SN=$(grep -E '^SERVER_NAME=' .env | cut -d= -f2-)
   curl -sk -o /dev/null -w '%{http_code}\n' --resolve "$SN:443:127.0.0.1" "https://$SN/health"   # 404
   ```

   From another machine, `https://<SERVER_NAME>/health` must answer 404 (the proxy hides it on purpose), and a sign-in
   with a real SAP user must work. `/health/ready` also answers 503 when the database has no schema, which
   `/health` (the container's own check) does not notice.
7. Going back: check out the previous commit, restore `.env`, then start the previous image. Added tables and columns
   and longer texts stay in the database; see "Rules for schema changes" in [`postgresql.md`](postgresql.md):

   ```sh
   docker tag saps4hana-fullstack:before-update saps4hana-fullstack:latest
   docker compose -f docker-compose.yml --profile tls up -d --no-build --force-recreate
   ```

Keep the backup from step 3 until normal use is verified.

### Branch flow

`stable` → `development` → `main`. Dependabot branches → `development`.

- `main` is production: a merge that changes runtime files starts the deployment, which waits for the owner's approval. Only `development` is merged into it; the CI check
  `Build, Test & Validate` fails any other pull request into `main`.
- All changes are made in `stable`, a permanent branch created from `development`. Its pull requests go into
  `development`.
- Every commit, push, merge and branch deletion below needs the owner's approval (`AGENTS.md`, "Approval gates").
- Use merge commits, not squash. Never force-push, never commit directly to `main` or `development`.
- After each merge into `main`, `development` is one merge commit behind. GitHub can show the next release as behind
  while its checks run; on 2026-12-29 it could be merged normally once they had passed. `development` cannot be updated
  directly, only by pull request. Before new work, bring `stable` up to date: merge `origin/development` and `origin/main` into it.
- Dependabot opens security updates against `main`. Change their base branch to `development`, then close and reopen
  the pull request to run the checks again.
- Never delete `main`, `development` or `stable`. Delete any other branch once its pull request is merged, never one
  with unmerged work.

### Before you deploy

A deployment restarts the backend (and recreates the proxy). For about a minute the app answers with the
"Updating, back in a minute" page; afterwards users are still signed in, but the first action that needs SAP asks
for their SAP password again. Before every deployment to production, on the server or through GitHub:

1. Announce it to the users: when, about how long, and that they will be asked for their SAP password once.
2. Choose a quiet time, outside shift changes and month-end closing.
3. Make sure no one is in the middle of a posting: an SAP write that is running when the backend stops may get no
   answer in the app. Check it in SAP before repeating it.

### Automated CI/CD deployment (`deploy-sapserver`)

Pull requests into `development` and `main` and pushes to `main` run the CI gates (`ci`, `docker-image`, `browser-e2e-sap-free`), unless an earlier passing run from this repository already left a marker for the exact file tree (`tested` / `mark-tested`, valid for 1 day). Manual runs (`workflow_dispatch`) always test. A merge into `development` starts no run of its own: its pull request was up to date and tested. `ci` waits for the `jest-shard` jobs and `checks`, and fails when a shard result is missing or a test file did not run exactly once; `browser-e2e-sap-free` waits for the three `e2e-shard` groups. A push to `main` starts a deployment when it changes a runtime file: the `deploy-scope` job runs `tools/docker/deployScope.js` (what the Dockerfile copies, what `docker-compose.yml` mounts, and the build inputs). A merge of docs, tests or `WORKSTATUS.md` alone does not deploy; when the changed files cannot be listed, it does. No deployment runs before all gates pass (or `ui5-build` and `docker-image` are skipped because `tested` matched a passed tree) and `sapserver-production` is approved (Settings > Environments > Required reviewers; the workflow file cannot set this).

To deploy, the repository owner does this:

1. Merge the release into `main`. When it changes runtime files, GitHub asks for the approval after the gates pass.
2. Follow "Before you deploy". The deployment itself runs `backup.sh` first; when the backup fails, it stops and the running app stays as it is.
3. In the run open **Review deployments** and approve `sapserver-production`. To deploy later, leave it waiting; do not merge into `main` meanwhile, because newer runs wait behind it and can replace each other.

**Manual start**, for a release that was rejected, failed or missed: `deploy-scope` compares only with the previous `main`, so a later merge does not catch up on it. In GitHub open Actions > CI Pipeline > Run workflow, choose the branch `main`, tick `deploy_to_sapserver` and start it, then approve as above. It deploys the newest state of `main`. Other users, other branches and a run without the tick do not deploy.

**Private repository:** GitHub offers the approval there only on the Enterprise plan. A push to `main` therefore does not deploy while the repository is private; the manual start by the owner still works, without a second approval.

Then the `deploy-sapserver` job in `.github/workflows/ci.yml` runs on the self-hosted `sapserver` runner (`~/actions-runner`) and executes `tools/docker/deploy-sapserver.sh` against `/opt/sap` (making a backup, fast-forwarding to the tested `main` SHA, rebuilding `backend`, verifying `/health/ready` and HTTPS `/health`, and rolling back Git + image on failure).

**CI run times.** The number of shards stands only in the matrix of `jest-shard` in `ci.yml`. `node tools/ci/ci-timings.js <run id>...` needs a signed-in `gh`, only reads from GitHub, and shows the whole time, queue, installation and run time per job, machine time and billed minutes. Use at least three runs per version: equal runs differ by up to 25 percent. Start a new run instead of a re-run, because a re-run can delete the results of the first attempt.

To keep runs short, `ci.yml` does this:

- `tested` looks for a non-expired `ci-passed-<tree-sha>` artifact from this repository and skips the test, build, Docker, and E2E jobs when the file tree already passed; any changed file, missing marker, GitHub API error, or `workflow_dispatch` runs everything. `mark-tested` writes the marker only after a full passing run (retention 1 day, so the dependency audit stays fresh). The branch-flow check in `ci` still runs even when tests are skipped.
- `jest-shard`, `checks` and `e2e-shard` load the image `postgres:18` in the background while they install the packages.
- `ci` installs only the coverage packages of `tools/ci/package.json`. After a change of the root lockfile, `test/unit/tools/checkCoverage.test.js` fails when the versions differ. Then set the same versions in `tools/ci/package.json` and run `npm install --package-lock-only` in `tools/ci`. The list of test files comes from the `checks` job.
- `jest-shard` keeps Jest's compiled files in the GitHub cache, one entry per shard. Pushes to `main` and manual runs save it; pull requests only read it. To start without it, delete the `jest-` entries under Actions > Caches.
- The browser jobs load only the headless Chromium.
