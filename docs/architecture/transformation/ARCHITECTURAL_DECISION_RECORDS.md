# Proposed architectural decision records

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status of every ADR below:** **Proposed**, except ADR-0005 (accepted, in `docs/decisions/`) and ADR-0008 (accepted 2026-12-17, recorded only here). Accepted ADRs are moved to `docs/decisions/ADR-00NN-*.md` only after your approval.
- **Existing ADRs:**
  - **ADR-0001** (pure façade): partly superseded by ADR-0002.
  - **ADR-0002** (application data classes): **stays valid**. Extended by ADR-0010 below; not replaced.

| ADR | Title | Gaps |
|---|---|---|
| 0003 | Modular monolith with enforced module boundaries | G-19 |
| 0004 | SAP integration channel policy and exception register | G-16, G-03 |
| 0005 | Self-hosted Docker is the production target; BTP frozen | G-01, G-13, G-15 |
| 0006 | Identity: corporate IdP sign-in and SAP principal propagation | G-02, G-03 |
| 0007 | The application database is the sole authorization authority | G-06, G-18 |
| 0008 | Common SAP transaction executor with `TransactionAttempt` | G-04, G-05, G-07, G-22 |
| 0009 | Integration client factory and executable service registry | G-08, G-23 |
| 0010 | Persistence ownership: PostgreSQL 18 single host, no business documents | G-14 |
| 0011 | Documentation reconciliation | G-21 |
| 0012 | Observability: correlation, structured logs, metrics | G-17 |
| 0013 | Governance integrity: atomic approvals, mandatory audit, governed identity mapping | G-09, G-10, G-11, G-12, G-20 |

---

## ADR-0003 Modular monolith with enforced module boundaries

- **Problem.**
  - Module boundaries are folder conventions only.
  - The dashboard imports the MM adapter (`srv/dashboard/service.js`).
  - The sign-in role mapper builds its own RFC client (`srv/auth/sapRoleMapper.js:374-382`).
- **Existing decision.** AGENTS.md boundary table: UI / `db` / `srv` / `srv/integration/s4hana`.
- **Options.**
  1. Keep conventions.
  2. Modular monolith with ports plus an import-boundary test.
  3. Microservices per SAP module.
- **Decision.** Option 2.
- **Rationale.** One team, one SAP system, one database, single host. Microservices add distributed authorization and transactions with no benefit.
- **Consequences.** Each module gets a `ports.js`. A unit test fails on cross-module adapter imports.
- **Migration impact.** Small import moves; no API change.
- **Security impact.** Neutral to positive: fewer paths to SAP clients.
- **Rejected.** Option 3 (no requirement it satisfies). Option 1 (it has already drifted).

## ADR-0004 SAP integration channel policy and exception register

- **Problem.** There is no rule for choosing between released APIs, UI services, BAPIs, Z function modules and `RFC_READ_TABLE`. Writes use UI services; reads use business-table `RFC_READ_TABLE`, sometimes with system credentials.
- **Existing decision.**
  - AGENTS.md discovery protocol: proves capability, but does not rank channels.
  - Stage 4 R3-2/R3-3: plans to move to released APIs.
- **Options.**
  1. Case by case.
  2. A ranked policy with an exception register.
- **Decision.** Option 2:
  1. Released API.
  2. UI/TP service (exception).
  3. BAPI.
  4. Z function module (exception).
  5. `RFC_READ_TABLE`: read-only and by exception.

  User-initiated calls never use system credentials, except allowlisted, non-personal customizing reads.
- **Rationale.** Released APIs are upgrade-stable and authorization-checked. An exception register makes technical debt visible.
- **Consequences.** A register in `docs/sap-metadata-reference/`, plus a registry field and a test.
- **Migration impact.** Per flow; READ paths untouched until the replacement is proven.
- **Security impact.** Positive: PFCG is enforced for user reads.
- **Rejected.** Option 1 (the current state that led to G-03 and G-16).

## ADR-0005 Self-hosted Docker is the production target; BTP frozen

- **Problem.**
  - Two production topologies.
  - Self-hosted production cannot run its production profile (`docs/deployment/docker.md:249`).
  - BTP lacks the RFC SDK (`mta.yaml:18-25`).
- **Existing decision.** Implicit. AGENTS.md assumes BTP bindings for deployed environments; the user's brief names self-hosted Docker as production.
- **Options.**
  1. Support both equally.
  2. Self-hosted primary, BTP frozen.
  3. BTP primary.
- **Decision.** Option 2.
- **Consequences.**
  - A dedicated self-hosted production profile.
  - One compose file and one image.
  - `mta.yaml`, `xs-security.json` and `app/router/` frozen.
  - `mbt build` leaves the PR gate after the image build is added.
  - AGENTS.md security section to be amended by the owner.
- **Migration impact.** M; see roadmap M1.
- **Security impact.** Positive: production no longer runs development auth.
- **Rejected.**
  - Option 1: doubles the configuration surface and has already drifted.
  - Option 3: contradicts the stated production platform.

## ADR-0006 Identity: corporate IdP sign-in and SAP principal propagation

- **Problem.**
  - The app collects and replays SAP passwords; the key is stored beside the ciphertext (`sapSessionStore.js:150-151`).
  - BTP RFC runs as the technical user.
  - Some user reads use the technical user.
- **Existing decision.** Self-hosted SAP login (`docs/architecture/sign-in-and-roles.md`). XSUAA on BTP.
- **Options.**
  1. Keep the password login, hardened.
  2. IdP OIDC plus a technical user for SAP.
  3. IdP OIDC plus per-user principal propagation (X.509 / SNC).
  4. IdP OIDC plus OAuth SAML-bearer (OData only).
- **Decision.** Option 3 as the target, with option 1 as the interim until SAP Basis proves feasibility.
- **Rationale.** It satisfies "individual SAP identity" without password custody, and gives one mechanism for OData and RFC.
- **Consequences.** IdP product **UNKNOWN**. Feasibility on S/4 2024 PCE client 220 is **Not verified**. Needs an internal CA, SAP certificate mapping, SNC on the RFC destination, and CommonCryptoLib in the container.
- **Migration impact.** L; roadmap M5 (**BLOCKED**).
- **Security impact.** Strongly positive: no SAP passwords in the app, SSO and MFA possible, SAP logs show the real user.
- **Rejected.**
  - Option 2: violates the individual-identity decision.
  - Option 4 alone: leaves RFC uncovered.

## ADR-0007 The application database is the sole authorization authority

- **Problem.** Production defaults to `mapped` XSUAA roles (`capEnforcer.js:62-80`). Database assignments do not govern production. The lock block depends on a manual mapping.
- **Existing decision.**
  - `docs/architecture/sap-user-role-sync.md` keeps production on `mapped` until proven.
  - `ARCHITECTURE.md:105` says "roles are derived from SAP".
- **Options.**
  1. Keep `mapped`.
  2. `hybrid` permanently.
  3. `database` only.
- **Decision.** Option 3, after a `hybrid` shadow comparison. The IdP authenticates only. SAP sync proposes; admins approve (R-1, your call).
- **Consequences.** Retire `roleMapping.js`, the env role grants and `APP_ALLOW_ANY_SAP_USER`. The UI reads only `getPermissions()`.
- **Migration impact.** M; roadmap M4. Rollback is the env var, until sign-off.
- **Security impact.** Positive: one authority, governed changes.
- **Rejected.** Option 1 (contradicts your decision). Option 2 (two authorities).

## ADR-0008 Common SAP transaction executor with `TransactionAttempt`

- **Status.** **Accepted** (2026-12-17, repository owner). Implemented in `srv/common/transactionAttempt.js` across PO, Sales Order, Outbound Delivery, and PM Order creates (`NotificationAudit` for PM Notification).

- **Problem.**
  - Five divergent write implementations.
  - PO has no server idempotency and no read-back.
  - A sales-order read-back failure is reported as success.
  - Raw POSTs have no timeout.
- **Existing decision.**
  - AGENTS.md Definition of Done (read-back).
  - Stage 4 R1-2 (generalize the PM request-key pattern).
- **Options.**
  1. Fix each flow separately.
  2. A shared executor plus a durable attempt table.
  3. An external workflow engine.
- **Decision.** Option 2.
- **Consequences.**
  - The idempotency key is required on every write action.
  - Outcomes: CONFIRMED / REJECTED / UNCERTAIN / RECONCILED_*.
  - Mandatory read-back.
  - A reconciler job.
  - Never an automatic re-post.
  - One status-code mapping.
- **Migration impact.** L; per flow, existing actions unchanged. `NotificationAudit` rows migrated.
- **Security impact.** Positive (audit of every write attempt).
- **Rejected.**
  - Option 1: has already produced the inconsistency.
  - Option 3: too heavy for a single host.

## ADR-0009 Integration client factory and executable service registry

- **Problem.**
  - About 25 ad-hoc client constructions.
  - The registry has drifted (`sapServiceRegistry.js:274-280`).
  - A test mock exposed a method the client lacks (DMS `withSession`, fixed in `e93f328a`).
- **Options.**
  1. Status quo.
  2. Factory plus registry contract test.
  3. Generated typed clients.
- **Decision.** Option 2.
- **Consequences.**
  - `S4ClientFactory` returns shared instances.
  - Registry entries declare channel, rank, contract version, methods and system-credential use.
  - A test asserts that declared equals called.
  - Test doubles are checked against `RfcClient.prototype`.
- **Migration impact.** M.
- **Security impact.** Positive (system-credential use becomes visible and tested).
- **Rejected.** Option 3 (no generator fits RFC; disproportionate).

## ADR-0010 Persistence ownership: PostgreSQL 18 single host, no business documents

- **Problem.**
  - No production db profile for self-hosted.
  - Session state lives in memory.
  - `SupplierDrawing.contentBase64` stores business documents.
- **Existing decision.** ADR-0002 (data classes; permanent app DB): **kept**.
- **Decision.**
  - Extend ADR-0002 with C4 (transaction control) and C5 (sessions).
  - PostgreSQL 18 on a named volume (`postgres-data`), replacing SQLite (`2026-12-17`).
  - Drawing content moves to SAP DMS once confirmed.
  - Encrypted off-host backups (`pg_dump` + `age`) with a restore drill.
- **Options considered.** SQLite / PostgreSQL / HANA.
- **Rejected.**
  - SQLite: single-writer contention and no concurrent multi-instance locking.
  - HANA: BTP only.
- **Migration impact.** M.
- **Security impact.** Positive (encrypted backups; secrets not in the archive).

## ADR-0011 Documentation reconciliation

- **Problem.** Contradictions between documents (G-21).
- **Decision.** On acceptance of ADRs 0003–0013, update the following, in a docs-only change each:

| Document | Change |
|---|---|
| ADR-0001 | Add a "Superseded by ADR-0002/0010" header |
| `ARCHITECTURE.md` §6 | Replace "Roles are derived from SAP" with "DB authority (ADR-0007)" |
| `mta.yaml` comments | Mark frozen (ADR-0005) |
| Docker docs | Merge `docs/DOCKER.md` into `docs/deployment/docker.md` |
| `WORKSTATUS.md` Next Steps | Remove the obsolete "migration blocked" line, recording its resolution |

- **Preserved:** ADR-0002 in full; `sap-user-role-sync.md` (sync behaviour); the Stage 3/4 SAP plans (business scope).
- **Migration impact.** S.
- **Security impact.** None directly.

## ADR-0012 Observability: correlation, structured logs, metrics

- **Problem.** Correlation is limited to `cds.context.id` in log lines. Logs are plain text. No metrics.
- **Decision.**
  - Accept or create `X-Correlation-ID` at the edge.
  - Propagate it to SAP OData (`X-CorrelationID`; SAP-side support is **Not verified**).
  - Store it on `TransactionAttempt` and the audit log.
  - JSON logs.
  - Internal `/metrics`.
- **Rejected.** A full OpenTelemetry stack: no collector on a single host; can be added later.
- **Migration impact.** M.
- **Security impact.** Neutral: logs stay masked.

## ADR-0013 Governance integrity

- **Problem.**
  - Non-atomic approvals (`changeApproval.js:98-110`).
  - Ungoverned identity mapping (`authorization-service.js:102-201`).
  - Best-effort audit (`sodGuard.js:38-45`).
  - A fail-open lease (`sapSyncScheduler.js:85-87`).
  - `$count` without scope.
- **Decision.**
  - Atomic claim, apply and audit for approvals, with `expiresAt`.
  - Identity mapping under four-eyes, with no self-mapping.
  - Mandatory audit in the same transaction.
  - The lease fails closed; manual sync takes the lease.
  - Scope applied to `$count`.
- **Rejected.** Leaving it as is because the host is single: the approval race and the mapping bypass do not depend on the instance count.
- **Migration impact.** S.
- **Security impact.** Positive.
