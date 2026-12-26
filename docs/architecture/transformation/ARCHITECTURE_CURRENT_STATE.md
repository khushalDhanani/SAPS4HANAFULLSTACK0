# Architecture: current state

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** branch `v1-RoleRightFix`, commit `e93f328a` (assessed 2026-12-11). The audit was requested at `ce1ea2b5`; 28 PM commits landed during the assessment (section 9).
- **Method:** read-only inspection of code, configuration, docs and tests. No SAP call, no build, no deployment.
- **Labels:** **CONFIRMED** = read in the code at this commit. **INFERRED** = concluded from incomplete evidence. **UNKNOWN** / **Not verified** = no evidence.
- **Companion documents:** [target state](ARCHITECTURE_TARGET_STATE.md), [gap register](ARCHITECTURAL_GAP_REGISTER.md).

## 1. Summary

The application is a **CAP Node.js modular monolith** (`@sap/cds` 10.1.1) with a SAPUI5 1.136 front end. It is a façade over S/4HANA:
- Business documents live in SAP.
- A local CDS database holds authorization, monitoring and one idempotency table.

Its strengths:
- The **integration core**: one credential policy, fail-closed CSRF, no blind write retries.
- The **authorization store**: database rights catalogue, SoD and four-eyes approval, an audit log, and the SAP user sync.

Its weaknesses:
1. **Two deployment topologies, neither of which runs self-hosted production as designed.**
2. **Identity:** the app holds SAP passwords. Production RFC runs as a technical user, and some user-facing reads use the technical user.
3. **No common transaction pattern.** Each SAP write module handles commit, timeout, read-back and duplicates in its own way.
4. **A split role authority.** Production takes roles from XSUAA; the database is the authority only in development.

```mermaid
flowchart LR
  subgraph Browser
    UI[SAPUI5 app<br/>app/fiori-app<br/>25 routes]
  end
  subgraph "Self-hosted (docker-compose.yml)"
    CADDY[Caddy TLS<br/>profile tls] --> CAP
  end
  subgraph "BTP (mta.yaml)"
    AR[approuter + XSUAA] --> CAPB[CAP srv]
  end
  UI --> CADDY
  UI --> AR
  CAP[CAP server.js<br/>auth chain + capEnforcer] --> DB[(PostgreSQL 18<br/>postgres-data)]
  CAPB --> HDI[(HANA HDI)]
  CAP --> INT[srv/integration/s4hana<br/>RfcClient · S4HttpClient]
  CAPB --> INT
  INT -->|OData V2 Basic/user pwd| S4[S/4HANA 2024 client 220]
  INT -->|RFC node-rfc| S4
```

## 2. Application and service architecture

**Bootstrap** (`server.js`, 240 lines), CONFIRMED:
- Startup guards: `server.js:17-20`.
- Security headers set by hand: `server.js:108-125`. There is no CSP or helmet.
- Express auth chain: `server.js:133-140`, running `requireHttpsOutsideLocalhost` → `applySessionCookie` → `applyBearerToken` → `applyDatabaseUserRolesMiddleware` → CSRF issue/verify.
- `cds.on('serving')` puts `authorizeCapRequest` and a row-scope filter in front of every `ApplicationService`: `server.js:182-196`.
- The SAP sync scheduler starts on `served`: `server.js:200-209`.

**CAP services by domain**

| Domain | Services (srv) | Approx. JS+CDS lines | Writes to SAP |
|---|---|---|---|
| PM/EAM | `MaintenanceNotificationService`, `MaintenanceService` (forwarder), `MaintenanceOrderService` | ~1,250 at HEAD | Notification create; order create, operations, components, release, schedule, TECO, settlement; DMS drawing |
| MM | `PurchaseOrderService` | 762 | PO create (draft + activate) |
| SD | `SalesInquiryService`, `SalesOrderService`, `CustomerReturnService`, `CustomerInvoiceService` | 1,878 | Inquiry, order, return create; billing post/cancel to accounting |
| LE | `OutboundDeliveryService` | 470 | Delivery with/without reference; billing document |
| WM | handling unit, packing instruction, labels | 610 | HU create/pack/unpack/delete; packing instruction; label PDF (read) |
| Enterprise admin | `AdminService`, SAP logs, password expiry, user lock | — | SAP user lock/unlock |
| Authorization | `AuthService`, `AuthorizationService` | — | none (local DB) |
| Cross | dashboard, AI (removed 2026-12-26), value help | 72 / 206 / 108 | none |

Line counts come from the exploration at `04e80a07`; the module set did not change in `e93f328a`.

**FI and CO** have no module (CONFIRMED by search). The only FI/CO touch-points are:
- SD `PostBillingDocumentToAccounting` / `CancelBillingDocument` (`CustomerInvoiceAdapter.js`).
- PM settlement rules (`maintainAccountAssignment`).

## 3. Integration architecture (`srv/integration/s4hana/`, ~80 files)

| Component | Role | Evidence |
|---|---|---|
| `SapRequestContext.js` | The single credential policy: `system` / `explicit` / `userJwt` / `session`. An HTTP request with no SAP session gets 401, with no technical fallback. `userJwt` counts only on BTP; self-hosted production ignores a Bearer header. | `SapRequestContext.js:61-133` |
| `S4HttpClient.js` | OData via the SAP Cloud SDK. Per-POST CSRF fetch, fail closed (503 `CSRF_TOKEN_UNAVAILABLE`). Timeout `S4_HTTP_TIMEOUT_MS` (default 30 s). No retry. Provides only `get` / `getText` / `post`. | `S4HttpClient.js:107,145,200`; `S4HttpUtils.js:94` |
| `S4HttpErrors.js` | A write with no answer becomes 504 `SAP_WRITE_NOT_CONFIRMED`. | `S4HttpErrors.js:49-59` |
| `RfcClient.js` | node-rfc. Per-user credential override; BTP RFC destination (technical user); 30 s timeout per call and per session; per-instance concurrency limit; optional pool. | `RfcClient.js:98-520` (methods `session` :414, `call` :471, `readTable` :481) |
| `S4DestinationResolver.js` | BTP destination → `S4_DESTINATION_URL` → `cds.requires`. A user session replaces the credentials with Basic auth using the user's password. | `S4DestinationResolver.js:26-94` |
| `sapServiceRegistry.js` | Lists 25 OData services, CAP→SAP entitlements and role→entitlements. Used only by diagnostics and the capability matrix. **Not a factory**, and it has drifted from the code. | `sapServiceRegistry.js:15-375` |

**Channels in use** (CONFIRMED by adapter inspection):
- Released APIs:
  - `API_MAINTNOTIFICATION`
  - `API_MAINTENANCEORDER;v=2`
  - `API_HANDLING_UNIT`
  - `API_PACKINGINSTRUCTION`
- Fiori/Gateway UI services:
  - `MM_PUR_PO_MAINT_V2_SRV` (PO draft and activate)
  - `LORD_ODATA_ORDER_SRV` (sales order)
  - `SD_CUSTOMER_INVOICES_MANAGE`
  - `LE_SHP_QC_DLVREF_SRV` / `LE_SHP_QC_DLVNOREF_SRV`
  - SD_F2370 / F2369 / F2651
  - C_*FS_SRV reads
- BAPIs:
  - `BAPI_INQUIRY_CREATEFROMDATA2`
  - `BAPI_CUSTOMERRETURN_CREATE`
  - `BAPI_ALM_NOTIF_CREATE` / `_SAVE` / `_GET_DETAIL`
  - `BAPI_ALM_ORDER_MAINTAIN`
  - `BAPI_HU_CREATE` / `PACK` / `UNPACK` / `DELETE`
  - `BAPI_DOCUMENT_CREATE2` / `GETDETAIL2` / `SETSTATUS`
  - `BAPI_USER_*`
  - `BAPI_TRANSACTION_COMMIT`
- Custom function modules: `Z_MM_QUAR_LABEL_PDF` and `Z_MM_MIB_LABEL_PDF`. These are the only Z objects called from `srv`; the `Z_WM_*` and `ZR_RES_ENTRY` artifacts under `docs/abap/` are not wired.
- `RFC_READ_TABLE` on business tables: VBAK, VBAP, LIPS, KNVV, KNVK, T052U, VEKP, VEPO, MATDOC, MSEG, LTAK, LTAP, MAKT, T001L, CSKT, TJ02T, TJ30T, T399X, and others. Authorization tables: USR02, AGR_*, UST04.

**How clients are created.** About 25 call sites run `new RfcClient()` / `new S4HttpClient()`. `MaintenanceOrderAdapter` builds a new client per call when none is injected (e.g. `MaintenanceOrderAdapter.js:261,580,741`). As a result, the concurrency limit in `RfcClient._withConcurrency` (`RfcClient.js:281`) is not application-wide (INFERRED).

**Boundary leaks.** All of these still use the integration clients:
- `srv/auth/sapRoleMapper.js:374-382` (RFC as the system user at sign-in).
- `srv/common/health.js:43,204`, `srv/common/ODataDiagnostics.js`.
- `srv/dashboard/service.js` uses the MM `PurchaseOrderAdapter` for cross-module counts (`PurchaseOrderAdapter.js:257-311`).

## 4. Transaction architecture

There is no shared write executor. CONFIRMED implementations:

| Flow | SAP sequence | Idempotency | Timeout / uncertain outcome | Read-back |
|---|---|---|---|---|
| PM notification | `BAPI_ALM_NOTIF_CREATE` → `_SAVE` → COMMIT → `_GET_DETAIL` in one session | `NotificationAudit.requestKey` (optional; client must send it) | `uncertainCommit` + candidate number; reconcile via GET_DETAIL | yes |
| PM order | `BAPI_ALM_ORDER_MAINTAIN` → COMMIT WAIT | none | 504 `SAP_WRITE_NOT_CONFIRMED` with order number | OData read-back, 502 if missing |
| SD inquiry / return (RFC) | `salesDocBapi.runCreateBapi`: TESTRUN, rollback on E/A, COMMIT WAIT | none | Partial error with document number (cf74aabc) | VBAK read |
| SD sales order | POST `LORD_ODATA_ORDER_SRV/HeaderSet` | none | `unansweredWrite` | **A read-back failure is only logged** (`SalesOrderDocumentCreator.js:205-207`) |
| MM purchase order | POST `C_PurchaseOrderTP` draft → `C_PurchaseOrderTPActivation` | **none server-side** (UI-only `blockSubmitIfNotConfirmed`) | Only activation maps `unansweredWrite` (`PurchaseOrderAdapter.js:214-216`); a draft left by failed activation is not cleaned up | **none**; it only checks that a number was returned (`purchaseOrder.handler.js:69-76`) |
| WM handling unit | BAPI → COMMIT → VEKP/VEPO read | none | 502 "not confirmed" | yes |
| SD invoice | function import, then a polled read (3 attempts) | none | — | yes |
| DMS drawing | `BAPI_DOCUMENT_CREATE2` / `SETSTATUS` → COMMIT | none | Not verified | GETDETAIL2 |

**Timeouts.** The PO draft POST (`PurchaseOrderAdapter.js:152-161`) and the sales-order POST (`SalesOrderDocumentCreator.js:161-170`) call the raw Cloud SDK `executeHttpRequest` (`S4HttpClient._execute`, `S4HttpClient.js:66-68`) **without** the `timeout` that `S4HttpClient` adds on its own paths (CONFIRMED).

**Status codes for "not confirmed".** These differ by flow: 504 `SAP_WRITE_NOT_CONFIRMED`, 502 `Partial*Error`, 502 with no code, and an `uncertainCommit` flag.

## 5. Identity and authorization architecture

**Sign-in**
- **BTP:** XSUAA JWT (`package.json:120-125`). The password login is refused in production (`srv/auth-service.js:175-180`).
- **Self-hosted and local:** the user's SAP username and password are validated against SAP (`auth-service.js:306,330`). The password is AES-256-GCM encrypted in an in-process `Map`, and the **key is stored in the same record** (`srv/auth/sapSessionStore.js:150-151`). The browser holds an HttpOnly cookie `saps4_sid`.
- Session, CSRF secret (`srv/auth/csrf.js:23`) and login throttle (`srv/auth/loginThrottle.js:45`) all live in process memory. A restart logs everyone out.

**Identity SAP sees** (CONFIRMED, consistent with `docs/architecture/ARCHITECTURE.md` §6.1):

| Path | Identity |
|---|---|
| Self-hosted user request (OData and RFC) | The user's own SAP user (password replay) |
| BTP user request over OData | The user's JWT is forwarded to the destination. Principal propagation is **Not verified**. |
| BTP RFC (every RFC) | The technical user (`RfcClient.js:203-212`) |
| User-driven PM reads (status texts TJ02T/TJ30T, order types T399X, MAKT, T001L, CSKT) | **The technical user** (`MaintenanceOrderAdapter.js:268,274,586,752,779,803`) |
| PM notification-type AUTHORITY_CHECK, role derivation, SAP sync | The technical user (`MaintenanceNotificationAdapter.js:340`, `sapRoleMapper.js:382`, `SapAuthorizationReader.js:192,319,651,681`) |

The self-hosted connection user holds `SAP_ALL` (`docs/audits/f24-connection-user-minimum-role-2026-12-08.md`).

**Authorization**
- Two layers: CDS `@requires`, plus the database rights check `authorizeCapRequest` (`srv/auth/authorization/capEnforcer.js`). The database check is fail-closed.
- **Role source:**
  - `APP_USER_ROLE_SOURCE` is `mapped` by default in production and test, and `database` in development (`capEnforcer.js:62-80`).
  - In `mapped` mode, `UserRole` rows written by the SAP sync **do not grant access in production**.
  - The SAP-lock block applies only when a `PrincipalIdentityMap` row resolves the principal (`capEnforcer.js:643-666`).
- **Org scope:** 12 dimensions, checked on the way in and filtered on the way out. `$count` is not filtered (a `shortcut:` comment in `capEnforcer.js`).
- **Cache:** 250 ms in-process, plus a shared version stamp in `AuthorizationPolicy`.
- **Governance:**
  - SoD and four-eyes (`srv/auth/authorization/separationOfDuties.js`, `srv/authorization/role-rights/sodGuard.js`, `srv/authorization/role-rights/changeApproval.js`).
  - **Approval applies the change first, then sets APPROVED with a `PENDING` guard, outside one transaction** (`changeApproval.js:98-110`).
  - SoD-denial and approval audit writes are best-effort (`sodGuard.js:38-45`).
  - Identity-mapping actions require SecurityAdmin but **not four-eyes approval** (`authorization-service.js:102-201`).
- **SAP sync** (`srv/authorization/sapSyncScheduler.js`, `userRoleSync.js`):
  - Single leader through a database lease.
  - **A lease acquisition that throws is treated as acquired** (`sapSyncScheduler.js:85-87`).
  - Aborts on an empty snapshot.
  - Revokes locked, expired or deleted users.
  - Retention deletes run hourly on the sync timer, whatever the sync result.
- **UI:** route rights come from `/odata/v4/auth/getPermissions()`. Role lists are also hard-coded in `AppShellNavigationManager.js:74-83`, `Dashboard.controller.js:140-141` and `App.view.xml:29`.

## 6. Persistence architecture

Entities (CONFIRMED, `db/**`):
- `admin.*`: password-expiry and user-lock snapshots, notifications, monitors.
- `pm.NotificationAudit`
- `pm.SupplierDrawing` and `pm.SupplierDrawingAudit`. These are new post-baseline; `contentBase64 LargeString not null` stores file content locally (`db/pm/supplier-drawing.cds:21`).
- `authorization.*`:
  - Role, Module, Resource, Right, RoleRight, RightResource.
  - UserRole, RoleScope, UserScope.
  - AuthorizationPolicy, AuthorizationChangeRequest, AuthorizationAuditLog.
  - CatalogueSeedLedger, SapUserDirectory, PrincipalIdentityMap, SapSyncState, SapSyncRun.

The full ownership analysis is in [PERSISTENCE_OWNERSHIP_ARCHITECTURE.md](PERSISTENCE_OWNERSHIP_ARCHITECTURE.md).

**Runtime database by profile (updated 2026-12-17 for PostgreSQL 18)**
- `[development]`: PostgreSQL 18 on `127.0.0.1:5434` (`package.json` `cds.requires.db`).
- `[test]`: PostgreSQL 18 throwaway container (`test/support/database.js`).
- `[production]`: HANA (`mta.yaml:111-117`, frozen BTP).
- `[selfhosted]`: PostgreSQL 18 container (`postgres:5432`, volume `postgres-data` in `docker-compose.yml`).

## 7. Deployment architecture

| Artefact | Topology | State |
|---|---|---|
| `mta.yaml` + `mta/extensions/*` | BTP CF: srv, approuter, html5 repo, HDI, XSUAA, destination, connectivity | Maintained (CI `mbt build`). NW RFC SDK **not provisioned** on CF (`mta.yaml:18-25`, commented out), so RFC functions return 503. |
| `compose.yaml` + `docker/cap/Dockerfile` + `docker/approuter/*` | "BTP-like" with bindings mounted from `./secrets` | Hardened (`read_only`, `cap_drop ALL`). No TLS. |
| `docker-compose.yml` + root `Dockerfile` + Caddy | Self-hosted PostgreSQL 18 | Runs `NODE_ENV=production` + `CDS_ENV=selfhosted` with PostgreSQL 18 (`postgres-data`). |
| `compose.sap-dev.yaml`, `docker-compose.dev.yml`, `Dockerfile.dev` | dev overrides | — |
| `backup.sh`, `healthcheck.sh` | ops scripts | `backup.sh` tars `.env` and certs unencrypted, path hard-coded to `/opt/sap`. `healthcheck.sh` is not wired to anything. |

## 8. Observability and testing

**Observability**
- Logging is `cds.log` through `srv/common/logger.js`, which masks credentials and adds `cds.context.id`. Format is `plain` (`package.json:220`).
- No metrics, no tracing, no correlation header sent to SAP.
- Health: `/health`, `/health/live`, `/health/ready`, `/health/dependencies` (`srv/common/health.js:146-222`).

**Testing**
- Jest: 333 files (295 unit, 35 integration).
- A custom Playwright runner: 46 E2E files.
- Coverage thresholds apply to `srv/**` only, not the UI (`jest.config.js:17-22`).
- `writeGuard.js` and `liveWriteGate.js` prevent accidental SAP writes.
- CI: one workflow with no Docker image build or scan.

## 9. Committed, documented, historical, unverified

**Committed at `e93f328a`**
- Everything cited above.
- 28 commits after `ce1ea2b5`, all PM: maintenance order lifecycle, supplier drawings, DMS.

**Fixed during the assessment**
- `e93f328a` replaced the non-existent `rfc.withSession` with `rfc.session` in `DmsDocumentAdapter.js:62,134`. That bug existed at `04e80a07`.

**Documented decisions**
- ADR-0001 (pure façade, partly superseded).
- ADR-0002 (the app database is permanent; data classes; retention).
- The Stage 3/4 SAP documents (`docs/architecture/sap-*-stage*.md`) are plans, not implementation.

**Historical**
- `GoodsReceiptPostingAttempt` was removed. The table is kept (`docs/decisions/goods-receipt-database-cleanup-plan.md`).

**Uncommitted or partial per `WORKSTATUS.md`**
- Stage 4 R0 fixes and RBAC Phase 1 are marked PARTIAL.
- The four-eyes live proof is pending (`WORKSTATUS.md` Current Status).

**Not verified**
- BTP principal propagation.
- The production db kind.
- Whether a cookie session can stand in for the JWT in production. `applySessionCookie` has no `NODE_ENV` gate: `srv/auth/sessionCookie.js:152`.
- The XSUAA `logon_name` claim.
