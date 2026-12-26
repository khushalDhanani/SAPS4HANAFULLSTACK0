# F4 / F8 — Decision note: role-bound scope and the default Viewer role

> The AI feature was removed on 2026-12-26; its parts below are history.

Date: 2026-12-08. Source findings: F4 and F8 in [rbac-security-audit-2026-12-08.md](rbac-security-audit-2026-12-08.md).
Status: **decided 2026-12-08** (see [Decisions taken](#decisions-taken)). F8-B is implemented; F8-C and F4 are deferred.

## F4 — Plant and warehouse scope is a union over all of a user's SAP roles

### Today (CONFIRMED)

- `srv/auth/sapRoleMapper.js:13,258-266` gives the user the union of the app roles mapped from all their SAP roles that are valid today. `srv/auth/roleScope.js` (`scopeOfRoles`) gives the union of those roles' plants and warehouses from `config/role-scope.json`.
- The scope is attached to the user, not to the app role it came with. `srv/auth/scope.js` (`plantScope`, `warehouseScope`) then applies that one scope to every plant- and warehouse-scoped action.
- **Example from the config:** `Z_SD_DISPATCH` grants `WarehouseClerk` for plants `1120, 1130, 1600, 1610`, and `Z_SALES_GROUP_L1` grants `SalesManager` for plants `*`. A user holding both becomes a `WarehouseClerk` in every plant. SAP would evaluate each role's organizational levels separately.
- **Mitigation today:** in self-hosted mode every SAP write still runs as the user and passes SAP's own check. On BTP (F1) it does not.

### Options

| | Option | What changes | Effort / risk |
|---|---|---|---|
| A | **Keep the union** (status quo) | Nothing; document that the app's scope is looser than SAP's for users with several roles. | None. Acceptable only while self-hosted mode (own SAP credentials) is the sole runtime. |
| B | **Scope per app role** (recommended) | At sign-in, keep plants and warehouses per app role: the union over only the SAP roles that grant that app role. A scope check takes the roles allowed for the action and uses the union of those roles' scopes. In the example, `WarehouseClerk` actions get the 4 plants and `SalesManager` actions get `*`. | Medium. Touches `sapRoleMapper.js`, `roleScope.js` and `scope.js` (frozen security digests), the session and token attributes, every scope caller (WM, LE), and DB `RoleScope` / `UserScope` narrowing. Needs full regression and a decision on mocked and XSUAA users, whose attributes are per user, not per role. |
| C | **Intersection** over all roles | The most restrictive scope wins. | Small change, but it wrongly takes access from users whose roles cover different plants. Not recommended. |

## F8 — Every SAP-mapped user is also `Viewer`, and `Viewer` reads every business module

### Today (CONFIRMED)

- **Role mapping:** every entry in `config/role-map.json` includes `Viewer`. Two SAP roles map to `Viewer` alone: `Z_SAP_BR_SALES_MANAGER` and `Z_WM_STOCK_ENGG`.
- **Default:** a user with no mapped SAP role gets `APP_DEFAULT_ROLES`, which defaults to `Viewer` (`srv/auth/appUsers.js`). The live `/opt/sap` backend runs with `APP_ALLOW_ANY_SAP_USER=true` and `APP_DEFAULT_ROLES=Viewer` (live check, 2026-12-08). The last recorded count (2026-12-04 12:02 IST, `docs/archive/WORKSTATUS-archive-2026-12-08.md:1298`) was 219 sign-in-capable users, 144 with a mapped role, and **75 falling back to Viewer**.
- **What Viewer reads** (`srv/auth/permissions.json`): `PurchaseOrderService`, all SD services (including `CustomerInvoiceService`), `OutboundDeliveryService`, `HandlingUnitService`, `PackingInstructionService`, `MaintenanceOrderService`, `MaintenanceNotificationService`, `AIService`.
- **Business roles already read their own module without Viewer:** `PurchasingManager` → PO; Sales roles → SD and LE; `WarehouseClerk`/`WarehouseManager` → LE and WM. Gaps:
  - `MaintenanceUser` reads only `MaintenanceNotificationService`, not `MaintenanceOrderService` or `AIService`.
  - Several roles read PM orders and notifications only because they are listed there explicitly.

### Options

| | Option | What changes | Effect on users | Effort / risk |
|---|---|---|---|---|
| A | **Keep Viewer** (status quo) | Nothing. | No change: every user sees purchasing and billing data. On BTP no SAP filter applies (F1). | None. |
| B | **Drop Viewer from mappings that have a business role** (recommended first step) | Remove `Viewer` from `role-map.json` entries that also grant a business role. Add the reads a business role really needs (e.g. `MaintenanceUser` → `MaintenanceOrderService`), as a permissions and CDS `@requires` change. | 144 mapped users see only their own modules. The 75 fallback users and the two Viewer-only mappings are unchanged. | Low–medium. Touches `role-map.json`, `permissions.json` and the matching CDS `@requires` (frozen baseline and digests). Role-matrix E2E updates. Each business role's read needs must be confirmed by the business. |
| C | **No default role for unmapped users** | Set `APP_DEFAULT_ROLES` to nothing, or `APP_ALLOW_ANY_SAP_USER=false`, on the server. | The 75 fallback users (as of 2026-12-04) can no longer sign in, or sign in with no access, until their SAP roles are mapped. | Configuration only, outside Git (`/opt/sap` env); needs a deploy go. Business decision on who loses access. |
| D | **Module-scoped viewer roles** (`ViewerMM`, `ViewerSD`, …) | New app roles, XSUAA role templates, CDS `@requires`, permissions, UI gating, role map. | Read access follows the module of each SAP role. | High. Broad change across `xs-security.json`, CDS, UI and tests. |

## Recommendation

1. **F8:** do **B** now and decide **C** separately once the fallback users have been reviewed. A fresh READ-ONLY recount would show who still falls back.
2. **F4:** do **B** before any BTP go-live. In self-hosted mode SAP's own check limits the risk meanwhile.

## Decisions needed

1. F8-B: for each business role, which modules besides its own may it read (in particular `MaintenanceUser` → maintenance orders, AI)?
2. F8-C: should unmapped SAP users get no access, or keep `Viewer` for now?
3. F4: per-role scope (B) now, or deferred until BTP?
4. For mocked and XSUAA users with a user-level `Plant`/`WarehouseNumber` attribute, should that attribute keep applying to all their roles?

## Decisions taken (2026-12-08)

The user answered decisions 1–3:

1. **F8-B: yes.** Viewer is removed from every `role-map.json` entry that also grants a business role (22 entries). `MaintenanceUser` also reads maintenance orders and the AI service (`MaintenanceOrderService`, `AIService`), and nothing more. Implemented the same day; see `docs/architecture/sign-in-and-roles.md` and the `WORKSTATUS.md` entry of 2026-12-08 11:50 IST (real clock time).
2. **F8-C: keep Viewer for now** for unmapped users (`APP_DEFAULT_ROLES=Viewer` unchanged).
3. **F4: per-role scope (B) before any BTP go-live.** Not implemented.
4. Not answered: still open, and only relevant once F4-B is built.

## Not verified

- The current number of users falling back to Viewer: the last count is from 2026-12-04, before later role-map changes.
- Whether SAP filters each read service by the user's own authorizations in self-hosted mode (per service).
