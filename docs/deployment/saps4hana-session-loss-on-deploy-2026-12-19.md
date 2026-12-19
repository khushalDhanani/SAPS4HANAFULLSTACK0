# Every deployment signs all users out: findings and draft remediation plan (2026-12-19)

Repo: `khushalDhanani/SAPS4HANAFULLSTACK0`, branch `main`, commit `29d8b9a` (PR #41, 2026-12-19). Read-only review from a fresh clone: no code, config, server or SAP was changed or contacted. Nothing was pushed, so `WORKSTATUS.md` is untouched (AGENTS.md requires an entry from whoever implements this).

Evidence labels as in the 2026-12-09 audit: **V** verified in source or by a run, **I** inferred, **L** needs the live server or GitHub settings.

## 1. Verdict

Sign-in sessions exist only in the memory of the backend process, and CI redeploys that process on every push to `main`. Each deploy therefore signs everybody out. Proven with two Node processes: process A creates a session; process B (a "restarted server") gets `null` from `getSession` and `getCredentials`, and a different CSRF token for the same session id.

Why they are in memory: the app keeps each user's own SAP password for the session and sends it to SAP on every call (`srv/integration/s4hana/SapRequestContext.js:94-110`). The owner decided on 2026-12-11 that no SAP password is written to disk or to a backup (`docs/deployment/docker.md:190`). Any fix must respect that decision or reverse it explicitly.

## 2. Findings

| ID | Severity | Finding | Evidence |
| --- | --- | --- | --- |
| SD-01 | High | Sessions live in a `Map` in the process; a restart empties it. | V `srv/auth/sapSessionStore.js:90`; two-process run |
| SD-02 | High | `deploy-sapserver` runs on every push to `main`: no path filter (a docs-only or WORKSTATUS-only merge deploys too), no window, no approval step in the file, no user notice. 8 merges to `main` on 2026-12-17..19 (3, 4, 1). The latest, PR #41, is dated 2026-12-19 10:15 (commit timezone) and fits the report. | V `.github/workflows/ci.yml:389-408`, `git log --first-parent`. L: whether each ran, and whether the `sapserver-production` environment has required reviewers (could not read CI runs or GitHub settings) |
| SD-03 | Medium | The AES key for session passwords is random per process, and compose forces `LOCAL_AUTH_SECRET=` empty. Even a persisted ciphertext could never be decrypted after a restart. | V `sapSessionStore.js:12`, `docker-compose.yml:42`, `srv/common/productionGuard.js:212` |
| SD-04 | Medium | The CSRF secret is random per process. A session that survived a restart would get 403 on its first write. `ODataClient` refetches once and retries; other clients (UI5 V4 model, mobile app) were not checked. | V `srv/auth/csrf.js:23`; two-process run |
| SD-05 | Medium | An already open tab keeps looking signed in. The 401 handler clears the stored user but does not set `isAuthenticated=false` or go to the login page; the route guard only runs on navigation. Actions fail with errors and typed input is lost. | V `app/fiori-app/webapp/service/ODataClient.js:341-352`, `AuthService.js:263,356,293`. I: runtime effect, not seen in a browser |
| SD-06 | Medium | After a deploy everybody signs in again at once. Each sign-in does the SAP role lookup and the PM notification-type check, and wrong passwords count toward SAP's own lock (app limit 3 per 15 min). | V `srv/auth-service.js` sign-in path (SAP role derivation, then `_checkNotificationTypes` at :464, `createSession` at :467), `srv/auth/loginThrottle.js`. I: load and lock effect |
| SD-07 | Low | The shutdown hook never does its work: `server.js` destructures `{ sapSessionStore }` from a module that exports the instance itself, so it is `undefined`. It also does not close per-session RFC connections or zero password buffers. | V `server.js:247-256`; run printed `undefined` |
| SD-08 | Low | Failed-sign-in counters are in memory and reset on every deploy. | V `loginThrottle.js:48` and its header |
| SD-09 | Low | The 8 h absolute and 1 h idle limits are constants with no env override; shift users are signed out regardless of deploys. | V `sapSessionStore.js:5-6`, `auth-service.js:467` |
| SD-10 | Low | Runbook accepts "a restart signs everybody out" and has no announce-before-deploy step. | V `docs/deployment/docker.md:185-190` |
| SD-11 | Info | The deploy also recreates the proxy (`--force-recreate --no-deps proxy`), and Caddy has no error page for the 502 gap while the backend starts. | V `tools/docker/deploy-sapserver.sh:51,78`, `docker/proxy/Caddyfile` |

Not a cause here: BTP approuter sessions (BTP is frozen, ADR-0005). Not checked: the mobile app (`feature/mobile-foundation` is not on `main`).

## 3. Options

| Option | What survives a deploy | Cost and security |
| --- | --- | --- |
| O0 Process only (Phase 0) | Nothing; fewer deploys, announced | No code risk. Does not fix the cause |
| O1 Session and encrypted SAP password in PostgreSQL, key from a Docker secret | Everything, also DB restart | Reverses the 2026-12-11 decision: ciphertext reaches data files and `pg_dump` backups. Key and ciphertext on one host. **Not recommended** |
| O3 Durable session in PostgreSQL without the password; user re-enters the SAP password when SAP needs it (step-up) | Login state, page, unsaved input | Keeps the decision. One password prompt per user per deploy |
| O2 O3 plus the SAP password only in RAM, in a separate in-memory store (Valkey/Redis, persistence off) | Everything for a backend deploy; fallback to O3 if the store restarts | New service and client dependency; keeps "nothing on disk" if persistence and swap are off |
| O4 No stored password (SNC, X.509 or corporate IdP, roadmap M5) | Everything | Right end state; needs Basis and IdP work, outside this repo |

Rejected: handing sessions over through a shared volume at shutdown (relies on volume semantics not verified; lost on a crash).

## 4. Recommended plan (draft)

**Phase 0: stop surprise sign-outs (no app security change; days).**
1. `ci.yml`: deploy only when runtime files change (`srv/`, `app/`, `db/`, `config/`, `server.js`, `Dockerfile`, `docker-compose.yml`, `package*.json`, `docker/`), not for docs, tests or WORKSTATUS. Make production deploy a manual `workflow_dispatch` or require reviewers on `sapserver-production` (L: check Settings, Environments). Batch merges; deploy in an agreed window.
2. Runbook: announce before deploy; add the step to `docs/deployment/docker.md`.
3. Fix SD-07 (`const sapSessionStore = require(...)`; on shutdown close RFC connections and zero buffers).
4. Caddy `handle_errors` page for 502/503 ("updating, back in a minute"); validate with the existing `caddy validate` step.
5. Frontend: one global handler for 401 that sets `isAuthenticated=false`, tells the user the session ended, and returns to the login page keeping the target hash (SD-05). The UI5 V4 model path needs its own design; do not assume a hook exists.

**Phase 1: durable session without the password (O3; medium).** **Implemented 2026-12-19 on branch `fix/session-loss-phase1` (not deployed); see `WORKSTATUS.md`. Owner choices: keep the 2026-12-11 rule, accept one password prompt per deploy, keep 8 h / 1 h as defaults.**
- Store behind the same narrow interface (`createSession`, `getSession`, `getCredentials`, `destroySession`, `destroySessionsForUser`, `registerRfcCleanup`, sweep). Non-test call sites: 2 for `getSession`, 1 for `getCredentials`, 1 for `createSession`, 2 for `destroySession`, 2 for `registerRfcCleanup`, 2 for `destroySessionsForUser` (via `userRoleSync.js:1516,1577`). `getSession` and `getCredentials` are synchronous today, so the call sites need a read through an async path or a per-request prefetch. Keep the in-memory store for test and development profiles.
- New table `AppSession` (additive, deployed by `databaseDeploy.js` at start): `sidHash` (SHA-256 of the cookie value, primary key; the raw id is never stored), username, sapClient, roles, roleSource, rolesValidUntil, scope, pmNotificationTypes, sapRoleLookupUnavailable, createdAt, lastAccessAt (written at most once a minute), expiresAt, idleTimeoutMs, a random per-session `csrfKey`. **No password column.**
- CSRF token = HMAC(`csrfKey`, session id): stable across restarts, still bound to the session (SD-04).
- Sweep with an advisory lock; logout and SAP lock/expiry sync delete rows; roles are still re-checked on every request.
- Step-up: when SAP needs the password and none is held, answer 401 with a machine-readable code (for example `SAP_PASSWORD_REQUIRED`), not the generic text. A `reauthenticate` action accepts the password for **the session's own user only**, goes through `loginThrottle` (a wrong password counts toward SAP's lock), and does no role lookup, so the post-deploy load is much lower than a full sign-in (SD-06). The UI shows a password dialog and re-sends reads; writes are never re-sent automatically.
- Configurable `SESSION_MAX_HOURS` and `SESSION_IDLE_MINUTES` (SD-09; values are the owner's call).
- The release that introduces this signs everybody out one last time: announce it.

**Phase 2: zero prompts on backend deploys (O2; decision needed).** Add an in-memory store container on the compose network only (no published port, password from a Docker secret, `--save ""`, `--appendonly no`, `noeviction`, memory limit with no swap, ACL without `CONFIG`/`DEBUG`). Value = AES-256-GCM with the session id as associated data and a key id for rotation; key from a Docker secret file, not an env var (`docker inspect` shows env). Backend deploys no longer touch it. If it is down or empty, fall back to Phase 1 step-up; never to plaintext or disk. Needs a client library, which the root `package.json` does not have (approval per AGENTS.md).

**Phase 3: remove the stored password (O4).** Roadmap M5; Basis and IdP decisions.

## 5. Tests and checks before any rollout

- Store contract tests run against memory and PostgreSQL; restart simulation (a second store instance reads the first one's rows); expiry, idle, revoke, `destroySessionsForUser`.
- Security: a database dump and a backup contain no raw session id and no password sentinel; token stable across instances; `reauthenticate` cannot change the user and is throttled; store down gives the step-up code, not a 500.
- HTTP test: sign in, restart the server against the same database, request still authenticated.
- Live (needs the owner's written go, READ-ONLY): one real step-up; ask Basis how SAP counts failed logons (S-3, `LOGIN_MAX_FAILURES_PER_USER_TOTAL`).
- Rollback: the new table is additive and an older image can start on a newer schema (`databaseDeploy.js`, `newerSchema`).

## 6. Decisions needed from the owner

1. **Password on disk (Decision C).** Keep the 2026-12-11 rule (O3, and O2 later), or reverse it (O1, not recommended)? Lean: keep it.
2. **Prompt after each deploy.** Accept one password prompt per user per deploy for Phase 1, or fund Phase 2 now? Lean: Phase 1 first, then decide on evidence.
3. **Deploy policy.** Automatic on every runtime change, scheduled window, or manual approval? Lean: manual or windowed, runtime files only.
4. **Session limits.** Keep 8 h and 1 h idle, or lengthen for shifts?
5. **Cookie name.** Optionally move to `__Host-saps4_sid`; it signs everybody out once and the mobile design names `saps4_sid`, so coordinate. Lean: not in this release.

## 7. Not verified

Any run on `sapserver`; whether each `main` push actually deployed; GitHub environment protection rules; the server's `.env` (SESSION or secret settings); browser behavior after a restart (SD-05, SD-06 inferred); the UI5 V4 model's 401 path; the mobile client's behavior; Caddy `handle_errors` syntax (no Caddy binary here); Docker secrets and swap behavior on the host; SAP's failed-logon counting.

## 8. First agent prompt (Phase 0, no open decision needed)

Paste into a coding agent working in the repo. Phase 1 (durable session) and the `ci.yml` deploy policy wait for decisions 1 to 4 in section 6.

```text
TASK: Phase 0 of "every deployment signs all users out" — four small, independent fixes. No session-store redesign.

CONTEXT (CONFIRMED by reading the code at commit 29d8b9a on main):
- Login sessions live only in a Map in the backend process (srv/auth/sapSessionStore.js:90). Every restart signs everybody out. This is a known, accepted design for now (docs/deployment/docker.md:185-190, decision 2026-12-11: no SAP password on disk). DO NOT change it in this task.
- The full findings and plan are in the project doc "saps4hana-session-loss-on-deploy-2026-12-19.md" (SD-01 .. SD-11).

BEFORE ANY CODE (AGENTS.md workflow): read AGENTS.md and WORKSTATUS.md, run git status, search the existing implementation and tests, then give me a short plan and WAIT for my approval. Create a branch from main: fix/session-loss-phase0.

SCOPE — one commit per item, each with its own WORKSTATUS.md entry:

1. SD-07 shutdown hook (server.js:247-256)
   - The hook does `const { sapSessionStore } = require('./srv/auth/sapSessionStore')`, but that module exports the store instance itself, so the value is undefined and the hook does nothing.
   - Fix the import. On shutdown, also close per-session RFC connections and zero the password buffers (the store already has clearAll()). It must finish inside the 40 s stop_grace_period and must not throw.
   - Extend test/unit/serverLifecycle.test.js so it fails on the old code and passes on the new.

2. SD-05 open tab still looks signed in after the server forgot the session
   - app/fiori-app/webapp/service/ODataClient.js:341-352 clears the stored user on 401 but does not set the auth model to signed-out and does not go to the login page.
   - Add one global handling of 401 for ODataClient requests: set isAuthenticated=false in AuthService, show a clear message ("Your session ended, for example after a server update. Please sign in again."), go to the login route, and keep the target hash so the user can return. Do not trigger it for the login action itself or for the CSRF refetch.
   - The UI5 OData V4 model requests do not go through ODataClient. INVESTIGATE how those fail on 401 and REPORT; do not assume a hook exists and do not change that path in this task.
   - Add or extend UI5 unit tests; run the UI5 lint and ESLint.

3. SD-11 no error page while the backend restarts (docker/proxy/Caddyfile)
   - Add a Caddy handle_errors block that answers 502/503/504 with a short static "Updating, back in a minute" page (HTML, no external assets, no secrets).
   - Validate it with the existing command from docs/deployment/docker.md ("caddy validate" in the caddy:2-alpine container). If Docker is not available, mark it NOT VERIFIED and say exactly what must be run on the server. Never apply anything to the server.

4. SD-10 runbook
   - In docs/deployment/docker.md add a short "Before you deploy" step: announce the sign-out to users, pick a quiet time, check no one is mid-task. Keep the existing sentences about sessions in memory; only add.

OUT OF SCOPE — do not touch, only report if you see a problem:
- .github/workflows/ci.yml and tools/docker/deploy-sapserver.sh (deploy policy waits for the owner's decision)
- sapSessionStore.js design, csrf.js, loginThrottle.js, any new table, any new dependency
- Any SAP call, server access, deployment, or push. Everything is READ-ONLY / local. No live writes of any kind.

RULES:
- Treat anything you did not read or run as INFERRED or NOT VERIFIED; do not write "PASS" without running the test.
- Run the relevant Jest suites (auth, frontend, serverLifecycle), then the full suite, plus npm run lint and git diff --check. Show real output.
- Do not fix unrelated issues; list them as findings.
- Update WORKSTATUS.md as AGENTS.md requires, and make the final report match it exactly (use the final report format in AGENTS.md).

DELIVERABLE: commits on fix/session-loss-phase0 (not pushed), and a report with: what changed per item, tests run and results, what is NOT VERIFIED, the V4-model 401 finding, and any open questions.
```
