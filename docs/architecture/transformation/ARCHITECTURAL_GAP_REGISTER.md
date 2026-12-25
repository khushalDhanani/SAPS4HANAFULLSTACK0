# Architectural gap register

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

Baseline: `v1-RoleRightFix` at `e93f328a` (2026-12-11). Each gap ID (G-xx) is referenced by the other transformation documents.

**Priority**
- **P0:** critical security or data-integrity defect.
- **P1:** major redesign required.
- **P2:** important improvement.
- **P3:** optional.

**Complexity and risk:** S / M / L.

**Relation to existing plans.** Where a gap overlaps `docs/architecture/sap-remediation-plan-stage4.md`, the Stage 4 item ID is given. These gaps add the architecture layer; they do not replace those items.

## Summary

| ID | Area | Gap | P | Complexity | Migration risk | Stage 4 |
|---|---|---|---|---|---|---|
| G-01 | Deployment / Identity | Self-hosted production runs on the development profile (mocked auth, local login) | P0 | M | M | — |
| G-02 | Identity | App collects, stores and replays SAP passwords; key held beside ciphertext; sessions in memory | P0 | L | H | — |
| G-03 | Identity / SAP auth | Technical user serves user-initiated reads; connection user holds `SAP_ALL` | P0 | S–M | M | — |
| G-04 | Transaction (MM) | PO create: no server idempotency, no read-back, draft POST without timeout, orphan drafts | P0 | M | M | R1-2 |
| G-05 | Transaction (SD) | Sales order: failed read-back reported as success; POST without timeout | P0 | S | L | — |
| G-06 | Authorization | Role authority split: production uses XSUAA-mapped roles, not the database; the lock block needs a manual mapping | P0 | M | H | — |
| G-07 | Transaction | No common write executor; five divergent commit/uncertain implementations; idempotency only in PM notification, and optional there | P1 | L | M | R1-2 |
| G-08 | Integration | No client factory; registry is documentation and has drifted from the code | P1 | M | L | — |
| G-09 | Authorization | Four-eyes approval is not atomic; pending requests never expire | P1 | S | L | — |
| G-10 | Authorization | Identity-mapping changes bypass four-eyes approval | P1 | S | L | — |
| G-11 | Audit | Security audit is best-effort for denials and approvals; SAP lock/unlock goes to stdout only | P1 | S | L | R2-4 |
| G-12 | Authorization | Sync lease is treated as acquired when acquisition throws; manual trigger skips the lease | P1 | S | L | — |
| G-13 | Deployment | 3 compose files, 4 Dockerfiles, 5 routing tables; broken `app/router/Dockerfile`; no CSP; no SIGTERM handler; unencrypted backups | P1 | M | L | — |
| G-14 | Persistence | Supplier drawing file content stored locally (`contentBase64`) | P1 | M | M | — |
| G-15 | Deployment / Identity | BTP path half-provisioned (no RFC SDK; RFC as technical user) but treated as the reference target | P1 | S (decision) | L | — |
| G-16 | Integration | Channel policy not codified; business-table `RFC_READ_TABLE` and UI services used for writes | P2 | L | M | R3-2, R3-3 |
| G-17 | Observability | Correlation ID neither sent to SAP nor persisted; plain-text logs; no metrics | P2 | M | L | — |
| G-18 | UI / Authorization | Hard-coded role lists in the UI | P2 | S | L | — |
| G-19 | Domain | Dashboard depends on the MM adapter; sign-in role mapper calls RFC outside integration | P2 | S | L | R0-4 |
| G-20 | Authorization | `$count` ignores row scope | P2 | S | L | — |
| G-21 | Documentation | Architecture docs contradict the code and each other | P2 | S | L | — |
| G-22 | Integration | RFC session timeout equals per-call timeout (30 s for a whole LUW) | P2 | S | M | — |
| G-23 | Testing | Adapter mocks can drift from the real client interface (hid the DMS bug); no Docker build in CI; no UI coverage | P2 | M | L | — |
| G-24 | Hygiene | Inline `start` launcher; duplicated date/rollback helpers; report clutter at the repository root | P3 | S | L | — |

---

## Details

### G-01 Self-hosted production runs the development profile (P0)

- **Current.**
  - `Dockerfile:36` and `docker-compose.yml:32` default to `NODE_ENV=production`.
  - The production profile requires an XSUAA JWT (`package.json:120-125`).
  - Previously, SQLite was defined only for `[development]` (`package.json:67-72`), before the PostgreSQL 18 cutover (`2026-12-17`).
  - `docs/deployment/docker.md:249` says the image "default[s] to production, which this stack cannot run in", and tells operators to set `NODE_ENV=development`.
- **Weakness.** Production traffic runs a profile that enables mocked auth, the dev token issuer and the local login (`docker-compose.yml:29-31` comment). Development-only guards (e.g. `sessionCookie.js:132`) are then off.
- **Consequence.** The security posture of production equals development. Audits and tests made against "production" do not apply.
- **Change.** Add a dedicated self-hosted production profile:
  - Production security guards stay on.
  - Database: PostgreSQL 18 on `postgres-data`.
  - Auth: OIDC (G-02), with the hardened SAP login only as an interim mode.
- **SAP alignment.** n/a (platform).
- **Target.** [SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md](SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md) §3.
- **Complexity / risk.** M / M. Auth wiring changes for every user.

### G-02 SAP passwords held by the application (P0)

- **Current.**
  - The login replays the user's SAP password for OData (Basic) and RFC (`S4DestinationResolver.js:34-46`, `RfcClient.js:126-140`).
  - The encrypted password and its key live in the same in-memory record (`sapSessionStore.js:150-151`).
  - The key is derived from `LOCAL_AUTH_SECRET`, which also signs tokens (audit F13; `WORKSTATUS.md` Next Steps).
- **Weakness.** Any memory or heap exposure reveals usable SAP passwords. Sessions die on restart. Revocation can only destroy sessions on the instance that runs the sync.
- **Consequence.**
  - Credential-theft blast radius = every signed-in user's SAP account.
  - The app is in scope of the SAP password policy.
  - It cannot work with SSO or MFA.
- **Change.** Corporate IdP (OIDC) sign-in, with SAP principal propagation so the app never sees SAP passwords.
- **SAP alignment.** SAP recommends SSO and principal propagation over password replay (Not verified for client 220).
- **Target.** [ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md](ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md) §2; [SAP_INTEGRATION_TARGET_ARCHITECTURE.md](SAP_INTEGRATION_TARGET_ARCHITECTURE.md) §4.
- **Interim.** Separate the encryption key from the token secret and keep it outside the session record.
- **Complexity / risk.** L / H. It depends on SAP Basis configuration of SNC/X.509 and OAuth, which is Not verified.

### G-03 Technical user for user-initiated reads; `SAP_ALL` connection user (P0)

- **Current.** `allowSystemCredentials: true` appears on user-triggered calls:
  - `MaintenanceOrderAdapter.js:268,274` (status texts)
  - `:586` (order types per plant)
  - `:752,779,803` (MAKT / T001L / CSKT searches)
- Also on `MaintenanceNotificationAdapter.js:340` (AUTHORITY_CHECK probe).
- `docs/audits/f24-connection-user-minimum-role-2026-12-08.md` records that the connection user holds `SAP_ALL`.
- **Weakness.** It contradicts the confirmed decision "Identity: individual SAP user". PFCG stops being an independent boundary for these reads.
- **Consequence.** Users can read SAP data (material texts, cost centres) that PFCG would deny them. SAP logs show the technical user.
- **Change.**
  - User-initiated calls never use system credentials. Customizing texts (TJ02T / TJ30T) may go through a system-cached, non-personal read listed in an allowlist (see G-16).
  - Reduce the connection user to the minimum role in f24.
- **Complexity / risk.** S–M / M. Users may lose reads they had through the technical user; SAP roles must be checked.

### G-04 Purchase order write integrity (P0)

- **Current.**
  - `purchaseOrder.handler.js:69-76` accepts any returned PO number with no read-back.
  - Duplicate protection is UI-only (`WORKSTATUS.md:284-287`).
  - The draft POST has no timeout and no `unansweredWrite` mapping (`PurchaseOrderAdapter.js:152-161`); only activation has it (`:198-216`).
  - A draft is left in SAP if activation fails.
- **Consequence.** Duplicate POs on resubmit after a lost response; unverified success; orphan drafts.
- **Change.** Move this flow onto the common executor (G-07): a required idempotency key, a timeout on every call, a read-back via the PO API, and a recorded "draft-left" outcome for reconciliation.
- **SAP alignment.** Released `API_PURCHASEORDER_2` is the preferred long-term channel (Stage 4 R3-2). Its availability on client 220 is **Not verified**.
- **Complexity / risk.** M / M.

### G-05 Sales order read-back (P0)

- **Current.**
  - `SalesOrderDocumentCreator.js:192-207` logs a failed read-back at `warn` and continues to report success.
  - The create POST (`:161-170`) uses raw `executeHttpRequest` without the client timeout.
- **Change.**
  - A read-back failure becomes an UNCERTAIN outcome, through the executor.
  - Route the call through `S4HttpClient.post`.
- **Complexity / risk.** S / L.

### G-06 Role authority split (P0)

- **Current.**
  - `capEnforcer.js:62-80`: the production and test default is `mapped` (roles from XSUAA). Only development uses `database`.
  - The lifecycle block (SAP lock or expiry) applies only if `PrincipalIdentityMap` resolves the principal (`capEnforcer.js:643-666`).
  - `docs/architecture/ARCHITECTURE.md:105` says "Roles are derived from SAP".
- **Weakness.** It contradicts the confirmed decision "Authority: central application database". The database catalogue, assignments, validity and approvals do not govern production roles.
- **Consequence.**
  - Two places to administer roles.
  - A user locked in SAP may keep app access when no mapping row exists.
  - Approvals governed by four-eyes do not take effect in production.
- **Change.**
  - Cut production over to `database`.
  - Every principal must resolve through the identity mapping (fail closed).
  - Retire `mapped` and `hybrid` after the cutover window.
- **Complexity / risk.** M / H: a lockout risk. Mitigate with a `hybrid` shadow run and a comparison report before the switch.

### G-07 No common SAP write executor (P1)

- **Current.** The implementations listed in [current state §4](ARCHITECTURE_CURRENT_STATE.md#4-transaction-architecture). Each has its own status codes, read-back rules and idempotency (only `NotificationAudit`, `srv/pm/maintenance-notification/service.js:60-165`).
- **Consequence.** Every new write re-implements commit, timeout and read-back, and some get it wrong (G-04, G-05). Uncertain outcomes are handled differently per screen.
- **Change.** One `SapTransactionExecutor` plus a `TransactionAttempt` table generalizing `NotificationAudit`. See [SAP_INTEGRATION_TARGET_ARCHITECTURE.md](SAP_INTEGRATION_TARGET_ARCHITECTURE.md) §6.
- **Complexity / risk.** L / M. Migrated one flow at a time behind the existing CAP actions.

### G-08 No client factory; registry drift (P1)

- **Current.**
  - About 25 `new RfcClient()` / `new S4HttpClient()` sites.
  - `MaintenanceOrderAdapter` builds a client per call.
  - `sapServiceRegistry.js:274-280` lists no RFC functions for `MaintenanceOrderService`, although the adapter calls `BAPI_ALM_ORDER_MAINTAIN` and `BAPI_DOCUMENT_*`.
- **Consequence.**
  - Concurrency limits and pools are not global (INFERRED).
  - The entitlement / readiness check (`sapCapabilityMatrix.js`) reports the wrong SAP needs.
- **Change.** `S4ClientFactory` (one `RfcClient` and one `S4HttpClient` per process). The registry becomes the declared contract each adapter uses, with a unit test asserting that declared equals called.
- **Complexity / risk.** M / L.

### G-09 Four-eyes approval not atomic (P1)

- **Current.**
  - `changeApproval.js:98-110` runs the executor, then `UPDATE … where status='PENDING_APPROVAL'`.
  - The two statements are not in one transaction, and the update result is not checked.
  - `AuthorizationChangeRequest` has no expiry (`db/auth/authorization-schema.cds:103-122`).
- **Consequence.** Two concurrent approvals can both apply the change. Stale requests can be approved months later.
- **Change.** Claim the request (`UPDATE … PENDING → APPLYING`, checking the affected row count), apply it and audit it, all in one transaction. Add `expiresAt`.
- **Complexity / risk.** S / L.

### G-10 Identity mapping bypasses four-eyes (P1)

- **Current.** `reconcilePrincipalIdentity` / `revokePrincipalIdentity` (`authorization-service.js:83-201`) require SecurityAdmin but do not call `executeWithSodAndApproval`.
- **Consequence.** One SecurityAdmin can map their IdP subject to any SAP user (e.g. a firefighter ID) and act as that user, through G-02's target propagation.
- **Change.** Mapping changes become four-eyes governed changes. A self-mapping guard is added.
- **Complexity / risk.** S / L.

### G-11 Security audit best-effort (P1)

- **Current.**
  - `sodGuard.js:38-45` swallows audit write errors on denials and decisions.
  - `srv/admin/audit.js` logs SAP lock/unlock to the application log only.
- **Change.**
  - Every security-relevant decision is written in the same transaction as the change, or the action fails.
  - Denials are written via a durable queue table.
- **SAP alignment.** SAP Security Audit Log (SM20) still records the SAP side, and it is independent.
- **Complexity / risk.** S / L.

### G-12 Sync lease fails open (P1)

- **Current.**
  - `sapSyncScheduler.js:85-87`: `catch { return true; }`.
  - A manual `triggerSapSync` runs with `respectBackoff: false` and no lease.
- **Consequence.** Concurrent syncs after a database error. On a single host the impact is low. It becomes material with more than one instance or a manual trigger during a scheduled run.
- **Change.** Fail closed (`return false`). A manual trigger acquires the same lease.
- **Complexity / risk.** S / L.

### G-13 Deployment sprawl and hardening (P1)

- **Current.**
  - Files: `compose.yaml`, `docker-compose.yml`, `docker-compose.dev.yml`, `compose.sap-dev.yaml`; `Dockerfile`, `Dockerfile.dev`, `docker/cap/Dockerfile`, `docker/approuter/Dockerfile`, `app/router/Dockerfile`.
  - Two Docker guides: `docs/DOCKER.md`, `docs/deployment/docker.md`.
  - `app/router/Dockerfile:12-13` runs `npm ci` without a tracked lockfile.
  - No CSP (`server.js:108-125`). No SIGTERM handler.
  - `backup.sh` tars `.env` and certs unencrypted.
- **Change.** One production compose file, one CAP image and Caddy, as in [SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md](SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md).
- **Complexity / risk.** M / L.

### G-14 Supplier drawings stored locally (P1)

- **Current.**
  - `db/pm/supplier-drawing.cds:21` `contentBase64 LargeString not null`.
  - DMS fields exist (`:28-30`), and DMS BAPIs are integrated (`DmsDocumentAdapter.js`).
- **Weakness.** Conflicts with ADR-0002 data class 1 (business documents belong to SAP). It also grows the database and backups.
- **Change.** SAP DMS (or the SAP attachment service) is the master, and the local table keeps metadata and workflow state only. This is **BLOCKED** until it is confirmed that DMS stores the original file (content transfer via `BAPI_DOCUMENT_CREATE2` file parameters is Not verified).
- **Complexity / risk.** M / M (data migration of existing rows).

### G-15 BTP path half-provisioned (P1, decision)

- **Current.**
  - The NW RFC SDK buildpack is commented out (`mta.yaml:18-25`), so every RFC returns 503.
  - BTP RFC runs as the technical user (`RfcClient.js:203-212`).
  - AGENTS.md security rules still assume BTP Destination, Connectivity and XSUAA for deployed environments.
- **Change.** Record a decision (ADR-0005): self-hosted is the production target and BTP is frozen as unsupported.
- **Complexity / risk.** S / L.

### G-16 Integration channel policy not codified (P2)

- **Current.**
  - Writes use UI services: `MM_PUR_PO_MAINT_V2_SRV`, `LORD_ODATA_ORDER_SRV`.
  - Reads use `RFC_READ_TABLE` on business tables (VBAK, LIPS, KNVV, MATDOC, MAKT, …).
  - The searches build `LIKE '%…%'` from user input, with only quote escaping (`MaintenanceOrderAdapter.js:740-745`). The 72-character OPTIONS line limit is Not verified.
- **Change.** A written channel policy with an exception register ([SAP_INTEGRATION_TARGET_ARCHITECTURE.md](SAP_INTEGRATION_TARGET_ARCHITECTURE.md) §2–3). Migrate per Stage 4 R3-2 / R3-3.
- **Complexity / risk.** L / M.

### G-17 Observability (P2)

- **Current.**
  - `cds.context.id` appears only in log lines (`srv/common/logger.js:32-62`).
  - Format is `plain` (`package.json:220`).
  - No metrics; no correlation header sent to SAP.
- **Change.**
  - JSON logs.
  - The correlation ID is accepted or created at the edge, sent to SAP OData as `X-CorrelationID`, and stored on `TransactionAttempt`.
  - A Prometheus `/metrics` endpoint on the internal network.
- **SAP alignment.** SAP Gateway accepts a correlation header in its error log (Not verified on 2024 PCE).
- **Complexity / risk.** M / L.

### G-18 Hard-coded UI role lists (P2)

- **Current.** `AppShellNavigationManager.js:74-83`, `Dashboard.controller.js:140-141`, `App.view.xml:29`.
- **Change.** Use only the `auth>` model fed by `getPermissions()`.
- **Complexity / risk.** S / L.

### G-19 Domain boundary leaks (P2)

- **Current.**
  - `srv/dashboard/service.js` uses the MM `PurchaseOrderAdapter.getDashboardMetrics` across 11 services.
  - `srv/auth/sapRoleMapper.js:374-382` builds an `RfcClient` itself.
- **Change.**
  - Each module exposes a metrics port, and the dashboard composes them.
  - The role mapper uses an integration adapter.
- **Complexity / risk.** S / L.

### G-20 `$count` ignores row scope (P2)

- **Current.** `capEnforcer.js` (a `shortcut:` comment near `filterCapResultByScope`).
- **Change.** Push scope into the query, or reject `$count` on scoped entities.
- **Complexity / risk.** S / L.

### G-21 Documentation contradictions (P2)

- `ARCHITECTURE.md:105` says "Roles are derived from SAP", but production uses mapped XSUAA roles.
- `mta.yaml:166-168` says the HDI container holds monitoring only.
- `WORKSTATUS.md` Next Steps still says the database migration is "blocked", although ADR-0002 accepted the database as permanent.
- ADR-0001's "zero local persistence" is superseded by ADR-0002.
- There are two Docker guides.
- The Docker comment `docker-compose.yml:12-14` contradicts the volume.

**Change.** Reconcile through ADR-0011.

### G-22 RFC LUW timeout (P2)

- **Current.** `RfcClient.session` applies the same `S4_RFC_TIMEOUT_MS` (default 30 s) to the whole session (`RfcClient.js:414-430`). Multi-step BAPI chains such as notification create → save → commit → detail share it.
- **Change.** Separate the per-call and per-LUW timeouts. Classify a timeout after COMMIT was sent as UNCERTAIN (as today).
- **Complexity / risk.** S / M.

### G-23 Test architecture (P2)

- **Current.**
  - `test/unit/pm/dmsDocumentAdapter.test.js` mocked `withSession`, a method `RfcClient` does not have. The bug reached the branch (fixed in `e93f328a`).
  - No Docker build in CI.
  - Jest coverage excludes the UI.
- **Change.**
  - Shared typed test doubles generated from the real client (or contract tests asserting the mock's method set equals `RfcClient.prototype`).
  - A CI job that builds the production image and runs a container smoke test.
- **Complexity / risk.** M / L.

### Status updates

| Date | Gap | Update |
|---|---|---|
| 2026-12-11 15:08 IST | G-05 | Fixed, not committed: read-back failure → 502 `SALES_ORDER_CREATED_VERIFICATION_FAILED` with the order number; create POST now has the client timeout. No live SAP proof. |
| 2026-12-11 15:10 IST | G-03 | Partly fixed, not committed: MAKT/T001L/CSKT searches run as the signed-in SAP user. Still open: status-text and order-type customizing reads (connection user, `shortcut:`, M3); `SAP_ALL` connection user (SAP Basis, f24). |
| 2026-12-11 15:58 IST | G-08 | Partly fixed, not committed: one RFC concurrency limit per process (shared limiter in `RfcClient`). Still open: executable registry + contract test; factory decision. |
| 2026-12-11 16:04 IST | G-08 | Registry is now checked by `test/unit/integration/sapServiceRegistryContract.test.js` (adapter usage ⊆ CAP service entitlement); MaintenanceOrderService drift fixed. Not committed. Factory: recommended to skip until M2 shows a need. |
| 2026-12-11 16:15 IST | G-04 | PO create: atomic request-key claim (`TransactionAttempt`) + read-back via `C_PURCHASEORDER_FS_SRV`; uncertain outcomes block re-send. Not committed; no live SAP proof; key warn-only for one release; reconciler open (M2 step 3). |
| 2026-12-11 15:56 IST | G-13 | Unused `approuter` service removed from `docker-compose.yml` (user go). `compose.yaml`, `docker/cap/`, `docker/approuter/`, `app/router/` kept: dev stack / frozen BTP (ADR-0005). G-13 code items done; server setup open. |
| 2026-12-11 15:54 IST | G-13 | CI part, not committed: PR-gate job `docker-image` builds the self-hosted image and runs `tools/docker/smoke-selfhosted.sh`. Still open in G-13: retire the BTP-style Docker files (needs go). |
| 2026-12-11 15:51 IST | G-13 | CSP part, not committed: report-only CSP with `/csp-report` logging; enforce switch `CSP_ENFORCE`. |
| 2026-12-11 15:46 IST | G-13 | Partly fixed, not committed: `backup.sh` encrypts DB and config with age to an offline-held key; restore drill passed in a container. Still open: off-host copy (user chose local only), server setup. |
| 2026-12-11 15:33 IST | G-01 | M1c, not committed: `docker-compose.yml` and `Dockerfile` run `NODE_ENV=production` + `CDS_ENV=selfhosted`; container smoke-tested without SAP. Still open: real SAP login check; retire BTP-style Docker files; backup, CSP, SIGTERM, CI image build. |
| 2026-12-11 15:28 IST | G-01 | M1b part 1, not committed: lock / password-expiry monitors run as the connection user in production. Still open: session persistence decision, Docker/compose defaults (M1c). |
| 2026-12-11 15:24 IST | G-01 | Partly fixed, not committed (M1a): `selfhosted` CAP profile + `srv/common/runtimeMode.js`; production hardening on, custom SAP-session auth, SQLite. Still open: Docker/compose defaults (M1c), lock monitor system credentials and session persistence (M1b). |
| 2026-12-11 15:24 IST | G-06 | Partly fixed, not committed (M1a): selfhosted defaults to role source `database`. BTP keeps `mapped` (frozen, ADR-0005). |
| 2026-12-11 15:08 IST | G-04 | Partly fixed, not committed: PO draft POST now has the client timeout (shared `S4HttpClient._execute`). Still open: server idempotency, read-back, orphan drafts. |

### G-24 Hygiene (P3)

- The `package.json` `start` inline launcher.
- `_parseODataV2Date` and `_safeRollback` duplicated across adapters.
- Root files such as `SCAN_REPORT.md` and `SAP_SYSLOG_DISCOVERY.md` (moved `2026-12-17` to `docs/audits/SCAN_REPORT.md` and `docs/abap/SAP_SYSLOG_DISCOVERY.md`).

**Complexity / risk.** S / L.
