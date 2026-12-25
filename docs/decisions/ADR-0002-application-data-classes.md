# ADR-0002: Application data classes and the app database

## Status
**Accepted** (2026-12-11, repository owner). Supersedes the data-storage parts of
[ADR-0001](ADR-0001-s4-centric-integration-facade.md) ("zero local database persistence", the "no HDI container"
cost and topology arguments, and its addenda) and the database-removal goal of
[`sap-only-persistence-migration.md`](sap-only-persistence-migration.md).

## Context
ADR-0001 decided that the app stores nothing locally. Since then the app has an HDI container (`saps4hana-db`,
`mta.yaml`) and a CAP model ([`db/schema.cds`](../../db/schema.cds)) that holds the authorization store, the PM
notification audit and admin monitoring state. Authorization reads that store on every request, so "zero local
persistence" no longer describes the system, and removing the database would lock every user out.

## Decision
The app database is a permanent, required part of the application (user decision, 2026-12-11). Its data falls in three classes:

1. **SAP business documents: never stored locally as a master copy.** Short-lived in-memory read caches are allowed
   (per user, `currentCacheScope`); stored copies are not. S/4HANA stays the system of record.
2. **Operational data owned by the app:** the authorization catalogue and assignments, the four-eyes change queue,
   the authorization audit log, the signed-in sessions (`AppSession`) and the failed sign-in counters
   (`AppLoginThrottle`) (all `db/auth/`), the PM notification audit (`db/pm/`), admin monitoring (`db/admin/`)
   and, since [ADR-0008](../architecture/transformation/ARCHITECTURAL_DECISION_RECORDS.md) (accepted 2026-12-17), the SAP write attempts (`db/tx/`, `TransactionAttempt`): request key, user, hash of the request, outcome
   and SAP document number, not the document itself.
   Also the supplier drawings of maintenance orders (`db/pm/supplier-drawing.cds`): file content, review status and audit.
   **Exception to class 1:** the file is checked in to SAP DMS at upload, and the app keeps its own copy, which preview and
   download read. A later change to the document in SAP does not reach that copy.
3. **Copies of SAP data:** `SapUserDirectory` and the `UserRole` / `UserScope` rows written by the SAP sync. Each has
   one source, the SAP sync (`srv/authorization/userRoleSync.js`).

## Consequences
- **The database is a second single point of failure, next to S/4HANA.** Authorization fails closed without it: no
  database or any lookup error gives 403 (`srv/auth/authorization/capEnforcer.js`, `authorizeCapRequest`); `AuthService`
  is exempt from `capEnforcer` itself, though its sign-in handler (`srv/auth-service.js`) still reads `SapUserDirectory`
  and `UserRole` from the database, and `/health/ready` answers 503.
- **Class 3 can be out of date.** Stale `SapUserDirectory`, `UserRole`, and `UserScope` rows can keep removed SAP
  access alive (not only block it): a user who is locked in SAP, has a role/org scope removed in SAP, or has no directory
  row yet keeps app access until the next successful lock-verified sync (`isSapUserLifecycleBlocked` returns false without
  a row). In addition, the HTTP `USERSERVICE` fallback sync (`lifecycleVerified: false`) cannot read SAP locks or expiry
  dates; it does not advance `SapSyncState.lastLockVerifiedAt`, logs a warning, and causes `/health/dependencies` (`sapSync`)
  to report `LOCKS_UNVERIFIED` once stale. **No maximum age is set (repository owner, 2026-12-11):** locking a user or
  removing access in SAP takes effect in the app at the next successful lock-verified sync; this risk is accepted.
- **Personal data, retention (repository owner, 2026-12-11):**
  - `SapUserDirectory` (names, e-mail addresses, lock and validity data): at each successful full sync, the personal data
    of users that no longer exist in SAP is cleared (name, e-mail, profiles, capabilities, validity dates, warnings).
    The row itself stays, with its principal id, user name and `DELETED` status, because it is what blocks the user:
    without a row, `isSapUserLifecycleBlocked` returns false and a user whose roles come from the IdP token would get
    access again (repository owner, 2026-12-11; this replaces the earlier rule of removing the row).
    A full sync aborts without clearing or marking users `DELETED` when SAP returns 0 users (`EMPTY_SAP_SNAPSHOT_ABORTED`)
    or when the user count drops sharply below the existing directory (`SHARP_USER_DROP_ABORTED`: >50% drop when ≥10
    existing SAP users, configurable via `SAP_SYNC_MAX_USER_DROP_RATIO` / `SAP_SYNC_MIN_DROP_BASELINE`).
  - Authorization audit log (principal ids): rows older than 1 year are deleted at each successful full sync.
  - SAP write attempts (`TransactionAttempt`, user ids): finalized rows (`CONFIRMED` or `REJECTED`) not updated for 1 year are
    deleted after each successful full sync (repository owner, 2026-12-15; status filter added 2026-12-17). `PENDING` and
    `UNCERTAIN` rows are never purged automatically; the repository owner reviews them periodically against SAP before any
    manual cleanup. If the purge fails, it is logged and the sync still counts.
  - PM notification audit (`NotificationAudit`, creator ids), lock notifications (`UserLockNotification`, names and IP addresses),
    and password-expiry notifications (`UserPasswordNotification`, names): rows older than 1 year are deleted after each
    successful full sync (repository owner, 2026-12-17; `NotificationAudit` preserves `PENDING` and `UNCERTAIN_TIMEOUT`
    rows, purging only `CREATED`, `FAILED`, or `ROLLED_BACK`).
  - Supplier drawing files and their audit rows (user ids): kept with no time limit (repository owner, 2026-12-15), because
    preview and download read the app's copy. The database grows with every upload. **Operational bound (repository owner,
    2026-12-17):** monitor host disk usage (alert at 80% used) and review this storage decision if the database reaches 1 GB.
  - Operational retention purges run in `purgeExpiredRecords` (`srv/authorization/userRoleSync.js`), called by the SAP
    sync timer (`srv/authorization/sapSyncScheduler.js` `runRetentionIfDue`) at most once an hour, whatever the sync
    result: an SAP outage, backoff or delta sync no longer stops them. With the automatic sync off
    (`SAP_SYNC_ENABLED=false`, or not production and role source `mapped`) they do not run.
- **Removed Goods Receipt table:** the old attempt table stays in containers that have it; its cleanup is in
  [`goods-receipt-database-cleanup-plan.md`](goods-receipt-database-cleanup-plan.md).
- **Where the database lives:** the self-hosted Docker stack, the production target since
  [ADR-0005](ADR-0005-self-hosted-production-btp-frozen.md), uses PostgreSQL 18 (volume `postgres-data`; cutover from SQLite on `sapserver` completed `2026-12-17`). It holds the authorization store, so losing it locks every user out: it must be backed up
  ([`docker.md`](../deployment/docker.md)). Local development and tests also use PostgreSQL 18. The HANA HDI container belongs to the frozen BTP setup.
- **Backup & recovery policy (H5, repository owner, 2026-12-18):**
  - **Owner:** Repository Owner + IT / Server Admin (shared).
  - **Recovery targets:** **RPO = 24 hours** (daily encrypted `backup.sh` run), **RTO = 2 hours**.
  - **Off-server copy (`N5`):** IT copies `/opt/sap/backups/*.age` off-server daily (safe to copy, encrypted with `age`; private key kept off-server).
  - **Failure alerting:** `healthcheck.sh` checks that `db-*.dump.age` is fresher than `26` hours (`-mmin -1560`), and root cron `MAILTO` alerts on any `backup.sh` or `healthcheck.sh` failure output.

## Alternatives
- **Authorization from live SAP PFCG data and XSUAA only, with no local store:** not chosen because it cannot express
  the app's row scope by plant and warehouse number or its four-eyes approval of authorization changes (repository owner, 2026-12-11).
- **Storing the app's data in SAP custom (Z) tables:** the reason it was not chosen is not known (repository owner, 2026-12-15).

## Open items (not decided here)
None.
