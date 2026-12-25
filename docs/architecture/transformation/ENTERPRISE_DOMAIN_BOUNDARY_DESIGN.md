# Enterprise domain boundary design

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Related:** [Target state](ARCHITECTURE_TARGET_STATE.md), [gap register](ARCHITECTURAL_GAP_REGISTER.md).

## 1. Decision: a modular monolith with strong boundaries

| Option | Assessment |
|---|---|
| **Modular monolith (recommended)** | Fits the facts:<br/>- One team.<br/>- One S/4 system.<br/>- A single-host production target.<br/>- A shared authorization store that every request needs.<br/>- No module with separate scaling, release cadence or data ownership.<br/>CAP already serves each module as its own service. |
| Distributed services per SAP module | Adds network hops, distributed authorization, distributed transactions and an extra deployment for each module. The single-host Docker target can't benefit from it. **Rejected:** there is no requirement it satisfies. |
| Separate "integration service" process | Would isolate node-rfc, but RFC libraries are already loaded lazily and fail as 503 (`srv/common/health.js`). **Rejected for now.** Revisit only if node-rfc native crashes are observed. |

A boundary is enforced by three things:
- **Folder ownership:** `srv/<module>/`, `srv/integration/s4hana/<module>/`, `db/<module>/`.
- **Ports:** a module exports a small interface module; other modules import only that interface.
- **A lint/test rule:** an import-boundary unit test that fails on a cross-module adapter import.

## 2. Target module map

```mermaid
flowchart TB
  subgraph Platform
    IDN[identity<br/>srv/auth + IdentityMapping]
    AUTHZ[authorization<br/>srv/auth/authorization, srv/authorization]
    AUD[audit]
    TXN[sap-transaction<br/>executor + TransactionAttempt]
    INT[integration-core<br/>S4ClientFactory, RfcClient, S4HttpClient, registry]
    OBS[observability<br/>logger, health, metrics]
  end
  subgraph Business
    ADM[enterprise-admin<br/>users, locks, password expiry, SAP logs]
    PM[pm-eam<br/>notification, order, drawings]
    MM[mm<br/>purchase order]
    SD[sd<br/>inquiry, order, return, invoice]
    LE[le<br/>outbound delivery, billing doc]
    WM[wm<br/>handling unit, packing, labels]
    DASH[dashboard read-model]
    AI[ai assistant]
  end
  Business --> AUTHZ
  PM & MM & SD & LE & WM & ADM --> TXN --> INT
  PM & MM & SD & LE & WM & ADM -->|read| INT
  DASH -->|metrics port| PM & MM & SD & LE & WM
  TXN --> AUD
  AUTHZ --> AUD
  IDN --> AUTHZ
```

## 3. Domain boundaries

| Module | Owns (CAP) | Owns (integration) | Owns (db) | Must not | Change needed |
|---|---|---|---|---|---|
| **Enterprise admin** | `srv/admin/*` | `srv/integration/s4hana/admin/*` | `db/admin/*` | Grant app roles; that belongs to authorization | Lock/unlock audit into the audit module (G-11); `SapAuthorizationReader` technical reads stay listed background jobs |
| **Authorization** | `AuthService`, `AuthorizationService`, `capEnforcer`, role-rights | `SapAuthorizationReader` (via an adapter) | `db/auth/*` | Call SAP directly from `srv/auth/sapRoleMapper.js` (G-19) | DB authority cutover (G-06); atomic approvals (G-09); governed mapping (G-10) |
| **Identity** | Edge auth middleware, session store | none (target: token exchange for principal propagation) | `PrincipalIdentityMap` → `IdentityMapping`, session table | Store SAP passwords (target) | OIDC (G-02) |
| **PM/EAM** | `srv/pm/*` | `pm/maintenance-notification/*`, `pm/maintenance-order/*` incl. DMS | `db/pm/*` | Read customizing with system credentials on user requests (G-03) | Executor (G-07); drawing content to DMS (G-14) |
| **MM** | `srv/mm/*` | `mm/purchase-order/*` | none | Serve dashboard counts for other modules (G-19) | Executor plus PO idempotency and read-back (G-04) |
| **SD** | `srv/sd/*` | `sd/*` | none | Keep two return routes chosen by env var without a decision record | Executor (G-05, G-07); route decision (Stage 4 R1-1) |
| **LE** | `srv/le/*` | `le/*` | none | — | Executor; read-back of delivery and billing (Not verified today) |
| **WM** | `srv/wm/*` | `wm/*` | none | — | Executor (HU writer is the reference implementation); LE-WM licence decision (Stage 4 R3-1) |
| **FI / CO** | none | none | none | Be invented. No FI/CO module until a real scope exists. | Touch-points stay owned by SD (billing release/cancel) and PM (settlement). This is **not** an architectural violation. |
| **Dashboard** | `srv/dashboard/*` | none | none | Import another module's adapter | Compose module `metricsPort`s (G-19) |
| **AI** | `srv/ai/*` | none | none | Call SAP | No change (governed by the `sap-ai-integration-privacy` skill) |

## 4. SAP business lifecycle assessment per module

The table records what each module implements against the SAP lifecycle. Unimplemented steps are **scope**, not architecture defects, unless the implemented part depends on them.

| Module | SAP lifecycle (standard) | Implemented (CONFIRMED) | Architectural needs |
|---|---|---|---|
| PM/EAM | Notification → order → plan (operations, components) → release → execute/confirm → TECO → settle → close | Notification create; order create, operations, components, release, schedule, TECO, settlement rule; drawings via DMS | Transaction executor for each lifecycle step. Confirmation and close are scope (Stage 4 R2-3). Data model: drawing content (G-14). |
| MM | PR → PO → release → GR → IR | PO create only. GR was removed (ADR-0001 addendum). | Integration: released PO API (R3-2). Transaction: idempotency and read-back (G-04). |
| SD | Inquiry → quotation → order → delivery (LE) → billing → accounting | Inquiry, order, return create; invoice post/cancel | Integration: UI services → released APIs (R3-2). Transaction: read-back (G-05). Authorization: org scope on billing actions (R0-3). |
| LE | Delivery → pick → PGI → billing | Delivery with/without reference; billing doc | Read-back verification **Not verified**. Picking and PGI are scope (R2-1). |
| WM/LE-WM | HU, TO, putaway, labels | HU lifecycle, packing instruction, labels | Licence decision for LE-WM vs EWM (R3-1). `Z_WM_*` ABAP not wired; keep it out until decided. |
| Enterprise admin | User lifecycle, monitoring | Lock/unlock, password expiry, logs | Audit to DB (G-11). |
| FI / CO | — | Touch-points only | None now. |

## 5. Boundary rules (to be enforced by test)

1. A module may import from the platform and from its own folders only.
2. Another module's capability is reached through that module's `ports.js` (e.g. a dashboard metrics port).
3. Only `srv/integration/s4hana/**` may import `node-rfc` or `@sap-cloud-sdk/http-client`, plus the platform health check through the factory.
4. Only the authorization module writes `db/auth/*` entities.
5. Only the sap-transaction module writes `TransactionAttempt`.

**Migration complexity:** S per rule. **Risk:** L. These are import moves, not behaviour changes.
