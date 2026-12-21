# PostgreSQL

The application's own data (roles, scopes, sync state, notifications, drawings) is in PostgreSQL 18. SQLite was removed on
branch `pilot/postgresql` (`2026-12-17`), and the `sapserver` production cutover to PostgreSQL 18 was completed on `2026-12-17`. The frozen BTP setup stays on HANA.

| Where | Database |
| --- | --- |
| Self-hosted production | service `postgres` in `docker-compose.yml`, volume `postgres-data` |
| Local development | the same service on `127.0.0.1:5434`: `docker compose -f docker-compose.yml up -d postgres` |
| Isolated local stack (`compose.yaml`, profile `dev`) | `postgres-dev`, in memory |
| Tests and browser tests | a throwaway container, one database per test file; Docker must be running |

The app creates and upgrades its schema at start (`srv/common/databaseDeploy.js`). CAP applies only differences and stops on
a change that would lose data. `db/postgres/indexes.sql` adds the unique indexes CDS cannot express.

`POSTGRES_PASSWORD` in `.env` is required. The database keeps the password it was created with: to change it, run
`ALTER USER` in the database as well.

## Completed server cutover (2026-12-17, archived reference)

> **Status:** Completed on `sapserver` (`/opt/sap`) on `2026-12-17` (`Copied and verified.` across all 22 non-empty tables). `tools/postgres/copy-from-sqlite.js` was retired after cutover and remains in Git history at `32aa21d2` if ever needed again.

Needs a quiet time: the app is down from step 1 to step 6. `data/db.sqlite` is only read, so it stays as the way back.

1. Stop the app and save the old database. The last command must print `ok`:

   ```sh
   cd /opt/sap
   docker compose -f docker-compose.yml stop backend
   mkdir -p backups && sqlite3 data/db.sqlite ".backup backups/db-last.sqlite" && chmod 600 backups/db-last.sqlite
   sqlite3 "file:backups/db-last.sqlite?immutable=1" "PRAGMA integrity_check"
   ```

2. Keep the old image and settings: `docker tag saps4hana-fullstack:latest saps4hana-fullstack:sqlite` and
   `cp -p .env backups/env-before-postgres`. Note the commit that is checked out.
3. Put the new version on the server and add `POSTGRES_PASSWORD` to `.env` (`openssl rand -hex 24`).
4. Build the image: `docker compose -f docker-compose.yml build backend`
5. Copy the data **before the app starts for the first time**, because the app fills an empty role catalogue (using `tools/postgres/copy-from-sqlite.js` from commit `32aa21d2`).
6. Start and check as in [`docker.md`](docker.md), "Updating the stack on the server", steps 5 and 6.
7. Run `backup.sh` and the restore drill. Backups are now `db-<date>.dump.age`. `backup.sh` deletes `*.age` files older than 14 days
   in `backups/`; other files there, such as `db-last.sqlite`, stay until someone deletes them.

**Going back:** stop the stack, check out the old commit, restore `.env`, tag `saps4hana-fullstack:sqlite` as `latest` and
start. `data/db.sqlite` is unchanged; everything written since the move is lost (role changes, notifications, drawings).

## What several instances broke, and the fix

SQLite's single connection hid these. Each has a test in `test/postgres/concurrency.test.js`.

| Problem | Fix |
| --- | --- |
| Two instances, or a manual sync, read SAP at the same time | The lease is taken in one conditional update, renewed while the sync runs, and needed by manual syncs too |
| The sync overwrote a revocation an administrator had just made | One writer of assignments at a time: `srv/authorization/assignmentLock.js` |
| One request was both approved and rejected | Same lock |
| Parallel grants of one role could create duplicates, which lock the user out; with the index alone they failed with HTTP 500 | Same lock, plus the unique indexes |
| Two workers claimed the same expired notification (double email) | The claim also checks the previous owner |
| A sync or an approval request reported success after PostgreSQL had rolled it back | Errors inside the transaction are no longer swallowed |

## When PostgreSQL restarts

The app keeps running and users stay signed in. Requests that need the database fail until it is back, and
`/health/ready` answers 503 meanwhile. `srv/common/PostgresService.js` makes this possible: `@cap-js/postgres` alone lets
one lost connection stop the server. If the app crashes during a SAP sync, the next sync can start after one minute; a
manual sync answers HTTP 409 until then.

A PostgreSQL that accepts connections but does not answer counts as lost, too (`srv/common/PostgresService.js`): a query
without an answer after 30 s ends its connection, its transaction is rolled back and the request fails; connecting is
given up after 10 s. Sign-in gives up after 5 s. Not limited: waiting for an advisory lock, streamed results, and the
schema deployment at start.

## Rules for schema changes

An older version must be able to start on the newer schema, or there is no way back:

- Add columns and tables, or make texts longer. Do not change a column's type or a key in the same release.
- Give a new required column a default. Otherwise the older version starts but cannot save to that table; it logs which.

## Known limits

- The assignment lock makes role changes and SAP sign-ins wait for a running sync's write phase. Each waiting request
  holds a database connection; when all 30 are taken, other requests wait too (up to 30 s, then they fail).
- `.npmrc` sets `legacy-peer-deps=true`, because `@cap-js/postgres` would otherwise bring the development tool
  `@sap/cds-dk` and its security findings into production installs. npm therefore no longer checks or installs peer
  dependencies: a package the project uses itself must be listed in `package.json`.
- Sessions are kept per instance (`srv/auth/sapSessionStore.js`), so two instances need sticky sessions at the proxy.
- One PostgreSQL container on one host is not high availability. A lost disk means restoring the last backup.
