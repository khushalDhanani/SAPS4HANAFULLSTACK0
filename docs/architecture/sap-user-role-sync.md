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
   - SecurityAdmins can also trigger on-demand sync and inspect `SapUsers` / `SapSyncStates` in **Administration → Roles & Rights → Users**.
