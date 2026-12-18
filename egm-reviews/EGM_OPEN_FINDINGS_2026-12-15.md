# EGM review 2026-12-15: open findings and upgrade roadmap

> **DO NOT DELETE, MOVE OR ARCHIVE THIS FILE until every finding below is `fixed`, `declined` or `accepted risk`** (repository owner, 2026-12-15).
> When a finding is closed, change its status and add the fixing commit. Never remove its row.

- **Reviewed commit:** `ae71a5f8`. Duplicate protection was tested again on `67e5c602`.
- **Method:** seven independent EGM reviewers; 116 raw findings merged into 26: 0 Critical, 8 High, 12 Medium, 6 Low.
- **Scope:** `egm-reviews/`, the documents reviewed there, the ADRs and the source they describe.
- **Evidence:** **Tested** = run in a temporary copy with SAP replaced by a stand-in. **Checked** = source read a second time during consolidation. **Reviewer (n)** = read by n reviewers, not repeated.
- **Status values:** `open`, `fixed`, `declined`, `accepted risk`. **Owner:** the repository owner for every row until someone else is named.

## Status

| Severity | Total | Open | Closed |
|---|---|---|---|
| Critical | 0 | 0 | 0 |
| High | 8 | 2 | 6 |
| Medium | 12 | 0 | 12 |
| Low | 6 | 0 | 6 |
| CI tests (T1) | 1 | 0 | 1 |
| Unproven points (N1-N6) | 6 | 2 | 4 |

## High

| ID | Document and section | Finding and evidence | Impact | Correction | Status | Fixing commit |
|---|---|---|---|---|---|---|
| H1 | `ARCHITECTURE.md` §4, §7; ADR-0002 class 2 | The write-attempt record is rolled back with the failed request, because `srv/common/transactionAttempt.js` and the notification service write with `db.run` inside the request transaction. After a lost SAP answer the row was gone, and the same key reached the SAP create call twice in all five flows: purchase order, sales order, delivery, PM order, PM notification. **Tested** | Duplicate SAP documents. Four screens block a resend after "NOT confirmed"; the PM notification screen does not | Commit the claim and the outcome in their own transactions, as `srv/admin/lockEventStore.js` does. Fix together with H2 (see "Order of work") | fixed | `b4d0c87d` |
| H2 | `goldfish_review_report.md`, D2 "fixed" | Outcomes are misclassified. Notification saved but not read back, or connection dropped during commit: stored as `FAILED`. Sales order without a number (`NO_DOCUMENT_NUMBER`): stored as `REJECTED`. PM order input errors: `UNCERTAIN`, because `$sanitize === false` is used as the signal; the PM order number is not recorded. **Checked** | A resend is allowed when SAP may hold the document, and simple input errors look like "may have been saved" | Treat every error after the SAP commit starts as not confirmed; classify on an explicit code, not on `$sanitize` | fixed | `b4d0c87d` |
| H3 | Not in any EGM document | `DmsDocumentAdapter.js` ignores the commit RETURN and starts a second create for any error outside its timeout list, also after the commit started. **Checked** | Duplicate drawing documents in SAP | Never retry after the commit starts; check the commit RETURN; keep the document number | fixed | `b4d0c87d` |
| H4 | `ARCHITECTURE.md` §6, §7 | The SAP connection user had `SAP_ALL` on 2026-12-08 (`docs/audits/f24-connection-user-minimum-role-2026-12-08.md`). **Re-checked 2026-12-17 (`N1`):** READ-ONLY `BAPI_USER_GET_DETAIL` on `sapserver` confirmed `S4_USERNAME` still holds `SAP_ALL` (103 profiles, 1,007 roles, `USTYP = A`). | Whoever gets the server's `.env` has full SAP access | **Part done (2026-12-17):** Risk and owner (`SAP Basis + Repository Owner`) added to `ARCHITECTURE.md` §7, and `f24-connection-user-minimum-role-2026-12-08.md` updated with all `allowSystemCredentials` paths. **Remaining:** SAP Basis removes `SAP_ALL` in SAP S/4HANA | open | |
| H5 | ADR-0002, backup | `backup.sh` writes to the server's own disk and deletes after 14 days; no off-server copy, owner, recovery target or failure alert is defined. **Checked** | One disk failure can lose the database and every backup | **Part done (2026-12-17 / 2026-12-18):** `age` installed on `sapserver`, `/opt/sap/backup-recipients.txt` configured (private key kept off-server on admin Mac), `backup.sh` updated for PostgreSQL 18 (`pg_dump -Fc`) and verified; owner (`Repository Owner + IT / Server Admin`), **RPO 24h / RTO 2h**, daily IT off-server copy, and `healthcheck.sh` backup-age check (`>26h`) + cron `MAILTO` alerting documented in `ADR-0002` and `docs/deployment/docker.md`; **restore drill PASS (`2026-12-18`)** on `db-2026-12-18-0200.dump.age` (`pg_restore --exit-on-error` → `369` `userrole` rows) and `config-2026-12-18-0200.tgz.age` (`.env`, `certs/`, `docker-compose.yml`, `Caddyfile`). **Remaining:** IT confirmation of off-server copy (`N5`) | open | |
| H6 | `ARCHITECTURE.md` §6.3; ADR-0002 "fails closed" | `capEnforcer.js` treats a dimension without scope rows as unrestricted, and `/$count` includes out-of-scope rows. **Checked** | A missing setup row shows all plants. SAP's own checks still apply to calls made as the user | Deny or report a scoped role without rows; document the rule per module. **Part done:** a role without any plant or warehouse row is refused and the rule is documented (`fd2483a0`); `/$count` now fails closed (`403`) on scope-restricted entities (`capEnforcer.js`, `sign-in-and-roles.md`) | fixed | `fd2483a0` + current |
| H7 | `ARCHITECTURE.md` §6.2; ADR-0005; `docs/runbooks/rollback-and-reconciliation.md` | Operating guides contradict the self-hosted decision: `sign-in-and-roles.md` and `sap-user-role-sync.md` say production is BTP; `docs/DOCKER.md` says to use `NODE_ENV=development`; the rollback runbook is for Cloud Foundry. **Checked** | Wrong steps in an incident, or an insecure setup | Correct or remove them (`test/unit/tools/dockerConfig.test.js` reads `docs/DOCKER.md`) | fixed | `fd2483a0` |
| H8 | `docs/label/zquar-4x6-same-label.md`, layout, barcode, rules | It describes a label the app does not print by default. The default "vertical" layout fits 10 characters at the minimum bar width (0.375 mm) at 203 dpi; 11 are refused. The document says long values are cut with "…"; the code refuses the label. **Checked**, widths calculated | Barcodes may scan poorly; one long storage unit stops the whole PDF | Rewrote `docs/label/zquar-4x6-same-label.md` from `ZquarLabelLayout.js` / `ZquarLabelRows.js` / `QuarantineLabels.controller.js` (`vertical` default, 14 fields, `AetherLogo`, no-truncation `labelTooFull` rule, 10-char barcode limit); READ-ONLY SAP `LTAP-NLENR` check (`143,174` rows) confirmed `maxLen = 10` (`0` >10 chars); physical 100% print on `203 dpi` stock + real barcode scanner test confirmed working by owner (`2026-12-18`) | fixed | current |

## Medium

| ID | Document and section | Finding and evidence | Impact | Correction | Status | Fixing commit |
|---|---|---|---|---|---|---|
| M1 | ADR-0002, retention | No rule for `UserLockNotification` (name, IP address), `UserPasswordNotification` (name) and `NotificationAudit` (creator). **Reviewer (3)** | Personal data kept without limit | Decide a period per table, then purge and test (1-year retention added to `ADR-0002`, enforced in `userRoleSync.js` full sync, tested in `userRoleSync.test.js`) | fixed | current |
| M2 | `ARCHITECTURE.md` §3, §4 | Supplier drawings stored in the database are not mentioned. **Reviewer (4)** | Backup size and privacy misjudged | Add them and link the ADR-0002 exception (added to `ARCHITECTURE.md` §3 and §4, plus all 5 `TransactionAttempt`/`NotificationAudit` create flows) | fixed | current |
| M3 | ADR-0002, drawings | No total limit, in the same database that controls access. **Reviewer (2)** | A full disk stops writes to the access tables | Disk alert and a size at which the decision is reviewed (80% disk alert + 1 GB `db.sqlite` review threshold documented in `ADR-0002`) | fixed | current |
| M4 | ADR-0002, class 3 | Old role and plant rows can keep access alive, not only block it. The HTTP fallback sync cannot see SAP locks (`lifecycleVerified: false`) but counts as successful. **Checked** in part | Removed access may continue | Widen the accepted risk; show the last lock-verified sync; alert on it (`ADR-0002` widened to cover stale `UserRole`/`UserScope`; `SapSyncState.lastLockVerifiedAt` tracks RFC lock-verified syncs, HTTP fallback logs warning + `LIFECYCLE_UNVERIFIED`, and `checkSapSync` alerts `LOCKS_UNVERIFIED`) | fixed | current |
| M5 | ADR-0002, user cleanup | Only an empty SAP user list stops the sync; a partial list is accepted. **Checked** | Many users could be locked out and their data cleared | Stop when the number of users drops sharply (`SHARP_USER_DROP_ABORTED` aborts full sync when >50% drop with ≥10 existing SAP users, documented in `ADR-0002`, tested in `userRoleSync.test.js`) | fixed | current |
| M6 | ADR-0002, write attempts | The reconciler named in `transactionAttempt.js` does not exist, and the one-year purge ignores the status. **Checked** | Unclear SAP documents are never followed up | Name an owner and a check; do not purge `PENDING` or `UNCERTAIN` (`purgeOlderThan` now filters `status IN ('CONFIRMED','REJECTED')`, `ADR-0002` names repository owner review, and `transactionAttempt.test.js` + `userRoleSync.test.js` verify `PENDING`/`UNCERTAIN` preservation) | fixed | current |
| M7 | `ARCHITECTURE.md` §6.1 | "No fallback to a technical user" has exceptions: PM status texts, order types, notification-type check, admin diagnostics. **Reviewer (3)** | Misleads an auditor | List the exceptions (listed in `ARCHITECTURE.md` §6.1: `TJ02T`/`TJ30T`, `T399X`, `TQ80`/`AUTHORITY_CHECK`, and `srv/common/health.js` diagnostics) | fixed | current |
| M8 | ADR-0005, safeguards | `APP_USER_ROLE_SOURCE=mapped` and `CAP_SCOPE_ROW_MODE=shadow` are not refused in production. **Checked** | One leftover setting weakens access control | Refuse them at startup in the self-hosted profile | fixed | `fd2483a0` |
| M9 | `goods-receipt-database-cleanup-plan.md`, step 1 | The "read-only" `sqlite3` command can create an empty file and answer "no such table". **Checked** | A false all-clear | Use the `mode=ro` command from `docs/deployment/sapserver-update-checklist.md` after checking that the file exists | fixed | `fd2483a0` |
| M10 | `goldfish_review_report.md` | Wrong finding IDs (docs 5-7), wrong counts (Doc 2, Doc 3), missing owners, open items missing from the closing list, stale line references. **Reviewer (3)** | Open work gets lost | Rebuild it around one open-items table (counts, `Doc 3 #9`, stale line ref `:145`, and link to `EGM_OPEN_FINDINGS_2026-12-15.md` as the single open-items table updated) | fixed | current |
| M11 | ADR-0002, ADR-0005, `AGENTS.md` | ADR-0002 relies on ADR-0008, which is still "Proposed"; `AGENTS.md` still requires BTP bindings for deployed systems. **Reviewer (4)** | People follow the wrong rule | Accept what is built; amend `AGENTS.md` (`ADR-0008` marked Accepted, `AGENTS.md` updated to `ADR-0005` self-hosted target) | fixed | current |
| M12 | `zquar-4x6-same-label.md`, row selection | Transfer order rows of another warehouse or plant are dropped without a warning (`QuarantineLabelDataReader.js`). **Checked** | "n of total" can look complete when it is not | Show a warning; document the filter (`LTAP_ROWS_FILTERED` emitted in `Warnings`, localized via `qlDataWarn_LTAP_ROWS_FILTERED`, documented in `zquar-4x6-same-label.md`, tested in `quarantineLabelAdapter.test.js`) | fixed | current |

## Low

| ID | Document and section | Finding and evidence | Impact | Correction | Status | Fixing commit |
|---|---|---|---|---|---|---|
| L1 | ADR-0005, line 27 | Says `LOCAL_AUTH_SECRET` is required; it is optional. **Checked** | Needless troubleshooting | "Optional; strength-checked when set" (updated in `ADR-0005-self-hosted-production-btp-frozen.md` line 27) | fixed | current |
| L2 | `ARCHITECTURE.md` §4; ADR-0002 | Says sign-in works without the database, but sign-in reads it. **Checked**, not run | Wrong assumption in an outage | Test, then correct (corrected in `ARCHITECTURE.md` §4 and `ADR-0002`: `AuthService` is exempt from `capEnforcer` pre-check, though `srv/auth-service.js` reads `SapUserDirectory` and `UserRole`) | fixed | current |
| L3 | `ARCHITECTURE.md` §7 | No decision on which SAP data may go to an AI provider. **Reviewer (1)** | A setting decides data protection | Owner decision (`ARCHITECTURE.md` §7 updated: `AI_SAP_MASK_PII=true` default, PII/credentials redacted, summary fields only) | fixed | current |
| L4 | Stage reports in `egm-reviews/` | A client number and some document numbers remain after redaction. **Reviewer (1)** | Unsafe to share as "clean" | Redact them (redacted `<SAP_CLIENT>` in `zquaran-fiori-implementation-plan/intermediate_zoom_out_report.md` and sample order/partner/material/ZIN numbers in `sap-inquiry-service-extension-spec/implementation_readiness_report.md`) | fixed | current |
| L5 | `goldfish_review_report.md`, LTAP row | Shows the missing year filter as open; the owner decided to leave it, as in the SAP report. **Reviewer (3)** | Someone may "fix" it | Mark as accepted risk (marked `accepted risk (year parity)` in `goldfish_review_report.md` lines 31 & 58) | fixed | current |
| L6 | Old plans and stage reports | Finished or superseded plans still look active. **Reviewer (1)** | Extra reading, confusion | Archive them; this file stays (moved `phase1-db-authority-migration-readiness.md` to `docs/archive/` with superseded banner; `sap-only-persistence-migration.md` & `egm-reviews/README.md` carry historical/superseded banners) | fixed | current |

## CI tests

| ID | Finding | Correction | Status | Fixing commit |
|---|---|---|---|---|
| T1 | CI on `ae71a5f8` failed: 4 tests in `createPurchaseOrderFlow.test.js`, `maintenanceOrderService.test.js` (2) and `permissionsMatchCds.test.js`. One shows a purchase order draft error that now wrongly says it "may have been saved" | Find the cause of each in the code; do not weaken the tests | fixed | `b4d0c87d` |

## Not proven

| ID | Question | Next step | Status |
|---|---|---|---|
| N1 | Does the connection user still hold `SAP_ALL`? | **Checked 2026-12-17 (READ-ONLY `BAPI_USER_GET_DETAIL` on `sapserver`):** YES — `hasSapAll: true`, `hasSapNew: false`, 103 profiles, 1,007 roles, `USTYP = A`. Handed off to SAP Basis in `f24-connection-user-minimum-role-2026-12-08.md` (tracked under `H4`) | closed |
| N2 | Can warehouse users read every table the labels need? | **Checked 2026-12-18 (READ-ONLY `RFC_READ_TABLE` on `TDDAT` + `AGR_1251`):** **NO** — of `71` SAP roles holding `L_LGNUM`, `68` lack `S_TABU_DIS`/`S_TABU_NAM` for some or all `12` label tables (`ZWM_WM_ALL` and `Z_WM_STOCK_ENGG` have `0` entries; only `ZSAP_ALL_DISPLAY`, `ZSAP_ALL`, `ZPP_OPERATOR_1110` cover all `12`). **Remaining:** SAP Basis to grant `S_TABU_NAM` (`ACTVT=03`, `TABLE = MSEG, MKPF, MATDOC, LTAP, LTAK, MAKT, LFA1, MCH1, QALS, INOB, AUSP, AFPO`) to warehouse label roles | open |
| N3 | Do the fixed SAP characteristic numbers match the production system? | **Checked 2026-12-18 (READ-ONLY `RFC_READ_TABLE` on `CABN`/`CABNT` via `saps4hana-backend`):** All 4 `ATINN` constants in `QuarantineLabelUtils.js:24` match (`0000000818`=`ZBATCH_MANUFACTURER`, `0000000828`=`ZBATCH_MANUFACTURER2`, `0000000820`=`ZBATCH_RETEST_DATE`, `9999999400`=`LOBM_VFDAT`). Re-verify if a separate production SAP client is used | closed |
| N4 | What does SAPSERVER run now? | **Checked & updated 2026-12-17:** updated `/opt/sap` from `44d76f83` to `62121d15` (`origin/v1-RoleRightFix`), removed `ENABLE_DEV_TOKEN_ISSUER=true` from `.env`, rebuilt `saps4hana-backend` (healthy, `/health/ready` `UP`, 3 new SQLite tables present), recreated `saps4hana-proxy` (`404` on `/health`), and configured `age` encrypted backups | closed |
| N5 | Does IT already copy the backups elsewhere? | Ask IT | open |
| N6 | Are storage units ever longer than 10 characters, and do printed labels scan? | **Verified 2026-12-18:** READ-ONLY `RFC_READ_TABLE` on `LTAP` confirmed `143,174/143,174` non-empty `NLENR` rows are `10` chars after `withoutLeadingZeros` (`maxLen: 10`, `over10: 0`); physical 100% print on `203 dpi` stock and real barcode scanner test confirmed working by owner (`2026-12-18`) | closed |

## Order of work

| Step | Work | Covers |
|---|---|---|
| 1. Before any deployment | The four CI tests and the duplicate protection, with tests for a lost SAP answer | T1, H1-H3 |
| 2. Before go-live | `SAP_ALL`, off-server backup, missing plant rows, production settings, the wrong guides, safe cleanup command | H4-H7, M8, M9, N1, N4, N5 |
| 3. Next | Label decision and scan test, sync safety, follow-up of unclear attempts | H8, M4-M6, M12, N2, N3, N6 |
| 4. Documents | `ARCHITECTURE.md`, ADRs, status report, archive old plans | M1-M3, M7, M10, M11, L1-L6 |

**Fix H1 and H2 together.** Each form keeps one key. Once the record survives a failure:

- a corrected form would be refused with 409 ("request key was already used"), because the payload changed;
- PM order input errors would be stored as `UNCERTAIN` and block the key.

Trial in the temporary copy: with a separate transaction in `transactionAttempt.js`, the record stayed `UNCERTAIN` and the SAP create call ran once for purchase order, sales order, delivery and PM order. The PM notification uses its own code and needs its own fix.

## Not covered

The live server, real SAP calls, label printing, and the write flows not named above.
