# Sign-in and roles (login screen)

Applies to self-hosted Docker, which is the production target (ADR-0005), and to local development: users sign in on
the login screen. In self-hosted production the app database decides the roles (`UserRole`, filled by the
[SAP sync](sap-user-role-sync.md)), and the server refuses to start with another `APP_USER_ROLE_SOURCE`.
On BTP (frozen) users come in through XSUAA single sign-on; the login action answers HTTP 403 there.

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
   default and never required. Assigning `"Admin"` there grants Admin immediately on every request (and hot-reloads from `APP_USERS_FILE` without restart).
3. **SAP roles**: the user's SAP roles are read with `BAPI_USER_GET_DETAIL` (`ACTIVITYGROUPS[].AGR_NAME`).
   Only role assignments valid today (`FROM_DAT`/`TO_DAT`) count. Since role audit step 1 (2026-12-09) the application
   roles are **derived from the SAP authorization data** of those roles, never from their names: sign-in reads
   `AGR_1251`, `AGR_TCODES`, `USOBHASH` and `AGR_1252` READ-ONLY through `SapAuthorizationReader` (the SAP sync's reader,
   technical RFC user) and runs `sapCapabilityMatrix.deriveUserCapabilities`, the same function the SAP sync uses
   (`srv/auth/sapRoleMapper.js`). The plant / warehouse scope of the session comes from the same derivation.
   `config/role-map.json` holds only explicit Viewer overrides of exact SAP role names (`{"<SAP role>": ["Viewer"]}`;
   any other entry is refused at load); an override applies only when that SAP role justifies no write role.
4. **Defaults**: when nothing is derived, or the BAPI call or the authorization-data read fails or times out, the user gets only
   `APP_DEFAULT_ROLES` (never Admin or a governance role; the env examples leave it empty since the role audit of
   2026-12-08, so such a user has no business role). A warning with the user name is logged. It never falls back to
   more roles.

## Role registry (role audit 2026-12-08)

`srv/auth/permissions.json` → `"roles"` is the one role registry: every application role code with its one
description, category, whether defaults/SAP may grant it (`neverDefault`, `sapSync`), the roles it implies and its
BTP role collection and template scopes. The same code is the CAP role (`@requires`), the database `Role.code`
(`srv/authorization/seed/saps4hana.authorization-Role.csv`, same description) and the XSUAA scope.
`test/unit/auth/roleRegistry.test.js` fails when any hand-written list (`KNOWN_ROLES`, `NEVER_DEFAULT_ROLES`,
`CAP_TO_DB_ROLE_MAP`, `PRIVILEGED_NON_SYNC_ROLES`, `ROLE_SCOPE_DIMENSIONS`, the seed, `xs-security.json`) differs.

- **Exact identifiers.** Role codes are case-sensitive and matched exactly; `config/role-map.json` keys are exact
  upper-case SAP role names (refused otherwise). No prefix, suffix or similar-name matching anywhere.
- **Inheritance only where declared.** The app applies only the registry's `implies` (today: `Admin` →
  `SapLogsReader`) through `withImpliedRoles` in `srv/auth/permissions.js`. The BTP role templates of
  `SalesManager`, `WarehouseManager`, `SecurityAdmin` and `Admin` bundle other scopes; the registry declares them and
  the test proves each bundle adds no right the template's own role lacks.
- **One SAP translation (role audit step 1, 2026-12-09; closes D1).** Every mode derives app roles with
  `sapCapabilityMatrix.deriveUserCapabilities` from SAP authorization data: the SAP sync for `database`/`hybrid` mode,
  sign-in for `mapped` mode (BTP default; refused in self-hosted production). The same SAP role therefore gives the same app role in every mode;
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
- **`WarehouseManager`** has the same rights as `WarehouseClerk` and is a retirement candidate; it is kept until the
  BTP role-collection assignments are known. Since role audit step 4 (2026-12-09) it is no longer derived from SAP
  data (registry `"sapSync": false`, `EXPLICIT_GRANT_ONLY_ROLES` in `sapCapabilityMatrix.js`): SAP data that matched it
  gives `WarehouseClerk`, which has the same rights; it is reachable only by explicit grant. **`SAPS4HANA_LogAuditor`** is the legacy name of the `SapLogsReader`
  role collection, kept so existing BTP assignments stay valid.
- **Lineage.** `UserRole.externalRoleName` (up to 2000 characters) lists the whole names of the SAP roles that
  justify an SAP_SYNC row; it used to be cut at 80 characters.
- **Configured administrators.** Roles that `APP_ADMIN_USERS` / `APP_USER_ROLES` / `APP_USERS_FILE` seeded into the
  database are revoked (audited, history kept) once the configuration no longer grants them; an unreadable file
  revokes nothing, and roles granted by an administrator are never touched.

Application roles: see the registry; `MaintenanceViewer` reads maintenance orders and notifications only.

Step 3 needs RFC (SAP NW RFC SDK and `node-rfc`) in the running server. Without it every user without an
override gets the default roles; see `docs/deployment/rfc-production-readiness.md`.

## Historical SAP role-name mapping (`config/role-map.json`, 2026-12-04 to 2026-12-08) — superseded 2026-12-09

Kept for history. Since role audit step 1 (2026-12-09) business roles are derived from SAP authorization data, not
from this table; `config/role-map.json` now holds only `Z_SAP_BR_SALES_MANAGER` and `Z_WM_STOCK_ENGG` → `Viewer`. The
user decisions below to map named SAP roles to a business role (2026-12-04) no longer apply: whether a holder of
those roles gets a business role now depends on the role's authorization values in SAP.

| Application role | SAP roles that grant it | Module write access |
| :--- | :--- | :--- |
| `Viewer` | only `Z_SAP_BR_SALES_MANAGER` and `Z_WM_STOCK_ENGG`, and every user who falls back to `APP_DEFAULT_ROLES`. Since 2026-12-08 (audit F8) no entry that grants a business role also grants Viewer | none (read only) |
| `PurchasingManager` | `Z_PURCHASE_GROUP_L1`, `Z_PURCHASE_GROUP_L1_101_HOD`, `Z_PURCHASE_GROUP_L2`, `Z_PURCHASE_GROUP_L3` | MM: create purchase order |
| `SalesManager` | `Z_SALES_GROUP_L1` | SD: inquiry, order, return, invoice release/cancel; LE: delivery, billing document |
| `SalesRepresentative` | `Z_SALES_GROUP_L2`, `Z_SALES_GROUP_L3` | SD: inquiry, order, return; LE: delivery, billing document |
| `SalesRepresentativeNoBilling` | `ZSD_CREAMS` | SD: inquiry, order, return; LE: delivery; no billing document creation |
| `WarehouseClerk` | `ZWM_WM_ALL`, `Z_SD_DISPATCH`, `Z_SD_DISPATCH_ASCL` | WM: handling units, packing instructions, labels; LE: delivery |
| `MaintenanceUser` | `Z_F1511A`, `Z_PLANT_MAINTENANCE_GROUP_L2`, `Z_PM_L2_MECH`, `Z_PLANT_MAINTENANCE_GROUP_L3`, `Z_PM_GROUP_L1_8202`, `Z_PM_GROUP_L1_8203`, `Z_PM_GROUP_L1_ASCL`, `Z_PM_GROUP_L1_HW`, `Z_PM_GROUP_L1_PANOLI`, `Z_PM_L1_MNG`, `ZPP_PMREQ` | PM: create maintenance notification; reads maintenance notifications, maintenance orders and the AI service (audit F8, 2026-12-08) |
| `WarehouseManager` | **none** | same as WarehouseClerk; reachable only through `APP_USER_ROLES` / `APP_USERS_FILE` |
| `SapLogsReader` | **none** | read SM21/SM20; given automatically with Admin, otherwise only through an override entry |
| `Admin` | never mapped | everything; only `APP_ADMIN_USERS` or an explicit override entry |

**Default-role fallback.** A user whose valid SAP roles include none of the names above signs in with
`APP_DEFAULT_ROLES` (empty in the env examples since the role audit of 2026-12-08; a server that still sets `Viewer`
grants Viewer) and a warning naming the user is logged (`No SAP role matched role-map.json for ...`). A READ-ONLY lookup
on 2026-12-04 (`RFC_READ_TABLE` on `USR02` and `AGR_USERS`) found 219 dialog users who can sign in (unlocked, valid
today, connection user excluded): 101 hold a mapped SAP role and **118 fall back to Viewer**. All 118 hold other SAP
roles; the most common are `ZSU53`, `ZSAP_UI2_USER_700`, `Z_GENERAL_ALL_TCODE`, `Z_PROJECT_SYSTEM_L1/L3`, then
`Z_PLANT_MAINTENANCE_GROUP_L2` (22), `Z_PM_L2_MECH` (11), `Z_SD_DISPATCH` / `Z_SD_DISPATCH_ASCL` (11 each),
`ZSD_SHIPMENT`, `ZVL02N_FIORI`, `Z_SD_INVOICE` (9 each). Whether any of them should grant a module role is a business
decision (**Not verified** from the role names alone). To give such users a module role, add the SAP role name to
`config/role-map.json`.
On 2026-12-04 the user decided to map `Z_PLANT_MAINTENANCE_GROUP_L2` and `Z_PM_L2_MECH` to `MaintenanceUser`. A READ-ONLY
recount afterwards found 127 users with a mapped role (MaintenanceUser 74) and **92 falling back to Viewer**.
On 2026-12-04 the user also decided to map `Z_SD_DISPATCH` and `Z_SD_DISPATCH_ASCL` to `WarehouseClerk` (their menus hold
delivery, handling unit and packing instruction transactions; actual authorization values **Not verified**); `ZSD_SHIPMENT`
stays unmapped. The READ-ONLY recount then found 138 users with a mapped role (WarehouseClerk 28) and **81 falling back to Viewer**.

**Authorization values check (2026-12-04).** A READ-ONLY `RFC_READ_TABLE` on `AGR_1251` for every role above
compared each role's SAP authorization values with the app role it grants. Purchasing (`M_BEST_*` create), sales
(`V_VBAK_*`, `V_LIKP_VST`, `V_VBRK_*` create), `ZWM_WM_ALL`, the dispatch roles and the two PM L2 roles (`I_QMEL`
with notification types) match. Two did not: `Z_WM_STOCK_ENGG` holds only stock display (LX02, ZWM_STOCK) and
`Z_SAP_BR_SALES_MANAGER` holds only Fiori launchpad entries (`S_SCOPE`, `S_SERVICE`, `S_TCODE`). By the user's decision
both now grant **Viewer only**; their holders are still counted as mapped, not as fallback. `Z_F1511A` keeps
`MaintenanceUser` by the user's decision, although its `I_QMEL` notification type field is empty (its own create
authority in SAP is **Not verified**). SAP still checks every write against the user's own SAP authorizations.

**Fallback users reviewed (2026-12-04).** A READ-ONLY review of the 81 Viewer-fallback users (216 distinct SAP roles)
read, per authorization object, which of their roles hold create authority for the app's write actions (`M_BEST_BSA`,
`V_VBAK_AAT`, `V_LIKP_VST`, `I_QMEL`), then each candidate's description and menu (`AGR_TEXTS`, `AGR_TCODES`). By the
user's decision: the PM roles `Z_PLANT_MAINTENANCE_GROUP_L3`, `Z_PM_GROUP_L1_8202/8203/ASCL/HW/PANOLI`, `Z_PM_L1_MNG`
and `ZPP_PMREQ` (menus with IW21, `I_QMEL` with notification types) now grant `MaintenanceUser`, and `ZSD_CREAMS`
("CRAMS Sales Only": VA01, VA11, VA21, VL01N) grants `SalesRepresentative`; 6 fallback users gain a module role. A READ-ONLY recount afterwards found 144 users
with a mapped role (MaintenanceUser 83, SalesRepresentative 40) and **75 falling back to Viewer**.
Not mapped: `Z_VA11` (inquiries only), master-data apps `Z_F1602`/`Z_F3163`, and the four roles whose purchase-order
create authority is incidental (central contracts, supplier quotations, workflows, project system). Delivery create
(`V_LIKP_VST` 01) appears in 48 of these roles, including `Z_GENERAL_ALL_TCODE` and QM roles, so it was not used to
grant `WarehouseClerk`. 5 fallback users hold `ZSAP_ALL` (full SAP access); it is not mapped (the app never derives
Admin from an SAP role) and is recorded as a finding for SAP Basis.

**M1 decision (2026-12-04).** The user later chose to map `ZSD_CREAMS` to `Viewer` plus
`SalesRepresentativeNoBilling`: it retains the existing SalesRepresentative capabilities except billing document
creation, which remains limited to `SalesRepresentative` and `SalesManager`.

**Viewer only on its own (audit F8, 2026-12-08).** Every SAP role that grants a business role used to grant `Viewer`
too, so every mapped user could read purchasing, billing, delivery, warehouse and maintenance data. By the user's
decision the 22 entries that grant a business role no longer include `Viewer`; a mapped user reads only the services
listed for their roles in `srv/auth/permissions.json`. `MaintenanceUser`, which read only maintenance notifications,
also reads `MaintenanceOrderService` and `AIService` (permissions, CDS `@requires`, and the seeded `RoleRight` rows).
Unchanged: the two Viewer-only entries. The `APP_DEFAULT_ROLES` fallback (decision F8-C: keep Viewer for now) was
revisited by the role audit of 2026-12-08: the env examples now leave it empty; a running server keeps its own value
until its environment is changed.
`test/unit/auth/sapRoleMapper.test.js` fails when an entry grants Viewer together with another role. Signed-in users
keep their old roles until they sign in again. A database whose authorization catalogue was seeded before this change
does not get the two new `RoleRight` rows (the seed runs only on an empty catalogue); a SecurityAdmin adds them with
`grantRoleRight`.

**One permission source (`srv/auth/permissions.json`, 2026-12-04).** The file lists every module's write actions
(the app roles that may perform them; Admin always may; the CDS actions they call) and the read roles of every CDS
application service. The CDS `@requires` annotations enforce every request; `test/unit/auth/permissionsMatchCds.test.js`
fails when any entity, function or action differs from the file, when a service is missing from it, or when a
write action is open to Viewer. The UI holds no role list of its own: `AuthService.getPermissions()` serves the
write actions, the UI loads them at start-up (`AuthService.loadPermissions`) and refuses every action until they
are loaded. The AI service and the SAP log check read their roles from the same file. The file sits under `srv/`
because the production build (`cds build --production`) ships `srv/` but not `config/`.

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

**Audit phase 1 (2026-12-04).** `SalesOrderService.checkATP` POSTs SAP `LORD_ODATA_ORDER_SRV/CheckATP`, whose effect on
the order is **Not verified**, so it is now limited to SalesRepresentative, SalesRepresentativeNoBilling, SalesManager and Admin (action
`sdCheckAvailability` in `srv/auth/permissions.json`, `"ui": false` because no screen uses it). The SAP integration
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
carry their role. Users without a per-role scope (`APP_USER_ROLES`, XSUAA) keep the union attributes.
In `database` mode, every non-`Admin` call to a plant- or warehouse-scoped service fails closed (`403`,
`MISSING_LOCATION_SCOPE` in `srv/auth/authorization/capEnforcer.js`) unless at least one location dimension required
by that module is populated (`RoleScope` or `UserScope`):
- **MM** (`PurchaseOrderService`), **SD** (`SalesInquiryService`, `SalesOrderService`, `CustomerInvoiceService`, `CustomerReturnService`), **LE** (`OutboundDeliveryService`), and **WM** (`QuarantineLabelService`): require `PLANT`.
- **WM** (`HandlingUnitService`, `PackingInstructionService`): require `PLANT` or `WAREHOUSE`; `MibLabelService` requires `WAREHOUSE` or `PLANT` (since `scope.js` derives warehouses from plants).
- **PM** (`MaintenanceOrderService`, `MaintenanceNotificationService`, `MaintenanceService`): require `PLANT`, `MAINT_PLANT`, or `WORK_PLANT` (`PM_NOTIF_TYPE` alone is not a location scope).
  A maintenance order is checked with `WORK_PLANT` for its planning plant and `MAINT_PLANT` for its maintenance plant when the user holds both; a `PLANT` value of the same role limits further. Without both, `PLANT` alone decides (`srv/pm/maintenance-order/orderPlantScope.js`). Notification status changes read the notification's plants and type from SAP and check them the same way.
- **Unscoped / governance services** (`AuthService`, `AuthorizationService`, `DashboardService`, `AIService`, `AdminService`, `SapLogsService`): no location dimension required.
- **Count queries (`/$count`)**: `filterCapResultByScope` rejects scalar `/$count` responses with `403` for non-`Admin` callers on any entity whose declared fields include a restricted org dimension, so out-of-scope rows are never counted.
`config/role-scope.json` is no longer read at sign-in; it now scopes only the
two Viewer overrides, for the SAP sync without AGR_1252 data. The paragraph and table below describe the file-based
scope that applied until 2026-12-08 and are kept for history; the `Z_SD_DISPATCH_ASCL` W01 pin decided on 2026-12-04
(audit L4) no longer applies at sign-in. `"*"` means every plant / warehouse; with no plant a non-Admin sees no plant-scoped data, and with plants but no warehouses the warehouses are
derived from the plants (the app's plant-to-warehouse map). Admin is unrestricted. Users from `APP_USER_ROLES` /
`APP_USERS_FILE` get no scope. `APP_ROLE_SCOPE_FILE=<path>` reads another file; a missing or invalid file gives no scope.

Values seeded from SAP (READ-ONLY `AGR_1252` org levels and `AGR_1251` authorization values) and decided by the user:

| SAP role | Plants | Warehouses |
|---|---|---|
| `ZWM_WM_ALL` | `*` (org level empty in SAP; decided: all) | `*` |
| `Z_WM_STOCK_ENGG` | none (empty in SAP) | W01, W04, W12, W13, W15 |
| `Z_SD_DISPATCH` | 1120, 1130, 1600, 1610 | W01, W02, W12, W13 |
| `Z_SD_DISPATCH_ASCL` | 1110, 1120, 1130, 1600, 1610, 1640, 2100 | derived from plants (decided) |
| `Z_SALES_GROUP_L1/L2/L3` | `*` | none |
| `Z_PURCHASE_GROUP_*` | `*` | `*` |
| `Z_F1511A` | `*` | none |
| `Z_SAP_BR_SALES_MANAGER`, `Z_PLANT_MAINTENANCE_GROUP_L2`, `Z_PM_L2_MECH` | none (empty in SAP) | none |
| `ZSD_CREAMS` | 1110, 1160 | derived from plants |
| `Z_PLANT_MAINTENANCE_GROUP_L3` | 1110, 1120, 1130, 1140, 1150, 1160, 2100, 2120 | derived from plants |
| `Z_PM_GROUP_L1_8202` / `_8203` / `_ASCL` / `_HW` / `_PANOLI` | 1130 / 1120, 1500, 1520, 1600, 1610 / 2100, 2120 / 1110, 1160, 1510, 1630, 1640 / 1140 | derived from plants |
| `Z_PM_L1_MNG`, `ZPP_PMREQ` | none (empty in SAP) | none |

The scope is fixed for the session: a change to the file or to the user's SAP roles applies at the next sign-in.

## PM notification types per user (2026-12-04)

At sign-in, for a user who gets `MaintenanceUser` and not `Admin`, the server asks SAP which PM notification types
(`TQ80`, `QMTYP = '01'`) the user may create: `AUTHORITY_CHECK` on `I_QMEL` (`QMART` = type, `TCD` = IW21) for that
user, run with the connection user as the role lookup is
(`MaintenanceNotificationAdapter.getAuthorizedNotificationTypes`). The answer covers all the user's SAP roles, mapped
or not, and is kept with the session (user attributes `PmNotificationTypes`, `PmNotificationTypesCheck`).
`getValueHelps` then offers only those types (and their priorities), and `createNotification` refuses any other type
with 403. If the check fails, the user still signs in but may create no notification this session (fail closed; a
warning naming the user is logged) and the create screen says to sign in again. Admin and users not signed in through
the SAP session (BTP XSUAA, mocked or token users) are not limited here; SAP checks at create time in any case. The
check costs about 0.5 s at sign-in (READ-ONLY live run, 2026-12-04).

## When a change applies

A browser session (cookie) or a token is checked again on every request.

| Change | Applies |
| :--- | :--- |
| A role added or removed in SAP, a user locked in SAP | At the user's next sign-in. |
| A mapped SAP role reaches its end date (`TO_DAT`) | The session ends after that day; the next sign-in maps the roles again. |
| A user removed from `APP_ADMIN_USERS` | At once: Admin is checked against the list on every request. |
| A user added to `APP_ADMIN_USERS` | At the user's next sign-in (at once for a user with an override entry). |
| An override entry added, changed or removed | At once for the entry's roles; a user whose entry was removed signs in again. |
| `APP_ALLOW_ANY_SAP_USER` switched off | At once: users known by no list are refused. |

## Local password

`LOCAL_DEV_PASSWORD` is a shared password for listed users on a development server (`NODE_ENV=development`) or in
the isolated Docker profile (`APP_ROLE=cap-local`). It is never accepted for an administrator: a user named in
`APP_ADMIN_USERS`, or listed with Admin anywhere.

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

The password is sent to SAP, and kept for the session, exactly as typed: leading or trailing spaces are never
trimmed, because SAP decides whether they belong to the password. Only an empty or all-blank password is refused
without asking SAP.

> **Scheduled database synchronization (`NODE_ENV=development` / DB mode):** see [sap-user-role-sync.md](sap-user-role-sync.md) for scheduled/incremental `USR02`/`USH02`/`AGR_USERS`/`AGR_1252` (and HTTP `USERSERVICE` fallback) synchronization, strict zero-default role handling (`APP_STRICT_SAP_ROLES`), and automatic session revocation on SAP locks/expirations.
