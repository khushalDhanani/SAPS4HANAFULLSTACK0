# RBAC & Security Audit — SAP S/4HANA + Custom Fiori Application

> The AI feature was removed on 2026-12-26; its parts below are history.

**Audit date:** 2026-12-08
**Branch / commit audited:** `v1-RoleRightFix` @ `297e570d` (working tree clean at start)
**Scope:** SAP PFCG role mapping, SAP authorization assumptions, XSUAA, CAP `@requires`, database RBAC (roles, rights, scopes, SoD, four-eyes), session and token handling, Express routes, approuter, MTA, Docker, frontend authorization controls.
**Method:** read-only. Phase 1 = repository inventory; Phase 2 = line-by-line review of identity, role mapping, scope, authorization engine, CDS services, XSUAA/approuter/Docker, frontend auth and SAP admin adapters; Phase 3 = remaining authorization modules, business-handler scope enforcement, MTA, and local test execution.
**Result:** **PARTIAL.** The code-level review is complete. No running system was checked: no SAP, BTP, or `/opt/sap` call was made (neither READ-ONLY nor WRITE).

## Evidence labels

- **CONFIRMED** — read in the code or configuration at the cited location, or observed in a command run during this audit.
- **INFERRED** — a likely conclusion from incomplete evidence.
- **NOT VERIFIED** — requires a check against a running system.

No secret values, passwords, tokens, or user-role assignments from `.env`, `config/app-users.json`, or runtime configuration are reproduced here.

## Executive summary

The application's own authorization layer is carefully built and fails closed: CAP `@requires` on every service, a second database-backed check on every CAP request, server-side role re-validation on every request, fail-closed plant/warehouse scope for WM/LE, and separation-of-duties with four-eyes approval for privileged governance changes. 50 local authorization test suites (563 tests) pass.

The material risks are in how the application relates to SAP authorizations and how it is deployed:

1. **On BTP, SAP calls run as the technical user**, so the signed-in user's PFCG authorizations are never evaluated. MM, SD and PM have no organizational scope in the app and rely on SAP's checks, which on BTP apply to the technical user only.
2. **The XSUAA `Admin` role is a cross-process super-user** (purchasing, sales, billing, warehouse, maintenance, SAP user lock/unlock, SAP security-log reads).
3. **The self-hosted Docker stack runs the development profile on public port 443**, so the production startup guards do not run. Live check 2026-12-08 CONFIRMED this on `/opt/sap`.
4. **The SAP connection user of the self-hosted stack holds the `SAP_ALL` profile** (F24, live check 2026-12-08). Any path that runs as that user has unrestricted SAP authority.

## Architecture as audited

| Mode | Authentication | App roles from | SAP calls run as |
|---|---|---|---|
| BTP (`NODE_ENV=production`) | XSUAA JWT via approuter (`package.json` `[production]` → `kind: jwt`) | XSUAA role collections (`xs-security.json`) | Destination `S4HANA_PO_API` (`BasicAuthentication`) and RFC destination → **technical user** |
| Self-hosted Docker (`NODE_ENV=development`) | Login action validates the user's own SAP password; HttpOnly `saps4_sid` session cookie | `APP_ADMIN_USERS`, `APP_USER_ROLES`, `APP_USERS_FILE`, else SAP PFCG roles via `BAPI_USER_GET_DETAIL` + `config/role-map.json`, else `APP_DEFAULT_ROLES` | **The signed-in user's own SAP credentials** (`SapRequestContext.js:81-93`) |

Request path: browser → approuter (BTP) or Caddy (self-hosted) → `server.js` middleware (HTTPS check, session cookie, local bearer token) → CAP auth → `capEnforcer.authorizeCapRequest` (database rights and scopes) → CAP `@requires` → handler → `srv/integration/s4hana/` → SAP.

## Findings

Severity ranking: High, Medium, Low, Info. Ordered by severity, then by impact.

### High

#### F1 — On BTP every SAP call runs as the technical user; the end user's SAP authorizations are not checked
- **CONFIRMED (code):**
  - `config/destinations/destination-service.json` — `S4HANA_PO_API` uses `"Authentication": "BasicAuthentication"`, `ProxyType: OnPremise`.
  - `srv/integration/s4hana/SapRequestContext.js:74-79` — in production the forwarded user JWT is passed to the Cloud SDK; with a Basic destination the SDK uses the destination's credentials.
  - `srv/integration/s4hana/RfcClient.js:118-131` — RFC in production uses the BTP RFC destination's `jco.client.user`/`jco.client.passwd`.
  - `srv/auth/scope.js:10` — "MM, SD and PM have no plant scope in the app; they rely on SAP's own checks."
  - `srv/pm/maintenance-notification/notificationTypeScope.js:8-10` — users without a SAP session get "no restriction here; SAP still checks at create time."
- **Impact:** on BTP a `SalesRepresentative` can create sales orders, inquiries and returns for any sales organization or plant; a `PurchasingManager` can create POs for any purchasing organization; a `Viewer` reads every PO, sales order, invoice and return. SAP's checks (`V_VBAK_VKO`, `M_BEST_EKO`, `I_QMEL`, etc.) apply to the technical user only.
- **Self-hosted mode is not affected:** it uses the signed-in user's own SAP password.
- **NOT VERIFIED:** whether the deployed BTP destination differs from the template (e.g. `PrincipalPropagation`), and what authorizations the technical user holds.

#### F2 — XSUAA `Admin` role bundles conflicting duties
- **CONFIRMED:** the `xs-security.json` `Admin` role template references `Viewer, Admin, PurchasingManager, SalesRepresentative, SalesRepresentativeNoBilling, SalesManager, WarehouseClerk, WarehouseManager, SapLogsReader, MaintenanceUser`. `srv/auth/permissions.json` states that Admin may perform every write action, and the CDS write actions list `Admin`.
- **Impact:** one role collection can create POs, create sales orders, release and cancel billing documents, post WM and PM documents, lock and unlock SAP users, and read the SAP security audit log. On BTP all of it runs as the technical user (F1). This is a separation-of-duties conflict (procure-to-pay plus order-to-cash plus user administration plus audit-log access).
- **Positive:** `Admin` holds no governance roles. `SecurityAdmin`, `SecurityAuditor` and `BusinessAdmin` are separate.

#### F3 — Self-hosted Docker stack runs the development profile on a public port
- **CONFIRMED (config):**
  - `docker-compose.yml:17` — `NODE_ENV=${NODE_ENV:-development}`; `Dockerfile:34` — `ENV NODE_ENV=development`.
  - `docker-compose.yml:106-107` — Caddy publishes `443` on all interfaces; `docker/proxy/Caddyfile` proxies straight to `backend:4004`, with no approuter in between.
  - `.env.docker.example:44,70` — `ENABLE_DEV_TOKEN_ISSUER=true`, `APP_ALLOW_ANY_SAP_USER=true`.
  - `srv/common/productionGuard.js:44` — the dev-flag checks run only when `NODE_ENV=production`.
  - `server.js:183-188` — non-production copies the raw Express user into the CAP request.
- **CONFIRMED (records):** `WORKSTATUS.md` (2026-11-30 entries) records the `/opt/sap` backend running with `NODE_ENV=development`.
- **Impact:** the production guards, the XSUAA path, and approuter protections (including CSRF, F5) are not what serves that system. Development-profile behaviors are reachable from the network.
- **CONFIRMED (live, READ-ONLY, 2026-12-08):** in the running `saps4hana-backend` container on `/opt/sap`: `NODE_ENV=development`, `ENABLE_DEV_TOKEN_ISSUER=true`, `APP_ALLOW_ANY_SAP_USER=true`, `APP_DEFAULT_ROLES=Viewer`, `TRUST_PROXY_HOPS=1`. The Caddy container `saps4hana-proxy` listens on `0.0.0.0:443` and `[::]:443`; the backend is bound to `127.0.0.1:4004`; no approuter runs. `GET /health` answers 200 without authentication. Values of secrets and user lists were not printed.

### Medium

#### F4 — Combining SAP roles widens plant and warehouse scope
- **CONFIRMED:** `srv/auth/roleScope.js:79-90` unions plants and warehouses over all of a user's valid SAP roles; `srv/auth/sapRoleMapper.js:100-123` unions app roles. The scope attaches to the user, not to the role that grants each capability.
- **Example from `config/role-map.json` and `config/role-scope.json`:** `Z_SD_DISPATCH` (WarehouseClerk; 4 plants) together with `Z_SALES_GROUP_L1` (plants `*`) yields WarehouseClerk in every plant. SAP evaluates organizational levels per role, so the app is looser than SAP.
- **Mitigation:** in self-hosted mode SAP writes still go through the user's own SAP check.

#### F5 — CSRF tokens are issued but never validated
- **CONFIRMED:** `server.js:123-128` returns a random `X-CSRF-Token` on `Fetch`; no server code validates the token on later requests (repository search). `app/fiori-app/webapp/service/ODataClient.js:162-172` fetches and sends it.
- **Impact:** in self-hosted mode the only cross-site defense for the cookie session is `SameSite=Lax` (`srv/auth/sessionCookie.js:84-94`), which leaves same-site origins (sibling subdomains) unprotected. On BTP the approuter enforces CSRF.
- **Resolution (2026-12-08):** the server now checks the token.
  - `srv/auth/csrf.js` issues a token bound to the session (an HMAC of the session id) and refuses, with 403 and `X-CSRF-Token: Required`, any POST/PUT/PATCH/DELETE that authenticates with the `saps4_sid` cookie without it. Writes authenticated by a verified bearer token, and writes without a session, are not checked.
  - It is wired in `server.js` after the session-cookie and bearer middleware, so it also covers `/ai/chat/stream` and `$batch`.
  - The AI chat stream now sends the token.
  - NOT VERIFIED: a browser run with a real cookie session, since the SAP-free E2E suites sign in with Basic auth.

#### F6 — `unlockUser` has no protections; `lockUser` permits locking the SAP connection user
- **CONFIRMED:** `srv/admin/AdminUserLockHandler.js:148-159` — unlock has no self, system-user or service-user check. The lock path (`:84-95`) blocks `self` and `type` but lets `connection` through (`blocked !== 'connection'`), and `PROTECTED_MESSAGES` has no `connection` entry (`srv/admin/protectedUsers.js`).
- **Impact:** an Admin can unlock any SAP user (including users locked by SAP security) and can lock the technical user, which stops every SAP call on BTP. **INFERRED:** that allowing the connection user is unintended — confirm intent.
- **Correction and resolution (2026-12-08):**
  - **Lock of the connection user — false positive.** The handler passes `connection` on, but `UserManagementAdapter.lockUser` refuses the active RFC connection user with 403 before any SAP call. This is covered by `test/integration/userManagement.test.js` ("refuses the RFC connection user in any case with 403").
  - **Unlock of protected users — deliberate.** Unlocking protected users is the recovery path, pinned by the test "allows unlocking a protected user, so it can be recovered" (2026-11-05).
  - **Remaining gap, now fixed:** self-unlock. With the user's decision, `unlockUser` now refuses the caller's own SAP user (403, before any SAP call), and the UI hides Unlock for that row. System, Service and connection users can still be unlocked.

#### F7 — SAP user lock/unlock/notify are recorded as "read" in the database permissions model
- **CONFIRMED:** `srv/auth/authorization/capEnforcer.js:68-72` maps `UserManagementService.lockUser`, `unlockUser`, `notifySapLock` to `(UserManagementService, read)`.
- **Impact:** the Roles & Rights matrix shows a "read" right that allows locking SAP users, which misleads access reviews. Not a bypass today, because the service requires `Admin`.
- **Resolution (2026-12-08, user's decision: label, no switch):** a switch to `execute` rights would make every lock and unlock fail with 403 on existing databases. The seed runs only on an empty catalogue (`srv/authorization/catalogueSeed.js`), and `linkRightResource` answers 404 for an unknown resource, with no action to create one (`rightsManagement.js:73`). Instead:
  - The seed description of the `UserManagementService` right now states it allows SAP user lock/unlock and lock notifications; the Rights tab shows it.
  - Existing databases keep an empty description until a SecurityAdmin sets it with `upsertRight`.

#### F8 — Every SAP-mapped user receives `Viewer`, and `Viewer` reads every module
- **CONFIRMED:** every entry in `config/role-map.json` includes `Viewer`; `APP_DEFAULT_ROLES` defaults to `Viewer` (`srv/auth/appUsers.js:226-239`); `APP_ALLOW_ANY_SAP_USER=true` in `.env.docker.example:70`; `srv/auth/permissions.json` gives `Viewer` read on MM, SD (including invoices), LE, WM, PM and AI.
- **CONFIRMED (live, 2026-12-08):** the `/opt/sap` backend runs with `APP_ALLOW_ANY_SAP_USER=true` and `APP_DEFAULT_ROLES=Viewer`.
- **Impact:** a maintenance-only user, or any SAP user with a valid password, sees purchasing and billing data. In self-hosted mode SAP filters reads by the user's own authorizations (NOT VERIFIED per service); on BTP there is no such filter (F1).
- **Resolution (2026-12-08, partial):** decisions in [f4-f8-scope-and-viewer-options-2026-12-08.md](f4-f8-scope-and-viewer-options-2026-12-08.md). Viewer removed from the 22 role-map entries that also grant a business role, and `MaintenanceUser` now reads maintenance orders and AI. Still open by decision: unmapped users keep the Viewer fallback, and the two Viewer-only mappings stay. F4 (scope per role) is deferred to before BTP go-live.

#### F9 — Self-hosted Admin and SecurityAdmin come from host configuration, outside governance
- **CONFIRMED:** `srv/auth/appUsers.js:266-304` — `Admin` from `APP_ADMIN_USERS` or an explicit list entry; `SecurityAdmin`/`SecurityAuditor`/`BusinessAdmin` only from `APP_USER_ROLES`/`APP_USERS_FILE`; the file is re-read on every request (`:146`).
- **Impact:** anyone who can edit the host environment or that file grants security administration with no four-eyes approval and no `AuthorizationAuditLog` record. `Admin` is not tied to any SAP role.

#### F10 — PM notification-type authorization is skipped on BTP
- **CONFIRMED:** `srv/pm/maintenance-notification/notificationTypeScope.js:8-10,20` — without the self-hosted session attribute the check returns "no restriction"; on BTP SAP checks the technical user (F1).
- **Impact:** any `MaintenanceUser` on BTP can create any notification type.

#### F11 — LE read functions do not check plant scope
- **CONFIRMED:** `srv/le/outbound-delivery/handlers/outboundDelivery.handler.js:120-138` (`getDeliveryStatus`, `getBillingDocumentTypes`) and `:258-268` (`getDeliveryWithoutRef`) read any delivery by number. The write paths do check scope.
- **Impact:** a user restricted to one plant can read deliveries of other plants.
- **Resolution (2026-12-08):** `getDeliveryStatus`, `getBillingDocumentTypes` and `getDeliveryWithoutRef` first check the delivery's item plants (`LIPS`, the same read the billing write uses), through `assertPlantsInScope` in a new read mode in `srv/auth/scope.js`:
  - 403 when a plant is outside the user's scope;
  - 404 when SAP has no items for the delivery;
  - 503 when the plants cannot be read.

  Admin and "*" users skip the check. NOT VERIFIED against live SAP.

#### F12 — Production security depends on an unset `NODE_ENV`
- **CONFIRMED:** neither `mta.yaml` nor `mta/extensions/*` sets `NODE_ENV` (or `CDS_ENV`) for `saps4hana-srv`.
- **INFERRED:** the Cloud Foundry Node.js buildpack supplies `NODE_ENV=production`. If it did not, CAP would start with the `[development]` profile (mocked auth) and the production guards would not run. **NOT VERIFIED** on the target landscape.

### Low / Low–Medium

#### F13 — Bearer tokens accepted in self-hosted mode though the login never issues them
- **CONFIRMED:** outside tests the login returns `token: null` and uses the cookie (`srv/auth-service.js:357-359`), yet `srv/auth/localTokenUtil.js:206-262` still accepts HMAC-signed tokens. The same `LOCAL_AUTH_SECRET` derives the session password-encryption key (`srv/auth/sapSessionStore.js:14-20`).
- **Impact:** if the secret leaked, any identity (including an `APP_ADMIN_USERS` name → Admin) could be forged for app-local data. SAP calls would still fail without a session.
- **Resolution (2026-12-08):** `verifyToken` now accepts a token only where sign-in issues one: the test profile, and `APP_ROLE=cap-local`. Both rules use `localTokenUtil.tokensIssuedAtSignIn()`, and `auth-service.js` issues tokens by the same helper. Self-hosted SAP mode refuses every bearer token.
- **Open (not changed):** the session password-encryption key is still derived from `LOCAL_AUTH_SECRET`.

#### F14 — Roles & Rights grants can only remove access, never add it
- **CONFIRMED:** CAP `@requires` and the database check must both pass (`server.js:179-191`); `UserRole` rows are not used for access (`capEnforcer.js:41`, `ROLE_SOURCE = 'mapped'`).
- **Impact:** granting a right to a role outside a service's `@requires` has no effect. **NOT VERIFIED:** whether the UI warns about this (it does for `UserRole`, commit `402187bd`).

#### F15 — Backend has a public route next to the approuter
- **CONFIRMED:** `mta.yaml` — `saps4hana-srv` provides `srv-url: ${default-url}` with no `no-route`.
- **Impact:** requests still need a valid XSUAA token, but approuter protections (CSRF, session, route rules) can be skipped by a token holder.

#### F16 — Permission changes may lag up to 30 s across production instances
- **CONFIRMED:** `srv/auth/authorization/authorizationCache.js` — 30 s TTL, in-process only; Roles & Rights mutations invalidate only the local instance; `mta/extensions/prod/prod.mtaext` sets `instances: 2`.

#### F17 — Weak audit trail for SAP user lock/unlock
- **CONFIRMED:** `srv/admin/audit.js` writes to the application log only (not persisted, not tamper-evident). `notifySapLock` takes `lockedBy`, `ipAddress`, `fullName` from the caller (`srv/admin/service.js:44-55`), so lock-alert content can be supplied by any Admin.
- **Clarification (2026-12-08):**
  - `notifySapLock` is declared as a webhook for SAP ABAP (`srv/admin/service.cds:120-123`), so these caller-supplied fields are by design. Whether an ABAP caller exists is NOT VERIFIED.
  - Remaining risk: any Admin can send a misleading lock alert. Left unchanged by the user's decision.

#### F18 — `createDeliveryWithoutRef` checks the header plant but not the shipping point
- **CONFIRMED:** `outboundDelivery.handler.js:221-227` versus `createOutboundDelivery` at `:92-93`. **NOT VERIFIED:** whether SAP rejects a shipping point that does not belong to the plant.
- **Resolution (2026-12-08):** for restricted users, `createDeliveryWithoutRef` now also requires the shipping point to belong to their plants (`assertShippingPointInPlants`, as `createOutboundDelivery`), before anything is sent to SAP. NOT VERIFIED against live SAP.

#### F19 — AI service relays browser-supplied context to the configured provider
- **CONFIRMED:** `srv/ai/service.js:48-77` — the client chooses the system prompt and context; data goes to the configured provider (`.env.example` lists an external option). Privacy rather than access control.

#### F20 — Environment-specific personal data in Git; wildcard redirect URI
- **CONFIRMED:** `mta/extensions/prod/prod.mtaext` hard-codes a personal email address in `LOCK_NOTIFY_TO`; `mta.yaml` XSUAA `redirect-uris` uses a wildcard subdomain prefix.

#### F21 — `/health/diagnostic` unusable on BTP
- **CONFIRMED:** the approuter routes `^/health(/.*)?$` with `authenticationType: none`; `srv/common/health.js:56-73` recognizes only local tokens or an existing request user, so it always answers 401 on BTP. Fails closed; functional, not a security hole.

#### F22 — HTTPS check trusts client-sent headers
- **CONFIRMED:** `srv/auth/sessionCookie.js:30-52` uses `Host`/`X-Forwarded-Host`/`X-Forwarded-Proto`. Mitigated because the backend port is bound to `127.0.0.1` in `docker-compose.yml:15`.

### Info

#### F23 — Reference ABAP RAP views declare no access control
- **CONFIRMED:** `docs/abap/zr_res_entry.ddls.asddls` and `docs/abap/zc_res_entry.ddls.asddls` set `@AccessControl.authorizationCheck: #NOT_REQUIRED`. The application does not reference them. **NOT VERIFIED:** whether they are active in SAP.

### Added after the live checks

#### F24 — The self-hosted SAP connection user holds `SAP_ALL` (High)
- **CONFIRMED (live, READ-ONLY, 2026-12-08):** `RFC_READ_TABLE` on `UST04` for the connection user (`S4_USERNAME` of the `/opt/sap` backend; name not printed) returned 107 profiles, including `SAP_ALL`. `AGR_USERS` returned several hundred role assignments, all valid today, including `SAP_BC_BASIS_ADMIN`, `SAP_BC_AUTH_PROFILE_ADMIN`, `SAP_BC_AUTH_DATA_ADMIN`, `SAP_BC_CLIENTCOPY`, `SAP_BC_DB_ADMIN` and `SAP_AUDITOR_ADMIN`. Each role name came back twice; the reason (duplicate rows or the read itself) is NOT VERIFIED, and so is whether the list is complete (it runs from `/APE/…` to `SAP_CA_…`, then only `Z_SAPAETHER_APP`).
- **CONFIRMED (code):** the connection user is used, by design, for the SAP role lookup at sign-in (`srv/auth/sapRoleMapper.js:293`), the health check (`srv/common/health.js:42`), the PM notification-type `AUTHORITY_CHECK` (`MaintenanceNotificationAdapter.js:330`), and every call made outside an HTTP request (`SapRequestContext.js:107`). User requests in self-hosted mode use the user's own password.
- **Impact:** `SAP_ALL` makes every SAP authorization check pass for this user. If the container, its environment, or any code path that falls back to system credentials is compromised or misused, the attacker has full SAP authority, including user and role administration. It also breaks least privilege for the read-only lookups the app actually needs.
- **NOT VERIFIED:** whether the BTP destination's technical user (F1) is the same SAP user; that needs the BTP cockpit or `cf`.
- **Recommendation:** remove `SAP_ALL` and the administrative roles from the connection user; give it a dedicated role with only `S_RFC` for the function modules the app calls, the `S_TABU_NAM` tables it reads, and the user-detail read used by the role lookup.

## Controls verified as sound

- **Sign-in:** the SAP connection user's name and password are refused at login (`auth-service.js:233-238`); failed sign-ins are throttled per user and per IP; the SAP password stays server-side, AES-256-GCM encrypted in memory, behind an HttpOnly cookie; roles are re-checked on every request (`sessionCookie.js:160-168`, `localTokenUtil.js:170-197`).
- **Role mapping:** `role-map.json` can never grant `Admin`, `SecurityAdmin`, `SecurityAuditor` or `BusinessAdmin` (`sapRoleMapper.js:100-123`); a failed SAP role lookup falls back to `APP_DEFAULT_ROLES`, never higher; SAP role validity dates end the session (`isSapDatePast`).
- **Scope:** an empty plant/warehouse scope means no access; WM handling-unit, quarantine-label and MIB-label reads and writes all pass and enforce the user's scope; database scopes only narrow.
- **Database enforcement:** `capEnforcer` fails closed on a missing catalogue, missing right, untrusted identity or database error, and covers `$batch` and `/ai/chat/stream`.
- **Governance:** self-escalation and self-approval are refused; only a second SecurityAdmin may approve; privileged role and right changes require four-eyes approval; every mutation clears the permission cache; XSUAA `Admin` is disjoint from the governance roles.
- **Data handling:** USR02 password-hash columns are never requested (`UserTableReader.js:55-57`); values embedded in `RFC_READ_TABLE` queries are guarded (`srv/integration/s4hana/sapKey.js`); lock-alert emails escape HTML.
- **Consistency:** `test/unit/auth/permissionsMatchCds.test.js` keeps `permissions.json` and CDS `@requires` in step; the frontend only hides controls, and the backend enforces.

## Recommendations (priority order)

Each is a proposal; none was implemented during this audit.

0. **F24:** strip `SAP_ALL` and administrative roles from the self-hosted connection user (see F24).
1. **F1/F10:** configure principal propagation (`PrincipalPropagation` HTTP destination and RFC SSO via Cloud Connector), or add app-level organizational scope (sales organization, purchasing organization, plant, notification type) for MM, SD and PM before BTP go-live. Restrict the technical user to the minimum authorizations.
2. **F2:** split XSUAA `Admin` into technical administration (user lock/unlock, diagnostics) and remove business write scopes from it; give business roles through their own collections.
3. **F3/F12:** run the self-hosted stack with `NODE_ENV=production` and an approuter-equivalent front end, or keep it off public interfaces; set `NODE_ENV=production` explicitly for `saps4hana-srv` in `mta.yaml`.
4. **F5:** validate the `X-CSRF-Token` server-side for state-changing requests in self-hosted mode, or drop the fake token issuance.
5. **F6/F17:** add unlock protections symmetrical to lock, refuse locking the connection user, persist lock/unlock audit records, and stop trusting caller-supplied `lockedBy`/`ipAddress`.
6. **F4/F8:** compute scope per role (role → capability → org values) instead of a global union; stop granting `Viewer` by default to every SAP-mapped user, or limit `Viewer` per module.
7. **F7/F14:** model lock/unlock as `execute` rights; show in the matrix when a grant cannot take effect because of CDS `@requires`.
8. **F9/F13:** move self-hosted Admin/SecurityAdmin grants into the governed `AuthorizationService` flow; disable bearer-token verification when no tokens are issued.
9. **F11/F18/F16/F15/F20:** add plant checks to the LE reads and the shipping point; use a shared cache invalidation (or a short TTL) across instances; add `no-route` or IP restrictions for the backend route; move the notification address out of Git.

## Validation performed

| Command | Result |
|---|---|
| `npm run scan:secrets` | 0 findings across 1,237 tracked files (9 rules) |
| `npx jest test/unit/auth test/integration/authorization test/unit/guard test/unit/common/productionGuard.test.js` | 50 suites, 563 tests passed (run twice; same result). The 503 `RFC connection not configured` log line is expected: `test/setupEnv.js:7` removes SAP variables. |

These tests prove the application's own permission logic. They cannot test F1, F3 or F12, which depend on deployment.

### Live read-only checks (2026-12-08, user's written go "Go: checks 1–4")

| # | Check | Result |
|---|---|---|
| 1 | `/opt/sap` backend environment (names and non-secret flags only) | CONFIRMED F3/F8 values above |
| 2 | Listening ports and containers on `/opt/sap` | Caddy on `0.0.0.0:443` / `[::]:443`; backend on `127.0.0.1:4004`; no approuter |
| 3 | Unauthenticated `GET /health` | 200 |
| 4 | SAP READ-ONLY `RFC_READ_TABLE` on `AGR_USERS` and `UST04` for the connection user, through an inline guard allowing only `RFC_READ_TABLE` | `SAP_ALL` present (F24) |
| — | BTP destination type, BTP `NODE_ENV` | BLOCKED: no `cf` CLI or login on the audit machine |

No SAP write was made.

## Not verified (needs read-only checks against running systems, each requiring approval)

- Authentication type of the deployed BTP HTTP and RFC destinations (BLOCKED: no `cf` access).
- `NODE_ENV` of `saps4hana-srv` on the BTP landscape (BLOCKED: no `cf` access).
- Authorizations of the BTP destination's technical user, if it differs from the self-hosted connection user.
- XSUAA behavior for role-template attributes left empty.
- Activation state of the reference ABAP RAP views.

## Files not inspected

`.env`, `secrets/`, `certs/ca-bundle.pem`, `config/app-users.json`, `db.sqlite*`, RFC log files (secrets or personal data — existence only); `node_modules`, `dist`, `coverage`, `test-results`, `mta_archives`, the RFC SDK archive, vendored `jspdf.umd.min.js` (third-party or build output); `srv/external/*` and `creatable-services.xlsx` (generated SAP metadata); `docs/wm-discovery`, `docs/evidence`, `docs/abap/raw` (evidence snapshots).
