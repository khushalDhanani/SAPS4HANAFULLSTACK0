# SAP S/4HANA Full-Stack Application Architecture

Status: current description of the running system. Last updated 2026-12-11. Owner: repository owner.
Lists that already live in a tested or generated file are linked, not copied.

## 1. System Overview

A SAPUI5/Fiori application and an SAP CAP (Node.js) service layer for business workflows on SAP S/4HANA.
Areas: MM (purchase orders), SD (inquiries, orders, invoices, returns), LE (outbound deliveries),
WM (handling units, packing instructions, quarantine and MIB labels), PM (maintenance notifications and orders),
Admin (users, SAP logs, roles and rights) and an AI assistant. Services per area: [`docs/service-map.md`](../service-map.md).

S/4HANA is the system of record for business documents. CAP owns orchestration, authorization enforcement and
application state (section 4). Decisions: [ADR-0001](../decisions/ADR-0001-s4-centric-integration-facade.md)
(original façade decision) and [ADR-0002](../decisions/ADR-0002-application-data-classes.md) (application data, current).

---

## 2. Topology

```text
┌─────────────────────────────────────────────────────────────┐
│                    End User Web Browser                     │
└──────────────────────────────┬──────────────────────────────┘
                               │ HTTPS
┌──────────────────────────────▼──────────────────────────────┐
│  SAP BTP Cloud Foundry (or the self-hosted Docker stack)    │
│                                                             │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ Application Router (saps4hana-approuter)              │  │
│  │ holds the user session; routes per app/router/xs-app  │  │
│  └──────────────┬───────────────────────────┬────────────┘  │
│                 │ /odata/v4/*, /health,     │ /*            │
│                 │ /ai/chat/stream, lrep     │               │
│  ┌──────────────▼───────────────┐  ┌────────▼────────────┐  │
│  │ CAP service (saps4hana-srv)  │  │ HTML5 App Repo      │  │
│  │ OData V4, authorization,     │  │ (saps4hana-fiori)   │  │
│  │ validation, orchestration    │  └─────────────────────┘  │
│  └───┬──────────────┬───────────┘                           │
│      │              │ CDS                                   │
│      │       ┌──────▼──────────────────────────┐            │
│      │       │ App database: HANA HDI          │            │
│      │       │ (saps4hana-db); SQLite locally  │            │
│      │       │ and in Docker                   │            │
│      │       └─────────────────────────────────┘            │
└──────┼──────────────────────────────────────────────────────┘
       │ Destination / Connectivity (Cloud Connector)
       ├──────────────────────────┬───────────────────────────┐
┌──────▼─────────────────┐ ┌──────▼─────────────────┐ ┌───────▼──────────────┐
│ S/4HANA Gateway OData  │ │ S/4HANA RFC / BAPI     │ │ External AI provider │
│ (per module, see       │ │ (node-rfc, SAP NW RFC  │ │ (SAP AI Core or      │
│ service-map)           │ │ SDK)                   │ │ NVIDIA, AI_PROVIDER) │
└────────────────────────┘ └────────────────────────┘ └──────────────────────┘
```

---

## 3. Component Responsibilities

| Layer | Path | Responsibility | Boundary |
|---|---|---|---|
| **Presentation** | `app/fiori-app/` | UI5 views, controllers, view models, client-side validation | Calls only CAP over HTTP/OData; no SAP calls, no credentials. |
| **Routing** | `app/router/` | Approuter: login, user session, route dispatch | Forwards only to registered destinations and the HTML5 repository. |
| **CAP service** | `srv/` | OData V4 services, authorization, validation, orchestration, error translation | Reaches S/4 only through `srv/integration/s4hana/`. |
| **S/4 integration** | `srv/integration/s4hana/` | OData and RFC clients, adapters, payload mappings | The only place with S/4 technical communication (including the HTTP fallback of the SAP role sync, `admin/SapAuthorizationReader.js`). |
| **Persistence** | `db/` | Application data only (section 4) | No business document is stored as a master copy. |

---

## 4. Application data

The CAP model ([`db/schema.cds`](../../db/schema.cds)) holds three groups; the rules for them are in ADR-0002:
- **Authorization store** (`db/auth/`): roles, rights, scopes, user assignments, the four-eyes change queue, the audit log, and a copy of SAP's user directory and role assignments from the SAP sync.
- **PM notification audit** (`db/pm/`): idempotency and reconciliation markers for notification creates.
- **Admin monitoring** (`db/admin/`): user-lock notifications and password-expiry monitoring.

The database is a required runtime dependency: without it every authorization check denies (403) and only sign-in works.

---

## 5. Deployment

[`mta.yaml`](../../mta.yaml) defines the modules (approuter, CAP service, UI5 build, HTML5 deployer, HDI deployer) and
the resources (XSUAA, Destination, Connectivity, HTML5 repository, HDI container `saps4hana-db`, plan `hdi-shared`).
Environment values: `mta/extensions/<env>/`. Self-hosted Docker stack (SQLite): [`docs/deployment/docker.md`](../deployment/docker.md).
RFC on Cloud Foundry needs the SAP NW RFC SDK: [`docs/deployment/rfc-production-readiness.md`](../deployment/rfc-production-readiness.md).

---

## 6. Security

### 6.1 Identity used to call S/4

| Runtime and path | Identity SAP sees | Evidence |
|---|---|---|
| Local or Docker, user request (OData and RFC) | The signed-in user's own SAP login. Without an SAP session the call is refused with 401; there is no fallback to a technical user. | `srv/integration/s4hana/SapRequestContext.js` (`resolveSapAuth`) |
| BTP production, user request over OData | The user's JWT is forwarded to the Destination service. SAP sees the end user only if the destination uses `PrincipalPropagation`; the template does (`config/destinations/destination-service.json`), the BTP cutover is **not verified**. | `SapRequestContext.js`, `S4DestinationResolver.js` |
| BTP production RFC; background jobs; SAP role sync; role derivation at sign-in | **The RFC destination's technical user.** The app's own authorization is then the only access control, and SAP change logs show the technical user. | `RfcClient.resolveConnectionParams` |

Sessions and caches are kept apart per user: `currentCacheScope` (`SapRequestContext.js`), tested by `test/unit/auth/sapSessionIsolation.test.js`.

### 6.2 Roles and authorization

XSUAA issues the tokens (single-tenant, `tenant-mode: dedicated`); CAP enforces them with `@requires`, the database
authorization store and row scope by `Plant` / `WarehouseNumber`. Roles are derived from SAP. Role list and rules:
[`sign-in-and-roles.md`](sign-in-and-roles.md), [`sap-user-role-sync.md`](sap-user-role-sync.md), `xs-security.json`, `srv/auth/permissions.json`.

### 6.3 Routes that differ from the default

In [`app/router/xs-app.json`](../../app/router/xs-app.json): `/health` needs no login, and `/sap/bc/lrep/*` has `csrfProtection: false`.
Every other route requires XSUAA.

### 6.4 Credentials

No credentials in the repository. Deployed systems take S/4 URLs and credentials from BTP Destination / Connectivity
bindings; local development uses `.env.local`. Exception recorded in `AGENTS.md`: SMTP settings come from environment variables everywhere.

---

## 7. Known risks

- **S/4HANA availability:** every business screen depends on the Gateway and RFC being reachable.
- **RFC SDK:** if the SAP NW RFC SDK cannot load, every RFC-based function returns 503 (`srv/common/health.js`).
- **App database:** without it, every service returns 403 (section 4; ADR-0002).
- **External AI provider:** prompts, and any SAP data in them, leave the system boundary (`srv/ai/`, `srv/common/aiClient.js`).
- **Writes without an answer:** when SAP does not answer a create (for example PO activation), SAP may still have saved it. The user is told "NOT confirmed … Check it in SAP before trying again" (`unansweredWrite`, `S4HttpErrors.js`) and the form's submit button is turned off (`blockSubmitIfNotConfirmed`). No local record is kept, so a user who reopens the form and submits again can still create a duplicate.
