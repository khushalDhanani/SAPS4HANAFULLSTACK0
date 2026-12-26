# SAP S/4HANA Full-Stack Application Architecture

Status: current description of the running system. Last updated 2026-12-25. Owner: repository owner.
Lists that already live in a tested or generated file are linked, not copied.

## 1. System Overview

A SAPUI5/Fiori application and an SAP CAP (Node.js) service layer for business workflows on SAP S/4HANA.
Areas: MM (purchase orders), SD (inquiries, orders, invoices, returns), LE (outbound deliveries),
WM (handling units, packing instructions, quarantine and MIB labels), PM (maintenance notifications and orders),
Admin (users, SAP logs, roles and rights), a cross-module Dashboard (`srv/dashboard/`) and an AI assistant. Services per area: [`docs/service-map.md`](../service-map.md).

S/4HANA is the system of record for business documents. CAP owns orchestration, authorization enforcement and
application state (section 4). Decisions: [ADR-0001](../decisions/ADR-0001-s4-centric-integration-facade.md)
(original façade decision), [ADR-0002](../decisions/ADR-0002-application-data-classes.md) (application data, current) and
[ADR-0005](../decisions/ADR-0005-self-hosted-production-btp-frozen.md) (production target).

---

## 2. Topology

**Self-hosted Docker is the production target; SAP BTP is frozen**
([ADR-0005](../decisions/ADR-0005-self-hosted-production-btp-frozen.md)). The running mode is decided in `srv/common/runtimeMode.js`.

```text
┌─────────────────────────────────────────────────────────────┐
│ End user web browser                                        │
└──────────────────────────────┬──────────────────────────────┘
                               │ HTTPS
┌──────────────────────────────▼──────────────────────────────┐
│ TLS reverse proxy (compose profile tls)                     │
└──────────────────────────────┬──────────────────────────────┘
                               │ HTTP, host loopback / Docker network
┌──────────────────────────────▼──────────────────────────────┐
│ backend container (NODE_ENV=production, CDS_ENV=selfhosted) │
│ - serves the UI5 app                                        │
│ - CAP service: OData V4, SAP sign-in, authorization,        │
│   validation, orchestration                                 │
│ - app database: PostgreSQL container, same Docker network   │
└──────┬──────────────────────────┬──────────────────────┬────┘
       │ OData (HTTPS)            │ RFC / BAPI           │ HTTPS
┌──────▼─────────────────┐ ┌──────▼──────────────┐ ┌─────▼────────────────┐
│ S/4HANA Gateway        │ │ S/4HANA (node-rfc,  │ │ External AI provider │
│ (per module, see       │ │ SAP NW RFC SDK      │ │ (SAP AI Core or      │
│ service-map)           │ │ mounted from host)  │ │ NVIDIA, AI_PROVIDER) │
└────────────────────────┘ └─────────────────────┘ └──────────────────────┘
```

**BTP topology (frozen, kept for reference):** Application Router with XSUAA and the HTML5 repository in front of CAP, HANA HDI
(`saps4hana-db`) as the app database, S/4 through Destination / Connectivity. It gets no new features and is not a
supported production target. BTP has no SAP NW RFC SDK, which every RFC-based flow needs.

---

## 3. Component Responsibilities

| Layer | Path | Responsibility | Boundary |
|---|---|---|---|
| **Presentation** | `app/fiori-app/` | UI5 views, controllers, view models, client-side validation | Calls only CAP over HTTP/OData; no SAP calls, no credentials. |
| **Routing (BTP only, frozen)** | `app/router/` | Approuter: login, user session, route dispatch | Forwards only to registered destinations and the HTML5 repository. |
| **CAP service** | `srv/` | OData V4 services, authorization, validation, orchestration, error translation | Reaches S/4 only through `srv/integration/s4hana/`. |
| **S/4 integration** | `srv/integration/s4hana/` | OData and RFC clients, adapters, payload mappings | The only place with S/4 technical communication (including the HTTP fallback of the SAP role sync, `admin/SapAuthorizationReader.js`). |
| **Persistence** | `db/` | Application data only (section 4) | No business document is stored as a master copy (except the `SupplierDrawing` cache, ADR-0002). |

---

## 4. Application data

The CAP model ([`db/schema.cds`](../../db/schema.cds)) holds these groups; the rules for them are in ADR-0002:
- **Authorization store** (`db/auth/`): roles, rights, scopes, user assignments, the four-eyes change queue, the audit log, and a copy of SAP's user directory and role assignments from the SAP sync.
- **Sign-in state** (`db/auth/`, self-hosted only): `AppSession` (signed-in sessions, so a restart does not sign users out; no SAP password, and only the SHA-256 of the session id) and `AppLoginThrottle` (failed sign-in counters).
- **PM notification audit & supplier drawings** (`db/pm/`): idempotency and reconciliation markers (`NotificationAudit`) for notification creates; and supplier drawings of maintenance orders (`db/pm/supplier-drawing.cds`: `SupplierDrawing`, `SupplierDrawingAudit` — file content, review status, and audit). **Exception to class 1 (ADR-0002):** uploaded originals are checked in to SAP DMS (`BAPI_DOCUMENT_CREATE2` + `CVAPI_DOC_CHECKIN`), and the app keeps its own copy for preview and download. The row is written with status `UPLOADING` as soon as SAP has created the document, and becomes `PENDING` when the file is checked in. After a refused file, the same dialog continues with the same SAP document (`srv/pm/maintenance-order/drawingUpload.js`). `UPLOADING` rows are not shown. The drawing and audit lists return the newest 500 rows.
- **SAP write attempts** (`db/tx/`, `TransactionAttempt`): one row per SAP write sent with an `Idempotency-Key` (purchase order, sales order, sales inquiry, customer return, outbound delivery with and without reference, billing document, handling unit, packing instruction and PM order creates, drawing uploads, pack and unpack, and operations and components added to a PM order; PM notification creates use `NotificationAudit`): user, hash of the request, outcome and document number. It prevents a second send of the same request; SAP stays the system of record.
- **Admin monitoring** (`db/admin/`): user-lock notifications and password-expiry monitoring.

The database is a required runtime dependency: without it every CAP authorization check denies (403), and sign-in (`srv/auth-service.js`) also reads `SapUserDirectory` and `UserRole` from the database (only the `capEnforcer` pre-check exempts `AuthService`).

---

## 5. Deployment

**Production target:** the self-hosted Docker stack, `docker-compose.yml` and the root `Dockerfile`; CAP profile `selfhosted` in
`package.json`. Setup, TLS proxy and backups: [`docs/deployment/docker.md`](../deployment/docker.md). SAP RFC SDK and
authorizations: [`docs/deployment/rfc-production-readiness.md`](../deployment/rfc-production-readiness.md).

**BTP (frozen):** [`mta.yaml`](../../mta.yaml) defines the modules (approuter, CAP service, UI5 build, HTML5 deployer, HDI deployer) and
the resources (XSUAA, Destination, Connectivity, HTML5 repository, HDI container `saps4hana-db`, plan `hdi-shared`).
Environment values: `mta/extensions/<env>/`.

---

## 6. Security

### 6.1 Identity used to call S/4

| Runtime and path | Identity SAP sees | Evidence |
|---|---|---|
| Self-hosted Docker or local, user request (OData and RFC) | The signed-in user's own SAP login. Without an SAP session the call is refused with 401; there is no fallback to a technical user for business calls. **Exceptions (`allowSystemCredentials: true`):** PM status texts (`TJ02T`/`TJ30T`) and order types (`T399X`) in `MaintenanceOrderAdapter.js`, allowed PM notification types (`TQ80` + `AUTHORITY_CHECK` for the signing-in user) in `MaintenanceNotificationAdapter.js`, and non-user-scoped admin diagnostics in `srv/common/health.js`. `UserManagementAdapter.getConnectionUser` also uses it, only to read the name of the connection user for the lock guard; it makes no SAP call. | `srv/integration/s4hana/SapRequestContext.js` (`resolveSapAuth`) |
| Self-hosted Docker: background jobs, SAP role sync, role derivation at sign-in | **The SAP connection user** from the server's local settings. The app's own authorization is then the only access control, and SAP change logs show that user. | `RfcClient.connectionParams`, `allowSystemCredentials` |
| BTP (frozen), user request over OData | The user's JWT is forwarded to the Destination service. SAP sees the end user only if the destination uses `PrincipalPropagation`; the template does (`config/destinations/destination-service.json`), the BTP cutover is **not verified**. | `SapRequestContext.js`, `S4DestinationResolver.js` |
| BTP (frozen), RFC; background jobs; SAP role sync; role derivation at sign-in | **The RFC destination's technical user.** The app's own authorization is then the only access control, and SAP change logs show the technical user. | `RfcClient.resolveConnectionParams` |

Sessions and caches are kept apart per user: `currentCacheScope` (`SapRequestContext.js`), tested by `test/unit/auth/sapSessionIsolation.test.js`.

### 6.2 Roles and authorization

Self-hosted: users sign in with their SAP login and get a session cookie (`srv/auth/selfHostedAuth.js`); roles come from the app
database (`APP_USER_ROLE_SOURCE` defaults to `database`). BTP (frozen): XSUAA issues the tokens (single-tenant,
`tenant-mode: dedicated`). In both, CAP enforces roles with `@requires`, the database authorization store and row scope by `Plant` / `WarehouseNumber`. Roles are derived from SAP. Role list and rules:
[`sign-in-and-roles.md`](sign-in-and-roles.md), [`sap-user-role-sync.md`](sap-user-role-sync.md), `xs-security.json`, `srv/auth/permissions.json`.

### 6.3 Approuter routes that differ from the default (BTP, frozen)

In [`app/router/xs-app.json`](../../app/router/xs-app.json): `/health` needs no login, and `/sap/bc/lrep/*` has `csrfProtection: false`.
Every other route requires XSUAA.

### 6.4 Credentials

No credentials in the repository. The self-hosted stack takes its S/4 settings from the server's `.env`, outside Git; local development uses
`.env.local`. BTP (frozen) used Destination / Connectivity bindings. SMTP settings come from environment variables everywhere (`AGENTS.md`).

---

## 7. Known risks

- **S/4HANA availability:** every business screen depends on the Gateway and RFC being reachable.
- **RFC SDK:** if the SAP NW RFC SDK cannot load, every RFC-based function returns 503 (`srv/common/health.js`).
- **App database:** without it, every service returns 403 (section 4; ADR-0002).
- **External AI provider (Owner decision, 2026-12-17):** prompts leave the system boundary (`srv/ai/`, `srv/common/aiClient.js`). Policy: `AI_SAP_MASK_PII` defaults to `true`, server-side `redactExternalText` removes credentials, email addresses, phone numbers and IBANs before external NIM calls when `AI_EXTERNAL_MASK_PII` is on (default); it does **not** remove personal names, and only business/PO summary fields are sent (never SAP credentials or secrets). One user can send at most `AI_MAX_REQUESTS_PER_HOUR` requests (default 60) over the chat, single-question and stream entry points together; the count is kept in the memory of the app process.
- **AI agent (Agent mode in Ask AI):** runs inside the CAP process (`srv/ai/mmAgent.js`; owner decision, 2026-12-26). Off in every profile unless `AI_AGENT_ENABLED=true` and AI chat is on; the server refuses every turn, approve and reject while it is off. Keep it off with live SAP: open defects are listed in [the plan](../../egm-reviews/ai-agent-platform/concepts_brief.md).
- **Writes without an answer:** when SAP does not answer a create (for example PO activation), or answers an OData write with HTTP 500 without naming a business error, SAP may still have saved it. The user is told "NOT confirmed … Check it in SAP before trying again" (`unansweredWrite`, `S4HttpErrors.js`) and the form's submit button is turned off (`blockSubmitIfNotConfirmed`). Purchase order, sales order, sales inquiry, customer return, outbound delivery (with and without reference), billing document, handling unit, packing instruction and PM order creates and drawing uploads also record each attempt that carries an `Idempotency-Key` (`srv/common/transactionAttempt.js`), so submitting the same form again cannot create a second document. PM notification creates use `NotificationAudit` for the same purpose. A request without a key is accepted unless `IDEMPOTENCY_KEY_MODE` is `enforce` (default `warn`). The key belongs to one open form: a user who reopens the form and enters the data again can still create a duplicate. Pack, unpack and adding an operation or component to a maintenance order also use this record. Their page keeps the key per object and action until the result is known (`WriteKeys.js`), and a repeat is answered with `REQUEST_ALREADY_SAVED`.
- **Connection user over-privilege (`SAP_ALL`) — Owner: SAP Basis + Repository Owner:** The self-hosted SAP connection user (`S4_USERNAME`) still holds profile `SAP_ALL` (103 profiles, 1,007 roles, user type `A` Dialog; CONFIRMED by READ-ONLY `BAPI_USER_GET_DETAIL` on `2026-12-17`). Anyone who obtains `.env` on the host gains full SAP access. Mitigation: SAP Basis must remove `SAP_ALL` and assign a least-privilege System user (`B`) role per [f24-connection-user-minimum-role-2026-12-08.md](../audits/f24-connection-user-minimum-role-2026-12-08.md), verified in a non-production client via `STAUTHTRACE`/`SU53` first.
