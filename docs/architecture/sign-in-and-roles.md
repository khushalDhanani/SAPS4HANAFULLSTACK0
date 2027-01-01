# Sign-in and roles (login screen)

Applies to self-hosted Docker, which is the production target (ADR-0005), and to local development: users sign in on
the login screen. In self-hosted production the app database decides the roles (`UserRole`, filled by the
[SAP sync](sap-user-role-sync.md)), and the server refuses to start with another `APP_USER_ROLE_SOURCE`.

## Who may sign in

A user signs in with their own SAP user name and password. SAP checks the password
(`srv/integration/s4hana/AuthAdapter.js`); the application never stores it.

| Setting | Effect |
| :--- | :--- |
| `APP_ALLOW_ANY_SAP_USER=true` | Every SAP user with a valid password may sign in. No user list is needed. |
| `APP_ALLOW_ANY_SAP_USER=false` (or unset) | Only users named in `APP_ADMIN_USERS`, `APP_USER_ROLES` or `APP_USERS_FILE` may sign in; anyone else is refused before SAP is asked. |

The SAP connection user (`S4_USERNAME`) can never sign in, and `S4_PASSWORD` is refused as a login password
for every user. At startup a warning is logged when `S4_USERNAME` is named in `APP_ADMIN_USERS` or
`APP_USER_ROLES`. Use a technical SAP user for the connection, not a person's own logon.

## Which roles a user gets

Decided once SAP has accepted the user's own password, in this order:

1. **Admin** is given only to users named in `APP_ADMIN_USERS` (comma-separated SAP logon names,
   case-insensitive) or explicitly assigned `"Admin"` in `APP_USER_ROLES` / `APP_USERS_FILE` (e.g. `config/app-users.json`).
   No default (`APP_DEFAULT_ROLES`), no SAP role, no `config/role-map.json` entry, and no `package.json` mocked user grants it.
   A user named in `APP_ADMIN_USERS` gets Admin on top of the roles from steps 2 to 4, also while SAP cannot be asked for roles.
2. **Optional override**: an entry for the user in `APP_USER_ROLES` or `APP_USERS_FILE`. Both are empty by
   default and never required. In production a change of the setting reaches the stored roles at the next restart or SAP sync (see "When a change applies").
3. **SAP roles**: the user's SAP roles are read with `BAPI_USER_GET_DETAIL` (`ACTIVITYGROUPS[].AGR_NAME`).
   Only role assignments valid today (`FROM_DAT`/`TO_DAT`) count. Since role audit step 1 (2026-12-09) the application
   roles are **derived from the SAP authorization data** of those roles, never from their names: sign-in reads
   `AGR_1251`, `AGR_TCODES`, `USOBHASH` and `AGR_1252` READ-ONLY through `SapAuthorizationReader` (the SAP sync's reader,
   technical RFC user) and runs `sapCapabilityMatrix.deriveUserCapabilities`, the same function the SAP sync uses
   (`srv/auth/sapRoleMapper.js`). The plant / warehouse scope of the session comes from the same derivation.
   Sign-in remembers the service names from `USOBHASH` for one hour (the same for every user); everything about the user
   is read at each sign-in, and the SAP sync reads all of it each time.
   `config/role-map.json` holds only explicit Viewer overrides of exact SAP role names (`{"<SAP role>": ["Viewer"]}`;
   any other entry is refused at load); an override applies only when that SAP role justifies no write role.
4. **Defaults**: when nothing is derived, or the BAPI call or the authorization-data read fails or times out, the user gets only
   `APP_DEFAULT_ROLES` (never Admin or a governance role; the env examples leave it empty since the role audit of
   2026-12-08, so such a user has no business role). A warning with the user name is logged. It never falls back to
   more roles.

## Role registry (role audit 2026-12-08)

`srv/auth/permissions.json` → `"roles"` is the one role registry: every application role code with its one
description, category, whether defaults/SAP may grant it (`neverDefault`, `sapSync`) and the roles it implies. The same code is the CAP role (`@requires`), the database `Role.code`
(`srv/authorization/seed/saps4hana.authorization-Role.csv`, same description).
`test/unit/auth/roleRegistry.test.js` fails when any hand-written list (`KNOWN_ROLES`, `NEVER_DEFAULT_ROLES`,
`CAP_TO_DB_ROLE_MAP`, `PRIVILEGED_NON_SYNC_ROLES`, `ROLE_SCOPE_DIMENSIONS`, the seed) differs.

- **Exact identifiers.** Role codes are case-sensitive and matched exactly; `config/role-map.json` keys are exact
  upper-case SAP role names (refused otherwise). No prefix, suffix or similar-name matching anywhere.
- **Inheritance only where declared.** The app applies only the registry's `implies` (today: `Admin` →
  `SapLogsReader`) through `withImpliedRoles` in `srv/auth/permissions.js`.
- **One SAP translation (role audit step 1, 2026-12-09; closes D1).** Every mode derives app roles with
  `sapCapabilityMatrix.deriveUserCapabilities` from SAP authorization data: the SAP sync for `database`/`hybrid` mode,
  sign-in for `mapped` mode (local development only; refused in production). The same SAP role therefore gives the same app role in every mode;
  `test/unit/auth/sapRoleMapper.test.js` proves sign-in and sync agree on the same SAP data. Before, `mapped` mode
  mapped SAP role names through `config/role-map.json` and could differ (e.g. `Z_SALES_GROUP_L2`/`L3`:
  `SalesRepresentative` by name, `SalesManager` by capability in the local database). The SAP sync's fallbacks that
  have no authorization data (HTTP USERSERVICE opt-in, a reader without AGR_1251) still read `config/role-map.json`, so
  they can grant nothing but its Viewer overrides.
- **Wildcard entry points are not app use (2026-12-09).** A full wildcard transaction (`S_TCODE TCD='*'`) or OData
  service (`S_SERVICE SRV_NAME='*'`) no longer counts as proof that an SAP role uses an app's create transactions or
  services (`_tcodeMatches` / `_hasServiceMatch` in `sapCapabilityMatrix.js`), so an SAP_ALL-style role (e.g.
  `ZSAP_ALL`) derives a business role only from explicit transactions / services it holds. Explicit codes and partial
  patterns (`VA0*`) still count; display roles that rest on the authorization object itself (MaintenanceViewer from
  `I_QMEL`) are unchanged. READ-ONLY impact on the connected system: 24 grants of 10 users not derived, none of which
  those users held under the former name mapping.
- **One role per family** (role audit step 2, 2026-12-09): `SalesRepresentativeNoBilling` ⊂ `SalesRepresentative` ⊂
  `SalesManager` and `MaintenanceViewer` ⊂ `MaintenanceUser` by rights (`ROLE_FAMILIES` in `sapCapabilityMatrix.js`;
  `test/unit/auth/authorization/roleFamilies.test.js` keeps the subset true). When SAP data derives two roles of a
  family, the narrower one is dropped only if the wider role covers its scope in every dimension and its validity;
  otherwise both stay, so no data access is lost. Applies to sign-in and the SAP sync alike.
- **`WarehouseManager`** has the same rights as `WarehouseClerk` and is a retirement candidate; removing it needs
  the repository owner's decision. Since role audit step 4 (2026-12-09) it is no longer derived from SAP
  data (registry `"sapSync": false`, `EXPLICIT_GRANT_ONLY_ROLES` in `sapCapabilityMatrix.js`): SAP data that matched it
  gives `WarehouseClerk`, which has the same rights; it is reachable only by explicit grant.
- **Lineage.** `UserRole.externalRoleName` (up to 2000 characters) lists the whole names of the SAP roles that
  justify an SAP_SYNC row; it used to be cut at 80 characters.
- **Configured administrators.** Roles that `APP_ADMIN_USERS` / `APP_USER_ROLES` / `APP_USERS_FILE` seeded into the
  database are revoked (audited, history kept) once the configuration no longer grants them; an unreadable file
  revokes nothing, and roles granted by an administrator are never touched.

Application roles: see the registry; `MaintenanceViewer` reads maintenance orders and notifications only.

`MaintenanceApprover` (2026-12-31) approves purchase requisitions of external maintenance operations (`PM02`, `PM03`):

- Only an explicit grant gives it (`EXPLICIT_GRANT_ONLY_ROLES`), never SAP data or a default.
- It reads no orders. Grant it together with `MaintenanceUser` or `MaintenanceViewer`.
- It needs plants of its own. In `database` mode it is refused without them; the plants of the other role do not count.
- The app refuses the creator of a requisition, also an administrator. SAP then checks the user's own release right (`M_EINK_FRG`).

Step 3 needs RFC (SAP NW RFC SDK and `node-rfc`) in the running server. Without it every user without an
override gets the default roles; see `docs/deployment/rfc-production-readiness.md`.

## Permissions and pages

**One permission source (`srv/auth/permissions.json`, 2026-12-04).** The file lists every module's write actions
(the app roles that may perform them; Admin always may; the CDS actions they call) and the read roles of every CDS
application service. The CDS `@requires` annotations enforce every request; `test/unit/auth/permissionsMatchCds.test.js`
fails when any entity, function or action differs from the file, when a service is missing from it, or when a
write action is open to Viewer. The UI holds no role list of its own: `AuthService.getPermissions()` serves the
write actions, the UI loads them at start-up (`AuthService.loadPermissions`) and refuses every action until they
are loaded. The SAP log check reads its roles from the same file.

**Pages per role (`routes` in `srv/auth/permissions.json`, audit step 5, 2026-12-04).** Every UI5 route names the
service its page reads and, for a create page, its write action; `login`, the empty hash and `dashboard` are open to
any signed-in user. Who may open a page is computed from the file (`routeAccess()`: the service's read roles, for a
create page only the roles of its action plus Admin) and served by `AuthService.getRouteAccess()`. The UI wraps the
router's `parse()`: a signed-in user who may not open a page is sent back to the dashboard with the message
`routeNoAccess` before the page is created, so it sends no request. The side navigation shows a module only when the
user may open one of its pages, the dashboard hides the tiles of closed pages and disables closed create entries
with their `noPerm_*` message, and SAP Logs shows for SapLogsReader (User Master stays Admin-only). Examples: a Viewer
cannot open the create pages or the Quarantine and MIB label pages; a SapLogsReader-only user sees Overview and SAP
Logs. The backend still enforces every request; `permissionsMatchCds.test.js` fails when a manifest route is missing
from the file or a dashboard tile is not bound to its page permission, and the role-matrix E2E checks every role.
Invoice cancel has its own UI action (`sdCancelInvoice`, SalesManager) since 2026-12-04; the Release and Cancel
buttons of the invoice list, toolbar and rows, are disabled with a permission message for any other role.

**Audit phase 1 (2026-12-04).** The SAP integration
diagnostics (`/admin/diagnostics/sap`, `/health/diagnostic`) accept Admin only; a `TechnicalUser` role that no role
source defines no longer opens them. Both routes together answer 10 requests per minute per user (anonymous requests:
per address), then HTTP 429 (`srv/common/health.js`).

**Cached SAP data is per user.** SAP data is read with the signed-in user's own SAP credentials, so every cache holding
it is kept per SAP user session (`currentCacheScope` in `srv/integration/s4hana/SapRequestContext.js`): `TtlCache`
does this for every cache built on it, the LE shipping-point and approval-status caches do it themselves
(2026-12-04), and so does the business configuration cache (`srv/common/BusinessConfigResolver.js`, audit phase 1).

## Plant and warehouse scope (`config/role-scope.json`, M7, 2026-12-04)

Plant-scoped reads and writes (WM handling units, quarantine labels, LE deliveries) and the MIB label screen use the
user's `Plant` and `WarehouseNumber` attributes through one helper, `srv/auth/scope.js` (audit step 6, 2026-12-04;
before, the rule lived in three WM files with copies in the LE code). No other backend file reads these attributes;
`test/unit/auth/scopeOneHelper.test.js` fails if one does.
Since role audit step 1 (2026-12-09) an SAP-mapped user's attributes are set at sign-in from the SAP authorization
data of their roles: the union, over the derived app roles, of their `PLANT` and `WAREHOUSE` scopes (AGR_1252 org
levels and the org values of the justifying AGR_1251 instances; `srv/auth/sapRoleMapper.js`). A derived role whose
scope SAP leaves undefined is not granted. Since role audit step 3 (2026-12-09) the session also keeps each derived
role's own scope (user attribute `RoleScope`), and in `mapped` mode the request check (`capEnforcer`) limits a request
to the scope of the roles that grant the service it calls: a user holding SalesManager with plant `*` and
WarehouseClerk with plant 1120 sees only 1120 in WM services, and the union of both in a service both roles grant.
A matched role without a recorded scope adds nothing. `database` mode is unchanged: its `SAP_SYNC` scope rows already
carry their role. Users without a per-role scope (`APP_USER_ROLES`) keep the union attributes.
In `database` mode, every non-`Admin` call to a plant- or warehouse-scoped service fails closed (`403`,
`MISSING_LOCATION_SCOPE` in `srv/auth/authorization/capEnforcer.js`) unless at least one location dimension required
by that module is populated (`RoleScope` or `UserScope`):
- **MM** (`PurchaseOrderService`), **SD** (`SalesInquiryService`, `SalesOrderService`, `CustomerInvoiceService`, `CustomerReturnService`), **LE** (`OutboundDeliveryService`), and **WM** (`QuarantineLabelService`): require `PLANT`.
- **WM** (`HandlingUnitService`, `PackingInstructionService`): require `PLANT` or `WAREHOUSE`; `MibLabelService` requires `WAREHOUSE` or `PLANT` (since `scope.js` derives warehouses from plants).
- **PM** (`MaintenanceOrderService`, `MaintenanceNotificationService`): require `PLANT`, `MAINT_PLANT`, or `WORK_PLANT` (`PM_NOTIF_TYPE` alone is not a location scope).
  A maintenance order is checked with `WORK_PLANT` for its planning plant and `MAINT_PLANT` for its maintenance plant when the user holds both; a `PLANT` value of the same role limits further. Without both, `PLANT` alone decides (`srv/pm/maintenance-order/orderPlantScope.js`). Notification status changes read the notification's plants and type from SAP and check them the same way.
- **Unscoped / governance services** (`AuthService`, `AuthorizationService`, `DashboardService`, `UserManagementService`, `SapLogsService`): no location dimension required.
- **Count queries (`/$count`)**: `filterCapResultByScope` rejects scalar `/$count` responses with `403` for non-`Admin` callers on any entity whose declared fields include a restricted org dimension, so out-of-scope rows are never counted.
`config/role-scope.json` is no longer read at sign-in; it now scopes only the
two Viewer overrides, for the SAP sync without AGR_1252 data. `"*"` means every plant / warehouse; with no plant a non-Admin sees no plant-scoped data, and with plants but no warehouses the warehouses are
derived from the plants (the app's plant-to-warehouse map). Admin is unrestricted. Users from `APP_USER_ROLES` /
`APP_USERS_FILE` get no scope. `APP_ROLE_SCOPE_FILE=<path>` reads another file; a missing or invalid file gives no scope.

In `mapped` mode (local development) the scope is fixed for the session; in `database` mode the stored scope rows are read
with every request.

## PM notification types per user (2026-12-04)

At sign-in, for a user who gets `MaintenanceUser` and not `Admin`, the server asks SAP which PM notification types
(`TQ80`, `QMTYP = '01'`) the user may create: `AUTHORITY_CHECK` on `I_QMEL` (`QMART` = type, `TCD` = IW21) for that
user, run with the connection user as the role lookup is
(`MaintenanceNotificationAdapter.getAuthorizedNotificationTypes`). The answer covers all the user's SAP roles, mapped
or not, and is kept with the session (user attributes `PmNotificationTypes`, `PmNotificationTypesCheck`).
`getValueHelps` then offers only those types (and their priorities), and `createNotification` refuses any other type
with 403. If the check fails, the user still signs in but may create no notification this session (fail closed; a
warning naming the user is logged) and the create screen says to sign in again. Admin and users not signed in through
the SAP session (mocked or token users) are not limited here; SAP checks at create time in any case. The
check costs about 0.5 s at sign-in (READ-ONLY live run, 2026-12-04).

## When a change applies

Production uses the role source `database`: every request takes the user's roles and scopes from the stored rows
(`applyDatabaseUserRolesMiddleware` in `srv/auth/authorization/capEnforcer.js`). The SAP sync and the configured users
(`APP_ADMIN_USERS`, `APP_USER_ROLES`, `APP_USERS_FILE`) fill those rows. `SAP_SYNC_INTERVAL_SEC` sets the interval (120 s by default).

| Change | Applies in production |
| :--- | :--- |
| A role added in SAP | With the next SAP sync. Sign-in only takes roles away. |
| A role removed or a user locked in SAP | With the next SAP sync, or at the user's next sign-in if that is earlier. |
| `APP_ADMIN_USERS`, `APP_USER_ROLES` or `APP_USERS_FILE` changed | With the next restart or SAP sync. A change in `.env` always needs a restart. |
| A role or scope changed in Roles & Rights | With the next request, once the change is approved where approval is needed. |
| `APP_ALLOW_ANY_SAP_USER` switched off | After the restart: users known by no list are refused. |

Local development can use the role source `mapped`: the session keeps the roles read at sign-in, so an SAP change applies
at the next sign-in, and `APP_ADMIN_USERS` and the override entries are checked on every request.

## Server log

The SAP answer to a sign-in check is logged on the server only: `HTTP 401` (SAP did not accept the user name
and password), `HTTP 403` (SAP refused the read of the Gateway service catalog) or a connection error. The log
names the user and never contains a password or token.

An `HTTP 403` on the catalog read does not refuse the sign-in. SAP answers 401 for a wrong password, a locked user
or an expired password; a 403 comes only after SAP has logged the user on, when the user has no authorization for
the Gateway catalog `/IWFND/CATALOGSERVICE` (no Fiori/Gateway role; INFERRED from a user with a valid password,
no lock and no such role, 2026-12-04). The user signs in with the roles mapped from their SAP roles. Every later
SAP call runs with the user's own credentials, so SAP still decides what they may read or post; a screen backed by
an OData service they are not authorized for shows SAP's 403 there.

How a session and its password survive a restart or a deployment: [docker.md](../deployment/docker.md), "Sign-in passwords in memory" and "Session store".

The password is sent to SAP, and kept for the session, exactly as typed: leading or trailing spaces are never
trimmed, because SAP decides whether they belong to the password. Only an empty or all-blank password is refused
without asking SAP.

> **Scheduled database synchronization (role source `database`, production included):** see [sap-user-role-sync.md](sap-user-role-sync.md) for scheduled/incremental `USR02`/`USH02`/`AGR_USERS`/`AGR_1252` (and HTTP `USERSERVICE` fallback) synchronization, strict zero-default role handling (`APP_STRICT_SAP_ROLES`), and automatic session revocation on SAP locks/expirations.
