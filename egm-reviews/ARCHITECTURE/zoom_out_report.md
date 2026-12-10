# Stage 5: Initial Zoom Out Review

Target: `docs/architecture/ARCHITECTURE.md` (lines 1..90, full file)
Date: 2026-12-10
GoldfishContext: `docs/decisions/ADR-0001-s4-centric-integration-facade.md` (linked from the target).
Reviewers, run in parallel, each in a fresh context, reading the repo read-only:
- `egm-zoom-out` (standard `zoom-out-standard`)
- `egm-inventive-catalyst` (Mode: REVIEW)

**Verdict (zoom-out): fails the zoom-out standard.** The document is well structured, and its list of MTA modules matches `mta.yaml`. But it describes the application as it was early on: a façade for purchase orders only, with no local data. A new team member would get the scope, the stored data and the security model wrong.

## Part A: Zoom-out reviewer (simplicity and scope)

### A1. 🔴 Blocker: the scope is out of date
- **Citation:** §1: "for querying and creating Purchase Orders against SAP S/4HANA". The §2 diagram lists only `C_PURCHASEORDER_FS_SRV` and `MM_PUR_PO_MAINT_V2_SRV`.
- **Problem:** `srv/` exposes about 18 CAP services, so the document covers about one twelfth of the system it claims to describe:
  - **MM:** purchase order
  - **SD:** sales inquiry, sales order, customer invoice, customer return
  - **LE:** outbound delivery
  - **WM:** handling unit, MIB label, packing instruction, quarantine label
  - **PM:** notification, maintenance, maintenance order
  - **Admin:** user management, SAP logs
  - **Other:** authorization, dashboard, AI
- **Recommendation:**
  - Rewrite §1 by business area: MM, SD, LE, WM, PM, Admin, AI.
  - In §2, show the S/4 side as "S/4HANA OData services, per module" and point to `srv/integration/s4hana/sapServiceRegistry.js` instead of listing every service.

### A2. 🔴 Blocker: the description of stored data is false, and no ADR covers the real local data
- **Citation:** §3 Persistence row: "Application-owned state only: administrator monitoring state (user lock and password expiry tables)". §4 makes the same claim for `saps4hana-db-deployer` and `saps4hana-db`.
- **Problem:** `db/schema.cds` also pulls in two more models:
  - `db/auth/authorization-schema.cds`, about 16 entities: Role, Right, RoleRight, UserRole, RoleScope, UserScope, AuthorizationPolicy, AuthorizationChangeRequest, AuthorizationAuditLog, SapUserDirectory, PrincipalIdentityMap and SapSyncState/Run.
  - `db/pm/maintenance-notification.cds`: NotificationAudit.

  The authorization store is what the current branch `v1-RoleRightFix` works on. No ADR mentions it. Readers will misjudge data ownership, backup and audit scope, and what removing the database would break.
- **Recommendation:**
  - Change the Persistence row to list three groups: monitoring state; the authorization store and its audit log; the PM notification audit.
  - Record why authorization data is stored locally, in a new ADR or an ADR-0001 addendum.

### A3. 🟡 Major: the "pure façade" claim hides the CAP authorization engine
- **Citation:** §1: "All business domain logic, master data, validation, and persistence are owned by the SAP S/4HANA backend."
- **Problem:** CAP runs its own authorization engine: `srv/auth/authorization/capEnforcer.js`, `srv/authorization/sapCapabilityMatrix.js` and `userRoleSync.js`, including row-scope filtering. This is the most security-critical logic in the system, and §1 hides it.
- **Recommendation:** Write: "S/4HANA is the system of record for all business documents and master data. CAP owns orchestration, authorization enforcement and application-level state." Add authorization enforcement to the CAP row in §3.

### A4. 🟡 Major: outbound connections are missing from the diagram
- **Citation:** §2 diagram: only "Destination / Connectivity Service → SAP S/4HANA Gateway".
- **Problem:** Two connections are missing:
  - **RFC**, through `srv/integration/s4hana/RfcClient.js`, which uses `node-rfc`. Its own header notes that SAP marks it as unsupported.
  - **The AI provider** behind `/odata/v4/ai` and `/ai/chat/stream`.
- **Recommendation:** Add both connections, with one sentence on the `node-rfc` support risk. Reuse the README mermaid diagram instead of keeping two diagrams that differ.

### A5. 🟡 Major: §5 lists roles that don't exist
- **Citation:** §5 "Tenant Isolation … (Viewer, Admin, PurchasingManager, FinanceViewer, …)".
- **Problem:**
  - `FinanceViewer` exists nowhere in `xs-security.json` or the code.
  - `xs-security.json` defines 14 role templates, including SalesRepresentativeNoBilling, SapLogsReader, MaintenanceUser/Viewer, SecurityAdmin, SecurityAuditor and BusinessAdmin. It also defines `Plant` and `WarehouseNumber` attributes.
  - `tenant-mode: dedicated` means single-tenant, not "tenant isolation".
- **Recommendation:**
  - Remove the role list and point to `xs-security.json`.
  - Describe the model instead: XSUAA scopes, plus Plant and WarehouseNumber attributes, plus the in-app role, right and scope store.
  - Rename the bullet to "Single-tenant (dedicated) XSUAA".

### A6. 🟢 Nit: the Approuter routes don't match `xs-app.json`
- **Citation:** §2: "/odata/v4/* /auth/*".
- **Problem:** There is no `/auth/*` route. Three routes are missing: `/ai/chat/stream`, `/sap/bc/lrep/*` and `/health`. `/health` is the only route that needs no login (`authenticationType: none`).
- **Recommendation:** List the real route groups, or point to `xs-app.json` and mention `/health` explicitly.

### A7. 🟢 Nit: the Presentation row names one endpoint
- **Citation:** §3: "communicates only with CAP via `/odata/v4/purchase-order/`".
- **Recommendation:** Write "via the Approuter (`/odata/v4/*`, `/ai/chat/stream`)".

### A8. 🟢 Nit: a change history inside the architecture table
- **Citation:** §3: "The Goods Receipt posting-attempt table was removed from the model on 2026-11-21".
- **Recommendation:** Remove the sentence. The ADR addendum already records this.

### A9. 🟢 Nit: the ADR link text claims more than the ADR now says
- **Citation:** §1: "Pure S/4HANA Integration Façade".
- **Problem:** ADR-0001's own addenda have already replaced "zero local persistence".
- **Recommendation:** Write "S/4-centric façade with limited application state".

### Areas with no findings
- Speculative features (YAGNI), premature optimization, rebuilding what already exists: none.
- Too much low-level detail: none, apart from A8.
- New architectural dead ends: none.
- **Not checked by this reviewer:** the S/4 service names inside each adapter, and how the AI provider connects (destination or otherwise).

## Part B: Inventive catalyst reviewer (false compromises)

In REVIEW mode this reviewer reports Major or Nit only; it does not raise Blockers.

### B1. 🟡 Major: "no local state" is a false either/or, and the code has already moved past it
- **Citation:** §1 "persistence … owned by the SAP S/4HANA backend"; §3 Persistence row; ADR-0001 Option A against Option B.
- **Problem:** The system needs local data that is not a business record, and it already stores it:
  - `NotificationAudit` is an idempotency log, with statuses PENDING, CREATED, UNCERTAIN_TIMEOUT, FAILED and ROLLED_BACK.
  - The authorization tables include rows marked `source = SAP_SYNC`, kept up to date by `sapSyncScheduler.js`. That contradicts the ADR's "nothing is cached or shadowed locally".
  - `sap-only-persistence-migration.md` still plans to remove the application database, which can no longer happen.
- **Proposed fix:** Replace "no persistence" with three classes of data, each with one owner:
  - (a) business documents: S/4 only;
  - (b) operational logs (idempotency, write outcomes): owned by the app, short-lived, deleted after a retention period;
  - (c) read-only copies of SAP data (SAP_SYNC authorization data): with a stated maximum age, and a sync that treats SAP as the winner.

  Update §3, add the HDI container to the §2 diagram, and update or replace ADR-0001.
- **Trade-offs:**
  - HANA becomes a permanent, declared dependency, and the goal of removing the database has to be dropped or rescoped.
  - The sync and cleanup jobs are more code to maintain.
  - With 2 production instances, running each scheduled job on only one instance (`CF_INSTANCE_INDEX`) becomes a correctness requirement.

### B2. 🟡 Major: an S/4 outage is accepted as a total outage
- **Citation:** §2: the CAP box lists only "Error Parsing". ADR-0001, Negative: "Backend Availability Dependency… No Local Offline Caching".
- **Problem:** The code already goes beyond the document, and none of this is described:
  - `srv/common/TtlCache.js` is used by the PO dashboard metrics, the sales-inquiry catalog readers and the authorization cache.
  - The production config sets `S4_RFC_TIMEOUT_MS: 30000` and `S4_RFC_MAX_CONCURRENT: 10`.
- **Proposed fix:** Document the rules for staying available when S/4 is slow or down:
  - a timeout and concurrency limit for each destination;
  - a circuit breaker on the Gateway, so users get a fast "S/4 unavailable" instead of 30-second waits piling up;
  - caching that may serve slightly old data, for master-data value helps only.

  Business documents stay live. S/4 still checks everything when a draft is activated.
- **Trade-offs:**
  - A value help may briefly show a supplier that was just blocked; activation then rejects it.
  - Circuit-breaker thresholds need tuning.
  - Each instance has its own cache, so the two instances may show slightly different value-help data.

### B3. 🟡 Major: a PO activation with no response can leave a stray draft or create a duplicate PO
- **Citation:** §5: "manages CSRF tokens and SAP session cookies across multiple sequential Gateway requests (Draft Create → Draft Activate)".
- **Problem:** In `PurchaseOrderAdapter.createPurchaseOrder`, if activation fails or gets no answer, the error is passed up, but:
  - nothing discards the stray draft (searching the adapter for "discard" finds nothing);
  - nothing records that the outcome is unknown, so retrying could create a second PO.

  PM already solves this with `UNCERTAIN_TIMEOUT`.
- **Proposed fix:**
  - Record an unanswered activation in the operational log from B1, with a request key.
  - Before any retry, check S/4 for the draft or the resulting PO.
  - Discard drafts left by a definite failure.
  - Use one shared pattern for PO and PM.
- **Trade-offs:**
  - More code.
  - One extra S/4 read for each unknown outcome.
  - Discarding drafts needs its own authorization, and must not discard a draft that was activated a moment later.

### B4. 🟢 Nit: the document describes a much smaller system, which hides shared problems
- **Citation:** §1, §2.
- **Problem:** The SD, PM, LE, WM and admin adapters, the RFC path and `S4_RFC_POOL_ENABLED` are not mentioned. Problems B1–B3 affect the whole system, but look like PO-only problems.
- **Proposed fix:** One diagram entry for each module and each connection type (OData, RFC), with each module's data class from B1.
- **Trade-off:** The document needs more upkeep.

**Not checked by this reviewer:** how `unansweredWrite` is shown in the UI, PM's reconciliation job, and how `TtlCache` keeps cached entries separate between users.

## Highest risks
1. **A2 / B1:** §3's description of stored data is wrong on the current branch, which is itself changing the authorization schema. A deployment or cleanup based on this document could misjudge what the database holds.
2. **B3:** a PO activation that gets no response has no record and no cleanup, so a retry may create a duplicate PO. This is a code risk, outside the document itself; it is reported here and nothing was changed.
