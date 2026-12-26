# BTP Runbook (frozen): Application Rollback & SAP Transaction Reconciliation Procedures

> **Not for the production server.** Production is self-hosted Docker (ADR-0005); this runbook is for BTP Cloud Foundry,
> which is frozen. To go back to the previous version on SAPSERVER, use section 6 of
> [`sapserver-update-checklist.md`](../deployment/sapserver-update-checklist.md). To restore a backup, use
> "Backups and restore drill" in [`docker.md`](../deployment/docker.md).
> **Never run `cds deploy` from section 5.2 on the server's database:** it drops and recreates the tables.
> **Exception:** section 6.7 (unresolved SAP write attempts) applies to the self-hosted server.

> **Decommission note (2026-11-21):** the Goods Receipt feature (movement 101) was removed from this application on branch `feature01`. Passages below that describe Goods Receipt screens, the `/odata/v4/goods-receipt` service, `GoodsReceipt*` code or the posting-attempt store are historical: that code no longer exists. See `WORKSTATUS.md` (entry "Goods Receipt feature removal"). The `/odata/v4/tr-to` calls and the `TrToAdapter.js` behaviour in sections 6.2 to 6.5 are historical too: that service no longer exists. The SAP GUI steps in those sections do not depend on it.

**Document ID:** RUNBOOK-PROD-004  
**Classification:** Enterprise Production Assurance  
**Target Architecture:** SAP BTP Cloud Foundry + SAP HANA Cloud + SAP S/4HANA (AnyPremise / Cloud)  
**Applicable Movement Types:** 101 (Goods Receipt against Inbound Delivery), 311 (SLoc Transfer), 301 (Plant Transfer)  

---

## 1. Executive Summary & Architecture Context

Per [ADR-0001: S/4HANA-Centric Integration Façade](../decisions/ADR-0001-s4-centric-integration-facade.md), this application operates as a **pure integration façade**:
1. **SAP S/4HANA is the Single System of Record (SoR)** for all business transactions, document numbering, inventory valuation, and warehouse bin quant balances across DDIC transparent tables (`RKPF`, `RESB`, `LTBK`, `LTBP`, `LTAK`, `LTAP`, `MATDOC`, `MARD`, `LQUA`, `AFKO`).
2. **CAP Persistence (HDI Container)** owns only application-level logs: the in-flight Goods Receipt posting attempts (`saps4hana.wm.GoodsReceiptPostingAttempt`).
3. **Zero Synthetic State**: The application never generates synthetic document numbers, never fakes transaction success, and never stores business documents in local tables as substitutes for SAP persistence.

When production incidents occur (such as network partitioning, SAP Gateway work process exhaustion, incomplete multi-step WM staging, or failed MTA deployments), operators must execute the standardized rollback and reconciliation procedures defined in this runbook.

---

## 2. Post-Deployment Smoke Testing & Readiness Criteria

Following any Cloud Foundry deployment, MTA upgrade, or maintenance window, execute the automated verification test suites before opening traffic to end users.

### 2.1 Automated Smoke Test Runner (`tools/smoke-test-deployment.js`)

Run the smoke test runner against the CAP service route. The health endpoints are registered on the CAP service; the current approuter routes do not forward `/health` or `/health/ready`. Find the deployed service route with `cf app saps4hana-srv`.

```bash
# Local development or port-forwarded deployment:
npm run test:smoke

# Remote Cloud Foundry CAP service route (see `cf app saps4hana-srv`):
node tools/smoke-test-deployment.js --url=https://<saps4hana-srv-route>
```

#### Readiness Assertions:
1. **Process liveness (`GET /health`)**: Returns `HTTP 200 OK`, `{"status":"UP"}`, and `Cache-Control: no-store`; this endpoint does not check dependencies.
2. **Database readiness (`GET /health/ready`)**: Returns `HTTP 200 OK`, `{"status":"UP"}`, and `Cache-Control: no-store` when the database responds; returns 503 when it does not. This is the Cloud Foundry readiness endpoint configured in `mta.yaml`; its dependency result is cached for up to 15 seconds.
3. **Unauthenticated Security Gating**: Accessing `/odata/v4/purchase-order/$metadata` without credentials returns `HTTP 401/403`.
4. **Core OData Metadata Availability**: Authenticated reads of `$metadata` for `purchase-order` and `auth` return valid EDMX XML schemas.
5. **Session & Scope Resolution (`GET /odata/v4/auth/getUserInfo()`)**: Resolves caller principal, role collections, and system identifier without errors.
6. **UI5 Flexibility & Preload Assets**: Confirms `/sap/bc/lrep/flex/settings` and `/Component-preload.js` respond with `HTTP 200`.

### 2.2 Service Connectivity & Security Guard Verification (`tools/check-service-connectivity.js`)

Validate backend S/4HANA connectivity, destination bindings, and runtime security:

```bash
# Configuration and security guard check:
npm run check:connectivity

# With live safe read-only S/4HANA RFC probe (sandbox/dev environments only):
node tools/check-service-connectivity.js --allow-live-sap
```

#### Verification Criteria:
- **Zero Illegal Dev Flags**: `productionGuard.assertDevFlagsOff` confirms mock authentication and development token issuers are disabled.
- **Zero Raw Credentials**: `productionGuard.assertS4ConnectionConfig` confirms credentials come exclusively from BTP service bindings (`destination`, `connectivity`, `xsuaa`), with zero plain-text passwords in environment variables.
- **S/4HANA RFC Connectivity**: Validates RFC ping and confirms client identity against DDIC table `T000` (e.g. Client 220) and plant master table `T001W` (Plant 1120).

---

## 3. Production Monitoring & Alerting Architecture

### 3.1 Distributed Tracing & Correlation IDs

Every inbound HTTP request to the CAP service receives or generates a unique correlation ID (`cds.context.id` or header `x-correlation-id`). 

- **Logger Format**:
  - Development / Text Mode: `[module] [correlation-id] - message`
  - Production JSON Mode (`cds.env.log.format = 'json'`): Emits structured JSON events containing `correlation_id`, `timestamp`, `level`, `logger`, and `msg`.
- **Log Ingestion**: Structured JSON logs are streamed automatically to **SAP Cloud ALM**, **Dynatrace**, or **SAP BTP Application Logging Service** for anomaly detection.

### 3.2 Failure Taxonomy & Alert Triggers

The system categorizes all transactional errors into four operational categories via `classifyPostingError`:

| Error Category | HTTP / System Codes | Operational Meaning | Action / Alert Rule |
| :--- | :--- | :--- | :--- |
| `never_reached` | 503, Gateway Inactive (`/IWFND/MED/170`), Connection Refused, DNS Failure | Request never reached SAP S/4HANA. Zero SAP state created. | **Safe to retry immediately.** Alert if rate > 5% in 5 min. |
| `auth_error` | 401, 403, `CX_SADL_AUTH_FAILED` | Missing XSUAA role, expired SSO token, or SAP SU53 authorization failure. | **Do NOT retry blindly.** Inspect user role assignments. |
| `unknown_outcome` | 504 Gateway Timeout, Socket Reset mid-call, TCP ETIMEDOUT | Request reached SAP, but response was dropped. Transaction outcome is indeterminate. | **CRITICAL ALERT.** Block automatic re-posting; trigger background re-check. |
| `rejected_by_sap` | 400, 422, Business Rejections (e.g. M7/021 deficit, M7/036 locked) | SAP rejected transaction with validated business diagnostic. | Surface message directly to user; unlock UI form. |

### 3.3 Supervisor Alerting State (`needs-attention`)

The in-memory and database attempt store (`GoodsReceiptAttemptStore`) monitors all in-flight postings:
- **Age < 3 minutes**: Attempt is too young; ignored by background re-check to allow SAP DB commits to finish.
- **Age 3 to 15 minutes**: Re-checked against SAP. If still not found, remains `unconfirmed` / `sending`.
- **Age > 15 minutes (without document)**: Marked as `not_posted` (confirmed absent in SAP).
- **Age > 30 minutes (with document unconfirmed)**: Transitioned to status **`needs-attention`**.
- **Alert Hook**: Any transaction entering `needs-attention` fires an immediate P2 alert to the Warehouse Supervisor dashboard.

---

## 4. Application Rollback Procedures

If an MTA deployment fails smoke tests or introduces runtime regressions, follow these rollback steps.

### 4.1 Cloud Foundry Blue-Green Deployment Rollback

When using Blue-Green deployments (`cf bg-deploy` or CF zero-downtime rolling deploys):

```bash
# 1. Cancel active deployment and retain previous droplet
cf cancel-deployment SAPS4HANAFULLSTACK-srv

# 2. Or rollback to previous known-good droplet version
cf rollback SAPS4HANAFULLSTACK-srv

# 3. Verify previous instances are healthy
cf app SAPS4HANAFULLSTACK-srv
curl -s https://<app-domain>/health
curl -s https://<app-domain>/health/ready
```

### 4.2 Multi-Target Application (MTA) Archive Rollback

If blue-green rollback is unavailable, deploy the previous versioned MTA archive:

```bash
# 1. Target target org and space
cf target -o <org-name> -s <space-name>

# 2. Deploy previous known-good MTAR with production extension
cf deploy SAPS4HANAFULLSTACK_1.0.0.mtar -e mta/extensions/prod/prod.mtaext --delete-services=false

# 3. Validate deployment status
cf apps | grep SAPS4HANA
```

### 4.3 HTML5 Application Repository Rollback

If the frontend bundle in `html5-apps-repo` exhibits UI defects:
1. Re-deploy the previous `saps4hana-app-deployer` artifact archive.
2. In the SAP BTP Cockpit, navigate to **HTML5 Applications** -> select application -> **Revert to Version**.
3. Flush browser caches or increment approuter cache-busting timestamp in `xs-app.json`.

---

## 5. Persistence & Schema Rollback Procedures

### 5.1 HDI Container Compatibility Policy

> **Historical (frozen BTP setup):** production uses PostgreSQL (ADR-0005), and the Goods Receipt entity named here was removed.

The application's SAP HANA Cloud HDI Container (`saps4hana-db`) stored **only** the posting-attempt entity (`saps4hana.wm.GoodsReceiptPostingAttempt`).
- **Rule of Non-Destructive Migrations**: All CDS entity modifications MUST be purely additive (new optional columns or new tables).
- **Zero Column Deletions**: Never drop columns or rename existing tables in production CDS definitions.
- **Backward Compatibility**: If a new version of `saps4hana-srv` is rolled back, the existing HDI container schema remains fully compatible with the older version.

### 5.2 Emergency Schema Recovery (PostgreSQL)

The app creates and upgrades its schema at start, and stops with an error on a change that would lose data.
- **Server:** restore the last backup ([`docker.md`](../deployment/docker.md), "Backups and restore drill").
- **Local development:** `docker compose -f docker-compose.yml down -v` **deletes the local database**; the next start creates an empty one.

---

## 6. End-to-End SAP Transaction Reconciliation Procedures

Because the application interacts with SAP S/4HANA via a multi-step orchestration chain (Reservation -> TR -> TO -> Confirmation -> MIGO), failures can occur between stages. Use the following standard operating procedures (SOPs).

### 6.1 Transaction State Matrix

```text
[CLIENT REQUEST]
       │
       ▼
[STATUS: sending] ──────── (Process dies or network drops)
       │                                │
       ▼                                ▼
[SAP POSTING]                     [BACKGROUND RE-CHECK]
  ├── Success ──────────────► [STATUS: posted]
  ├── SAP Business Error ───► [STATUS: rejected]
  ├── Outbound Delivery ────► [STATUS: delivery_created]
  └── Timeout / Drop ──────► [STATUS: unconfirmed]
                                       │
                      ┌────────────────┴────────────────┐
                      ▼                                 ▼
             (Age > 15 min & absent)        (Age > 30 min & unconfirmed)
                      │                                 │
                      ▼                                 ▼
              [STATUS: not_posted]             [STATUS: needs-attention]
                                                        │
                                                        ▼
                                             [SUPERVISOR INTERVENTION]
```

---

### 6.2 Movement 201: Goods Issue to Cost Center

- **SAP Components**: Reservation (`RKPF`/`RESB`), TR (`LTBK`/`LTBP`), TO (`LTAK`/`LTAP`), Quant (`LQUA`), Material Document (`MATDOC`).
- **Interim Storage Bin**: Storage Type `911`, Bin `<CostCenter>` (e.g. `911/1011201301`).

#### Failure Scenarios & Resolution:
1. **Scenario 1: Reservation & TR Created, TO Failed or Unconfirmed**
   - *State*: Reservation `0000533316` and TR `0001000904` exist in SAP (`STATU: ''`). No confirmed TO.
   - *Diagnosis*: Check TR status in transaction `LB03`. Stock is still in source bin (`1011103003`).
   - *Action*: Retry Step 2 (`POST /odata/v4/tr-to/createTOFromTR`) supplying the existing `tbnum`. If canceling, delete reservation in `MB22` and cancel TR in `LB02`.
2. **Scenario 2: TO Confirmed, but MIGO Failed or Timed Out**
   - *State*: TO `0001037381` confirmed (`KQUIT: 'X'`). Stock moved physically to interim bin `911/1011201301`. MIGO document missing.
   - *Diagnosis*: Check bin stock in transaction `LS24` or `LS26` for Storage Type `911`. Quant exists with material quantity.
   - *Action*: Run MIGO Goods Issue against the reservation. The quant at `911` will be consumed.
   - *Reconciliation*: Do NOT create a new TO; doing so will double-pick physical stock.
3. **Scenario 3: MIGO Posted in SAP, but CAP Status Unconfirmed**
   - *State*: Material Document `4900050304` exists in `MATDOC`. CAP attempt status is `unconfirmed`.
   - *Action*: Run background re-check. The re-check reads `RESB` (`ENMNG = BDMNG` and `KZEAR = 'X'`) and automatically promotes status to `posted`.

---

### 6.3 Movement 241: Goods Issue to Asset

- **SAP Components**: Asset (`ANLN1`/`ANLN2`), Reservation (`RESB`), TR (`BWLVS: 241`), TO (`LTAK`), Quant (`LQUA`), Material Document (`MATDOC`).
- **Interim Storage Bin**: Storage Type `912`, Bin `<AssetNumber>` (e.g. `912/0000400001`).

#### Failure Scenarios & Resolution:
1. **Scenario 1: Asset Master Locked or Inactive**
   - *Diagnostic Error*: `AA/001` "Asset is deactivated" or `AA/400` "Asset locked".
   - *Resolution*: Check Asset Master Record in transaction `AS03`. Verify asset capitalization date and status. Unlock asset in `AS02`.
2. **Scenario 2: Stock Staged at Interim Bin `912`**
   - *Diagnosis*: Check `LS24` for Storage Type `912`.
   - *Resolution*: Complete MIGO Goods Issue with Movement 241 specifying Asset `400001` / Subnumber `0000`. If aborting, cancel TO via `LT15` to return stock to source bin.

---

### 6.4 Movement 311: Storage Location Transfer (SLoc-to-SLoc)

- **SAP Components**: Dual-Line `MATDOC` (Line 1: Debit Issuing SLoc; Line 2: Credit Receiving SLoc).
- **Interim Storage Bin**: Storage Type `921`, Bin `TRANSFER`.

#### Failure Scenarios & Resolution:
1. **PP-WM Quantity Reduction (Staging without TO)**:
   - When material already resides in the destination bin, SAP automatically completes the TR (`STATU='E'`, `ELIKZ='X'`) without generating an extra TO.
   - *Adapter Handling*: `TrToAdapter.js` detects `trCompletedWithoutTo` and returns `TransferOrder: 'NONE'`, `Confirmed: true`.
   - *Resolution*: Proceed directly to Step 3 (MIGO 311 posting).
2. **Dual-Line Inventory Imbalance**:
   - *Diagnosis*: Check `MATDOC` for document number. Confirm both Line 1 (`SHKZG: 'H'`, Issuing SLoc) and Line 2 (`SHKZG: 'S'`, Receiving SLoc) are present.
   - *Resolution*: If MIGO failed, verify stock in issuing SLoc via `MB52` / `MMBE`.

---

### 6.5 Movement 301: Plant-to-Plant Transfer Posting

- **SAP Components**: Dual-Line `MATDOC` across plants (e.g. Plant 1120 -> Plant 1110); transparent table `MARD`.
- **Interim Storage Bin**: Storage Type `920`, Bin `TRANSFER`.

#### Failure Scenarios & Resolution:
1. **Material Not Extended in Receiving Plant**:
   - *Diagnostic Error*: `M7/053` "Material not maintained in plant 1110".
   - *Resolution*: In SAP GUI, extend material to target plant via transaction `MM01` (views: Purchasing, Plant Data/Storage).
2. **Post-Transfer Inventory Audit**:
   - Query table `MARD` via RFC:
     - Verify issuing plant balance (`WERKS: 1120`, `LGORT: CS01`) decreased by withdrawn quantity.
     - Verify receiving plant balance (`WERKS: 1110`, `LGORT: CS01`) increased by received quantity.

---

### 6.6 Movement 261: Goods Issue (Decommissioned)

- **Application Status**: Movement 261 Goods Issue has been completely decommissioned from the application codebase, including all dedicated frontend, backend, CAP, CDS, SAP integration, and routing.
- **SAP Reference Only**: For manual SAP GUI investigations, component reservations (`RESB`), process orders (`COR3`), production orders (`CO03`), or material documents (`MB03`/`MIGO`) may be referenced directly in SAP S/4HANA.

---

### 6.7 Unresolved SAP write attempts (`UNCERTAIN` / `PENDING`) — self-hosted server

**Applies to the self-hosted production server** (ADR-0005), unlike the rest of this runbook. Decision 2026-12-18 (option a, `docs/audits/development-readiness-2026-12-18.md` H-C): these rows are resolved **by hand only**. Nothing in the app resolves or resubmits them automatically, and an automatic search in SAP is deferred.

**What the rows are.** Every create of a purchase order (`MM_PO_CREATE`), sales order (`SD_SO_CREATE`), outbound delivery (`LE_DLV_CREATE`), delivery without reference (`LE_DLV_NOREF_CREATE`), customer return (`SD_RET_CREATE`), billing document (`SD_BIL_CREATE`), sales inquiry (`SD_INQ_CREATE`), handling unit (`WM_HU_CREATE`), packing instruction (`WM_PI_CREATE`) or maintenance order (`PM_ORD_CREATE`), every drawing upload (`PM_DRW_UPLOAD`), and every operation or component added to a maintenance order (`PM_ORD_ADD_OPERATION`, `PM_ORD_ADD_COMPONENT`) and every pack or unpack of a handling unit (`WM_HU_PACK`, `WM_HU_UNPACK`), that carries an `Idempotency-Key` gets one `TransactionAttempt` row (`db/tx/transaction-attempt.cds`).
- `UNCERTAIN`: the request reached SAP, but the app does not know whether SAP saved the document (lost answer, timeout, or failed read-back). Usually `documentNumber` is empty.
- `PENDING`: the app died during the write. The row blocks its key.
- Both stay until a person resolves them. Retention never deletes them.

**Who may run it.** Only someone with shell access to the server, and only with the owner's written approval for each `--resolve` (a database write). Listing is read-only and needs no approval.

#### Step 1 — List (READ-ONLY)

```bash
# All unresolved rows, oldest first (default limit 100)
docker exec saps4hana-backend node tools/reconcile-tx-attempts.js
# Only UNCERTAIN purchase orders, at most 20
docker exec saps4hana-backend node tools/reconcile-tx-attempts.js --flow MM_PO_CREATE --status UNCERTAIN --limit 20
```

Filters: `--flow` (one of the flows above), `--status` (`UNCERTAIN` or `PENDING` only), `--limit` (whole number of 1 or more). An unknown or incomplete argument stops the tool with exit code 1 and changes nothing. Each row shows `idempotencyKey`, `flow`, `userId`, `status`, `documentNumber`, `errorCode`, `createdAt` and `updatedAt`.

#### Step 2 — Check the document in SAP (by hand)

For the four flows that add to an existing object (`PM_ORD_ADD_OPERATION`, `PM_ORD_ADD_COMPONENT`, `WM_HU_PACK`, `WM_HU_UNPACK`), `documentNumber` is the order or handling unit. It exists in any case, so it proves nothing: check whether the operation, the component or the packed item is there.

For each row, decide from SAP itself whether the document exists:
- `documentNumber` set: display that document in SAP.
- `documentNumber` empty: search SAP for a document of that type created by `userId` around `createdAt`, and compare it with what the user entered.

Display transactions: maintenance order `IW33` (`srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter.js`), sales order `VA03` (`docs/incoterms-create-post-alias-runbook.md`), outbound delivery `VL03N` (historical docs only), drawing document `CV03N` (same file as `IW33`; check that the document has its original file), purchase order, customer return, billing document, sales inquiry, handling unit and packing instruction **Not verified**. Ask the SAP team when unsure.

Record the evidence in the incident ticket before Step 3: row key, flow, what was searched, the result, the SAP document number if found, who checked, and when.

#### Step 3 — Resolve (MANUAL PRODUCTION DATABASE WRITE)

Run only after Step 2 and the owner's written approval for this key.

```bash
# Found in SAP: --doc is required
docker exec saps4hana-backend node tools/reconcile-tx-attempts.js --resolve <KEY> --status RECONCILED_FOUND --doc <SAP_DOC_NO>
# Not in SAP: records errorCode NOT_FOUND_IN_SAP
docker exec saps4hana-backend node tools/reconcile-tx-attempts.js --resolve <KEY> --status RECONCILED_NOT_FOUND
```

- `CONFIRMED` (needs `--doc`) and `REJECTED` are also accepted.
- The tool changes only the row with that key, and only while it is `UNCERTAIN` or `PENDING`. A final row or an unknown key prints `"updated": false`, exits with code 1 and changes nothing.
- The tool never calls SAP, never creates or repeats a document, and never deletes a row.

**What the write does.** It sets `status`, `errorCode`, `updatedAt` and, when given, `documentNumber`. Effect on a later request with the same key (`claim()` in `srv/common/transactionAttempt.js`):

| Status set | Same key sent again |
|---|---|
| `RECONCILED_FOUND` | Refused (`REQUEST_SETTLED`): the message names the SAP document and says not to send it again. |
| `RECONCILED_NOT_FOUND` | Refused (`REQUEST_SETTLED`): the message says it was not saved in SAP. The user reopens the create form or dialog, which makes a new key (`_newIdempotencyKey` in the PM and SD controllers; `CreatePurchaseOrder.controller.js:68`; `OrdersDueDeliveryCreator.js:50`; `newIdempotencyKey` in `BaseController.js` for the other flows; for billing, loading the delivery status again). For the four flows that add to an existing object, the page makes a new key as soon as it has shown this message (`WriteKeys.js`). |
| `CONFIRMED` | Same body: the stored document number is returned and SAP is not called. The four flows that add to an existing object, and any other body, are refused with `REQUEST_ALREADY_SAVED`. |
| `REJECTED` | The user may send the form again; SAP is called again. Use only when SAP holds **no** document. |

Prefer the two `RECONCILED_*` statuses: they show the row was settled by an operator.

**Audit.** The row keeps no record of who resolved it. The incident ticket from Step 2 is the audit record: add the command, its output and the approval to it.

**Undo.** There is no undo command. If a row was resolved wrongly, take a backup first ("Backups and restore drill" in `docs/deployment/docker.md`), then ask the owner; never edit the database by hand.

---

## 7. Incident Escalation & Response Playbooks

### 7.1 Severity Definitions

- **Severity 1 (P1 - Critical)**: Total application unavailability, auth failure across all users, or data inconsistency affecting inventory valuation.
- **Severity 2 (P2 - Major)**: Specific movement type failing consistently, background re-check job stalled, or `needs-attention` queue exceeding 10 transactions.
- **Severity 3 (P3 - Minor)**: UI formatting anomalies, non-critical value-help latency, single isolated transient failure.

### 7.2 Escalation Matrix

| Role | Contact / Channel | Responsibilities |
| :--- | :--- | :--- |
| **L1 Operations / NOC** | Cloud Monitoring Dashboard / Pager | Acknowledge alerts; run `npm run test:smoke`; execute blue-green CF restart if pods are unhealthy. |
| **L2 Application Support** | CAP Full-Stack Engineering Team | Inspect `GoodsReceiptAttemptStore`; run background re-check jobs; reconcile orphan inbound deliveries. |
| **L3 SAP Functional / Basis** | SAP ERP & Gateway Competence Center | Check RFC destination, work process locks in `SM50`/`SM66`, system aliases in `/IWFND/MAINT_SERVICE`, and DDIC locks in `SM12`. |
