# Architecture: target state

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `v1-RoleRightFix` at `e93f328a`, 2026-12-11.
- **Status:** **Proposed**, pending your review. Parts are implemented since (ADR-0005, ADR-0008); see the gap register and [ARCHITECTURE.md](../ARCHITECTURE.md).
- **Decisions this target is built on (CONFIRMED by you, 2026-12-11):**

| Topic | Decision |
|---|---|
| Authorization authority | Central application database |
| Administration | Centralized |
| SAP identity | Each user's own SAP user |
| Access model | Explicit application permissions |
| SAP PFCG | Remains an independent backend boundary |
| Sign-in | A corporate IdP (OIDC/SAML) exists; product **UNKNOWN** |
| Production platform | Self-hosted Linux Docker, single host; short downtime is acceptable |

## 1. Principles

1. **SAP is the system of record** for business documents and master data. The app database holds only the data classes listed in [PERSISTENCE_OWNERSHIP_ARCHITECTURE.md](PERSISTENCE_OWNERSHIP_ARCHITECTURE.md).
2. **Modular monolith.** One deployable CAP application with enforced module boundaries. There is no case for microservices:
   - One team.
   - One SAP system.
   - One database.
   - A single-host target.
   - No module scales independently.
3. **Two independent authorization boundaries.** The app database decides *whether the app lets a user try*. SAP PFCG decides *whether SAP lets that SAP user do it*. Neither replaces the other.
4. **Every SAP call carries the end user's SAP identity.** Technical identities are limited to an explicit list of background jobs.
5. **Every SAP write goes through one executor:** idempotency, a timeout, outcome classification, read-back, audit.
6. **One production topology.** BTP is frozen (ADR-0005).

## 2. Target picture

```mermaid
flowchart TB
  user((User)) -->|HTTPS| caddy
  idp[Corporate IdP<br/>OIDC] -. login / tokens .- user
  subgraph host["Linux host (Docker)"]
    caddy[Caddy<br/>TLS · HSTS · CSP · rate limit] --> cap
    subgraph cap["CAP application (one container)"]
      direction TB
      edge[Edge: OIDC validation · session · CSRF · correlation ID]
      subgraph platform[Platform modules]
        idn[Identity & mapping]
        authz[Authorization<br/>DB authority]
        audit[Audit]
        txn[SAP Transaction Executor]
        integ[Integration core<br/>S4ClientFactory · registry]
        obs[Observability]
      end
      subgraph business[Business modules]
        pm[PM/EAM]
        mm[MM]
        sd[SD]
        le[LE]
        wm[WM]
        adm[Enterprise Admin]
        dash[Dashboard read-model]
      end
      edge --> authz --> business
      business --> txn --> integ
      business -->|reads| integ
      dash --> business
    end
    cap --> vol[(PostgreSQL 18<br/>Volume: postgres-data)]
    backup[backup job<br/>encrypted, off-host copy] --> vol
  end
  integ -->|OData: user via OAuth/X.509| s4[S/4HANA 2024 · client 220]
  integ -->|RFC: user via SNC/X.509| s4
  s4 --> pfcg{{PFCG authorization}}
```

## 3. Target per architecture area

| Area | Target | Detailed in | Gaps closed |
|---|---|---|---|
| Application | CAP modular monolith. Platform modules (identity, authorization, audit, transaction, integration, observability) plus business modules (PM, MM, SD, LE, WM, admin). The dashboard is a read-model over module ports. | [Domain boundaries](ENTERPRISE_DOMAIN_BOUNDARY_DESIGN.md) | G-19 |
| Domain | One CAP service namespace per business module. Modules call each other only through ports, never another module's adapter. | same | G-19 |
| Service | CAP actions stay the public API. No change for the UI except the shared idempotency header. | same | — |
| Integration | Channel policy: released API, then documented UI service, then BAPI, then Z function module, then `RFC_READ_TABLE` (read-only, by exception). One client factory. The registry is an executable contract. Contract versioning. | [SAP integration](SAP_INTEGRATION_TARGET_ARCHITECTURE.md) | G-08, G-16, G-22 |
| Database | PostgreSQL 18 (`postgres-data`) on a named volume. Data classes enforced. No business documents. | [Persistence](PERSISTENCE_OWNERSHIP_ARCHITECTURE.md) | G-14 |
| Identity | IdP OIDC sign-in. The app never sees SAP passwords. Each user's SAP identity via principal propagation. Interim: a hardened SAP-password login. | [RBAC](ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md) §2 | G-02, G-03 |
| Authorization | The database is the sole authority. Explicit rights, scopes, validity, four-eyes approval, SoD, governed identity mapping. Retire `mapped` / `hybrid`. | [RBAC](ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md) | G-06, G-09, G-10, G-12, G-18, G-20 |
| Deployment | One compose file: Caddy plus one CAP container. Persistent volume, encrypted backups, file secrets, NW RFC SDK and SNC libraries mounted. A dedicated self-hosted production profile. | [Self-hosted deployment](SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md) | G-01, G-13, G-15 |
| Security | CSP plus HSTS at the edge. No password custody (target). Least-privilege connection user. Fail-closed everywhere. | RBAC, Deployment | G-02, G-03 |
| Transaction | `SapTransactionExecutor` plus `TransactionAttempt`: CONFIRMED / REJECTED / UNCERTAIN, read-back, reconciliation, no blind retry. | [SAP integration](SAP_INTEGRATION_TARGET_ARCHITECTURE.md) §6 | G-04, G-05, G-07 |
| Audit | One audit log. Mandatory in the same transaction for governance and SAP writes. Durable record of denials. Retention per ADR-0002. | [Persistence](PERSISTENCE_OWNERSHIP_ARCHITECTURE.md), RBAC | G-11 |
| Observability | Correlation ID from the edge to SAP and onto the attempt record. JSON logs. Internal `/metrics`. Health split into live, ready and dependencies. | [Self-hosted deployment](SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md) §8 | G-17 |
| Testing | Contract-checked test doubles, a Docker image build and smoke test in CI, the E2E matrix as today, live-write gate kept. | [Migration roadmap](ARCHITECTURE_MIGRATION_ROADMAP.md) | G-23 |

## 4. What stays unchanged

These are architecturally sound; the migration preserves them:
- CAP as the service framework. The `srv/` / `srv/integration/s4hana/` split. UI5 talking only through OData and HTTP.
- `SapRequestContext.js` credential policy: no technical fallback on user requests.
- `S4HttpClient.js`: fail-closed CSRF, no write retry, `SAP_WRITE_NOT_CONFIRMED`.
- The authorization data model (`db/auth/authorization-schema.cds`): catalogue, assignments, scopes, validity, change requests, audit log, seed ledger, SAP user directory, sync state.
- The double enforcement (`@requires` plus `capEnforcer`), fail-closed.
- SoD rules (`separationOfDuties.js`) and the four-eyes classification.
- The SAP user sync as the revocation feed, including its empty-snapshot safety stop.
- ADR-0002 data classes and retention.
- The PM notification request-key pattern, which becomes the template for `TransactionAttempt`.
- The test safety system: `writeGuard`, `liveWriteGate`, `outboundNetworkGuard`, the E2E coverage matrix.
- The modules' existing working SAP transactions. They move onto the executor one at a time, with behaviour unchanged for the user.

## 5. What is retired

| Retired | Replaced by | When |
|---|---|---|
| `APP_USER_ROLE_SOURCE=mapped` / `hybrid` | `database` only | After the M4 cutover window |
| SAP-password login | IdP OIDC plus principal propagation | After M5. **BLOCKED** on the IdP product and SAP Basis setup. |
| In-memory session, CSRF secret and throttle state | Sessions and throttle in the app database; CSRF secret from a file secret | M1 |
| `compose.yaml`, `docker/cap`, `docker/approuter`, `app/router/Dockerfile` for self-hosted use | One `compose.yaml` (rewritten) and one image | M1 |
| `mta.yaml` as a production target | Frozen. Kept for reference until removed by a later decision. | ADR-0005 |
| Per-module commit/uncertain code | `SapTransactionExecutor` | M2, per flow |
| Ad-hoc `new RfcClient()` | `S4ClientFactory` | M3 |
| UI hard-coded role lists | `auth>` model | M7 |
| `pm.SupplierDrawing.contentBase64` | SAP DMS original | M2b, **BLOCKED** on DMS confirmation |

## 6. Answers to your seven questions

1. **Already correct:** see §4.
2. **Wrong or incomplete:**
   - The production deployment profile (G-01).
   - Password custody (G-02).
   - Technical-user reads (G-03).
   - Role authority (G-06).
   - The write-integrity pattern (G-04, G-05, G-07).
   - Governance atomicity and audit (G-09 to G-12).
   - The BTP versus self-hosted ambiguity (G-15).
3. **Redesign:**
   - Sign-in and identity.
   - Production profile and compose.
   - The transaction executor.
   - The client factory and registry.
   - The role-source cutover.
4. **Unchanged:** see §4.
5. **Missing boundaries:**
   - A transaction boundary: no executor.
   - An identity boundary: the app holds credentials.
   - Module ports: the dashboard reaches into MM.
   - A technical-versus-user identity boundary.
   - A production-versus-development profile boundary for Docker.
6. **Final architecture:** this document, plus the eight linked documents.
7. **Safest sequence:** [ARCHITECTURE_MIGRATION_ROADMAP.md](ARCHITECTURE_MIGRATION_ROADMAP.md), in order M0 → M7.
