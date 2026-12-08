# Automatic SAP S/4HANA User & Authorization Synchronization

**Verified as of:** 2026-12-08  
**Scope:** Self-hosted / local database-authoritative mode (`NODE_ENV=development` or `APP_USER_ROLE_SOURCE=database`). BTP XSUAA (`NODE_ENV=production`) stays on `'mapped'` until target identity/XSUAA cutover is separately approved.

## 1. Audited SAP S/4HANA 2024 Private Cloud APIs

Live READ-ONLY probes against the connected S/4HANA 2024 Private Cloud system confirmed the following API surface:

| API / Endpoint | Verified Status | Capabilities & Limitations |
| :--- | :--- | :--- |
| **RFC: `USR02`, `USER_ADDR`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `AGR_1252`** (`RFC_READ_TABLE`) & **`BAPI_USER_GET_DETAIL`** | **Primary transport** (requires SAP NW RFC SDK / `node-rfc`) | Exposes complete SU01 user master (`USTYP`, `UFLAG` locks, `GLTGV`/`GLTGB` validity — password hashes strictly excluded), incremental `USH02` delta cursors, PFCG role assignments (`EXCLUDE` respected, `AGR_AGRS` composite expansion), and live `AGR_1252` org levels (`$WERKS`, `$LGNUM`). |
| **OData V2 `/sap/opu/odata/iwfnd/USERSERVICE`** | **ACTIVE (`200 OK`)** over `S4HttpClient` (HTTP fallback) | Exposes `UserCollection` and `/UserCollection('<USER>')/roles` (`agr_name`, `from_dat`, `to_dat`). **Does not expose** `UFLAG` lock flags, `USTYP`, `GLTGV`/`GLTGB` expiry, `$expand=roles` (`400`), or `AGR_1252` org levels (`lifecycleVerified=false`). |
| **Cloud IAM OData / SCIM** (`API_BUSINESS_USER_SRV`, `APS_IAM_*`, `SU01_USER_SRV`, `/IWFND/CONFIG`, `/sap/bc/scim/*`) | **UNAVAILABLE (`403`/`404`)** | Not published in SAP Gateway on this Private Cloud system. |
| **SOAP `/sap/bc/srt/scs/sap/querybusinessuserin`** | `?wsdl` `200`, runtime binding `500` | No SOAMANAGER binding active (`Has wsdl:service binding? false`); BP-linked business users only; no `AGR_1252` org levels. |

## 2. Architecture & Security Invariants

1. **SAP Integration Boundary (`srv/integration/s4hana/admin/SapAuthorizationReader.js`):**
   All RFC (`USR02`, `USER_ADDR`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `AGR_1252`) and OData (`/iwfnd/USERSERVICE`) reads stay exclusively inside `srv/integration/s4hana/`, with bounded concurrency and retry/backoff on transient `429`/`5xx`/network faults. Password hash columns (`BCODE`, `PASSCODE`, `PWDSALTEDHASH`) are never requested.
2. **Persistence (`db/auth/authorization-schema.cds`):**
   - `SapUserDirectory`: tracks each SAP user's `username`, `fullName`, `userType`, `uflag`, `isLocked`, `validFrom`, `validTo`, `isExpired`, `existsInSap`, `directoryStatus` (`ACTIVE` | `LOCKED` | `EXPIRED` | `NON_DIALOG` | `DELETED` | `HTTP_PARTIAL`), and `lifecycleVerified`.
   - `SapSyncState`: stores durable `USH02` cursor watermark (`lastCursorAt`, `lastCursorKey`), last full sync timestamp, transport, error message, metrics, and exponential backoff (`consecutiveFailures`, `nextRetryAt`).
   - `UserRole` and `UserScope`: distinguish `source = 'SAP_SYNC'` from `source = 'MANUAL'` (audit & provenance fields retained).
3. **Strict Source-of-Truth & Non-Escalation Rules (`srv/authorization/userRoleSync.js`):**
   - **Zero fallback by default (`APP_STRICT_SAP_ROLES !== 'false'`):** Unmapped SAP users (for example users holding only PP/non-Fiori SAP GUI roles) receive **zero** CAP business roles (`defaultRoles = []`) instead of `Viewer`.
   - **No privileged escalation:** `Admin`, `SecurityAdmin`, `SecurityAuditor`, `BusinessAdmin`, and `SapLogsReader` are never granted or reactivated via `SAP_SYNC`.
   - **Manual overrides & restrictions preserved:** Manual `ACTIVE` rows and any manual revocations (`revokedBy !== 'SAP_SYNC'`) on `UserRole` or `UserScope` are never overwritten or re-enabled by sync.
   - **Immediate lifecycle revocation:** Locking (`UFLAG != 0`), expiring (`GLTGV`/`GLTGB`), marking non-dialog (`USTYP != 'A'`), or removing a user from SAP revokes all `SAP_SYNC` roles/scopes, invalidates `AuthorizationCache`, and destroys active in-memory SAP sessions (`sapSessionStore.destroySessionsForUser`).
4. **Server-Side Enforcement (`srv/auth/authorization/capEnforcer.js`):**
   On every request in `database` mode, `applyDatabaseUserRolesMiddleware` and `authorizeCapRequest`/`authorizeExpressRequest` verify `SapUserDirectory` lifecycle state (`LOCKED`/`EXPIRED`/`NON_DIALOG`/`DELETED` → fail closed `403`, and `AuthService.getUserInfo()` reports `authenticated: false` to sign out stale browser sessions), sync `req.user` roles from effective DB `UserRole` rows, and update live `Plant`/`WarehouseNumber` scopes from `RoleScope`/`UserScope` rows.
5. **Scheduling & Operations (`srv/authorization/sapSyncScheduler.js` & `AuthorizationService.triggerSapSync`):**
   - Single-leader timer (`CF_INSTANCE_INDEX=0`, disabled under Jest/test profile).
   - Configuration env vars:
     - `SAP_SYNC_INTERVAL_SEC` (default `120`; set `0` to disable background polling)
     - `SAP_SYNC_FULL_INTERVAL_MS` (default `300000` / 5 min full `USR02`+`AGR_USERS`+`AGR_1252` reconcile between `USH02` delta checks)
     - `SAP_SYNC_HTTP_CONCURRENCY` (default `10`, max `20`; page size `200` on `/iwfnd/USERSERVICE` HTTP fallback)
     - `SAP_SYNC_ALLOW_HTTP_FALLBACK` (default `true`; set `false` to require NW RFC SDK strictly)
     - `APP_STRICT_SAP_ROLES` (default `true`; keeps unmapped users at zero access)
   - Sync performance optimizations:
     - Incremental `RFC_READ_TABLE` delta queries (`USH02` changes ≤ 25 users) fetch only affected `BNAME` rows via `OR`-batched `OPTIONS` instead of full-table scans.
     - `syncAllSapUsersAndRoles` preloads `Role`, `SapUserDirectory`, `UserRole`, and `UserScope` in batch queries and skips no-op SQL `UPDATE` statements for unchanged directory, role, and scope rows.
   - Administration UX (`#/admin/role-rights` → **Users** & **Scopes** tabs):
     - Typeahead `showSuggestion` suggestions on `Principal ID` inputs, one-click Inspect/Manage from **Synchronized SAP User Directory**, and client-side search + status/source filters with `Clear` and `growing` pagination across **Synchronized SAP User Directory**, **All User Role Assignments**, and **User Scopes** tables.
   - SecurityAdmins can also trigger on-demand sync and inspect `SapUsers`, `SapSyncStates`, `SapSyncRuns`, `PrincipalIdentityMaps`, `capabilitiesSummary`, and `syncWarnings` in **Administration → Roles & Rights → Users**.

## 2. Universal PFCG Capability Engine & Security Guarantees (`v2`, 2026-12-08)

### Root Causes Identified & Resolved
- **Capability discovery beyond role names:** Live Gateway `/iwfnd/USERSERVICE` exposes assigned role names/descriptions only (no `USR02.UFLAG`/`USTYP`/`GLTGV`/`GLTGB`, `AGR_AGRS`, `AGR_1251`, or `AGR_1252`), and `ZUSER_MENU` is unauthorized (`403 /IWFND/MED/170`). Automatic capability grants in production therefore require NW RFC (`RfcClient.readTable` with byte-offset/length slicing from `FIELDS`), failing closed on HTTP-only hosts (`RFC_REQUIRED_FOR_AUTO_GRANTS`).
- **Least-privilege catalogue & PM isolation:** Stripped `$XSAPPNAME.Viewer` from business role templates in `xs-security.json`, isolated `MaintenanceOrderService` and `MaintenanceNotificationService` from cross-module PO/Sales/WM roles, reclassified `UserManagementService` lock/unlock/notify actions under `UserManagementService.write`, and enforced `/admin/diagnostics/sap` and `/health/diagnostic` via `capEnforcer`.
- **Login & lifecycle safety:** Removed legacy `login.loadRoleScope()` overwrite of synced `AGR_1252` scopes and enforced `SapUserDirectory` block/expiry checks at both sign-in and middleware execution (`AUTH_SAP_ACCOUNT_BLOCKED`).

### Capability Derivation (`srv/authorization/sapCapabilityMatrix.js`)
- Evaluates `AGR_1251` per `(OBJECT, AUTH)` instance (`DELETED !== 'X'`, highest active `TO_DAT` precedence) alongside `AGR_TCODES` and resolved `AGR_AGRS` composites:
  - **Purchasing:** `M_BEST_BSA`/`M_BEST_EKO`/`M_BEST_EKG`/`M_BEST_WRK` + `ME21N`/`ME22N` -> `PurchasingManager`.
  - **Sales & Billing:** `V_VBAK_VKO`/`V_VBAK_AAT` + `V_VBRK_FKA`/`V_VBRK_VKO` -> `SalesManager`, `SalesRepresentative`, or `SalesRepresentativeNoBilling` (explicitly withholding billing create when `V_VBRK_*` or `VF01` is absent). `V_LIKP_VST` alone does not grant Sales access.
  - **Warehouse & Handling Units:** `L_LGNUM` + LE/WM delivery/HU/TO objects (`V_LIKP_VST`, `S_LE_HU`/`L_HU`, `L_TA_*`, `VL32N`/`LT01`/`HU02`) -> `WarehouseManager` or `WarehouseClerk`; display-only `LX02` / QM stock inspection does not escalate.
  - **Plant Maintenance:** `I_AUART` + `I_SWERK` -> `MaintenanceUser`; `I_QMEL`/`I_INGRP`/`I_TCODE` alone remain read-only.
  - **Non-escalation:** `SAP_ALL`, `SAP_NEW`, and `PRIVILEGED_NON_SYNC_ROLES` (`Admin`, `SecurityAdmin`, `Auditor`, `SapLogsReader`, `UserAdmin`, `RoleAdmin`) are never auto-granted from SAP sync.

### Organizational Scope Isolation, Clamping & Fail-Closed Revocation
- **12 Org Dimensions (`AGR_1252`):** `PLANT`, `WAREHOUSE`, `COMPANY_CODE`, `PURCH_ORG`, `PURCH_GROUP`, `SALES_ORG`, `DIST_CHANNEL`, `DIVISION`, `SHIPPING_POINT`, `MAINT_PLANT`, `WORK_PLANT`, and `PM_NOTIF_TYPE` (including `LOW`/`HIGH` range expansion).
- **Per-Role Scope Isolation (F4):** `UserScope.role_code` binds SAP-synced org scopes to the granting role; `resolveDbScope` evaluates only scopes matching active resource roles so `SalesManager` `PLANT:*` never widens `WarehouseClerk` operations.
- **Clamping & Revocation:** Manual `UserScope` rows are intersected (`SAP_SYNC ∩ MANUAL`) and validated at write time in `scopeManagement.js` so manual grants cannot exceed the active SAP ceiling (`403`). When a dimension or role right is removed in SAP, sync writes `explicitlyRevoked = true` / revokes `UserRole` immediately (`EMPTY_SAP_SNAPSHOT_ABORTED` protects against accidental full-wipe on empty SAP responses).

### XSUAA Identity Reconciliation, Distributed Lease & Rollback Strategy
- `PrincipalIdentityMap` links external XSUAA/email subjects (`(origin, externalSubject)`) to `(sapSystemId, sapClient, sapUsername)`.
- `SapSyncState` coordinates scheduled/manual runs via `claimOwner` / `claimExpiresAt` DB leases; every run logs immutable telemetry and counts in `SapSyncRun`.
- **Rollback Strategy (`APP_USER_ROLE_SOURCE`):** Setting `APP_USER_ROLE_SOURCE=mapped` (the production default when unset) immediately reverts runtime role evaluation to verified XSUAA role collections without rolling back DB schema migrations. `hybrid` or `database` enables DB-authoritative `UserRole` and `PrincipalIdentityMap` evaluation once SAP NW RFC SDK and identity mappings are verified.
