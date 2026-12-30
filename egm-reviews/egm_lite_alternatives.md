# Deployments without interruption or password prompt: findings and options (2026-12-30)

> **BLUF:** Automatic deployment and saved sign-ins already exist. What users still notice is a password question after every deployment and about 28 seconds of interruption. Recommended: keep the SAP passwords in a small memory-only store beside the app, and start the new version before the old one stops. The trade-off is one more service and one more package.

---

Working note, not for commit. Planned on commit `dba4a708` (`stable`). Continues
[the analysis of 2026-12-19](../docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md) (Phase 2 there is option P2 here).

## Root causes

| ID | Cause | Evidence |
| --- | --- | --- |
| R1 | The SAP password is only in the memory of the backend process. Every deployment asks every signed-in user for it again. | `srv/auth/sapSessionStore.js`; `test/postgres/httpRestart.test.js` passes with `sapPasswordRequired: true` after the restart. 11 deployments succeeded on 2026-12-29 |
| R2 | In development mode sessions are not saved at all: every backend restart (each saved backend file with `npm run watch`) signs the user out. | `server.js` attaches the saved sessions only for `selfhosted`. Run with a mock SAP: `authenticated=true` before, `false` after the restart |
| R3 | There is one backend container. It is stopped before the new one runs. | Five deployment logs: 17.9 to 20.4 s from "Recreate" to the end of the readiness check |
| R4 | The proxy is recreated in every deployment, also when its configuration did not change. HTTPS is cut, so not even the "Updating" page appears. | `tools/docker/deploy-sapserver.sh`; same logs: 5.5 to 6.6 s |
| R5 | An open tab does not know that a new version is running. It keeps the old screens until the user reloads. | No version is sent by the server or read by the UI |
| R6 | After a rollback a browser can keep the bundle of the withdrawn version. `Component-preload.js` is sent with a date but no `ETag`, and an older file counts as "not changed". | Container: no `ETag` on this file. Same Express setup in isolation: `304` for a newer browser copy |
| R7 | A rollback can start the failed version again: when the old container was not healthy before the deployment, no old image is kept, but `latest` already is the new one. No test covers any rollback. | `tools/docker/deploy-sapserver.sh`, `PREV_IMAGE` and `rollback()` |

Not a deployment problem, but it also signs users out: 1 hour without activity and 8 hours in total
(`SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS`).

## Already in place, no change needed

- Build, tests and deployment run by themselves after a merge into `main`; documents and tests alone do not deploy.
- Backup before each deployment, readiness check, automatic rollback.
- Unchanged packages are not installed again: `npm ci` is `CACHED` when the lock files did not change.
- Sessions, CSRF keys and failed sign-in counters are in PostgreSQL. The database container keeps running.
- The schema upgrade stops on a change that would lose data.
- Page files are checked with the server on every load (`max-age=0`).
- This repository has no Next.js, no pnpm workspace, no Redis and no JWT sign-in in production.

## Alternatives Considered

### Password after a deployment (R1, R2)

| Option | Result | Cost |
| --- | --- | --- |
| P1 Keep as is | One password question per deployment | None |
| **P2 Memory-only store (Valkey) with encrypted passwords — recommended** | No question after a deployment or a backend crash; a question only after a restart of the store or the host | New container on the internal network, one client package, key in a secret file. The rule "never on disk" stays: persistence off, no swap |
| P3 Old version hands the passwords to the new one | No question after a normal deployment, but after a crash | No new service, but an own protocol for passwords, which is harder to secure and test |
| P4 Encrypted password in PostgreSQL | No question at all | Password reaches disk and backups. Breaks the decision of 2026-12-11. Rejected |

### Interruption (R3, R4)

| Option | Result | Cost |
| --- | --- | --- |
| D1 Only stop recreating an unchanged proxy | About 20 s with the "Updating" page | Small change in the script |
| **D2 D1, and the new version starts beside the old one; the old one stops after the new one is ready — recommended** | No planned interruption; running SAP calls get up to 40 s to finish | Needs P2, twice the backend memory for about a minute, changes in Compose, Caddyfile and script |

### Open tabs (R5)

| Option | Result | Cost |
| --- | --- | --- |
| **V1 Notice "New version available" with a Reload button — recommended** | The user chooses the moment; no input is lost | Build number in the image and in one answer of the server |
| V2 Automatic reload | Always current | Only four create screens report unsaved input, so other dialogs would lose it. Rejected |

## To prove before or during the work

- `[⚠️ UNVERIFIED]` Free memory on the server for a second backend for about a minute.
- Verified: Caddy 2.11.9 switches between two backends with `admin off` (signal `USR1`, 150 of 150 requests answered).
- Client package: `@redis/client` 6.4.0, MIT, no dependencies. `[⚠️ UNVERIFIED]` with Valkey itself, and its security findings.
- Two backends for a short time: a user locked by the SAP sync on the old one must also be signed out on the new one, and
  failed sign-ins counted on the old one must count on the new one (SAP locks after 5).
- The deployment that introduces this still asks for the password once.
