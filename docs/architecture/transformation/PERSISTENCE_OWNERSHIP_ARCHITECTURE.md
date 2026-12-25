# Persistence ownership architecture

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Builds on:** ADR-0002 (`docs/decisions/ADR-0002-application-data-classes.md`), which stays valid.
- **Principle:** SAP is the system of record for business documents and master data. The app database keeps only state that SAP does not hold and that the app cannot safely rebuild.

## 1. Data classes (ADR-0002, extended)

| Class | Meaning | Allowed locally? | Examples |
|---|---|---|---|
| C1 Business data | Documents, master data | **No.** Read from SAP each time. | POs, orders, notifications, drawings (file content) |
| C2 Security and governance | RBAC, identity mapping, approvals, audit | **Yes, authoritative** | `authorization.*` |
| C3 Operational state | Monitoring, notifications, sync cursors, leases | **Yes, rebuildable** | `admin.*`, `SapSyncState` |
| C4 Transaction control (new) | Idempotency, correlation, reconciliation | **Yes, authoritative for the attempt; never for the document** | `TransactionAttempt` (target), `NotificationAudit` (today) |
| C5 Session (new) | Server-side sessions, login throttle | **Yes, short-lived** | target `UserSession`, `LoginThrottle` |

## 2. Entity-by-entity assessment

| Entity (file) | Class | Needed? | Target |
|---|---|---|---|
| `authorization.Role`, `Module`, `Resource`, `Right`, `RoleRight`, `RightResource` (`db/auth/authorization-schema.cds:4-38`) | C2 | Yes: the catalogue | Keep |
| `UserRole`, `RoleScope`, `UserScope` (`:44-86`) | C2 | Yes: the assignments | Keep; add `approvedBy` and `status` (`PROPOSED`/`ACTIVE`) if R-1 is accepted |
| `AuthorizationPolicy` (`:89`) | C2 | Yes: mode and cache stamp | Keep |
| `AuthorizationChangeRequest` (`:103`) | C2 | Yes: four-eyes | Keep; add `expiresAt`; status `APPLYING` for the atomic claim (G-09) |
| `AuthorizationAuditLog` (`:125`) | C2 | Yes: security audit | Keep; becomes the single audit table (also SAP lock/unlock and transaction outcomes, G-11) |
| `CatalogueSeedLedger` (`:147`) | C2 | Yes | Keep |
| `SapUserDirectory` (`:161`) | C3 (copy of SAP) | Yes: fast lifecycle check per request | Keep; rebuilt by sync |
| `PrincipalIdentityMap` (`:189`) | C2 | Yes: identity | Evolve to `IdentityMapping` (issuer + subject); four-eyes |
| `SapSyncState`, `SapSyncRun` (`:206`, `:231`) | C3 | Yes | Keep |
| `admin.UserPasswordSnapshot`, `UserPasswordNotification`, `PasswordExpiryMonitor` (`db/admin/password-expiry.cds:10-46`) | C3 | Yes: dedupe of e-mails | Keep |
| `admin.UserLockSnapshot`, `UserLockContext`, `UserLockNotification`, `UserLockMonitor` (`db/admin/user-lock.cds:9-51`) | C3 (+ C2 for `UserLockContext`, who and why) | Yes | Keep; who/why also written to the audit log |
| `pm.NotificationAudit` (`db/pm/maintenance-notification.cds:7`) | C4 | Yes | Migrate rows into `TransactionAttempt` (flow = `PM_NOTIFICATION_CREATE`), then retire |
| `pm.SupplierDrawing` (`db/pm/supplier-drawing.cds:9`) | Metadata C4/C3; **`contentBase64` (`:21`) is C1** | Metadata yes; content **no** | Keep metadata and workflow state; content to SAP DMS. **BLOCKED** until DMS originals are confirmed (G-14). |
| `pm.SupplierDrawingAudit` (`:37`) | C2 | Yes | Merge into the audit log, or keep as a domain audit view |
| (removed) `GoodsReceiptPostingAttempt` | — | — | Physical table retained per `docs/decisions/goods-receipt-database-cleanup-plan.md`; drop only by that plan |
| **New** `TransactionAttempt` | C4 | Yes | Key: idempotency key + flow. Fields: user, correlation ID, payload hash, status, SAP doc no., SAP messages, timestamps, reconciliation result. |
| **New** `UserSession` | C5 | Yes (G-02 interim and target) | Session ID hash, subject, expiry, idle timeout. Ciphertext only in the interim; token reference in the target. |
| **New** `LoginThrottle` | C5 | Yes (interim) | Counters per user and IP |

**Minimum durable local persistence.** C2 + C3 + C4 + C5 above. Nothing in C1. In-memory state may be used only as a cache in front of these tables, never as their substitute.

## 3. Database technology

| Option | Fit for single host | Notes |
|---|---|---|
| **PostgreSQL 18 (`@cap-js/postgres`)** | Good (selected) | Production database on `postgres-data` (`docker-compose.yml`), local dev (`5434`), and CI/tests. Online `pg_dump` encrypted with `age` (`backup.sh`). Replaces former SQLite setup (`2026-12-17`). |
| SQLite (retired) | Replaced | Retired on `2026-12-17` in favor of PostgreSQL 18 due to single-writer contention and multi-instance locking limits. |
| HANA HDI | No (self-hosted) | BTP only; frozen with ADR-0005 |

**Portability rules**
- CDS types only.
- No dialect-specific SQL in handlers outside `db/postgres/indexes.sql`.
- The unique constraints the executor relies on (`TransactionAttempt` key) are declared in CDS (`@assert.unique`).

## 4. Backup, restore, retention

- **Backup:**
  - An online backup every N hours. N is your call; proposal: hourly, plus daily kept 30 days.
  - The backup file is encrypted (age/GPG) and copied off-host.
  - `.env` and certificates are **not** in the same archive (fix for `backup.sh`).
- **Restore drill:** restore into a scratch container and run `/health/ready` plus an authorization read, quarterly. Record the result in `WORKSTATUS.md`.
- **Before each release:** take a backup taken before migration, kept for rollback.
- **Retention:**
  - ADR-0002 rules stay: personal data of deleted users is cleared; audit is kept 365 days.
  - Add: `TransactionAttempt` kept 365 days (audit-linked); `UserSession` purged on expiry; `LoginThrottle` after 24 h.

## 5. Schema evolution

- CDS deploy on start (`srv/common/databaseDeploy.js`) applies additive schema changes to PostgreSQL 18 at startup. Additive changes only within a release.
- Destructive changes (drop or rename) use a two-release pattern: (1) stop using, (2) drop. Each is recorded in an ADR addendum, as the Goods Receipt cleanup did.

## 6. Complexity and risk

| Change | Complexity | Risk |
|---|---|---|
| `TransactionAttempt` + migration of `NotificationAudit` | M | M (data migration of PM rows) |
| `UserSession` / `LoginThrottle` | S | L |
| Drawing content to DMS | M | M (**BLOCKED**) |
| Backup and restore hardening | S | L |
