# Stage 5: Initial Zoom Out Review

Target: `docs/decisions/ADR-0001-s4-centric-integration-facade.md` (lines 1..66, full file)
Date: 2026-12-10
GoldfishContext: none. The target has no Markdown links.
Reviewers, run in parallel, each in a fresh context, reading the repo read-only:
- `egm-zoom-out` (standard `zoom-out-standard`)
- `egm-inventive-catalyst` (Mode: REVIEW)

Files the reviewers checked:
- `db/schema.cds`, `db/pm/maintenance-notification.cds`, `db/auth/authorization-schema.cds`
- `docs/decisions/sap-only-persistence-migration.md`
- `mta.yaml`
- `srv/common/TtlCache.js` and the files that use it

**Verdict (zoom-out): fails.** One Blocker, 4 Majors and 3 Nits. The original decision, "zero local database persistence", has been weakened by three addenda, and the database has grown well past what the latest addendum describes.

## Part A: Zoom-out reviewer (simplicity and scope)

### A1. 🔴 Blocker: most of the database is not approved by the ADR, including copies of SAP data
- **Citation:** the 2026-11-21 addendum: "Its remaining purpose is administrator monitoring state …". The 2026-09-14 Decision: "nothing is cached or shadowed locally".
- **Problem:** `db/schema.cds` (lines 27–31) also loads two models the ADR never mentions:
  - `db/pm/maintenance-notification.cds`: `NotificationAudit`, a log used to prevent duplicate posts.
  - `db/auth/authorization-schema.cds`, about 17 entities:
    - a catalog of roles, rights and resources (`Role`, `Right`, `RoleRight`, `Resource`, `RightResource`);
    - user role assignments and plant/warehouse scopes (`UserRole`, `RoleScope`, `UserScope`);
    - `AuthorizationPolicy`;
    - a four-eyes approval queue (`AuthorizationChangeRequest`);
    - `AuthorizationAuditLog` and `CatalogueSeedLedger`;
    - `SapUserDirectory`, a copy of SAP's USR02 user master;
    - `PrincipalIdentityMap`;
    - `SapSyncState` and `SapSyncRun`.

  `SapUserDirectory` and the `UserRole` rows marked `SAP_SYNC` are local copies of SAP data that drive access decisions. Together with the audit log and the approval queue, this is most of Option B, which the ADR rejected ("audit logs, or approval workflows"). The project has moved toward Option B without ever deciding to.
- **Speculative feature (YAGNI):** `Right` is commented "Permission catalog for future local role-right administration", next to SAP's PFCG roles and the XSUAA role collections the platform already provides.
- **Recommendation:** write ADR-0002, "Application database scope", that decides explicitly:
  1. why role and scope data is stored locally instead of read live from PFCG/AGR_1252 plus XSUAA;
  2. how old `SapUserDirectory` may get, and what happens when the sync fails;
  3. why `NotificationAudit` is needed.

  Mark ADR-0001 "Superseded in part by ADR-0002". If the local authorization model can't be justified against the platform's own role handling, remove it rather than documenting it.

### A2. 🟡 Major: Consequences and Compliance contradict `mta.yaml`
- **Citation:** "no `saps4hana-db-deployer` module or `com.sap.xs.hdi-container` resource is required"; Compliance: "`mta.yaml` defines modules for `approuter`, `srv` (CAP), and `fiori-app`".
- **Problem:**
  - `mta.yaml` contains `saps4hana-db-deployer` (type `hdb`, around line 111) and `saps4hana-db` (`com.sap.xs.hdi-container`, `hdi-shared`, around line 169), and `srv` binds to it (line 49).
  - The header of `db/schema.cds` is also out of date.
- **Recommendation:** In the new ADR, list the real modules, resources and schema files. In ADR-0001, strike out or footnote the bullets that were withdrawn.

### A3. 🟡 Major: the context is purchase orders only
- **Citation:** "Full-Stack Purchase Order application"; the Decision names only `C_PURCHASEORDER_FS_SRV` and `MM_PUR_PO_MAINT_V2_SRV`.
- **Problem:** The addenda themselves mention sales, deliveries, journal entries, stock, batches, warehouse and PM. Apart from POs, the reader can't tell what "single source of truth" covers.
- **Recommendation:** State the rule as a principle: "every business document is owned by S/4; the app database may hold only these kinds of operational data: …".

### A4. 🟡 Major: the addenda were edited in place and are out of date order
- **Citation:** "Addendum (2026-09-14, Updated 2026-11-20)". The 2026-11-05 addendum comes after the 2026-11-21 one. "… is historical where it speaks of posting attempts".
- **Problem:** The rewrite on 2026-11-20 replaced the original reasoning, so that history is lost. An ADR is only a reliable record if its addenda are added and never rewritten.
- **Recommendation:**
  - Freeze ADR-0001, apart from a status line pointing to the new ADR.
  - Record the current state once, in the new ADR.
  - Add only new addenda from now on, in date order.

### A5. 🟡 Major: the plan to remove the database no longer works
- **Citation:** the 2026-11-05 addendum: the lock tables "must move with the rest when the application database is removed (`sap-only-persistence-migration.md`)".
- **Problem:** The migration doc names the monitoring tables as the only remaining blocker. Removing the database would also mean moving or dropping the whole authorization model and `NotificationAudit`.
- **Recommendation:** The new ADR either commits to a small, defined application database kept permanently (the simpler and more honest choice), or lists every table that blocks removing it.

### A6. 🟢 Nit: dead text about the queue
- **Citation:** "`getQueueSummary` reports `StoreAvailable: false`"; "Queued items are always marked `QUEUED` / `FAILED`".
- **Recommendation:** Delete it, or shrink it to one line, when freezing the ADR.

### A7. 🟢 Nit: cleanup detail for the leftover table
- **Citation:** "`SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT` stays in the container until an explicitly approved cleanup …".
- **Recommendation:** Link to `docs/decisions/goods-receipt-database-cleanup-plan.md` instead.

### A8. 🟢 Nit: a cost claim with no evidence
- **Citation:** "the marginal cost is nil where the subaccount already runs a HANA Cloud instance".
- **Recommendation:** Name the environments that share an instance, or drop the claim.

### Areas with no findings
Premature optimization, and rebuilding what already exists (in the ADR text): none.

**Not checked by this reviewer:** whether production runs the authorization model in `enforce` or `shadow` mode. That decides how urgent A1 is.

## Part B: Inventive catalyst reviewer (false compromises)

### B1. 🟡 Major: the choice is all or nothing (Option A vs Option B), so local data keeps returning without being recorded
- **Citation:** Context, Option A vs B. Decision: "zero local database persistence". The 2026-09-14 addendum: "nothing is cached or shadowed locally". The 2026-11-21 addendum: "monitoring state only".
- **Problem:** Because the rule is "zero", every real need for stored data becomes another addendum, and later falls out of step with the code:
  - `NotificationAudit` has statuses PENDING, UNCERTAIN_TIMEOUT and ROLLED_BACK. It is the same protection against duplicate posts that the 2026-11-21 addendum says was removed together with Goods Receipt.
  - The local authorization model and `SapUserDirectory` / `SAP_SYNC` contradict "SAP stays the system of record for users and locks".
- **Proposed fix:** Replace the yes-or-no rule with three kinds of data:
  - (a) SAP business documents: never stored locally.
  - (b) Operational data owned by the app (duplicate-post protection, alert deduplication, the approval queue, the app's own audit log): stored locally on purpose.
  - (c) Copies of SAP data: allowed only with a named sync source, a maximum age, and a rule to fail closed when the copy is too old.
- **Trade-offs:**
  - Every new table must be classified.
  - Kind (c) needs a staleness target and monitoring of the sync.
  - "Single source of truth" narrows to business documents.

### B2. 🟡 Major: "real-time accuracy" is used to rule out caching, but the code already caches
- **Citation:** Positive: "Real-Time Accuracy: Eliminates stale data issues". Negative: "No Local Offline Caching … via specific middleware services if needed in future phases".
- **Problem:** `srv/common/TtlCache.js` is already used, with no separate middleware:
  - `PurchaseOrderAdapter.js`: 30 s metrics, 5 min master-data counts;
  - `MaintenanceNotificationAdapter.js`: 5 min value helps;
  - `MaintenanceOrderAdapter.js`: 10 min plants and order types;
  - `authorizationCache.js`: an authorization cache that changes with the policy version.

  None of this is recorded or governed.
- **Proposed fix:** Record a caching policy by type of data:
  - transactions always go live to SAP;
  - master data and value helps may be cached per user (this already exists);
  - optionally, keep serving cached value helps while they refresh, so forms keep working during short Gateway outages.
- **Trade-offs:**
  - A value help can be out of date for up to one cache period.
  - Each instance uses its own memory, and 2 production instances can show different values.
  - Each cache key must include the user's authorization scope, so that cached data does not leak between users.

### B3. 🟡 Major: losing SAP is accepted with no defence
- **Citation:** Negative: "Backend Availability Dependency: Read and write capabilities depend directly on S/4HANA Gateway availability …".
- **Problem:** The ADR records no circuit breaker, no limit on retries, and no rule for telling a timeout apart from a rejection. PM's `UNCERTAIN_TIMEOUT` shows the codebase already meets the hardest case, a write whose result is unknown, but each feature handles it on its own.
- **Proposed fix:**
  - Add a circuit breaker on the SAP destination, so users get a fast, clear "SAP unavailable" instead of waiting for timeouts.
  - Use one rule for uncertain writes, already used for PM: claim, then call; on timeout mark UNCERTAIN, then read SAP to settle the outcome.
- **Trade-offs:**
  - Breaker thresholds need tuning per destination.
  - Settling an uncertain write needs a reliable SAP key to read back each document type, and not every BAPI or OData service has one.
  - It needs the local data that B1 asks to approve.

### B4. 🟢 Nit: the ADR contradicts itself and the deployed setup
- **Citation:** Positive ("no `saps4hana-db-deployer` …"); Compliance; the 2026-11-05 addendum.
- **Problem:** The same problems as A2, A4 and A5. Also, the tables for the approval queue, the audit log and the sync lease are unlikely to move into SAP Z tables through transports.
- **Proposed fix:** Mark the original Consequences and Compliance as superseded, put the addenda in date order, and drop or rescope the goal of removing the database.
- **Trade-off:** Rewriting an accepted ADR should be done by superseding it, so the audit trail is kept.

**Not checked by this reviewer:**
- how the TTL caches behave at runtime;
- whether `NotificationAudit` really records a claim before the SAP call;
- whether a circuit breaker exists outside `srv/`.

## Highest risk
The ADR's claim of "zero local persistence / nothing shadowed" no longer matches what is deployed. A compliance or data-residency check that relies on it would get the wrong answer.

## Agreement with earlier reviews
These findings match the reviews of `ARCHITECTURE.md`:
- Stage 5: A2 and B1–B2.
- Stage 8: Z6, which recommends writing ADR-0002 first.
