# Automatic SAP S/4HANA User & Authorization Synchronization

**Verified as of:** 2026-12-08  
**Scope:** Self-hosted production (`NODE_ENV=production` with `CDS_ENV=selfhosted`, ADR-0005) and local development: roles come from the app database. BTP (frozen; `NODE_ENV=production` without that profile) stays on `'mapped'`.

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
  - **Warehouse & Handling Units:** `L_LGNUM` or `V_LIKP_VST` create/change, plus WM execution evidence — a `WM_CORE_TCODES` transaction (`HU02`, `POP1`, `POP2`, `LT01`, `LT10`) in the role menu / `S_TCODE` or as an exact `L_TCODE`, or a WM OData service — -> `WarehouseClerk` (`WarehouseManager` is explicit-grant only since 2026-12-09); display-only `LX02` / `HUMO` / QM stock inspection does not escalate. Since 2026-12-09 the label transaction `ZMIB` alone is not evidence (warning `WAREHOUSECLERK_NOT_DERIVED_LABEL_ONLY:<SAP role>`), the non-existent `ZQUAR` was removed, and each grant records its evidence in the user summary (e.g. `ZPP_MANAGER_1130->WarehouseClerk[LT10]`). Whether `LT10` / `LT01` (transfer orders, no app function) and the delivery service `LE_SHP_QC_DLVNOREF_SRV` should justify the whole role is an open business decision.
  - **Plant Maintenance:** `I_AUART` + `I_SWERK` -> `MaintenanceUser`; `I_QMEL`/`I_INGRP`/`I_TCODE` alone remain read-only.
  - **Non-escalation:** `SAP_ALL`, `SAP_NEW`, and `PRIVILEGED_NON_SYNC_ROLES` (`Admin`, `SecurityAdmin`, `Auditor`, `SapLogsReader`, `UserAdmin`, `RoleAdmin`) are never auto-granted from SAP sync.

### Organizational Scope Isolation, Clamping & Fail-Closed Revocation
- **12 Org Dimensions (`AGR_1252`):** `PLANT`, `WAREHOUSE`, `COMPANY_CODE`, `PURCH_ORG`, `PURCH_GROUP`, `SALES_ORG`, `DIST_CHANNEL`, `DIVISION`, `SHIPPING_POINT`, `MAINT_PLANT`, `WORK_PLANT`, and `PM_NOTIF_TYPE` (including `LOW`/`HIGH` range expansion).
- **Per-Role Scope Isolation (F4):** `UserScope.role_code` binds SAP-synced org scopes to the granting role; `resolveDbScope` evaluates only scopes matching active resource roles so `SalesManager` `PLANT:*` never widens `WarehouseClerk` operations.
- **Clamping & Revocation:** Manual `UserScope` rows are intersected (`SAP_SYNC ∩ MANUAL`) and validated at write time in `scopeManagement.js` so manual grants cannot exceed the active SAP ceiling (`403`). When a dimension or role right is removed in SAP, sync writes `explicitlyRevoked = true` / revokes `UserRole` immediately (`EMPTY_SAP_SNAPSHOT_ABORTED` protects against accidental full-wipe on empty SAP responses).

- **No location, no access (2026-12-15, database mode):** a role that grants a service, but holds none of the location limits that service uses, is refused with 403 "Your role has no plant or warehouse assigned for this app". Any one of them is enough: purchasing, sales, delivery and quarantine labels need `PLANT`; handling units, packing instructions and MIB labels `PLANT` or `WAREHOUSE`; maintenance `PLANT`, `MAINT_PLANT` or `WORK_PLANT`. Admin is exempt. The fix is in SAP (PFCG org levels), or a manual scope for a manual role. A plain `/$count` request on such data is refused for these users. Known limit: the total that comes with a list (`$count=true`) is SAP's total less the rows dropped from the loaded page, so it can still count rows outside the user's limits (number only).

### XSUAA Identity Reconciliation, Distributed Lease & Rollback Strategy
- `PrincipalIdentityMap` links external XSUAA/email subjects (`(origin, externalSubject)`) to `(sapSystemId, sapClient, sapUsername)`.
- `SapSyncState` coordinates scheduled/manual runs via `claimOwner` / `claimExpiresAt` DB leases; every run logs immutable telemetry and counts in `SapSyncRun`. The audit log gets a `policy_change` entry for the run only when it changed roles, scopes or users, or failed.
- A failed `AGR_1251`, `AGR_TCODES`, `AGR_AGRS` or `AGR_1252` read aborts the run and keeps the last verified roles. A failed `UST04` or `USER_ADDR` read is only logged: profiles and full names decide no role.
- **Rollback Strategy (`APP_USER_ROLE_SOURCE`):** BTP only: setting `APP_USER_ROLE_SOURCE=mapped` (the BTP default when unset) immediately reverts runtime role evaluation to verified XSUAA role collections without rolling back DB schema migrations. `hybrid` or `database` enables DB-authoritative `UserRole` and `PrincipalIdentityMap` evaluation once SAP NW RFC SDK and identity mappings are verified.

## 3. Root-cause fixes (`v3`, 2026-12-08)

### What changed

| # | Root cause | Fix |
| --- | --- | --- |
| 1 | Sign-in synced roles by SAP role **name** (`role-map.json`), competing with the capability-driven sync | Sign-in only runs `reconcileSapRolesAtSignIn` (revoke-only). Grants come only from `syncAllSapUsersAndRoles` (AGR_1251 / AGR_TCODES / AGR_1252). |
| 2 | HTTP USERSERVICE fallback granted by role name by default outside production; those rows were never revoked later | `SAP_HTTP_FALLBACK_MODE` defaults to `directory_only` everywhere: lifecycle + revoke-only. A verified `SAP_SYNC` role stays only while one of its source SAP roles is still assigned; rows granted by the unverified HTTP mapping are revoked. `mapped_unverified` needs an explicit opt-in and is refused in production. |
| 3 | A derived role with no resolvable org scope was granted and read as unrestricted | An auth instance whose org field is empty or an unresolved `$VAR` grants nothing; role scope = AGR_1252 org levels ∪ org values of the **justifying** (write) instances; a role with no scope is not granted (`syncWarnings: SCOPE_UNRESOLVED:<AGR>-><role>`). |
| 4 | AGR_1252 read failure continued the sync with unscoped grants | Sync aborts with `SAP_ORG_SCOPE_READ_FAILED`; the last verified state is kept and the scheduler retries with backoff. |
| 5 | (suspected) manual scope exceeding SAP | No change needed: a dimension SAP leaves unset is not checked, so a manual scope there only narrows access (pinned by a test). |
| 6 | Viewer fallback for users without a role | Removed: unset `APP_DEFAULT_ROLES`, an empty listed role set, and an empty token give **no** role. A user listed with an empty role list may no longer sign in. `APP_DEFAULT_ROLES` set explicitly is still honoured (never privileged roles). |

The literal AGR_1251 org field names (`WERKS`, `EKORG`, `EKGRP`, `VKORG`, `VTWEG`, `SPART`, `VSTEL`, `LGNUM`, `SWERK`, `IWERK`, `QMART`) follow the AGR_1252 `$VARBL` names already in `SapAuthorizationReader.js`; that the tracked objects carry exactly these fields is **Not verified** against a live AGR_1251 read here.

Unchanged by design: `APP_USER_ROLE_SOURCE=mapped` (BTP default) still takes roles from XSUAA / sign-in mapping; this sync drives access only in `database` / `hybrid` mode.

### Migration

1. Deploy to a non-production instance with `APP_USER_ROLE_SOURCE=database` and an RFC-capable runtime (NW RFC SDK + `node-rfc`).
2. Run one READ-ONLY full sync (`AuthorizationService.triggerSapSync`), then check `SapSyncRun` (`ok`) and `SapUserDirectory.syncWarnings` for `SCOPE_UNRESOLVED` entries. Each one is a SAP role whose org levels need maintenance in PFCG (SAP is the source of truth), not an app override.
3. Expect, and communicate, these access changes: users without a justified SAP role (formerly Viewer) see no business modules; name-mapped HTTP grants are revoked on hosts without RFC; roles without SAP org scope disappear until PFCG is fixed.
4. Only after review, switch the target environment from `mapped` to `database`/`hybrid` (separate approval).

### Rollback

- Access engine: `APP_USER_ROLE_SOURCE=mapped` (instant; no data change). Not in self-hosted production, which refuses to start with it: go back to the previous image instead ([`docker.md`](../deployment/docker.md), "Updating the stack on the server").
- HTTP name-based grants (non-production only): `SAP_HTTP_FALLBACK_MODE=mapped_unverified`.
- Viewer default: set `APP_DEFAULT_ROLES=Viewer`.
- Code: revert the `v3` commit. Revoked `SAP_SYNC` rows are re-granted by the next full sync once the code or SAP data justifies them; nothing is deleted (revocations are status changes and audited).
