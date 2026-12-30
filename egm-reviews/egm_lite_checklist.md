# Checklist: deployments without interruption or password question (2026-12-30)

**Goal:** a deployment does not interrupt users, does not ask for the SAP password, and can be undone. Open tabs learn about a new version.

**Planned on:** commit `dba4a708` on `stable`. The finished checklist of 2026-12-29 was in this file; it is in Git history (`2638ed42`).
**Baseline for the code review:** commit `dba4a708`; before the first edit only the two files in `egm-reviews/` differed from it.
Causes R1 to R7 and the options: [egm_lite_alternatives.md](egm_lite_alternatives.md).

**Decision (owner, 2026-12-30):** a memory-only store (Valkey) for the encrypted SAP passwords. The rule of 2026-12-11 stays: no SAP password
on disk or in a backup.

**Order:** S, A, B, C, D, E. Each is a change of its own with its own `WORKSTATUS.md` entry. S, A and B work without the later ones. D needs S and C.

**Review:** independent review of 2026-12-30, 15 findings, all accepted. The numbers in brackets, for example [2], are its findings.

## S. A stop never cuts a running SAP call [2]

Today a deployment closes the RFC connections and deletes the passwords before running requests have finished
([server.js:254](../server.js)). A posting can be cut between the BAPI and its commit.

- [x] **S1 Order.** On shutdown: stop the background jobs, take no new requests, wait for the running ones, then end the sessions
  (`clearAll()`). CAP waits for this listener before it closes the server, so the listener closes the server itself.
- [x] **S1a Requests, not only connections.** When a user closes the page during a posting, the connection is gone but the posting runs on.
  New `srv/common/requestDrain.js` follows CAP requests until their `done` event. Found while building S; without it one of the four tests fails.
- [x] **S1b Order of the listeners (code review of 2026-12-30).** CAP starts all shutdown listeners at once: its own rolled back open `$batch`
  requests and closed the database connections under running requests. Now the app's listener runs first, the others after it. A second signal
  joins the first shutdown. Tests: `$batch` with a closed page, saving in the database, order of the listeners.
- [x] **S1c Unused connections (second code review).** On Node 22 a connection that never carried a request does not count as idle and held up the stop
  for 60 s. Such connections are closed at once. The process tests also run on Node 22, the version of production.
- [x] **S1d Limit for the other listeners (second code review).** CAP and the database get 5 s, also when the database does not answer.
- [x] **S2a Monitor (code review).** [healthcheck.sh](../healthcheck.sh) retries for about 2 minutes, so a waiting deployment is not reported as down.
- [x] **S2 Limits.** Wait at most 60 s for requests (30 s after an uncaught error, whose request may never end), 5 s for the sessions and 10 s until
  the forced exit (`force_exit_timeout`, was 35 s); `stop_grace_period` 90 s in
  [docker-compose.yml](../docker-compose.yml). State it when the limit ends a request: one log line, no user data. Until D, a deployment waits this
  long only while a request is running.
- [x] **S3 Tests (TEST ADDED).** Real process, stand-ins for RFC and SAP. The stop signal arrives (a) during an RFC call, (b) between BAPI and
  commit, (c) between two SAP calls of one request: each finishes. A request that never ends does not block the stop. Each of a to c must fail
  without S1.

## A. Rollback and browser cache (R6, R7)

- [x] **A1 Bundle.** [server.js](../server.js): send `Component-preload.js` with an `ETag` made from its content, so an older bundle after a
  rollback is loaded. Today only the date is sent, and a newer browser copy gets `304`.
- [x] **A2 Rollback image.** [deploy-sapserver.sh](../tools/docker/deploy-sapserver.sh): always remember the image that ran before, also when its
  container was not healthy. After a rollback check `/health/ready` and report the result. After the code review: also check HTTPS, and without an
  earlier image say so instead of starting the failed version again. After the second code review: a missing container no longer stops the
  deployment. A rollback to a version before A1 needs a reload without the browser cache (`docker.md`).
- [x] **A3 Tests (TEST ADDED).** A request with a newer date and another `ETag` gets `200`. In
  [deploySapserver.test.js](../test/unit/tools/deploySapserver.test.js): failed build, backend not ready, failed HTTPS check, old container not
  healthy. Each must end on the old commit and the old image.

## B. Development keeps the sign-in (R2)

- [x] **B1** [server.js](../server.js): attach the saved sessions in development mode too, not only in `selfhosted`. Never in the test profile.
- [x] **B2 Tests (TEST ADDED).** Two development processes on one database: signed in before and after the restart. Without B1 it fails
  (measured on 2026-12-30: `authenticated=false`).

## C. SAP password survives a restart (R1)

- [x] **C1 Service.** [docker-compose.yml](../docker-compose.yml): service `session-store`, Valkey with a fixed version. No published port, a
  network of its own with the backend, no volume, `--save ""`, `--appendonly no`, `noeviction`, container memory 64 MB equal to the swap limit
  (no swap), 32 MB for data, no core dumps, read-only, no capabilities. Without a password it does not start.
- [x] **C1a Start [6].** [deploy-sapserver.sh](../tools/docker/deploy-sapserver.sh) starts it by name before the backend, only when its settings
  exist. The backend has no `depends_on` for it. When the start fails, the script warns and continues (C5). A running store with unchanged
  settings stays untouched.
- [x] **C2 Package.** `@redis/client` in `package.json` (6.4.0 on 2026-12-30: MIT, no dependencies). Only this package, not `redis`.
- [x] **C3 Store.** New file `srv/auth/sessionPasswordStore.js`. Key: SHA-256 of the session id. Value: AES-256-GCM, bound to that hash and the
  user name. It expires with the idle limit and never later than the session. Every call ends after 500 ms.
- [x] **C4 Use.** [sapSessionStore.js](../srv/auth/sapSessionStore.js): save the password at sign-in and at `reauthenticate`; read it only in
  `restore()`, so `getCredentials()` stays synchronous; extend it together with the last access; delete it on logout, on expiry and when SAP
  locks the user. A shutdown does not delete it.
- [x] **C4a SAP lock [7].** `removeForUser` in [sessionPersistence.js](../srv/auth/sessionPersistence.js) returns the hashes of the rows it
  deletes; the passwords under these hashes are deleted too, also for sessions this process never loaded.
- [x] **C4b Logout during a restore [10].** `restore()` reads the password first and the saved session after it, then checks again that the
  session was not ended. An ended session never comes back.
- [x] **C5 Failure.** Store down, empty, or key changed: the user stays signed in and gets the password question of today. Sign-in still works.
  Never plain text, never the database as a substitute.
- [x] **C6 Settings [15].** `SESSION_PASSWORD_KEY` (64 hex characters, `openssl rand -hex 32`, used directly as the 256-bit key) and
  `SESSION_STORE_PASSWORD` in `.env`, like the other secrets there; examples without values in `.env.docker.example`. Both missing: feature off
  with one warning. Only one of them, or a key in another form: the server refuses to start. *This differs from the options note, which named a
  secret file: file rights between the host account and the container user are not verified.*
- [x] **C7 Tests (TEST ADDED).** Restart: SAP call works without a question. Store stopped, slow, wrong key, changed value, other user's value,
  expired, logout, logout during a restore. SAP lock on a second process that never loaded the session: the password is gone. One setting
  missing: no start. Script: starts the store, leaves a running one alone, continues when it fails. A database dump and the log contain no test
  password. The existing restart test stays for the case without a store.
- [x] **C8 Found while building.** (1) The password check of the store stands before the pipe: inside it a missing password only stopped `printf`,
  and the store ran without one. (2) The service has a profile of its own, otherwise a plain `docker compose up` without the settings would restart
  it in a loop. (3) The backend waits up to 2 s for the store before it takes requests, otherwise the first user after a restart would be asked.
  (4) `SESSION_STORE_PASSWORD` must be 32 or more letters, digits, `-` or `_`, so it needs no quoting.
- [x] **C9 Code review of C (3 findings, all fixed).** (1) An SAP lock deletes the passwords before the rows and checks the memory once more
  afterwards, so neither an overlapping restore nor a failed delete leaves a usable password. (2) `docker.md` names the command that also stops the
  services with a profile. (3) Five texts that described the time before C.

## D. New version beside the old one (R3, R4)

- [x] **D1 Two places [4].** [docker-compose.yml](../docker-compose.yml): second backend service with the same settings, loopback port 4005. Each
  place has its own image tag (commit) and its own Compose profile, so a plain `docker compose up -d` starts or changes neither. The proxy no
  longer has `depends_on` for a backend. `docker-compose.dev.yml` still starts its backend without a profile.
- [x] **D1a Recorded state [4].** Folder `docker/state/`, ignored by Git: active place, both tags, and the backend line for Caddy. Written to a new
  file and renamed. One script, `tools/docker/stack.sh` (`start`, `stop`, `status`), reads it; the deployment uses the same functions. Without the
  file: first place, tag `latest`. [backup.sh](../backup.sh) includes the folder. Also built: `back` (replaces the old steps for going back by hand) and `container`.
- [x] **D1b Version.** The commit is a build argument, placed after the `npm ci` steps in the [Dockerfile](../Dockerfile), otherwise every build
  installs all packages again. The server answers it at a public address with `no-store`, registered before the session cookie is read, so
  asking never extends a session. Built: `/version`, with the commit and the release name of
  the container (`<commit>-<time>`), because a second deployment of the same commit needs a proof of its own.
- [x] **D2 Proxy [3].** Pin the Caddy version tested on 2026-12-30 (2.11.9) in Compose and script. Mount the folders for Caddyfile and state.
  Switch: write a candidate file, `caddy validate`, rename, signal `USR1`. The proxy is recreated only when its own Compose settings change;
  `admin off` stays.
- [x] **D3 Script [1].** [deploy-sapserver.sh](../tools/docker/deploy-sapserver.sh), in this order:
  1. read the active place; remove a leftover backend of an interrupted run in the other place;
  2. backup; stop before any change when less than 1.5 GB of memory is available;
  3. build; start the new version in the free place; wait for `/health/ready`;
  4. switch; **the HTTPS address must answer the new commit (D1b)**. The old check, `/health` = 404, is answered by Caddy itself and proves nothing;
  5. record the state; stop and remove the old backend (S2);
  6. remove old image tags, keep the active and the previous one [12].

  A fault before step 4: remove the new one, reset Git; the old one never stopped. A fault in step 4: switch back, check that the old commit
  answers, remove the new one, reset Git. An interrupted run (signal, 20-minute limit) does the same through a `trap`.
- [x] **D3a First run [5].** The old layout (one container, single-file mount) is detected and moved once. On a fault: reset Git, remove the new
  parts, start the old proxy and backend from the remembered image, check `/health/ready`. Built without a special path: the running place stays in charge until the switch, and the
  proxy is recreated because its settings changed. The gap of HTTPS is the one short interruption.
- [x] **D4 Ended sessions.** When the once-a-minute update of a saved session finds no row, the session was ended by the other backend: end it
  here too.
- [x] **D4a Idle cleanup [8].** When a session is idle in this process, delete the saved session and its password only if the saved last access is
  past the limit too, in one conditional statement. Logout and SAP lock still delete always. Must be in place before D4 is active.
- [x] **D5 Failed sign-ins [9].** [loginThrottle.js](../srv/auth/loginThrottle.js), before each check: wait for own writes of these keys, read the
  rows, take the database value (no row clears the counter), but never for a key whose last write failed. A failure is counted in the database
  by adding one, not by writing a total. No `await` between `check()` and `begin()`. SAP locks a user after 5.
- [x] **D6 Fixed names [4].** `healthcheck.sh`, `docs/runbooks/unresolved-sap-writes.md`, `docs/deployment/docker.md` (start, update, restore,
  rollback), `docs/DOCKER.md`, `README.md` and the tests name `saps4hana-backend`, port 4004 or plain Compose commands: use the active place or
  `stack.sh`. The restore must stop the active backend.
- [x] **D7 Tests (TEST ADDED and TEST UPDATED).**
  - Script: each fault in D3 and D3a; signal ignored by the proxy: the old backend keeps running and the script fails; interrupted run; too
    little memory; image clean-up; missing state file.
  - Unit: D4; D4a with two stores (reproduced on 2026-12-30: the row of an active session was deleted); D5 with a higher count in the same
    window, a cleared count and a failed write.
  - Two lock monitors, one lock: one email [14]. Add a lease only if this fails. It failed: two emails. The monitor now takes a PostgreSQL lock for each cycle.
  - In CI with the built image, mock SAP, no secrets: requests run during a switch and none fails; a slow request finishes on the old version;
    two users stay signed in; a failed new version changes nothing; database rows are the same before and after.
  - Schema [13]: the new version adds a table and a column with a default while the old one keeps reading and writing.
- [x] **D8 Independent review of D (10 findings, all fixed).** Cancel in GitHub reaches the script (`exec`); rollback goes by the layout of the
  commit; `stack.sh` starts the active place first; `back` cannot mistake the running version for the previous one; full disk; every failed
  write of a sign-in counter is repeated; attempts with SAP are reserved in the database; short table locks at start; one run at a time.

## E. Notice in open tabs (R5)

- [x] **E1 Own version [11].** The build writes the commit into the UI files. The tab compares that value with the server's (D1b), never with the
  first answer it gets. In development without a commit there is no notice.
- [x] **E2 Notice.** The tab asks when it becomes visible and every 5 minutes, without the session cookie. New version: "A new version is
  available" with **Reload**. No automatic reload. Texts in both `i18n` files. Read `skills/sap-ui5/SKILL.md` first.
- [x] **E3 Tests (TEST ADDED).** Unit test, and a browser test: a tab with old files that asks after the switch shows the notice, input in an open form stays, after Reload the user is still
  signed in. Row in `docs/e2e-coverage-matrix.md`.

## Records and full run

- [x] **F1 Documents.** New ADR for the store and the two places; `docker.md` (process, `.env`, rollback), `postgresql.md` (known limits),
  `sign-in-and-roles.md`, the analysis of 2026-12-19, `docs/INDEX.md`.
- [x] **F2 Full run**, independent parts at the same time: Jest with coverage in shards, `test:e2e:sap-free` in its groups, `test:a11y`,
  `test:performance` alone, both linters, UI5 build, secret and dependency scan, image smoke test.
- [x] **F3** `WORKSTATUS.md` after each change.

## The eight scenarios

| Scenario | Proven by |
| --- | --- |
| 1 Signed in after a deployment | C7, D7 |
| 2 Frontend change | D7, E3 |
| 3 Backend change | S3, D7 |
| 4 Container restart | C7 |
| 5 Several users | D7 |
| 6 Open tabs | E3 |
| 7 Data intact | D7; backup before each deployment. Uploaded drawings are in PostgreSQL or SAP, no file volume |
| 8 Failed deployment | A3, D7 |

Mock SAP only. After the first real deployment the owner confirms scenarios 1 and 6 in a browser; until then the status is PARTIAL.

## Needs the owner, each on its own

- Commit, push, merge and each deployment.
- Until S is deployed: deploy only when nobody is posting to SAP. After a cut posting, check SAP before it is repeated.
- Two new values in `/opt/sap/.env` before the deployment with C. Rollback: remove them; the app then behaves as today.
- The first deployment with C still asks for the password once. The first one with D still has a short interruption.
- GitHub, now: require approval for all external contributors. The runner on the production server belongs to a public repository.

## Verified on 2026-12-30

- Caddy 2.11.9 with `admin off`, `USR1` during load: 150 of 150 requests `200`, a 4 s request finished on the old backend.
- A broken Caddy configuration after `USR1` leaves the running one active; a missing imported file stops Caddy from starting (hence D1a).
- A store with these limits runs read-only without a file in its data folder. Tried with the local Redis 6.2 image, not with Valkey.

- A renewed TLS certificate is used after `USR1`, also when the configuration is the same (Caddy 2.11.9).
- The old version reads and writes while the new one adds a table and a column (`tools/docker/deploy-test.js`).

## Unverified and accepted

- `[⚠️ UNVERIFIED]` Free memory on the server. D3 checks it and stops without a change.
- `[⚠️ UNVERIFIED]` Docker Compose version on the server (local: 5.8.1). Read it before D, READ-ONLY.
- `[⏳ ACK]` What `node-rfc` does when it is closed during a call. S avoids the case; it remains only after the 60 s limit.
- `[⏳ ACK]` Valkey with `@redis/client`: first step of C, before other code of C. If it fails, stop and ask.
- A restart of the store or of the host asks for the password again. This is the price of "never on disk".

## Not in this checklist

Session limits (1 hour, 8 hours), the approval click before a deployment, a second server, images built in CI instead of on the server.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
