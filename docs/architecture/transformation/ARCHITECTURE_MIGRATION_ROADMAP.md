# Architecture migration roadmap

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Rules for every step:**
  - Incremental.
  - Existing SAP transactions keep working.
  - Each step has its own rollback.
  - Every live SAP write (including E2E Tier C) needs your written "go" per call (AGENTS.md).
  - Every step follows AGENTS.md: Inspect → Plan → Change → Test → Validate → Review → update `WORKSTATUS.md` → Report.

```mermaid
gantt
  dateFormat  X
  axisFormat  %s
  section Containment
  M0 P0 containment            :m0, 0, 1
  section Platform
  M1 Runnable self-hosted prod :m1, after m0, 2
  M2 Transaction executor      :m2, after m1, 4
  M3 Client factory + registry :m3, after m0, 2
  section Security
  M4 RBAC DB authority         :m4, after m1, 3
  M5 IdP + propagation (BLOCKED):m5, after m4, 4
  section Operations
  M6 Observability             :m6, after m2, 2
  M7 Docs + UI cleanup         :m7, after m4, 1
```

The bars show order only, not dates. Estimation is not part of this assessment.

## Order and dependencies

| Step | Depends on | Why this order |
|---|---|---|
| M0 | — | Stops the P0 data-integrity and identity leaks with small, local changes |
| M1 | M0 | Production must run a production profile before any identity or RBAC change is meaningful |
| M3 | M0 | The factory makes M2 simpler; independent of M1 |
| M2 | M1, M3 | Needs a durable DB (M1) and shared clients (M3) |
| M4 | M1 | Needs persistent sessions and the production profile |
| M5 | M4, SAP Basis | Mapping must already govern access before the sign-in switch |
| M6 | M2 | The correlation ID is stored on `TransactionAttempt` |
| M7 | M4 | The UI role cleanup depends on the DB authority |

---

## M0 — P0 containment (G-03, G-04, G-05)

The steps below run in this order. Each step lists **current component → target**, then the details.

1. **PM user-facing reads with system credentials → user identity**
   - **Current:** `allowSystemCredentials` in `MaintenanceOrderAdapter.js:752,779,803` (MAKT, T001L, CSKT), on user-facing reads.
   - **Target:** the user's identity. The status and order-type customizing reads (`:268,274,586`) go to an allowlisted, cached reference-data read.
   - **SAP impact:** users without MAKT/CSKT display authorization lose search results. This is correct under PFCG, but must be checked with real roles (READ-ONLY).
   - **Rollback:** revert the commit.
2. **SO POST and PO draft POST → `S4HttpClient.post`**
   - **Current:** both call raw `executeHttpRequest` with no timeout.
   - **Target:** route both through `S4HttpClient.post`, which adds the timeout and `unansweredWrite` mapping.
   - **SAP impact:** none to the payload.
   - **Rollback:** revert.
3. **SO read-back failure → UNCERTAIN**
   - **Current:** logged as success.
   - **Target:** returned as 504 `SAP_WRITE_NOT_CONFIRMED` carrying the order number.
   - **API compatibility:** the UI already handles `SAP_WRITE_NOT_CONFIRMED` (`blockSubmitIfNotConfirmed`).
4. **PO: no server guard → minimal server-side idempotency**
   - **Target:** a request key and a short-term attempt row. This is the start of `TransactionAttempt` and needs the DB from M1. If M1 is not done yet, ship the request key with an in-memory guard plus a `shortcut:` comment. Otherwise wait for M1.
   - **Read-back:** after activation, read via `C_PURCHASEORDER_FS_SRV` (already used for reads; `PurchaseOrderAdapter.js:94`).

| | |
|---|---|
| **Data migration** | None |
| **User authorization impact** | Step 1 only |
| **Testing** | Unit tests per adapter. Negative tests for timeout and read-back failure. Existing E2E dry run. Live proof of PO and SO read-back needs your go. |
| **Cutover condition** | Tests green; E2E dry run green; the reduced search results reviewed with a business user |

## M1 — Runnable self-hosted production (G-01, G-02 interim, G-13, G-15)

- **Current:**
  - `docker-compose.yml` defaults to production but runs development.
  - `compose.yaml` (BTP-like); 5 Dockerfiles.
  - In-memory sessions, CSRF secret and throttle.
- **Target:**
  - The `[selfhosted]` profile plus a guard.
  - One `compose.yaml`: Caddy, CAP, backup.
  - One Dockerfile.
  - `UserSession` and `LoginThrottle` tables.
  - File secrets; a separate encryption key.
  - CSP; a SIGTERM handler.
  - An encrypted backup job.
  - A CI image build and smoke test.
  - ADR-0005 accepted.
- **Steps:**
  1. Add the profile and guard.
  2. Add the session and throttle tables, keeping in-memory as a cache.
  3. Consolidate the compose files.
  4. CSP in report-only mode first, then enforce.
  5. Backup job and a restore drill.
  6. CI job.
  7. Retire the old files.
- **Data migration:**
  - Cut over existing data into PostgreSQL 18 (`postgres-data`) per `docs/deployment/postgresql.md` (completed `2026-12-17`).
  - Sessions are not migrated: users sign in once more.
- **API compatibility:** unchanged.
- **User authorization impact:**
  - Mocked users and dev issuer are gone in production.
  - Sign-in stays the SAP login (interim) until M5.
- **SAP impact:** none.
- **Testing:**
  - Container smoke test.
  - Full browser E2E (SAP-free) against the production profile.
  - A11y and performance suites.
  - Restore drill.
- **Rollback:** previous image and compose file; the DB backup is unchanged (additive tables only).
- **Cutover condition:**
  - The production profile serves all 25 routes in E2E.
  - The backup restores.
  - CSP enforced with no console violations.

## M3 — Client factory and executable registry (G-08, G-22, G-23)

- **Current:** about 25 `new RfcClient()` sites; the registry is documentation only.
- **Target:**
  - `S4ClientFactory`.
  - Registry fields: channel, rank, contract version, methods, system credentials.
  - A contract test.
  - Separate call and LUW timeouts.
  - Mock-shape tests.
- **Steps:** add the factory, migrate adapters one by one, then extend the registry and add the test.
- **Data migration:** none.
- **API compatibility:** none affected.
- **SAP impact:** none. Concurrency limits become global; check `S4_RFC_MAX_CONCURRENT` against the SAP dialog work processes (**Not verified**).
- **Testing:** existing unit and integration tests; the new contract test.
- **Rollback:** revert per adapter.

## M2 — SAP transaction executor (G-04, G-05, G-07, G-14)

- **Current:** five implementations; `NotificationAudit`.
- **Target:** `SapTransactionExecutor`, the `TransactionAttempt` table and a reconciler job ([integration §6](SAP_INTEGRATION_TARGET_ARCHITECTURE.md)).
- **Steps:**
  1. Executor plus table, behind a flag. Extracted from `HandlingUnitBapiWriter` and the PM notification service.
  2. Migrate flows one per release, in this order:
     - HU (reference implementation)
     - PM notification (migrate `NotificationAudit` rows)
     - PM order lifecycle
     - SD inquiry/return
     - SD order
     - MM PO
     - LE delivery/billing
     - SD invoice
     - DMS drawings
  3. Reconciler job. **Deferred** (owner decision 2026-12-18, `docs/audits/development-readiness-2026-12-18.md`): unresolved attempts are reconciled by hand with `tools/reconcile-tx-attempts.js` (`docs/runbooks/rollback-and-reconciliation.md` §6.7). The unused background job was removed; finding the document in SAP automatically needs a verified reference field per flow first.
  4. **M2b:** drawing content to DMS, once DMS originals are confirmed (**BLOCKED**).
- **Data migration:** `NotificationAudit` → `TransactionAttempt` with an idempotent script. Keep the old table for one release.
- **API compatibility:**
  - Actions are unchanged.
  - New required `Idempotency-Key` header, sent by the UI's shared `ODataClient.js`. Other clients (the Postman collection in `docs/api`) must add it.
  - Old clients without the key get 400. Introduce a release with *warn-only* first.
- **SAP impact:** none to payloads. Read-back adds one read per write.
- **Testing per flow:**
  - Unit tests: outcome classification.
  - Integration tests with fixtures for timeout before and after send, and for read-back failure.
  - E2E Tier C dry run.
  - **Live round trip per flow only with your written go.**
- **Rollback:** a per-flow flag back to the legacy path, kept until the flow is signed off.
- **Cutover condition per flow:** a live proof (with your go) shows CONFIRMED plus read-back, and a forced-timeout test shows UNCERTAIN, then RECONCILED.

## M4 — RBAC: database authority (G-06, G-09 – G-12, G-20)

- **Current:** `mapped` in production; non-atomic approvals; ungoverned mapping; best-effort audit; a lease that fails open.
- **Target:** ADR-0007 and ADR-0013.
- **Steps:**
  1. Governance fixes: atomic approval, mapping under four-eyes, mandatory audit, lease fails closed, `$count` scope. These carry no behaviour risk.
  2. `hybrid` shadow plus a comparison report.
  3. Seed and approve mappings and roles.
  4. Switch `APP_USER_ROLE_SOURCE=database`.
  5. Observe for one release.
  6. Retire `mapped`/`hybrid` and the env grants.
- **Data migration:** `PrincipalIdentityMap` → `IdentityMapping` (adds the issuer column). New `UserRole` rows from the comparison report.
- **User authorization impact:** none intended. The comparison report must be empty or each difference explicitly approved.
- **SAP impact:** none.
- **Testing:**
  - Existing authorization unit tests.
  - New concurrency test for approvals.
  - E2E `admin` suites.
  - Negative paths: unmapped user, locked user, expired role.
- **Rollback:** the env var back to `mapped`, until step 6.
- **Cutover condition:** an empty or approved diff; revocation lag measured.

## M5 — IdP sign-in and SAP principal propagation (G-02, G-03) — **BLOCKED**

**Blocked on:**
1. The IdP product and its OIDC client registration.
2. SAP Basis confirmation for client 220: X.509 certificate mapping for Gateway, SNC for RFC, CommonCryptoLib.

**Steps once unblocked:**
1. Internal CA and certificate issuer.
2. SAP trust configuration (SAP-side change, by Basis, outside this repository).
3. OData through X.509 for a pilot user, READ-ONLY first.
4. RFC through SNC for a pilot user, READ-ONLY.
5. OIDC sign-in for a pilot group.
6. All users.
7. Remove the password login and the per-user credential override.

| | |
|---|---|
| **User authorization impact** | SAP logs show real users for every call. Users who relied on the technical user see PFCG denials; their PFCG roles must be fixed first. |
| **Rollback** | Interim login kept behind a flag until step 7 is signed off |
| **Cutover condition** | Every route works for the pilot group as their own SAP user; no stored SAP password remains |

## M6 — Observability (G-17)

- **Steps:**
  1. JSON logs.
  2. Correlation ID at the edge, passed to SAP OData.
  3. Correlation ID stored on attempts and audit.
  4. `/metrics` plus a dashboard or alert rule for UNCERTAIN attempts and sync lag.
- **Rollback:** configuration only.

## M7 — Docs and UI cleanup (G-18, G-21, G-24)

- **Steps:**
  1. ADR-0011 reconciliation.
  2. Remove UI hard-coded role lists.
  3. Replace the inline `start` launcher with a script file.
  4. Move root reports into `docs/`.
- **Testing:** the E2E shell and admin suites; the e2e coverage matrix test.

---

## Decisions needed from you before execution

| # | Decision | Recommendation |
|---|---|---|
| D-1 | Accept ADR-0003 … ADR-0013 (individually) | Accept all; 0006 accepted as target with M5 blocked |
| D-2 | Freeze BTP and amend the AGENTS.md security section | Yes |
| D-3 | SAP sync proposes rather than grants roles (R-1) | Propose + approve |
| D-4 | Name the IdP product and the SAP Basis contact for principal propagation | — |
| D-5 | Confirm SAP DMS as master for supplier drawing files | — |
| D-6 | Backup frequency and off-host target | Hourly + daily ×30, off-host |
| D-7 | UI5 runtime from CDN or vendored (CSP and offline) | Vendored for production |
