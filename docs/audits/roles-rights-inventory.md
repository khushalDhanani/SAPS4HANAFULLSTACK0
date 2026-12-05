# Roles & Rights Authorization Inventory

**Audit date:** 2026-12-05  
**Scope:** Repository implementation, configuration templates, CAP service model, UI authorization affordances, tests.  
**Result:** Repository inventory completed; runtime XSUAA/SAP assignments and external caller authentication remain **NOT VERIFIED**.

## Evidence and limits

- The working tree was clean before this audit; no application behavior changed during the initial inventory. A later follow-up fixed the Fiori password-whitespace issue described below.
- The CDS MCP model lookup failed to compile. As a fallback, the local CAP compiler loaded `srv/` and enumerated the application services and their entities, functions, actions, and effective `@requires` roles.
- Targeted unit tests and isolated authorization E2E checks passed (results are recorded in [WORKSTATUS.md](../../WORKSTATUS.md)).
- The isolated E2E server confirmed SAP was unreachable; no live SAP read or write was attempted.
- `.env`/runtime environment values and user identities in configuration were not displayed. `config/app-users.json` exists and has zero entries. The role-map and scope files contain 24 SAP-role entries each; their values are not copied into this inventory.

## Authentication and role assignment

| File | Authorization responsibility |
|---|---|
| [server.js](../../server.js) | Loads local environment; validates role configuration at startup; installs HTTPS enforcement, SAP-session and local-bearer identity middleware before CAP auth; adds Basic-auth throttling only in development; registers protected AI streaming and health routes. |
| [package.json](../../package.json) | CAP auth profiles: mocked users for local development/tests and JWT/XSUAA for production. Development/test user definitions are not production role assignments. |
| [xs-security.json](../../xs-security.json) | Defines scopes, role templates, and role collections for Viewer, Admin, module roles, log reader, and maintenance user. Admin's template includes the other app scopes; actual BTP user-to-collection assignments are external. |
| [mta.yaml](../../mta.yaml) | Binds XSUAA to CAP, AppRouter, and the HTML5 app deployer; forwards the auth token to CAP. |
| [app/router/xs-app.json](../../app/router/xs-app.json) | AppRouter requires XSUAA for OData, AI streaming, and app content; only health routes use `authenticationType: none`. |
| [srv/auth-service.cds](../../srv/auth-service.cds), [srv/auth-service.js](../../srv/auth-service.js) | `AuthService` uses `@requires: 'any'` for sign-in/session operations and permission metadata. `login` is disabled in production; `getUserInfo` returns anonymous state when no user is authenticated. |
| [srv/auth/appUsers.js](../../srv/auth/appUsers.js) | Validates known application roles and resolves explicit-user overrides, Admin assignments, local CDS users, and default roles. `Admin` cannot come from defaults or SAP role mapping. |
| [srv/auth/sapRoleMapper.js](../../srv/auth/sapRoleMapper.js) | Resolves dated SAP PFCG assignments and maps exact SAP role names; falls back to configured defaults on missing/failed SAP role lookup. |
| [config/role-map.json](../../config/role-map.json) | SAP role → application role mapping. It is not a user-to-role assignment list. |
| [config/app-users.json](../../config/app-users.json) | Optional per-user override file; currently empty. |
| [config/role-scope.json](../../config/role-scope.json) | SAP role → plant/warehouse scope data; not a role assignment list. |
| [config/users.csv.example](../../config/users.csv.example) | Example/template only, not current assignment data. |
| [srv/auth/permissions.json](../../srv/auth/permissions.json), [srv/auth/permissions.js](../../srv/auth/permissions.js) | Single action/service/route permission source; validates roles and returns write and route permissions to the UI. |
| [srv/auth/localTokenUtil.js](../../srv/auth/localTokenUtil.js) | Local-only signed bearer tokens; validates signature, issuer, audience, expiry, roles, and current eligibility. Dev token issuer is disabled in production. |
| [srv/auth/sessionCookie.js](../../srv/auth/sessionCookie.js), [srv/auth/sapSessionStore.js](../../srv/auth/sapSessionStore.js) | HttpOnly SAP session cookie, session role re-check, expiry, and server-side encrypted SAP credentials. Session cookies are Secure outside localhost and SameSite=Lax. |
| [srv/auth/userIdentity.js](../../srv/auth/userIdentity.js) | Resolves identity from trusted CAP/XSUAA attributes; production rejects missing identity rather than using the non-production `SYSTEM` fallback. |
| [srv/auth/mockUserPasswords.js](../../srv/auth/mockUserPasswords.js) | Prevents passwordless mocked accounts and disables wildcard mock users outside isolated tests. |
| [srv/auth/loginThrottle.js](../../srv/auth/loginThrottle.js), [srv/auth/basicAuthThrottle.js](../../srv/auth/basicAuthThrottle.js) | In-memory failed-login limits for login and development Basic authentication. |
| [srv/common/productionGuard.js](../../srv/common/productionGuard.js) | Rejects mocked auth and dev-token flags in production and prevents local S/4 credentials/configuration in production. |
| [srv/integration/s4hana/AuthAdapter.js](../../srv/integration/s4hana/AuthAdapter.js) | Validates the user's own SAP credentials with a read-only SAP Gateway catalog request; credentials remain server-side. |
| [srv/integration/s4hana/RfcClient.js](../../srv/integration/s4hana/RfcClient.js), [srv/integration/s4hana/admin/UserDetailReader.js](../../srv/integration/s4hana/admin/UserDetailReader.js) | Provides the RFC/BAPI path used to read SAP user role assignments. |

**Assignment model:** local assignment overrides come from `APP_ADMIN_USERS`, `APP_USER_ROLES`, and `APP_USERS_FILE`; SAP roles are mapped at sign-in; production role grants are assigned through BTP/XSUAA role collections. The repository has no application API or persistence table for assigning app roles. The Admin User Management UI operates on SAP user details and account locks; it does not edit app role assignments.

## Backend endpoint authorization

All application service contracts are rooted in [srv/service.cds](../../srv/service.cds) and the module CDS files below. Service-level `authenticated-user` guards prevent anonymous access; individual members apply the listed roles. `permissionsMatchCds.test.js` checks the CDS model against `permissions.json`.

| Service and CDS contract | Read access | Explicit writes / sensitive operations | Handler / authorization logic |
|---|---|---|---|
| `AuthService` — [auth-service.cds](../../srv/auth-service.cds) | Public auth/session and permission metadata | `login`, `logout` | [auth-service.js](../../srv/auth-service.js); local login guarded by profile and throttle. |
| `PurchaseOrderService` — [purchase-order/service.cds](../../srv/mm/purchase-order/service.cds) | Viewer, PurchasingManager, Admin | `createPurchaseOrder`: PurchasingManager, Admin | [service.js](../../srv/mm/purchase-order/service.js), [purchaseOrder.handler.js](../../srv/mm/purchase-order/handlers/purchaseOrder.handler.js). |
| `SalesInquiryService` — [sales-inquiry/service.cds](../../srv/sd/sales-inquiry/service.cds) | Viewer, SalesRepresentative, SalesRepresentativeNoBilling, SalesManager, Admin | `createSalesInquiry`: SalesRepresentative, SalesRepresentativeNoBilling, SalesManager, Admin | [salesInquiry.handler.js](../../srv/sd/sales-inquiry/handlers/salesInquiry.handler.js). |
| `SalesOrderService` — [sales-order/service.cds](../../srv/sd/sales-order/service.cds) | Same sales read roles as SalesInquiryService | `createSalesOrder` and `checkATP`: sales roles plus Admin | [salesOrder.handler.js](../../srv/sd/sales-order/handlers/salesOrder.handler.js). `checkATP` is explicitly restricted; whether SAP's POST operation changes order state is **NOT VERIFIED**. |
| `CustomerInvoiceService` — [customer-invoice/service.cds](../../srv/sd/customer-invoice/service.cds) | Viewer and sales roles, Admin | `releaseInvoiceToAccounting`, `cancelBillingDocument`: SalesManager, Admin | [customerInvoice.handler.js](../../srv/sd/customer-invoice/handlers/customerInvoice.handler.js). |
| `CustomerReturnService` — [customer-return/service.cds](../../srv/sd/customer-return/service.cds) | Viewer and sales roles, Admin | `createCustomerReturn`: sales roles plus Admin | [customerReturn.handler.js](../../srv/sd/customer-return/handlers/customerReturn.handler.js); includes a handler-level role check. |
| `OutboundDeliveryService` — [outbound-delivery/service.cds](../../srv/le/outbound-delivery/service.cds) | Viewer, sales roles, warehouse roles, Admin | Delivery creation: SalesRepresentative, SalesRepresentativeNoBilling, SalesManager, WarehouseClerk, WarehouseManager, Admin. Billing creation: SalesRepresentative, SalesManager, Admin only. | [outboundDelivery.handler.js](../../srv/le/outbound-delivery/handlers/outboundDelivery.handler.js); enforces server-derived plant scope. |
| `HandlingUnitService` — [handling-unit/service.cds](../../srv/wm/handling-unit/service.cds) | Viewer, WarehouseClerk, WarehouseManager, Admin | `create`, `pack`, `unpack`, `remove`: warehouse roles, Admin. `labels` is a read-style action. | [service.js](../../srv/wm/handling-unit/service.js); injects authenticated plant scope into adapter calls. |
| `PackingInstructionService` — [packing-instruction/service.cds](../../srv/wm/packing-instruction/service.cds) | Viewer, warehouse roles, Admin | `create`: warehouse roles, Admin | [service.js](../../srv/wm/packing-instruction/service.js). |
| `QuarantineLabelService` — [quarantine-label/service.cds](../../srv/wm/quarantine-label/service.cds) | WarehouseClerk, WarehouseManager, Admin | Label generation and related label/document actions: warehouse roles, Admin | [service.js](../../srv/wm/quarantine-label/service.js); plant scope is server-derived. |
| `MibLabelService` — [mib-label/service.cds](../../srv/wm/mib-label/service.cds) | WarehouseClerk, WarehouseManager, Admin | Sticker generation: warehouse roles, Admin | [service.js](../../srv/wm/mib-label/service.js); warehouse scope is server-derived. |
| `MaintenanceOrderService` — [maintenance-order/service.cds](../../srv/pm/maintenance-order/service.cds) | Viewer and module roles (not MaintenanceUser alone) | No write action in this contract | [service.js](../../srv/pm/maintenance-order/service.js). |
| `MaintenanceNotificationService` — [maintenance-notification/service.cds](../../srv/pm/maintenance-notification/service.cds) | Viewer, all module roles, MaintenanceUser, Admin | `createNotification`, `createPMNotification`: MaintenanceUser, Admin | [service.js](../../srv/pm/maintenance-notification/service.js), [notificationTypeScope.js](../../srv/pm/maintenance-notification/notificationTypeScope.js); checked notification types are carried in the SAP session. |
| `MaintenanceService` — [maintenance-service.cds](../../srv/pm/maintenance-notification/maintenance-service.cds) | No read members | Compatibility alias `createPMNotification`: MaintenanceUser, Admin | [maintenance-service.js](../../srv/pm/maintenance-notification/maintenance-service.js). |
| `AIService` — [ai/service.cds](../../srv/ai/service.cds) | Viewer, purchasing/sales/warehouse roles, Admin | `askAI`, `chat` are operational AI actions, not SAP business writes | [service.js](../../srv/ai/service.js); custom stream handler checks identity and roles. |
| `UserManagementService` — [admin/service.cds](../../srv/admin/service.cds) | Admin only | SAP user lock/unlock; `notifySapLock`; all user, password-expiry, monitor and diagnostic queries: Admin | [service.js](../../srv/admin/service.js), [AdminUserQueryHandler.js](../../srv/admin/AdminUserQueryHandler.js), [AdminUserLockHandler.js](../../srv/admin/AdminUserLockHandler.js), [UserManagementAdapter.js](../../srv/integration/s4hana/admin/UserManagementAdapter.js). |
| `SapLogsService` — [sap-logs-service.cds](../../srv/admin/sap-logs-service.cds) | SapLogsReader; Admin includes this scope | Read-only SM21/SM20 queries | [sapLogsService.js](../../srv/admin/sapLogsService.js) adds a handler-level role check. |

### Additional HTTP endpoints and data scope

- `/admin/diagnostics/sap` and `/health/diagnostic` require Admin in [health.js](../../srv/common/health.js). `/health`, `/health/live`, `/health/ready`, and `/health/dependencies` are unauthenticated status probes and do not probe SAP OData.
- `/ai/chat/stream` is registered in [server.js](../../server.js), behind identity middleware and the AI handler's operational-role check. AppRouter also requires XSUAA for it.
- Plant and warehouse restrictions use the authenticated user's attributes, not request-supplied role claims: [scope.js](../../srv/auth/scope.js) is consumed by outbound delivery, handling-unit, quarantine-label, and MIB-label services. The user's SAP-role-derived scope is built by [roleScope.js](../../srv/auth/roleScope.js) from `config/role-scope.json`.
- No application-owned role/permission tables, migrations, or role seed data were found under `db/`. The CDS models there are [schema.cds](../../db/schema.cds), [user-lock.cds](../../db/admin/user-lock.cds), [password-expiry.cds](../../db/admin/password-expiry.cds), and [maintenance-notification.cds](../../db/pm/maintenance-notification.cds); they hold monitoring/idempotency data, not app role assignments.

## Frontend route, menu, and action controls

These are UX controls only; CAP `@requires` remains authoritative.

| File(s) | Responsibility |
|---|---|
| [manifest.json](../../app/fiori-app/webapp/manifest.json) | Declares the 23 UI routes checked against `permissions.json`. |
| [Component.js](../../app/fiori-app/webapp/Component.js) | Defers router initialization until auth state is known; guards deep links and wraps route parsing to refuse unauthorized pages before view creation. |
| [AuthService.js](../../app/fiori-app/webapp/service/AuthService.js) | Calls `getUserInfo`, `getPermissions`, and `getRouteAccess`; fails closed until permission data is loaded. |
| [AuthUserHelper.js](../../app/fiori-app/webapp/service/AuthUserHelper.js) | Computes action, route, and section permission flags; unknown or unloaded actions/routes are denied. |
| [AuthStorage.js](../../app/fiori-app/webapp/service/AuthStorage.js), [AuthModelSync.js](../../app/fiori-app/webapp/service/AuthModelSync.js) | Keeps bearer session data in `sessionStorage` (localStorage is only for the remembered username) and synchronizes auth headers to UI5 OData V4 models. |
| [Login.controller.js](../../app/fiori-app/webapp/controller/Login.controller.js), [Login.view.xml](../../app/fiori-app/webapp/view/Login.view.xml) | Login form; clears the password after sign-in and reloads models after successful login. |
| [App.view.xml](../../app/fiori-app/webapp/view/App.view.xml), [AppShellNavigationManager.js](../../app/fiori-app/webapp/controller/AppShellNavigationManager.js) | Side-navigation section visibility; User Master is Admin-only, SAP Logs is Admin/SapLogsReader. |
| [Dashboard.controller.js](../../app/fiori-app/webapp/controller/Dashboard.controller.js), [Dashboard.view.xml](../../app/fiori-app/webapp/view/Dashboard.view.xml) | Guards admin sections; binds module navigation, tiles, and create controls to backend-derived route/action flags. |
| [DashboardMetricsSection.js](../../app/fiori-app/webapp/modules/admin/dashboard/DashboardMetricsSection.js) | Loads metrics only when the backend-derived purchase-order route permission is true; see finding below. |
| [CreatePurchaseOrder.view.xml](../../app/fiori-app/webapp/modules/mm/purchase-order/view/CreatePurchaseOrder.view.xml), [PurchaseOrders.view.xml](../../app/fiori-app/webapp/modules/mm/purchase-order/view/PurchaseOrders.view.xml) | MM create/list action controls. |
| [CreateSalesInquiry.view.xml](../../app/fiori-app/webapp/modules/sd/sales-inquiry/view/CreateSalesInquiry.view.xml), [SalesInquiries.view.xml](../../app/fiori-app/webapp/modules/sd/sales-inquiry/view/SalesInquiries.view.xml), [SalesInquiryDetail.view.xml](../../app/fiori-app/webapp/modules/sd/sales-inquiry/view/SalesInquiryDetail.view.xml) | SD inquiry page/action controls. |
| [CreateSalesOrder.view.xml](../../app/fiori-app/webapp/modules/sd/sales-order/view/CreateSalesOrder.view.xml), [SalesOrders.view.xml](../../app/fiori-app/webapp/modules/sd/sales-order/view/SalesOrders.view.xml) | SD order actions and LE delivery control. |
| [CustomerInvoices.view.xml](../../app/fiori-app/webapp/modules/sd/customer-invoice/view/CustomerInvoices.view.xml) | Invoice release/cancel actions are SalesManager-gated. |
| [CreateCustomerReturn.view.xml](../../app/fiori-app/webapp/modules/sd/customer-return/view/CreateCustomerReturn.view.xml), [CustomerReturns.view.xml](../../app/fiori-app/webapp/modules/sd/customer-return/view/CustomerReturns.view.xml) | Customer-return create/list actions. |
| [OrdersDueForDelivery.view.xml](../../app/fiori-app/webapp/modules/le/outbound-delivery/view/OrdersDueForDelivery.view.xml), [CreateDeliveryDialog.fragment.xml](../../app/fiori-app/webapp/modules/le/outbound-delivery/view/CreateDeliveryDialog.fragment.xml), [CreateDeliveryNoRefDialog.fragment.xml](../../app/fiori-app/webapp/modules/le/outbound-delivery/view/CreateDeliveryNoRefDialog.fragment.xml) | LE delivery and billing actions, including no-billing role exclusion. |
| [HandlingUnits.view.xml](../../app/fiori-app/webapp/modules/wm/handling-unit/view/HandlingUnits.view.xml), [HandlingUnitDetail.view.xml](../../app/fiori-app/webapp/modules/wm/handling-unit/view/HandlingUnitDetail.view.xml), [CreateHandlingUnitDialog.fragment.xml](../../app/fiori-app/webapp/modules/wm/handling-unit/view/CreateHandlingUnitDialog.fragment.xml), [PackHandlingUnitItemDialog.fragment.xml](../../app/fiori-app/webapp/modules/wm/handling-unit/view/PackHandlingUnitItemDialog.fragment.xml) | WM handling-unit writes. |
| [PackingInstructions.view.xml](../../app/fiori-app/webapp/modules/wm/packing-instruction/view/PackingInstructions.view.xml), [CreatePackingInstructionDialog.fragment.xml](../../app/fiori-app/webapp/modules/wm/packing-instruction/view/CreatePackingInstructionDialog.fragment.xml) | Packing-instruction create/list. |
| [QuarantineLabels.view.xml](../../app/fiori-app/webapp/modules/wm/quarantine-label/view/QuarantineLabels.view.xml), [MibLabel.view.xml](../../app/fiori-app/webapp/modules/wm/mib-label/view/MibLabel.view.xml) | Warehouse-role label screens. |
| [MaintenanceNotifications.view.xml](../../app/fiori-app/webapp/modules/pm/maintenance-notification/view/MaintenanceNotifications.view.xml), [CreateMaintenanceNotification.view.xml](../../app/fiori-app/webapp/modules/pm/maintenance-notification/view/CreateMaintenanceNotification.view.xml), [CreateMaintenanceNotification.controller.js](../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js) | PM create permission and notification type flow. |
| [UserBulkDialogs.fragment.xml](../../app/fiori-app/webapp/fragment/UserBulkDialogs.fragment.xml), [UserDetailPane.fragment.xml](../../app/fiori-app/webapp/fragment/UserDetailPane.fragment.xml), [UserProfilePopover.fragment.xml](../../app/fiori-app/webapp/fragment/UserProfilePopover.fragment.xml), and `modules/admin/dashboard/Admin*Section.js` | Admin user-management controls, lock/unlock, bulk actions, and profile presentation. |

`app/fiori-app/dist/` contains ignored/generated bundles, not tracked source-of-truth files; the deployment build produces it from `webapp/`.

Route guards refuse unauthorized pages before view creation. Therefore, a page-level “no permission” strip on a blocked create page cannot be seen by users who cannot access that route; this is a UI affordance limitation, not a bypass, because CAP still enforces the operation.

## Authorization tests and fixtures

- Core consistency: [permissionsMatchCds.test.js](../../test/unit/auth/permissionsMatchCds.test.js) matches CDS member roles, action mappings, routes, dashboard links, and UI controls to the permission source.
- Dashboard metrics authorization: [dashboardMetrics.test.js](../../test/unit/dashboard/dashboardMetrics.test.js) checks that the UI makes no request when the purchase-order route flag is denied or not loaded; [verifyRoleMatrix.e2e.js](../../test/e2e/negative/verifyRoleMatrix.e2e.js) checks that the API still refuses SapLogsReader-only users and the dashboard displays an informational notice.
- Password handling: [passwordAsTyped.test.js](../../test/unit/auth/passwordAsTyped.test.js) verifies the CAP/SAP authentication path; [frontendAuthStorage.test.js](../../test/unit/auth/frontendAuthStorage.test.js) and [verifyNegativeUi.e2e.js](../../test/e2e/negative/verifyNegativeUi.e2e.js) cover the Fiori caller and mocked browser request.
- Role/XSUAA/config tests: [roleDefinitions.test.js](../../test/unit/common/roleDefinitions.test.js), `test/unit/auth/{appUsers,authServiceRoleMapping,sapRoleMapper,sessionRoleRecheck,localTokenUtil,permissionsFile}.test.js`.
- Scope/session tests: `test/unit/auth/{roleScope,scopeOneHelper,scopePlants,scopeReads,sapSessionIsolation}.test.js`, plus `test/unit/wm/mibLabelAuthorization.test.js` and `test/unit/pm/maintenance-notification/notificationTypeAuth.test.js`.
- Admin endpoint tests: [SapLogsServiceAuth.test.js](../../test/unit/admin/SapLogsServiceAuth.test.js), `test/unit/admin/{UserManagementService,protectedUsers}.test.js`.
- Role fixtures: [testUsers.js](../../test/testUsers.js) defines isolated test users and role/plant attributes only.
- Isolated API/UI E2E: [verifyWriteAuthorization.e2e.js](../../test/e2e/negative/verifyWriteAuthorization.e2e.js), [verifyRoleMatrix.e2e.js](../../test/e2e/negative/verifyRoleMatrix.e2e.js), and [verifyAdministrationMenu.e2e.js](../../test/e2e/negative/verifyAdministrationMenu.e2e.js).

## Findings and unresolved verification

1. **Fiori login password whitespace — fixed locally (2026-12-05).** [AuthService.js](../../app/fiori-app/webapp/service/AuthService.js) now checks a trimmed copy for empty/all-whitespace input while sending the original password to CAP. The frontend auth unit test and mocked SAP-free browser login flow verify preservation, and the existing [passwordAsTyped.test.js](../../test/unit/auth/passwordAsTyped.test.js) verifies backend preservation. No real SAP sign-in or deployed-user impact was checked.
2. **Dashboard metric authorization mismatch — UI guard added and locally validated (2026-12-05).** [DashboardMetricsSection.js](../../app/fiori-app/webapp/modules/admin/dashboard/DashboardMetricsSection.js) now requests `/odata/v4/purchase-order/getDashboardMetrics()` only when the backend-derived `auth>/route/purchaseOrders` flag is exactly `true`; missing permission data fails closed and displays an informational notice. Dashboard unit tests and the isolated role-matrix browser E2E pass, and the E2E confirms that CAP still refuses SapLogsReader-only access. The CAP service's Viewer/PurchasingManager/Admin restriction is unchanged. UI5 lint passes; the build exits 0 but emits existing LBT top-level-scope/eval errors, including the unchanged module wrapper in `DashboardMetricsSection.js`. No live SAP call or deployment was performed. Full results are in [WORKSTATUS.md](../../WORKSTATUS.md).
3. **SAP lock webhook caller authentication — NOT VERIFIED.** `notifySapLock` is described as an SAP ABAP webhook but is part of Admin-only `UserManagementService`, and AppRouter requires XSUAA for OData. Repository evidence does not establish how the ABAP caller obtains an Admin identity/token. Confirm the intended caller authentication before treating this integration as operational; do not make the endpoint anonymous as a workaround.
4. **Runtime role assignments — NOT VERIFIED.** BTP role-collection membership, deployed environment overrides, and actual SAP user role assignments were not queried. The repository's mappings establish policy, not who currently receives each role.
5. **SAP-side authority — NOT VERIFIED.** Local role-matrix tests verify CAP authorization and UI state, not that every SAP user's own authorization objects permit the downstream operation. In particular, the SAP effect of `checkATP` remains unverified.

**Overall assessment:** The repository contains centralized, test-enforced CAP role policy plus fail-closed route/action UI controls and server-side plant/warehouse checks. Static and isolated behavior checks passed. The repository inventory is complete; production/XSUAA and live SAP conclusions remain outside the evidence collected here.
