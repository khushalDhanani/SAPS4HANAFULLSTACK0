# PostgreSQL

The application's own data (roles, scopes, sync state, notifications, drawings) is in PostgreSQL 18, on `sapserver`
since 2026-12-17.

| Where | Database |
| --- | --- |
| Self-hosted production | service `postgres` in `docker-compose.yml`, volume `postgres-data` |
| Local development | the same service on `127.0.0.1:5434`: `docker compose -f docker-compose.yml up -d postgres` |
| Tests and browser tests | a throwaway container, one database per test file; Docker must be running |

The app creates and upgrades its schema at start (`srv/common/databaseDeploy.js`). CAP applies only differences and stops on
a change that would lose data. `db/postgres/indexes.sql` adds the unique indexes CDS cannot express. All of it is one
transaction. When a table to be changed is in use, the upgrade gives up after 2 s, so that users' queries do not queue up
behind it, and tries again up to 12 times; after that the new version does not start and the old one stays.

`POSTGRES_PASSWORD` in `.env` is required. The database keeps the password it was created with: to change it, run
`ALTER USER` in the database as well.

## What several instances broke, and the fix

Each has a test in `test/postgres/concurrency.test.js`.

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

An older version must be able to start on the newer schema, or there is no way back. During a deployment the older version
also keeps reading and writing for about a minute after the newer one has changed the schema:

- Add columns and tables. Do not change a column's type or a key in the same release.
- Make a text longer only in a table without a view on it. PostgreSQL refuses it for a column that a view uses, and the
  app stops at start; such a change needs a migration of its own. Try it on a copy of the live structure first.
- Never remove an entity that has a table, or one of its columns, from the model, also not an unused entity inside a
  service. CAP refuses to drop it: the app still starts, but the next release with a new table or column stops at start,
  and one that only makes a text longer starts without applying it. Keep the entity, and hide an unused service entity
  with `@cds.api.ignore`. Dropping a table for good needs the owner's approval and a migration of its own. Entities with
  `@cds.persistence.skip` have no table and may be removed.
- Add each new table or column to `test/integration/deployedSchema.json`; `retainedTables.test.js` compares the model with it.
- Give a new required column a default. Otherwise the older version starts but cannot save to that table; it logs which.

## Known limits

- Sign-ins that are with SAP are counted in `AppLoginThrottle` under keys starting with `p:`, over all backends. A backend
  that dies during a sign-in leaves its place taken for up to 3 minutes after the user's last attempt.
- Building a new index on a large table still blocks saving to that table while it is built: deploy such a release in a
  quiet time.
- The assignment lock makes role changes and SAP sign-ins wait for a running sync's write phase. Each waiting request
  holds a database connection; when all 30 are taken, other requests wait too (up to 30 s, then they fail).
- `.npmrc` sets `legacy-peer-deps=true`, because `@cap-js/postgres` would otherwise bring the development tool
  `@sap/cds-dk` and its security findings into production installs. npm therefore no longer checks or installs peer
  dependencies: a package the project uses itself must be listed in `package.json`.
- Backends share the saved sessions, so the proxy needs no sticky sessions. Each also keeps a copy in memory
  (`srv/auth/sapSessionStore.js`): a sign-out on one ends the session on the other within a minute of use. Two backends run
  together only during a deployment ([ADR-0009](../decisions/ADR-0009-deployment-without-interruption.md)).
- One PostgreSQL container on one host is not high availability. A lost disk means restoring the last backup.
