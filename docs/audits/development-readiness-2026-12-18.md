# Development readiness assessment — 2026-12-18

Read-only assessment of the SAP CAP + Fiori repository on branch `v1-RoleRightFix` (head `6493f19d`). No application code, configuration, database or SAP system was changed. No SAP call was made for this report.

**Evidence sources:** repository files (cited by path and line), one read-only `gh api` query of the GitHub environment and ruleset settings, `coverage/coverage-summary.json` (run 2026-12-18 12:23 IST), `docs/e2e-coverage-matrix.md`, `egm-reviews/EGM_OPEN_FINDINGS_2026-12-15.md`, and `WORKSTATUS.md`. Findings that rest on register entries were not re-checked live; this is stated per finding.

**Verdict:** the code-level controls are strong, but the application is not enterprise-ready until four gaps close:

- the SAP connection user still holds `SAP_ALL`;
- backups have no confirmed off-server copy;
- a push to `main` deploys to production with no human approval;
- lost SAP write answers are only resolvable by hand (now documented, option a), and duplicate protection is warn-only.

## Baseline

| Area | Value | Source |
|---|---|---|
| Backend | 198 JS files, 38,464 lines; 27 CDS files | `git ls-files` |
| S/4 integration layer | 68 files, 13,187 lines | `srv/integration/s4hana/` |
| UI5 app | 28 controllers, 28 views, 159 JS files, 34,324 lines | `app/fiori-app/webapp/` |
| Tests | 303 unit, 14 integration, 3 PostgreSQL, 30 Playwright E2E, 1 performance, 1 accessibility | `test/` |
| Coverage | statements 91.4, branches 78.5 (gate 78), functions 92.64, lines 93.26 | `coverage/coverage-summary.json`, `jest.config.js` |
| Browser E2E | 28 of 28 routes green | `docs/e2e-coverage-matrix.md` |
| SAP round trip | 5 green, 2 partial, 10 red, 11 N/A | `docs/e2e-coverage-matrix.md` |
| Findings register | High: 8 total, 2 open (H4, H5); Medium 12 and Low 6 all closed; unproven points N1–N6: 2 open | `egm-reviews/EGM_OPEN_FINDINGS_2026-12-15.md:14-21` |
| Branch | 33 commits ahead of `main`, 3 behind | `git rev-list` |

## Critical

### C1. The SAP connection user holds `SAP_ALL` (register H4, escalated)

- **Evidence:** a read-only `BAPI_USER_GET_DETAIL` on 2026-12-17 returned `hasSapAll: true`, 103 profiles and 1,007 roles (`EGM_OPEN_FINDINGS_2026-12-15.md`, N1). Not re-checked for this report.
- **Business impact:** the app has documented technical-user fallbacks (register M7: PM status texts, order types, notification-type check, admin diagnostics). An application defect or a server compromise therefore reaches full SAP authorization. The register rates this High; the escalation to Critical is this assessment's judgment (**INFERRED**).
- **Affected files:** `docs/audits/f24-connection-user-minimum-role-2026-12-08.md`.
- **Recommended solution:** SAP Basis traces the connection user with `STAUTHTRACE`/`SU53` in a non-production client, builds the minimum role, and removes `SAP_ALL`.
- **Validation:** repeat the read-only N1 check; then sign in and open one list page per module (read-only).

## High

### H-A. A push to `main` deploys to production without approval

- **Evidence:** `.github/workflows/ci.yml:393` runs the `deploy-sapserver` job on push to `main`. `gh api` returned no protection rules and no reviewers for the `sapserver-production` environment. The `MainBranch` ruleset requires 0 approving reviews.
- **Business impact:** every merge reaches production immediately. `AGENTS.md` requires approval before a deployment.
- **Recommended solution:** add a required reviewer (and optionally a wait timer) to the `sapserver-production` environment. This is a GitHub setting, not a code change.
- **Validation:** the next push to `main` shows the deploy job waiting for review.

### H-B. No off-server backup (register H5, N5)

- **Evidence:** `backup.sh` writes to the server's own disk and keeps 14 days. The PostgreSQL 18 restore drill passed, but no off-server copy, owner, recovery target or failure alert is confirmed (`WORKSTATUS.md` Next Steps, "EGM H5 / N5"). Not re-checked for this report.
- **Business impact:** one disk failure loses the database and its backups together.
- **Recommended solution:** IT confirms where `/opt/sap/backups/*.age` is copied, the owner, the recovery target and the alert.
- **Validation:** restore from the off-server copy on a test machine.

### H-C. Lost SAP answers cannot be resolved automatically, and duplicate protection is warn-only

*Corrected 2026-12-18 after code inspection; the first version recommended per-flow verifiers, which would not resolve these rows.*

- **Evidence:**
  - A lost or unconfirmed SAP answer is stored as `UNCERTAIN`, usually with `documentNumber: ''` (`srv/common/transactionAttempt.js:194`, `:203-206`).
  - `srv/common/transactionReconciler.js:34-35` skips every row without a document number, so per-flow verifiers keyed by document number would resolve only the rare row where SAP returned a number but the read-back failed.
  - `server.js:237` starts the reconciler without verifiers, and it is off by default (`TX_RECONCILER_ENABLED=false`, `.env.example:124`); the server's setting is UNKNOWN (its `.env` was not read).
  - `srv/common/transactionAttempt.js:51-53` defaults `IDEMPOTENCY_KEY_MODE` to `warn`; without a key, a write runs with no attempt row and no duplicate protection (`:186`). The four UI create flows send a key (`PurchaseOrderService.js:162` and equivalents).
  - The operator CLI `tools/reconcile-tx-attempts.js` existed but was not in the production image (`Dockerfile`) and was undocumented; only its happy path was tested (`test/unit/tools/operatorClis.test.js:51`).
- **Business impact:** after a lost SAP response, the key stays blocked and nobody is prompted to check SAP; a client write without a key has no duplicate protection.
- **Decision (owner, 2026-12-18): option (a), manual reconciliation.** Operators list unresolved rows, check SAP by hand, and resolve each row with written approval. Automatic discovery of the document in SAP needs a verified reference field per flow (an SAP contract change) and is **deferred**.
- **Implemented for option (a):** the CLI is in the backend image, validates its arguments (unknown flags, missing `--status`, missing `--doc` for `RECONCILED_FOUND`/`CONFIRMED`), exits 1 when a resolve changes nothing, and is covered by `test/unit/tools/reconcileTxAttempts.test.js` and the image smoke test. Procedure: `docs/runbooks/rollback-and-reconciliation.md` §6.7.
- **Still open:** switching `IDEMPOTENCY_KEY_MODE` to `enforce`. Of the five UI create paths, only the delivery created from the sales order screen sent no key (`SalesOrderDeliveryActions.js`); it now sends one (2026-12-18). Before `enforce`, a deployed release must show no `called without Idempotency-Key` warning in the server log. The misleading "still being processed" message for keys resolved as `RECONCILED_*` was corrected on 2026-12-21 (`claim()`, `srv/common/transactionAttempt.js`).
- **Validation:** unit tests and image smoke test (done); one supervised read-only listing on the server after deployment.

### H-D. Warehouse users lack SAP table access for labels (register N2)

- **Evidence:** of 71 SAP roles holding `L_LGNUM`, 68 lack `S_TABU_DIS`/`S_TABU_NAM` for some or all of the 12 label tables (read-only `RFC_READ_TABLE` on `TDDAT` and `AGR_1251`, 2026-12-18). Not re-checked for this report.
- **Business impact:** label screens fail for most warehouse users.
- **Recommended solution:** SAP Basis grants `S_TABU_NAM` (`ACTVT=03`) on the tables listed in `WORKSTATUS.md` Next Steps ("EGM N2"), or the equivalent `S_TABU_DIS` classes.
- **Validation:** one warehouse user opens a label (read-only).

### H-E. Most SAP write round trips are unproven

- **Evidence:**
  - 10 routes are red for the SAP round trip in `docs/e2e-coverage-matrix.md`.
  - Browser E2E signs in with CAP mocked users, which carry no SAP session, so every SAP read returns 401 (`WORKSTATUS.md` Next Steps, "E2E SAP sign-in", blocked by owner decision).
  - `test/e2e/runAllE2E.js:87` hard-codes a user that is not a development mocked user.
  - No sales inquiry type is proven to create from the app.
- **Business impact:** the UI is tested; the SAP business results are not.
- **Recommended solution:** provide a test SAP user with a real session for Tier A/B, then prove one write per flow with read-back.
- **Validation:** the matrix rows turn green with SAP document numbers as evidence.

## Medium

| ID | Finding | Evidence | Recommended solution | Validation |
|---|---|---|---|---|
| M-A | Sessions are held in memory: a restart signs every user out, and the app runs as one instance only | `srv/auth/sapSessionStore.js:90` (`new Map()`) | ADR: accept a single instance, or move sessions to PostgreSQL | restart test |
| M-B | **Narrowed (re-checked 2026-12-18).** The leak fix `80361ddd` is in the code the server runs (`62121d15`, deployed 2026-12-17; real-SAP comparison 48 → 3 open connections, `WORKSTATUS.md` 2026-12-15 10:17). Whether the server sets `S4_RFC_POOL_ENABLED=true` is UNKNOWN (its `.env` was not read) | `srv/integration/s4hana/RfcClient.js:125` | owner checks the server setting; enable the pool if off | open RFC connections stay flat over several SAP syncs on the server |
| M-C | **Closed (2026-12-21): `node-forge` 1.4.5 and `semver` 7.8.6 installed, unused allowlist entries removed, `npm audit --omit=dev` reports 0.** Before: downgraded to Low (re-checked 2026-12-18). `npm run scan:dependencies` passes with 0 high findings allowlisted (root and Fiori app); `npm audit --omit=dev` reports 0 high and 2 moderate (`node-forge`, `semver`, fixes available). The 14 high entries in the allowlist (expiring 2027-01-24) are no longer used | `tools/dependency-audit-allowlist.json:4-17`; `tools/scan-dependencies.js:83` | remove the unused entries; apply the moderate fixes in the lockfile | `npm run scan:dependencies` passes; Jest and image smoke test |
| M-D | **Closed — finding was stale (corrected 2026-12-18).** A failed SAP GOS attachment already returns `orderAttached: false`, and the UI shows a warning instead of success | `srv/pm/maintenance-order/service.js:226-271`; `MaintenanceOrderDetail.controller.js:667`; fixed in `bf2bbe62` | none | `test/unit/pm/maintenanceOrderDetailController.test.js:68`, `test/integration/maintenanceOrderService.test.js:134` |
| M-E | **Partly done (2026-12-18).** Error-path tests added for the four named files; branch coverage `authorization-service.js` 51.2→79.1%, `MaintenanceNotificationAdapter.js` 48.3→75.8%, `SapAuthorizationReader.js` 64.2→76.5%, `DmsDocumentAdapter.js` 64.7→84.1%; global branches 78.5→79.6%. Second pass: `lockEventStore.js` 59.6→83.8%, `sapSyncScheduler.js` 63.6→77.8%, `ODataDiagnostics.js` 63.0→90.8%; global branches 79.97%. Third pass: `CustomerReturnValueHelp.js` 51.3→100%, `salesInquiryCatalogReader.js` 52.4→88.3%, `salesInquiryCustomerDefaults.js` 57.1→94.9%; global branches 81.01%. All files named in this finding are now ≥ 75.8%; **closed** for the named files. | `test/unit/auth/authorization/authorizationServiceIdentity.test.js`, `test/unit/pm/dmsDocumentAdapterErrors.test.js`, `test/unit/pm/maintenance-notification/adapterErrorPaths.test.js`, `test/unit/integration/sapAuthorizationReaderEdges.test.js`, `test/unit/admin/lockEventStoreQueue.test.js`, `test/unit/auth/authorization/sapSyncSchedulerGuards.test.js`, `test/unit/common/odataDiagnosticsStages.test.js`, `test/unit/sd/customerReturnValueHelpEdges.test.js`, `test/unit/sales-inquiry/salesInquiryCatalogReaderEdges.test.js`, `test/unit/sales-inquiry/salesInquiryCustomerDefaultsEdges.test.js` | same approach for the remaining files; do not lower the gates | `npx jest --coverage` with the repo thresholds |
| M-F | Three files exceed 1,000 lines | `srv/authorization/userRoleSync.js` 1,827; `srv/auth/authorization/capEnforcer.js` 1,283; `MaintenanceOrderAdapter.js` 1,143 | split behind the existing interfaces, with tests before and after | unchanged tests pass |
| M-G | **Narrowed (re-checked 2026-12-18).** Per-role scope (F4) is implemented and tested (`test/unit/auth/authorization/perRoleScope.test.js`, 2026-12-09), and self-hosted production starts only with `APP_USER_ROLE_SOURCE=database`. Still open: target-identified XSUAA/PFCG assignment evidence for the BTP path (frozen, ADR-0005) | `WORKSTATUS.md` Next Steps, Phases 3–4 | only if BTP is revived | shadow counts, then enforcement |
| M-H | **Closed — finding was stale (corrected 2026-12-18).** `sapserver` completed its PostgreSQL 18 cutover on 2026-12-17 (all 22 non-empty tables copied and verified), and the PostgreSQL 18 restore drill passed | `WORKSTATUS.md` entries 2026-12-17 13:25 and EGM H5/N5 | none | — |

## Low

- `WORKSTATUS.md` "Current Status" is 188 KB and Next Steps holds about 100 items, many stale. Move closed items to `docs/archive/`.
- `AGENTS.md` is 23,439 bytes, 499 bytes below the observed Antigravity cut-off.
- PR #32 must be updated from `development`: the ruleset requires an up-to-date branch.

## Controls verified as working

- The production startup guard refuses `ENABLE_DEV_TOKEN_ISSUER=true` (`srv/common/productionGuard.js:66`). Self-hosted production starts only with `APP_USER_ROLE_SOURCE=database` (`srv/auth/authorization/capEnforcer.js:65`, register M8).
- Row scope fails closed, and `/$count` excludes rows outside the user's scope (register H6, fixed).
- The user sync stops on a partial SAP user list (register M5, fixed).
- The schema deployment stops on a change that would lose data (`srv/common/databaseDeploy.js`, `test/postgres/databaseDeploy.test.js`).
- CI requires "Build, Test & Validate" and "Browser E2E, SAP-free suites (PR gate)" with the strict status-check policy. Secret scan, the dependency gate and per-directory coverage gates also run.
- Caveman and RTK are used as intended. Since the RTK hook was removed, 35 `rtk` commands ran and none touched SAP, deployment, a database or secrets. Failure details are recoverable with `rtk recall` or `rtk err`. No agent has an auto-approve RTK hook.

## Remediation roadmap

1. **Phase 0, before the next production deployment (owner, SAP Basis, IT):** add a required reviewer to `sapserver-production` (H-A); remove `SAP_ALL` (C1); set up the off-server backup copy (H-B); update PR #32 from `development`.
2. **Phase 1, SAP write reliability:** manual reconciliation of unresolved writes (H-C, option a, done in code; server listing pending), then switch idempotency to `enforce` once every client sends a key (H-C). Prove one write per flow with read-back, each with the owner's written "go" (H-E).
3. **Phase 2, access:** grant warehouse table access (H-D). Per-role scope F4 is done; RBAC Phase 3 evidence only if BTP is revived (M-G).
4. **Phase 3, operations and scale:** decide on the session store (M-A); check the server's RFC pool setting (M-B); take a baseline load test with `test/performance/`.
5. **Phase 4, maintainability:** raise branch coverage on the weak files (M-E); split the large files (M-F); archive old `WORKSTATUS.md` history.

## Limitations

- Not run for this report: `npm audit`, the performance test, the E2E suites and the UI5 lint. No live SAP call was made.
- The adapters were read selectively, not line by line; business-logic defects below that level are not covered.
- C1, H-B and H-D rest on register entries from 2026-12-17 and 2026-12-18, not on fresh checks.
