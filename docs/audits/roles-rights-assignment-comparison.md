# Phase 3 — Read-only user-assignment comparison

**As of:** 2026-12-05

**Status:** Repository-backed comparison completed; actual user-level migration comparison is **BLOCKED** pending target-environment assignment evidence.
**Write status:** READ-ONLY. No SAP, BTP, or database writes were made. No live SAP/BTP assignment query was run.

## Executive summary

The repository defines the role and scope policies needed to interpret assignments, but it does not contain deployed XSUAA role-collection memberships, SAP PFCG user-to-role rows, or runtime application-override values. A dated SAP read-only aggregate is documented below, but it contains no principals and cannot drive user-level migration. Therefore, this report does not claim to represent who currently holds any role.

No `UserRole` assignment is proposed or migrated. In particular, no existing `Admin` assignment is converted to `SecurityAdmin`. The target principal mapping and review/approval of any row-level mismatches remain unresolved.

## Source comparison

| Source | Repository evidence | Comparison result | Evidence status |
|---|---|---|---|
| XSUAA scopes and role templates | [xs-security.json:6](../../xs-security.json#L6), [role templates at line 61](../../xs-security.json#L61), [role collections at line 162](../../xs-security.json#L162) | Defines 10 scopes, 10 role templates, and 10 role collections. The `Admin` template references all 10 current scopes ([line 73](../../xs-security.json#L73)). The repository does not show which users are assigned to deployed role collections. | Definitions confirmed; deployed memberships **UNKNOWN**. |
| SAP PFCG assignments | [sapRoleMapper.js:184](../../srv/auth/sapRoleMapper.js#L184) reads a signing-in user's roles through `BAPI_USER_GET_DETAIL`; [role-map.json](../../config/role-map.json) defines how named SAP roles map to app roles. [sign-in-and-roles.md:63](../../docs/architecture/sign-in-and-roles.md#L63) records a read-only SAP aggregate dated 2026-12-04. | The documented snapshot counted 219 sign-in-capable dialog users, 138 with a mapped role and 81 falling back to Viewer. It has no principal-to-role rows, is not a current live check, and is insufficient to create user assignments. | Historical aggregate confirmed in repo; current per-user assignments **UNKNOWN**. |
| Current role-map results | [role-map.json](../../config/role-map.json), validated by [sapRoleMapper.test.js:58](../../test/unit/auth/sapRoleMapper.test.js#L58) | 24 exact SAP-role keys map to 7 distinct app roles. All mapped app roles are in the current app-role list and XSUAA templates. `Admin` is not a PFCG role-map result. | Repository policy confirmed; per-user results **UNKNOWN**. |
| Application user overrides | [appUsers.js:10](../../srv/auth/appUsers.js#L10) documents `APP_ADMIN_USERS`, `APP_USER_ROLES`, and `APP_USERS_FILE`; [config/app-users.json](../../config/app-users.json) is empty. | Runtime environment overrides and any externally mounted user file were not read. Package-defined development mocks are disabled; the test profile has one active mock with broad roles, including `Admin`, and is excluded from production assignment comparison. | Checked-in file and test fixture confirmed; deployed overrides **UNKNOWN**. |
| Proposed database assignments | [UserRole model](../../db/auth/authorization-schema.cds#L41); [catalogue test assertion](../../test/integration/authorizationCatalogue.test.js#L97) | No `UserRole` seed file or proposed user assignment rows exist. The in-memory catalogue test asserts that assignments are empty. Production database contents were not inspected. | Local seed/test state confirmed; production contents **UNKNOWN**. |
| Plant and warehouse scope | [role-scope.json](../../config/role-scope.json), [scope resolution](../../srv/auth/roleScope.js#L79) | The 24 scope keys exactly match the 24 role-map keys. Scope is unioned from the user's SAP roles, but no user-level role list is available to calculate any user's effective scope. The code documents this file as a read-only SAP-derived snapshot dated 2026-12-04 ([roleScope.js:13](../../srv/auth/roleScope.js#L13)); it was not revalidated against SAP for this report. | Repository snapshot confirmed; current SAP values and per-user scope **NOT VERIFIED**. |

### Static differences requiring review, not automatic correction

- The XSUAA templates `Admin`, `WarehouseManager`, and `SapLogsReader` have no corresponding SAP PFCG role-map output. This is a source difference, not proof of an assignment error; XSUAA membership and explicit override values are unavailable.
- `SecurityAdmin`, `SecurityAuditor`, and `BusinessAdmin` exist only in the local database catalogue. They are absent from [xs-security.json](../../xs-security.json), the current runtime role list in [appUsers.js:34](../../srv/auth/appUsers.js#L34), and the SAP role map. Their rights and runtime identity mapping are not defined.
- `Admin` is broad in the current XSUAA policy. Its role template references every currently defined scope; that is not evidence that every user assigned `Admin` should receive `SecurityAdmin`.
- No row-level mismatch can be classified or approved without the actual user assignment sources. Treating missing evidence as a match would be unsafe.

## SAP PFCG role map and configured organization scope

The following is the complete repository mapping of SAP role names to application roles and the configured role-level plants/warehouses. `*` means all values; `none` means the role adds no explicit values in that dimension. The source links identify the exact mapping and scope lines. This table is not a user assignment list.

| SAP PFCG role | Mapped app roles | Plants | Warehouses | Source |
|---|---|---|---|---|
| `Z_SALES_GROUP_L1` | Viewer, SalesManager | `*` | none | [map:2](../../config/role-map.json#L2), [scope:6](../../config/role-scope.json#L6) |
| `Z_SALES_GROUP_L2` | Viewer, SalesRepresentative | `*` | none | [map:3](../../config/role-map.json#L3), [scope:7](../../config/role-scope.json#L7) |
| `Z_SALES_GROUP_L3` | Viewer, SalesRepresentative | `*` | none | [map:4](../../config/role-map.json#L4), [scope:8](../../config/role-scope.json#L8) |
| `Z_SAP_BR_SALES_MANAGER` | Viewer | none | none | [map:5](../../config/role-map.json#L5), [scope:9](../../config/role-scope.json#L9) |
| `ZSD_CREAMS` | Viewer, SalesRepresentativeNoBilling | 1110, 1160 | none | [map:6](../../config/role-map.json#L6), [scope:10](../../config/role-scope.json#L10) |
| `Z_PURCHASE_GROUP_L1` | Viewer, PurchasingManager | `*` | `*` | [map:7](../../config/role-map.json#L7), [scope:11](../../config/role-scope.json#L11) |
| `Z_PURCHASE_GROUP_L1_101_HOD` | Viewer, PurchasingManager | `*` | `*` | [map:8](../../config/role-map.json#L8), [scope:12](../../config/role-scope.json#L12) |
| `Z_PURCHASE_GROUP_L2` | Viewer, PurchasingManager | `*` | `*` | [map:9](../../config/role-map.json#L9), [scope:13](../../config/role-scope.json#L13) |
| `Z_PURCHASE_GROUP_L3` | Viewer, PurchasingManager | `*` | `*` | [map:10](../../config/role-map.json#L10), [scope:14](../../config/role-scope.json#L14) |
| `ZWM_WM_ALL` | Viewer, WarehouseClerk | `*` | `*` | [map:11](../../config/role-map.json#L11), [scope:2](../../config/role-scope.json#L2) |
| `Z_WM_STOCK_ENGG` | Viewer | none | W01, W04, W12, W13, W15 | [map:12](../../config/role-map.json#L12), [scope:3](../../config/role-scope.json#L3) |
| `Z_SD_DISPATCH` | Viewer, WarehouseClerk | 1120, 1130, 1600, 1610 | W01, W02, W12, W13 | [map:13](../../config/role-map.json#L13), [scope:4](../../config/role-scope.json#L4) |
| `Z_SD_DISPATCH_ASCL` | Viewer, WarehouseClerk | 1110, 1120, 1130, 1600, 1610, 1640, 2100 | W01 | [map:14](../../config/role-map.json#L14), [scope:5](../../config/role-scope.json#L5) |
| `Z_F1511A` | Viewer, MaintenanceUser | `*` | none | [map:15](../../config/role-map.json#L15), [scope:15](../../config/role-scope.json#L15) |
| `Z_PLANT_MAINTENANCE_GROUP_L2` | Viewer, MaintenanceUser | none | none | [map:16](../../config/role-map.json#L16), [scope:16](../../config/role-scope.json#L16) |
| `Z_PM_L2_MECH` | Viewer, MaintenanceUser | none | none | [map:17](../../config/role-map.json#L17), [scope:17](../../config/role-scope.json#L17) |
| `Z_PLANT_MAINTENANCE_GROUP_L3` | Viewer, MaintenanceUser | 1110, 1120, 1130, 1140, 1150, 1160, 2100, 2120 | none | [map:18](../../config/role-map.json#L18), [scope:18](../../config/role-scope.json#L18) |
| `Z_PM_GROUP_L1_8202` | Viewer, MaintenanceUser | 1130 | none | [map:19](../../config/role-map.json#L19), [scope:19](../../config/role-scope.json#L19) |
| `Z_PM_GROUP_L1_8203` | Viewer, MaintenanceUser | 1120, 1500, 1520, 1600, 1610 | none | [map:20](../../config/role-map.json#L20), [scope:20](../../config/role-scope.json#L20) |
| `Z_PM_GROUP_L1_ASCL` | Viewer, MaintenanceUser | 2100, 2120 | none | [map:21](../../config/role-map.json#L21), [scope:21](../../config/role-scope.json#L21) |
| `Z_PM_GROUP_L1_HW` | Viewer, MaintenanceUser | 1110, 1160, 1510, 1630, 1640 | none | [map:22](../../config/role-map.json#L22), [scope:22](../../config/role-scope.json#L22) |
| `Z_PM_GROUP_L1_PANOLI` | Viewer, MaintenanceUser | 1140 | none | [map:23](../../config/role-map.json#L23), [scope:23](../../config/role-scope.json#L23) |
| `Z_PM_L1_MNG` | Viewer, MaintenanceUser | none | none | [map:24](../../config/role-map.json#L24), [scope:24](../../config/role-scope.json#L24) |
| `ZPP_PMREQ` | Viewer, MaintenanceUser | none | none | [map:25](../../config/role-map.json#L25), [scope:25](../../config/role-scope.json#L25) |

## Proposed database assignments and approval gate

**Proposed `UserRole` rows: none.** No principal-to-role assignment is inferred from a PFCG role name, an XSUAA template, an override source, or a test fixture. No `Admin` user is proposed as `SecurityAdmin`.

Before any migration is considered, obtain and reconcile read-only, target-identified evidence for:

1. Deployed XSUAA role-collection membership, including stable principal identifiers and collection names.
2. SAP PFCG assignments for the same people, with assignment validity dates and the target SAP system identified.
3. Effective application overrides from `APP_ADMIN_USERS`, `APP_USER_ROLES`, and any mounted `APP_USERS_FILE`, using a secure review path that does not put secrets or unnecessary personal data in this report.
4. Effective plant/warehouse scope for those assignments, checking current SAP values against the repository snapshot.
5. A reviewed mapping from the source principal to `UserRole.principalId`; the canonical identity format is not established by this report.

Present every difference for explicit review and approval before any database write. Do not automatically convert an existing `Admin` assignment to `SecurityAdmin`; the target role's rights and the affected user's approval must be decided separately. No production database or SAP assignment was changed.
