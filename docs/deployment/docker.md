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
3. Start the stack, as the user that owns the folder (the same one the deployment runs as):

```sh
tools/docker/stack.sh start
```

4. Allow only the HTTPS port (default 443) through the host firewall.

The app sends a Content Security Policy (`srv/common/contentSecurityPolicy.js`): report-only by default, so
violations are only logged (`[csp] - CSP violation` in `docker logs "$(tools/docker/stack.sh container)"`). After a period of normal use
with no such lines, set `CSP_ENFORCE=true` in `.env` and run `tools/docker/stack.sh start` to enforce it.
The proxy adds HSTS and basic security headers and forwards the client address;
`TRUST_PROXY_HOPS` defaults to 1 in this file so the failed sign-in limit counts it.
Sign-in stays the SAP password login, with no single sign-on, until the corporate IdP step (roadmap M5).

### Two backend places

`docker-compose.yml` has the backend twice with the same settings: `backend` (port 4004) and `backend-2` (port 4005). One
runs. A deployment starts the new version in the other place, points the proxy to it and then stops the old one, so users
notice nothing ([ADR-0009](../decisions/ADR-0009-deployment-without-interruption.md)). Which one is active changes with every deployment, so use `tools/docker/stack.sh` instead of
`docker compose up`:

| Command | Effect |
| --- | --- |
| `stack.sh start` | starts what is not running; also applies a changed `.env`, which restarts the backend (about 15 s without the app) |
| `stack.sh stop` | stops everything, the data stays |
| `stack.sh status` | active place, its release, the previous release, all containers |
| `stack.sh back` | runs the previous release again, without an outage |
| `stack.sh container` | name of the active container, for `docker exec` and `docker logs` |

`docker/state/` holds the active place, the releases (`<commit>-<time>`, also the image tag) and the line that tells Caddy
where to go. It is not in Git; `backup.sh` saves it. Do not edit it. Only one deployment or
`stack.sh start`, `stop` or `back` runs at a time; a second one stops with an error. The address `/version` answers with the commit and the
release of the backend that users reach. To apply a changed `.env` without an outage, start the deployment by hand (below).

### Sign-in passwords in memory

This stack checks each user's own SAP password at sign-in and keeps it for the session
(8 hours at most, 1 hour idle; `SESSION_MAX_HOURS` and `SESSION_IDLE_MINUTES` change these) in the server process's
memory, encrypted with AES-256-GCM. The key is in the same
process, so the encryption protects the password from being read out of logs, files or an accidental dump of the
session table, not from someone who can read the process's memory (audit F-09, 2026-12-09). The password is never
written to disk; after a restart users stay signed in, and enter it again unless the session store is set up (below). What limits the exposure: the container runs as the unprivileged `node`
user with all capabilities dropped and `no-new-privileges`, and `docker-compose.yml` disables core dumps
(`ulimits.core: 0`), so a crash leaves no memory image on the host. Keep access to the Docker daemon and to the host
account that owns it (`docker` group, root) to the administrators; anyone with it can read the process's memory.
The passwords stay in memory on purpose (decision 2026-12-11): no SAP password is ever written to disk or to a backup.

A restart no longer signs users out (2026-12-19, `docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md`
Phase 1). Each session is also saved in PostgreSQL (table `saps4hana_auth_AppSession`) **without** the SAP password and
without the session id (only its SHA-256). After a restart or deployment the user is still signed in. The first action
that needs SAP opens a dialog asking for the SAP password again, unless the session store (next section) has it; a list
that failed is read again once it is given.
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

### Session store: no password question after a deployment

Optional. The service `session-store` (Valkey, `docker-compose.yml`) keeps the SAP passwords of signed-in users while the
backend restarts (`srv/auth/sessionPasswordStore.js`). It has only memory: no volume, no snapshots, no swap, no core dumps,
a read-only disk. It has no published port, and only the backend shares its network. Each password is encrypted
(AES-256-GCM, bound to its session and user) with `SESSION_PASSWORD_KEY`, which the store does not get. It is deleted on
sign-out and when the app sees that SAP has locked the user, and expires with the idle or absolute limit of the session. So the decision of
2026-12-11 holds: no SAP password on a disk or in a backup, encrypted or not. Whoever administers the host can read both
the key in `.env` and the store, as they can read the backend's memory.

Set it up once, before the deployment that should use it:

1. In `/opt/sap/.env` set `SESSION_PASSWORD_KEY` and `SESSION_STORE_PASSWORD`, each to its own output of
   `openssl rand -hex 32`. With only one of them, or a value in another form, the backend refuses to start.
2. Deploy. `deploy-sapserver.sh` starts the store before the backend and leaves a running one alone. By hand:
   `tools/docker/stack.sh start`.

The deployment that brings this in still asks once: the older version did not save the passwords. Users are also asked once
after a restart of the backend when the store was restarted since they signed in (server reboot, new Valkey version, changed
`SESSION_STORE_PASSWORD`) or `SESSION_PASSWORD_KEY` changed. When the store is down, sign-in works as without it; the log
(`auth`) says `The session store is not available`. To switch it off, empty both settings, run
`tools/docker/stack.sh start`, then `docker compose rm -sf session-store`.

### Optional Redis cache (`redis` profile)

Optional. The service `redis` (Valkey `valkey/valkey:8.1.13-alpine`, `docker-compose.yml`) provides an optional shared L2
application cache (`srv/common/redisCache.js`, `srv/common/redisConfig.js`). It is separate from `session-store` on purpose:

| Aspect | `session-store` | `redis` |
| --- | --- | --- |
| Purpose | Encrypted SAP session passwords across backend restarts | Shared L2 cache (`TtlCache`, `BusinessConfigResolver`, dashboard metrics & master counts) |
| Profile | `session-store` | `redis` |
| Network | Internal `session-store` | Internal `redis-cache` |
| Memory limit / policy | `64m` limit (`maxmemory 32mb`), `noeviction` | `96m` limit (`maxmemory 64mb`), `volatile-lru` |
| Persistence / ports | Memory only, read-only rootfs, no volume, no published port, no swap, no core dumps | Memory only, read-only rootfs, no volume, no published port, no swap, no core dumps |
| Failure impact | Users re-enter SAP password after a backend restart | Graceful fallback to in-memory cache |

Using `volatile-lru` on a separate container ensures cache growth can never trigger OOM on the `noeviction` password store
and never evicts no-TTL namespace-epoch metadata keys (`ns-ver:*`). Authorization policy version
(`SHARED_VERSION_POLICY_CODE`) stays authoritative in PostgreSQL only and is never mirrored to Redis.

Accepted cross-process invalidation guarantee (eventual consistency, no Redis Pub/Sub push):

- **Healthy Redis:** once `invalidateNamespace()` writes a new opaque epoch (`ns-ver:*`), subsequent L2 reads across all processes stop seeing old-epoch keys immediately, and remote L1 caches reconcile on their next async read (`getAsync`, `getOrSet`, `BusinessConfigResolver.resolve`). An in-flight read that fetched the old epoch before the `SET` can finish once with that old value; in-flight origin writes (`getOrSet`, `resolve`, `PurchaseOrderAdapter` `forceRefresh` / `masterDataCountCache`) pin their pre-fetch epoch and cannot resurrect stale data into the new epoch or poison L1 after a synced rotation.
- **Synchronous / L1-only callers:** direct `TtlCache.get()` callers (for example `paymentTermsCache`, which is L1-only) do not query Redis and expire by local TTL.
- **Outage or failed invalidation:** `invalidateNamespace()` is best-effort and never fails business requests. While Redis is unavailable, instances fall back to local L1 TTL (`30s` for dashboard metrics, `5m` for master-data counts and `BusinessConfigResolver`); an invalidation sent during an outage does not propagate to remote processes until their TTL expires or a later invalidation succeeds.

Environment variables (see `.env.docker.example` and `srv/common/redisConfig.js`):

- `REDIS_URL` (leave empty for in-memory caching only; compose service URL: `redis://redis:6379`; only `redis://` and `rediss://` are accepted)
- `REDIS_PASSWORD` (required by the `redis` compose service; must not contain whitespace, quotes, or backslashes)
- `REDIS_KEY_PREFIX` (default `saps4hana:cache:`)
- `REDIS_CONNECT_TIMEOUT_MS` (default `2000`, range `100`–`30000`)
- `REDIS_COMMAND_TIMEOUT_MS` (default `500`, range `50`–`10000`)
- `REDIS_DEFAULT_TTL_MS` (default `60000`, range `1000`–`86400000`)
- `REDIS_MAX_PAYLOAD_BYTES` (default `1048576`, range `1024`–`16777216`)
- `REDIS_FAILURE_THRESHOLD` (default `3`, range `1`–`50`)
- `REDIS_CIRCUIT_RESET_MS` (default `15000`, range `500`–`300000`)

Lifecycle note:

- Start explicitly: `docker compose --profile redis up -d redis`
- `tools/docker/stack.sh start` and `tools/docker/deploy-sapserver.sh` do **not** auto-start `redis` (only `session-store` is started automatically when its two settings are present).
- `tools/docker/stack.sh stop` **does** stop `redis` (along with `session-store` and `proxy`) because `stack.sh` exports `COMPOSE_PROFILES='*'`. Restart `redis` explicitly after `stack.sh stop` if you use it.
- `/health/dependencies` reports `redis` and `sessionStore` separately (`UP`, `DOWN`, or `DISABLED`); `/health/ready` stays database-only.

### Database

The stack keeps its data in PostgreSQL 18: service `postgres`, container `saps4hana-postgres`, volume `postgres-data`. It is
published on `127.0.0.1` only. `docker compose down` keeps the volume; **`down -v` deletes the data**. A plain `down` leaves the
services with a profile running (backend, proxy, session store, redis); to stop everything: `tools/docker/stack.sh stop`. The app creates and
upgrades the schema at start; see [`postgresql.md`](postgresql.md).

### Backups and restore drill

`backup.sh` (run as root from cron, for example daily) writes two files per run into `backups/`, both encrypted with
[age](https://age-encryption.org) to a public key (decision 2026-12-11):

- `db-<date>.dump.age`: a consistent `pg_dump` of the running database, checked to be readable and to hold the app's tables;
- `config-<date>.tgz.age`: `.env` (holds the SAP connection password), `certs/` (holds the TLS key),
  `docker-compose.yml`, the Caddyfile and `docker/state/`.

The server holds only the public key, so it can write backups but cannot read them: a break-in on the server does
not expose old backups. Backup files (`*.age`) older than 14 days are deleted; other files in `backups/` are kept.

**Backup policy, targets & alerting (H5):**
- **Owner:** Repository Owner + IT / Server Admin (shared).
- **Recovery targets:** **RPO 24 hours** (daily backup), **RTO 2 hours**.
- **Off-server copy:** IT copies `/opt/sap/backups/*.age` off-server daily (they are safe to copy, being encrypted with `age`).
- **Failure alerting:** Run `backup.sh` and `healthcheck.sh` from cron through `tools/docker/run-with-alert.sh`, so any non-zero exit or output, such as an alert line (`APP DOWN`, `HTTPS DOWN` when the app runs but users do not reach it through the proxy, `DISK OVER 80%`, `BACKUP DIR UNREADABLE`, or `BACKUP STALE OR MISSING` when no `db-*.dump.age` is newer than 26 hours), sends an email to `LOCK_NOTIFY_TO` with the SMTP settings in `.env`:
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
app=$(tools/docker/stack.sh container) && docker stop "$app"
docker exec saps4hana-postgres psql -U saps4hana -d postgres -c 'ALTER DATABASE saps4hana RENAME TO saps4hana_before_restore'
docker exec saps4hana-postgres createdb -U saps4hana saps4hana
docker exec -i saps4hana-postgres pg_restore -U saps4hana -d saps4hana --exit-on-error < restored.dump
docker start "$app" && rm restored.dump
```

Restore `.env` and `certs/` from the config archive only if they were lost.

### Updating the stack on the server

The deployment below does this by itself. By hand, for example when GitHub is not reachable, as the user that owns
`/opt/sap`:

1. Check `.env` against `.env.docker.example`. This prints only the names of variables the example has and your `.env` lacks:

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
2. Run the script of the version you deploy, from a copy outside `/opt/sap`, with a commit that is in `origin/main`:

   ```sh
   git fetch origin && git worktree add /tmp/release origin/main
   TARGET_SHA=$(git rev-parse origin/main) /tmp/release/tools/docker/deploy-sapserver.sh
   git worktree remove /tmp/release
   ```
3. Check: `tools/docker/stack.sh status`, and `docker logs --tail 80 "$(tools/docker/stack.sh container)"` shows none of
   "does not exist" and "refused". From another machine `https://<SERVER_NAME>/health` answers 404 (the proxy hides it on
   purpose), and a sign-in with a real SAP user works.
4. Going back after a successful deployment: `tools/docker/stack.sh back`. It runs the previous image with the current
   `.env`. Added tables and columns and longer texts stay in the database; see "Rules for schema changes" in
   [`postgresql.md`](postgresql.md). The files in `/opt/sap` stay at the newer commit. Correct the fault in `main`; the
   next deployment goes on from there.

A new version of PostgreSQL, Valkey or Caddy in `docker-compose.yml`: a deployment recreates the proxy (HTTPS is away for a
few seconds) and the session store (users are asked for their SAP password once), but it never touches PostgreSQL. For that
one run `tools/docker/stack.sh start` in a quiet time.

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

Users do not notice a deployment: the new version starts beside the old one, new requests go to it once it is ready, and
the old one finishes its running requests (up to 60 s; after that it logs `Shutdown: requests still running`: check those
postings in SAP before repeating them). Users stay signed in. Without the session store the first action that needs SAP
asks for their SAP password again. Both versions use the database for about a minute, so a release must keep to
"Rules for schema changes" in [`postgresql.md`](postgresql.md).

A tab that was open before shows "A new version is available" with **Reload** within 5 minutes, or as soon as the user
comes back to it. It never reloads by itself, and the browser asks before unsaved input on an open create screen is lost. The build puts the commit into the UI files, and the tab compares it with
`/version`; an image built without `APP_COMMIT` shows no notice. Tabs opened before the first deployment that has this
notice do not show it: ask those users once to reload.

**The first deployment with two places is different.** Announce it and choose a quiet time without postings:

1. The proxy is recreated once: HTTPS is away for a few seconds.
2. The version that is running then may be older than 2026-12-30. Such a version cuts off running SAP calls when it stops.
3. Check beforehand on the server: `docker compose version` (tested with 5.8), and `free -m` shows at least 1500 MB available.

### Automated CI/CD deployment (`deploy-sapserver`)

Pull requests into `development` and `main` and pushes to `main` run the CI gates (`ci`, `docker-image`, `browser-e2e-sap-free`), unless an earlier passing run from this repository already left a marker for the exact file tree (`tested` / `mark-tested`, valid for 1 day). Manual runs (`workflow_dispatch`) always test. A merge into `development` starts no run of its own: its pull request was up to date and tested. `ci` waits for the `jest-shard` jobs and `checks`, and fails when a shard result is missing or a test file did not run exactly once; `browser-e2e-sap-free` waits for the three `e2e-shard` groups. A push to `main` starts a deployment when it changes a runtime file: the `deploy-scope` job runs `tools/docker/deployScope.js` (what the Dockerfile copies, what `docker-compose.yml` mounts, and the build inputs). A merge of docs, tests or `WORKSTATUS.md` alone does not deploy; when the changed files cannot be listed, it does. No deployment runs before all gates pass (or `ui5-build` and `docker-image` are skipped because `tested` matched a passed tree) and `sapserver-production` is approved (Settings > Environments > Required reviewers; the workflow file cannot set this).

To deploy, the repository owner does this:

1. Merge the release into `main`. When it changes runtime files, GitHub asks for the approval after the gates pass.
2. Follow "Before you deploy". The deployment itself runs `backup.sh` first; when the backup fails, it stops and the running app stays as it is.
3. In the run open **Review deployments** and approve `sapserver-production`. To deploy later, leave it waiting; do not merge into `main` meanwhile, because newer runs wait behind it and can replace each other.

**Manual start**, for a release that was rejected, failed or missed: `deploy-scope` compares only with the previous `main`, so a later merge does not catch up on it. In GitHub open Actions > CI Pipeline > Run workflow, choose the branch `main`, tick `deploy_to_sapserver` and start it, then approve as above. It deploys the newest state of `main`. Other users, other branches and a run without the tick do not deploy.

**Private repository:** GitHub offers the approval there only on the Enterprise plan. A push to `main` therefore does not deploy while the repository is private; the manual start by the owner still works, without a second approval.

Then the `deploy-sapserver` job in `.github/workflows/ci.yml` runs on the self-hosted `sapserver` runner (`~/actions-runner`) and executes `tools/docker/deploy-sapserver.sh` against `/opt/sap` in this order:

1. Remove a backend that an interrupted run left over. Stop when less than 1500 MB of memory is available, or the backup fails, or another deployment or `stack.sh` is running.
2. Fast-forward to the tested `main` commit, check the proxy configuration, build the image and start it in the free place.
3. When `/health/ready` answers `UP`, point the proxy to it. HTTPS `/version` has to answer with the new release.
4. Record it in `docker/state/`, stop the old backend, and delete images older than the previous release.

A fault or an interruption before step 4 leaves the old version in charge and puts Git back. The log then says `Rolled back: <commit> is running and ready`, only when the backend and HTTPS answer. Any other `ERROR` line after `Deploy failed` (app DOWN, users cannot reach the app) needs you: nothing that may still serve users was removed; `tools/docker/stack.sh status`, then `stack.sh start`. Versions before 2026-12-30 send the UI bundle without an `ETag`: after going back to one of them, ask users to reload the page without the browser cache (Ctrl+Shift+R), otherwise some keep the newer pages.

**CI run times.** The number of shards stands only in the matrix of `jest-shard` in `ci.yml`. `node tools/ci/ci-timings.js <run id>...` needs a signed-in `gh`, only reads from GitHub, and shows the whole time, queue, installation and run time per job, machine time and billed minutes. Use at least three runs per version: equal runs differ by up to 25 percent. Start a new run instead of a re-run, because a re-run can delete the results of the first attempt.

To keep runs short, `ci.yml` does this:

- `tested` looks for a non-expired `ci-passed-<tree-sha>` artifact from this repository and skips the test, build, Docker, and E2E jobs when the file tree already passed; any changed file, missing marker, GitHub API error, or `workflow_dispatch` runs everything. `mark-tested` writes the marker only after a full passing run (retention 1 day, so the dependency audit stays fresh). The branch-flow check in `ci` still runs even when tests are skipped.
- `jest-shard`, `checks` and `e2e-shard` load the image `postgres:18` in the background while they install the packages.
- `ci` installs only the coverage packages of `tools/ci/package.json`. After a change of the root lockfile, `test/unit/tools/checkCoverage.test.js` fails when the versions differ. Then set the same versions in `tools/ci/package.json` and run `npm install --package-lock-only` in `tools/ci`. The list of test files comes from the `checks` job.
- `jest-shard` keeps Jest's compiled files in the GitHub cache, one entry per shard. Pushes to `main` and manual runs save it; pull requests only read it. To start without it, delete the `jest-` entries under Actions > Caches.
- The browser jobs load only the headless Chromium.
