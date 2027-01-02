# WORKSTATUS

Single source of truth for work history, current status, validation, unresolved issues and next steps (see `AGENTS.md`).

## Older entries

Entries that are not in this file any more are in Git history (last commit with the archive volumes: `a6f7e8c6`, folder `docs/archive/`). When this file grows past about 2,000 lines, delete the oldest log entries in a commit of their own; do not create archive files.

## Current Status

- **Live `ea6f839d` production closure & read-only PostgreSQL / PFCG audit (`2027-01-02 15:10 IST`) — PASS (live deployed in `backend-2`; zero writes; optional Basis/governance follow-ups only):** `b48290f1` (`design-1-4`) + `54c260ae` (`passwordRestart`/`httpRestart` CI shard 7/8 timeout fix) merged via PR #185 (`422b5425`, CI `53278375870`) and PR #186 (`ea6f839d`, CI `53278855672`, CodeQL `53278850559`), deployed via `main` push CI `53278886275` (`09:34:20Z`, previous `1d7a782e`) + CodeQL `53278885475` (**success**). Live read-only checks (`0` unexpected console/HTTP errors): `/version` = `ea6f839d7b3566a73da84c51caafcdcee46867ea`, `getPermissions()` `15/15` `exact: true`, `getRouteAccess()` `30` entries (`open: true` only on `login`/`default`/`dashboard`; `ordersDueForDelivery` under `section: "le"`), `#/dashboard/le` (`1340`), `#/dashboard/sd` (`tileSDOrdersDueForDelivery` removed), `#/dashboard/sap-logs` (`200`, `208` SM21 rows), `GET /odata/v4/authorization/SapSyncStates` → `403` SoD. Remote read-only PostgreSQL audit confirmed `design-1-4` populated by `rfc_full` (`lastfullsyncstatus = 'ok'`, `lastverifiedfullsyncokat = 2027-01-02 09:38:10.663`), `__INTERNAL_AUTHZ_CACHE_VERSION__` present, `sapuserdirectory: 284`, `userrole: 369` (`330` active / `39` revoked), `userscope: 3,225`, `sapsyncrun: 17,181`, `MaintenanceApprover` seed intact (`1/1/1`), `71` active users with `0` roles (now cleanly see `dashboardNoModulesStrip`), and `0` users holding `SecurityAdmin`/`SecurityAuditor`/`BusinessAdmin`/`MaintenanceApprover`. Recorded SAP Basis PFCG review items (`Z_SALES_GROUP_L1`/`L2`/`L3`, `Z_F0859`, `ZAETHER_SALE_PROCESS`, PP/MM roles holding `LT10`/`LT01`). Details in the Changes Log.

- **`design-1-4` `SapSyncState` verified full-sync tracking (`2027-01-02 14:50 IST`) — PASS (committed `b48290f1`, merged PR #185/#186, deployed as `ea6f839d`; see live closure entry above):** added additive columns `lastFullSyncStatus : String(20) default ''` and `lastVerifiedFullSyncOkAt : Timestamp` to `SapSyncState` (`db/auth/authorization-schema.cds`, `test/integration/deployedSchema.json`). `userRoleSync.js` sets `'ok'` + `nowIso` only on verified full RFC snapshots (preserving both across HTTP fallback and targeted delta runs) and sets `'error'` on failed full snapshots. `capEnforcer._shouldSuppressStaleSapRoles()` now checks `lastFullSyncStatus === 'ok' && lastVerifiedFullSyncOkAt > session.createdAt` (eliminates HTTP-degraded oscillation and re-suppresses on failed full sync). Backward-compatible with `1d7a782e` (no dropped/renamed/resized columns; rollback needs no DB downgrade). Verified: `cds compile`, `npm run lint`, `git diff --check`, `retainedTables.test.js` (`4/4`, `4.916 s`), unit-only coverage (**439/439, 5,843 passed, 13 skipped, `33.307 s`; lines `98.15%`, stmts `96.61%`, branches `85.14%`, funcs `95.64%`**), and full `npm run test:coverage` (**499/499, 6,527 passed, 13 skipped, `86.268 s`; lines `98.64%`, stmts `97.34%`, branches `86.33%`, funcs `98.23%`**). Details in the Changes Log.

- **Live post-deployment verification on `sapserver` (`1d7a782e5473-20270102143850`, `2027-01-02 14:45 IST`) — LIVE VERIFIED for `MaintenanceUser` & multi-role `Admin` (`PARTIAL` overall pending remote DB all-user SQL audit & optional `WarehouseClerk`/`SecurityAdmin`/`NONE` live checks):** EGM Round 1 hotfix (`477d6a3f`) merged via PR #183 (`4c5b73e2`, CI `53274345501`) and PR #184 (`1d7a782e`, CI `53276158605`, CodeQL `53276154131`), deployed via `main` push CI `53276213006` + CodeQL `53276212432` to `backend` (`09:10:01Z`, previous `5390457f`). Local tracking refs refreshed (`git fetch origin`). Live read-only browser proof (`0` console errors/warnings, `0` HTTP errors `>= 400`, zero writes): `/version` = `1d7a782e5473067cc2b13f8ae53fc465aafdeb66`, `getPermissions()` (`15/15` `exact: true`), `getRouteAccess()` (`30` entries; `open: true` only on `login`/`default`/`dashboard`; `ordersDueForDelivery` under `section: "le"`), `MIHIR` (`MaintenanceUser`: PM-only sidebar + `58,338` orders / `53,613` notifs, disabled Create SO tile hidden), and `KHUSHAL` (`Admin` + `PurchasingManager` + `SalesManager` + `SapLogsReader` + `Viewer`: all business panels + `sideNavLE` + `User Master` `284/284` + `SAP Logs`, `role-rights` hidden and `#/admin/role-rights` redirected to `#/dashboard`). Details in the Changes Log.

- **EGM Round 1 authz hotfix (`design-1-1`, `design-1-2`, `design-1-3`, `design-1-5`, `2027-01-02 14:17 IST`) — PARTIAL (committed `477d6a3f`, merged PR #183/#184, deployed as `1d7a782e`; see live proof entry above):** fixed all 3 confirmed code Blockers plus 1 Major caught by Round 1 `/egm-review-loop` Goldfish review of `13b6a31d`: (1) `design-1-1` UI fail-open on `getRouteAccess()` empty `roles: []` (added `open : Boolean` in `srv/auth-service.cds`, `srv/auth/permissions.js`, `AuthUserHelper.js`); (2) `design-1-2` UI fail-open on `AuthUserHelper.can()` with `exact: true, roles: []` (now requires `aRoles.length > 0 && hasAnyRole(...)`); (3) `design-1-3` `SAP_SYNC` suppression bypassed inside `capEnforcer._resolveCallerRoles()` on the 11 `@requires: 'authenticated-user'` services & `readableResources()` (extracted shared `_shouldSuppressStaleSapRoles()`, wired `options` into `readers.readUserRoles` and `AuthorizationEngine`); (4) `design-1-5` unauthenticated `AuthService` DB amplification (added `250 ms` per-cache throttle on `AuthorizationPolicy` shared version checks in `srv/auth/permissions.js`, bypassed on `bumpVersion()`). Refreshed `srv/auth/permissions.js` SHA-256 (`1526fc5b... → 3eb4fc62...`). Verified: `cds compile`, `npm run lint`, `ui5lint` (0 findings), `ui5 build --all` (`1.27 s`), `scan:secrets` (`0/1265` pre-`WORKSTATUS.md` edit; re-run post-edit), `git diff --check`, unit-only coverage (**439/439, 5,843 passed, 13 skipped, `34.931 s`; lines `98.15%`, stmts `96.61%`, branches `85.14%`, funcs `95.64%`**), full `npm run test:coverage` (**499/499, 6,527 passed, 13 skipped, `84.479 s`; lines `98.64%`, stmts `97.34%`, branches `86.31%`, funcs `98.23%`**), and `npm run test:e2e:sap-free` (**17/17 PASS, `2m50s`**). Remote PostgreSQL all-user audit and live visual check remain **NOT VERIFIED**. Details in the Changes Log.

- **System-wide Fiori module access & authorization root-cause fix (`D1–D12`, `2027-01-02 13:53 IST`) — PARTIAL (committed `13b6a31d`, merged PR #181/#182, deployed as `5390457f` in `backend-2`; Round 1 EGM hotfix above pending commit/deploy; live remote server DB rows NOT VERIFIED):** fixed all 12 confirmed authorization/visibility defects across frontend, backend, role-rights governance, and sync recovery without user-specific hardcoding, blanket grants, or SAP writes. Established DB-aware `effectiveActionRoles()` / `effectiveRouteAccess()` in `srv/auth/permissions.js` (with virtual `sectionUserMaster` / `sectionSapLogs`, `expandImpliedReaders()`, fail-closed DB errors, and `exact` flag suppressing implicit `Admin` fallback on revoked DB grants); separated `ordersDueForDelivery` into its own `le` section (`sideNavLE`, `sectionLE`, `tileLEOrdersDueForDelivery`); gated Overview panels/create tiles/MM Create PO button and added PM & Admin Overview panels plus `dashboardNoModulesStrip`; replaced hardcoded `hasAnyRole` admin navigation checks with `auth>/section/*`; allowed `capEnforcer.js` to recover from transient `session.sapRoleLookupUnavailable` **only** after a newer verified `rfc_full` sync (`lastStatus === 'ok'`, `/^rfc_/i`, `lastFullSyncAt > session.createdAt`); added `withImpliedRoles` to `getRoleMatrix()` and `getPrincipalAssignments()`; aligned `externalRoleName` max length (`80 → 2000`), removed stale `CATALOGUE_EXTRA_ROLES`, added `MaintenanceApprover` to `ROLE_SAP_ENTITLEMENTS`, and awaited `loadPermissions()` in `AuthService.login()`. Refreshed 2 SHA-256 digests in `permissionsMatchCds.test.js` (old→new recorded in Changes Log). Verified: `cds compile srv/`, `npm run lint`, `ui5lint` (0 findings), `ui5 build --all` (`1.29 s`), `npm run scan:secrets` (`0/1,265` post-edit), unit-only coverage (**439/439, 5,841 passed, 13 skipped, `37.024 s`; lines `98.15%`, stmts `96.61%`, branches `85.12%`, funcs `95.64%`**), full `npm run test:coverage` (**499/499, 6,525 passed, 13 skipped, `75.743 s`; lines `98.64%`, stmts `97.33%`, branches `86.29%`, funcs `98.23%`**), and SAP-free E2E (**16/17** in parallel run + `Negative UI paths, part 1` re-run **PASS** after updating `B18` for `dashboard/sd: 6`, `dashboard/le: 1`). Remaining: owner approval to commit/deploy, re-verify live remote user/role rows via **Administration → Roles & Rights → Users** as `SecurityAdmin`, and run `verifyShellScreens.e2e.js` if desired. Details in the Changes Log.

- **CI `redisTls.test.js` Linux permission fix (`2027-01-02 12:59 IST`) — PARTIAL (local verified; not committed/pushed, GitHub CI re-run pending):** diagnosed `Jest shard 4/8` failure in run `53265900585` (commit `37ad5291`, plus prior runs `53264587336` and `53140340322` in `Jest shard 3/5`). All three failed exclusively on `test/postgres/redisTls.test.js` (`did not become ready within 10000 ms`): `fs.mkdtempSync()` creates `certDir` mode `0o700`, and `generateCerts()` chmodded the cert/key files `0o644` but omitted `fs.chmodSync(dir, 0o755)`, blocking container uid `999` / `--cap-drop ALL` on Linux `ubuntu-24.04`. Meanwhile, in run `53265900585`, 7/8 Jest shards passed (`57s`–`110s`), all 5/5 E2E groups passed (`73s`–`191s`), `UI5 Lint & Build`, `Static checks`, and `Self-hosted image build and smoke test` passed. Fixed `test/postgres/redisTls.test.js` (`fs.chmodSync(dir, 0o755)`). Verified locally: `npx jest test/postgres/redisTls.test.js --verbose=false` (`1/1`, `3/3`, `5.452 s`), `npm run lint`, `git diff --check`, and `npm run scan:secrets`. Details in the Changes Log.

- **Increased testing workers & CI shards (`2027-01-02 12:53 IST`) — PARTIAL (local verified; not committed/pushed, GitHub CI run pending):** raised local Jest scripts (`test`, `test:integration`, `test:coverage`, `test:a11y`, `test:monitoring`) in `package.json` to `--maxWorkers=8` (leaving `test:unit` default and `test:performance` `--runInBand`), raised default `E2E_WORKERS` in `test/e2e/runAllE2E.js` from `4` to `8` (serial timing suite and `runSapRoundTrips.js` unchanged), pinned `--maxWorkers=4` in `.github/workflows/ci.yml` `jest-shard`, expanded `jest-shard` matrix `5 -> 8`, and split `e2e-shard` `other` into `admin-shell`, `wm-labels`, and `pm-actions` (`3 -> 5` groups). Added `--maxWorkers=4 ` assertion in `test/unit/tools/e2eRunner.test.js` and updated `docs/sap-test-classification.md`, `docs/e2e-coverage-matrix.md`, and `docs/deployment/docker.md`. Verified locally: `npm run lint`, `npm run scan:secrets` (`0/1,264`), governance Jest (`6/6`, `88/88`), `test:integration` (`45/45`, `606`, `28.947 s`), `test:a11y` (`1/1`, `4`, `0.097 s`), `test:monitoring` (`2/2`, `17`, `3.097 s`), `npm run test:coverage` (`498/498`, `6,501 passed, 13 skipped, 82.527 s`; lines `98.64%`, stmts `97.35%`, branches `86.31%`, funcs `98.21%`), unit-only coverage (`438/438`, `5,817 passed, 13 skipped, 36.902 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.60%`), `npm test` (`499/499`, `6,504 passed, 13 skipped, 64.226 s`), and `npm run test:e2e:sap-free` (`17/17 PASS`, `2m52s` at 8 workers). Details in the Changes Log.

- **User Master & PFCG role-mapping a11y fixes (`2027-01-02 12:35 IST`) — PASS locally for changed UI5 files (no commit/push/deploy; live SAP write BAPI remains gated):** fixed `InvisibleMessage` announcements in `AdminUserRoleSection.js` (`Polite` on assign/edit/revoke success & catalog count via `adminRoleCatalogCountAnnouncement`, `Assertive` on inline validation, catalog load error, `409` conflict, and mutation failures), dynamic `required` binding on `roleDialogInput` in edit mode (`AssignUserRoleDialog.fragment.xml`), scoped `.pfcgRoleInput` CSS raising compact value-help icon hit height `16→26px` (`style.css`), `Profiles` `H4` `<Title>` header (`UserDetailPane.fragment.xml`), and pre-existing `adminUserSearchField` `ariaLabelledBy` (`Dashboard.view.xml`, clearing `labelFor` warning). Verified `Escape` restores focus to `Edit validity dates` at `600ms`. Reverted experimental `<HBox>` wrappers inside `UserDetailPane` `f:FormElement` after Chrome caught `ColumnLayout` rejecting non-`IFormContent`; the 5 remaining `FormLabelForMatchesNonExistingIdError` entries (`__status3`–`__status7`) are upstream UI5 `ObjectStatus`-in-`FormElement` behavior. Verified: `npm run lint`, `ui5lint` (0 findings), `ui5 build --all` (`1.16 s`), targeted Jest (`4/4`, `59/59`), unit-only coverage (**438/438, 5,817 passed, 13 skipped, `35.301 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.60%`**), Playwright `verifyUserRoleMapping` (**7/7 PASS, 0 errors**), and live Chrome CDP re-audit. Details in the Changes Log.

- **Standalone `verifyShellScreens.e2e.js` auth preflight & root-cause check (`2027-01-02 12:27 IST`) — PARTIAL locally (no commit/push/deploy; live `verifyShellScreens` run against `localhost:4004` still requires an `npm start` server with `testUsers` `CDS_CONFIG` and matching `LOCAL_DEV_PASSWORD`):** diagnosed two causes behind standalone `node test/e2e/shell/verifyShellScreens.e2e.js` failures: (1) missing auth preflight hit live-auth `localhost:4004` directly, turning `401` into `basicAuthThrottle` `429` (15-min lockout) across all 9 sub-suites; (2) `npm run watch` (`cds watch`) injects `http://[::1]:35729/livereload.js?snipver=1` into `Accept: text/html` responses, triggering `POST /csp-report (x2)` blocked by fail-closed `writeGuard.js` (`ERR_BLOCKED_BY_CLIENT.Inspector`). Extracted `checkAuthPreflight` into `test/e2e/support/basicAuth.js`, reused it in `test/e2e/runAllE2E.js` (removing unused `basicAuth` import), invoked it in `test/e2e/shell/verifyShellScreens.e2e.js` standalone entrypoint, and updated `test/unit/tools/e2eAuthPreflight.test.js`. Kept `writeGuard.js` fail-closed and CSP policy strict. Also confirmed `npm run test:e2e:sap-free` **17/17 PASS** on Node `v22.24.0` after reinstalling Playwright Chromium `1200`. Verified: standalone `verifyShellScreens.e2e.js` now exits `1` in `<1s` with actionable guidance instead of tripping `429`; targeted Jest (`4/4`, `73/73`), `eslint .` (`0` errors, `0` warnings), `git diff --check`, unit-only coverage (**438/438, 5,816 passed, 13 skipped, `31.291 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.6%`**), and full `npm run test:coverage` (**498/498, 6,500 passed, 13 skipped, `109.108 s`; lines `98.64%`, stmts `97.35%`, branches `86.31%`, funcs `98.21%`**). Details in the Changes Log.

- **SAP PFCG user-role mapping in custom Fiori app (`2027-01-02 12:10 IST`) — PARTIAL locally (no commit/push/deploy; live SAP write BAPI NOT executed — pending least-privilege RFC auth verification & explicit per-call written "go"):** adversarial review pass on top of `12:03 IST` found and fixed 5 additional defects: (1) `AdminUserRoleSection.js` `_loadAvailableRoles` split shared `_iRoleCatalogSeq` per target property so a debounced typeahead suggest no longer leaves `/roleCatalogBusy` stuck `true` on value help; (2) `AdminUserRoleSection.js` `_submitAssignRole`/`_submitRevokeRole` now catch transient post-write `getUserDetail` failures and apply the mutation's verified read-back fallback (`res.roles`, `res.roleCount`, `res.rolesVersion`), closing the assign dialog cleanly instead of falsely reporting a committed SAP write as failed; (3) `AdminUserFormatters.js` `formatAdminRoleSource` now labels unknown non-empty `orgFlag` values as `Indirect ({0})` (added `adminRoleSourceIndirect` to both i18n bundles) instead of contradicting disabled buttons with `"Direct"`; (4) `AdminUserRoleSection.js` added `protectedReason` (`self`/`connection`) guards to open/edit/revoke handlers, cleared `_iRoleSuggestTimer` on close, and added `_bRoleConfirmOpen` to prevent stacked confirmation dialogs; (5) `UserRoleCoordinator.js` normalized `roleName` case in `buildNextRowsForAssign`/`buildNextRowsForRevoke`/`applyRoleChange` and extended `verifyUnrelatedDirectRolesPreserved` to also reject unexpected extra/duplicate unrelated direct rows while tolerating newly derived indirect rows (`ORG_FLAG` non-empty). Updated `userRoleCoordinator.test.js` (`384`L) and `adminUserRoleUi.test.js` (`277`L) — all admin unit tests `<= 500`L. Re-verified: `cds compile srv/`, `npm run lint`, `ui5lint`, `ui5 build --all` (`1.19 s`), targeted Jest (`13/13`, `231/231`), Playwright `verifyUserRoleMapping` (`7/7 PASS`, 0 errors against `startIsolatedServer()` with runtime Chrome `executablePath` because default Playwright `chromium-1200` binary is absent locally), unit-only coverage (**438/438 suites, 5,815 passed, 13 skipped, `33.994 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.60%`**), and full `npm run test:coverage` (**498/498 suites, 6,499 passed, 13 skipped, `104.964 s`; lines `98.64%`, stmts `97.35%`, branches `86.31%`, funcs `98.21%`**). Live Tier C write round trip remains pending. Details in the Changes Log.
- **SAP PFCG user-role mapping in custom Fiori app (`2027-01-02 12:03 IST`) — PARTIAL locally (no commit/push/deploy; live SAP write BAPI NOT executed — pending least-privilege RFC auth verification & explicit per-call written "go"):** closed all 5 independent-review gaps on top of the `11:54 IST` implementation: (1) `UserRoleCoordinator.js` `verifyUnrelatedDirectRolesPreserved` upgraded to multiset count check on `AGR_NAME|FROM_DAT|TO_DAT|ORG_FLAG` protecting unrelated direct validity dates, all indirect rows (`C`/`X`/`E`), duplicate indirect counts, and sibling indirect rows sharing `AGR_NAME` with the target direct role; (2) `AdminUserRoleHandler.js` `executeRoleMutation` now fails fast (`500`) via `getAuditDb(req)` BEFORE calling SAP `run()` when audit DB is unavailable, while keeping post-write durable `AuthorizationAuditLog` persistence (`required: true`, `eventType: 'sap_pfcg_role_change'`); (3) `AssignUserRoleDialog.fragment.xml` `initialFocus` fallback switched to `roleDialogValidFrom` and `AdminUserRoleSection.js` sets `initialFocus` dynamically (`roleDialogInput` for `assign`, `roleDialogValidFrom` for `edit`); (4) added `verifyUserRoleMapping` in `test/e2e/shell/verifyShellScreens.e2e.js` (mocked/write-guard-on, 7/7 PASS in real headless Google Chrome via `startIsolatedServer()`, covering display/source/validity, indirect `C`/`X`/`E` guard, assign via value help + focus, edit validity + focus, revoke direct preserving sibling indirect, `409` stale `rolesVersion` refresh + retry, and duplicate-submit guard; **note:** default Playwright `chromium_headless_shell-1200` binary is incomplete locally so system Chrome `executablePath` was passed at runtime; Tier C live SAP write remains pending); (5) updated unit tests (`userRoleCoordinator.test.js` 360L, `adminUserRoleHandler.test.js` 270L, `adminUserRoleUi.test.js` 184L — all `<= 500`L) and `docs/e2e-coverage-matrix.md`. Unit-only coverage: **438/438 suites, 5,813 passed, 13 skipped (`34.521 s`); lines `98.15%`, stmts `96.62%`, branches `85.13%`, funcs `95.60%`**. Full `npm run test:coverage`: **498/498 suites, 6,497 passed, 13 skipped (`106.427 s`); lines `98.64%`, stmts `97.35%`, branches `86.33%`, funcs `98.21%`**. `cds compile srv/`, `npm run lint`, `ui5lint`, `ui5 build --all` (`1.18 s`), `scan:secrets` (`0/1,264`), and `git diff --check` **PASS**. Details in the Changes Log.
- **Maintenance Orders live testing & a11y audit/fixes (`2027-01-02 11:26 IST`) — PARTIAL locally (no commit/push/deploy; SAP password re-entry needed to finish live re-verification):** live Chrome DevTools + Lighthouse audit passed all functional flows (0 JS errors/warnings, 0/109 failed requests; `4000058676`..`4000058672` descending; `DD-MM-YYYY`; `Created By` name resolution, `__PLAN__` + `searchUsers` VH + typeahead; inverted/valid `Date From` / `Date To`; status chips sum `58,139+105+89+5=58,338`; modal focus trap & Escape). Fixed: `H2→H4` heading skip (`H3` in `MaintenanceOrders.view.xml`), `decorative="true"` state icons, `SearchField` `width="100%"` + `FlexItemData growFactor="1" baseSize="22rem"` + `.sapMSFF`, phone search height `42→44px` (`PASS` live), suggestion `additionalText` deduplication (`NMAHESH`), `Clear Filters` focus return to `pmMaintOrdersFilterBtn`, `InvisibleMessage` announcements, and `<meta name="description">` (Lighthouse SEO `80→100`). Re-run blocked by `401 x-sap-password: Required` after dev server auto-restart; user needs to re-enter SAP password in the browser to verify remaining live items (`H3` table title, `SearchField` width, `NMAHESH` dedup, `Clear Filters` focus). Out-of-scope findings recorded in Changes Log.
- **Maintenance Orders list sorted by Number (`MaintenanceOrder desc`) (`2027-01-02 11:17 IST`) — PARTIAL locally (no commit/push/deploy; browser E2E pending):** switched `list()`, `_scanOrderRows()`, and `_sortOrdersDesc()` in `MaintenanceOrderAdapter.js` from `MaintOrderCreationDateTime desc` to `MaintenanceOrder desc` (column 1 descending). Live READ-ONLY `DS4CLNT220` confirmed `$orderby=MaintenanceOrder desc` returns `4000058676`..`4000058672`. Updated `maintenanceOrderAdapter.test.js` and `maintenanceOrderCreatedByFilter.test.js`. Targeted PM Jest (`5/5`, `64/64`), `eslint .`, `scan:secrets` (`0/1,252`), and `git diff --check` **PASS**. Full/unit coverage gates were run before this 3-line sort change (`98.63%` full / `98.13%` unit lines) and not re-run yet. Details in the Changes Log.
- **Maintenance Orders Date From / Date To filter (`2027-01-02 11:14 IST`) — PARTIAL locally (not committed, not pushed, not deployed; E2E / live SAP browser test pending):** added `Date From` and `Date To` (`DatePicker`, `displayFormat="dd-MM-yyyy"`, `valueFormat="yyyy-MM-dd"`, keeping the listing display format `DD-MM-YYYY`) to `OrderFilterDialog.fragment.xml`, `MaintenanceOrders.controller.js`, both i18n bundles, `MaintenanceOrderService.list(dateFrom, dateTo)`, `MaintenanceOrderAdapter._buildFilter()` (inclusive `MaintOrdBasicStartDate ge datetime'...T00:00:00'` / `le datetime'...T23:59:59'`, rejecting malformed/impossible dates or `dateFrom > dateTo` with `400`), and `docs/e2e-coverage-matrix.md`. Live READ-ONLY `DS4CLNT220` `$metadata` and GET confirmed `MaintOrdBasicStartDate` is filterable (`Edm.DateTime`, `2,307` orders for `2026-12-01`..`2026-12-31`). Fixed `placeholder="DD-MM-YYYY"` literal flagged by `uiConsistency` / `maintenanceTexts` via `maintOrdersFilterDatePlaceholder`. `npm run test:coverage` **PASS (492/492 suites, 6,451 passed, 13 skipped; `94.645 s`; lines `98.63%`, stmts `97.32%`, branches `86.28%`, funcs `98.20%`)**. Unit-only coverage (`431/433` prior to i18n key fix; both fixed suites subsequently passed `44/44`): lines `98.13%`, stmts `96.58%`, branches `85.05%`, funcs `95.53%`. `cds compile srv/`, `eslint .`, `ui5lint`, `ui5 build --all` (`1.21 s`), `scan:secrets` (`0/1,252`), and `git diff --check` **PASS**. Details in the Changes Log.
- **Maintenance Orders "Created By" filter (`2027-01-02 10:43 IST`) — PARTIAL locally (not committed, not pushed, not deployed; E2E / live SAP browser test pending):** added `Created By` filter to `#/pm/maintenance-orders` (`OrderFilterDialog.fragment.xml`, `MaintenanceOrders.controller.js`, both i18n bundles, `MaintenanceOrderService.list(createdBy)`, `MaintenanceOrderService.searchUsers`, `MaintenanceOrderAdapter`, shared `searchSapUsers` in `creatorNames.js`, `sapServiceRegistry.js`, and `docs/e2e-coverage-matrix.md`). Matches the effective creator displayed in the column (direct orders + scheduled `IP10*` orders via linked notification + `__PLAN__` sentinel for `Automatic (maintenance plan)`). Live READ-ONLY `DS4CLNT220` `$metadata` and query checks confirmed `CreatedByUser` and `MaintenanceNotification` are filterable on both `API_MAINTENANCEORDER;v=2` and `API_MAINTNOTIFICATION` (and `0` notifications have empty/`IP*` creators; `5,374` orders have no notification). `npm run test:coverage` **PASS (492/492 suites, 6,445 passed, 13 skipped; `100.837 s`; lines `98.63%`, stmts `97.32%`, branches `86.26%`, funcs `98.20%`)**. Unit-only coverage (`432/433` before adding `searchUsers` to `roleDefinitions.test.js`, which passed in the full run): lines `98.13%`, stmts `96.57%`, branches `85.04%`, funcs `95.53%`. `cds compile srv/`, `eslint .`, `ui5lint`, `ui5 build --all` (`1.31 s`), `scan:secrets` (`0/1,252`), and `git diff --check` **PASS**. Details in the Changes Log.
- **Independent review of final two Redis release fixes (`2027-01-01 18:10 IST`) — PASS locally / READY FOR OWNER APPROVAL (staged baseline + unstaged/untracked edits on top of `886d5d88`; no `git add`/`reset`/`commit`/`push`/`merge`/deploy run):** reproduced and fixed 2 additional race defects missed by the `18:01 IST` pass: (1) `srv/common/TtlCache.js` `setAsync()` removed eager `this.inFlight.delete(sk)` before `_pendingInvalidation`/`_syncNsVersion()` and post-await guards (`shouldWrite`, `expectedClearEpoch`, `namespaceVersion`), so an aborted stale write never cancels an unrelated live `getOrSet()` promise (`this.set()` already deletes `inFlight` once the write commits); (2) `srv/common/TtlCache.js` `deleteAsync()` synced `_syncNsVersion(l2, { create: false })`, re-checked `shouldDelete()`, and passed `namespaceVersion` to `l2.del()`, and `srv/common/redisCache.js` `del()` accepted optional `namespaceVersion` (inlining `fullKey` and removing now-dead `_scopedKey`) so `client.del()` no longer yields on an extra `client.get(verKey)` hop where an older `forceRefresh` could wipe a newer `forceRefresh`'s L2 write. Also corrected the `18:01 IST` claim: `tools/scan-secrets.js` runs `git ls-files --cached --others --exclude-standard`, so untracked non-ignored `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` IS scanned. Expanded `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`495` lines, 10 tests; `<= 500` cap). Full `npm run test:coverage`: **PASS (491/491 suites, 6,431 passed, 13 skipped; `97.242 s`; lines `98.63%`, stmts `97.31%`, branches `86.3%`, funcs `98.22%`)**, including `test/postgres/redisTls.test.js` (`5.054 s`) and `test/postgres/redisEndToEnd.test.js`. Unit-only coverage: **PASS (432/432 suites, 5,752 passed, 13 skipped; `30.952 s`; lines `98.12%`, stmts `96.57%`, branches `85.07%`, funcs `95.52%`)**. `npm run lint` (`eslint .`) and `npx cds compile srv` **PASS**. Post-`WORKSTATUS.md` `scan:secrets`, hygiene suites, `git diff --check`, and `git status` run immediately below. Remaining before prod enablement: explicit owner approval to stage/commit, deploy, and enable `REDIS_URL` / `docker compose --profile redis up -d redis` on `sapserver`.
- **Final two Redis release fixes — overlapping `forceRefresh` generation guard & 9-file diff reconciliation (`2027-01-01 18:01 IST`) — PASS locally / READY FOR OWNER APPROVAL (staged baseline from prior pass + unstaged/untracked edits from this task on top of `886d5d88`; no `git add`/`reset`/`commit`/`push`/`merge`/deploy run):** (1) Fixed overlapping `PurchaseOrderAdapter.getDashboardMetrics()` `forceRefresh` race in `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js` (ref-counted per-`scopedKey` generation guard `_acquireGeneration()` acquired synchronously before any `await`, bumped on `forceRefresh` and `clearMetricsCache()`, released in `finally` for zero map leak) and `srv/common/TtlCache.js` (optional `shouldWrite` on `setAsync()` checked before `inFlight.delete()` and after `_pendingInvalidation`/`_syncNsVersion()` awaits, plus optional `shouldDelete` on `deleteAsync()` checked before `delete()` and before `l2.del()` after `_pendingInvalidation`). Older overlapping requests never overwrite or delete newer `metricsCache` or `masterDataCountCache` entries in L1 or L2, while remaining isolated per user session and metric key set. (2) Reconciled all 9 previously modified files (all 9 were already staged `M `/`A ` in the git index when this session started, with empty unstaged diff: `WORKSTATUS.md`, `docs/architecture/ARCHITECTURE.md`, `docs/deployment/docker.md`, `srv/common/BusinessConfigResolver.js`, `srv/common/TtlCache.js`, `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`, `test/postgres/redisTls.test.js`, `test/unit/common/businessConfigResolverRedis.test.js`, `test/unit/common/ttlCacheRedis.test.js`) — verified consistency, no accidental changes, no missing files, no secrets. (3) Added `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`382` lines, 8 regression tests). Full `npm run test:coverage`: **PASS (491/491 suites, 6,429 passed, 13 skipped; `96.25 s`; lines `98.63%`, stmts `97.31%`, branches `86.26%`, funcs `98.22%`)**, including `test/postgres/redisTls.test.js` (`5.146 s`) and `test/postgres/redisEndToEnd.test.js` (`5.954 s`). Unit-only coverage: **PASS (432/432 suites, 5,750 passed, 13 skipped; `32.856 s`; lines `98.13%`, stmts `96.57%`, branches `85.03%`, funcs `95.52%`)**. `npm run lint` (`eslint .`), `npx cds compile srv`, and `git diff --check` **PASS**. Post-`WORKSTATUS.md` `scan:secrets`, hygiene suites, `git diff --check`, and `git status` run immediately below. Remaining before prod enablement: explicit owner approval to stage/commit, deploy, and enable `REDIS_URL` / `docker compose --profile redis up -d redis` on `sapserver`.
- **Final Redis Release Candidate check — independent review & fixes (`2027-01-01 17:54 IST`) — PASS locally / READY FOR OWNER APPROVAL (unstaged changes on top of `886d5d88`; not staged, not committed, not pushed, not deployed):** reviewed the prior `17:47 IST` RC pass and fixed 3 additional defects: (1) `srv/common/TtlCache.js` `getOrSet()` moved the `l2.set()` write inside `if (nsStillCurrent)` so a stale in-flight call never writes a superseded epoch into Redis after another call already synced a newer epoch; (2) `srv/common/BusinessConfigResolver.js` refreshed `resolveEpoch` after `_pendingInvalidation` and `_syncNsVersion()` (guarded by `!this._pendingInvalidation && this._invalidationSeq === invSeqBeforeSync`) so the first post-rotation `resolve()` caches its fresh SAP result instead of discarding it, while still blocking stale writes if a local `invalidate()` starts mid-sync; (3) `test/postgres/redisTls.test.js` deleted inherited `NODE_TLS_REJECT_UNAUTHORIZED` inside `runTlsProbe()` and passed each container's matching `--sni` to `waitReady()`. Updated `test/unit/common/ttlCacheRedis.test.js` (`482` lines) and `test/unit/common/businessConfigResolverRedis.test.js` (`260` lines). Full `npm run test:coverage`: **PASS (490/490 suites, 6,421 passed, 13 skipped; `105.27 s`; lines `98.63%`, stmts `97.3%`, branches `86.22%`, funcs `98.21%`)**; unit-only coverage: **PASS (431/431 suites, 5,742 passed, 13 skipped; `30.20 s`; lines `98.12%`, stmts `96.55%`, branches `84.98%`, funcs `95.51%`)**. `eslint .`, `ui5lint`, `ui5 build --all` (`1.29 s`), `cds compile srv`, `docker compose --profile redis --profile session-store --profile backend config --quiet`, `scan:secrets` (`0/1,250`), `scan:dependencies` (`0` prod vulns root & Fiori app), and `git diff --check` **PASS**. Post-`WORKSTATUS.md` hygiene/secret/diff checks re-run immediately below. Remaining before prod enablement: explicit owner approval to commit, deploy, and enable `REDIS_URL` / `docker compose --profile redis up -d redis` on `sapserver`.
- **Final Redis Release Candidate check (`2027-01-01 17:47 IST`) — PASS locally / READY FOR OWNER APPROVAL (unstaged changes on top of `886d5d88`; not staged, not committed, not pushed, not deployed):** fixed `PurchaseOrderAdapter` `forceRefresh` vs `clearMetricsCache()` race (both `metricsCache` and `masterDataCountCache`, L1-only, L1+L2, and cross-instance rotation), closed cross-process stale-L1 poisoning in `TtlCache.getOrSet()` and `BusinessConfigResolver._syncNsVersion()`, documented the accepted eventual-consistency cross-process invalidation guarantee in `docs/architecture/ARCHITECTURE.md` and `docs/deployment/docker.md`, and added real automated `rediss://` TLS verification tests (`test/postgres/redisTls.test.js`: trusted CA via `NODE_EXTRA_CA_CERTS`, untrusted CA, and live SAN hostname mismatch against `127.0.0.1`, all `0` secret leaks). Inspected all 27 files in `git diff 5af75527..HEAD` plus current unstaged edits: 0 accidental changes, 0 missing files, 0 secrets, 0 duplicate Redis implementations. Full `npm run test:coverage`: **PASS (490/490 suites, 6,421 passed, 13 skipped; lines `98.63%`, stmts `97.30%`, branches `86.22%`, funcs `98.21%`)**; unit-only coverage: **PASS (431/431 suites, 5,742 passed, 13 skipped; lines `98.12%`, stmts `96.55%`, branches `84.98%`, funcs `95.51%`)**. `eslint`, `ui5lint`, `ui5 build --all` (`1.97 s`), `cds compile srv`, `scan:secrets` (`0/1,250`), `scan:dependencies` (`0` prod vulns), `docker compose --profile redis --profile session-store --profile backend config --quiet` **PASS**. Post-`WORKSTATUS.md` `scan:secrets`, hygiene suites, and `git diff --check` re-run immediately below. Remaining before prod enablement: explicit owner approval to commit, deploy, and enable `REDIS_URL` / `docker compose --profile redis up -d redis` on `sapserver`.
- **Final Redis remediation — skeptical review & fixes (`2027-01-01 17:39 IST`) — PASS locally / READY FOR COMMIT & DEPLOYMENT APPROVAL (not staged, not committed, not pushed, not deployed on server):** audited the full staged (23 files) + unstaged (15 files) diff and found/fixed 4 remaining edge-case defects plus accurate TLS/post-edit verification:
  1. `srv/common/TtlCache.js`: replaced `if` with `while` on `_pendingInvalidation` in `getAsync`, `setAsync`, `deleteAsync`, and `getOrSet` so readers/writers wait through chained invalidations (`inv1` -> `inv2`) instead of syncing `inv1`'s superseded epoch.
  2. `srv/common/BusinessConfigResolver.js`: replaced `if` with `while` on `_pendingInvalidation` in `resolve()` for the same chained-invalidation race.
  3. `srv/common/redisCache.js`: added safe error message stringification (`err && err.message ? err.message : String(err)`) in `_recordFailure`, guarded `closed` inside `Promise.resolve().then(...)` in `connect()`, and added `openImmediately` on `REDIS_TIMEOUT` in `connect()` so startup blackholes match `sessionPasswordStore.js` (0–1ms fast-fail instead of waiting `500ms` on the first 2 runtime ops).
  4. `srv/auth/sessionPasswordStore.js`: added safe error message stringification in `client.on('error')` (`client.emit('error', null)` no longer throws).
  **Note:** prior `2027-01-01 17:29 IST` entry listed `scan:secrets` and hygiene suites as passing, though its post-`WORKSTATUS.md` re-run had timed out; this session re-ran all gates cleanly after code fixes and re-runs `scan:secrets`, hygiene suites, and `git diff --check` after this `WORKSTATUS.md` edit.
- **Final Redis remediation (`2027-01-01 17:29 IST`) — PASS locally / READY FOR COMMIT & DEPLOYMENT APPROVAL (not staged, not committed, not pushed, not deployed on server):** resolved all 7 remaining audit items on top of the 23 staged files from `5af75527`:
  1. `srv/auth/sessionPasswordStore.js`: `connect()` now has a sync-throw guard (`Promise.resolve().then(...)`), calls `_recordSuccess()` / `_recordFailure()` with `openImmediately` on `STORE_TIMEOUT` (startup blackhole opens circuit immediately), sets `reported = true` on first `_recordFailure` warning (one warning per outage), and `close()` destroys `client` unconditionally once (`if (closed) return`, try/catch).
  2. `srv/common/BusinessConfigResolver.js`: moved L2 `l2.set(...)` inside `if (this._mutationEpoch === resolveEpoch)` so an in-flight `resolve()` cannot write stale customizing after `invalidate()` / `clearCache()` (even if `invalidateNamespace()` fails or L2 lacks `getNamespaceVersion`).
  3. `srv/common/TtlCache.js`: added serialized `_pendingInvalidation` / `_invalidationSeq` chain for `invalidateAllAsync()`, awaited by `getAsync`, `setAsync`, `deleteAsync`, and `getOrSet`, so immediate `PurchaseOrderAdapter.getDashboardMetrics()` after fire-and-forget `clearMetricsCache()` waits for the rotated epoch.
  4. `tools/scan-secrets.js`: added `REDIS_PASSWORD`, `SESSION_STORE_PASSWORD`, and `SESSION_PASSWORD_KEY` to `LOCAL_SECRET_KEYS`.
  5. `srv/common/health.js`: split `checkRedis()` (cache only: `UP`/`DOWN`/`DISABLED`) and `checkSessionStore()` (`UP`/`DOWN`/`DISABLED`) so `/health/dependencies` reports `redis` and `sessionStore` distinctly while keeping `/health/ready` DB-only.
  6. `test/postgres/redisEndToEnd.test.js`: corrected `allkeys-lru` header/test name to `volatile-lru` where `policy: 'volatile-lru'` is started.
  7. `docs/deployment/docker.md` and `docs/architecture/ARCHITECTURE.md`: documented optional `redis` profile, `REDIS_*` variables, `session-store` vs `redis` separation, `stack.sh start`/`deploy-sapserver.sh` not auto-starting `redis`, `stack.sh stop` stopping it (`COMPOSE_PROFILES='*'`), and separate health keys.
  **Verification:** full `npm run test:coverage` exit 0 (**489/489 suites, 6,417 passed, 13 skipped**; lines `98.63%`, statements `97.30%`, branches `86.20%`, functions `98.18%`); unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4` exit 0 (**431/431 suites, 5,741 passed, 13 skipped**; lines `98.13%`, statements `96.55%`, branches `84.95%`, functions `95.48%`); real Valkey `valkey/valkey:8.1.13-alpine` probes (blackhole startup `connectMs: 2025` / 40 subsequent ops `1ms` / `circuitState: "open"`, `volatile-lru` `344` evictions / `0` OOM / `0` `ns-ver:*` TTL / `0` resurrected, `25`-round storm `0` same-instance & `0` post-inv cross-instance stale, `3/3` restarts, `noeviction` OOM recovery after `FLUSHDB`, real TLS `rediss://` untrusted rejected / trusted CA OK / hostname mismatch rejected / `0` secret leaks); `npm run lint`, `ui5lint`, `ui5 build --all` (`1.15 s`), `cds compile srv`, `npm run scan:secrets` (`0/1,249`), `npm run scan:dependencies` (`0` prod vulns), `docker compose --profile redis --profile session-store --profile backend config --quiet`, hygiene tests (`repoHygiene`, `docsIndex`, `codexInstructionBudget`, `skillLinks`), and `git diff --check` **PASS**.
- **End-to-end Redis cache layer & `sessionPasswordStore` final deep-dive audit (`2027-01-01 16:57 IST`) — PASS locally / READY FOR DEPLOYMENT APPROVAL (not committed, not pushed, not deployed on server):** added `srv/common/redisConfig.js` and `srv/common/redisCache.js`, integrated optional L2 Redis into `TtlCache.js`, `BusinessConfigResolver.js`, `PurchaseOrderAdapter.js` (also updates `masterDataCountCache` on `forceRefresh`), `health.js` (`/health/dependencies` only with `inFlightDeps` coalescing; `/health/ready` DB-only), `server.js`, `docker-compose.yml` (separate optional `redis` service with `volatile-lru`, keeping `session-store` `noeviction` untouched), and `.env*.example`; hardened `srv/auth/sessionPasswordStore.js` with full circuit breaker. Final deep-dive eliminated the authz split-brain risk (PostgreSQL is sole authoritative source for `SHARED_VERSION_POLICY_CODE`), fixed blackhole health-check latency (`ping()` circuit-aware in both `redisCache.js` & `sessionPasswordStore.js`; `20` blackhole checks in `1ms`), fixed half-open non-`PONG` deadlock, removed dead `nsVersions`/`nsInvSeq` state, and added `closed` guards on `connect()`/`error`/`ready`. Proven empirically against real `valkey/valkey:8.1.13-alpine`: `volatile-lru` (`309`–`310` evictions, `0` OOM, `0` `ns-ver:*` with TTL, `0` surviving data keys without TTL, `5/5` rotated epochs intact, `0` resurrected), `25`-round concurrent invalidation storm (`0` stale), `3/3` consecutive restarts recovered, `noeviction` OOM recovery after `FLUSHDB`, and real TLS `rediss://` (untrusted self-signed rejected, trusted CA via `NODE_EXTRA_CA_CERTS` succeeded, hostname mismatch rejected, `0` secret leaks). Full `npm run test:coverage` exit 0 (**489/489 suites, 6,414 passed, 13 skipped**; lines `98.63%`, statements `97.30%`, branches `86.15%`, functions `98.15%`). Unit-only coverage exit 0 (**431/431 suites, 5,738 passed, 13 skipped**; lines `98.13%`, statements `96.54%`, branches `84.91%`, functions `95.44%`). `docker compose --profile redis --profile session-store --profile backend config --quiet`, `npm run lint`, `ui5lint`, `npm run scan:secrets` (`0/1,249`), `npm run scan:dependencies` (`0` prod vulns), `cds compile srv`, `ui5 build --all` (`1.62 s`), and `git diff --check` **PASS**. Remaining before prod enablement: deploy/verify `docker compose --profile redis up -d redis` on `sapserver` (and optional Playwright E2E if UI changes are later made).
- **Dependabot alerts fixed in `app/fiori-app` (`2027-01-01 15:02 IST`) — PARTIAL (local, not committed, not pushed; 2 root alerts upstream-blocked):** updated `app/fiori-app/package.json` `overrides` (`glob` `^14.0.6` -> `^15.0.21`, `minimatch` `^11.0.8` -> `^11.0.33`, added `tar: ^8.2.4` and `parse5: ^8.1.1`) and regenerated `app/fiori-app/package-lock.json`. Resolves **13/15** open GitHub Dependabot alerts (`#201`–`#202` `glob`, `#177`–`#187` `tar`). Remaining **2/15** open alerts (`#203` high `ws@8.23.3`, `#199` low `tar8@8.1.9`) are bundled inside `@sap/cds-dk@10.2.2` (latest on npm) and cannot be overridden via npm `overrides`. `npm run scan:dependencies`, `npm audit --omit=dev` (root & Fiori), `ui5lint`, `ui5 build --all`, and `git diff --check` **PASS**.
- **SAP BAPI error translation for Request Gate & PM (`2027-01-01 14:05 IST`) — COMPLETE (local, not committed, not pushed; no live SAP write):** added shared `bapiErrorTranslator.js` using 13 live-verified `DS4CLNT220` `T100` messages (`M3 352`, `M3 206`, `M7 238`, `M3 757`, `M3 351`, `M3 354`, `M3 058`, `M7 078`, `M7 232`, `M7 249`, `M3 305`, `M3 353`, `BAPI 001`/`BUS2093`). Preserved `MESSAGE_V1`–`V4` in `classifyBapiReturn`, suppressed consequential `BAPI 001` when root-cause errors exist while logging raw messages, deduplicated outputs, and added `RESB` check in `gatePass.js` when SAP returns no reservation number. `npm run test:coverage` exit 0 (**484/484 suites, 6,368 passed, 13 skipped**; statements `97.37%`, branches `86.07%`, functions `98.28%`, lines `98.65%`), `verifyMaintenanceActions.e2e.js` **36/36 PASS**, CDS compile, backend/UI5 lint, and `git diff --check` clean.
- **Request Gate Pass audit & fixes (`2027-01-01 13:54 IST`) — PASS (committed `eb6b84e1` and pushed to `origin/stable`; no live SAP write):** fixed unsorted `RESB` items in `gatePass.js`, item normalization/dedup, removed hardcoded `RECEIVING_PLANT = "1520"` in `GatePass.js`, added same-plant UI validation (`maintOrderUiGatePassSamePlant`), and guarded `onChangeGatePassCode` against stale `sendingStorageLocation` name lookups.
- **Dev dependency vulnerabilities reduced (`2027-01-01 13:48 IST`) — PARTIAL (local, not committed, not pushed):** production audit (`npm audit --omit=dev`, `app/fiori-app`, `npm run scan:dependencies`) remains **0 vulnerabilities**. Full `npm audit` dropped from **38 (24 moderate, 14 high) -> 8 (2 low, 6 high)** via safe `overrides` (`@isaacs/nonrecursive-glob-match`, `glob`, `minimatch`, `parse5`, `tar`, `ws`) + `npm update js-yaml`. Remaining 8 are dev-only (`pacote` major bump in `@ui5/project`, and `tar8`/`ws` bundled inside `@sap/cds-dk@10.2.2`). `npm run lint`, `ui5lint`, `cds compile`, and `test/unit/pm/` (38/38, 637 tests) PASS.
- **Add Component backend-driven defaults and dialog optimization (`2027-01-01 13:43 IST`) — PASS (committed `d52bcb96` and pushed to `origin/stable`; live SAP write proven on DS4 order `4000058569`):** op `0010`, comp `0010`, material `8000009748`, qty `10 NOS`, plant `1520`, SLoc `FB02`, item cat `L`, reservation `560022` (`RSPOS 0002`, existing `FB01` is `RSPOS 0001`). Post-fix `npm run test:coverage` exit 0 (483/483 suites, 6,346 passed, lines `98.64%`), `verifyMaintenanceActions.e2e.js` 36/36 PASS.
- **Add Operation backend-driven defaults and dialog optimization (`2027-01-01 13:20 IST`) — PASS (local, not committed, not deployed; live SAP write proven on DS4 order `4000058569`):** `PM01` (`0030`), `PM02` (`0040`, PR `10046583` `ZNB` `PENDING`), and `PM03` (`0050`, PR `10046584` `ZNB` `PENDING`) created via `MaintenanceOrderAdapter.addOperation` (`BAPI_ALM_ORDER_MAINTAIN` + `BAPI_TRANSACTION_COMMIT` + `API_MAINTENANCEORDER;v=2` read-back); existing ops `0010`/`0020` untouched. Full `npm run test:coverage` exit 0 (482/482 suites, 6,335 passed, lines `98.67%`), `verifyMaintenanceActions.e2e.js` 36/36 PASS, live READ-ONLY `T001K`/`T001`/`T024W` verified.
- **Type of the purchase requisition on `PM02`/`PM03` operations (`2026-12-31 17:14 IST`) — PARTIAL (committed on `stable`, not pushed, not deployed):** the order shows the type and warns when it is not `ZNB`. SAP needs no change of the type: it is `ZNB` already.
- **No approval email for purchase requisitions (`2026-12-31 16:56 IST`) — BLOCKED (SAP team):** cause found, READ-ONLY: the release codes have no workflow and no approver. The owner chose the SAP workflow; the setup request is `docs/decisions/requisition-approval-workflow-setup-2026-12-31.md`. Nothing is changed in SAP.
- **Approval of external work (`PM02`, `PM03`) with the release strategy of SAP (`2026-12-31 16:45 IST`) — PARTIAL (committed on `stable`, not pushed, not deployed):** the order shows the approval status of each purchase requisition; the new role `MaintenanceApprover` gets a list of the waiting ones and can approve, never their own. Rejecting stays in `ME54N`. Proven with simulated answers; the reads were checked live, READ-ONLY. **No approval was posted in SAP yet.** Details in the Changes Log.
- **Less manual input on the PM create forms, package P1 (`2026-12-31 16:15 IST`) — PARTIAL (local, not committed, not deployed):** a notification fills order type and work center, equipment fills plants, work center and location, the notification form proposes `BD` and takes the plant from the equipment. Proven with simulated answers in the browser; the SAP reads were checked live, READ-ONLY. The owner confirmed that both forms fill correctly in the local app (`2026-12-31 16:18 IST`). No order or notification was created in SAP by this work. P2 and P3 wait for decisions: `docs/decisions/pm-input-automation-assessment-2026-12-31.md`.
- **Both PM lists show the name of the creator (`2026-12-31 15:52 IST`) — PARTIAL (local, not committed, not deployed):** never the mark `IP10` and date that SAP writes for orders from maintenance plan scheduling. Checked with live SAP data through the adapters (READ-ONLY) and in the browser with simulated answers; the owner confirmed the names on the orders list in the local app with live SAP data (`2026-12-31 15:54 IST`); the notifications list is not confirmed there yet. Details in the Changes Log.

- **Sign-in reads the SAP roles over one connection (`2026-12-31 14:32 IST`) and remembers the SAP service names for one hour — PASS (live with release `f519abaa`):** on the server 2.5 s until the roles are ready, 6.7 s in the first sign-in after a start; before 14.0 and 30.6 s. The owner approved the checksum of the frozen file `srv/auth/sapRoleMapper.js`; the full suite passes. Details in the Changes Log.

- **Deployments run beside the running version, users keep their sign-in and their postings (`2026-12-30 12:49 IST`) — PASS (release `ac31ac47` runs on the server with the session store; no password question and the notice in open tabs confirmed by the owner; S, A and B reviewed twice, C, D and E once; one finding of E accepted, all others fixed):** changes S, A, B, C, D and E of `egm-reviews/egm_lite_checklist.md`. Change E (notice in open tabs, `2026-12-30 12:38 IST`) is built and reviewed; three findings are fixed, one is accepted. Details in the Changes Log.

- **CI skips duplicate runs for an unchanged file tree (`2026-12-29 18:00 IST`) — PARTIAL (local, not committed, not tried on GitHub):** `tested` / `mark-tested` reuse a passing `ci-passed-<tree>` marker (1-day retention, same repository only, skipped on `workflow_dispatch`). Details in the Changes Log.

- **HTTP fallback sync no longer postpones the RFC full sync (`2026-12-29 16:09 IST`) — PARTIAL (committed on `stable`, not deployed):** a user unlocked in SAP could stay blocked in the app. Details in the Changes Log.

- **Maintenance order: "Documents" instead of "Drawings", uploads for one order only, supplier search (`2026-12-29 17:16 IST`) — PARTIAL (committed on `stable`, not deployed):** IW32 shows no uploaded document yet, because SAP does not allow `PMAUFK` for `ZPM` (BLOCKED, SAP administrator). The supplier search is not tried with real SAP. Details in the Changes Log.

- **Drawings on the maintenance order come from SAP too (`2026-12-29 16:37 IST`) — PARTIAL (committed on `stable`, not deployed, reading proven with SAP, the page with real SAP not):** `ZPM` documents of the equipment are listed. A link to the order itself waits for the SAP administrator. Details in the Changes Log.

- **"Request Gate Pass" on the maintenance order (`2026-12-29 16:12 IST`) — PARTIAL (first version committed on `stable`, correction committed on `stable`; not deployed; one reservation proven in the SAP test system):** one 301 reservation to plant `1520` for the chosen parts from one sending plant. Do not release `794668f5` without the correction. The dialog is proven with simulated SAP answers only. Details in the Changes Log.

- **`PM03`, external services with service lines, can be added (`2026-12-29 17:42 IST`) — PARTIAL (create proven in the SAP test system; commit `05044770`, in `main`; deployment not checked):** a supplier and the page itself are not proven in real SAP; the owner skipped that test (`2026-12-30 10:02 IST`).

- **External operation `PM02` can be added with its purchasing data (`2026-12-29 15:34 IST`) — PARTIAL (proven in the SAP test system; not committed, not deployed):** `PM03` (external services) is refused with a clear message. Details in the Changes Log.

- **Release `3e10f310` runs on the server (`2026-12-29 15:09 IST`) — PARTIAL:** it holds the maintenance order changes and BC-41, BC-42. Version, health, log and pages were checked READ-ONLY; a real component in SAP was not. Details in the Changes Log.

- **Maintenance order: components only after release, Partners removed, "Plant Materials" is the default (`2026-12-29 14:43 IST`) — PARTIAL (deployed with `3e10f310`):** proven with simulated SAP answers; the reads behind the material search were measured in SAP, READ-ONLY. Details in the Changes Log.

- **Review of the notification fixes: a notification could get lost, BC-41, and late answers changed the next form, BC-42, both fixed (`2026-12-29 12:57 IST`) — PARTIAL (committed in `e1eb74ac`, in `main` with PR #150; server state not checked):** release `d85c7b6a` still has BC-41. Until the next release: after a connection error check SAP, then press Reset. Details in the Changes Log.
- **Release `d85c7b6a` runs on the server (`2026-12-29 12:36 IST`) — PASS (display only):** BC-38 and BC-40 work there; the code of BC-37 and BC-39 is there, its unclear SAP answer was not provoked. Details in the Changes Log.
- **Audit finished; a created notification could be sent a second time, BC-40, and unclear notification changes, BC-39, fixed (`2026-12-29 12:18 IST`) — PARTIAL (committed on `stable`, not deployed):** 14 of 14 new browser cases pass with simulated answers. The field lengths work on the server (release `5d1514a7`). Details in the Changes Log.
- **BC-37 and BC-38 on the maintenance order page fixed, with a new browser test (`2026-12-29 12:04 IST`) — PARTIAL (committed on `stable`, not deployed):** 16 of 16 cases pass with simulated answers. Nothing was sent to SAP.
- **List of open points cleaned (`2026-12-29 11:53 IST`) — PASS (documentation; committed on `stable`):** Next Steps went from 117 lines to the points that are really open, in six groups. Details in the Changes Log.
- **Release `6ca03f27` runs on the server (`2026-12-29 11:47 IST`) — PASS (display only):** the logo (BC-35) and the inquiry label (BC-36) are fixed there, and both dark themes are readable. Not deployed: the field lengths (`6e7c7f64`). Details in the Changes Log.
- **Text fields of the create forms stop at the length SAP takes (`2026-12-29 11:36 IST`) — PARTIAL (committed on `stable`, not deployed):** 14 fields on returns, delivery without reference, purchase order and sales order. Details in the Changes Log.
- **CI split of the browser tests measured on GitHub (`2026-12-29 11:34 IST`) — PASS (one run):** pull request run 143 s, before 243 to 298 s. This replaces "not tried on GitHub" below. Details in the Changes Log.
- **Unknown inquiry without the label "Open", BC-36 (`2026-12-29 11:30 IST`) — PARTIAL (committed on `stable`, not deployed).** Details in the Changes Log.
- **Release `44d3c001` runs on the server (`2026-12-29 11:29 IST`) — PASS (display only):** the menu fix and the fixes BC-32 and BC-33 work there. One small rest of BC-34 is open as BC-36 (Low). Not deployed: logo (BC-35) and the CI split. Details in the Changes Log.
- **Browser tests in CI split into three groups (`2026-12-29 11:18 IST`) — PARTIAL (committed on `stable`, not tried on GitHub):** the suite "Negative UI paths" runs in four parallel parts in its own job. Details in the Changes Log.
- **Logo readable in the dark themes, BC-35 (`2026-12-29 11:09 IST`) — PARTIAL (committed on `stable`, not deployed);** sorting, filter windows and user list checked on the server without a fault. Details in the Changes Log.
- **Faults BC-32, BC-33 and BC-34 fixed (`2026-12-29 11:02 IST`) — PARTIAL (committed on `stable`, not deployed):** a document that does not exist gives one clear message; no purchase order without data is shown as approved. Details in the Changes Log.
- **Third browser check on the server (`2026-12-29 10:54 IST`) — PARTIAL (display only, `9f5c1f68`):** lists, details and "Back" work on six more screens. Three new faults, open: BC-32 (High), BC-33 and BC-34 (Low), all for documents that do not exist. Details in `egm-reviews/BROWSER_CHECK_2026-12-28.md`.
- **Release `9f5c1f68` runs on the server (`2026-12-29 10:48 IST`) — PASS (display only):** deployed 2026-12-29 10:45 IST; question on leaving a create screen, count tiles and subtitles checked there. Only the menu fix (`b5bfb90f`) is not deployed. Details in the Changes Log.
- **Fixes BC-05, BC-07 and BC-16 work on the server (`2026-12-29 10:42 IST`) — PASS (display only, `871d3364`).** Details in the Changes Log.
- **Fixes BC-26 and BC-28 to BC-31 work on the server (`2026-12-29 10:40 IST`) — PASS (display only, `871d3364`):** `node-forge` 1.5.0 is deployed and SAP reads work with it. Details in the Changes Log.
- **Second release of the day (`2026-12-29 10:40 IST`) — PARTIAL (merged, deployment not confirmed):** PR #138 and #139 are merged by the owner; `main` is `9f5c1f68` with the create screen, tile, subtitle, name and secret scan changes. This replaces "not deployed" for them once the deployment has run. The menu fix below is not in it.
- **Menu marks the right entry after "Cancel" in the leave question (`2026-12-29 10:31 IST`) — PARTIAL (committed on `stable`, not deployed).** Details in the Changes Log.
- **Secret scan finds SAP user names in tables (`2026-12-29 10:25 IST`) — PARTIAL (committed on `stable`; CI pending):** `npm run scan:secrets`, which CI also runs, now reads the user columns of Markdown tables. Details in the Changes Log.
- **Real names out of the test data (`2026-12-29 10:22 IST`) — PARTIAL (committed on `stable`; Git history is open):** company and person names in tests and one code comment are replaced with invented ones, and the SAP users in `docs/abap/system-metadata.md` with neutral labels. Details in the Changes Log.
- **Tile subtitles are no longer cut off (`2026-12-29 10:12 IST`) — PARTIAL (committed on `stable`, not deployed):** they wrap to a second line on the dashboard and the list screens. This closes BC-26 in the code. Details in the Changes Log.
- **Password expiry email with 60 days checked (`2026-12-29 10:08 IST`) — PASS (read-only):** the first daily email after the change went out on 2026-12-29 at 10:00 for 236 users, without an error. Details in the Changes Log.
- **Count tiles show every digit, the dashboard has no empty cell (`2026-12-29 10:01 IST`) — PARTIAL (committed on `stable`, not deployed):** tiles cut every count above 9,999 to four digits (24810 showed as 2481). Two real customer names are out of two message texts. Details in the Changes Log.
- **State of the create screen fixes (`2026-12-29 10:01 IST`):** committed by the owner on `stable` as `3b1611e4`, pushed with the tile fix. PR #136 was merged into `development` without them; its CI passed on `69bb2e72`. This replaces "not committed" and "CI result pending" in the two lines below.
- **CI of PR #136 repaired (`2026-12-29 09:57 IST`) — PARTIAL (CI result pending at the time of writing):** `node-forge` 1.4.5 to 1.5.0. Details in the Changes Log.
- **Leaving a create screen asks before input is lost (`2026-12-29 09:52 IST`) — PARTIAL (not committed, not deployed):** purchase order, inquiry, sales order and customer return ask on browser Back, on the menu and when the tab is closed. The sales order form lists its missing entries again. Details in the Changes Log.
- **Faults BC-26, BC-30 and BC-31 fixed (`2026-12-29 09:34 IST`) — PARTIAL (all tests pass; committed on `stable`, not deployed):** no menu label over the page title, total tiles keep their number during a search, type lists stay closed until the user types. Details in the Changes Log.
- **Faults BC-28 and BC-29 fixed (`2026-12-28 17:51 IST`) — PARTIAL (committed on `stable`, not deployed):** net value tiles on customer returns show the full amount; the search of six lists sends one request on Enter instead of one per letter. Details in the Changes Log.
- **Changed screens tried on the server (`2026-12-28 17:44 IST`) — PARTIAL (read-only, `fbc0a5f8`):** the fixes that were tried work; BC-17 is closed (customer defaults 0.3 to 0.5 s). Four new faults, two of them High: wrong net value tiles on customer returns (BC-28), slow customer name search (BC-29). This replaces "not tried" in the lines below. Details in the Changes Log.
- **All browser check fixes up to `392469cd` are deployed (`2026-12-28 17:34 IST`) — PARTIAL (runs on the server as `fbc0a5f8`; not tried there with real data):** the owner merged PR #133 and #134; CI and deployment passed. This replaces "not deployed" in the lines of 2026-12-28 below. Still open: BC-12, BC-26 and parts of BC-17 and BC-24.
- **Faults BC-10 and BC-13, second part, fixed (`2026-12-28 17:17 IST`) — PARTIAL (committed on `stable`, not deployed):** a customer return takes over the lines of its invoice or order; sales area, unit and storage location have value helps with names; the handling unit filters have selection dialogs. Open from the browser check: BC-12, BC-26 and parts of BC-17 and BC-24. Details in the Changes Log.
- **Fault BC-15 fixed (`2026-12-28 17:07 IST`) — PARTIAL (committed on `stable`, not deployed):** the three create screens show the SAP name beside each code; Customer Group 2 has a value help; the tax code list shows only the Indian codes with their right names. Open from the browser check: BC-12, BC-26 and parts of BC-10, BC-13, BC-17 and BC-24. Details in the Changes Log.
- **Fault BC-23 fixed, BC-17 in part (`2026-12-28 16:52 IST`) — PARTIAL (committed on `stable`, not deployed):** audit log, handling unit detail and customer defaults read SAP faster; purchase orders, inquiries, users and notifications show the SAP name beside each code. Open from the browser check: BC-12, BC-15, BC-26 and parts of BC-10, BC-13, BC-17 and BC-24. Details in the Changes Log.
- **Faults BC-18, BC-19 and BC-20 fixed, BC-24 in part (`2026-12-28 16:42 IST`) — PARTIAL (committed on `stable`, not deployed):** true release status of purchase orders, no leading zeros, one format for dates and amounts, clearer value helps. BC-26 could not be reproduced and stays open. Details in the Changes Log.
- **Faults BC-08, BC-14, BC-21, BC-22, BC-25 and BC-27 fixed (`2026-12-28 16:31 IST`) — PARTIAL (committed on `stable`, not deployed):** search by customer name and packing instruction number, correct counts, audit log grades, invoice list, question before Cancel. Details in the Changes Log.
- **Faults BC-05, BC-09, BC-11 and BC-16 fixed, BC-10 and BC-13 in part (`2026-12-28 16:21 IST`) — PARTIAL (committed on `stable`, not deployed):** reason for the switched-off label preview, newest log entries, invoice search on returns, order status, status list of handling units. Details in the Changes Log.
- **Faults BC-06 and BC-07 fixed (`2026-12-28 16:10 IST`) — PARTIAL (committed on `stable`, not deployed):** status buttons of maintenance orders in about 5 instead of 29 seconds; no cut-off invoice columns. 21 faults stay open. Details in the Changes Log.
- **Faults BC-01 to BC-04 of the browser check fixed (`2026-12-28 15:43 IST`) — PASS for display (deployed with `c26d5fd1` on 2026-12-28 15:58 IST and tried on the server):** long searches, label preview, plant filter of handling units, changed reference document of a return. Saving a return is not tried. Details in the Changes Log.
- **Check of every screen in a real browser (`2026-12-28 15:29 IST`) — PARTIAL (read-only, version `01edcf96`):** 26 of 28 screens open with real data; 27 faults found (7 High, 11 Medium, 9 Low); BC-01 to BC-04 are fixed and deployed, see above. Report: [BROWSER_CHECK_2026-12-28.md](egm-reviews/BROWSER_CHECK_2026-12-28.md).
- **Database audit and schema protection (`2026-12-28 13:49 IST`) — deployed with `01edcf96` on 2026-12-28 14:30 IST:** the app uses PostgreSQL only; the live structure equals the model. A test protects every table and column. The five old SQLite files on the server are deleted (2026-12-28 14:21 IST). Details in the Changes Log.
- **Code scanning alert 19 (`2026-12-28 13:03 IST`) — PASS (in `main`, `aa645e5d`):** closed by GitHub's scan of `main`; no code scanning alert is open. Details in the Changes Log.
- **Four test-only functions removed, deployed (`2026-12-28 12:00 IST`) — PASS (`3be163a4`; since 12:26 the server runs `8d740164`, which has the same app code):** first full SAP role sync `ok`, 283 users, 329 capabilities, as before. Details in the Changes Log.
- **One SAP connection per role sync, deployed (`2026-12-28 11:08 IST`) — PASS (`fc874f2d`):** a full sync takes 13.6 s instead of about 39 s, with the same result. Details in the Changes Log.
- **SAP connection fixes deployed (`2026-12-28 10:51 IST`) — PARTIAL (`5ee58703`):** the `SAP_ALL` check works with SAP; the closing of late connections is proven by unit test only. Details in the Changes Log.

- **Final clean-up: SAP BTP setup, archives and unused code removed (`2026-12-26 15:44 IST`) — PARTIAL (deployed 2026-12-26 16:10 with PR 111, no screen tried with SAP):** production is self-hosted Docker only. GitHub CI passed on `5c8021da` (`2026-12-26 16:08 IST`). Details in the Changes Log.

- **Repository clean-up, two rounds (`2026-12-26 15:04 IST`) — PARTIAL (committed on `chore/repo-cleanup`, not merged, not deployed, not tried with SAP):** unused code, a reservation count that still called SAP, an ignored switch and stale references are removed. Details in the Changes Log.

- **AI feature removed (`2026-12-26 14:27 IST`) — PARTIAL (commits `fa44bcb6`, `23ad8e14` and `ca19dee6`, merged into `stable` with PR 108 as `ecc21b70`; not in `development` or `main`, not deployed):** no AI chat, agent, route, right, setting, package or AI skill is left. Three unused agent tables stay in the data model. Details in the Changes Log.

- **Remaining scan findings, seven changes from the EGM Lite checklist (`2026-12-25 16:56 IST`) — PARTIAL (local, uncommitted, not pushed; no live SAP write):** duplicate protection for operation, component, pack and unpack; an unexplained SAP 500 counts as open; drawing lists read plants in groups; apostrophes in codes; one main button; named page areas; 66 unused texts removed. Details in the Changes Log.
- **Customer returns, BAPI route with the price of the referenced SAP document (`2026-12-25 16:23 IST`) — PARTIAL (committed in local `stable`, not pushed; no live create; the old route is still the default):** batch 10 of the full skill scan (finding S3). Details in the Changes Log.
- **E2E matrix complete, error paths of the handling unit code tested, Fiori skill without dead links (`2026-12-25 16:15 IST`) — PASS for documents and tests (committed locally as `bf761c1c`, not pushed):** batch 9 of the full skill scan (T1 to T3). No application code changed. Details in the Changes Log.
- **Maintenance clean-up: user search by name, priorities from SAP, no assumed controlling area, translatable texts (`2026-12-25 16:11 IST`) — PARTIAL (committed locally as `ee3df1b0`, not pushed, not deployed, screens not tried with SAP):** batch 8 of the full skill scan (findings P3 to P6, U9). Details in the Changes Log.
- **Names for screen readers: fields, tables, preview image, first focus in four dialogs (`2026-12-25 16:00 IST`) — PARTIAL (committed locally as `5f8d19f4`, not pushed, not deployed, not tried with a real screen reader):** batch 7 of the full skill scan (findings U2, U3, U5, U6). Details in the Changes Log.
- **Duplicate protection for handling unit, packing instruction and drawing upload; a failed upload continues; drawing lists filtered by the database (`2026-12-25 15:46 IST`) — PARTIAL (committed locally as `8c96e149`, not pushed, not deployed, not tried with SAP):** batch 5 of the full skill scan (S2, P1, P2). It widens one database column. Details in the Changes Log.
- **Duplicate protection for customer return, billing document, delivery without reference and sales inquiry (`2026-12-25 15:39 IST`) — PARTIAL (committed locally as `c12e8383`, not pushed, not deployed, not tried with SAP):** batch 4 of the full skill scan (finding S2, first four flows). Details in the Changes Log.
- **Plant patterns and apostrophes in search (`2026-12-25 15:28 IST`) — PARTIAL (commit `c7a3df72` in local `stable`, not pushed, not deployed, not tried in a browser or with SAP):** findings S4 and U1. The owner approved the authorization change; the full suite passes (`2026-12-25 15:31 IST`). Details in the Changes Log.
- **The customer reference is mandatory on customer returns (`2026-12-25 15:19 IST`) — PARTIAL (commit `dfbb3f95` in local `stable`, not pushed, not deployed, not tried in a browser or with SAP):** the app no longer invents a `RET-` number (finding S6). Details in the Changes Log.
- **The app names entries SAP did not receive on sales orders and customer returns (`2026-12-25 15:14 IST`) — PARTIAL (commit `8e513d22` in local `stable`, not pushed, not deployed, not tried in a browser or with SAP):** findings S5 and S3 (warning part) of the full skill scan. Details in the Changes Log.

- **SAP calls always use the signed-in user on the self-hosted server (`2026-12-25 15:08 IST`) — PARTIAL (committed in local `stable`, not pushed, not deployed, not tried with SAP):** finding S1 of the full skill scan. Details in the Changes Log.

- **Lock guard for the SAP connection user (`2026-12-25 11:56 IST`) — PARTIAL (`6c1ced87` in local `stable`, not pushed, not deployed, not tried with SAP):** an administrator could lock the user the app connects to SAP with. Now refused with 403. The older red UI test is fixed as well (`59cee8ed`); the full Jest suite is green. Details in the Changes Log.

- **Project rules aligned (`2026-12-25 11:43 IST`) — PASS (documentation only; `1296bd3e` in local `stable`, not pushed; review fixes committed after it):** `AGENTS.md` shortened to 15,717 bytes, `docs/INDEX.md` and its link test added, older entries of this file moved to an archive (deleted on 2026-12-26). Documentation plus one new test file; no application code.

- **Correction to the PM responsive redesign line below (`2026-12-25 11:43 IST`) — PARTIAL, not PASS:** the Playwright E2E suites were not run. The work is no longer uncommitted: commits `86230319` and `2d10d176` are pushed to `origin/stable`. Not in `development` or `main`, not deployed.

- **Full PM Module Responsive Redesign (`2026-12-25 11:30 IST`) — PASS for UI scope (local, uncommitted, not pushed; 27/27 Jest suites 314/314 tests, eslint, ui5lint, git diff --check, i18n parity, and live 360/768/1440px checks all PASS with zero console errors; live SAP writes & Playwright E2E not run):** details in the Changes Log.

- **Lists refuse a filter they cannot apply; detail pages, dashboard tiles and unknown addresses corrected (`2026-12-22 14:06 IST`) — PARTIAL (committed in local `stable`, not pushed, not deployed, not tried with SAP):** details in the Changes Log.

- **List filters with `or`, `not` or `in` no longer answer with wrong documents (`2026-12-22 13:57 IST`) — PARTIAL (local, not committed, not deployed, not tried with SAP):** details in the Changes Log.

- **One failed value help no longer empties the others; the sales order list loads through its fallback (`2026-12-22 13:55 IST`) — PARTIAL (commit `069d67b8` in local `stable`, not pushed, not deployed, not tried with SAP):** details in the Changes Log.

- **No 403 on the first `$batch` of each OData model (`2026-12-22 13:48 IST`) — PARTIAL (commit `069d67b8` in local `stable`, not pushed, not deployed):** the models get the session's CSRF token before their first request. The 403 was harmless: UI5 repeated the request itself. Details in the Changes Log.

- **No CI run for a merge into `development` (`2026-12-22 13:28 IST`) — PARTIAL (not committed, not tried on GitHub):** the pull request into `main` tests the same commit. Details in the Changes Log.

- **CI run time, third round (`2026-12-22 13:07 IST`) — PASS on GitHub (commit `e0549d3f` in `stable`, not in `development`):** median 151 s before (five runs), 133 s after (three runs); 20 instead of 21 billed minutes. Details in the Changes Log.

- **Dependabot alerts (`2026-12-22 13:08 IST`) — PASS (in `main`, PR 86, `b509f0ff`):** no open alert. 10 of 47 fixed, checked on GitHub; 37 for `tar` have no usable fix and are dismissed (owner decision). Details in the Changes Log.

- **Deployment to `sapserver` (`2026-12-22 13:38 IST`) — DEPLOYED (`1468b68b`):** by manual start and the owner's approval, run `51006126861`. PASS: the owner confirmed sign-in and one list on the server. The automatic start with a merge into `main` is in `main` (PR 90) but has not deployed anything yet. Details in the Changes Log.

- **CI run time (`2026-12-22 12:31 IST`) — PASS (in `main` with PR 82):** median 187 s before, 138 to 139 s after, three runs each; 22 instead of 15 billed minutes. The distribution by duration is removed. Details in the Changes Log.

- **Release of PR 79 (`2026-12-22 12:31 IST`) — DEPLOYED (`dabf2cfa`):** second attempt of `main` run `50986858706`, approved by the owner; `/opt/sap` is at `dabf2cfa`. PARTIAL: sign-in and lists on the server are not checked after the deployment, and whether the backup ran is not known.

- **`SAP_ALL` of the connection user, H4 (`2026-12-22 11:17 IST`) — BLOCKED (SAP Basis):** the handover is updated and ready; nothing is changed in SAP. Details in the Changes Log.

- **Code scanning alerts 11, 12 and 15 (`2026-12-22 12:31 IST`) — PASS (in `main` (PR 79), deployed to `sapserver` `2026-12-22 12:26 IST`):** the two SAP diagnostics routes answer at most 10 requests per minute per user. GitHub shows no open alert. The limit was not tried on the server.

- **Security policy (`2026-12-22 12:31 IST`) — PASS (in `main`):** `.github/SECURITY.md` says how to report a vulnerability; the private report form is on.

- **`http-cache-semantics` 4.3.0 (`2026-12-22 12:31 IST`) — PASS (in `main` (PR 79), deployed to `sapserver` `2026-12-22 12:26 IST`):** replaces Dependabot PR 74, which is closed.

- **Sales inquiry form opens without a sales area (`2026-12-21 17:22 IST`) — PARTIAL (PR 69 and PR 70 merged, in `main`, not deployed):** owner decision. Details in the Changes Log.

- **Currency from the customer or vendor master; sales order form opens without sales area and plant (`2026-12-21 17:15 IST`) — PARTIAL (local branch `fix/previous-customer-values`, PR 68 and PR 70 merged, in `main`, not deployed):** owner decision. Replaces the currency part of the 17:02 entry below. Details in the Changes Log.

- **Domestic orders (`ZDOM`) are in INR only (`2026-12-21 17:02 IST`) — PARTIAL (local branch `fix/previous-customer-values`, PR 68 and PR 70 merged, in `main`, not deployed):** owner decision. The sales order form sets INR for `ZDOM` and refuses another currency, the server too; other types take the customer's currency. Details in the Changes Log.

- **Late SAP answers no longer change the wrong item row or detail page (`2026-12-21 16:55 IST`) — PARTIAL (local branch `fix/previous-customer-values`, PR 68 and PR 70 merged, in `main`, not deployed):** in the create forms a slow material lookup could put the earlier material back or fill another row; four detail pages could show another object than the one their buttons act on. Details in the Changes Log.

- **Values of a previous customer or supplier no longer stay in a new document (`2026-12-21 16:45 IST`) — PARTIAL (commit `6a3b92d5`, local branch `fix/previous-customer-values`, not deployed):** after changing the customer of a sales order, or the supplier of a purchase order, the first one's payment terms and Incoterms stayed and were sent to SAP when the new one had none. Details in the Changes Log.

- **Cost centers are saved in the order's own company code; no made-up values in maintenance orders and MIB labels (`2026-12-21 16:34 IST`) — PARTIAL (PR #59 merged into `development`, not in `main`):** the "Maintain cost center" step always sent company code `1000`, also for orders of company `2000`. Details in the Changes Log.

- **The return and delivery forms open without sample values (`2026-12-21 16:28 IST`) — PARTIAL (commit `4894b8aa`, PR #58 merged into `development`, not in `main`):** built-in customers, materials, plants, sales area and return reason are removed. Details in the Changes Log.

- **Customer return and delivery without reference send only what the user entered (`2026-12-21 16:22 IST`) — PARTIAL (commit `6eb87452`, PR #58 merged into `development`, not in `main`):** a blank quantity went to SAP as 1, a blank plant as 1110, and an item without material was left out silently. The return screen now offers all 30 plants instead of 8. Local branch `fix/maintenance-order-status-filter`. Details in the Changes Log.

- **The status filter of the maintenance order list finds all orders (`2026-12-21 16:20 IST`) — PARTIAL (commit `1b09a836`, PR #58 merged into `development`, not in `main`):** it searched only the newest 200 of 56,909 orders, which are all "Created", so Released, Completed and Closed showed nothing. Local branch `fix/maintenance-order-status-filter`, on top of PR #56. Details in the Changes Log.

- **Orders in approval stay blocked for delivery beyond 1,000 orders (`2026-12-21 15:40 IST`) — PARTIAL (not deployed):** the approval status read was capped at 1,000 rows; SAP holds 993 now. Also closed: an order number with leading zeros passed the approval check before a delivery. Local branch `fix/cached-failed-reads`. Details in the Changes Log.

- **Maintenance orders use the user's maintenance and planning plants (`2026-12-21 14:25 IST`) — PARTIAL (commit `4fb61f46`, PR #54 and #55 merged, deployed to `sapserver` 2026-12-21 about 14:38 IST):** owner said yes. PR #54 also carried `4087068f`, `3649c338` and `da2443b4`; entries below that say "not deployed" for these commits are superseded. Checked READ-ONLY 15:12 IST: `/health/ready` 200 `UP`, new code in the container, no error lines in the backend log. Next: a maintenance user without a general plant confirms an order change on the server. Details in the Changes Log.

- **Notification status changes check the plant; SAP role and password dates use the local day (`2026-12-21 13:34 IST`) — PARTIAL (local commit `da2443b4`, not deployed):** "Set In Process" and "Complete" now read the notification from SAP and refuse one outside the user's plants or notification types. Same local branch `fix/sync-failed-read-keeps-roles`. The two entries below are in local commit `3649c338`. Details in the Changes Log.

- **"Today" is the local day (`2026-12-21 13:24 IST`) — PARTIAL (local commit `3649c338`, not deployed):** document dates, create screens and account validity no longer use the UTC day between 00:00 and 05:30 IST. Same local branch `fix/sync-failed-read-keeps-roles`. Details in the Changes Log.

- **Failed reads no longer taken as "nothing found" (`2026-12-21 13:20 IST`) — PARTIAL (not deployed):** SAP user sync (`4087068f`, local commit), manual scope limit, customer terms and handling unit plant checks (`3649c338`, local commit), all on local branch `fix/sync-failed-read-keeps-roles`. Full Jest 439/439 suites PASS. Details in the Changes Log.

- **Three login defects fixed (`2026-12-21 10:55 IST`) — PASS (PR #45 and #46 merged, deployed to `sapserver` 2026-12-21 11:39 IST; owner confirmed sign-in and pages on the server):** double Enter sent two password checks to SAP; a signed-out session whose delete failed could be restored by its old cookie; a PostgreSQL that does not answer kept sign-in waiting. Full Jest 437/437 suites, SAP-free E2E 11/11; a real PostgreSQL stop and restart checked through the full self-hosted server with a mock SAP (2026-12-21 10:58 IST). A frozen PostgreSQL (accepts connections, does not answer) is now given up after 30 s per query, committed as `74cf3e6d` at 11:03 IST (not by the agent), deployed 11:39 IST; see the 11:03 IST entry. The branch now runs in the owner's local Docker stack; real SAP sign-in, restart, SAP password prompt and purchase order pages passed there.

- **Sign-in fails closed and a failed sign-out is shown (`2026-12-21 10:43 IST`) — PASS (PR #44, deployed to `sapserver` 2026-12-21 11:39 IST; owner confirmed sign-in and pages on the server):** owner chose "Refuse sign-in". Sign-in and `reauthenticate` are refused, without asking SAP, while the failed sign-in counters cannot be read or saved; sign-in is also refused when the new session cannot be saved. Owner chose "Show an error": sign-out answers 503 and the login page shows an error when the saved session cannot be deleted. Full Jest 437/437 suites, SAP-free E2E 11/11, lint, UI5 lint and secret scan PASS. `/health/ready` stays as it is (owner's decision, 2026-12-21).

- **Session loss on deploy (Phase 0 + Phase 1 + SD-02 + SD-08 + V4 401, `2026-12-21 10:29 IST`) — PARTIAL (prior release deployed to `sapserver`; throttle race fix `68f53bfd` merged to `main` in PR #43 (`101a2857`), deployed to `sapserver` by run `50731455361` at 2026-12-21 10:29 IST, whose script requires `/health/ready` = `UP`; end-user browser check pending):** PR #42 merged to `main` (`67e80021`), `sapserver-production` has `required_reviewers` set, and `Auto-Deploy to sapserver` (`50475456102`) succeeded. On `sapserver`, `/health/ready` returned `UP` before and after restarting only `backend`; PostgreSQL and proxy remained running. Existing READ-ONLY SAP (`220`) checks confirmed `login/fails_to_user_lock = 5`, `login/failed_user_auto_unlock = 0`, `login/fails_to_session_end = 3`, and `AuthAdapter.validateCredentials` `200`. Regression tests exposed unordered persisted throttle writes; local fix serializes writes per key and waits for persistence on sign-in and shutdown. Source review found throttle load/write errors fail open, and `sapSessionStore` also logs and swallows failed session saves/deletes. `/health/ready` can still return `UP` because it probes a different DB table. Read-only preflight found encrypted DB/config backup files timestamped 02:00 IST today; their contents and restoreability remain unchecked. The deploy runbook requires `/opt/sap/backup.sh` immediately before rebuilding. Owner policy is needed because fail-closed protects SAP accounts and durable logout but can block login during database outages. Remaining: verify real browser, SAP step-up, and OData V4 behavior after deployment; decide separately whether to fund Phase 2.

## Next Steps

Checked and shortened on 2026-12-29 11:53 IST. A closed point and its proof are in the Changes Log entry of that time. The old text, with the details behind each number below: `git show a1e1a1a4:WORKSTATUS.md`, section Next Steps. "A:" means a line in `git show a6f7e8c6:docs/archive/WORKSTATUS-archive-2026-12-19.md`.

**1. Ready, needs only the owner's approval**

- At the next planned server reboot, check that `saps4hana-proxy` starts by itself. Decide on automatic Ubuntu updates on the server (switched off).
- GitHub: require approval for all external contributors, because the runner on the production server belongs to a public repository.
- Live test of the release lock and the material search on one released order: needs the owner's written "go" that names the environment and the order.

- First real approval of a purchase requisition from the app: needs the owner's written "go" that names system, client, order and requisition, and a second user with the release right who did not create it.

**2. Owner decides**

- Make the public GitHub repository private: 177 SAP user IDs, names and an email address stay in the Git history. After that a push to `main` no longer deploys; the owner deploys by hand.
- Hide the SAP sample plants 0001 and 0003 in the value helps, or not (BC-24).
- Content Security Policy: the server only reports violations. Set `CSP_ENFORCE=true` when the log shows none over some days (`docs/deployment/docker.md`).
- `IDEMPOTENCY_KEY_MODE`: the server only warns when a write has no request key. Switch to `enforce` or not (ADR-0008).
- Customer returns: stays a return without a reference document allowed (it has no price), and must freight be copied?
- Customer terms on sales orders: may they come from another sales area when the chosen one has none?
- A user with the limit `*` keeps every plant after one plant is revoked (`scopeResolver.js`): is that right?
- Drawing attachment to the SAP order fails with `SO 444`: keep or drop (A:211).
- Unused database content: 12 rows for the deleted `AIService`, the word AI in the description of the role Viewer, three empty AI tables, the empty table of `DeliveryWithoutRefTypes`. Recommendation: leave the tables.
- Rest of the older plan: warehouse clerk evidence, a label-printing role and `Z_F0869A` (A:3277); Stage 4, goods issue and reversals (A:2823, 2854, 2888); LE-WM licence (A:2871); SAP NW RFC SDK licence (A:2260); quarantine label PDF from SAP (A:2745, 2763); own secret for the session key; an SAP test user for browser tests; checks for text-only project rules (entry of 2026-12-25 11:43).
- Set aside by the owner on 2026-12-15, do not ask again: deletion flag on order `4000056427` and a technical completion of `4000056428`. By the owner's choice `runIntegrationDiagnostics` has no request limit.

**3. SAP Basis, ABAP or IT**

- Approval email for requisitions, by purchasing group, first `130` and `131`: the approvers are confirmed (2026-12-31), deputies are open; the SAP team follows `docs/decisions/requisition-approval-workflow-setup-2026-12-31.md`.
- Approval of external work: purchasing groups `001` to `003`, `137` to `140` and requisition type `NB` have no release strategy, so SAP asks for no approval there. A change of price or quantity keeps a given approval (`T161S`, indicator `G`). SAP lets a creator release the own requisition (25 of 83); only the app stops that.
- `SAP_ALL` (H4, High): a new connection user with the small role, `docs/deployment/sap-connection-user-role.md`. Also the 6 technical users and 7 locked personal users that hold it.
- Off-server copy of `/opt/sap/backups/*.age` every day (H5, N5): IT confirms.
- `S_SERVICE` entries for the PFCG roles of users who should keep the apps: 35 role grants were removed on 2026-12-09.
- Read rights: label tables for the warehouse roles (N2); `TQ80`, `TQ80_T`, `T356`, `T356_T` for maintenance users; `VBRK`, `VBRP`, `PRCD_ELEMENTS`, `KNVV` for users who create returns; org levels of `ZPP_PMREQ` and `Z_WM_STOCK_ENGG` (H6).
- MIB label: install `Z_MM_MIB_LABEL_PDF` (BC-12). Incoterms on sales orders: system alias for `ZAPI_SALES_ORDER_SRV_0001`.
- Role of the connection user: correct the function group names (`docs/deployment/rfc-production-readiness.md`); a user of its own for the SM20/SM21 reads. Do not process transports `0001000757`, `0001000760` and `0001000823` without a new READ-ONLY check.
- Network team: packet loss between sapserver and the SAP host on 2026-12-26, 17:21 to 17:22.

**4. Saving in SAP: WRITE, each needs a written "go" that names system and data**

- One create per flow with read-back: purchase order, sales order (also without a typed price, A:2822), delivery with and without reference, customer return, maintenance order, notification. Watch there that Create turns off, and the duplicate protection (A:158, 161, 162).
- Customer return through the BAPI route first in development; after that proof remove the old route and `CUSTOMER_RETURN_ROUTE` (R1-1).
- Maintenance order actions: release, schedule, complete, cost center (also a company `2000` plant), operation, component, drawing with check-in and document status (A:1094), and what the app does when SAP does not confirm a save (A:90, 186). Handling units: pack and unpack.
- The stored revoke reason of the 35 role grants is wrong; correcting it is a database write.

**5. Checks without writing**

- Sign in with a user who has fewer rights: what they see, plant limits and pattern limits, list totals (A:1812), invoice release outside the own sales organisation (A:2832), the priority list for a maintenance user, `roleRights` (NC-2).
- With such a user also: list filters and customer defaults (A:618, 733, 1102), quarantine label filter (A:1967), notifications as a display-only user (A:3495). The comparison of all role assignments with SAP is BLOCKED.
- Ended session, update page and shutdown (A:539); browser checks of audit fixes 5, 6, 7 and 9; login page, printing, downloads and phones (NC-3); the screens at 1,024 pixels by eye (NC-5); the dry-run E2E scripts with an SAP sign-in.
- Own drawing approve or reject (A:153); a label for a receipt with several deliveries (A:2759); quarantine label with 17 batches whose retest date is after expiry; a second user keeps working after another signs out; one check with a real screen reader.
- Server: rehearse a rollback (A:2015); `docker compose stop` during an SAP call (A:2518). Before the RFC pool is ever turned on: check it for connection leaks and after a long idle time.

**6. Code, Low**

- Control keys, units and item categories are fixed in `MaintenanceOrderDetail.controller.js:41-57`, not read from SAP.
- Small, not checked again: large files (A:1154); fixed English messages in the create screens of sales order, inquiry and delivery without reference, PM texts not in i18n and the inquiry create address (A:2162, 2199); display transaction for reconciliation (A:1192); decision 4 of the F4/F8 note (A:345); one Codex reply check after 2027-01-11 (A:1223); `ATINN` numbers if production uses another client (A:104); 10 red SAP round-trip routes, H-E (A:1209); parallel `USOBHASH` reads; effect of the 30 s timeout on slow reads; emphasis of Create on the purchase order list.
- When there are thousands of returns: let SAP sort them. When `pacote` and `@sap/cds-dk` use `tar` 8: update them.
- Mac only: the local `backend` container still runs code from before the AI removal (rebuild it); the image `saps4hana-mm-agent` is unused; the owner removes the AI keys from the local settings files and revokes them at the providers.

## Changes Log

### 2027-01-02 15:10 IST — Live `ea6f839d` production closure, read-only PostgreSQL audit & PFCG findings — PASS (documentation only; zero code/SAP changes)

- **REASON:** record final deployment verification, remote read-only PostgreSQL audit, and SAP PFCG review findings after `ea6f839d7b35-20270102150310` went live on `sapserver`.
- **CI & DEPLOY EVIDENCE:**
  - PR #185 (`54c260ae` → `422b5425`): CI `53278375870` **success** (`8/8` Jest shards incl. `passwordRestart`/`httpRestart` timeout/serialization fix, `5/5` E2E groups).
  - PR #186 (`422b5425` → `ea6f839d`): CI `53278855672` + CodeQL `53278850559` **success**.
  - `main` push `ea6f839d`: CI `53278886275` (`Backing up /opt/sap...` `09:33:05Z`, `previous: 1d7a782e`, `release ea6f839d7b35-20270102150310 in backend-2` `09:34:20Z`) + CodeQL `53278885475` (`python`, `actions`, `javascript-typescript`) **success**.
  - `git fetch origin` synced local refs (`origin/stable`: `54c260ae`, `origin/development`: `422b5425`, `origin/main`: `ea6f839d`).
- **LIVE READ-ONLY UI & API CHECKS (`0` unexpected errors/warnings):**
  - `/version` (`200`): `ea6f839d7b3566a73da84c51caafcdcee46867ea` / `ea6f839d7b35-20270102150310`.
  - `getPermissions()` (`200`): `15/15` actions `exact: true`, zero empty `roles`.
  - `getRouteAccess()` (`200`): `30` entries; `open: true` only for `login`/`default`/`dashboard`; `ordersDueForDelivery` under `section: "le"`, `open: false`.
  - `#/dashboard/le`: `sectionLE` visible, `tileLEOrdersDueForDelivery` `Loaded` (`1340`). `#/dashboard/sd`: `tileSDOrdersDueForDelivery` absent (`exists: false`). `#/dashboard/sap-logs`: `200`, `208` SM21 rows. `GET /odata/v4/authorization/SapSyncStates`: `403` SoD.
- **REMOTE POSTGRESQL READ-ONLY AUDIT (`saps4hana-postgres`, `default_transaction_read_only=on`):**
  - `sapsyncstate` (`sap-user-sync`): `laststatus = 'ok'`, `lasttransport = 'rfc_full'`, `lastfullsyncat = lastfullsyncstatus('ok') / lastverifiedfullsyncokat = lastsuccessat = 2027-01-02 09:38:10.663`, `consecutivefailures = 0`, `lasterror = ''`.
  - `authorizationpolicy`: `__INTERNAL_AUTHZ_CACHE_VERSION__` present (`edc6baf9-e0e0-4f2c-bae5-76fa28956444`).
  - Counts: `sapuserdirectory: 284`, `userrole: 369` (`330` ACTIVE, `39` REVOKED), `userscope: 3,225`, `sapsyncrun: 17,181`; `MaintenanceApprover` seed `role: 1`, `right: 1`, `roleright: 1`.
  - Active role counts: `PurchasingManager: 96`, `SalesManager: 74`, `MaintenanceUser: 71`, `WarehouseClerk: 51`, `SalesRepresentativeNoBilling: 16`, `MaintenanceViewer: 15`, `Viewer: 4`, `SalesRepresentative: 2`, `Admin: 1`. `0` active for `SecurityAdmin`, `SecurityAuditor`, `BusinessAdmin`, `SapLogsReader`, `MaintenanceApprover`, `WarehouseManager`. `71` active directory users have `0` active app roles (now shown `dashboardNoModulesStrip`).
- **SAP BASIS PFCG REVIEW FINDINGS (all `74` `SalesManager` rows are `SAP_SYNC`, org-scoped `5`–`18` rows each):**
  - Review `AGR_1251` (`V_VBRK_VKO`, `V_VBRK_FKA`, `ACTVT` `06`/`19`) and `AGR_TCODES` (`VF11`, `VFX3`) on `Z_SALES_GROUP_L1` (`6` solo), `Z_SALES_GROUP_L2` (`14` solo), `Z_SALES_GROUP_L3` (`19` solo), `Z_SD_INVOICE` (`9` solo), `Z_F0859` (`7` solo), and `ZAETHER_SALE_PROCESS` (`1` solo, derives both `PurchasingManager` and `SalesManager`).
  - Bonus observations: PP/MM roles (`ZPP_MANAGER_1110`, `ZPP_OPERATOR_1110`, `ZMM_PUR_STR_ENG_HOJIWALA`) carry `LT10`/`LT01` deriving `WarehouseClerk`; `ZSD_SHIPMENT`, `ZLOG_SRV_PO_LOGISTICS`, `Z_F0842A`, `Z_PURCHASE_GROUP_L1/L2/L3` derive `PurchasingManager`; `ZSAP_ALL`/`ZSAP_ALL_DISPLAY` safely capped at `MaintenanceViewer`.
- **CHANGED:** `WORKSTATUS.md` only.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — live production UI, API, CodeQL, CI, and PostgreSQL read-only checks.
- **NEXT:** optional SAP Basis review of PFCG roles above, optional `SecurityAdmin` governance bootstrap, and optional commit/push of this `WORKSTATUS.md` entry.

### 2027-01-02 14:50 IST — Implement `design-1-4` (`SapSyncState` `lastFullSyncStatus` & `lastVerifiedFullSyncOkAt`) — PARTIAL (local verified; not committed/pushed/deployed)

- **REASON:** resolve EGM Round 1 non-blocking follow-up `design-1-4` / `codebase-1-1`: prevent stale `SAP_SYNC` suppression from oscillating on subsequent `http_userservice` (`degraded`) runs after a verified full RFC sync, and re-suppress cleanly if a subsequent full sync fails.
- **CHANGED:**
  - `db/auth/authorization-schema.cds`: added additive nullable/defaulted columns `lastFullSyncStatus : String(20) default ''` and `lastVerifiedFullSyncOkAt : Timestamp` to `SapSyncState` (no SQL view; OData projection only).
  - `test/integration/deployedSchema.json`: added `lastFullSyncStatus` and `lastVerifiedFullSyncOkAt` to `saps4hana_authorization_SapSyncState`.
  - `srv/authorization/userRoleSync.js`: sets `lastFullSyncStatus = 'ok'` and `lastVerifiedFullSyncOkAt = nowIso` on verified full RFC snapshots (`isFullSnapshot && transport !== 'http_userservice' && statusLabel === 'ok'`), preserves both on HTTP fallback and targeted delta runs, and sets `lastFullSyncStatus = 'error'` on failed full snapshots (`forceFull || isFullSnapshot`).
  - `srv/auth/authorization/capEnforcer.js`: `readSapSyncState()` selects the 2 new columns; `_shouldSuppressStaleSapRoles()` lifts suppression strictly when `lastFullSyncStatus === 'ok' && lastVerifiedFullSyncOkAt > session.createdAt` (fails closed on missing/legacy `null` state until the first verified full RFC sync runs after deploy).
- **BACKUP & ROLLBACK:** additive columns only (`default ''` / nullable `Timestamp`); `deploy-sapserver.sh` runs `./backup.sh` before startup DDL migration. Older release `1d7a782e` ignores the extra columns safely, so `tools/docker/stack.sh back` requires no DB downgrade.
- **TEST DECISION:** TEST UPDATED — `test/unit/auth/authorizationMatrixRegression.test.js` (`397` L: added HTTP-degraded no-oscillation + failed-full-sync re-suppression assertions), `test/unit/auth/authorization/userRoleSyncFullCycle.test.js` (direct assertions on `syncAllSapUsersAndRoles()` for HTTP/RFC/failed-full transitions).
- **TESTED:**
  - `npx cds compile srv/ --to json > /dev/null`: PASS (`cds-mcp` unavailable in this environment; fell back to repo `*.cds` files + `cds compile`).
  - `npm run lint`: PASS (`0` errors, `0` warnings).
  - `git diff --check`: PASS.
  - Targeted Jest (`authorizationMatrixRegression`, `userRoleSyncFullCycle`, `userRoleSync`, `permissionsMatchCds`): PASS (`4/4`, `61/61`, `2.405 s`).
  - `npx jest test/integration/retainedTables.test.js --verbose=false`: PASS (`1/1`, `4/4`, `4.916 s`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=8 --verbose=false`: PASS (`439/439` suites, `5,843` passed, `13` skipped, `33.307 s`; lines `98.15%`, statements `96.61%`, branches `85.14%`, functions `95.64%`).
  - `npm run test:coverage -- --verbose=false`: PASS (`499/499` suites, `6,527` passed, `13` skipped, `86.268 s`; lines `98.64%`, statements `97.34%`, branches `86.33%`, functions `98.23%`; `capEnforcer.js` `96.15%` lines, `userRoleSync.js` `95.16%` lines).
  - `npm run scan:secrets` & `repoHygiene.test.js`: run post-edit below.
- **NOT VERIFIED:** live PostgreSQL schema upgrade on `sapserver` (not deployed); `ui5lint`/`ui5 build`/Playwright E2E not re-run (no `app/` files modified).
- **NEXT:** owner approves committing/pushing `design-1-4` + prior `WORKSTATUS.md` live-proof entry on `stable` (then PR → `development` → `main` to deploy).

### 2027-01-02 14:45 IST — Live post-deployment read-only verification on `sapserver` (`1d7a782e`) — PARTIAL (2 real user profiles verified live; remote DB SQL audit & optional non-PM/gov spot-checks pending)

- **REASON:** record live production verification of `D1–D12` (`13b6a31d`) + Round 1 EGM hotfix (`477d6a3f`) deployed as `1d7a782e5473-20270102143850`, and refresh stale local git tracking refs.
- **DEPLOY & CI EVIDENCE (GitHub Actions, read-only via `gh`):**
  - PR #181 (`13b6a31d` → `86b4f7f1`): CI `53272067974` **success** (`20/20` active, `0` annotations); PR #182 (`86b4f7f1` → `5390457f`): CI `53272534551` + CodeQL `53272530293` **success**; `main` push `5390457f`: CI `53272621488` (deployed `backend-2`) + CodeQL `53272621497` **success**.
  - PR #183 (`477d6a3f` → `4c5b73e2`): CI `53274345501` **success**; PR #184 (`4c5b73e2` → `1d7a782e`): CI `53276158605` + CodeQL `53276154131` **success**; `main` push `1d7a782e`: CI `53276213006` (`Backing up /opt/sap...` `09:08:45Z`, `previous: 5390457f`, `Deploy complete: ... release 1d7a782e5473-20270102143850 in backend.` `09:10:01Z`) + CodeQL `53276212432` **success**.
- **LOCAL GIT REFS:** ran `git fetch origin` (`origin/development`: `405147d0 → 4c5b73e2`, `origin/main`: `f519abaa → 1d7a782e`, `origin/stable`: `477d6a3f`).
- **LIVE READ-ONLY BROWSER VERIFICATION (zero writes, zero cookies/tokens logged):**
  - `GET /version`: `200`, `{"version":"1d7a782e5473067cc2b13f8ae53fc465aafdeb66","release":"1d7a782e5473-20270102143850"}`.
  - `GET /odata/v4/auth/getPermissions()`: `200`, all `15/15` actions return `"exact": true` with non-empty `roles` (incl. `pmApproveRequisition: ["Admin","MaintenanceApprover"]`).
  - `GET /odata/v4/auth/getRouteAccess()`: `200`, `30` entries; `open: true` solely for `login`, `default`, `dashboard` (all other `27` entries `open: false`); `ordersDueForDelivery` under `section: "le"`; `sectionUserMaster` (`["Admin"]`, `open: false`); `sectionSapLogs` (`["Admin","SapLogsReader"]`, `open: false`).
  - **Profile 1 — `MIHIR` (`MaintenanceUser`, `S4HANA_DEV - Client 220`, hard reload):** sidebar shows only `Overview` + `Plant Maintenance (PM)`; Overview shows only `Plant Maintenance (PM)` (`58338` orders, `53613` notifications, `Loaded`); `Supply Chain & Sales`, `Administration`, disabled `Create Sales Order` tile, and `dashboardNoModulesStrip` hidden (`domRendered: false`). `0` console errors/warnings; `58/58` HTTP `200`/`304`.
  - **Profile 2 — `KHUSHAL` (`Admin`, `PurchasingManager`, `SalesManager`, `SapLogsReader`, `Viewer`, `S4HANA_DEV - Client 220`):** `12/12` dashboard metrics `status: "ok"`; sidebar `9/10` visible incl. `sideNavLE`, `sideNavUserMaster`, `sideNavSapLogs` (`sideNavRoleRights` hidden); Overview `3/3` panels (`8/8` Supply Chain, `2/2` PM, `2/3` Admin with `tileOverviewRoleRights` hidden); `#/dashboard/user-master` loaded `Showing 284 of 284 users` (`234` active, `50` locked); `#/admin/role-rights` **blocked & redirected** to `#/dashboard`. `0` console errors/warnings; `67` requests, `0` HTTP errors `>= 400`.
- **CHANGED:** `WORKSTATUS.md` only.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — live read-only browser verification + prior CI/unit/coverage/17-suite E2E runs.
- **NOT VERIFIED:** remote PostgreSQL all-user SQL audit (`UserRole`/`UserScope`/`SapUserDirectory`/`SapSyncRun`/`authorizationpolicy`/`catalogueseedledger`), backup integrity/decryption drill, optional live spot-checks for `WarehouseClerk`/`SecurityAdmin`/`NONE`.
- **NEXT:** optional remote `psql` read-only audit on `sapserver`, optional non-PM/governance live spot-checks, or `design-1-4` (`SapSyncState` `lastFullSyncStatus`/`lastVerifiedFullSyncOkAt`). Commit/push of this `WORKSTATUS.md` entry awaits owner approval.

### 2027-01-02 14:17 IST — EGM Round 1 authz hotfix (`design-1-1`, `design-1-2`, `design-1-3`, `design-1-5`) — PARTIAL (local verified; not committed/pushed/merged/deployed)

- **REASON:** `/egm-review-loop` Round 1 Goldfish review of `13b6a31d` (already merged via PR #181 `86b4f7f1` / PR #182 `5390457f` and deployed to `/opt/sap` `backend-2` as `5390457f883e-20270102140211`) uncovered 3 real code Blockers and 1 Major DoS risk. User approved the readiness artifact to proceed with the fixes.
- **CHANGED (6 files, plus `WORKSTATUS.md`):**
  - `srv/auth-service.cds`: added `open : Boolean` to `getRouteAccess()` return type (`design-1-1`).
  - `srv/auth/permissions.js`: `effectiveRouteAccess()` sets `open: true` only for `r.open === true` and `open: false` for all protected routes/virtual sections (incl. fail-closed DB error paths); added `250 ms` per-cache `WeakMap` throttle on `AuthorizationPolicy` shared version reads in `_readEffectivePolicyMap()` (reset when `cache.version` changes; errors never cached) (`design-1-1`, `design-1-5`).
  - `app/fiori-app/webapp/service/AuthUserHelper.js`: `can()` returns `false` for `ACTION_EXACT[sAction] === true` with empty `roles`; `setRouteAccess()` stores `open: oEntry.open === true`; `canOpenRoute()` allows only `oEntry.open === true` or `(oEntry.roles.length > 0 && hasAnyRole(...))` (`design-1-1`, `design-1-2`).
  - `srv/auth/authorization/capEnforcer.js`: extracted shared `_shouldSuppressStaleSapRoles(req, readers)` (called in both `applyDatabaseUserRolesMiddleware()` and `_resolveCallerRoles()`); updated `readers.readUserRoles(principalId, options)` and `AuthorizationEngine` wrapper to forward `{ excludeSources: ['SAP_SYNC'] }` so all 11 `@requires: 'authenticated-user'` services and `readableResources()` enforce suppression (`design-1-3`).
  - `test/unit/auth/permissionsMatchCds.test.js`: refreshed `srv/auth/permissions.js` SHA-256 `1526fc5b1a133e64bf556f38815429e13bdd9ff3fcaf844583b35c026cf08d22` → `3eb4fc62878ffabd743c7b220660c2bff9c28e32fe0f2675d17042623c3f8fd7`.
  - `test/unit/auth/authorizationMatrixRegression.test.js` (`381` lines): added tests for UI fail-closed `can()`/`canOpenRoute()` on DB missing/error/full revocation, `AuthorizationPolicy` 250 ms version-check throttle (+ `bumpVersion` override), and `readableResources()`/`authorizeCapRequest()` stale `SAP_SYNC` suppression + recovery.
- **TEST DECISION:** TEST UPDATED — `test/unit/auth/authorizationMatrixRegression.test.js`, `test/unit/auth/permissionsMatchCds.test.js`.
- **TESTED:**
  - `npx cds compile srv/ --to json > /dev/null`: PASS.
  - `npm run lint`: PASS (`0` errors, `0` warnings).
  - `npm --prefix app/fiori-app run lint` (`ui5lint`): PASS (`0` findings).
  - `npm --prefix app/fiori-app run build`: PASS (`1.27 s`).
  - `npm run scan:secrets`: PASS (`0/1265` pre-`WORKSTATUS.md` edit; re-run post-edit).
  - `git diff --check`: PASS.
  - Targeted Jest (`authorizationMatrixRegression`, `permissionsMatchCds`): PASS (`2/2`, `45/45`, `1.522 s`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=8 --verbose=false`: PASS (`439/439` suites, `5,843` passed, `13` skipped, `34.931 s`; lines `98.15%`, statements `96.61%`, branches `85.14%`, functions `95.64%`).
  - `npm run test:coverage -- --verbose=false`: PASS (`499/499` suites, `6,527` passed, `13` skipped, `84.479 s`; lines `98.64%`, statements `97.34%`, branches `86.31%`, functions `98.23%`; `permissions.js` `98.39%` lines/`100%` funcs, `capEnforcer.js` `96.15%` lines/`97.97%` funcs, `auth-service.js` `100%` lines).
  - `npm run test:e2e:sap-free`: PASS (**`17/17`**, `0` failed, `2m50s`).
- **CI EVIDENCE FOR PRIOR `13b6a31d`:** PR #181 (`53272067974`) `success` (`20/20` active, `0` annotations); PR #182 (`53272534551`, CodeQL `53272530293`) `success`; `main` push `5390457f` (`53272621488`, CodeQL `53272621497`) `success`, deployed `5390457f883e-20270102140211` in `backend-2`. Local `origin/development` and `origin/main` refs are stale (`git fetch origin` pending).
- **NOT VERIFIED:** remote PostgreSQL all-user audit (`UserRole`/`UserScope`/`SapUserDirectory`/`SapSyncRun`/`authorizationpolicy`/`catalogueseedledger`), backup integrity/decryption drill, live post-deploy visual check, and live `verifyShellScreens.e2e.js`.
- **NEXT:** owner approves commit/push of this hotfix to `stable` → PR to `development` → PR to `main` (deploy), and runs the read-only `psql`/endpoint checks in `pre_merge_readiness_13b6a31d.md` on `sapserver`. Optional interim rollback to `2fa1519a` via `cd /opt/sap && tools/docker/stack.sh back` before another deploy evicts it. Note: `design-1-4` (persisting `lastFullSyncStatus`/`lastVerifiedFullSyncOkAt` separately in `SapSyncState`) stays recorded as an open non-blocking follow-up.

### 2027-01-02 13:53 IST — System-wide Fiori module access & authorization root-cause remediation (`D1–D12`) — PARTIAL (local verified; not committed/pushed/deployed; remote server DB rows NOT VERIFIED)

- **REASON:** user authorized fixing all confirmed defects `D1–D12` from the system-wide authorization audit (triggered by missing module tiles on the deployed Fiori dashboard for non-Admin roles such as `MIHIR` / `MaintenanceUser`). Scope excludes commits, pushes, merges, deployments, user-specific workarounds, blanket grants, and SAP PFCG writes.
- **READ-ONLY BASELINE (earlier in session):** live read-only browser check of the deployed server showed `MIHIR` (`MaintenanceUser`, `S4HANA_DEV - Client 220`, 57/57 HTTP 200, 0 console errors) received accurate PM metrics (`58,338` orders, `53,079` notifications) while Overview displayed only an expanded Supply Chain panel with 1 disabled `Create Sales Order` tile and 0 PM tiles. Verified `SEED_MISMATCHES: []` between `saps4hana.authorization-RoleRight.csv` and `srv/auth/permissions.json`.
- **CHANGED (`D1–D12`):**
  - `srv/auth/permissions.json`: moved `ordersDueForDelivery` from `"section": "sd"` to `"section": "le"` (`D4`).
  - `srv/auth/permissions.js`: added `VIRTUAL_SECTION_ROUTES` (`sectionUserMaster` → `user-master`/`UserManagementService`, `sectionSapLogs` → `sap-logs`/`SapLogsService`), `expandImpliedReaders()`, DB-aware `_readEffectivePolicyMap()` (shared `AuthorizationPolicy` version via `AuthorizationCache`), `effectiveActionRoles()`, and `effectiveRouteAccess()`; fails closed to `[]` when DB is unavailable or throws in database/hybrid mode (`D5`/`D6`).
  - `srv/auth-service.cds`, `srv/auth-service.js`: added `exact : Boolean` to `getPermissions()` and wired `getPermissions` / `getRouteAccess` to `effectiveActionRoles({ db, cache })` / `effectiveRouteAccess({ db, cache })` (`D5`).
  - `srv/auth/authorization/capEnforcer.js`: added cached `readSapSyncState` reader (`sap-sync-state`, `__catalog__`, `latest`); lifts `session.sapRoleLookupUnavailable` suppression **only** when `lastStatus === 'ok'`, `lastTransport` matches `/^rfc_/i`, and `Date.parse(lastFullSyncAt) > Number(session.createdAt)` (`D7`).
  - `srv/authorization/role-rights/roleManagement.js`: expanded `getRoleMatrix()` rights with `withImpliedRoles([role.code])` so `Admin` includes `SapLogsService` (`D8`).
  - `srv/authorization/role-rights/assignmentManagement.js`: switched `applyAssignUserRole` truncation to `EXTERNAL_ROLE_NAME_MAX` (`2000`) and wrapped `getPrincipalAssignments()` `activeRoles` with `withImpliedRoles(...)` so `Admin` includes `SapLogsReader` (`D8`/`D9`).
  - `srv/auth/authorization/policyValidator.js`: removed stale `CATALOGUE_EXTRA_ROLES = new Set(['BusinessAdmin'])`, exported `EXTERNAL_ROLE_NAME_MAX = 2000`, replaced `.slice(0, 80)` (`D9`/`D12`).
  - `srv/integration/s4hana/sapServiceRegistry.js`: added `MaintenanceApprover` to `ROLE_SAP_ENTITLEMENTS` (`primaryOData: []`, `primaryRfc: ['BAPI_REQUISITION_GETRELINFO', 'BAPI_REQUISITION_RELEASE_GEN']`) (`D12`).
  - `app/fiori-app/webapp/service/AuthUserHelper.js`, `app/fiori-app/webapp/service/AuthService.js`: added `ACTION_EXACT` tracking so DB-derived `exact: true` entries never implicitly append `Admin`; `login()` awaits `loadPermissions()` (`D5`/`D11`).
  - `app/fiori-app/webapp/view/App.view.xml`, `app/fiori-app/webapp/controller/AppShellNavigationManager.js`, `app/fiori-app/webapp/controller/AppShellRouteTitleManager.js`: added `sideNavLE` (`key="le"`, `visible="{auth>/section/le}"`), switched `sideNavAdministration`/`sideNavUserMaster`/`sideNavSapLogs`/`sideNavRoleRights` and `isAdmin`/`canReadLogs`/`canOpenAdminNav` strictly to `auth>/section/*`, mapped `SECTION_BY_ROUTE_PREFIX.le` to `'le'` (`D4`/`D6`).
  - `app/fiori-app/webapp/controller/Dashboard.controller.js`, `app/fiori-app/webapp/view/Dashboard.view.xml`, `app/fiori-app/webapp/i18n/i18n.properties`, `app/fiori-app/webapp/i18n/i18n_en.properties`: added `le` to `SECTIONS`, uniform `auth>/section/<sSection> === true` guard, `onSelectTabLE`/`PM` and admin nav handlers, `dashboardNoModulesStrip`, `panelCategoryPM`, `panelCategoryAdmin`, `sectionLE` (`tileLEOrdersDueForDelivery`), `visible=` bindings on `panelCategorySupplyChain`, `tileOverviewCreateSalesOrder`, `tileSDCreateOrder`, `btnMMCreatePO`, and matching i18n keys (`D1`/`D2`/`D3`/`D4`/`D11`).
- **SECURITY DIGESTS REFRESHED (`test/unit/auth/permissionsMatchCds.test.js`):**
  - `srv/auth/permissions.json`: `9fae1bf22cb5946b8026c30304355764ce59bc87d51bc077b7010466805af2aa` → `47a8c7fafdf87b4449d1ac56cb865288c5eea08a162164596d40cddd43b47e79`
  - `srv/auth/permissions.js`: `a26c614c880d0939cea1ff432135ab0f336ca400ecb8dcc4f2dadaaf0b7240e8` → `1526fc5b1a133e64bf556f38815429e13bdd9ff3fcaf844583b35c026cf08d22`
- **TEST DECISION:** TEST ADDED + TEST UPDATED — added `test/unit/auth/authorizationMatrixRegression.test.js` (`286` lines, covering all 15 roles + `NONE` + multi-role, live DB grant/revoke incl. `Admin`, fail-closed DB errors, `capEnforcer` RFC recovery, implied roles, `2000`-char `externalRoleName`, `MaintenanceApprover`, and `Dashboard.view.xml` `visible=` bindings); updated `permissionsMatchCds.test.js` (upgraded dashboard check to require `visible=`, updated `sections()` for `le`/`user-master`/`sap-logs`, refreshed 2 SHA-256 digests), `frontendAdminRoleLists.test.js`, `AppController.test.js`, `dashboardViewBindings.test.js`, `dashboardControllerHelper.js`, `dashboardRouting.test.js`, `adminDashboardDetailPane.test.js`, `assignmentManagementReads.test.js`, `test/integration/authorization/authorizationServiceApi.test.js` (line 415 expects `['Admin', 'SapLogsReader', 'WarehouseClerk']`), `test/e2e/shell/verifyShellScreens.e2e.js` (line 164 maps `le/orders-due` to `le`), and `test/e2e/negative/verifyRoleMatrix.e2e.js` (added `sideNavLE: 'le'` to `NAV_SECTIONS`), and `test/e2e/negative/verifyNegativeUi.e2e.js` (`B18` checks `dashboard/sd: 6`, `dashboard/le: 1`, and `dashboard/le` subtitles).
- **TESTED:**
  - `npx cds compile srv/ --to json > /dev/null`: PASS.
  - `npm run lint`: PASS (`0` errors, `0` warnings).
  - `npm --prefix app/fiori-app run lint` (`ui5lint`): PASS (`0` findings).
  - `npm --prefix app/fiori-app run build`: PASS (`1.29 s`).
  - `npm run scan:secrets`: PASS (`0` secrets in `1265` tracked files prior to this `WORKSTATUS.md` edit; re-run post-edit).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=8 --verbose=false`: PASS (`439/439` suites, `5,841` passed, `13` skipped, `37.024 s`; lines `98.15%`, statements `96.61%`, branches `85.12%`, functions `95.64%`).
  - `npm run test:coverage -- --verbose=false`: PASS (`499/499` suites, `6,525` passed, `13` skipped, `75.743 s`; lines `98.64%`, statements `97.33%`, branches `86.29%`, functions `98.23%`; `auth-service.js` `100%` lines, `permissions.js` `98.33%` lines/`100%` funcs, `capEnforcer.js` `96.12%` lines/`97.93%` funcs, `role-rights` `98.53%` lines, `sapServiceRegistry.js` `100%` lines). Note: initial run failed 1 assertion (`authorizationServiceApi.test.js:415`, fixed for `SapLogsReader` implied role) before passing `499/499`.
  - `npm run test:e2e:sap-free`: `16/17` PASS in parallel run (`2m53s`, including all 4 `Role matrix` shards with `sideNavLE`, `Administration menu`, `Write authorization`, `Roles & Rights admin UI`, `PM order/notification actions`, `MIB`/`Quarantine labels`). Initial failure: `Negative UI paths, part 1` `B18` (`#/dashboard/sd: 6 of 7 tiles show 24810`). After updating `B18` in `verifyNegativeUi.e2e.js` (`dashboard/sd: 6`, `dashboard/le: 1`, `dashboard/le` subtitles), standalone `verifyNegativeUi({ part: 0 })` passed (`PART1: PASS []`, `44 s`).
  - `git diff --check`: PASS.
- **ERRORS/BLOCKERS:** `ui5-mcp` (404 CDN for `1.136.5/resources/sap-ui-version.json`) and `cds-mcp` (connection closed JSON parse error) unavailable; fell back to local repo inspection, `cds compile`, and `ui5lint`.
- **NOT VERIFIED:**
  - Live remote server PostgreSQL `UserRole` / `UserScope` / `SapUserDirectory` / `SapSyncRun` rows for all users (no SSH/DB credentials here; check via **Administration → Roles & Rights → Users** as `SecurityAdmin`).
  - Standalone `verifyShellScreens.e2e.js` against a live server with `testUsers` `CDS_CONFIG` (not run here).
  - Post-deployment visual verification on the deployed server (no deploy performed).
- **ASSUMPTIONS:** remote server runs the same schema/seeds as this repo; moving `ordersDueForDelivery` to `le` preserves all backend `OutboundDeliveryService` authorizations and only separates UI navigation.
- **NEXT:** owner reviews diff, checks live remote user/role assignments as `SecurityAdmin`, approves commit/push/deploy if desired, and optionally re-runs `verifyShellScreens.e2e.js` against a `testUsers`-enabled server.

### 2027-01-02 12:59 IST — Fix `test/postgres/redisTls.test.js` `certDir` permissions for Linux CI — PARTIAL (local verified; not committed/pushed, CI re-run pending)

- **REASON:** user reported CI failure (`Jest shards result: failure; checks result: success`). Inspection of GitHub Actions runs `53265900585` (`37ad5291`, `Jest shard 4/8`), `53264587336` (`afca20f2`, `Jest shard 3/5`), and `53140340322` (`45ac9a48`, `Jest shard 3/5`) showed every failure was the same pre-existing `test/postgres/redisTls.test.js` timeout: `TLS Valkey container ... did not become ready within 10000 ms`.
- **ROOT CAUSE:** `fs.mkdtempSync()` creates `certDir` with mode `0o700`. `generateCerts()` chmodded `*.key`, `*.crt`, and `ca.crt` to `0o644` for Valkey uid `999`, but did not chmod `certDir` itself. On Linux `ubuntu-24.04` with `--cap-drop ALL`, the container process lacks `CAP_DAC_OVERRIDE` and cannot traverse a `0o700` host bind-mount owned by the runner uid (macOS VirtioFS masked it locally).
- **CI RUN `53265900585` (commit `37ad5291`, 8 Jest shards / 5 E2E groups):** 7/8 Jest shards passed (`57s`–`110s`), 5/5 E2E groups passed (`admin-shell` `77s`, `wm-labels` `73s`, `role-matrix` `106s`, `negative-ui` `115s`, `pm-actions` `191s`), `UI5 Lint & Build` (`36s`), `Static checks` (`58s`), `Self-hosted image build and smoke test` (`133s`). Only `Jest shard 4/8` failed (`redisTls.test.js`).
- **CHANGED:** `test/postgres/redisTls.test.js`: added `fs.chmodSync(dir, 0o755)` in `generateCerts(dir)` with comment explaining Linux POSIX + `--cap-drop ALL`.
- **TEST DECISION:** TEST UPDATED — `test/postgres/redisTls.test.js`.
- **TESTED:**
  - `npx jest test/postgres/redisTls.test.js --verbose=false`: PASS (`1/1` suite, `3/3` tests, `5.452 s`).
  - `npm run lint`: PASS (`0` errors, `0` warnings).
  - `git diff --check`: PASS.
  - `npm run scan:secrets`: re-run after this edit.
- **NOT VERIFIED:** Linux `ubuntu-24.04` GitHub Actions re-run after this fix (requires commit/push). Note: macOS Docker Desktop VirtioFS masked `0o700` locally, so local pass does not independently reproduce Linux POSIX bind-mount traversal.
- **ASSUMPTIONS:** none.
- **NEXT:** owner decides whether to commit/push this 2-line fix and confirm `8/8` Jest shards pass on GitHub Actions.

### 2027-01-02 12:53 IST — Increased local testing workers and GitHub CI shards — PARTIAL (local verified; not committed/pushed, CI run pending)

- **REASON:** user requested increasing all testing workers and confirmed: 8 workers for local Jest scripts and Playwright E2E default, keeping `ci.yml` per-runner `--maxWorkers=4`, and raising CI shards to 8 Jest shards / 5 E2E groups.
- **CHANGED:**
  - `package.json`: changed `test`, `test:integration`, `test:coverage`, `test:a11y`, and `test:monitoring` to `--maxWorkers=8` (left `test:unit` Jest default and `test:performance` `--runInBand` unchanged).
  - `test/e2e/runAllE2E.js`: changed default `workersArg` (`E2E_WORKERS`) from `4` to `8` (`verifyScreenPerformance` remains serial; `runSapRoundTrips.js` remains serial).
  - `.github/workflows/ci.yml`: expanded `jest-shard` matrix from `[1..5]` to `[1..8]`, pinned `--maxWorkers=4` explicitly in `jest-shard` run command, and split `e2e-shard` group `other` into `admin-shell`, `wm-labels`, and `pm-actions` (5 total groups: `role-matrix`, `negative-ui`, `admin-shell`, `wm-labels`, `pm-actions`).
  - `test/unit/tools/e2eRunner.test.js`: asserted `jest-shard` keeps `--maxWorkers=4 `.
  - `docs/sap-test-classification.md`, `docs/e2e-coverage-matrix.md`, `docs/deployment/docker.md`: updated three-group E2E shard wording to five groups.
- **TEST DECISION:** TEST UPDATED — `test/unit/tools/e2eRunner.test.js`.
- **TESTED:**
  - `npm run lint`: PASS (0 errors, 0 warnings).
  - `npm run scan:secrets`: PASS (`0/1264` files).
  - `npx jest test/unit/tools/e2eRunner.test.js test/unit/tools/e2eCoverageMatrix.test.js test/unit/tools/repoHygiene.test.js test/unit/tools/docsIndex.test.js test/unit/tools/codexInstructionBudget.test.js test/unit/tools/skillLinks.test.js`: PASS (`6/6` suites, `88/88` tests, `1.019 s`).
  - `npm run test:integration && npm run test:a11y && npm run test:monitoring`: PASS (`test:integration` `45/45`, `606`, `28.947 s`; `test:a11y` `1/1`, `4`, `0.097 s`; `test:monitoring` `2/2`, `17`, `3.097 s`).
  - `npm run test:coverage -- --verbose=false`: PASS (`498/498` suites, `6,501 passed, 13 skipped`, `82.527 s`; lines `98.64%`, stmts `97.35%`, branches `86.31%`, funcs `98.21%`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --verbose=false`: PASS (`438/438` suites, `5,817 passed, 13 skipped`, `36.902 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.60%`).
  - `npm run test:e2e:sap-free`: PASS (`17/17`, `2m52s` at `Workers: 8`).
  - `npm test -- --verbose=false`: PASS (`499/499` suites, `6,504 passed, 13 skipped`, `64.226 s`, including `test/performance/servicePerformance.test.js` in `8.829 s`).
- **NOTE:** `npm test` runs `test/performance/servicePerformance.test.js` alongside other workers; it passed here but timing SLAs can be sensitive to load on busy machines (`test:performance` stays `--runInBand`).
- **NOT VERIFIED:** GitHub Actions run with 8 `jest-shard` jobs and 5 `e2e-shard` groups (requires push/PR); non-SAP-free `npm run test:e2e` against live SAP server.
- **ASSUMPTIONS:** none.
- **NEXT:** owner decides whether to commit/push and verify the 8 Jest / 5 E2E CI shards on GitHub Actions.

### 2027-01-02 12:35 IST — User Master & PFCG role-mapping a11y fixes — PASS locally (no commit/push/deploy)

- **REASON:** live Chrome CDP + `ui5-best-practices-accessibility` audit found missing `InvisibleMessage` announcements, required asterisk on disabled role field in edit mode, `DIV` header for `Profiles`, `16px` compact value-help icon hit height, and pre-existing `adminUserSearchField` `labelFor` warning.
- **CHANGED:**
  - `app/fiori-app/webapp/modules/admin/dashboard/AdminUserRoleSection.js`: added `InvisibleMessage.announce()` helper matching `MaintenanceOrders.controller.js` (`Polite` on assign/edit/revoke success and catalog load count; `Assertive` on inline validation errors, catalog load errors, `409` conflicts, and mutation errors).
  - `app/fiori-app/webapp/fragment/AssignUserRoleDialog.fragment.xml`: bound `required="{= ${adminView>/roleDialog/mode} !== 'edit' }"` and added `class="pfcgRoleInput"`.
  - `app/fiori-app/webapp/css/style.css`: scoped `.pfcgRoleInput .sapMInputBaseIconContainer .sapMInputBaseIcon` (`min-height: 1.625rem; line-height: 1.625rem;`) raising compact VHI icon hit height from `16px` to `26px`.
  - `app/fiori-app/webapp/fragment/UserDetailPane.fragment.xml`: replaced `userDetailProfiles` `headerText` with `<headerToolbar><OverflowToolbar><Title ... level="H4" /></OverflowToolbar></headerToolbar>`. Reverted experimental `<HBox>` wrappers around the 5 `ObjectStatus` `FormElement` rows after Chrome caught `ColumnLayout` rejecting `sap.m.HBox` (not `IFormContent`).
  - `app/fiori-app/webapp/view/Dashboard.view.xml`: replaced `labelFor="adminUserSearchField"` with `<Label id="adminSearchLabel">` + `<SearchField ariaLabelledBy="adminSearchLabel" />` (removes pre-existing `FormLabelForMatchesNonExistingIdError` on `__label5`).
  - `app/fiori-app/webapp/i18n/i18n.properties` & `i18n_en.properties`: added `adminRoleCatalogCountAnnouncement={0} SAP roles found.`.
  - `test/unit/admin/adminDashboardListHelper.js` & `test/unit/admin/adminUserRoleUi.test.js`: mocked `sap/ui/core/InvisibleMessage` and added assertions for `required` binding, `.pfcgRoleInput`, `Profiles` `H4`, and `Polite`/`Assertive` announcements.
- **TESTED:** `npm run lint`, `npm --prefix app/fiori-app run lint` (`ui5lint`: 0 findings), `npm --prefix app/fiori-app run build` (`1.16 s`), targeted Jest (`4/4`, `59/59`), unit-only coverage (**438/438, 5,817 passed, 13 skipped, `35.301 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.60%`**), Playwright `verifyUserRoleMapping` (**7/7 PASS, 0 errors**), live Chrome CDP re-audit (`searchFieldA11y` resolved `"Search"`, `Profiles` `H4`, `editInputRequired.ariaRequired: null`, `vhiRect: 32×26`, `focusAfterEsc: Edit validity dates`).
- **REMAINING KNOWN ITEM:** 5 `FormLabelForMatchesNonExistingIdError` entries (`__status3`–`__status7`) persist as upstream SAPUI5 `sap.m.ObjectStatus`-in-`f:FormElement` behavior (`IFormContent` constraint prevents wrapping in `HBox`). Live `BAPI_USER_ACTGROUPS_ASSIGN` write proof remains gated.

### 2027-01-02 12:27 IST — Standalone `verifyShellScreens.e2e.js` auth preflight fix — PARTIAL locally (no commit/push/deploy)

- **REASON:** running `node test/e2e/shell/verifyShellScreens.e2e.js` directly against `http://localhost:4004` (`npm run watch`, without `testUsers` `CDS_CONFIG`) bypassed `runAllE2E.js`'s auth preflight, hammered 9 sub-suites into `401` → `basicAuthThrottle` `429` lockout, and also hit `POST /csp-report (x2)` blocked by `writeGuard.js` because `cds watch` injects `<script src="http://[::1]:35729/livereload.js?snipver=1" async="" defer=""></script>` on `Accept: text/html` responses.
- **CHANGED:**
  - `test/e2e/support/basicAuth.js`: added shared `checkAuthPreflight(baseUrl)` returning actionable guidance for `401` (naming `npm start`, `NODE_ENV=development`, `LOCAL_DEV_PASSWORD`, and `test/testUsers` `CDS_CONFIG`) and `429` (15-min lockout / restart).
  - `test/e2e/runAllE2E.js`: delegated `checkAuthPreflight` to `./support/basicAuth` (preserving `targetUrlArg` fallback and exported name) and removed now-unused `basicAuth` import flagged by ESLint.
  - `test/e2e/shell/verifyShellScreens.e2e.js`: imported `checkAuthPreflight` and ran it in `if (require.main === module)` before launching Playwright.
  - `test/unit/tools/e2eAuthPreflight.test.js`: asserted `npm start` guidance on `401` and added direct test for `sharedCheckAuthPreflight` trailing-slash normalization and network-error (`status: 0`) passthrough.
- **DELIBERATELY UNCHANGED:**
  - `test/e2e/support/writeGuard.js`: stays fail-closed for all non-GET non-`$batch` POSTs (including `/csp-report`).
  - `srv/common/contentSecurityPolicy.js`: CSP policy stays strict (not loosened for `livereload.js`).
  - Out-of-scope sibling standalone `*.e2e.js` entrypoints (`verifyMmScreens`, `verifySdScreens`, `verifyLeScreens`, `verifyWmScreens`, `verifyPmScreens`, etc.): still lack `checkAuthPreflight` in `if (require.main === module)`.
  - User's running `npm run watch` server on `localhost:4004`: untouched.
- **VALIDATION:**
  - `npm run test:e2e:sap-free` (user run on Node `v22.24.0` after reinstalling Playwright Chromium `1200`): **PASS (17/17 suites, 0 failed)**.
  - `curl -s -H "Accept: text/html" http://localhost:4004/fiori-app/webapp/index.html` (READ-ONLY local check): confirmed `cds watch` injects `http://[::1]:35729/livereload.js?snipver=1`, violating `script-src 'self' https://ui5.sap.com`.
  - `node test/e2e/shell/verifyShellScreens.e2e.js`: **PASS (fail-fast exit `1`)** — printed `ERROR: Auth preflight failed with HTTP 401. Start the target dev server with npm start (not npm run watch)...` in `<1s`, no browser launched.
  - `npx jest test/unit/tools/e2eAuthPreflight.test.js test/unit/tools/e2eWriteGuard.test.js test/unit/tools/e2eRunner.test.js test/unit/tools/repoHygiene.test.js --runInBand`: **PASS (4/4 suites, 73/73 tests, `0.779 s`)**.
  - `npm run lint` (`eslint .`): **PASS (`0` errors, `0` warnings)**.
  - `git diff --check`: **PASS**.
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (438/438 suites, 5,816 passed, 13 skipped, `31.291 s`; lines `98.15%`, stmts `96.62%`, branches `85.11%`, funcs `95.6%`)**.
  - `npm run test:coverage`: **PASS (498/498 suites, 6,500 passed, 13 skipped, `109.108 s`; lines `98.64%`, stmts `97.35%`, branches `86.31%`, funcs `98.21%`)**.
- **NOT VERIFIED:** full live `verifyShellScreens.e2e.js` pass against a restarted `npm start` server configured with `NODE_ENV=development`, matching `LOCAL_DEV_PASSWORD`, and `CDS_CONFIG="$(node -p "require('./test/testUsers').cdsConfig")"`.
- **NEXT ACTION:** restart the local server with `npm start` + matching `LOCAL_DEV_PASSWORD` + `test/testUsers` `CDS_CONFIG` (clearing the `429` throttle and omitting `livereload.js`), then re-run `node test/e2e/shell/verifyShellScreens.e2e.js` or `npm run test:e2e`.

### 2027-01-02 12:10 IST — SAP PFCG user-role mapping adversarial review & edge-case fixes — PARTIAL locally (no live SAP write executed; no commit/push/deploy)

- **REASON:** independently audit and break the `12:03 IST` PFCG role-mapping implementation, fix edge-case defects found, and re-verify all gates without executing any live SAP write BAPI.
- **CHANGED:**
  - `app/fiori-app/webapp/modules/admin/dashboard/AdminUserRoleSection.js`: (a) split `_iRoleCatalogSeq` into per-target `_oRoleCatalogSeq[sTargetProperty]` so a debounced `/roleSuggestions` request cannot drop an in-flight `/availableRoles` response or leave `/roleCatalogBusy` stuck `true`; (b) caught transient post-write `_refreshSelectedUserDetail()` errors inside `_submitAssignRole`/`_submitRevokeRole` success branches and applied `applyRoleResultFallback()` (`res.roles`, `res.roleCount`, `res.rolesVersion`) so a committed SAP change is never misreported as failed or left open with a stale `expectedVersion`; (c) added `isProtectedRoleUser(oUser)` (`self`/`connection`) guards in `onOpenAssignRoleDialog`, `onOpenEditRoleDialog`, and `onRevokeUserRole`; (d) cleared `_iRoleSuggestTimer` in `onCloseAssignRoleDialog`; (e) added `_bRoleConfirmOpen` to prevent stacked duplicate confirmation dialogs.
  - `app/fiori-app/webapp/modules/admin/dashboard/AdminUserFormatters.js`, `app/fiori-app/webapp/i18n/i18n.properties`, `app/fiori-app/webapp/i18n/i18n_en.properties`: fixed `formatAdminRoleSource` so unknown non-empty `orgFlag` values render `Indirect ({0})` (`adminRoleSourceIndirect`) instead of falling back to `"Direct"` while Edit/Revoke buttons are disabled.
  - `srv/integration/s4hana/admin/UserRoleCoordinator.js`: normalized `roleName` case in `buildNextRowsForAssign`, `buildNextRowsForRevoke`, and `applyRoleChange`; strengthened `verifyUnrelatedDirectRolesPreserved` to also detect unexpected extra/duplicate unrelated direct rows (`sig.endsWith('|')` remaining in `afterCounts`) while tolerating newly derived indirect rows (`ORG_FLAG` non-empty) from composite role assignments.
  - `test/unit/admin/userRoleCoordinator.test.js` (`384` lines) and `test/unit/admin/adminUserRoleUi.test.js` (`277` lines): added unit tests covering unexpected extra/duplicate unrelated direct rows, tolerated derived indirect row (`C`), lowercase `roleName` normalization, `formatAdminRoleSource('M')`, concurrent value-help/suggest sequence isolation, post-write refresh GET failure fallback, `self` handler guards, and stacked confirm-dialog prevention.
- **VERIFIED (TEST DECISION: TEST UPDATED):**
  - `npx cds compile srv/`, `npm run lint`, `npm --prefix app/fiori-app run lint` (`ui5lint`: 0 findings), `npm --prefix app/fiori-app run build` (`1.19 s`) — **PASS**.
  - Targeted Jest (13 suites: `userRoleCoordinator`, `adminUserRoleHandler`, `adminUserRoleUi`, `userRoleCatalogReader`, `userManagementAdapterRoles`, `userManagementServiceWiring`, `UserDetailReader`, `userRoleManagement`, `userManagement`, `namesForScreenReaders`, `e2eCoverageMatrix`, `e2eRunner`, `repoHygiene`) — **PASS (13/13, 231/231 passed, `3.596 s`)**. All 7 admin unit test files `<= 500` lines (max `384`).
  - Playwright `verifyUserRoleMapping` against `startIsolatedServer()` (SAP-free, write guard on, runtime `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` override because default Playwright `chromium-1200` binary does not exist on disk) — **PASS (7/7 checks, 0 errors)**.
  - Unit-only coverage (`npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`) — **PASS (438/438 suites, 5,815 passed, 13 skipped, `33.994 s`)**: lines `98.15%`, statements `96.62%`, branches `85.11%`, functions `95.60%`.
  - Full `npm run test:coverage` — **PASS (498/498 suites, 6,499 passed, 13 skipped, `104.964 s`)**: lines `98.64%`, statements `97.35%`, branches `86.31%`, functions `98.21%`.
  - Post-edit `scan:secrets`, hygiene suites, and `git diff --check` re-run immediately below.
- **BLOCKED / NOT VERIFIED:**
  - Live SAP write BAPI (`BAPI_USER_ACTGROUPS_ASSIGN` Tier C round trip) NOT executed — pending least-privilege RFC auth confirmation (`SAP_ALL` still active on connection user) and explicit per-call written "go".
  - Full `verifyShellScreens.e2e.js` (non-mocked live SAP sections) NOT re-run; only `verifyUserRoleMapping` was executed.
  - Default Playwright `chromium-1200` executable is missing locally (`exists: false`); system Chrome was injected at runtime only.
- **NEXT ACTION:** obtain Basis least-privilege RFC role confirmation and explicit per-call written "go" for a non-production `DS4/220` test user/role to run Tier C live assign/edit/revoke read-back proof; reinstall Playwright Chromium (`npx playwright install chromium`) for default CLI E2E runs.

### 2027-01-02 12:03 IST — SAP PFCG user-role mapping review-gap fixes & Playwright E2E — PARTIAL locally (no live SAP write executed; no commit/push/deploy)

- **REASON:** resolve independent-review gaps on read-back verification, fail-fast audit DB check, edit-mode dialog focus, mocked/dry-run Playwright E2E coverage, and final verification gates without executing any live SAP write BAPI.
- **CHANGED:**
  - `srv/integration/s4hana/admin/UserRoleCoordinator.js`: strengthened `verifyUnrelatedDirectRolesPreserved` with multiset count verification on canonical `AGR_NAME|FROM_DAT|TO_DAT|ORG_FLAG` for all unrelated direct roles and all indirect rows (`ORG_FLAG` = `C`/`X`/`E`, including sibling indirect rows sharing `AGR_NAME` with the edited/revoked direct role).
  - `srv/admin/AdminUserRoleHandler.js`: extracted `getAuditDb(req)` and checked it in `executeRoleMutation` BEFORE calling SAP `run()` (fail-fast `500`: `Audit database unavailable; SAP role change aborted before execution`), keeping post-write durable `AuthorizationAuditLog` persistence (`required: true`, `eventType: 'sap_pfcg_role_change'`).
  - `app/fiori-app/webapp/fragment/AssignUserRoleDialog.fragment.xml`: changed XML `initialFocus` fallback from `roleDialogInput` (disabled in edit mode) to `roleDialogValidFrom` (always enabled; passes `namesForScreenReaders.test.js`).
  - `app/fiori-app/webapp/modules/admin/dashboard/AdminUserRoleSection.js`: added `_openRoleDialogWithFocus(sFocusId)` calling `oDialog.setInitialFocus(oTarget)` before `oDialog.open()` (`roleDialogInput` for `assign`, `roleDialogValidFrom` for `edit`).
  - `test/unit/admin/userRoleCoordinator.test.js` (`360` lines), `test/unit/admin/adminUserRoleHandler.test.js` (`270` lines), `test/unit/admin/adminUserRoleUi.test.js` (`184` lines): added tests for changed unrelated `FROM_DAT`/`TO_DAT`, missing/altered `C`/`X`/`E` indirect rows, duplicate indirect count mismatch, sibling indirect row preservation/failure on direct revoke, no-adapter-call when audit DB is missing/invalid before `run()` plus post-write fail-closed guard, and dynamic `setInitialFocus` for both modes.
  - `test/e2e/shell/verifyShellScreens.e2e.js`: added & exported `verifyUserRoleMapping(baseUrl)` (wired into `verifyShellScreens()`, SAP stubbed, write guard on) covering display/source/validity, indirect `C`/`X`/`E` read-only guard, assign via `TableSelectDialog` value help + `roleDialogInput` focus, edit validity + `roleDialogValidFrom` focus, revoke direct role preserving sibling indirect row, `409` stale `rolesVersion` conflict refresh + retry, and duplicate-submit guard.
  - `docs/e2e-coverage-matrix.md`: updated `dashboard` route row with `verifyUserRoleMapping` mocked/dry-run Playwright E2E result while keeping SAP round trip `🔴` (`Tier C pending (2027-01-02)`).
- **VERIFIED (TEST DECISION: TEST UPDATED + Playwright E2E added):**
  - `npx cds compile srv/`, `npm run lint`, `npm --prefix app/fiori-app run lint` (`ui5lint`: 0 findings), `npm --prefix app/fiori-app run build` (`1.18 s`) — **PASS**.
  - Targeted Jest (13 suites: `userRoleCoordinator`, `adminUserRoleHandler`, `adminUserRoleUi`, `userRoleCatalogReader`, `userManagementAdapterRoles`, `userManagementServiceWiring`, `UserDetailReader`, `userRoleManagement`, `userManagement`, `namesForScreenReaders`, `e2eCoverageMatrix`, `e2eRunner`, `repoHygiene`) — **PASS (13/13, 229/229 passed, `3.949 s`)**. All 7 unit test files under `test/unit/admin/` verified `<= 500` lines (max `360`).
  - Playwright `verifyUserRoleMapping` against `startIsolatedServer()` (SAP-free, write guard on, system `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` passed at runtime because Playwright cache `chromium_headless_shell-1200` is missing its binary) — **PASS (7/7 checks, 0 errors)** after updating step 7 to await POST interception (`onAssignIntercepted`) instead of fixed `200 ms` delay before MessageBox close animation completed.
  - Unit-only coverage (`npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`) — **PASS (438/438 suites, 5,813 passed, 13 skipped, `34.521 s`)**: lines `98.15%`, statements `96.62%`, branches `85.13%`, functions `95.60%` (statements/branches/functions below 98%).
  - Full `npm run test:coverage` — **PASS (498/498 suites, 6,497 passed, 13 skipped, `106.427 s`)**: lines `98.64%`, statements `97.35%`, branches `86.33%`, functions `98.21%` (statements/branches below 98%).
  - `npm run scan:secrets` — **PASS (`0` secrets across `1,264` tracked files)** (re-run below after this `WORKSTATUS.md` edit).
- **BLOCKED / NOT VERIFIED:**
  - Live SAP write BAPI (`BAPI_USER_ACTGROUPS_ASSIGN` Tier C round trip) NOT executed — requires least-privilege RFC authorization verification (connection user currently holds `SAP_ALL`), Basis sign-off, and explicit per-call written "go" naming target test user and role scope.
  - Full `verifyShellScreens.e2e.js` suite (including live SAP read-only sections) NOT re-run; only `verifyUserRoleMapping` was executed against `startIsolatedServer()`.
  - Default Playwright `chromium_headless_shell-1200` binary is incomplete on this machine (system Chrome used via runtime override only; `screenCheck.js` unchanged).
- **NEXT ACTION:** obtain Basis least-privilege RFC role confirmation (`S_USER_GRP`/`S_USER_AGR`/`S_USER_PRO`/`S_USER_SAS` replacing `SAP_ALL`) and explicit written "go" for a non-production `DS4/220` test user/role to execute Tier C live assign/edit/revoke read-back proof; optionally reinstall Playwright Chromium (`npx playwright install chromium`) for default CLI E2E runs.

### 2027-01-02 11:54 IST — SAP PFCG user-role mapping in custom Fiori app — PARTIAL locally (no live SAP write executed; no commit/push/deploy)

- **REASON:** implement SAP PFCG user-role mapping exclusively through the existing `UserManagementService` + Fiori User Master pane using verified standard BAPIs over RFC, keeping CAP application roles strictly separate.
- **LIVE READ-ONLY DISCOVERY (`DS4/220`, `T000: 220|T`, via `/usr/local/sap/nwrfcsdk` + `tools/start.js` `buildLaunchEnv()`):**
  - Prior review wrongly claimed NW RFC SDK and `S4_*` config were missing; both exist and load cleanly outside the sandbox.
  - CUA check: `USZBVSYS`, `USZBVLNDRC`, `USZBVSYSC`, and `USR02.ZBVMASTER <> ''` all return `0` rows (standalone client, no CUA active).
  - Verified `BAPI_USER_ACTGROUPS_ASSIGN` (`FUGR SU_USER`): `I: USERNAME (BAPIBNAME)`, `T: ACTIVITYGROUPS (BAPIAGR)`, `T: RETURN (BAPIRET2)`.
  - Verified `BAPIAGR` (`DDIF_FIELDINFO_GET`): `AGR_NAME (C/30)`, `FROM_DAT (D/8)`, `TO_DAT (D/8)`, `AGR_TEXT (C/80)`, `ORG_FLAG (C/1)`.
  - Verified `DD07T` domain `AGR_ORGCOL`: `""` Direct, `"X"` HR Org, `"C"` Composite Role, `"E"` Enterprise Portal.
  - Verified `USOBX_C` active auth objects for `BAPI_USER_ACTGROUPS_ASSIGN`: `S_RFC (X)`, `S_ESH_ADM (X)`, `S_RZL_ADM (X)`, `S_USER_GRP (Y)`, `S_USER_AGR (Y)`, `S_USER_PRO (Y)`, `S_USER_SAS (Y)`.
  - Verified catalog tables accessible via `RFC_READ_TABLE`: `AGR_DEFINE` (>5,000 rows: 466 `Z*`, 1 `Y*`, >500 `SAP*`), `AGR_TEXTS`, `AGR_AGRS`, `AGR_USERS`, `AGR_FLAGS`. Nested `AND (...)` in `OPTIONS` is rejected (`OPTION_NOT_VALID`); flat `OR` lines `<= 72` chars with leading `' OR '` required.
  - Connection user still holds `SAP_ALL` (from `AUTHORITY_CHECK` + `docs/deployment/sap-connection-user-role.md`). **Zero write BAPIs were executed.**
- **CHANGED:**
  - `srv/integration/s4hana/admin/UserDetailReader.js`: preserve `orgFlag`, add `normalizeActivityGroups`, `computeRolesVersion` (SHA-256 over `LASTMODIFIED` + sorted `ACTIVITYGROUPS` including `ORG_FLAG`).
  - `srv/integration/s4hana/admin/UserRoleCatalogReader.js` (new): read-only `listAvailableRoles` & `verifyRoleExistsInCall` (`AGR_DEFINE`/`AGR_TEXTS`/`AGR_AGRS`), flat `OR <= 72`, sequential session calls, `403` table-refusal pass-through.
  - `srv/integration/s4hana/admin/UserRoleCoordinator.js` (new): single-LUW `applyRoleChange` (`BAPI_USER_GET_DETAIL` fresh -> `409` version check -> `AGR_DEFINE` verify -> preserve all unrelated direct/indirect rows & `ORG_FLAG` -> refuse indirect edits/revokes `409` -> `BAPI_USER_ACTGROUPS_ASSIGN` -> `E`/`A` rollback -> `BAPI_TRANSACTION_COMMIT WAIT=X` -> uncached read-back check).
  - `srv/integration/s4hana/admin/UserManagementAdapter.js`, `srv/integration/s4hana/sapServiceRegistry.js`: wire `listAvailableRoles`, `assignUserRole`, `revokeUserRole`, connection-user `403` guard, cache invalidation, and registry entries.
  - `srv/admin/service.cds`, `srv/admin/service.js`, `srv/admin/AdminUserRoleHandler.js` (new): expose `rolesVersion`/`orgFlag` on `getUserDetail`, add `listAvailableRoles`, `assignUserRole`, `revokeUserRole` under `@(requires: 'Admin')`, per-user mutex, calendar date/input validation, `self`/`connection` `403`, fail-closed durable `AuthorizationAuditLog` persistence (`channel: 'user-management'`, `eventType: 'sap_pfcg_role_change'`, never `'role_change'`).
  - `srv/authorization/seed/saps4hana.authorization-{Resource,RightResource}.csv`: register `assignUserRole`/`revokeUserRole` under `UserManagementService.write` (`Admin`; `permissions.json` & `SECURITY_BASELINE_DIGESTS` unchanged).
  - `app/fiori-app/webapp/fragment/{UserDetailPane,AssignUserRoleDialog,RoleValueHelpDialog}.fragment.xml`, `modules/admin/dashboard/{AdminUserRoleSection,AdminUserFormatters}.js`, `controller/Dashboard.controller.js`, `i18n/i18n*.properties`: PFCG roles table, Assign/Edit Validity dialog (`Form ColumnLayout`, value help + live suggestions, `DatePicker`), `TableSelectDialog` role catalog, indirect-role read-only guard, `409` conflict refresh, duplicate-submit guard, `placeholder` a11y label on `#roleDialogInput`.
  - `docs/e2e-coverage-matrix.md`: updated `/odata/v4/user-management` actions and `dashboard` row (`Tier C pending`).
  - Tests: updated `UserDetailReader.test.js`, `userManagementServiceWiring.test.js`, `adminDashboardListHelper.js`, `test/integration/userManagement.test.js`; added `userRoleCatalogReader.test.js`, `userRoleCoordinator.test.js`, `adminUserRoleHandler.test.js`, `adminUserRoleUi.test.js`, `userManagementAdapterRoles.test.js`, `test/integration/userRoleManagement.test.js`.
- **TEST DECISION:** TEST ADDED + TEST UPDATED.
- **TESTED:**
  - `npx cds compile srv/` **PASS**.
  - `npm run lint` **PASS**.
  - `npm --prefix app/fiori-app run lint` (`ui5lint`) **PASS** (0 findings).
  - `npm --prefix app/fiori-app run build` (`ui5 build --all`) **PASS**.
  - `npm run scan:secrets` **PASS** (`0/1,263` files).
  - `git diff --check` **PASS**.
  - Unit-only coverage (`npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`): **lines `98.14%`, stmts `96.61%`, branches `85.12%`, funcs `95.60%`** (437/438 passed before 1 assertion fix on `adminUserRoleHandler.test.js`, which then passed in the full run).
  - Full `npm run test:coverage`: **497/498 suites passed (6,494/6,495 tests, 13 skipped; lines `98.64%`, stmts `97.35%`, branches `86.34%`, funcs `98.22%`)**; fixed the 1 failure (`test/a11y/fioriAccessibility.test.js` `#roleDialogInput` placeholder) and re-ran `fioriAccessibility`, `namesForScreenReaders`, `adminUserRoleUi`, `adminDashboardDetailPane`: **4/4 suites, 137/137 passed**.
- **BLOCKED / NOT VERIFIED:**
  - Live `BAPI_USER_ACTGROUPS_ASSIGN` write proof (Tier C) NOT executed — pending least-privilege RFC authorization verification on `DS4/220` (`S4_USERNAME` still holds `SAP_ALL`; signed-in admin role trace for `S_RFC`/`S_USER_AGR`/`S_USER_GRP`/`S_TABU_NAM`) and explicit per-call written "go" naming target client, test user, and test role.
  - Playwright browser E2E update for assign/edit/revoke UI not run yet (`dashboard` matrix row kept `Tier C pending`).

### 2027-01-02 11:26 IST — Maintenance Orders live testing, a11y audit & fixes — PARTIAL locally (no commit/push/deploy; re-verify after SAP password re-entry)

- **REASON:** user ran `/a11y-debugging` and asked to test `#/pm/maintenance-orders` thoroughly.
- **LIVE AUDIT (READ-ONLY via Chrome DevTools + Lighthouse desktop):**
  - Functional **PASS**: 0 JS errors/warnings, 0/109 failed requests; col 1 `Number` strictly desc (`4000058676`..`4000058672`); `Date` all `DD-MM-YYYY`; `Created By` never shows raw `IP10*`; VH opens (`__PLAN__` + 20 users) and `NMA` typeahead works; inverted date toast blocks request; `01-12-2026`..`31-12-2026` returns `2,307`; status chips sum to `58,338`; modal Tab trap/initialFocus/Escape PASS; zero horizontal overflow at `1440`/`768`/`375px`; color contrast PASS.
  - Lighthouse baseline: Accessibility `94`, Best Practices `100`, SEO `80` (re-check after meta fix: SEO **`100`**).
- **FIXED:**
  - `app/fiori-app/webapp/index.html`: added `<meta name="description">`.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/view/MaintenanceOrders.view.xml`: changed Error, Empty, and Table `<Title>` from `level="H4"` to `level="H3"`; added `decorative="true"` to Error/Empty `<core:Icon>`; added `width="100%"` and `<FlexItemData growFactor="1" baseSize="22rem" />` to `pmMaintOrdersSearch`.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/OrderFilterDialog.fragment.xml`: hid duplicate `additionalText` when `name === code` on suggestion items.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrders.controller.js`: added `InvisibleMessage` announcements (Polite count, Assertive error) and returned focus to `pmMaintOrdersFilterBtn` on `onClearFilters()`.
  - `app/fiori-app/webapp/css/style.css`: added `.pmSearchRow > .sapMFlexItem:first-child` + `.pmSearchField .sapMSFF` full-width rules; bumped phone `.sapMSFI` min-height `2.625rem` -> `2.75rem` (`44px` verified live).
  - `test/unit/pm/maintenanceOrdersController.test.js`: mocked `InvisibleMessage`/`coreLibrary` and added `onClearFilters` focus + announcement test.
- **TEST DECISION:** TEST UPDATED.
- **TESTED:** `npm run lint`, `ui5lint` (0 findings), `ui5 build --all` (`1.20 s`), `npm run scan:secrets` (`0/1,252`), `git diff --check`, and Jest (`uiConsistency`, `namesForScreenReaders`, `maintenanceTexts`, `maintenanceOrdersController`, `4/4` suites, `165/165` tests): **PASS**.
- **PARTIAL LIVE RE-VERIFY:** SEO `100`, `<meta name="description">`, error-state `H1→H2→H3`, and phone search input `44px` **PASS**. Remaining re-checks (`H3` table title, `SearchField` desktop width, `NMAHESH` dedup, `Clear Filters` focus) **BLOCKED** by `401 x-sap-password: Required` after dev backend restarted.
- **OUT-OF-SCOPE / UPSTREAM FINDINGS:** UI5 1.136.22 `sap.tnt.NavigationList` `aria-allowed-attr` (6 items, already in `baseline.json`); `ShellBar` Avatar `label-content-name-mismatch` (`"Profile"` vs `"KH"`); triple `banner` landmark from `ToolPage`+`ShellBar`; mobile side-nav rail width (`65px`); `ObjectStatus` announcing `"Warning issued"` for `CRTD`/`2 - High`; duplicate `"Show Value Help"` button labels; `__PLAN__` visible in VH Code column; SAP master-data typo `"Preventive Miantenance order"` (`ZPRE`); sibling `MaintenanceNotifications`/`InstalledEquipment` views have same `SearchField`/`H4` pattern; dev-only `livereload.js` CSP report-only notices and UI5 `UnloadHandler` deprecation.
- **NEXT ACTION:** re-enter SAP password in the browser tab and re-verify the 4 blocked live checks, then decide whether to fix any remaining out-of-scope shell/sibling items or run full coverage + commit.

### 2027-01-02 11:17 IST — Maintenance Orders default order changed to column 1 (`MaintenanceOrder desc`) — PARTIAL locally (no commit/push/deploy; browser E2E pending)

- **REASON:** user requested `Shows All Table data order by 1 desc` on `#/pm/maintenance-orders` (column 1 = `Number` / `MaintenanceOrder`).
- **SAP DISCOVERY (live `DS4CLNT220`, READ-ONLY, no write):** GET with `$orderby=MaintenanceOrder desc&$top=5` returned `4000058676`, `4000058675`, `4000058674`, `4000058673`, `4000058672`.
- **CHANGED:**
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`: updated `_sortOrdersDesc()`, `list()`, and `_scanOrderRows()` to sort by `MaintenanceOrder desc` (zero-padded 12-char comparison in `_sortOrdersDesc()`).
  - `test/unit/pm/maintenanceOrderAdapter.test.js`: updated `$orderby` expectation to `MaintenanceOrder desc`.
  - `test/unit/pm/maintenanceOrderCreatedByFilter.test.js`: updated fake order sort and high-volume pagination order assertions (`4000032`, `4000031`, `4000030`).
- **TEST DECISION:** TEST UPDATED.
- **TESTED:**
  - `npx jest test/unit/pm/maintenanceOrderAdapter.test.js test/unit/pm/maintenanceOrderCreatedByFilter.test.js test/unit/pm/maintenanceOrderStatusFilter.test.js test/unit/pm/creatorNames.test.js test/unit/pm/maintenanceOrderService.test.js --runInBand`: **PASS (5/5 suites, 64/64 tests)**.
  - `npm run lint`, `npm run scan:secrets` (`0/1,252`), `git diff --check`: **PASS**.
- **NOT VERIFIED / NEXT ACTION:** live browser verification of ordering on `#/pm/maintenance-orders`, Playwright E2E, and re-running full coverage suite before commit.

### 2027-01-02 11:14 IST — Maintenance Orders Date From / Date To filter (`DD-MM-YYYY`) — PARTIAL locally (no commit/push/deploy; browser E2E pending)

- **REASON:** user requested keeping the listing display format `DD-MM-YYYY` and adding a Date filter on `#/pm/maintenance-orders`.
- **SAP DISCOVERY (live `DS4CLNT220`, READ-ONLY, no write):** `$metadata` confirmed `MaintOrdBasicStartDate` is `Edm.DateTime` (`Precision="0"`, `sap:display-format="Date"`). Live GET with `MaintOrdBasicStartDate ge datetime'2026-12-01T00:00:00' and MaintOrdBasicStartDate le datetime'2026-12-31T00:00:00'` returned `2,307` orders.
- **CHANGED:**
  - `srv/pm/maintenance-order/service.cds`: added `dateFrom: String(10)` and `dateTo: String(10)` to `list(...)`.
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`: added `_assertIsoDate()` validation and inclusive `MaintOrdBasicStartDate ge datetime'<dateFrom>T00:00:00'` / `le datetime'<dateTo>T23:59:59'` clauses in `_buildFilter()` (shared by `list`, `_listByStatus`, and `_listByCreator`); rejects malformed/impossible calendar dates and `dateFrom > dateTo` with `400`.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/OrderFilterDialog.fragment.xml`: added **Date From** and **Date To** `<DatePicker>` fields (`displayFormat="dd-MM-yyyy"`, `valueFormat="yyyy-MM-dd"`, `placeholder="{i18n>maintOrdersFilterDatePlaceholder}"`).
  - `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrders.controller.js`: added `dateFrom` and `dateTo` to `DIALOG_FILTER_KEYS` and `emptyFilters()`, URL encoding in `_loadData()`, and `dateFrom > dateTo` guard with toast in `onApplyFilterDialog()`.
  - `app/fiori-app/webapp/i18n/i18n.properties` & `app/fiori-app/webapp/i18n/i18n_en.properties`: added `maintOrdersFilterDateFrom`, `maintOrdersFilterDateTo`, `maintOrdersFilterDatePlaceholder`, and `maintOrdersFilterDateRangeInvalid`.
  - `docs/e2e-coverage-matrix.md`: updated `maintenanceOrders` row.
  - Tests: `test/unit/pm/maintenanceOrderCreatedByFilter.test.js`, `test/unit/pm/maintenanceOrderService.test.js`, `test/unit/pm/maintenanceOrdersController.test.js`.
- **TEST DECISION:** TEST UPDATED.
- **TESTED:**
  - `npx cds compile srv/`, `npm run lint`, `npm --prefix app/fiori-app run lint` (`ui5lint`), `npm --prefix app/fiori-app run build -- --dest /tmp/ui5-dist-datefilter` (`1.21 s` after i18n placeholder fix), `npm run scan:secrets` (`0/1,252`), `git diff --check`: **PASS**.
  - Targeted Jest (`maintenanceOrderCreatedByFilter`, `maintenanceOrderService`, `maintenanceOrdersController`, `maintenanceOrderAdapter`, `maintenanceOrderStatusFilter`, `namesForScreenReaders`, `repoHygiene`, `e2eCoverageMatrix`): **PASS (8/8 suites, 186/186 tests)**.
  - Unit-only coverage (`npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`): `431/433` passed (`uiConsistency.test.js` and `maintenanceTexts.test.js` flagged literal `placeholder="DD-MM-YYYY"`, moved to i18n and both re-passed `2/2`, `44/44`); lines **`98.13%`**, statements `96.58%`, branches `85.05%`, functions `95.53%` (statements, branches, functions below 98%).
  - Full `npm run test:coverage` (after i18n placeholder fix): **PASS (492/492 suites, 6,451 passed, 13 skipped; `94.645 s`)**; lines **`98.63%`**, statements `97.32%`, branches `86.28%`, functions `98.20%` (statements and branches below 98%).
- **NOT VERIFIED / NEXT ACTION:** Playwright E2E and live browser verification of `Date From` / `Date To` filters on `http://localhost:4004/saps4hana-fiori-app/index.html#/pm/maintenance-orders`. No commit/push/deploy run.

### 2027-01-02 10:43 IST — Maintenance Orders "Created By" filter — PARTIAL locally (no commit/push/deploy; browser E2E pending)

- **REASON:** user requested a **Created By** filter option on `#/pm/maintenance-orders`. Per live READ-ONLY check (2026-12-31), 57,816 of 58,130 orders carry `IP10YYYYMMDD` in `AUFK-ERNAM`, so the filter matches the effective creator shown in the column (direct `CreatedByUser`, scheduled `IP10*` orders via linked notification creator, and `__PLAN__` for `Automatic (maintenance plan)`).
- **SAP DISCOVERY (live `DS4CLNT220`, READ-ONLY, no write):** `$metadata` and live GETs confirmed `CreatedByUser` (`Edm.String(12)`, uppercase) and `MaintenanceNotification` (`Edm.String(12)`, uppercase) are filterable on both `API_MAINTENANCEORDER;v=2` and `API_MAINTNOTIFICATION`; `52,964` orders have a notification, `5,374` orders have `MaintenanceNotification eq ''`, and `0` notifications have `CreatedByUser eq ''` or `startswith(CreatedByUser,'IP')`. Both unpadded and 12-char padded `MaintenanceNotification` filter values return matching rows.
- **CHANGED:**
  - `srv/integration/s4hana/pm/creatorNames.js`: extracted shared `searchSapUsers(rfc, cache, query)` (`BAPI_USER_GETLIST`, `WITH_USERNAME: 'X'`, cached per session via `TtlCache`) and exported `isScheduled` and `plainNumber`.
  - `srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter.js`: reused `searchSapUsers` and consolidated the `creatorNames` import.
  - `srv/integration/s4hana/sapServiceRegistry.js`: added `'BAPI_USER_GETLIST'` to `MaintenanceOrderService.rfcFunctions`.
  - `srv/pm/maintenance-order/service.cds` & `srv/pm/maintenance-order/service.js`: added `createdBy: String(12)` to `list(...)` and added `function searchUsers(query: String(40)) returns array of ValueHelpOption` (same `@requires` as other PM reads).
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`: added `PLAN_CREATOR_SENTINEL = '__PLAN__'`, `creatorScanCache`, `searchUsers()`, shared `_scanPaged()`/`_scanOrderRows()`/`_scanNotificationRows()`/`_fetchOrdersByNumbers()`/`_fetchOrdersByNotifications()`, and `_listByCreator()`/`_scanCreator()` (fast path for users with `<= 200` notifications and no `status` filter; full scan path for high-volume creators or combined `status` + `createdBy`; optimized `MaintenanceNotification eq ''` + rare `IP*`/empty notification check for `__PLAN__`). Existing `list()` and `_listByStatus()` behavior untouched when `createdBy` is empty.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/OrderFilterDialog.fragment.xml`: added **Created By** `<Input>` inside `ColumnLayout` `Form` with `valueHelpRequest`, `showSuggestion`, `description` (display name), and `change` handler.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrders.controller.js`: added `createdBy` to `DIALOG_FILTER_KEYS`, `createdBy`/`createdByName`/`creatorSuggestions` to view model, URL encoding in `_loadData`, persistence via `PmListState`, `_creatorOptions()` prepending `__PLAN__`, and suggest/select/change/value-help handlers (with graceful fallback to `__PLAN__` if `searchUsers` fails).
  - `app/fiori-app/webapp/i18n/i18n.properties` & `app/fiori-app/webapp/i18n/i18n_en.properties`: added `maintOrderUiFilterByCreatedBy` and `maintOrdersFilterCreatedByPlaceholder`.
  - `docs/e2e-coverage-matrix.md`: updated `maintenanceOrders` row.
  - Tests: `test/unit/pm/creatorNames.test.js` (`124` lines), `test/unit/pm/maintenanceOrderCreatedByFilter.test.js` (`218` lines, new), `test/unit/pm/maintenanceOrderService.test.js` (`131` lines), `test/unit/pm/maintenanceOrdersController.test.js` (`321` lines), `test/unit/common/roleDefinitions.test.js` (added `saps4hana.pm.MaintenanceOrderService.searchUsers`).
- **TEST DECISION:** TEST ADDED + TEST UPDATED.
- **TESTED:**
  - `npx cds compile srv/`: **PASS**
  - `npm run lint` (`eslint .`): **PASS**
  - `npm --prefix app/fiori-app run lint` (`ui5lint`): **PASS** (0 findings)
  - `cd app/fiori-app && npx ui5 build --all --dest /tmp/ui5-dist-createdby`: **PASS** (`1.31 s`)
  - `npm run scan:secrets`: **PASS** (0 findings / 1,252 files)
  - `git diff --check`: **PASS**
  - Targeted Jest (`creatorNames`, `maintenanceOrderCreatedByFilter`, `maintenanceOrderService`, `maintenanceOrdersController`, `maintenanceOrderAdapter`, `maintenanceOrderStatusFilter`, `sapServiceRegistryContract`, `namesForScreenReaders`): **PASS (8/8 suites, 182/182 tests)**
  - PM + hygiene Jest (`test/unit/pm` + `repoHygiene`, `docsIndex`, `e2eCoverageMatrix`, `codexInstructionBudget`, `skillLinks`): **PASS (45/45 suites, 741/741 tests)**
  - Unit-only coverage (`npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`): `432/433` passed (`1` failure in `roleDefinitions.test.js` before adding `searchUsers`, then fixed); lines **`98.13%`** (`> 98%`), statements `96.57%`, branches `85.04%`, functions `95.53%` (statements, branches, functions below 98%).
  - Full `npm run test:coverage` (after fixing `roleDefinitions.test.js`): **PASS (492/492 suites, 6,445 passed, 13 skipped; `100.837 s`)**; lines **`98.63%`**, statements `97.32%`, branches `86.26%`, functions `98.20%` (statements and branches below 98%). `creatorNames.js`: lines `100%`, stmts `100%`, funcs `100%`, branches `80.39%`.
- **NOT VERIFIED / NEXT ACTION:** Playwright E2E and live browser verification of the **Created By** filter on `http://localhost:4004/saps4hana-fiori-app/index.html#/pm/maintenance-orders` (including latency measurement for the scheduling job user and `BAPI_USER_GETLIST` auth for `MaintenanceViewer`). No commit/push/deploy run.

### 2027-01-01 18:10 IST — Independent review of final two Redis release fixes (`setAsync` eager `inFlight.delete`, `deleteAsync`/`redisCache.del` `namespaceVersion` gap) — PASS locally (no `git add`/`reset`/`commit`/`push`/`merge`/deploy)

- **REASON:** skeptical review of the `18:01 IST` patch reproduced two race bugs in `TtlCache.js` / `redisCache.js` and one inaccurate claim in the prior report about `scan:secrets`.
- **CHANGED (unstaged/untracked on top of `886d5d88`):**
  - `srv/common/TtlCache.js`: removed eager `this.inFlight.delete(sk)` before `_pendingInvalidation` / `_syncNsVersion()` / post-await guards in `setAsync()` (now cleared only when `this.set()` commits the write); in `deleteAsync()`, synced `ver` via `_syncNsVersion(l2, { create: false })`, re-checked `shouldDelete()`, and passed `namespaceVersion` to `l2.del()` when non-null.
  - `srv/common/redisCache.js`: added optional `namespaceVersion = null` parameter to `del()`, computing `fullKey` inline (matching `get()` and `set()`) to remove the extra `client.get(verKey)` yield after `shouldDelete()` passed; removed now-dead `_scopedKey` helper.
  - `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`495` lines, `10` tests): updated `mid-setAsync` `getNamespaceVersion` call index (`2` -> `3` because `deleteAsync()` now syncs version); added 2 regression tests covering (a) aborted `setAsync()` preserving live `getOrSet()` `inFlight` entry on both `namespaceVersion` mismatch and `shouldWrite` flipping to `false`, and (b) `deleteAsync()` superseded during `_syncNsVersion()` skipping `l2.del()` plus `createRedisCache().del()` with `namespaceVersion` calling `client.del()` without `client.get()`.
  - Note on `18:01 IST` report correction: `tools/scan-secrets.js` line 102 executes `git ls-files --cached --others --exclude-standard`, so untracked non-ignored files (`purchaseOrderForceRefreshRace.test.js`) are scanned by `npm run scan:secrets`.
- **TEST DECISION:** TEST UPDATED — expanded `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`8` -> `10` tests, `495` lines `<= 500`).
- **COMMANDS & RESULTS:**
  - Targeted Jest (7 suites: `purchaseOrderForceRefreshRace`, `ttlCacheRedis`, `businessConfigResolverRedis`, `redisCache`, `dashboardAdapterMetrics`, `purchaseOrderAdapterLookups`, `batch22EdgeCases`): **PASS (7/7 suites, 58/58 tests; `0.702 s`)**.
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 432/432 suites, 5,752 passed, 13 skipped; `30.952 s`)** — `All files`: lines `98.12%` (`> 98%` gate), stmts `96.57%`, branches `85.07%`, funcs `95.52%`.
  - Full `npm run test:coverage`: **PASS (exit 0; 491/491 suites, 6,431 passed, 13 skipped; `97.242 s`)** — `All files`: lines `98.63%`, stmts `97.31%`, branches `86.3%`, funcs `98.22%` (includes `test/postgres/redisTls.test.js` `5.054 s` and `test/postgres/redisEndToEnd.test.js`).
  - Per-file full coverage (`coverage/coverage-summary.json`): `TtlCache.js` lines `98.36%`/stmts `97.51%`/branches `96.17%`/funcs `100%`; `redisCache.js` lines `97.86%`/stmts `94.98%`/branches `88.51%`/funcs `96.82%`; `PurchaseOrderAdapter.js` lines `98.19%`/stmts `98.29%`/branches `90%`/funcs `95.12%`; `BusinessConfigResolver.js` lines `97.03%`/stmts `95.91%`/branches `89.18%`/funcs `95.45%`; `redisConfig.js` lines `100%`/stmts `100%`/branches `97.29%`/funcs `100%`; `sessionPasswordStore.js` lines `98.69%`/stmts `98.36%`/branches `94.73%`/funcs `100%`; `health.js` lines `100%`/stmts `99.25%`/branches `94.89%`/funcs `100%`; `authorizationCache.js` lines `100%`/stmts `98.24%`/branches `91.66%`/funcs `100%`.
  - `npm run lint` (`eslint .`): **PASS**; `npx cds compile srv`: **PASS**.
  - Post-`WORKSTATUS.md` verification (`npm run scan:secrets`, hygiene suites, `git diff --check`, `git diff --cached --check`, `git status --short -u`): executed immediately after this entry.
- **REMAINING RISKS / NEXT ACTION:** (1) Cross-process simultaneous `forceRefresh` (two Node processes) and already-in-flight Redis TCP `SET`/`DEL` packet reordering remain outside in-process guarantees without a Redis Lua/per-key version or Pub/Sub (matches documented eventual consistency); (2) `PurchaseOrderAdapter.getValidPaymentTerms()` (`forceRefresh`) is L1-only and left unchanged as out of scope; (3) `REDIS_URL` remains opt-in and disabled by default; (4) `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`495` lines), `test/unit/common/ttlCacheRedis.test.js` (`482` lines), and `test/unit/common/redisCache.test.js` (`498` lines) sit close to the `500`-line cap; (5) staging/commit/push/deploy/`sapserver` Redis enablement wait for explicit owner approval.

### 2027-01-01 18:01 IST — Final two Redis release fixes: overlapping `PurchaseOrderAdapter` `forceRefresh` generation guard & 9-file diff reconciliation — PASS locally (no `git add`/`reset`/`commit`/`push`/`merge`/deploy)

- **REASON:** two overlapping `PurchaseOrderAdapter.getDashboardMetrics({ forceRefresh: true })` requests for the same user and cache key could let the slower older request overwrite the newer request's `metricsCache` and `masterDataCountCache` entries (both L1 and L2 Redis), or delete the newer L2 entry if `deleteAsync()` waited behind `_pendingInvalidation`, because `deleteAsync()` only bumped `_mutationEpoch` rather than `_localClearEpoch` or `namespaceVersion`. Also reconciled all 9 modified files in the working tree/index.
- **CHANGED (unstaged/untracked on top of the 9 already-staged files vs `886d5d88`):**
  - `srv/common/TtlCache.js`: added optional `shouldWrite` predicate to `setAsync()` (checked before `inFlight.delete(sk)` and re-checked after `_pendingInvalidation` and `_syncNsVersion()` awaits) and optional `shouldDelete` predicate to `deleteAsync()` (checked before `delete()` and before `l2.del()` after `_pendingInvalidation`).
  - `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`: hoisted `MASTER_DATA_METRIC_KEYS` to module scope; added `_requestGenerations` `Map` with ref-counted `_acquireGeneration(key, bump)` (entries deleted once active count reaches 0); bumped active generations in `clearMetricsCache()`; acquired per-`scopedKey` generations synchronously before any `await` in `getDashboardMetrics()` and released them in `finally`; passed `shouldDelete` to `metricsCache.deleteAsync()` and `shouldWrite` to `masterDataCountCache.setAsync()` and `metricsCache.setAsync()`.
  - `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (`382` lines, new): 8 regression tests covering L1-only overlapping `forceRefresh`, L1+L2 Redis overlapping `forceRefresh`, delayed `deleteAsync()` skipping `l2.del`, mid-`setAsync()` superseding during `_syncNsVersion()`, slow non-`forceRefresh` `supplierCount` vs newer `forceRefresh`, per-user and per-metric-key isolation, `clearMetricsCache()` + thrown-error cleanup (`_requestGenerations.size === 0`), and `TtlCache.setAsync`/`deleteAsync` guard behavior without cancelling `inFlight`.
  - Reconciled all 9 files already staged vs `886d5d88`: `WORKSTATUS.md`, `docs/architecture/ARCHITECTURE.md`, `docs/deployment/docker.md`, `srv/common/BusinessConfigResolver.js`, `srv/common/TtlCache.js`, `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`, `test/postgres/redisTls.test.js` (`195` lines), `test/unit/common/businessConfigResolverRedis.test.js` (`260` lines), `test/unit/common/ttlCacheRedis.test.js` (`482` lines). Note: when this session began, all 9 were already `M `/`A ` in the index (empty unstaged diff); no `git add`/`git reset` was executed.
- **TEST DECISION:** TEST ADDED — `test/unit/purchase-order/purchaseOrderForceRefreshRace.test.js` (8 tests); existing suites `ttlCacheRedis.test.js`, `businessConfigResolverRedis.test.js`, `redisTls.test.js`, and `redisEndToEnd.test.js` also executed and passed.
- **COMMANDS & RESULTS:**
  - Targeted Jest (6 suites): **PASS (6/6 suites, 40/40 tests; `0.757 s`)**.
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 432/432 suites, 5,750 passed, 13 skipped; `32.856 s`)** — `All files`: lines `98.13%` (`> 98%` gate), stmts `96.57%`, branches `85.03%`, funcs `95.52%`.
  - Full `npm run test:coverage`: **PASS (exit 0; 491/491 suites, 6,429 passed, 13 skipped; `96.25 s`)** — `All files`: lines `98.63%`, stmts `97.31%`, branches `86.26%`, funcs `98.22%` (includes `test/postgres/redisTls.test.js` `5.146 s` and `test/postgres/redisEndToEnd.test.js` `5.954 s`).
  - Per-file full coverage (`coverage/coverage-summary.json`): `TtlCache.js` lines `98.35%`/stmts `97.48%`/branches `96.01%`/funcs `100%`; `PurchaseOrderAdapter.js` lines `98.19%`/stmts `98.29%`/branches `90%`/funcs `95.12%`; `BusinessConfigResolver.js` lines `97.03%`/stmts `95.91%`/branches `89.18%`/funcs `95.45%`; `redisCache.js` lines `98.13%`/stmts `95.03%`/branches `86.38%`/funcs `96.87%`; `redisConfig.js` lines `100%`/stmts `100%`/branches `97.29%`/funcs `100%`; `sessionPasswordStore.js` lines `98.69%`/stmts `98.36%`/branches `94.73%`/funcs `100%`; `health.js` lines `100%`/stmts `99.25%`/branches `94.89%`/funcs `100%`; `authorizationCache.js` lines `100%`/stmts `98.24%`/branches `91.66%`/funcs `100%`.
  - `npm run lint` (`eslint .`): **PASS**; `npx cds compile srv`: **PASS**; `git diff --check`: **PASS** (re-run below with `npm run scan:secrets` and hygiene suites after this `WORKSTATUS.md` edit).
- **REMAINING RISKS / NEXT ACTION:** (1) Cross-process simultaneous `forceRefresh` (two Node processes) and already-in-flight Redis TCP `SET` packet reordering are not serialized without a Redis Lua/per-key version or Pub/Sub (documented eventual consistency); (2) `PurchaseOrderAdapter.getValidPaymentTerms()` (`forceRefresh`) is L1-only and was left unchanged as out of scope; (3) `REDIS_URL` remains opt-in and disabled by default; (4) `test/unit/common/ttlCacheRedis.test.js` (`482` lines) and `test/unit/common/redisCache.test.js` (`498` lines) are near the `500`-line cap; (5) staging/commit/push/deploy/`sapserver` Redis enablement wait for explicit owner approval.

### 2027-01-01 17:54 IST — Final Redis Release Candidate check: independent review fixes (`getOrSet` stale L2 write, `BusinessConfigResolver` post-rotation cache miss, TLS test hardening) — PASS locally (unstaged on `886d5d88`; not staged, committed, pushed, or deployed)

- **REASON:** skeptical review of the `17:47 IST` Redis RC unstaged changes reproduced 2 code defects and 2 TLS test-hardening gaps.
- **CHANGED (unstaged, not committed):**
  - `srv/common/TtlCache.js`: moved `l2.set(...)` inside `if (nsStillCurrent)` in `getOrSet()` so a stale in-flight fetch never writes a superseded epoch to Redis after another call already synced `_knownNsVersion` to a newer epoch.
  - `srv/common/BusinessConfigResolver.js`: refreshed `resolveEpoch = this._mutationEpoch` after waiting on `_pendingInvalidation` and `_syncNsVersion()` when `!this._pendingInvalidation && this._invalidationSeq === invSeqBeforeSync`, so the first post-rotation `resolve()` caches its fresh SAP result while still refusing to cache if a local `invalidate()` started mid-sync.
  - `test/postgres/redisTls.test.js` (`195` lines): deleted inherited `NODE_TLS_REJECT_UNAUTHORIZED` in `runTlsProbe()` and passed each container's matching `--sni` (`localhost` / `wrong-host.example.invalid`) to `startTlsValkey()` / `waitReady()`.
  - `test/unit/common/ttlCacheRedis.test.js` (`482` lines): asserted `l2.set` is not called on stale synced `getOrSet()`, asserted `l2.getNamespaceVersion` is not called on synchronously aborted `setAsync()`, and clarified the comment.
  - `test/unit/common/businessConfigResolverRedis.test.js` (`260` lines): verified post-rotation `resolve()` caches fresh data in L1/L2 (Case 4) and added Case 5 for local `invalidate()` starting during `_syncNsVersion()`.
- **TEST DECISION:** TEST UPDATED — direct regression assertions for all 3 fixes (all unit test files `<= 500` lines: `redisCache.test.js` 498, `ttlCacheRedis.test.js` 482, `businessConfigResolverRedis.test.js` 260, `redisConfig.test.js` 106, `sessionPasswordStore.test.js` 279).
- **COMMANDS & RESULTS:**
  - Full `npm run test:coverage`: **PASS (exit 0; 490/490 suites, 6,421 passed, 13 skipped; `105.27 s`)** — `All files`: lines `98.63%`, stmts `97.3%`, branches `86.22%`, funcs `98.21%` (includes `test/postgres/redisEndToEnd.test.js` 3/3 and `test/postgres/redisTls.test.js` 3/3: trusted CA `131 ms`, untrusted CA `1878 ms`, hostname mismatch `1861 ms` in standalone run).
  - Per-file full coverage: `redisConfig.js` lines `100%`/stmts `100%`/branches `97.29%`/funcs `100%`; `redisCache.js` lines `98.13%`/stmts `95.03%`/branches `86.38%`/funcs `96.87%`; `TtlCache.js` lines `98.27%`/stmts `96.85%`/branches `94.82%`/funcs `100%`; `BusinessConfigResolver.js` lines `97.03%`/stmts `95.91%`/branches `89.18%`/funcs `95.45%`; `PurchaseOrderAdapter.js` lines `97.89%`/stmts `97.98%`/branches `89.38%`/funcs `94.59%`; `sessionPasswordStore.js` lines `98.69%`/stmts `98.36%`/branches `94.73%`/funcs `100%`; `health.js` lines `100%`/stmts `99.25%`/branches `94.89%`/funcs `100%`; `authorizationCache.js` lines `100%`/stmts `98.24%`/branches `91.66%`/funcs `100%`.
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 431/431 suites, 5,742 passed, 13 skipped; `30.20 s`)** — `All files`: lines `98.12%` (`> 98%` gate), stmts `96.55%`, branches `84.98%`, funcs `95.51%`.
  - `npm run lint` (`eslint .`): **PASS**; `npm --prefix app/fiori-app run lint` (`ui5lint`): **PASS (0 findings)**; `npm --prefix app/fiori-app run build` (`ui5 build --all`): **PASS (`1.29 s`)**; `npx cds compile srv`: **PASS**; `docker compose --profile redis --profile session-store --profile backend config --quiet`: **PASS**.
  - `npm run scan:secrets`: **PASS (0 secrets across 1,250 tracked files)**; `npm run scan:dependencies`: **PASS (Root: 0 prod vulns; Fiori App: 0 prod vulns)**; `git diff --check 5af75527..HEAD` and `git diff --check`: **PASS**; `docker ps -a`: 0 leftover Redis/Valkey containers.
  - Post-`WORKSTATUS.md` verification (`scan:secrets`, hygiene suites, `git diff --check`, `git status`): executed immediately after this entry.
- **UNRESOLVED RISKS / NEXT ACTION:** (1) Redis cache is opt-in (`REDIS_URL` empty by default); `stack.sh start` / `deploy-sapserver.sh` do not auto-start `redis` while `stack.sh stop` stops it; (2) cross-process invalidation is eventual consistency without Pub/Sub (synchronous `TtlCache.get()` callers and outage windows age out by local TTL); (3) `redisCache.js` relies on `NODE_EXTRA_CA_CERTS` for private CAs; (4) `npm run scan:dependencies` checks prod dependencies only; (5) `test/unit/common/redisCache.test.js` is at `498` lines (`<= 500` limit); (6) overlapping `forceRefresh` vs `forceRefresh` (slower older refresh finishing after newer refresh on same epoch) is unaddressed; (7) live `sapserver` deployment and `docker compose --profile redis up -d redis` remain unexecuted pending explicit owner approval.

### 2027-01-01 17:47 IST — Final Redis Release Candidate check (`forceRefresh` vs `clearMetricsCache` race, cross-process invalidation guarantee, real `rediss://` TLS suite) — PASS locally (unstaged on `886d5d88`; not staged, committed, pushed, or deployed)

- **REASON:** owner requested final Redis release candidate check on top of `886d5d88` (`5af75527..HEAD`, 27 files) covering the `PurchaseOrderAdapter` `forceRefresh` vs `clearMetricsCache()` race, cross-process invalidation consistency guarantee docs, automated `rediss://` TLS tests (trusted CA, untrusted CA, live hostname mismatch), full/unit coverage, lint, security scans, builds, real-Valkey failure tests, and full 27-file audit.
- **CHANGED (unstaged, not committed):**
  - `srv/common/TtlCache.js`: added `captureWriteEpoch()`; updated `setAsync(key, value, ttlMs, options)` to refuse L1/L2 resurrection when `expectedClearEpoch` changed (including L1-only mode when Redis is disabled) or pinned `namespaceVersion` mismatched/lost sync (preserving L1 fallback when initial pin was `null`); updated `getOrSet()` so a stale remote epoch cannot poison L1 after another call already synced `_knownNsVersion` to a newer epoch.
  - `srv/common/BusinessConfigResolver.js`: incremented `_mutationEpoch` inside `_syncNsVersion()` when a remote epoch change clears `_cache`, preventing an in-flight `resolve()` from poisoning L1 with stale pre-rotation config.
  - `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`: captured `metricsEpoch` before `fetchMetrics()` and `masterEpoch` inside `fetchMetrics()` before `otherKeys`, passing them to `metricsCache.setAsync()` and `masterDataCountCache.setAsync()` so `clearMetricsCache()` or cross-instance rotation during in-flight fetches never resurrects stale metrics or master counts.
  - `docs/architecture/ARCHITECTURE.md` and `docs/deployment/docker.md`: documented the accepted eventual-consistency cross-process invalidation guarantee (no Redis Pub/Sub push, healthy-Redis async reconciliation, synchronous/L1-only TTL behavior, and outage/best-effort invalidation limits).
  - Tests added/updated (all unit test files `<= 500` lines): `test/unit/common/ttlCacheRedis.test.js` (`479` lines), `test/unit/common/businessConfigResolverRedis.test.js` (`235` lines), `test/postgres/redisTls.test.js` (`194` lines, new real-Valkey TLS suite).
- **TEST DECISION:** TEST ADDED & TEST UPDATED — regression tests for `PurchaseOrderAdapter` `forceRefresh` vs `clearMetricsCache()` (L1-only, L1+L2, cross-instance rotation, `masterDataCountCache`, unpinned/lost-sync cases), `TtlCache.getOrSet()` and `BusinessConfigResolver.resolve()` cross-process stale-L1 prevention, and automated real-Valkey `rediss://` TLS tests (trusted CA, untrusted CA, live hostname mismatch on `127.0.0.1`).
- **COMMANDS & RESULTS:**
  - Full `npm run test:coverage`: **PASS (exit 0; 490/490 suites, 6,421 passed, 13 skipped; 101.77 s)** — `All files`: lines `98.63%`, stmts `97.30%`, branches `86.22%`, funcs `98.21%` (includes `test/postgres/redisEndToEnd.test.js` 3/3 real-Valkey failure/eviction/OOM/restart tests and `test/postgres/redisTls.test.js` 3/3 real-Valkey TLS tests).
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 431/431 suites, 5,742 passed, 13 skipped; 30.49 s)** — `All files`: lines `98.12%` (`> 98%` gate), stmts `96.55%`, branches `84.98%`, funcs `95.51%`.
  - Per-file full coverage: `redisConfig.js` lines `100%`/stmts `100%`/branches `97.29%`/funcs `100%`; `redisCache.js` lines `98.13%`/stmts `95.03%`/branches `86.38%`/funcs `96.87%`; `TtlCache.js` lines `98.27%`/stmts `96.85%`/branches `94.82%`/funcs `100%`; `BusinessConfigResolver.js` lines `96.96%`/stmts `95.83%`/branches `88.95%`/funcs `95.45%`; `PurchaseOrderAdapter.js` lines `97.89%`/stmts `97.98%`/branches `89.38%`/funcs `94.59%`; `sessionPasswordStore.js` lines `98.69%`/stmts `98.36%`/branches `94.73%`/funcs `100%`; `health.js` lines `100%`/stmts `99.25%`/branches `94.89%`/funcs `100%`; `authorizationCache.js` lines `100%`/stmts `98.24%`/branches `91.66%`/funcs `100%`.
  - `npm run lint` (`eslint .`): **PASS**; `npm --prefix app/fiori-app run lint` (`ui5lint`): **PASS (0 findings)**; `npm --prefix app/fiori-app run build` (`ui5 build --all`): **PASS (`1.97 s`)**; `npx cds compile srv`: **PASS**; `docker compose --profile redis --profile session-store --profile backend config --quiet`: **PASS**.
  - `npm run scan:dependencies`: **PASS (Root: 0 vulns; Fiori App: 0 prod vulns)**; `npm run scan:secrets`: **PASS (0 secrets across 1,250 tracked files)**; `git diff --check 5af75527..HEAD`: **PASS**; 27-file audit of `5af75527..HEAD`: 0 accidental changes, 0 missing files, 0 secrets, 0 duplicate Redis implementations.
  - Note: `app/fiori-app` was untouched so Playwright E2E is N/A for this backend/cache release candidate.
  - Post-`WORKSTATUS.md` verification (`npm run scan:secrets`, hygiene suites, `git diff --check`, `git status`): executed right after this entry.
- **UNRESOLVED RISKS / NEXT ACTION:** (1) Redis cache is opt-in (`REDIS_URL` empty by default); (2) cross-process invalidation is eventual consistency without Pub/Sub (synchronous `TtlCache.get()` callers and outage windows age out by local TTL); (3) `redisCache.js` relies on `NODE_EXTRA_CA_CERTS` for private CAs; (4) `npm run scan:dependencies` checks prod dependencies only (`app/fiori-app` / root dev-only alerts documented separately); (5) `test/unit/common/redisCache.test.js` is at `498` lines (close to the `500`-line cap); (6) production `sapserver` deployment and `docker compose --profile redis up -d redis` remain unexecuted pending explicit owner approval.

### 2027-01-01 17:39 IST — Final Redis remediation: skeptical review fixes (chained invalidations, redisCache blackhole circuit open, non-Error guards) — PASS locally (not staged, not committed, not pushed, not deployed)

- **REASON:** independent review of staged + unstaged diff on top of `5af75527` caught chained-invalidation races (`if` vs `while`), unguarded `err.message` dereferences, and `redisCache.connect()` leaving the circuit closed after a startup blackhole timeout.
- **CHANGED:**
  - `srv/common/TtlCache.js`: changed `if` to `while` for `_pendingInvalidation` awaits in `getAsync`, `setAsync`, `deleteAsync`, and `getOrSet`.
  - `srv/common/BusinessConfigResolver.js`: changed `if` to `while` for `_pendingInvalidation` await in `resolve()`.
  - `srv/common/redisCache.js`: safe `err && err.message ? err.message : String(err)` in `_recordFailure`, `closed` guard inside `Promise.resolve().then(...)` in `connect()`, and `{ openImmediately: Boolean(err && err.code === 'REDIS_TIMEOUT') }` on `connect()` timeout.
  - `srv/auth/sessionPasswordStore.js`: safe `err && err.message ? err.message : String(err)` in `client.on('error')`.
  - Tests updated (all `<= 500` lines): `test/unit/common/ttlCacheRedis.test.js` (`315` lines), `test/unit/common/businessConfigResolverRedis.test.js` (`208` lines), `test/unit/common/redisCache.test.js` (`498` lines), `test/unit/auth/sessionPasswordStore.test.js` (`279` lines).
- **TEST DECISION:** TEST UPDATED — regression tests added for chained invalidations (`inv1` -> `getAsync`/`resolve` -> `inv2`), `redisCache` startup blackhole immediate open, and non-Error/null failure handling.
- **COMMANDS & RESULTS:**
  - Targeted Jest (13 suites incl. `sessionPasswordStore`, `businessConfigResolverRedis`, `ttlCacheRedis`, `redisCache`, `redisConfig`, `healthDefaultChecks`, `scanSecrets`, `repoHygiene`, `docsIndex`, `codexInstructionBudget`, `skillLinks`, `health.test.js`, `redisEndToEnd.test.js`): **PASS (13/13 suites, 157/157 tests)**.
  - Full `npm run test:coverage`: **PASS (exit 0; 489/489 suites, 6,417 passed, 13 skipped; 97.78 s)** — `All files`: stmts `97.30%`, branches `86.19%`, funcs `98.21%`, lines `98.63%`.
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 431/431 suites, 5,741 passed, 13 skipped; 29.98 s)** — `All files`: stmts `96.55%`, branches `84.95%`, funcs `95.51%`, lines `98.13%`.
  - Aggressive real-Valkey probes (`valkey/valkey:8.1.13-alpine`, in-memory `node -e`): Probe 1 blackhole (`pwConnectMs: 2028`, `pwOpsMs: 0`, `pwCircuit: "open"`, `pwTimeouts: 1`; `rcConnectMs: 2003`, `rcOpsMs: 1`, `rcCircuit: "open"`, `rcTimeouts: 1`); Probe 2 `volatile-lru` (`evicted: 344`, `oomErrors: 0`, `nsKeys: 5`, `nsWithTtl: 0`, `dataWithoutTtl: 0`, `resurrected: 0`); Probe 3 25-round storm + 3 restarts (`staleSame: 0`, `staleCrossAfterInv: 0`, `restarts: 3`); Probe 4 `noeviction` OOM (`oomErrors: 29`, `circuit: "closed"`, `pingDuringOom: "UP"`, `writeAfterFlush: true`); Probe 5 TLS `rediss://` (`untrustedOk: false`, `trusted: true`, `mismatch: false`, `secretLeak: false` — note `localhost.invalid` hit `ENOTFOUND` DNS failure rather than a live TLS SAN-mismatch handshake).
  - `npm run lint`: **PASS** (0 errors/warnings); `npm --prefix app/fiori-app run lint`: **PASS** (0 findings); `npx cds compile srv`: **PASS**; `npm --prefix app/fiori-app run build`: **PASS** (`1.2 s`); `npm run scan:dependencies`: **PASS** (0 prod vulns root & Fiori); `docker compose --profile redis --profile session-store --profile backend config --quiet`: **PASS**.
  - Post-`WORKSTATUS.md` verification (`npm run scan:secrets`, hygiene Jest suites, `git diff --check`): run immediately after this entry.
- **BLOCKERS / RISKS:** none locally. Live deployment on `sapserver` is pending explicit approval. `localhost.invalid` TLS probe tested DNS failure (`ENOTFOUND`), not a live TLS SAN mismatch; `redisCache` uses Node's default TLS verification (`rejectUnauthorized: true`, default `checkServerIdentity`).
- **NEXT ACTION:** owner reviews complete staged + unstaged diff (`git diff HEAD`), approves staging/commit/PR flow (`stable` -> `development` -> `main`), and optionally enables `docker compose --profile redis up -d redis` on `sapserver`.

### 2027-01-01 17:29 IST — Final Redis remediation (7 audit items fixed, regression tests & real-Valkey probes re-run) — PASS locally (not staged, not committed, not pushed, not deployed)

- **REASON:** resolve all 7 remaining findings from the pre-deployment audit after `5af75527`.
- **CHANGED:**
  - `srv/auth/sessionPasswordStore.js`: sync-throw guard + `_recordSuccess`/`_recordFailure` (with `openImmediately` on `STORE_TIMEOUT`) in `connect()`; single-warning-per-outage (`reported = true`) in `_recordFailure`; safe error message formatting; idempotent unconditional `client.destroy()` in `close()`.
  - `srv/common/BusinessConfigResolver.js`: guarded `l2.set(...)` inside `if (this._mutationEpoch === resolveEpoch)`.
  - `srv/common/TtlCache.js`: serialized `invalidateAllAsync()` via `_invalidationSeq` / `_pendingInvalidation` chain (`tracked = run.catch(...).finally(...)` so direct callers still see rejections without breaking subsequent ops) and awaited `_pendingInvalidation` in `getAsync`, `setAsync`, `deleteAsync`, and `getOrSet`.
  - `tools/scan-secrets.js`: added `REDIS_PASSWORD`, `SESSION_STORE_PASSWORD`, and `SESSION_PASSWORD_KEY` to `LOCAL_SECRET_KEYS`.
  - `srv/common/health.js`: split `checkRedis()` and `checkSessionStore()`, returning `UP`/`DOWN`/`DISABLED` distinctly on `/health/dependencies`; `/health/ready` remains DB-only.
  - `test/postgres/redisEndToEnd.test.js`: renamed `allkeys-lru` references for the `volatile-lru` test.
  - `docs/deployment/docker.md` and `docs/architecture/ARCHITECTURE.md`: documented optional `redis` profile, `REDIS_*` env vars, `session-store` vs `redis` separation, `stack.sh start`/`deploy-sapserver.sh` vs `stack.sh stop` (`COMPOSE_PROFILES='*'`) lifecycle, and separate health fields.
  - Tests updated: `test/unit/auth/sessionPasswordStore.test.js` (`276` lines), `test/unit/common/businessConfigResolverRedis.test.js` (`171` lines), `test/unit/common/ttlCacheRedis.test.js` (`309` lines), `test/unit/tools/scanSecrets.test.js` (`193` lines), `test/unit/common/healthDefaultChecks.test.js` (`119` lines), `test/integration/health.test.js` (`159` lines), `test/postgres/redisEndToEnd.test.js` (`298` lines).
- **TEST DECISION:** TEST UPDATED — regression tests added inside existing unit/integration suites for every fix (all unit test files `<= 500` lines).
- **COMMANDS & RESULTS:**
  - Targeted Jest (11 suites including `repoHygiene`, `docsIndex`, `codexInstructionBudget`, `skillLinks`, `health.test.js`, `redisEndToEnd.test.js`): **PASS (11/11 suites, 128/128 tests)**.
  - Full `npm run test:coverage`: **PASS (exit 0; 489/489 suites, 6,417 passed, 13 skipped; lines `98.63%`, statements `97.30%`, branches `86.20%`, functions `98.18%`)**.
  - Unit-only `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4`: **PASS (exit 0; 431/431 suites, 5,741 passed, 13 skipped; lines `98.13%`, statements `96.55%`, branches `84.95%`, functions `95.48%`)**.
  - Aggressive real-Valkey probes (`valkey/valkey:8.1.13-alpine`, in-memory `node -e`): blackhole startup `connectMs: 2025`, `circuitState: "open"`, 20×(`read`+`ping`) in `1ms`; `volatile-lru` `344` evictions, `0` OOM, `5` `ns-ver:*` keys with `0` TTL, `0` data keys without TTL, `0` resurrected; 25-round concurrent invalidation storm `staleSameInstance: 0`, `staleCrossAfterInv: 0` (`concurrentCrossBeforeAck: 16`, expected for uncoordinated cross-process race before RPC reaches Redis); `3/3` consecutive restarts recovered; `noeviction` (`2mb`, `11` keys before OOM, `29` OOM errors, `circuitState: "closed"`) recovered after `FLUSHDB`; real TLS `rediss://` untrusted rejected, trusted CA succeeded, hostname mismatch rejected, `0` secret leaks.
  - `npm run lint`: **PASS**.
  - `npm --prefix app/fiori-app run lint` (`ui5lint`): **PASS (0 findings)**.
  - `npm --prefix app/fiori-app run build` (`ui5 build --all`): **PASS (1.15 s)**.
  - `npx cds compile srv`: **PASS**.
  - `npm run scan:secrets`: **PASS (0/1,249 files)**.
  - `npm run scan:dependencies`: **PASS (0 prod vulns root & Fiori)**.
  - `docker compose --profile redis --profile session-store --profile backend config --quiet`: **PASS**.
- **BLOCKERS / RISKS:** none locally. Cross-process uncoordinated reads racing with another instance's in-flight `invalidateNamespace` before the RPC reaches Redis can still read the old epoch (`concurrentCrossBeforeAck: 16/25`), which is normal eventual consistency without distributed locking. `stack.sh start` / `deploy-sapserver.sh` intentionally do not auto-start `redis`; operators using it must start `docker compose --profile redis up -d redis` after `stack.sh stop`. Live deployment on `sapserver` is pending explicit approval.
- **NEXT ACTION:** owner reviews staged + unstaged diff, approves staging/commit/PR flow (`stable` -> `development` -> `main`), and optionally enables `redis` profile on `sapserver` via `docker compose --profile redis up -d redis`.

### 2027-01-01 16:57 IST — Final Redis deep-dive audit: authz split-brain removed, blackhole health latency fixed, volatile-lru & TLS rediss:// proven — PASS locally (not committed, not pushed; not deployed)

- **REASON:** user requested final production-readiness audit covering authz split-brain elimination, `volatile-lru` metadata proof, blackhole health-check latency, aggressive concurrent invalidation/restart/OOM/eviction/recovery, TLS `rediss://` cert validation, full regression/coverage/lint/security/build, and full changed-file review.
- **DEFECTS FOUND & FIXED:**
  1. `srv/auth/authorization/authorizationCache.js` & `srv/auth/authorization/capEnforcer.js`: removed Redis mirroring of `SHARED_VERSION_POLICY_CODE` (`readSharedAuthorizationVersionWithCache`, `SHARED_VERSION_REDIS_*`) so PostgreSQL single-row PK lookup is the sole authoritative source — **0% DB-to-Redis split-brain** for revocations and concurrent admin updates.
  2. `srv/common/redisCache.js` & `srv/auth/sessionPasswordStore.js`: `ping()` bypassed circuit breaker (causing `500ms` latency per call during blackholes) and left `halfOpenInFlight` deadlocked on unexpected non-`PONG` replies; added circuit-aware fast-fail (`DOWN` in `< 1ms` while open), `_recordFailure` on non-`PONG`, full circuit breaker in `sessionPasswordStore.js` (OOM-isolated), `closed` guards on `connect()`/`error`/`ready`, and removed write-only dead state (`nsVersions`, `nsInvSeq`).
  3. `srv/common/health.js`: added `inFlightDeps` promise coalescing in `dependencies()` so expired-cache bursts never stampede health probes.
  4. `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`: `forceRefresh` now writes fetched master data counts back to `masterDataCountCache` so subsequent calls do not serve stale 5-minute counts.
- **CHANGED:** `srv/auth/authorization/authorizationCache.js`, `srv/auth/authorization/capEnforcer.js`, `srv/common/redisCache.js`, `srv/auth/sessionPasswordStore.js`, `srv/common/health.js`, `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`, `test/unit/common/businessConfigResolverRedis.test.js`, `test/unit/common/redisCache.test.js` (`489` lines), `test/unit/auth/sessionPasswordStore.test.js` (`222` lines), `test/integration/health.test.js`.
- **TEST DECISION:** TEST ADDED & TEST UPDATED — regression tests for zero authz Redis mirroring, `ping()` circuit fast-fail, half-open non-`PONG` recovery, `sessionPasswordStore` circuit breaker, and `/health/dependencies` coalescing.
- **RESULT (LIVE PROOFS vs `valkey/valkey:8.1.13-alpine`):**
  - `volatile-lru` (`2mb` maxmemory, 400 × 8KB TTL'd flood keys + 5 rotated namespaces): `evictedKeys: 309`–`310`, `oomErrors: 0`, `nsVerWithTtl: 0` (all `PTTL === -1`), `0` surviving data keys with `PTTL === -1` (`5` flood keys returned `PTTL -2` because evicted during `KEYS` buffer allocation), `allEpochsIntact: true` (`5/5`), `resurrected: 0`.
  - Blackhole health latency (`20` consecutive `checkRedis()` calls with both circuits `open`): `twentyChecksMs: 1` (`statusesAllDown: true`).
  - Aggressive recovery: `25`-round concurrent invalidation storm (`stormStale: 0`), `3/3` consecutive container restarts auto-recovered (`restartOk: [true, true, true]`), `noeviction` OOM kept `pingDuringOom: "UP"` & `circuitDuringOom: "closed"`, `FLUSHDB` restored writes (`writeAfterFlush: true, readAfterFlush.hit: true`), `inFlightA: 0, inFlightB: 0`.
  - Real TLS `rediss://`: untrusted self-signed cert rejected (`self-signed certificate in certificate chain`, `leaked: false`), trusted CA via `NODE_EXTRA_CA_CERTS` succeeded (`connected: true, ping: "UP", setOk: true, getRes.hit: true, invalidated: true, leaked: false`), hostname mismatch rejected (`Hostname/IP does not match certificate's altnames`, `leaked: false`).
  - `docker compose --profile redis --profile session-store --profile backend config --quiet` -> exit 0.
  - `npm run test:coverage` -> exit 0 (**489/489 suites, 6,414 passed, 13 skipped, 0 failed**; statements `97.30%`, branches `86.15%`, functions `98.15%`, lines `98.63%`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4 --silent` -> exit 0 (**431/431 suites, 5,738 passed, 13 skipped, 0 failed**; statements `96.54%`, branches `84.91%`, functions `95.44%`, lines `98.13%`).
  - `npm run lint` & `npm --prefix app/fiori-app run lint` -> exit 0 (0 findings).
  - `npm run scan:secrets` -> exit 0 (`0` findings / `1,249` files).
  - `npm run scan:dependencies` -> exit 0 (`0` prod vulnerabilities root & Fiori).
  - `npx cds compile srv --to json` -> exit 0.
  - `npm --prefix app/fiori-app run build` -> exit 0 (`1.62 s`).
  - `git diff --check` -> exit 0.
- **NOT VERIFIED:** production deployment (`docker compose --profile redis up -d redis` on `sapserver`), Playwright browser E2E (`app/` unchanged).
- **REMAINING RISKS:** Redis cache is opt-in via `REDIS_URL` (defaults off). If `REDIS_URL` uses `rediss://` with a private CA, that CA must be in `NODE_EXTRA_CA_CERTS` (already mounted in `docker-compose.yml`). Non-security cache invalidation (`BusinessConfigResolver`, `po-metrics`) relies on Redis reachability to propagate cross-instance immediately; during a Redis outage instances fall back to local L1 TTL (`30s`–`5m`).
- **NEXT:** ready for owner review and approval to commit/push and optionally enable `REDIS_URL` + `REDIS_PASSWORD` with `--profile redis`.

### 2027-01-01 16:49 IST — Break-probe audit & 5 root-cause fixes in Redis cache layer — PARTIAL (local, not committed, not pushed; not deployed)

- **REASON:** independent break-probe verification against real `valkey/valkey:8.1.13-alpine` after resuming the interrupted Redis integration exposed 5 reproducible edge-case defects plus incomplete post-edit full/unit coverage runs.
- **DEFECTS FOUND & FIXED:**
  1. `srv/common/redisCache.js` & `srv/auth/sessionPasswordStore.js`: finite `ttlMs = 1e20` overflowed Valkey signed int64 (`ERR value is not an integer or out of range`); fixed by clamping TTL to `MAX_TTL_MS = 2147483647` (~24.8 days).
  2. `srv/common/TtlCache.js`: `setAsync()` wrote L1 *before* `await _syncNsVersion()`, so a remote epoch bump cleared the freshly stored L1 value (leaving L1 empty when L2 `set` failed, e.g., OOM); fixed by syncing remote epoch first, tracking `_localClearEpoch` so local `clear()` still blocks stale resurrection, and writing L1 after sync.
  3. `srv/common/BusinessConfigResolver.js`: fire-and-forget `invalidate()` / `clearCache()` raced with an immediate `resolve()`, returning stale customizing (`1001` instead of `1002`); fixed by chaining `_pendingInvalidation` with monotonic `_invalidationSeq` and awaiting it before `_syncNsVersion()` in `resolve()`.
  4. `srv/common/redisCache.js`: keys `> 512` chars (possible in `PurchaseOrderAdapter` cache keys) silently missed Redis; fixed with deterministic `sha256:<hex>` hashing in `_normalizeKey()` (pattern invalidation keeps `_isValidKey`).
  5. `srv/common/redisCache.js`: 1,000 concurrent namespaced ops saturated `commandsQueueMaxLength: 1000` with `The queue is full`, tripping the circuit breaker (`679/1,000` fallbacks, `0` hits); fixed by coalescing concurrent `_resolveNamespaceVersion()` reads (invalidated by `nsInvSeq` on `invalidateNamespace`), raising `commandsQueueMaxLength` to `4000`, isolating queue-full backpressure from circuit-open (rate-limited warn), guarding `rawValue instanceof Error` in `multi().exec()`, and removing the `if (client.isOpen)` guard before `client.destroy()` in `close()`.
- **CHANGED:** `srv/common/redisCache.js`, `srv/common/TtlCache.js`, `srv/common/BusinessConfigResolver.js`, `srv/auth/sessionPasswordStore.js`, `test/unit/common/redisCache.test.js` (`480` lines), `test/unit/common/ttlCacheRedis.test.js` (`192` lines), `test/unit/common/businessConfigResolverRedis.test.js` (`157` lines), `test/unit/auth/sessionPasswordStore.test.js` (`169` lines), `test/postgres/redisEndToEnd.test.js`.
- **TEST DECISION:** TEST ADDED & TEST UPDATED — regression tests added for all 5 defects in the 4 unit suites above and real Valkey E2E (`redisEndToEnd.test.js`).
- **RESULT:**
  - Break-probe against live Valkey -> `hugeTtl` (`setE20: true, errors: 0`), `ttlSetAsyncL1Wiped` (`broken: false`), `bcrInvalidateRace` (`secondSalesOrg: "1002", callNum: 2, broken: false`), `wrongPass` (`leaked: false`), `longKey` (`length: 585, stored: true, hit: true`), `blackhole` (`tConn: 254ms, tGets: 1ms, tFast: 0ms, leakedSockets: 0`), `stress` (`1,000` mixed ops in `23ms`, `errors: 0, timeouts: 0, fallbacks: 0`, 200-caller herd `1` fetch in `34ms`, `staleLeak: 0`), `pwStoreHugeTtl` (`errors: 0`).
  - `npx jest test/postgres/redisEndToEnd.test.js --runInBand` -> exit 0 (`3/3` PASS).
  - `npm run test:coverage` -> exit 0 (**489/489 suites, 6,412 passed, 13 skipped, 0 failed**; statements `97.33%`, branches `86.17%`, functions `98.15%`, lines `98.64%`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4 --silent` -> exit 0 (**431/431 suites, 5,737 passed, 13 skipped, 0 failed**; statements `96.58%`, branches `84.9%`, functions `95.44%`, lines `98.13%`).
  - `npm run lint` & `npm --prefix app/fiori-app run lint` -> exit 0 (0 findings).
  - `npm run scan:secrets` -> exit 0 (`0` findings / `1,249` files).
  - `npm run scan:dependencies` -> exit 0 (`0` prod vulnerabilities root & Fiori).
  - `npx cds compile srv --to json` -> exit 0.
  - `npm --prefix app/fiori-app run build` -> exit 0 (`1.36 s`).
  - `git diff --check` -> exit 0.
- **NOT VERIFIED:** production deployment / `docker compose --profile redis up -d redis` on `sapserver`, live TLS (`rediss://`) Redis server, Playwright browser E2E (`app/` unchanged).
- **REMAINING RISKS:** (1) Redis cache is opt-in via `REDIS_URL` (defaults off); (2) split-brain window of up to `5s` (`SHARED_VERSION_REDIS_TTL_MS`) if DB commits a new authz version and Redis epoch rotation/delete both fail simultaneously; (3) `volatile-lru` relies on every data key carrying a TTL while `ns-ver:*` metadata keys have no TTL; (4) `/health/dependencies` calls `ping()` directly (bounded by `500ms`), so repeated calls during a hung Redis incur up to `500ms` latency inside the health cache window.
- **NEXT:** owner review before any commit, push, or enabling `REDIS_URL` + `REDIS_PASSWORD` in `.env` / `docker-compose.yml` profile `redis`.

### 2027-01-01 16:00 IST — Implement Redis end-to-end cache layer and harden `sessionPasswordStore` — PARTIAL (local, not committed, not pushed; not deployed)

- **REASON:** user requested end-to-end Redis integration with caching, expiration, invalidation, concurrency, failure-injection/stress testing, graceful fallback, regression, coverage, lint, and production build checks while keeping existing ADR-0009 decisions (`session-store` stays `noeviction` for encrypted SAP passwords only; PostgreSQL stays source of truth for sessions/throttles; `/health/ready` stays DB-only).
- **CHANGED:**
  - New: `srv/common/redisConfig.js`, `srv/common/redisCache.js`, `test/support/redisCacheServer.js`, `test/postgres/redisEndToEnd.test.js`, `test/unit/common/redisConfig.test.js`, `test/unit/common/redisCache.test.js`, `test/unit/common/ttlCacheRedis.test.js`, `test/unit/common/businessConfigResolverRedis.test.js`.
  - Updated: `srv/auth/sessionPasswordStore.js`, `srv/common/TtlCache.js`, `srv/auth/authorization/authorizationCache.js`, `srv/auth/authorization/capEnforcer.js`, `srv/common/BusinessConfigResolver.js`, `srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter.js`, `srv/common/health.js`, `server.js`, `docker-compose.yml`, `.env.docker.example`, `.env.example`, `test/integration/health.test.js`, `test/unit/auth/sessionPasswordStore.test.js`, `test/unit/common/healthDefaultChecks.test.js`, `test/unit/serverLifecycle.test.js`.
- **DEFECTS FOUND & FIXED DURING TESTING:**
  1. `srv/common/redisCache.js`: `lastOomWarnAt = 0` suppressed the first OOM warning when `now() < 30000` (fixed to `null`).
  2. `srv/common/redisCache.js`: `getOrSet()` awaited `this.get()` before checking `inFlight` (fixed to check `inFlight` synchronously first).
  3. `srv/common/redisCache.js`: unawaited `delCorrupt` logged `Disconnects client` if `close()` ran immediately (fixed `_recordFailure` to return early when `closed`).
  4. `srv/common/redisCache.js` & `srv/common/TtlCache.js`: stale-write-after-invalidate race reproduced on real Valkey (slow `getOrSet()` wrote stale `v0` data into invalidated namespace `v1`); fixed by pinning `namespaceVersion` captured at miss time and checking `inFlight.get(sk) === promise` before L1/L2 writeback.
  5. `srv/auth/sessionPasswordStore.js`: `Infinity` `ttlMs` bypassed `!(ttlMs > 0)` (fixed with `Number.isFinite(ttlMs)`); added URL scheme validation, reconnect backoff cap, safe `open`/`save`, chunked `remove`, OOM tracking, `ping`, `getStats`.
  6. `test/support/redisCacheServer.js`: `docker restart` assigned a new ephemeral port; fixed by pre-allocating a free loopback port.
  7. Unit-only line coverage was `97.98%` after adding Redis code; added targeted unit tests to reach `98.13%` (`> 98%` gate).
- **TEST DECISION:** TEST ADDED & TEST UPDATED — unit suites (`redisConfig`, `redisCache`, `ttlCacheRedis`, `businessConfigResolverRedis`, `sessionPasswordStore`, `healthDefaultChecks`, `serverLifecycle`), integration (`health.test.js`), and real-Valkey E2E (`test/postgres/redisEndToEnd.test.js`).
- **RESULT:**
  - `npm run test:coverage` -> exit 0 (`489/489` suites, `6,406` passed, `13` skipped; lines `98.51%`, statements `97.18%`, branches `86.02%`, functions `97.95%`).
  - `npx jest test/unit --coverage --coverageThreshold='{}' --maxWorkers=4 --silent` -> lines `98.13%`, statements `96.57%`, branches `84.9%`, functions `95.33%` (`430/431` passed before fixing `redisConfig.test.js` hostname test input).
  - Post-edit targeted unit tests (`redisConfig`, `redisCache`, `ttlCacheRedis`, `sessionPasswordStore`, `serverLifecycle`) -> exit 0 (`5/5` suites, `51/51` passed).
  - Real Valkey E2E (`redisEndToEnd.test.js`) -> exit 0 (`3/3` tests: caching/TTL/invalidation/SCAN/stampede/stale-write race/pause timeout/circuit breaker/restart/stop/`noeviction` OOM/`allkeys-lru` eviction).
  - Live stress harness (500 mixed concurrent ops in `8ms`, 200-caller herd `1` fetch/key, `WRONGPASS`, TCP blackhole `203ms`, flaky RST auto-recovery `18/20` hits, `0` unhandled rejections, `0` `inFlight` leaked).
  - `npm run lint`, `npm run scan:secrets` (`0` findings / `1,249` files), `npm run scan:dependencies` (`0` prod vulnerabilities root & Fiori), `npx cds compile srv --to json`, `npm --prefix app/fiori-app run build` (`1.74s`), `git diff --check` -> **PASS**.
- **NOT VERIFIED:** production deployment / `docker compose up -d redis` on `sapserver`, live TLS (`rediss://`) Redis server, full `npm run test:coverage` re-run after the test-only `redisConfig.test.js` / `serverLifecycle.test.js` edits, Playwright browser E2E (`app/` unchanged).
- **RISK / ROLLBACK:** low; Redis cache is opt-in via `REDIS_URL` (defaults off). Rollback by unsetting `REDIS_URL` or reverting the diff.
- **NEXT:** owner review before any commit, push, or enabling `REDIS_URL` + `REDIS_PASSWORD` in `.env` / `docker-compose.yml` profile `redis`.

### 2027-01-01 15:02 IST — Fix open Dependabot alerts in `app/fiori-app` — PARTIAL (local, not committed, not pushed; 2 root alerts upstream-blocked)

- **REASON:** user requested fixing all open Dependabot alerts on GitHub (`15` open: `13` in `app/fiori-app/package-lock.json`, `2` in root `package-lock.json`).
- **CHANGED:** `app/fiori-app/package.json` (`overrides`: `glob` `^14.0.6` -> `^15.0.21`, `minimatch` `^11.0.8` -> `^11.0.33`, added `tar: ^8.2.4` and `parse5: ^8.1.1`) and regenerated `app/fiori-app/package-lock.json` (`glob@15.0.21`, `tar@8.2.4`, `minimatch@11.0.33`, `parse5@8.1.1`).
- **FIXED (13/15 Dependabot alerts):** `#201`, `#202` (`glob`), `#177`–`#187` (`tar`). Also cleared `parse5` (`GHSA-wp8c-jm64-5g84`) from `app/fiori-app` `npm audit` (10 -> 4 high; remaining 4 are `pacote` dev-only under `@ui5/project`/`@ui5/cli`/`@ui5/linter`).
- **BLOCKED UPSTREAM (2/15 Dependabot alerts):** `#203` (high `ws@8.23.3`, patched `8.23.4`) and `#199` (low `tar8@8.1.9`, patched `8.2.1`) are bundled inside `@sap/cds-dk@10.2.2` (`node_modules/@sap/cds-dk/node_modules/ws` and `node_modules/@sap/cds-dk/node_modules/tar8`). Confirmed `@sap/cds-dk` latest on npm is `10.2.2`; npm `overrides` cannot override bundled dependencies inside a published tarball.
- **TEST DECISION:** TEST NOT POSSIBLE — dependency override fix; verified via production scans, `ui5lint`, and `ui5 build --all`.
- **RESULT:**
  - `npm --prefix app/fiori-app install` -> exit 0.
  - `npm --prefix app/fiori-app audit` -> exit 1 (`4` high, all dev-only `pacote 11.2.7 - 21.5.0`; `glob`, `tar`, and `parse5` cleared).
  - `npm run scan:dependencies` -> exit 0 (Root: 0 vulnerabilities; Fiori App: 0 vulnerabilities).
  - `npm audit --omit=dev && npm --prefix app/fiori-app audit --omit=dev` -> exit 0 (0 vulnerabilities each).
  - `npm --prefix app/fiori-app run lint` (`ui5lint`) -> exit 0 (no findings).
  - `npm --prefix app/fiori-app run build` (`ui5 build --all`) -> exit 0 (succeeded in 1.17 s).
  - `git diff --check` -> exit 0.
- **NEXT:** await explicit user approval before committing and pushing to `origin/stable` so GitHub Dependabot rescans and closes the 13 `app/fiori-app` alerts; monitor `@sap/cds-dk > 10.2.2` for `#203` and `#199`.

### 2027-01-01 14:05 IST — Verified SAP standard BAPI error translation for Request Gate & PM — COMPLETE (local, not committed, not pushed; no live SAP write)

- **REASON:** user requested actionable business translation of SAP BAPI errors (missing storage location, missing accounting/valuation, `BUS2093` creation failure), root-cause prioritization, raw message logging, and verifying reservation status before claiming "not created".
- **SAP (READ-ONLY, `DS4CLNT220` `T100`):** verified exact classes/numbers/texts for `M3 352`, `M3 206`, `M7 238`, `M3 757`, `M3 351`, `M3 354`, `M3 058`, `M7 078`, `M7 232`, `M7 249`, `M3 305`, `M3 353`, `BAPI 001`.
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-notification/mapper.js` (`v1`–`v4` in `classifyBapiReturn`), added `srv/integration/s4hana/pm/bapiErrorTranslator.js`, wired into `srv/integration/s4hana/pm/maintenance-order/gatePass.js` (also checks `openReservation` when no reservation number is returned) and `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js` (`create`, `_maintainAndRefresh`); added `test/unit/pm/bapiErrorTranslator.test.js`, updated `test/unit/pm/maintenanceOrderGatePass.test.js`.
- **TEST DECISION:** TEST ADDED (`bapiErrorTranslator.test.js`); TEST UPDATED (`maintenanceOrderGatePass.test.js`).
- **RESULT:**
  - `npm run test:coverage` -> exit 0: **484/484 suites, 6,368 passed, 13 skipped, 0 failed**; statements `97.37%`, branches `86.07%`, functions `98.28%`, lines `98.65%`.
  - `verifyMaintenanceActions.e2e.js` (isolated server + Google Chrome) -> **36/36 PASS**, exit 0.
  - `npx cds compile srv/ --to json`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check` -> 0 issues.
- **NOT VERIFIED:** no live SAP write triggered (not authorized).
- **NEXT:** await explicit user approval before any Git commit/push or live test.

### 2027-01-01 13:54 IST — Audit & fix existing Request Gate Pass implementation — COMPLETE (local, not committed, not pushed; no live SAP write)

- **REASON:** user requested audit & fix of existing Request Gate Pass on maintenance order `4000058569` without creating a duplicate workflow or damaging Add Operation / Add Component.
- **FOUND (code + live READ-ONLY check on `4000058569`):**
  1. Architecture verified: no `ZGATEPASS` program or custom DB approval table exists in SAP/repo (`docs/abap/system-metadata.md:1967-1977`); the SAP 301 transfer reservation (`SGTXT = 'PM order <orderNo>'`) IS the gate pass request; stores transfer & print in SAP.
  2. Live `readGatePass('4000058569')` returned `RESB` items unsorted (`0003`, `0001`, `0002`).
  3. `createGatePass` built `new Set(input.items || [])` without trimming/deduping empty or padded item strings.
  4. `GatePass.js` hardcoded `RECEIVING_PLANT = "1520"` instead of using `oRequest.receivingPlant` from backend `getGatePass`.
  5. `GatePass.js` allowed submitting `sendingPlant === receivingPlant` to the server without an immediate UI check.
  6. `onChangeGatePassCode` did not verify `sendingPlant` stayed unchanged when resolving `sendingStorageLocation` name (stale lookup race).
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-order/gatePass.js`, `app/fiori-app/webapp/modules/pm/maintenance-order/controller/GatePass.js`, `app/fiori-app/webapp/i18n/i18n.properties`, `app/fiori-app/webapp/i18n/i18n_en.properties`, `test/unit/pm/maintenanceOrderGatePass.test.js`.
- **TEST DECISION:** TEST UPDATED (`maintenanceOrderGatePass.test.js` — sorting, item normalization, same-plant UI check, stale `sendingStorageLocation` lookup race).
- **RESULT:**
  - `npm run test:coverage` -> exit 0: **483/483 suites, 6,349 passed, 13 skipped, 0 failed**; statements `97.37%`, branches `86.09%`, functions `98.31%`, lines `98.64%`.
  - `verifyMaintenanceActions.e2e.js` (isolated server + Google Chrome) -> **36/36 PASS**, exit 0.
  - `npx jest test/unit/pm/maintenanceOrderGatePass.test.js` -> **32/32 PASS**.
  - `npx cds compile srv/ --to json`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check` -> 0 issues.
- **NOT VERIFIED:** live `requestGatePass` write on `4000058569` (not authorized; no write performed).
- **NEXT:** await explicit user approval before any Git commit/push or live SAP write.

### 2027-01-01 13:48 IST — Fix npm devDependency vulnerabilities (38 -> 8; prod 0) — PARTIAL (local, not committed, not pushed)

- **REASON:** user asked to fix vulnerabilities after GitHub Dependabot reported 23 alerts on default branch.
- **FOUND:** `npm audit --omit=dev` (root and `app/fiori-app`) already reported **0** production vulnerabilities. Full `npm audit` reported **38** devDependency findings (24 moderate, 14 high). Blind `npm audit fix --dry-run` would have downgraded `node-gyp` and added vulnerable `tar@6.2.1` (38 -> 44 findings), so it was rejected.
- **CHANGED:** `package.json` `overrides` (`@isaacs/nonrecursive-glob-match` `^1.1.15`, `glob` `^15.0.21`, `minimatch` `^11.0.33`, `parse5` `^8.1.1`, `tar` `^8.2.4`, `ws` `^8.23.4`) + `npm install` + `npm update js-yaml` (`package-lock.json`).
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `npm run scan:dependencies`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `npx cds compile srv/ --to json`, `npx jest test/unit/pm/`.
- **RESULT:**
  - `npm audit --omit=dev` (root & `app/fiori-app`) and `npm run scan:dependencies`: **0 vulnerabilities**, exit 0.
  - Full `npm audit`: **38 -> 8** (2 low, 6 high; 0 moderate, 0 critical). Remaining: `pacote` (`<=21.5.0`, under `@ui5/project`, major bump `22.x` not forced) and `tar8`/`ws` (**bundled** inside `@sap/cds-dk@10.2.2`, latest release).
  - `npm run lint`, `npm --prefix app/fiori-app run lint`, `npx cds compile srv/ --to json`, `git diff --check`: 0 issues.
  - `npx jest test/unit/pm/`: **38/38 suites, 637/637 tests PASS**.
- **NEXT:** await user approval to commit/push `package.json`, `package-lock.json`, and `WORKSTATUS.md`. Revisit `tar8`/`ws` when SAP releases `@sap/cds-dk > 10.2.2` and `pacote` when `@ui5/project` updates it.

### 2027-01-01 13:43 IST — Controlled live SAP write proof of Add Component on order `4000058569` — PASS

- **SAP (WRITE, explicit written approval, `DS4CLNT220`, order `4000058569`):**
  - Pre-check READ-ONLY: status `REL  CSER MSPT PRC` (`componentsAllowed: true`), `MARA-MEINS = 'NOS'`, `MARC` extended in `1520` (`LVORM = ''`, `LGPRO = ''`, `LGFSB = ''`), `T001L` `1520`/`FB02` (`Anshu Engg`), no duplicate component.
  - Input: `{ maintenanceOrder: '4000058569', product: '8000009748', plant: '1520', requiredQuantity: 10, unit: 'NOS', storageLocation: 'FB02' }` (backend derived `ACTIVITY: '0010'`, `ITEM_CAT: 'L'`).
  - `BAPI_ALM_ORDER_MAINTAIN`: `IW 085` `"Order 4000058569 saved with notification 10053073"`, `IWO_BAPI2 110` `"BAPI control was ended"`.
  - `BAPI_TRANSACTION_COMMIT` (`WAIT: 'X'`): `NUMBER: '000'`.
  - Read-back (`API_MAINTENANCEORDER;v=2`): created op `0010`, comp `0010`, material `8000009748`, qty `10 NOS`, plant `1520`, SLoc `FB02`, item cat `L`, reservation `560022`. Existing component on op `0050` (`1 NOS`, `FB01`, resv `560022`) verified untouched.
- **NOTE:** no application code changed; scratch script kept outside repo. No Git commit/push/deploy performed.
- **NEXT:** commit, push, and deploy only with explicit user approval.

### 2027-01-01 13:38 IST — Final verification of Add Component post-`_clearMaterialDerived` — COMPLETE (local, not committed, not deployed; live SAP write pending written "go")

- **RESULT:**
  - Post-fix `npm run test:coverage`: exit 0 — **483/483 suites, 6,346 passed, 13 skipped, 0 failed**; statements `97.37%`, branches `86.09%`, functions `98.3%`, lines `98.64%`.
  - Post-fix `verifyMaintenanceActions.e2e.js` (isolated server + installed Google Chrome): **36/36 PASS**, exit 0.
  - `npx cds compile srv/ --to json`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check`: 0 issues.
- **AUDIT:** material selection/clearing/stale API prevention (`_clearMaterialDerived`, `_iMatDefaultsSeq`), `MARA-MEINS` unit and `MARC-LGPRO`->`LGFSB` storage-location auto-fill, `IT_METHODS`/`IT_COMPONENT` payload, commit/rollback/idempotency/read-back all verified. Static UI5 suggestion lists (`units`, `itemCategories`) retained intentionally — no verified dynamic OData replacement in repo.
- **NOT VERIFIED:** live SAP `addComponent` write (no write performed; requires explicit written "go" + a released `REL` test order; `4000058569` is `CRTD`).
- **NEXT:** commit/push only with explicit user approval; perform live `addComponent` test only with explicit written "go" on an approved released test order.

### 2027-01-01 13:35 IST — Second deep verification of Add Component: full coverage gate + material-change stale-defaults fix — PARTIAL (local, not committed, not deployed)

- **REASON:** user requested second deep verification: full `npm run test:coverage`, audit defaults/sorting/`MARA-MEINS`/`MARC-LGPRO`→`LGFSB`/item category, plant-scope & released-order checks, frontend/backend consistency, async races, and error handling.
- **FOUND (FIXED):** `MaintenanceOrderDetail.controller.js` kept previous material's `unit`, `storageLocation`, `compNames/storageLocation`, `selectedMaterialName`, and in-flight `getMaterialDefaults` request when changing or clearing `product`. Added `_clearMaterialDerived()` (bumps `_iMatDefaultsSeq` and clears stale fields) and wired it into `onLiveChangeMaterial` (when empty), `onChangeMaterial`, `onSelectMaterial`, and `onMaterialVhConfirm`.
- **CHANGED:** `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js`, `test/unit/pm/maintenanceOrderDetailController.test.js`.
- **TEST DECISION:** TEST UPDATED (`maintenanceOrderDetailController.test.js` — clearing/changing material + late response invalidation).
- **RESULT:**
  - `npm run test:coverage` (before `_clearMaterialDerived` edit): exit 0 — **483/483 suites, 6,345 passed, 13 skipped, 0 failed** (statements `97.37%`, branches `86.09%`, functions `98.3%`, lines `98.64%`).
  - After `_clearMaterialDerived` edit: `npx jest` on 4 affected PM suites -> **4/4 suites, 136/136 tests PASS**; `npx cds compile srv/ --to json`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check` -> clean.
  - Earlier `verifyMaintenanceActions.e2e.js` (isolated server + Chrome): **36/36 PASS** (not rerun after `_clearMaterialDerived` edit).
- **NOT VERIFIED:** `verifyMaintenanceActions.e2e.js` and full `npm run test:coverage` rerun after `_clearMaterialDerived` edit; live SAP `addComponent` write (requires explicit written "go" + a released test order — `4000058569` is `CRTD`).
- **NEXT:** rerun E2E / full coverage if wanted before commit; perform live `addComponent` proof only on an approved released test order with explicit written "go".

### 2027-01-01 13:32 IST — Optimize Add Component with backend-driven order & material-master defaults — PARTIAL (local, not committed, not deployed)

- **REASON:** user requested minimizing manual input in Add Component by moving derivable defaults and validations to the backend using verified SAP master data, without hardcoding or live SAP writes.
- **FOUND (code + live READ-ONLY DS4 check):**
  - `MaintenanceOrderDetail.controller.js` picked `aOps[0].operation`, which returned `0050` instead of `0010` on unsorted SAP OData responses (observed on `4000058569`).
  - Typing a material number (without picking from suggestion) did not derive `MARA-MEINS` unit or storage location; `addComponent` rejected omitted `unit`/`operation`/`plant`/`itemCategory` with 400.
  - Plant and Storage Location showed no display names beside codes (`STANDARD.md` §4); `Item Category` label lacked `required="true"`; dialog had no `initialFocus`.
  - Live READ-ONLY DS4: `T418T` confirmed `L` = `Stock item`, `N` = `Non-stock item`; `MARC` (`WERKS = '1120'`) confirmed `LGPRO` populated on materials (e.g. `8300000205` -> `PT01`).
- **CHANGED:** added `srv/integration/s4hana/pm/maintenance-order/componentDefaults.js`; exposed `getComponentDefaults` and `getMaterialDefaults` in `srv/pm/maintenance-order/service.cds`, `srv/pm/maintenance-order/service.js` (with plant-scope guards), and `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`; updated `addComponent` to derive omitted (`undefined`) fields while preserving explicit empty/invalid rejection and `assertComponentsAllowed`; updated `AddComponentDialog.fragment.xml` (`initialFocus="pmAddCompMaterial"`, Plant/SLoc `description`, `required="true"` on Item Category, `change=".onChangeMaterial"`, `liveChange=".onLiveChangeStorageLocation"`) and `MaintenanceOrderDetail.controller.js` (sequence-guarded `getComponentDefaults` and `getMaterialDefaults`).
- **TEST DECISION:** TEST ADDED (`test/unit/pm/maintenanceOrderComponentDefaults.test.js`); TEST UPDATED (`roleDefinitions.test.js`, `maintenanceOrderDetailController.test.js`, `maintenanceOrderServiceHandlers.test.js`, `verifyMaintenanceActions.e2e.js`).
- **RESULT:**
  - `npx cds compile srv/ --to json`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check` -> PASS (0 issues).
  - 42/43 suites passed initially (780/782 tests); fixed mock in `maintenanceOrderDetailController.test.js` -> `43/43` PASS.
  - `verifyMaintenanceActions.e2e.js` (isolated server + Google Chrome) -> **36/36 PASS**, exit 0.
- **NOT VERIFIED:** full `npm run test:coverage` gate and live SAP `addComponent` write (requires explicit written "go" + released test order).
- **ASSUMPTIONS:** `MARC-LGPRO` -> `MARC-LGFSB` fallback leaves storage location empty when both are blank (never guesses). **ROLLBACK:** revert these files; no database or SAP schema change.
- **NEXT:** run full `npm run test:coverage` before commit; perform live `addComponent` test only on an approved released test order with explicit written "go".

### 2027-01-01 13:20 IST — Controlled live SAP write proof of Add Operation (`PM01`, `PM02`, `PM03`) on order `4000058569` — PASS

- **SAP (WRITE, explicit written `GO` from user, `DS4CLNT220`, test order `4000058569` `TEST-BY-SAP-TEST-KCD1`):**
  - Pre-check READ-ONLY: status `CRTD NMAT PRC`, plant `1120` (`Genesis`), work center `MECH` (`Mechanical department`), existing ops `0010` & `0020` (`PM01`); `getOperationDefaults` returned `0030`, `INR`, `AE01`, `SERV`, `609000` with live SAP names.
  - **`0030` (`PM01`, internal):** minimal input `{ maintenanceOrder: '4000058569', description: 'TEST PM01 AUTO' }` — backend derived `0030`, `PM01`, `MECH`, `1120`. BAPI: `IW 085`, `IWO_BAPI2 110`. Commit `000`. Read-back confirmed.
  - **`0040` (`PM02`, external):** minimal input `{ maintenanceOrder: '4000058569', controlKey: 'PM02', description: 'TEST PM02 AUTO', purchasingGroup: '131', unit: 'H', price: '100' }` — backend derived `0040`, `MECH`, `1120`, `SERV`, `AE01`, `0000609000`, `1`, `INR` (`T001-WAERS`). BAPI: `IW 085`, `IWO_BAPI2 110`. Commit `000`. Read-back confirmed with PR `10046583` item `10` (`ZNB`, `PENDING`).
  - **`0050` (`PM03`, external service text line):** minimal input `{ maintenanceOrder: '4000058569', controlKey: 'PM03', description: 'TEST PM03 AUTO', purchasingGroup: '131', serviceLines: [{ service: '', shortText: 'TEST TEXT LINE', quantity: 1, unit: 'NOS', price: 10, glAccount: '609000' }] }` — backend derived `0050`, `MECH`, `1120`, `SERV`, `AE01`, `1 LE`. BAPI: `IW 085`, `IWO_BAPI2 110`. Commit `000`. Read-back confirmed with PR `10046584` item `10` (`ZNB`, `PENDING`).
  - Existing operations `0010` and `0020` verified untouched.
- **NOTE:** no repo files changed during this live write test (scratch script kept outside repo). SAP created PRs `10046583` and `10046584` even though order `4000058569` is `CRTD`.
- **NEXT:** commit, push, and deploy only with explicit user approval.

### 2027-01-01 13:17 IST — Final verification and closure of Add Operation — COMPLETE (local, not committed, not deployed; live SAP write pending written "go")

- **REASON:** user requested final closure: full `npm run test:coverage`, Playwright `verifyMaintenanceActions.e2e.js` on isolated server, live READ-ONLY SAP checks for `T001K`/`T001`/`T024W`, fix plant-change async race, consistent work-center derivation on `addOperation`, lint, and `git diff --check`.
- **SAP (READ-ONLY, DS4 via `tools/start.js` `buildLaunchEnv`):**
  - `T001K`: `1110`–`1160` -> `BUKRS 1000`; `2100`, `2120` -> `BUKRS 2000`.
  - `T001`: `1000` -> `INR`, `2000` -> `INR` (confirms dynamic `T001-WAERS`).
  - `T024W`: `1110`–`1150` -> `AE01`–`AE05`; `1160` -> `AE01`–`AE02`; `2100` -> `AE04`, `AS01`, `AS02`; `2120` -> `AS01`, `AS02` (confirms `AE01`/`AS01` are valid assigned orgs; multiple `EKORG`s per plant mean `T024W` alone cannot pick a single default).
- **CHANGED:**
  - `srv/integration/s4hana/pm/maintenance-order/operationDefaults.js`: extracted shared `resolveWorkCenter(adapter, order, plant)`.
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`: `addOperation` reuses `resolveWorkCenter` when `workCenter` is omitted and `order.mainWorkCenter` is empty.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js`: guarded plant-scoped fields (`workCenter`, `purchasingOrganization`, `currency`, and names) in `_applyOperationDefaults` by `bSamePlant`; placed `operation` right after `maintenanceOrder` in `onSubmitAddOperation` payload.
  - `test/e2e/pm/verifyMaintenanceActions.e2e.js`: trimmed hidden screen-reader text from `pmAddOpNumber.innerText()` (`split('\n')[0]`).
  - `test/unit/pm/maintenanceOrderOperationDefaults.test.js` and `test/unit/pm/maintenanceOrderExternalOperation.test.js`: added equipment work-center fallback test on `addOperation` and plant-change async race test.
- **TEST DECISION:** TEST UPDATED (unit + E2E).
- **RESULT:**
  - `npm run test:coverage` -> exit 0: **482/482 suites, 6,335 passed, 13 skipped, 0 failed** (statements `97.39%`, branches `86.15%`, functions `98.3%`, lines `98.67%`).
  - `verifyMaintenanceActions.e2e.js` (isolated server + Google Chrome) -> **36/36 PASS**, exit 0.
  - After key-order edit in `MaintenanceOrderDetail.controller.js`: `npx jest` on 3 affected PM operation suites -> **3/3 suites, 110/110 tests PASS**.
  - `npm run lint`, `npm --prefix app/fiori-app run lint`, `git diff --check` -> no issues.
- **NOT VERIFIED:** live SAP `addOperation` write on order `4000058569` (pending explicit written "go"); Playwright default `chromium_headless_shell-1200` remains missing (installed Google Chrome used instead).
- **NEXT:** commit/push/deploy only with user approval; run live `addOperation` test on order `4000058569` only after explicit written "go".

### 2027-01-01 13:10 IST — Second deep verification of Add Operation: contract fixes, `T001K` fallback fix, E2E update — PARTIAL (local, not committed, not deployed)

- **REASON:** user requested second deep verification: run `verifyMaintenanceActions.e2e.js`, run full `npm run test:coverage`, audit `PM01`/`PM02`/`PM03` BAPI payloads, verify currency/fallback/unknown-plant handling, rollback/commit/read-back, and fix confirmed issues.
- **FOUND (FIXED):**
  1. `test/unit/integration/sapServiceRegistryContract.test.js` failed: `MaintenanceOrderService` lacked `T001` and `T001K` in `srv/integration/s4hana/sapServiceRegistry.js`.
  2. `test/unit/common/roleDefinitions.test.js` failed: `MaintenanceUser` allowlist lacked `saps4hana.pm.MaintenanceOrderService.getOperationDefaults`.
  3. `srv/integration/s4hana/pm/maintenance-order/operationDefaults.js`: `resolveOrderCurrency` put `_companyCodeOf` inside the same `try/catch` as `T001K`/`T001`, so a `_companyCodeOf` error skipped the `T001K` fallback.
  4. `test/e2e/pm/verifyMaintenanceActions.e2e.js`: still called `input('pmAddOpNumber').inputValue()` after `pmAddOpNumber` became a read-only `ObjectStatus`, and lacked the `getOperationDefaults` mock response.
- **CHANGED:** `srv/integration/s4hana/sapServiceRegistry.js`, `srv/integration/s4hana/pm/maintenance-order/operationDefaults.js`, `test/unit/common/roleDefinitions.test.js`, `test/unit/pm/maintenanceOrderOperationDefaults.test.js`, `test/e2e/pm/verifyMaintenanceActions.e2e.js`.
- **TEST DECISION:** TEST UPDATED (`roleDefinitions.test.js`, `maintenanceOrderOperationDefaults.test.js`, `verifyMaintenanceActions.e2e.js`).
- **RESULT:**
  - `npm run test:coverage` (before the 2 contract fixes): exit 1 — 480/482 suites, 6,331 passed, 2 failed, 13 skipped; statements `97.39%`, branches `86.15%`, functions `98.3%`, lines `98.67%`.
  - Targeted rerun after fixes: `npx jest sapServiceRegistryContract.test.js roleDefinitions.test.js maintenanceOrderOperationDefaults.test.js` -> 3/3 suites, 26/26 tests PASS.
  - `npm run lint` -> no issues; `git diff --check` -> clean.
  - `verifyMaintenanceActions.e2e.js` -> **BLOCKED**: Playwright `chromium_headless_shell-1200` executable missing; Chrome fallback timed out waiting for `pmOrderDetailStatus` (no local server running on `localhost:4004`; task cancelled).
- **NOT VERIFIED:** full `npm run test:coverage` rerun after the 2 contract fixes; `verifyMaintenanceActions.e2e.js` execution against a running isolated local server; live `T024W` table read for plants outside `1110`–`1160`/`2100`/`2120`; live `T001K`/`T001` read and live `BAPI_ALM_ORDER_MAINTAIN` write on order `4000058569` (requires written "go").
- **NEXT:** start isolated local server and run `verifyMaintenanceActions.e2e.js` (with installed Chrome or `npx playwright install`), rerun full `npm run test:coverage`, and verify live SAP only after explicit written "go".

### 2027-01-01 13:06 IST — Derive Add Operation currency from SAP `T001-WAERS` instead of hardcoded `INR` — PARTIAL (local, not committed, not deployed)

- **REASON:** user asked to eliminate unverified/hardcoded defaults and align Add Operation strictly with standard `BAPI_ALM_ORDER_MAINTAIN` behavior.
- **FOUND:** `srv/common/BusinessConfigCustomizer.js:55-64` and `srv/integration/s4hana/sapServiceRegistry.js:252` already verify `T001K` (`BWKEY` -> `BUKRS`) and `T001` (`BUKRS` -> `WAERS`). `MaintenanceOrderAdapter._companyCodeOf(orderNo)` already reads `CompanyCode`.
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-order/operationDefaults.js` (removed `DEFAULT_CURRENCY = 'INR'`, added `resolveOrderCurrency` using `_companyCodeOf` -> `T001-WAERS` with `T001K` fallback, returning `''` when unavailable), `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js` (resolves currency on `PM02` `addOperation` when `price` is set and `currency` is omitted), and `test/unit/pm/maintenanceOrderOperationDefaults.test.js` (added `resolveOrderCurrency` tests incl. non-INR `USD` and failure fallback).
- **TEST DECISION:** TEST UPDATED (`test/unit/pm/maintenanceOrderOperationDefaults.test.js`).
- **RESULT:** `npx jest` on 5 PM operation suites -> 5/5 suites, 190/190 tests PASS; `npm run lint` no issues; `git diff --check` clean.
- **NOT VERIFIED:** live `T001K`/`T001` read and live `BAPI_ALM_ORDER_MAINTAIN` write on order `4000058569` (requires written "go"), Playwright `verifyMaintenanceActions.e2e.js`, and full `npm run test:coverage`.
- **ASSUMPTIONS:** none for `T001K`/`T001` contract (verified in `BusinessConfigCustomizer.js:55-64`). **ROLLBACK:** revert these three files.
- **NEXT:** run Playwright E2E + full coverage gate when ready; verify live `addOperation` on order `4000058569` only after explicit written "go".

### 2027-01-01 13:01 IST — Optimize Add Operation with backend-driven defaults and read-only auto-assigned number — PARTIAL (local, not committed, not deployed)

- **REASON:** user requested moving reliably derivable Add Operation fields, defaults, calculations, and validations to the backend, hiding unnecessary editable technical inputs, and fixing hardcoded frontend defaults.
- **FOUND:** `ExternalOperation.js` hardcoded `purchasingOrganization: "AE01"` (wrong for plants `2100`/`2120`, which use `AS01` per `docs/abap/system-metadata.md:1949`), `materialGroup: "SERV"`, `costElement: "609000"`, `currency: "INR"`, and `TEXT_LINE` (`NOS`/`609000`). `MaintenanceOrderDetail.controller.js` calculated `_nextOperationNumber()` on the client, made `pmAddOpNumber` editable/required, did not display Plant/Work Center names beside codes, and sent 3–4 separate `searchPurchasing` calls on control-key change.
- **CHANGED:** added `srv/integration/s4hana/pm/maintenance-order/operationDefaults.js`; added `OperationDefaults` type and `getOperationDefaults(maintenanceOrder)` function to `srv/pm/maintenance-order/service.cds`, `srv/pm/maintenance-order/service.js` (with `assertOrderPlants`), and `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`; updated `addOperation` to derive omitted (`undefined`) fields while preserving explicit empty/invalid rejection; simplified `ExternalOperation.js`, `MaintenanceOrderDetail.controller.js`, and `AddOperationDialog.fragment.xml` (read-only Operation, `initialFocus="pmAddOpDesc"`, Description first, Plant/Work Center names via `description`, removed redundant `_nextOperationNumber()`); added `maintOrderUiAutoAssigned` and removed unused `maintOrderUiEG0030` in both `i18n*.properties` bundles.
- **TEST DECISION:** TEST ADDED (`test/unit/pm/maintenanceOrderOperationDefaults.test.js`); TEST UPDATED (`test/unit/pm/maintenanceOrderExternalOperation.test.js`, `test/unit/pm/maintenanceOrderDetailController.test.js`, `test/unit/pm/maintenanceOrderServiceHandlers.test.js`).
- **RESULT:** `npx cds compile srv/ --to json` exit 0; `npm run lint` and `npm --prefix app/fiori-app run lint` no issues; `npx jest test/unit/pm/` 37/37 suites, 623/623 tests PASS; `namesForScreenReaders.test.js`, `maintenanceTexts.test.js`, and `repoHygiene.test.js` PASS; `git diff --check` clean.
- **NOT VERIFIED:** live SAP `addOperation` write (requires written "go"), live `T024W` table read for plants outside `1110`–`1160`/`2100`/`2120`, Playwright `verifyMaintenanceActions.e2e.js`, and full coverage gate (`npm run test:coverage`). `cds-mcp` and `ui5-mcp` were not invoked.
- **ASSUMPTIONS:** purchasing org mapping for plants `1110`–`1160` (`AE01`) and `2100`/`2120` (`AS01`) relies on documented DS4 read (`docs/abap/system-metadata.md:1949`, 2026-12-29); unknown plants return `''`. **ROLLBACK:** revert these files; no database or SAP schema change.
- **NEXT:** run Playwright `verifyMaintenanceActions.e2e.js` and full coverage gate when ready; verify live `T024W` lookup and live `addOperation` write on order `4000058569` only after explicit written "go".

### 2026-12-31 17:14 IST — Maintenance order shows the type of the purchase requisition and warns when it is not `ZNB` — PARTIAL (committed on `stable`, not pushed)

- **REASON:** the owner asked that requisitions of external work use type `ZNB`, and that the app shows the type and warns about another one.
- **FOUND (READ-ONLY, `DS4`, client 220):** all 122 requisitions of `PM02`/`PM03` operations that could be read are `ZNB` with a release strategy (3 more not found since 2024). Source: `TCOKT-BART_001`, order category 30. Seven `NB` requisitions for maintenance orders, not made from the order, have no strategy. Details in `docs/decisions/requisition-approval-workflow-setup-2026-12-31.md`. No customizing change is needed for the type.
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-order/requisitionApproval.js` (one more field in the read that exists), `srv/pm/maintenance-order/service.cds` (`requisitionType`, `requisitionTypeWrong`), `MaintenanceOrderDetail.view.xml`, `ExternalOperation.js`, both i18n files, tests, `docs/e2e-coverage-matrix.md`, the setup request.
- **TEST DECISION:** TEST ADDED, `requisitionApproval.test.js`; TEST UPDATED, `maintenanceOrderExternalOperation.test.js` and `verifyMaintenanceActions.e2e.js`.
- **RESULT:** `npm run test:coverage` exit 0: 481 suites, 6316 tests pass, 13 skipped; lines 98.66%. After that only the wording of the warning, comments and documents changed; then unit tests alone: 424 suites, 5645 tests pass, lines 98.13%, statements 96.59%, branches 84.91%, functions 95.45% (the last three below 98%); that run ends with exit 1, because functions of `srv/authorization` (not changed here) reach 88.59% of 90% without the integration tests; the full run meets it. Browser with simulated answers on an isolated server without SAP: `verifyMaintenanceActions` 36 of 36; the five approval and external cases again after the new wording: pass. Installed Google Chrome was used. ESLint, UI5 lint, CDS compile, secret scan, `git diff --check`: no findings.
- **SAP:** READ-ONLY only. Order `4000058467` read through the changed adapter: operation `0020`, requisition `10046581`, type `ZNB`, waiting; the `PM01` operation has none.
- **NOT VERIFIED:** the warning with a real `NB` requisition (none is linked to an operation); the approval email (SAP setup open). `ui5-mcp` and `cds-mcp` failed; UI5 lint and `cds compile` were used instead.
- **ASSUMPTIONS:** none for the code. **ROLLBACK:** revert this change; no data is stored.
- **NEXT:** the owner decides on push and deployment; the SAP team makes the workflow settings.

### 2026-12-31 17:01 IST — Approvers of purchasing groups `130` and `131` confirmed — BLOCKED (SAP team)

- **REASON:** the owner confirmed that the contacts of both groups are the approvers ("Yes, both").
- **CHANGED:** setup request only: decision recorded, plants in use added (read READ-ONLY in `DS4`, client 220). Both users are unlocked and have an email address. The names are left out because the repository is public.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NEXT:** the SAP team makes the settings; after that a READ-ONLY check of them, then one test requisition with the owner's written "go".

### 2026-12-31 17:00 IST — Setup request: approval email by purchasing group — BLOCKED (SAP team)

- **REASON:** the owner wants the standard email to go to the approver of the purchasing group.
- **CHANGED:** `docs/decisions/requisition-approval-workflow-setup-2026-12-31.md` only: each purchasing group has its own release group, so SAP can choose the approver by group; start with `130` and `131`.
- **FOUND (READ-ONLY, `DS4`, client 220):** 37 groups have a contact with an email address. In 13 the contact holds the release right by role, in 24 not.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** that the contact is the approver (INFERRED); rights that come from profiles outside roles.
- **NEXT:** the owner confirms the approvers of `130` and `131`; the SAP team makes the settings.

### 2026-12-31 16:56 IST — No approval email for purchase requisition `10046581`: cause found, setup request written — BLOCKED (SAP team)

- **REASON:** the owner reported that the approval email is not sent, asked for the cause first, then chose "SAP workflow" instead of an email from the app.
- **CAUSE (CONFIRMED):** `T16FC-FRGWF` is empty ("No Workflow") for `D4`/`10` and all other codes; no approver is entered; no notification job exists. SAP therefore creates no work item and no email. Mail sending itself works. The app sends mail only for user locks and password expiry.
- **CHANGED:** new `docs/decisions/requisition-approval-workflow-setup-2026-12-31.md` and its row in `docs/INDEX.md`. No code, configuration, database or SAP object was changed.
- **SAP:** READ-ONLY, `RFC_READ_TABLE` in `DS4`, client 220, as the connection user. No write, no test email, no workflow restart.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** the event of this requisition (the purchasing events checked in the trace are from October 2025); whether the workflow tasks are general tasks; arrival in a mailbox; the production system. **ASSUMPTIONS:** marked INFERRED in the document.
- **NEXT:** the owner names the approver and a deputy for group `130` and gives the document to the SAP team.

### 2026-12-31 16:45 IST — Approval of external maintenance operations (`PM02`, `PM03`) — PARTIAL

- **REASON:** the owner asked for an approval of external work with the standard of SAP and approved the plan ("Approve plan"), with rejection in `ME54N`. `PM01` needs no approval.
- **HOW IT WORKS:** SAP makes a purchase requisition for the operation and blocks it by release strategy. The app reads that status and posts the release as the signed-in user. It keeps no approval data of its own.
- **CHANGED, screens:** requisition number with status on operations and components; a note in "Add Operation" for `PM02` and `PM03`; on the orders list the button "Approvals of External Work" with value, creator, waiting days and "Approve".
- **CHANGED, server:** `listPendingRequisitions` (reads only) and `approveRequisition`. Before the release the server checks against SAP: role, plants of the approver role, the requisition belongs to an external operation of the order, it still waits, the creator is known and is not the caller, the value is the one the approver saw. With more or fewer than one open release step nothing is posted. Success only when SAP shows the requisition as released. A repeated request gives the first result.
- **CHANGED, role:** new role `MaintenanceApprover` (explicit grant only, with plants of its own, together with a role that reads orders) and right `pmApproveRequisition`, also for Admin. The checksums of the two frozen files `srv/auth/permissions.json` and `srv/auth/appUsers.js` in `permissionsMatchCds.test.js` were updated for it.
- **FILES:** new `requisitionApproval.js` in `srv/integration/s4hana/pm/maintenance-order/` and `srv/pm/maintenance-order/`, `PendingApprovals.js`, `PendingApprovalsDialog.fragment.xml`; changed adapter, service, `sapServiceRegistry.js`, role files and seeds, three views, both `i18n` files, `tools/import-users.js`, example files, tests and documents.
- **SAP CONTRACT:** `docs/abap/system-metadata.md`, "Purchase requisitions of external operations". Reads: `C_PURREQUISITION_FS_SRV`, `API_MAINTENANCEORDER;v=2`, `BAPI_REQUISITION_GETRELINFO`. Write: `BAPI_REQUISITION_RELEASE_GEN` with `BAPI_TRANSACTION_COMMIT`.
- **SAP CHECK (READ-ONLY, `DS4`, client 220, connection user):** 35 waiting requisitions in 1.7 s; value, status and purchasing group of the requisitions looked at agree with SAP. **Found and fixed by this check:** SAP answered the value 0 unless price and quantity are asked for too, and the first version took 14.5 s.
- **TEST DECISION:** TEST ADDED.
- **RESULT:** `npm run test:coverage` exit 0: 481 suites, 6310 tests pass, 13 skipped; lines 98.66%, statements 97.39%, branches 86.15%, functions 98.29%. Unit tests alone: 424 suites, 5639 tests pass; lines 98.12%, statements 96.59% (below 98%), branches 84.91% (below 98%), functions 95.45% (below 98%). Browser with simulated answers on an isolated server without SAP: `verifyMaintenanceActions` 36 of 36, 4 cases new; role matrix: API for 15 users and screens of the 3 maintenance users pass. The Playwright browser is not installed on this Mac, so the installed Google Chrome was used with an empty profile. Lint, UI5 lint, CDS compile, secret scan and `git diff --check`: no findings. On the way: one browser case failed because the test read the page too early (test fixed), and two matrix rules failed until the new actions were listed.
- **NOT VERIFIED:** a real approval; the reads and the release with an ordinary user's rights; the pages with a personal SAP sign-in; what happens to the requisition when a completed order is opened again; the production system. `cds-mcp` could not compile the model; `npx cds compile srv/` was used instead and passes.
- **ASSUMPTIONS:** a requisition belongs to one order (INFERRED); the approver's app user or SAP session user equals the creator field of SAP when it is the same person.
- **BACKUP AND ROLLBACK:** no table changes. The start adds rows for the role and the right to the authorization tables; take the usual backup before the deployment. Rollback is the previous app version; these rows then stay without effect. Approvals already posted stay in SAP.
- **COMMIT:** approved by the owner on 2026-12-31, on local `stable` only.
- **NEXT:** the owner decides about the first real approval in SAP and about the push.

### 2026-12-31 16:18 IST — Owner confirmed both PM create forms in the local app

- **RESULT:** the owner answered "Yes, both work" to the question whether both create forms fill correctly in the local app. This closes "the pages with a personal SAP sign-in" of the entry below. The owner did not say which values or cases were tried.
- **CHANGED:** this log only. **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`repoHygiene`, `docsIndex`).
- **STILL NOT VERIFIED:** a real create with filled values (needs the owner's written "go"); a user who may not read `TQ80`.
- **NEXT:** the owner decides about the commit on `stable`. Push, pull request and deployment each need their own approval.

### 2026-12-31 16:15 IST — PM create forms fill what SAP already knows (P1 of the automation assessment) — PARTIAL

- **REASON:** the owner approved P1 ("Build P1") of `docs/decisions/pm-input-automation-assessment-2026-12-31.md`.
- **CHANGED, Create Order:** a notification (picked, typed or handed over) also fills the order type, from SAP customizing `TQ80-AUART` and only if the planning plant has it, and the work center, else that of the equipment. Equipment (picked or typed) fills both plants, work center and functional location. The next equipment replaces what the previous one filled; what the user entered stays. A line above the form says where the values come from. Names beside codes are hidden when they do not belong to the code any more.
- **CHANGED, Create Notification:** proposes type `BD` instead of `M1` (else the first allowed type). Equipment stands before the plant and fills it.
- **FIXED on the way:** (1) finding 1 of the assessment entry: the functional location of the previous equipment stayed on the order. (2) Late order types of a plant that was changed meanwhile replaced the right ones.
- **FILES:** `MaintenanceOrderAdapter.js`, `sapServiceRegistry.js` (`TQ80`), `srv/pm/maintenance-order/service.cds` (new fields in the search answers), both create controllers and views, both `i18n` files, three unit test files (one new: `createMaintenanceFormProposals.test.js`), two E2E files, assessment, `docs/INDEX.md`, `docs/e2e-coverage-matrix.md`.
- **SAP CONTRACT:** only reads, services already in use: `C_ObjPgTechnicalObject` and `API_MAINTNOTIFICATION` with `MainWorkCenter`, `MainWorkCenterPlant`; `RFC_READ_TABLE` on `TQ80`, as the signed-in user, kept 10 minutes. The create request to SAP is unchanged. A failed read costs the proposal only.
- **TEST DECISION:** TEST ADDED.
- **RESULT:** `npm run test:coverage` exit 0: 479 suites, 6251 tests pass, 13 skipped; lines 98.66%, statements 97.37%, branches 86.1%, functions 98.31%. Unit tests alone: lines 98.11%, statements 96.57% (below 98%), branches 84.86% (below 98%), functions 95.41% (below 98%); that run had 1 failure (`sapServiceRegistryContract`: `TQ80` not declared), fixed and passed in the full run after it. Browser with simulated answers: `verifyMaintenanceActions` 32 of 32, `verifyNotificationActions` 19 of 19, 3 cases new. Lint, UI5 lint, UI5 build, CDS compile, secret scan and `git diff --check`: no findings.
- **SAP CHECK (READ-ONLY, connection user):** one notification gives `ZBDN`, `MECH`, plant `1120`, and the plant has that order type; its equipment gives plants, work center and location. All 25 newest notifications have order type and work center.
- **NOT VERIFIED:** the pages with a personal SAP sign-in; whether an ordinary user may read `TQ80` (without it the order type stays empty); a real create with filled values (needs the owner's "go"). `ui5-mcp` and `cds-mcp` answered with errors; existing project patterns, UI5 lint and the CDS compiler were used instead.
- **OPEN:** Create Notification still says that no functional location is installed for machines below another equipment. On Create Order, notification and equipment stand in "Optional Fields", closed at the start.
- **BACKUP AND ROLLBACK:** no database or SAP change; rollback is the previous app version.
- **NEXT:** the owner tries both forms in the local app, then decides about the commit.

### 2026-12-31 16:06 IST — Assessment: less manual input on the PM screens — document only, waits for review

- **REASON:** the owner asked for an assessment of every way to reduce manual input on the PM screens, without any implementation.
- **CHANGED:** new `docs/decisions/pm-input-automation-assessment-2026-12-31.md` and its row in `docs/INDEX.md`. No code, configuration, database or SAP object was changed.
- **MAIN RESULT:** 18 opportunities (5 P1, 9 P2, 4 P3) and 7 ideas not recommended. The order type and work center of an order can come from its notification (149 of 149 and 143 of 143 matches), plant and work center from the equipment.
- **FINDINGS (not fixed):** (1) Create Order keeps the functional location of the previous equipment when the equipment is changed (`CreateMaintenanceOrder.controller.js`, `onSelectEquipment`). (2) Create Notification proposes type `M1`; its order type `PM01` is not set up in the eight company plants. (3) The notification screen says that no functional location is installed for machines below another equipment, although SAP has one for 3,293 of them.
- **SAP:** READ-ONLY: `RFC_READ_TABLE`, function interfaces, service metadata and OData GET, as the connection user. No write was sent. Two early reads used a wrong filter; their numbers were discarded and read again.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **RESULT:** `npx jest` on `repoHygiene`, `docsIndex` and `e2eCoverageMatrix`: 16 tests pass; `npm run scan:secrets` and `git diff --check`: exit 0.
- **NOT VERIFIED:** screens in the browser with a personal SAP sign-in; reads as an ordinary SAP user; SAP's own derivation in a new order (needs a write). **ASSUMPTIONS:** marked INFERRED in the document.
- **NEXT:** the owner reviews the document, answers its section 9 and approves package 1. No implementation before that.

### 2026-12-31 15:54 IST — Owner confirmed the creator names on the orders list — PARTIAL (local, not committed, not deployed)

- **VERIFIED BY THE OWNER:** the orders list in the local app (port 4004, own SAP sign-in) shows names. This closes the open browser check of the entry below for the orders list.
- **NOT VERIFIED:** the notifications list, the order page and the notification dialog in the browser with live SAP data.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`). **ASSUMPTIONS:** none.
- **NEXT:** commit to `stable` after the owner's approval.

### 2026-12-31 15:52 IST — "Created By" shows a name, never `IP10` and a date — PARTIAL (local, not committed, not deployed)

- **REASON:** the owner: end users do not understand values like `IP1020261231`; show the name of the creator. This replaces "show the SAP user ID" of the entry below.
- **ROOT CAUSE (live, READ-ONLY, 58,130 PM orders):** the SAP job that schedules maintenance plans (report `RISTRA20`) writes `IP10` and the date into `AUFK-ERNAM`, not a user. 57,816 orders have this mark and all of them belong to a maintenance plan. The app showed the SAP value correctly. `MHIO`/`MHIS-USERMOD` are empty in the orders checked. 52,554 of these orders have a notification, almost all of them created within one minute of the order; its creator is the user the job ran under. 5,262 orders (June and December 2025) have no notification.
- **CHANGED:** new `srv/integration/s4hana/pm/creatorNames.js`. An order with the mark takes the creator of its notification (`API_MAINTNOTIFICATION`, with the rights of the signed-in user). The names of the users come from the view `USER_ADDR`, read as the SAP connection user and only for the creators shown. New field `createdByName` in the orders list, the order detail and the notifications list; `createdByUser` and `createdBy` stay unchanged. Both lists, the order page and the notification dialog show the name. No name in SAP: the user ID. No notification: "Automatic (maintenance plan)".
- **FILES:** `creatorNames.js`, `MaintenanceOrderAdapter.js`, `MaintenanceNotificationAdapter.js`, `sapServiceRegistry.js`, both PM `service.cds`, `MaintenanceOrders.view.xml`, `MaintenanceOrderDetail.view.xml`, `MaintenanceNotifications.view.xml`, `NotificationDetailDialog.fragment.xml`, both i18n files (`pmCreatedByPlan`), `test/unit/pm/creatorNames.test.js` (new), `test/unit/pm/maintenanceOrderAdapter.test.js`, `test/e2e/pm/verifyPmScreens.e2e.js`, `docs/deployment/sap-connection-user-role.md`, `docs/e2e-coverage-matrix.md`.
- **INTEGRATION CHECK:** (1) `API_MAINTNOTIFICATION/MaintenanceNotification` and `USER_ADDR`, both already used by the app; (2) `$filter` on up to 50 notification numbers, answers come without leading zeros; (3) signed-in user for the notifications, connection user for the names; (4) `USER_ADDR` is already in the role of the connection user, no new SAP right; (5) reads only; a failed read costs the name, never the list. Notifications not readable for a user: "Automatic (maintenance plan)".
- **TEST DECISION:** TEST ADDED (`creatorNames.test.js`, 9 cases) and TEST UPDATED (`verifyPmScreens.e2e.js` fails when a row shows the mark; call count in `maintenanceOrderAdapter.test.js`).
- **TESTED LIVE (READ-ONLY, changed adapters with the connection user):** 325 orders on four pages and one order detail: 321 orders with the mark, none shown with it. 200 notifications have a name or user ID. First page 1.2 s cold, 0.4 s after that.
- **TESTED IN THE BROWSER (simulated answers, 1440, 768 and 375 px):** all 12 steps PASS; a run in which the service returns the mark as name fails, as intended. `npm run lint`, UI5 lint, `cds compile srv/`, secret scan, UI5 build, `git diff --check`: exit 0.
- **COVERAGE:** unit tests alone: lines 98.11%, statements 96.57%, branches 84.86%, functions 95.4%; 421 suites, 5562 tests pass, 13 skipped. `npm run test:coverage`: exit 0; lines 98.66%, statements 97.37%, branches 86.11%, functions 98.31%; 478 suites, 6233 tests pass, 13 skipped. `creatorNames.js`: lines 100%, branches 79.41%. Below 98%: statements and branches in both runs, functions in the unit run.
- **FOR THE OWNER:** (1) the job runs under one user, so nearly all orders and notifications show that same user, the shared user case of the request; (2) that user has only the user ID as name in SAP, and four other creators have no name: SAP master data (`SU01`), not an app fault.
- **NOT VERIFIED:** the lists in the browser with live SAP data under a personal SAP user. `cds-mcp` could not compile the model ("Failed to compile CDS model") and the UI5 API reference was not reachable; `cds compile` and UI5 lint were used instead.
- **SAP:** READ-ONLY; no write was sent. **ASSUMPTIONS:** the creator of the notification stands for the creator of the order, because one job run makes both.
- **ROLLBACK:** revert the files above; no data affected.
- **NEXT:** the owner reloads the orders list on the local app. Commit only with the owner's approval.

### 2026-12-31 15:42 IST — "Created By" on both PM lists — PARTIAL (local, not committed, not deployed)

- **CHANGED:** Maintenance Orders and Maintenance Notifications have a "Created By" column before Date with the SAP user ID (`createdByUser`, `createdBy`, both from SAP `CreatedByUser`), "—" when empty. Below 1024 px it is in the pop-in with its label. UI only: no service, adapter or database change. No PM controller or CSS rule depended on six columns.
- **FILES:** `MaintenanceOrders.view.xml`, `MaintenanceNotifications.view.xml`, `i18n.properties`, `i18n_en.properties` (new key `pmColCreatedBy`), `test/e2e/pm/verifyPmScreens.e2e.js`, `docs/e2e-coverage-matrix.md`, `egm-reviews/created_by_lists_plan.md`, `egm-reviews/goldfish_review_report.md`.
- **REASON:** request of the repository owner: see in the list who created a document. The plan was reviewed once by two fresh reviewers; the owner accepted the fixes and ended the loop after round 1.
- **TEST DECISION:** TEST UPDATED — `verifyPmScreens.e2e.js` expects seven cells and checks the creator of every row on both lists at 1440, 768 and 375 px. It fails when no row has a creator.
- **TESTED:** the updated suite with simulated list answers on a private server of this working tree: all 12 steps PASS (25 rows, some without a creator); the same run with no creator at all fails in the 6 creator steps, as intended. Screenshots checked by eye. `npm run lint`, `npm --prefix app/fiori-app run lint`, `npm run scan:secrets`, `git diff --check`: exit 0. `npx jest test/unit/pm test/unit/frontend test/unit/tools test/unit/controller`: 94 suites, 1347 tests pass. UI5 build (`ui5 build --all`, output outside the repository): exit 0.
- **COVERAGE:** unit tests alone (`npx jest test/unit --coverage --coverageThreshold='{}'`): lines 98.11%, statements 96.56%, branches 84.87%, functions 95.37%; 420 suites, 5553 tests pass, 13 skipped. `npm run test:coverage`: exit 0; lines 98.65%, statements 97.36%, branches 86.12%, functions 98.3%; 477 suites, 6224 tests pass, 13 skipped. Below 98%: statements and branches in both runs, functions in the unit run.
- **FAILED RUNS:** (1) on port 4004 every sign-in of the test user was refused with 401, then 429, because `LOCAL_DEV_PASSWORD` is not set; (2) on the private server with a generated test password the sign-in worked, but both lists answered 401 "Please sign in with your SAP credentials". The Playwright browser is not installed on this computer; the installed Google Chrome was used with an empty profile, through a script outside the repository.
- **LIVE (reported by the owner from the local app):** the orders list shows a creator from SAP, `IP1020261231`. This is not a personal user ID. INFERRED, not confirmed: SAP writes `IP10` and the date when the scheduling of a maintenance plan creates the order. Evidence: a row in `test/unit/pm/maintenanceOrderAdapter.test.js:166` (order type Preventive Maintenance, with a maintenance plan) has the creator `IP1020261127` and a creation time in the night of that date. The app shows the SAP value unchanged, as requested.
- **NOT VERIFIED:** the notifications list with live SAP data, the E2E suite with live SAP data, and whether the order with `IP1020261231` has a maintenance plan. The UI5 API reference of ui5-mcp was not reachable; the new column repeats the settings of the Equipment and Date columns.
- **KNOWN LIMIT:** the search finds a creator on the notifications list but not on the orders list (`MaintenanceNotificationAdapter.js:547`, `MaintenanceOrderAdapter.js:234`). Not changed.
- **SAP:** READ-ONLY; no write was sent. **ASSUMPTIONS:** none.
- **ROLLBACK:** revert the files above; no data affected.
- **NEXT:** open the order with `IP1020261231` and check that it has a maintenance plan; look at the notifications list with live data (READ-ONLY). Commit only with the owner's approval.

### 2026-12-31 15:32 IST — Release `f519abaa` with remembered service names is live and measured — PASS

- **RESULT:** #173 merged into `main` from the owner's GitHub account at 15:28 IST after all checks that ran had passed; deployment approved by the owner (GitHub run 52943882475). Release `f519abaa87b9-20261231153017` runs in `backend-2`. Backup made by the deployment: 2026-12-31 15:30.
- **VERIFIED ON THE SERVER (READ-ONLY):** `/version` answers with `f519abaa`, the container is healthy, the proxy points to it, `healthcheck.sh` reports nothing, no errors in the log.
- **MEASURED (server log, two browser sign-ins of the same user by the owner):** 6.73 s until the roles were derived in the first sign-in after the start (15:31:52 IST), 2.49 s in the second (15:32:15 IST). Before today's two releases: 14.0 and 30.6 s. Same derived app roles in both, the same as before.
- **LIMITS:** one measurement each. The first sign-in after a start, and the first after the names expire (one hour), still needs about 7 s.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`). **ASSUMPTIONS:** none.
- **ROLLBACK:** `tools/docker/stack.sh back` on the server; no data affected.
- **NEXT:** none for the sign-in time.

### 2026-12-31 15:27 IST — Pull request #172 merged into `development` after a second run — PARTIAL (not deployed)

- **RESULT:** the owner approved a second run of the failed job and the merge. Attempt 2 of run 52942584908 passed (15 checks passed, 4 skipped); merge commit `405147d0`. `main` and the server are unchanged (`4c8cf45b`).
- **EVIDENCE:** `passwordRestart.test.js` took 41.7 s this time, 60.9 s in the failed run, on the same commit. This supports the slow CI machine as the cause but does not prove it.
- **OPEN:** the 60 s limit of these tests has little reserve in CI, so the failure can come back.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`). **ASSUMPTIONS:** none.
- **NEXT:** the owner decides on the release pull request `development` into `main`; after the deployment measure two sign-ins in a row.

### 2026-12-31 15:23 IST — Pull request #172 (service names remembered at sign-in): one test job failed — BLOCKED (not merged, not deployed)

- **OBSERVED:** `Jest shard 5/5` failed (GitHub run 52942584908), and with it `Build, Test & Validate`. In `test/postgres/passwordRestart.test.js` two of four tests exceeded their 60 s limit; no assertion failed. All other checks that ran passed. The merge into `development` was stopped.
- **EVIDENCE:** the whole file took 45.4, 50.2, 52.1 and 52.7 s in four earlier passing CI runs, 60.9 s in this one. On the development Mac the same commit `36556cdd` passes 4 of 4 in 14.0 s.
- **CAUSE (INFERRED):** a slower CI machine and a limit with little reserve; not proven. The tests start real app processes one after the other, with four tests at the same time.
- **CHANGE:** none; test and limit unchanged. **TEST DECISION:** EXISTING TEST SUFFICIENT — `passwordRestart.test.js`.
- **ASSUMPTIONS:** none beyond the inferred cause.
- **NEXT:** the owner decides on a second run of the failed job. If it fails again, look for the slow step before any change of the limit.

### 2026-12-31 15:17 IST — Sign-in remembers the SAP service names for one hour — PARTIAL (committed to `stable`, not deployed)

- **REASON:** 46 of the 73 SAP reads at sign-in were `USOBHASH` (hash to service name, the same for every user). The owner asked for a faster sign-in.
- **CHANGE:** `srv/integration/s4hana/admin/SapAuthorizationReader.js`: a reader keeps the names it found for one hour. Hashes without a name and failed reads are not remembered and are asked again. Sign-in uses one reader for the life of the process; the SAP sync creates a new reader each time, so it still reads everything. The user's roles, authorizations and plants are read at every sign-in. Also `docs/architecture/sign-in-and-roles.md`.
- **EFFECT ON SECURITY:** a changed service name in SAP reaches sign-in after at most one hour. A failed read still gives no service rights (`ok: false`).
- **TEST DECISION:** TEST ADDED — 3 cases in `test/unit/integration/sapAuthorizationReaderEdges.test.js`. Two fail on the old code; the third (a failed read is not remembered) guards the new code and also passes on the old.
- **MEASURED (READ-ONLY, from the development Mac, one user, 99 SAP roles):** first sign-in 8.4 s (4.5 s of it in `BAPI_USER_GET_DETAIL`), the next three 1.5 to 1.7 s with 2 `USOBHASH` reads instead of 46; a fresh reader 3.1 s. Same roles and scopes in all five (same hash).
- **TESTED:** full suite in 5 parts, all exit 0: 477 suites, 6,224 passed, 13 skipped. Unit-only lines 98.11%; merged lines 98.65%, statements 97.36%, branches 86.12%, functions 98.3%, all thresholds met. ESLint, secret scan and `git diff --check` pass.
- **NOT VERIFIED:** a browser sign-in with this change; the time on the server. The first sign-in after a restart is not faster.
- **ROLLBACK:** revert the change; no data affected. **ASSUMPTIONS:** none.
- **NEXT:** pull request into `development`, then the release.

### 2026-12-31 15:12 IST — Release `4c8cf45b` with the faster sign-in is live and measured — PARTIAL

- **RESULT:** #170 and #171 merged after their checks passed (the image job of #170 at the second run), deployment approved by the owner (GitHub run 52941228664). Release `4c8cf45b9fb5-20261231150958` runs in `backend`. Newest backup before it: 2026-12-31 02:00.
- **VERIFIED ON THE SERVER (READ-ONLY):** `/version` answers with `4c8cf45b`, the container is healthy, the proxy points to it, `healthcheck.sh` reports nothing, no errors in the log.
- **MEASURED (server log, one sign-in by the owner at 15:12:11 IST):** 6.7 s until the roles were derived; the same measurement gave 30.6 s and 14.0 s in the morning. The derived app roles are the same as in the morning. The 2.9 to 3.0 s measured from the development Mac were not reached.
- **UNKNOWN:** why the server needs longer than the Mac. One sign-in only, 87 s after the start of the new version.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **OPEN:** 46 of the 73 SAP reads are `USOBHASH` (service names, the same for every user), one after the other. Keeping their answers in memory for a limited time would remove most of the remaining reads.
- **ROLLBACK:** `tools/docker/stack.sh back` on the server; no data affected. **ASSUMPTIONS:** none.
- **NEXT:** the owner decides on the `USOBHASH` reads.

### 2026-12-31 14:57 IST — Pull request #170 for the faster sign-in; one failed check run again — PARTIAL (committed as `ec3907aa`, not merged, not deployed)

- **CHANGE:** none in code. The fix is committed as `ec3907aa`, pushed to `stable` and in pull request #170 into `development`. This replaces "not committed" in the two entries below.
- **FAILED CHECK:** "Self-hosted image build and smoke test", in `tools/docker/deploy-test.js`: during `stack.sh back` one page request of about 950 requests ended with `SocketError: other side closed`. Every other check in it passed, and so did all other jobs that ran.
- **CAUSE (INFERRED):** the proxy reloads its configuration at the switch and closes idle connections; the test sent a request on one of them at that moment and does not repeat it. Not reproduced. The pull request changes only the SAP role lookup, not the proxy, the scripts or the pages.
- **ACTION:** the failed job was started again; result not known at the time of writing. The test is unchanged.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `deploy-test.js`.
- **OPEN:** if it happens again, find out whether a user can notice it (a browser may repeat such a request; not verified) before the test is changed.
- **NEXT:** read the result of the new run; the owner approves the merge into `development`.

### 2026-12-31 14:35 IST — Checksum for the faster sign-in approved; full suite passes — PARTIAL (local, not committed, not deployed)

- **WHY:** the owner approved the change to the frozen file `srv/auth/sapRoleMapper.js` described in the entry below ("Approve checksum"). This closes its BLOCKER.
- **CHANGE:** one digest in `test/unit/auth/permissionsMatchCds.test.js`. No other digest and no application code.
- **TEST DECISION:** TEST UPDATED — `permissionsMatchCds.test.js` (19 of 19).
- **VALIDATION:** the files of `test:coverage` in four parallel shards, each exit 0: 477 of 477 suites, 6,221 passed, 13 skipped. Merged coverage meets every limit of `jest.config.js`: lines 98.65%; below 98%: statements 97.36%, branches 86.11%; functions 98.3%. ESLint, secret scan and `git diff --check` pass. Unit-only coverage was not measured again (98.1% lines in the entry below; no application code changed since).
- **NOT VERIFIED:** a sign-in in the browser with this change; the time on the server.
- **ROLLBACK:** `git revert`; no data or setting affected. **ASSUMPTIONS:** none.
- **NEXT:** the owner approves commit and push; pull requests and deployment need their own approval; then measure one sign-in on the server.

### 2026-12-31 14:32 IST — Sign-in reads the SAP roles over one connection — PARTIAL (local, not committed, not deployed)

- **WHY:** the owner reported slow sign-in and approved the fix ("Make the fix"). On the server two sign-ins of 2026-12-31 needed 30.6 s and 14.0 s until the roles were derived (times from the server log). The password check itself is fast: a refused one was answered in 0.15 s.
- **ROOT CAUSE:** sign-in opened a new SAP connection for each table read, 73 for a user with 99 SAP roles. The role sync had the same fault, fixed on 2026-12-28; sign-in was left out then.
- **CHANGE:** `srv/auth/sapRoleMapper.js` (`fetchAndMapRolesDetailed`) uses the existing `SapAuthorizationReader.withSharedConnection`. The rules that derive roles, plants and warehouses are unchanged, and a failed read still gives no role. `docs/deployment/rfc-production-readiness.md` names sign-in.
- **SAP CONTRACT:** unchanged: `RFC_READ_TABLE` on `AGR_1251`, `AGR_TCODES`, `AGR_1252` and `USOBHASH`, as the SAP connection user, with the same timeout and retries.
- **TEST DECISION:** TEST ADDED — two cases in `test/unit/rfcClientSharedConnection.test.js`; the one for a single connection failed before the fix.
- **SAP COMPARISON (READ-ONLY, from the development Mac, one user, three runs each):** role lookup 10.5 to 14.7 s with 73 connections before, 2.9 to 3.0 s with 2 connections after. Same reads, same roles and scopes.
- **VALIDATION:** full suite with coverage exit 1: 476 of 477 suites, 6,220 passed, 13 skipped, **1 failed** (the frozen-file guard, see BLOCKER); lines 98.65%, statements 97.36%, branches 86.12%, functions 98.3%. Unit only: 419 of 420 suites, the same single failure; lines 98.1%; below 98%: statements 96.56%, branches 84.86%, functions 95.37%. ESLint, secret scan, `git diff --check`, `repoHygiene` and `docsIndex` pass. Browser suites not run (no UI change).
- **BLOCKER:** `permissionsMatchCds.test.js` fails on purpose: `srv/auth/sapRoleMapper.js` is one of the frozen security files. Its checksum is not updated; the owner approves that.
- **NOT VERIFIED:** a sign-in in the browser with this change, the time on the server, and a network drop during sign-in (unit test only).
- **OPEN:** 46 of the 73 reads are `USOBHASH`, one after the other. `LOGIN_PERF_DIAGNOSTICS=true` is set in the local `.env` for the measurement; the owner can remove it.
- **ROLLBACK:** `git revert`; no data or setting affected. **ASSUMPTIONS:** none.
- **NEXT:** the owner approves the checksum; then run the full suite again; commit, pull requests and deployment need their own approval.

### 2026-12-30 15:22 IST — Owner confirms the "new version" notice; deployment task finished (PASS)

- **CONFIRMED BY THE OWNER:** the browser tab that was open during the deployment of `ac31ac47` showed the "new version" notice. With the earlier confirmation (no password question), both browser points of the task are met on the live app.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** a real server reboot with the corrected `stack.sh` (Docker's mark is checked instead); the email for `HTTPS DOWN`; a rollback of a broken version on the live server (proven in `deploy-test.js`).
- **NEXT:** none for this task. Automatic Ubuntu updates are switched off on the server: the owner decides.

### 2026-12-30 15:21 IST — Owner confirms: no password question after the deployment (PARTIAL)

- **CONFIRMED BY THE OWNER:** after the deployment of `ac31ac47` they went on working in the open browser tab without entering the SAP password again.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** whether the open tab showed the "new version" notice (not answered yet; covered by `verifyVersionNotice.e2e.js`); a real reboot with the corrected script; the email for `HTTPS DOWN`.
- **NEXT:** the owner confirms the notice.

### 2026-12-30 15:20 IST — Release `ac31ac47` with the HTTPS health check is live (PARTIAL)

- **RESULT:** #168 and #169 merged after CI and CodeQL passed, deployment started by hand and approved by the owner (GitHub run 52723622328). Release `ac31ac472547-20261230151906` runs in `backend-2`.
- **VERIFIED ON THE SERVER (READ-ONLY):** HTTPS `/version` answers with `ac31ac47`; containers healthy; no errors in the log; the installed `healthcheck.sh` is the new one and reports nothing; proxy and session store were not restarted by the deployment, and the proxy does not have Docker's mark "stopped by hand".
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** in a browser: no password question after the deployment and the notice in open tabs; a real reboot; the email for `HTTPS DOWN`.
- **NEXT:** the owner confirms the two browser points.

### 2026-12-30 15:04 IST — Health check also asks HTTPS (PARTIAL, not on the server)

- **REASON:** `healthcheck.sh` asked the backend directly, so the proxy outage after the reboot of today would have sent no email.
- **CHANGE:** `healthcheck.sh` also opens the app page through the proxy (port from `HTTPS_PORT` in `.env`, only when `SERVER_NAME` is set) and prints `HTTPS DOWN` when only that fails for about 2 minutes. `docs/deployment/docker.md` names the new alert.
- **TEST DECISION:** TEST UPDATED — `healthcheck.test.js` (2 new tests; the outage test fails with the old script). With `dockerConfig`, `runWithAlert`, `docsIndex` and `repoHygiene`: 49 of 49. ESLint clean.
- **VERIFIED ON THE SERVER (READ-ONLY, script sent over SSH, not installed):** silent in the real state; `HTTPS DOWN` with a closed port in place of 443.
- **NOT VERIFIED:** the alert email itself for this line (same way as the other alerts, `run-with-alert.sh` unchanged).
- **NEXT:** the owner approves commit, push and release. `healthcheck.sh` is not a runtime file, so a merge into `main` alone does not deploy it: it reaches the server with the next deployment or a manual start.

### 2026-12-30 15:03 IST — Release `0e0f7cdd` with the proxy correction is live; `main` merged back into `stable` (PARTIAL)

- **RESULT:** the owner merged #166, #167 and #163 (`minimatch` 11.0.31, development package) and approved the deployment. Release `0e0f7cddad59-20261230145738` runs in `backend`. `main` was merged into `stable` (`a6610eab`, same files as `main`) and pushed; `development` gets it with the next pull request.
- **VERIFIED ON THE SERVER (READ-ONLY):** HTTPS `/version` answers with `0e0f7cdd`, containers healthy, no errors in the log, the proxy was not restarted by the deployment and does not have Docker's mark "stopped by hand".
- **DEPENDABOT:** its run for `tar` failed (`security_update_not_possible`): `@ui5/cli` and other development tools need version 7. `npm audit --omit=dev` reports 0. No action until these tools are updated.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — CI and CodeQL passed on `main` with the same files; for this entry `docsIndex` and `repoHygiene`.
- **NOT VERIFIED:** a real reboot; in a browser: no password question after this deployment, notice in open tabs.
- **NEXT:** the owner confirms the two browser points; let `healthcheck.sh` also check HTTPS.

### 2026-12-30 14:39 IST — After a server reboot the HTTPS proxy stayed down; script corrected (PARTIAL, not deployed)

- **WHAT HAPPENED:** the owner installed 153 Ubuntu updates and rebooted the server at 14:31 (kernel `6.8.0-163`). All containers came back except `saps4hana-proxy`, so users could not reach the app until it was started by hand (`docker start saps4hana-proxy`, approved by the owner). HTTPS `/version` answers with `746969fe` again. No data was affected.
- **ROOT CAUSE:** `stack.sh` told the proxy to read its files again with `docker compose kill -s USR1`. Docker marks a container that gets any signal this way as stopped by hand (`HasBeenManuallyStopped`), and `unless-stopped` then does not start it after a reboot. Shown with two throwaway containers: `docker kill` sets the mark, the same signal from inside the container does not.
- **CHANGE:** `tools/docker/stack.sh` sends the signal with `docker compose exec`. `tools/docker/deploy-test.js` checks after the deployments that proxy, backend, database and session store are not marked. `deploySapserver.test.js` adapted.
- **TEST DECISION:** TEST UPDATED — `deploySapserver.test.js` 40 of 40; `deploy-test.js` on a new image: all checks passed, no failed request; ESLint clean.
- **NOT VERIFIED:** a real reboot with the corrected script. Not committed, not deployed.
- **UNTIL IT IS DEPLOYED:** the proxy started by hand today survives a reboot. A deployment through GitHub runs the `stack.sh` of the version it deploys, so the release with this change already uses the corrected signal. `stack.sh back` on the server still uses the old one.
- **FINDING (not changed):** `healthcheck.sh` asks the backend directly, so an outage of the proxy alone sends no alert email. Automatic Ubuntu updates are switched off on the server.
- **NEXT:** the owner approves commit, push and release; decide on the health check.

### 2026-12-30 13:35 IST — Release `746969fe` runs on the server, with the password store (PARTIAL)

- **RESULT:** the owner approved the deployment (GitHub run 52707555799, all tests passed). Release `746969fe37e4-20261230133317` runs in `backend-2`.
- **VERIFIED ON THE SERVER (READ-ONLY):** HTTPS `/version` answers with `746969fe`, `/health/ready` is `UP`, no restarts, no errors in the log. `session-store` runs with a read-only disk, no volume and no published port. The proxy was not restarted by this deployment.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **NOT VERIFIED:** sign-in and pages in a browser, real SAP. That users are not asked for the password, and that open tabs show the notice, can be seen only with the next deployment.
- **ROLLBACK:** `tools/docker/stack.sh back` returns to the version from before 2026-12-30 (`latest`).
- **NEXT:** the owner signs in and opens one list. Confirm the two open points at the next deployment.

### 2026-12-30 13:28 IST — CodeQL fix in `main`, server prepared, deployment not started (PARTIAL)

- **RESULT:** #165 merged into `main` (`746969fe`) after CI and CodeQL passed. No runtime file changed, so nothing was deployed.
- **SERVER (READ-ONLY check):** the version from before `d733b4b6` runs and is healthy, 29 GB of memory available, Docker Compose 2.40.3 (the deployment and `stack.sh back` worked with it), `SESSION_PASSWORD_KEY` and `SESSION_STORE_PASSWORD` set by the owner in the right form.
- **CHANGE (not committed):** CodeQL still lists alert 22 (medium) on `deploySapserver.test.js:368`: a false alarm, the path is a quoted argument. The test now gives bash the script as input instead of using `-c`.
- **TEST DECISION:** TEST UPDATED — `deploySapserver.test.js`, 40 of 40 pass; ESLint clean.
- **NOT VERIFIED:** whether alert 22 closes; the new version, the password store and the notice on the server. The reason for the owner's `stack.sh back` is not known.
- **NEXT:** the owner starts the deployment by hand at a time without postings (`docs/deployment/docker.md`, "Manual start"), then checks sign-in, a list and `/version`.

### 2026-12-30 13:19 IST — Release `d733b4b6` deployed; the session store is not running (PARTIAL)

- **RESULT:** the owner merged #162 into `main` at 13:06 IST and approved the deployment. The job ended successfully at 13:18 IST: release `d733b4b6b0ad-20261230131457` runs in `backend-2`, the old backend is removed. Read from the GitHub job log; the server itself was not checked.
- **OPEN:** the log shows no start of `session-store` and no warning. `stack.sh` does that when `SESSION_PASSWORD_KEY` or `SESSION_STORE_PASSWORD` is not set in `/opt/sap/.env`. Until both are set, users stay signed in after a deployment but are asked for their SAP password (INFERRED, `.env` was not read).
- **CORRECTION:** the entry of 13:07 IST says that #162 was open and nothing was deployed. #162 had been merged one minute before.
- **NOT IN `main`:** the CodeQL fix `453c908a`, merged into `development` with #164 after CI passed. It changes only test code, CI and this file.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation only (`docsIndex`, `repoHygiene`).
- **LATER THE SAME DAY:** the owner ran `stack.sh back` (after 13:20 IST), so the version from before this release runs again (`latest`, in `backend`). The reason is not known. Seen in the owner's terminal; the server was not checked otherwise.
- **NEXT:** the owner checks the sign-in in a browser and sets the two values; then a release with the CodeQL fix, which also proves the password store and the notice in open tabs.

### 2026-12-30 13:07 IST — CodeQL: two findings in test code fixed (PARTIAL)

- **REASON:** CodeQL failed on the release pull request #162 with alert 20 (high: `deploy-test.js` switched off certificate validation) and alert 21 (medium: a unit test put paths into a shell command). Neither runs in the app. The release was not merged.
- **CHANGE:** `deploy-test.js` trusts only the certificate it makes itself. The unit test passes the paths as arguments. The CI job `docker-image` sets up Node 22, because `tls.setDefaultCACertificates` needs 22.19.
- **FILES:** `tools/docker/deploy-test.js`, `test/unit/tools/deploySapserver.test.js`, `.github/workflows/ci.yml`.
- **TEST DECISION:** TEST UPDATED — the two test files themselves.
- **VALIDATION:** on Node 22.24.0: `deploy-test.js` on a new production image (arm64) passed; `deploySapserver`, `dockerConfig`, `e2eRunner`, `deployScope` 124 of 124 with the CI timing tests; ESLint and `git diff --check` clean. The full set was not repeated: no app code changed.
- **RELEASE STATE:** commit `67929579` was pushed and merged into `development` with #161 after CI passed on GitHub (this replaces "not pushed" in the entry of part F). #162 into `main` is open. Nothing is deployed.
- **NOT VERIFIED:** CodeQL on this fix; it runs with the pull request.
- **NEXT:** commit, push and merge into `development`; then #162 when CodeQL passes.

### 2026-12-30 12:49 IST — Part F: design record, documents and full run (PARTIAL)

- **REASON:** last part of `egm-reviews/egm_lite_checklist.md`. Two documents still described the state before changes C and D.
- **CHANGE:** new `docs/decisions/ADR-0009-deployment-without-interruption.md`. `postgresql.md` no longer says that two instances need sticky sessions. The analysis of 2026-12-19 says at the top that Phase 2 is approved and built. `docker.md`, `sign-in-and-roles.md` and `docs/INDEX.md` point to the decision. Next Steps has the owner's steps.
- **FILES:** these six documents, `egm-reviews/egm_lite_checklist.md`, `WORKSTATUS.md`. No code.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene`.
- **VALIDATION:** on Node 22.24.0: Jest 477 suites, 6,217 passed, 13 skipped (live SAP gate); merged coverage meets every threshold (lines 98.65%). Unit tests only: lines 98.1%; below 98%: statements 96.56%, branches 84.86%, functions 95.37%. Accessibility 4 of 4, performance 3 of 3, SAP-free browser tests 16 of 16 (installed Chromium build 1260 set outside the repository). ESLint, UI5 linter, secret scan, dependency scan (0 findings) and `git diff --check` clean; ShellCheck shows only info and style notes. Production image (arm64, with the UI5 build): smoke test and `deploy-test.js` passed, with no failed request during a deployment, a failed deployment and `stack.sh back`.
- **NOT VERIFIED:** the server, amd64, real SAP, GitHub Actions with these changes, real users' browsers. The fixes to the reviews of D and E had no independent review of their own.
- **BACKUP AND ROLLBACK:** no database change by F. For the release: the deployment runs `backup.sh` first; back with `tools/docker/stack.sh back`.
- **COMMIT:** on `stable`, approved by the owner on 2026-12-30; not pushed.
- **NEXT:** the owner decides on push, merge and deployment (Next Steps, group 1).

### 2026-12-30 12:38 IST — Change E: three findings of the independent review fixed (PARTIAL)

- **REASON:** the review of E found four defects, all reproduced: (1) the notice made `ToolPage` render the whole page again, so a scrolled form jumped to the top and the focus could move to the menu; (2) Reload threw input away without a question on the two PM create screens; (3) signed-out users read "You stay signed in."; (4) an open date picker closes when the notice appears.
- **CHANGE:** (1) the strip sits in a `VBox` that is always visible. (2) Both PM create screens use `trackInput`. They keep their input while the user opens other pages of the app, so there only the browser asks, before a reload or closing the tab, while the form is on the screen and not after it was sent. (3) The sentence is removed. (4) Not changed, by the user's decision: the field keeps its value.
- **FILES:** `app/fiori-app/webapp/` (`view/App.view.xml`, `controller/BaseController.js`, `controller/App.controller.js`, `CreateMaintenanceOrder.controller.js`, `CreateMaintenanceNotification.controller.js`, both `i18n` files), `docs/deployment/docker.md`, `docs/e2e-coverage-matrix.md`.
- **TEST DECISION:** TEST UPDATED — `verifyVersionNotice.e2e.js` (page not built again, scroll position, focus, the browser's question on all six create screens; fails on the UI files before this fix), `BaseController.test.js`, the unit tests of both PM create screens.
- **VALIDATION:** on Node 22.24.0: Jest 477 suites, 6,217 passed, 13 skipped (live SAP gate); merged coverage meets every threshold (lines 98.65%). Unit tests only: lines 98.1%; below 98%: statements 96.56%, branches 84.86%, functions 95.37%. Performance 3 of 3. SAP-free browser tests 16 of 16, with the installed Chromium build 1260 set outside the repository. ESLint, UI5 linter, secret scan and `git diff --check` clean. Production image (arm64) built again: smoke test passed. `deploy-test.js` was not repeated: only UI files changed since its last pass.
- **LIMITS:** input in dialogs of detail pages, and a PM form left open behind another page, are lost by a reload without a question.
- **NOT VERIFIED:** the server, amd64, real SAP, a screen reader, Safari and Firefox; these fixes had no independent review of their own.
- **BACKUP AND ROLLBACK:** no database change; `tools/docker/stack.sh back`.
- **NEXT:** part F of the checklist; the owner decides on commit and deployment.

### 2026-12-30 12:23 IST — Change E: open tabs say that a new version is available (PARTIAL)

- **REASON:** a tab that stays open during a deployment went on with the old pages, and nobody told the user.
- **CHANGE:** the `Dockerfile` puts the commit into the UI files. New `service/VersionService.js` compares it with `/version` at the start, every 5 minutes and when the tab becomes visible, without the session cookie, so asking does not keep an idle session alive. `App.view.xml` shows a strip below the header with **Reload**. Nothing reloads by itself. On create screens with unsaved input the browser asks before the reload. When the server goes back to the version of the tab, the strip disappears.
- **FILES:** `Dockerfile`, `.github/workflows/ci.yml` (image built with its commit; new browser suite), `app/fiori-app/webapp/` (`service/VersionService.js`, `controller/App.controller.js`, `view/App.view.xml`, both `i18n` files), `test/e2e/runAllE2E.js`, `tools/docker/smoke-selfhosted.sh`, `docs/deployment/docker.md`, `docs/e2e-coverage-matrix.md`, `egm-reviews/egm_lite_checklist.md`.
- **TEST DECISION:** TEST ADDED — `test/unit/frontend/versionNotice.test.js`, `test/e2e/shell/verifyVersionNotice.e2e.js` (half-typed text and the focus stay when the notice appears). TEST UPDATED — `dockerConfig`, `e2eRunner`, `smoke-selfhosted.sh` (the bundle of the real image holds its commit).
- **VALIDATION:** on Node 22.24.0: Jest 477 suites, 6,212 passed, 13 skipped (live SAP gate); merged coverage meets every threshold (lines 98.65%). Unit tests only: lines 98.1%; below 98%: statements 96.56%, branches 84.86%, functions 95.37%. Performance 3 of 3. SAP-free browser tests 16 of 16, with the installed Chromium build 1260 set outside the repository. ESLint, UI5 linter, secret scan and `git diff --check` clean. Production image (arm64) built with its commit: smoke test and `deploy-test.js` passed.
- **LIMITS:** tabs opened before the first deployment with E show no notice. Only the four create screens ask before unsaved input is lost; on other pages the text of the notice asks to save first.
- **NOT VERIFIED:** the UI5 API server did not answer for this UI5 version; the `ToolPage` source of 1.136.22 was read and the page checked in the browser instead. The server, amd64, real SAP, an independent review of E.
- **BACKUP AND ROLLBACK:** no database change; `tools/docker/stack.sh back`.
- **NEXT:** independent review of E; the owner decides on commit and deployment.

### 2026-12-30 12:12 IST — Change D: ten findings of the independent review fixed (PARTIAL)

- **REASON:** the review of D found ten faults, two of them serious. Nine were reproduced a second time before the fix; the missing lock between runs was only read in the code. The statement in the entry below that an interruption always leaves the old version in charge was wrong for a job cancelled in GitHub and after a first run that was killed.
- **1, cancel in GitHub:** the runner signals only the shell of the step, so the script never cleaned up. `ci.yml` starts it with `exec`.
- **2, false "Rolled back":** `deploy-sapserver.sh` took a missing state file for the old layout. It now asks the Compose file of the commit it went back to.
- **3, `stack.sh` stuck:** `start`, `back` and a deployment start the active backend first, and only then move the proxy and remove the other one. While the active one does not start, the proxy is not touched.
- **4, `back` to a version without `/version`:** HTTPS must not know `/version` either, otherwise another version is answering.
- **5 and 7, failed sign-ins:** each failed write is kept and repeated, not only the last one of a user; a count that changed during a read is read again.
- **6, full disk:** an incompletely written proxy or state file no longer replaces the one in place.
- **8, SAP lock:** sign-ins that are with SAP are reserved in the database (`LoginThrottle.reserve`, keys `p:<user>` in `AppLoginThrottle`), so two backends together stay within the limit. No schema change. While the database cannot count an attempt, SAP is not asked.
- **9, schema at start:** only missing indexes are created; waiting for a table lock ends after 2 s and the whole upgrade, now one transaction, is tried again (12 times).
- **10:** `flock` on `docker/state` allows one deployment or `stack.sh` at a time; `SERVER_NAME` is read without quotes and `\r`, as Compose does.
- **FILES:** `.github/workflows/ci.yml`, `tools/docker/stack.sh`, `tools/docker/deploy-sapserver.sh`, `srv/auth/loginThrottle.js`, `srv/auth/loginThrottlePersistence.js`, `srv/auth-service.js`, `srv/common/databaseDeploy.js`, `docs/deployment/docker.md`, `docs/deployment/postgresql.md`, `egm-reviews/egm_lite_checklist.md`.
- **TEST DECISION:** TEST UPDATED — `deploySapserver`, `twoBackends`, `databaseDeploy`, `databaseDeployNewerSchema`, `signInFailClosed`, `loginThrottle`, `sessionPersistence`, `tools/docker/deploy-test.js` (new cases for every finding).
- **VALIDATION:** on Node 22.24.0: Jest 476 suites, 6,204 passed, 13 skipped (live SAP gate); merged coverage meets every threshold (lines 98.65%). Unit tests only: lines 98.1%; below 98%: statements 96.56%, branches 84.86%, functions 95.37%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint, secret scan and `git diff --check` clean. Production image (arm64): smoke test and `deploy-test.js` passed. 26 of the new and changed test cases fail on the code before this entry. `flock` and the full disk were tried in a Linux container.
- **REAL DEPLOYMENT, local containers (arm64):** the case of finding 2 (first run killed, second interrupted in the switch) ended with 503 before and now keeps the app at 200. Move from the layout of `dba4a708`: a broken version brought the old layout back, a good one was deployed, and `stack.sh back` returned to `latest`.
- **NOT VERIFIED:** the cancel on the real GitHub runner; the server itself (memory, Compose version, amd64); real `node-rfc` and SAP.
- **BACKUP AND ROLLBACK:** as in the entry below; no database change.
- **NEXT:** the owner decides on change E (notice in open tabs), commit and deployment.

### 2026-12-30 11:46 IST — Change D: a deployment starts the new version beside the old one (PARTIAL)

- **REASON:** a deployment stopped the only backend, so the app was away for about 20 s, longer while a posting finished.
- **CHANGE, deployment:** `docker-compose.yml` has two backend places (ports 4004 and 4005), each with its own profile. New `tools/docker/stack.sh` (`start`, `stop`, `status`, `back`, `container`) keeps the active place and the releases in `docker/state/` (not in Git). `deploy-sapserver.sh` starts the new version in the free place, waits for `/health/ready`, points Caddy to it (`USR1`), checks over HTTPS that the new release answers at the new address `/version`, records it and only then stops the old one. A fault or an interruption before that leaves the old version in charge. It stops before any change with less than 1500 MB of available memory. Caddy is pinned to 2.11.9 and mounts folders.
- **CHANGE, two backends on one database:** a session ended on one backend ends on the other within a minute of use; an idle backend no longer deletes the saved session that the other one uses; failed sign-ins are added in the database and read before each check, so both share one limit; only one lock monitor runs a cycle at a time (`pg_try_advisory_xact_lock`).
- **PROVEN BEFORE THE FIX:** two lock monitors sent two emails for one lock; the saved session of an active user was deleted; sign-in limits counted per backend. The six tests for these fail on the old code.
- **FOUND ON THE WAY AND FIXED:** cancelling a deployment left `docker compose build` running; a signal while the state was recorded could have removed the wrong backend.
- **FILES ALSO:** `Dockerfile`, `docker-compose.dev.yml`, `docker/proxy/Caddyfile`, `backup.sh`, `healthcheck.sh`, `.gitignore`, `server.js`, `srv/auth/` (`sapSessionStore`, `sessionPersistence`, `loginThrottle`, `loginThrottlePersistence`, `authDatabase`), `srv/auth-service.js`, `srv/admin/lockEventStore.js`, `srv/admin/lockNotifier.js`, `.github/workflows/ci.yml`, `docs/deployment/docker.md`, `docs/deployment/postgresql.md`, `docs/DOCKER.md`, `docs/runbooks/unresolved-sap-writes.md`, `docs/architecture/ARCHITECTURE.md`.
- **TEST DECISION:** TEST ADDED — `test/postgres/twoBackends.test.js`, `test/unit/tools/healthcheck.test.js`, `tools/docker/deploy-test.js` (real script, Caddy, PostgreSQL and session store with a stand-in for SAP; also a step of the CI job `docker-image`). TEST UPDATED — `deploySapserver`, `dockerConfig`, `backupScript`, `serverLifecycle`, `loginThrottle`, `signInFailClosed`, `sessionPersistence`, `sessionPasswordRestore`, `notifiersEdgeCases`, `lockNotificationResilience`, `loginThrottlePersistence`.
- **REAL DEPLOYMENT, local containers (arm64):** no request failed during a switch, a failed new version and `stack.sh back`, with pages, two signed-in users, sign-ins and SAP postings of about 5 s running. The new version added a table and a column meanwhile. Move from the committed layout (`dba4a708`): a broken version brought the old layout back without a failed request; the good one interrupted HTTPS once for about 3 s and asked once for the SAP password.
- **VALIDATION, on Node 22.24.0:** Jest 476 suites, 6,184 passed, 13 skipped (live SAP gate); merged coverage meets every threshold (lines 98.65%). Unit tests only: lines 98.09%; below 98%: statements 96.53%, branches 84.84%, functions 95.36%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint, secret scan and `git diff --check` clean. Production image (arm64): smoke test and `deploy-test.js` passed.
- **NOT VERIFIED:** the server itself: free memory, Compose version, amd64, loading the images of Caddy and Valkey; the new CI step on GitHub; real `node-rfc` and SAP; an independent review of D.
- **BACKUP AND ROLLBACK:** `backup.sh` runs before each deployment. `tools/docker/stack.sh back` runs the previous release. No table or column changes.
- **NEXT:** independent review of D, or change E (notice in open tabs). The owner decides on commit and deployment.

### 2026-12-30 11:29 IST — Change C: three findings of the code review fixed (PARTIAL)

- **FINDING 1:** an SAP lock could leave a session with a usable SAP password: when a restore of that session finished while the rows were being deleted, or when the rows could not be deleted. Both reproduced. The first gap is older than C, but without C the restored session had no password. `destroySessionsForUser` now deletes the passwords first (`hashesOfUser`), then the rows, and then ends sessions that a restore brought into memory meanwhile, also when the database fails.
- **FINDING 2:** a plain `docker compose down` leaves the services with a profile running (proxy, session store). Reproduced; `docs/deployment/docker.md` names the command that stops everything.
- **FINDING 3:** five texts described the time before C: `db/auth/app-session.cds`, `srv/auth/sessionPersistence.js`, `srv/auth-service.cds` (two), `docs/deployment/sap-connection-user-role.md`. Comments and text only.
- **FOUND, NOT CHANGED (older than C, only read in the code):** nothing handles a user who changes the SAP password while signed in; the app seems to use the old one until the user signs out. With C a deployment no longer ends that by asking again.
- **TEST DECISION:** TEST UPDATED — `sessionPasswordRestore.test.js` (two new cases, both fail with the code before this entry), `sessionPersistence.test.js`, `sessionRestart.test.js`.
- **VALIDATION, on Node 22.24.0:** Jest 474 suites, 6,155 passed, 13 skipped (live SAP gate); merged coverage meets every threshold. Unit tests only: lines 98.13%; below 98%: statements 96.59%, branches 84.9%, functions 95.5%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint, secret scan and `git diff --check` clean. Production image (arm64): smoke test passed.
- **NOT VERIFIED:** as in the entry of change C below, except the review.
- **ROLLBACK:** go back to the previous commit and image; no database change.
- **NEXT:** change D, or the owner decides on commit and deployment of S, A, B and C.

### 2026-12-30 11:16 IST — Change C: the SAP password survives a backend restart (PARTIAL)

- **REASON:** after every deployment each user had to enter the SAP password again. It was only in the memory of the backend; on a disk or in a backup it may not be (owner's decision of 2026-12-11).
- **CHANGE:** optional service `session-store` in `docker-compose.yml` (Valkey 8.1.13, memory only, no published port, a network of its own with the backend). New `srv/auth/sessionPasswordStore.js` encrypts each password with `SESSION_PASSWORD_KEY`, bound to session and user. `sapSessionStore.js` saves it at sign-in and `reauthenticate`, reads it in `restore()`, extends it with the last access and deletes it on sign-out, expiry and SAP lock. `removeForUser` in `sessionPersistence.js` returns the hashes of the sessions it deletes. A session that ends while it is being restored does not come back. `server.js` checks the settings at the start, connects before the first request and closes at shutdown. `deploy-sapserver.sh` starts the store before the backend when both settings exist and continues when that fails.
- **FILES ALSO:** `srv/auth-service.js`, `package.json` and `package-lock.json` (`@redis/client` 6.4.0, MIT, no required dependencies), `.env.docker.example`, `docs/deployment/docker.md`, `docs/architecture/ARCHITECTURE.md`.
- **FOUND ON THE WAY:** the first version of the store command started Valkey without a password when the setting was missing. The check now stands before the pipe; without a password the container exits with 2.
- **TEST DECISION:** TEST ADDED — `sessionPasswordStore.test.js`, `sessionPasswordRestore.test.js`, `test/postgres/passwordRestart.test.js` (real app processes, PostgreSQL and Valkey). TEST UPDATED — `sessionRestart`, `sessionPersistence`, `serverLifecycle`, `deploySapserver`, `dockerConfig`.
- **VALIDATION, on Node 22.24.0:** Jest 474 suites, 6,153 passed, 13 skipped (live SAP gate); merged coverage meets every threshold. Unit tests only: lines 98.13%; below 98%: statements 96.59%, branches 84.89%, functions 95.5%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint and dependency scan clean. Production image (arm64) without the store settings: smoke test passed. Service with real Docker Compose: a second `up` leaves it alone, no port, volume or swap, password not in the process list.
- **NOT VERIFIED:** real `node-rfc` and SAP; a deployment on the server, and whether it can load the Valkey image; the store on amd64; an independent review of C. The SAP lock across two processes is tested with stand-ins for the database and the store.
- **ROLLBACK:** go back to the previous commit and image; no database change. To switch off only C: empty both settings and recreate the backend.
- **NEXT:** independent review of C, or change D. The owner sets the two settings before the deployment that contains C.

### 2026-12-30 11:00 IST — Changes S, A and B: four findings of the second code review fixed (PARTIAL)

- **FINDING 1, S:** on Node 22 (production) a connection that never carried a request does not count as idle. The stop waited 60 s for nothing and then logged "Check SAP". Missed before, because the local tests ran on Node 26. Reproduced on Node 22. `requestDrain.js` now closes such connections at once.
- **FINDING 2, A:** for a missing container `docker inspect` prints an empty line, so the image name became invalid and `deploy-sapserver.sh` stopped. Reproduced with Docker 29.10.0. Empty lines are ignored; the stand-in in the test behaves like Docker now.
- **FINDING 3, S:** the shutdown listeners of CAP and the database had no time limit. Now 5 s; `stop_grace_period` 80 s to 90 s. With a frozen database a real process ends after 11 s, before and after this change; the longer cases were only read in the code.
- **FINDING 4, A:** a rollback to a version before the `ETag` leaves the newer pages in some browsers. `docker.md` says that users then reload without the browser cache.
- **TEST DECISION:** TEST UPDATED — `requestDrain.test.js`, `deploySapserver.test.js`, `dockerConfig.test.js`. The new cases fail with the code before this entry on Node 22.
- **VALIDATION, on Node 22.24.0:** whole Jest suite in two shards: 471 suites, 6,121 passed, 13 skipped (live SAP gate); merged coverage meets every threshold. Unit tests only: lines 98.12%; below 98%: statements 96.56%, branches 84.84%, functions 95.45%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint, secret scan and `git diff --check` clean. Production image (arm64): smoke test passed. A real process with an unused open connection stops in 90 ms.
- **NOT VERIFIED:** real `node-rfc` and SAP; a deployment and a rollback on the server; whether the proxy there holds unused connections.
- **ROLLBACK:** go back to the previous commit and image; no database change.
- **NEXT:** the owner decides on commit and deployment of S, A and B, then change C. Deploy the first time when nobody is posting.

### 2026-12-30 10:47 IST — Changes S, A and B: six findings of the independent code review fixed (PARTIAL)

- **CORRECTION of the entry "Change S" below:** its fix was not complete. A posting sent in a `$batch` was still cut when the user had closed the page (reproduced with a real process). "Release to accounting" and "Cancel billing document" use the UI5 calls that are sent as `$batch` by default (read in the code, not watched in the browser).
- **ROOT CAUSE:** CAP starts all shutdown listeners at the same time. Its own roll back every open `$batch` and close the database connections, while the app's listener was still waiting for the requests.
- **CHANGED, S:** `srv/common/requestDrain.js` (`shutDownFirst`) and `server.js`: the app's listener runs first, the others after it; a second signal joins the first shutdown. `healthcheck.sh` retries for about 2 minutes instead of 40 s, so a waiting deployment gives no false "APP DOWN"; a real outage is reported about 80 s later.
- **CHANGED, A:** after a rollback `deploy-sapserver.sh` also checks HTTPS before it reports success. Without an earlier image it says so and no longer starts the failed version again.
- **CHANGED, B:** comments in `db/schema.cds`, `db/auth/app-session.cds`, `srv/auth/sessionPersistence.js` and `server.js` said "self-hosted only". No change of the database model.
- **TEST DECISION:** TEST UPDATED — `shutdownDrain.test.js` (`$batch`, saving in the database), `requestDrain.test.js`, `deploySapserver.test.js`, `dockerConfig.test.js`. The new cases fail with the code before this entry.
- **VALIDATION:** whole Jest suite in two shards: 471 suites, 6,119 passed, 13 skipped (live SAP gate); merged coverage meets every threshold. Unit tests only: lines 98.12%; below 98%: statements 96.56%, branches 84.84%, functions 95.44%. Performance 3 of 3. SAP-free browser tests 15 of 15, with the installed Chromium build 1260 set outside the repository. ESLint, secret scan and `git diff --check` clean. Production image (arm64): smoke test passed.
- **NOT VERIFIED:** real `node-rfc` and SAP; a deployment and a rollback on the server; the fixes themselves had no second independent review.
- **ROLLBACK:** go back to the previous commit and image; no database change.
- **NEXT:** the owner decides on commit and deployment of S, A and B, then change C. Deploy the first time when nobody is posting.

### 2026-12-30 10:30 IST — Change S: a stop never cuts a running SAP posting (PARTIAL)

- **ROOT CAUSE:** on the stop signal of every deployment, `server.js` ended all sessions first. That closed their RFC connections and deleted the passwords while requests were still running, so a posting could be cut between the BAPI and its commit. The 40 s stop time did not protect it.
- **CHANGED:** new `srv/common/requestDrain.js`; `server.js` now waits for running requests (60 s, after an uncaught error 30 s) before it ends the sessions (5 s). It also follows requests whose user has closed the page. `force_exit_timeout` 35 s to 10 s, `stop_grace_period` 40 s to 80 s. Requests cut at the limit give one log line. `docker.md` and `ARCHITECTURE.md` updated.
- **TEST DECISION:** TEST ADDED — `test/postgres/shutdownDrain.test.js` (real processes, stand-ins for `node-rfc` and SAP), `test/unit/common/requestDrain.test.js`; TEST UPDATED — `serverLifecycle.test.js`, `dockerConfig.test.js` (its rule "forced exit after 30 s" now applies to the new wait), `httpRestart.test.js` (helpers moved to `test/support/appProcess.js`, checks unchanged).
- **PROOF:** 4 of 4 postings finish; with the old `server.js` all 4 are cut; without following closed pages 1 of 4.
- **VALIDATION, for S, A and B together:**
  - Whole Jest suite in two shards: 471 suites, 6,114 passed, 13 skipped (existing gate for live SAP); merged coverage meets every threshold. Performance suite alone: 3 of 3.
  - Unit tests only: lines 98.12% (gate: above 98%); below 98%: statements 96.56%, branches 84.84%, functions 95.43%.
  - ESLint, secret scan and `git diff --check` clean. Production image built for arm64: `smoke-selfhosted.sh` all passed; an idle container stops in under 1 s with exit code 0.
  - SAP-free browser tests: 15 of 15 suites, with the installed headless Chromium 161 (build 1260). The first run failed in 14 of 15, because the build that Playwright 1.57 expects (1200) is not installed on this Mac; the browser was set outside the repository.
- **NOT VERIFIED:** real `node-rfc` and real SAP; a deployment on the server. The first deployment with S still stops the older version, which cuts running calls.
- **ROLLBACK:** go back to the previous commit and image; no database change.
- **NEXT:** independent review of the diff, then the owner decides on commit and deployment.

### 2026-12-30 10:30 IST — Change A: rollback starts the old version and browsers load it (PARTIAL)

- **ROOT CAUSE:** `deploy-sapserver.sh` remembered the old image only when its container was healthy; otherwise a rollback started the version that had just failed. CAP turns ETags off, so `Component-preload.js` had only a date, and a browser with the newer bundle got `304` after a rollback.
- **CHANGED:** the script always remembers the old image, checks `/health/ready` after a rollback and says if the app is down. `server.js` sends the bundle with an `ETag` made from its content.
- **TEST DECISION:** TEST UPDATED — `deploySapserver.test.js` (six faults); TEST ADDED — `test/postgres/appRestart.test.js`. All fail with the old code.
- **VALIDATION:** see change S.
- **NOT VERIFIED:** a rollback on the server.
- **NEXT:** as change S.

### 2026-12-30 10:30 IST — Change B: development keeps the sign-in across a restart (PARTIAL)

- **ROOT CAUSE:** sessions were saved in the database only in production, so every backend restart in development signed the user out.
- **CHANGED:** `server.js` saves sessions in development too, never in the test profile. As in production, without the SAP password, which is asked for again.
- **TEST DECISION:** TEST ADDED — `test/postgres/appRestart.test.js` (fails with the old code); TEST UPDATED — `serverLifecycle.test.js`.
- **VALIDATION:** see change S.
- **NOT VERIFIED:** the local development container.
- **NEXT:** as change S.

### 2026-12-30 10:02 IST — `PM03`: second test create with a supplier skipped by the owner (PARTIAL)

- **CHANGE:** this file only. It corrects the entry of 2026-12-29 17:42: `PM03` is committed (`05044770`), pushed, and in `development` and `main`. Deployment on the server was not checked.
- **SAP:** the owner ran the test script on 2026-12-29 at 17:51 (`DS4` client 220). It stopped in its READ-ONLY part, because order `4000058197` now has the status `CLSD`. Nothing was sent. The owner chose another order, then skipped the test on 2026-12-30. No approval for a write is open.
- **FINDING:** the local development container has no `node-rfc`, so "Add Operation" and the service search answer 503 there. `PM03` can be tried on the page only where the SAP NW RFC SDK is installed.
- **NOT VERIFIED:** `PM03` with a supplier (`VENDOR_NO`), the supplier and service searches in real SAP, the rights of maintenance users for `ASMD` and `ASMDT`, and `PM03` from the page.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene` (documentation only).
- **NEXT:** the first real `PM03` operation with a supplier is checked in SAP. Purchasing ignores test requisition `10046477`. The owner decides whether order `4000058197` stays closed.

### 2026-12-29 18:00 IST — CI skips duplicate runs for an unchanged file tree (PARTIAL)

- **CHANGED:** `.github/workflows/ci.yml` adds `tested` (checks for a non-expired `ci-passed-<tree>` artifact from this repository via `gh api`, skipping `workflow_dispatch`) and `mark-tested` (uploads `ci-passed-<tree>` with `retention-days: 1` only after a full passing run). `jest-shard`, `checks`, `ui5-build`, `docker-image` and `e2e-shard` run only when `needs.tested.outputs.skip != 'true'`. `ci` (including the branch-flow guard) and `browser-e2e-sap-free` still run as required checks, and `deploy-sapserver` uses `!cancelled()` with explicit gate checks so `ui5-build`/`docker-image` may be skipped only when `skip == 'true'`. Updated `test/unit/tools/e2eRunner.test.js`, `test/unit/tools/deployScope.test.js`, `test/unit/tools/dockerConfig.test.js` and `docs/deployment/docker.md`.
- **TEST DECISION:** TEST UPDATED — `e2eRunner.test.js`, `deployScope.test.js`, `dockerConfig.test.js`.
- **VALIDATION:** `npx jest test/unit/tools/e2eRunner.test.js test/unit/tools/deployScope.test.js test/unit/tools/dockerConfig.test.js test/unit/tools/docsIndex.test.js test/unit/tools/repoHygiene.test.js --no-coverage`: 5/5 suites, 84/84 passed; ESLint on the 3 modified test files, YAML parse of `.github/workflows/ci.yml` and `git diff --check` clean. Full Jest suite and live GitHub Actions runs not executed.
- **NOT VERIFIED:** live GitHub Actions execution (PR into `development`, PR into `main`, push to `main`). CodeQL duplicate runs were not changed. Not committed, not pushed.
- **NEXT:** run CI workflow unit tests, lint, docs/hygiene tests and `git diff --check`; commit on approval and observe the next release's GitHub Actions runs.

### 2026-12-29 17:42 IST — `PM03`: external services with service lines can be added (PARTIAL)

- **SAP, WRITE (written "go" for up to 4 tries, owner's sign-in, `DS4` client 220):** the first corrected try was saved. **READ-BACK:** operation `0030` on order `4000058197`, `PM03`, 3.00 INR, two service lines, G/L account `609120` found by SAP for service `3000203`, purchase requisition `10046477`. Before that, SAP's texts were read READ-ONLY; they have no more rules for these lines.
- **CHANGED, server:** `addOperation` sends one outline and up to 50 service lines for `PM03` (new `serviceLines.js`); wrong or missing values are refused before SAP. `searchPurchasing` knows `service` (tables `ASMD`, `ASMDT`, READ-ONLY, new in `sapServiceRegistry.js`). Input `supplier` and `serviceLines` in `service.cds`. No database change.
- **CHANGED, dialog "Add Operation":** `PM03` shows material group, purchasing group and organization, an optional supplier with search, and a table of service lines. A service brings its text and unit, SAP finds its account; a line with only a text gets `609000`. The refusal of `PM03` and its text are removed.
- **TEST DECISION:** TEST ADDED and TEST UPDATED — `maintenanceOrderExternalOperation.test.js`, `maintenanceOrderService.test.js`, `verifyMaintenanceActions.e2e.js`.
- **TOOLS:** `cds-mcp` and `ui5-mcp` failed earlier today; existing patterns used, `cds compile` and `ui5lint` run.
- **VALIDATION:** full Jest 468 of 468 suites, 6,096 passed, 13 skipped; unit-only line coverage 98.12 %; SAP-free browser run without a failure, 145 cases passed; `npm run lint`, `ui5lint`, `npm run scan:secrets` and `git diff --check` clean. The performance tests were not run.
- **NOT VERIFIED:** `PM03` from the page itself in real SAP, `PM03` with a supplier, and whether maintenance users may read `ASMD` and `ASMDT` (without that right the search shows SAP's reason, a text line still works). Not committed, not deployed. **ROLLBACK:** `git revert`; the test operation stays in SAP.
- **NEXT:** the owner tries the dialog in the local app; commit on approval. Purchasing ignores requisition `10046477`.

### 2026-12-29 17:29 IST — IW32 shows no document on order 4000058197: second inspection, plan waits for approval (BLOCKED)

- **REQUEST:** repeat the analysis from the start (find, inspect, validate, plan) and stop before implementing.
- **VERDICT, CONFIRMED:** not working. All four uploads (`KCDTEST29DEC-01`, `KCDTEST29DEC-02`, `5000000010`, `5000000011`) are in SAP with their file, linked to equipment `10002374` only. Cause: `TDWO` does not allow `PMAUFK` for `ZPM`.
- **ATTACHMENT LIST (GOS):** switched off in the app and empty for this order; 16 attachments exist on other orders. `SO 444` is probably caused by the storage category `SOFFDB`, which was moved to another content repository on 2026-01-28 (INFERRED).
- **SAP, READ-ONLY (owner's sign-in, `DS4`, client 220):** details in `docs/abap/system-metadata.md`.
- **PLAN:** allow `PMAUFK` for `ZPM` (SAP team, screen number to be confirmed); link one existing document by hand and check IW32; then one upload from the app with a written "go". No app code change is needed for the link.
- **CHANGED:** `docs/abap/system-metadata.md`, this file, and a test for an upload without equipment. No app code, no SAP change. **TEST DECISION:** TEST ADDED — `maintenanceOrderSapDrawings.test.js`.
- **VALIDATION:** `npx jest test/unit/pm test/unit/tools/docsIndex test/unit/tools/repoHygiene`: 34/34 suites, 510 passed; ESLint on `test/unit/pm` and `git diff --check` clean. The full suites were not repeated: only a test and documents changed.
- **FINDING:** without equipment, and while SAP does not allow the order link, a new document gets no link at all; the app warns, but its text says that the equipment is linked.
- **NEXT:** the owner approved the plan. The SAP team allows `PMAUFK` for `ZPM`; then a read-only check.

### 2026-12-29 17:36 IST — `PM03` test create, third send: SAP refuses the service lines as sent (In Progress)

- **SAP, READ-ONLY:** the lock list (`ENQUEUE_READ`) showed no lock on order `4000058197` at 17:33 and right before the third send.
- **SAP, WRITE (new written "go", owner's sign-in, `DS4` client 220):** sent once, refused and rolled back: `11 254` "Please enter a package number", `SRV 007` "The field PRICE_UNIT is customised as Hidden mode", `IWO_BAPI2 113`. **READ-BACK:** operation `0030` is not on the order. Three sends in total, nothing created.
- **CONFIRMED:** `PRICE_UNIT` must not be sent with a service line. **UNKNOWN:** why SAP misses a package number: a follow-up of the first error, or an outline that is described wrongly.
- **FILES:** `WORKSTATUS.md` only. **TEST DECISION:** TEST NOT POSSIBLE — no code changed yet.
- **NEXT:** READ-ONLY: SAP's documentation of the outline and line tables; then a corrected send with a new written "go". **ROLLBACK:** none needed.

### 2026-12-29 17:32 IST — `PM03` test create, second send: the order is still locked (Blocked)

- **SAP, WRITE (new written "go", owner's sign-in, `DS4` client 220):** the same operation was sent once more after the owner had closed the order. SAP gave the same answer, `IWO_BAPI 124`, and the call was rolled back. **READ-BACK:** operation `0030` is not on the order. Two sends in total, nothing created.
- **UNKNOWN:** who or what holds the lock. A READ-ONLY check of the lock list is prepared outside the repository and tried on a simulated SAP only.
- **FILES:** `WORKSTATUS.md` only. **TEST DECISION:** TEST NOT POSSIBLE — no code changed yet.
- **NEXT:** the owner runs the lock check; no third send before the cause is known, and only with a new written "go". **ROLLBACK:** none needed.

### 2026-12-29 17:30 IST — `PM03` test create: SAP refused it, the order was locked (Blocked)

- **SAP, WRITE (owner's written "go" and sign-in, `DS4` client 220):** one `PM03` operation with two service lines for order `4000058197`. The first run stopped before sending, because the typed system did not match the client role. The second run was sent once; SAP answered `IWO_BAPI 124`, "Order 4000058197 is locked and cannot be changed". The call was rolled back.
- **READ-BACK:** operation `0030` is not on the order, and there are no service lines for it. Whether SAP accepts service lines is still not known: it refused before that.
- **FILES:** `WORKSTATUS.md` only. **TEST DECISION:** TEST NOT POSSIBLE — no code changed yet.
- **NEXT:** the order is closed wherever it is open for change; then one new send with a new written "go". **ROLLBACK:** none needed.

### 2026-12-29 17:27 IST — `PM03` external services: second READ-ONLY check, design proposed (In Progress)

- **SAP, READ-ONLY (owner's sign-in, `DS4`):** how service lines are created according to SAP's documentation, which fields real lines fill, and where services can be searched. Facts in `docs/abap/system-metadata.md`, "external operations". Nothing was written to SAP.
- **FILES:** `docs/abap/system-metadata.md`, `WORKSTATUS.md`. No code changed; `PM03` is still refused in the app.
- **TEST DECISION:** TEST NOT POSSIBLE — no code changed yet; documentation tests: 7 of 7 pass.
- **OPEN:** a create with service lines is not proven; whether SAP finds the G/L account itself when a service number is given; whether maintenance users may read `ASMD` and `ASMDT`.
- **NEXT:** the owner's approval of the design, then one test create with a written "go", then the build. **ROLLBACK:** none needed.

### 2026-12-29 17:16 IST — Upload Document: search for the supplier (PARTIAL)

- **REQUEST (owner):** a proper search of suppliers in the upload dialog; the field was plain text.
- **CHANGED:** the field has suggestions from 2 characters and a value help. It searches supplier number, name and city, and asks for the usual ways of writing (as typed, capitals, first letters capital). The name with the city stands beside the number. The upload stores number and name, at most 80 characters. A text that is not in the list is still accepted.
- **SOURCE:** `MM_PUR_PO_MAINT_V2_SRV/C_MM_SupplierValueHelp`, the list of the purchase order screens, through the existing `searchPurchasing` (`field='supplier'`), so no new function and no role change in the app. At most 100 SAP rows per search; each supplier once.
- **FILES:** `MaintenanceOrderAdapter.js`, `sapServiceRegistry.js`, `service.cds` (comment), `UploadDrawingDialog.fragment.xml`, `MaintenanceOrderDetail.controller.js`, both `i18n*.properties`, tests, `e2e-coverage-matrix.md`. No database change, no SAP write.
- **TEST DECISION:** TEST ADDED and TEST UPDATED — `maintenanceOrderExternalOperation.test.js`, `maintenanceOrderDetailController.test.js`, `verifyMaintenanceActions.e2e.js`.
- **TOOLS:** `cds-mcp` could not compile the model and `ui5-mcp` found no data for the UI5 version; existing patterns used.
- **VALIDATION:** full Jest with coverage exit 0: 468/468 suites, 6,078 passed, 13 skipped, lines 98.64%; unit only exit 0: 415 suites, 5,433 passed, lines 98.12% (statements 96.55%, branches 84.81%, functions 95.39%); `npm run test:e2e:sap-free` 15/15 suites, simulated answers; ESLint, `ui5lint`, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the search in real SAP, and whether maintenance users may use this SAP service (it was used only by purchasing so far). Committed on `stable`, not deployed. **ROLLBACK:** `git revert`.
- **NEXT:** the owner tries the search in the local app (read-only).

### 2026-12-29 17:11 IST — Maintenance order: "Drawings" is now "Documents", and an upload belongs to its order only (PARTIAL)

- **REQUEST (owner):** the uploads are general documents and photos. Rename the section, link an upload to its order only, and to the equipment only by a tick box.
- **CHANGED, texts:** "Documents" and "Upload Document" in the section, the dialog, the messages and the server errors. Names inside the code, the service and the database (`SupplierDrawing`, `uploadDrawing`) are unchanged.
- **CHANGED, link:** new tick box "Also show on other orders for this equipment" (`linkEquipment`, off by default). When `TDWO` allows `PMAUFK`, the document is linked to the order, and to the equipment only when ticked. While SAP does not allow it, the equipment is linked instead, as before.
- **CHANGED, message:** the warning after such an upload says that other orders for the equipment show the document and that the SAP administrator can allow the link.
- **REPEAT:** a repeat after a refused file with another choice creates a document of its own, because the links are set when SAP creates the document.
- **FILES:** `DmsDocumentAdapter.js`, `drawingUpload.js`, `drawingValidator.js`, `service.cds`, `service.js`, `MaintenanceOrderDetail.controller.js`, `UploadDrawingDialog.fragment.xml`, both `i18n*.properties`, tests, `system-metadata.md`, `e2e-coverage-matrix.md`. No database change.
- **TEST DECISION:** TEST ADDED and TEST UPDATED — `maintenanceOrderSapDrawings.test.js`, `supplierDrawing.test.js`, `maintenanceOrderDetailController.test.js`, `dmsDocumentAdapterErrors.test.js`, `maintenanceOrderService.test.js`, `duplicateProtectionWmPm.test.js`, `verifyMaintenanceActions.e2e.js`.
- **VALIDATION:** full Jest with coverage exit 0: 468/468 suites, 6,075 passed, 13 skipped, lines 98.64%; unit only exit 0: 415 suites, 5,430 passed, lines 98.12% (statements 96.55%, branches 84.81%, functions 95.38%); `npm run test:e2e:sap-free` 15/15 suites, 144 cases, simulated answers; upload dialog and warning checked on screenshots; ESLint, `ui5lint`, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the order link in real SAP (blocked, see the entry below). Committed on `stable`, not deployed. **ROLLBACK:** `git revert`.
- **FINDING, not changed:** the upload form still requires supplier, tag number and revision, also for a photo.
- **NEXT:** the SAP administrator allows `PMAUFK` for `ZPM`.

### 2026-12-29 17:03 IST — IW32 shows no document on order 4000058197: SAP does not allow the link (BLOCKED)

- **REQUEST:** find why linked documents are not visible in IW32 for order `4000058197`, fix it, and prove it in IW32.
- **ROOT CAUSE, CONFIRMED (READ-ONLY, owner's sign-in, `DS4`, client 220):** no document is linked to the order. `TDWO` does not allow `PMAUFK` for `ZPM`, so the app sends only the equipment link. `DRAD` has no `PMAUFK` link in the client, and `BAPI_DOCUMENT_GETOBJECTDOCS` for the order answers `No assignments found`.
- **TRACE:** upload from the local app at 16:56 IST; SAP document `ZPM` `KCDTEST29DEC-01`, version `00`, with its file; `DRAD` link to equipment `10002374` only; the audit log says "Not attached to the order in SAP".
- **NO OTHER ROUTE TODAY:** the attachment to the order (`PM_DMS_GOS_ATTACH_ENABLED`, off) failed in SAP with `SO 444` on 2026-12-11.
- **CHANGED:** `docs/abap/system-metadata.md` and this file. No code, no SAP change.
- **UNKNOWN:** whether IW32 needs another setting; the screen check gave no answer (it did not find the working `EQUI` screen either).
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `maintenanceOrderSapDrawings.test.js` (link sent only when `TDWO` allows it).
- **SECOND UPLOAD (WRITE, by the owner in the local app, 17:05 IST):** document `KCDTEST29DEC-02` saved with its file, order link again not made; the read-only check run shortly before still said `ZPM on an order: NOT ALLOWED`. The owner's "go" for one upload is used up.
- **NEXT:** the SAP administrator allows `PMAUFK` for `ZPM`; read-only check; link `KCDTEST29DEC-02` to the order with a new written "go"; read back; the owner checks IW32.

### 2026-12-29 16:37 IST — Drawings (0) on the maintenance order: ZPM documents of the equipment are listed, uploads link to the order when SAP allows it — PARTIAL (committed on `stable`, not deployed)

- **ROOT CAUSE:** the page read only the app's own table, so a document created in `CV01N` never appeared. A failed read also showed 0. An upload was linked in SAP to the equipment only.
- **SAP, READ-ONLY (owner's sign-in, `DS4`, client 220):** `ZPM` is the right type. `TDWO` does not allow a link from `ZPM` to a maintenance order (`PMAUFK`). Details in `docs/abap/system-metadata.md`.
- **OWNER'S DECISIONS:** show the documents of the equipment, and link to the order as well.
- **CHANGED, reading:** new function `listSapDrawings` (same roles and plant check as `listDrawings`) with `orderDocuments.js`: `ZPM` documents linked to the order or its equipment, one row per file, without deleted ones and without what `listDrawings` shows. SAP and the app's list are read apart; when one fails, the other stays, the reason is shown and the section shows no number.
- **CHANGED, opening:** Preview and Download work for SAP documents too (`getSapDrawingContent`). Only a document linked to the order or its equipment is opened; each opening is written to the drawing audit log. Incomplete content is an error.
- **CHANGED, upload:** the document is linked to the order too when `TDWO` allows `PMAUFK`; the link is read back from SAP before the upload counts as attached. Until then the warning after an upload stays.
- **NEEDED IN SAP (administrator):** allow object type `PMAUFK` for document type `ZPM`. The app needs no change or restart for it.
- **KNOWN LIMITS:** all orders of one equipment show the same documents; documents without a link cannot be matched to an order; newest 50 documents; files over 10 MB are opened in SAP. Users need display rights for `DRAD`, `DRAW` and `TDWO`; whether they have them is **Not verified**.
- **TOOLS:** `cds-mcp` could not compile the model and `ui5-mcp` found no data for the UI5 version; existing patterns in the repository were used.
- **TEST DECISION:** TEST ADDED — `maintenanceOrderSapDrawings.test.js`, cases in `maintenanceOrderService.test.js` and two in `verifyMaintenanceActions.e2e.js`; TEST UPDATED — `maintenanceOrderServiceHandlers.test.js`, `duplicateProtectionWmPm.test.js`, `roleDefinitions.test.js`.
- **VALIDATION, with opening of files:** full Jest with coverage exit 0: 468/468 suites, 6,071 passed, 13 skipped, lines 98.64%; unit only exit 0: 415 suites, 5,428 passed, lines 98.12% (statements 96.54%, branches 84.81%, functions 95.38%); `npm run test:e2e:sap-free` 15/15 suites, 144 cases, simulated answers; ESLint, `ui5lint`, secret scan and `git diff --check` clean.
- **VALIDATION, list and link only:** full Jest with coverage exit 0: 468/468 suites, 6,059 passed, 13 skipped, lines 98.64%; unit only exit 0: 415 suites, 5,417 passed, lines 98.11%; `npm run test:e2e:sap-free` 15/15 suites, 144 cases, simulated answers; ESLint, `ui5lint`, secret scan and `git diff --check` clean. After the full runs only the layout of the error message changed; the 29 cases of the order page were repeated. The first full run failed in 2 tests of `detailPageLateAnswer.test.js` (updated): a slow SAP answer for the previous order could reach the next order's page; fixed in the controller.
- **READ-ONLY check of the new code (owner's sign-in, `DS4`, client 220):** `listOrderDocuments` returned both documents of order `4000056007` with their files in 1.5 seconds. `CVAPI_DOC_CHECKOUTVIEW` without `PT_FILES` answered without an error and without content; with both file ids it returned the complete JPEG (109,751 bytes).
- **READ-ONLY proof of the finished server code (same system):** `RESULT: PASS`: both documents listed, both files opened completely (109,751 and 80,609 bytes), a document of another equipment refused with 404. `PMAUFK` is still missing for `ZPM`.
- **ROLLBACK:** `git revert`; no database change, no SAP write. **NEXT:** the owner opens order `4000056007` in the local app; release on the owner's approval; `PMAUFK` for `ZPM` in SAP, then one test upload with a written "go".

### 2026-12-29 16:20 IST — Gate pass (item 4): reservation created and read back in the SAP test system — PARTIAL (committed on `stable`, not deployed)

- **WRITE (owner's written "go", confirmed again in the script):** one 301 reservation in `DS4`, client 220, through the app's own adapter: `558904` for order `4000058196`, item `0001`, 4 M of material `8000003302`, from `1120`/`HS01` to `1520`/`FB01`.
- **READ-BACK:** movement type, both plants and locations, quantity, unit, date and item text are as sent; goods movement is allowed (`XWAOK`). `XCALE` is empty, on the older reservations it is `X`; its effect for Stores is **Not verified**.
- **STAYS IN SAP:** the test reservation is open. Stores must use or delete it.
- **NOT VERIFIED:** the dialog against real SAP; a request with several parts; a user with fewer SAP rights; the goods movement and the printed gate pass from this reservation.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `maintenanceOrderGatePass.test.js`; no code changed. **NEXT:** release on the owner's approval.

### 2026-12-29 16:12 IST — Gate pass (item 4): one sending plant, parts can be deselected — PARTIAL (committed on `stable`, not deployed)

- **OWNER'S DECISIONS:** one sending plant and storage location for all parts, `1120` / `HS01` filled in and changeable; all open parts are selected and can be deselected. This replaces the design in the entry of 15:55 and unblocks the entry below.
- **CHANGED:** `requestGatePass` takes sending plant, sending location (optional), receiving location and the item numbers of the chosen parts. The server reads the order again and refuses when a chosen part is no longer open. The plant check of the user covers the plants of the order and the sending plant, not `1520`. Batches are no longer sent. The wrong warning about double demand is removed.
- **OWN CHOICE, to be confirmed by the owner:** a part that the order uses in another plant than `1520` is listed but not sent.
- **KNOWN LIMITS:** deselected parts of an order can be requested only when its first reservation is finished or deleted; the app does not check the stock of the sending plant.
- **FILES:** `gatePass.js`, `MaintenanceOrderAdapter.js`, `service.cds`, `service.js`, `GatePass.js`, `GatePassDialog.fragment.xml`, both `i18n` files, E2E matrix, `system-metadata.md`.
- **TEST DECISION:** TEST UPDATED — `maintenanceOrderGatePass.test.js`, `maintenanceOrderServiceHandlers.test.js`, `duplicateProtectionWmPm.test.js`, the gate pass cases in `verifyMaintenanceActions.e2e.js`.
- **VALIDATION:** full Jest with coverage exit 0: 467/467 suites, 6,044 passed, 13 skipped, lines 98.64%; unit only exit 0: 414 suites, 5,407 passed, lines 98.13%; `npm run test:e2e:sap-free` 15/15 suites, 142 cases, simulated answers; ESLint, `ui5lint`, `npm run scan:secrets`, `git diff --check` exit 0. A first full run failed (207 Jest tests and several browser cases) because Docker restarted and took the test database with it; both were repeated.
- **READ-ONLY check of the new rules (`DS4`, client 220):** 8 orders have open released components in `1520`; the four that were read show their components as sendable, with quantities and units.
- **NEXT:** the owner's written "go" for one reservation in the test system; then release on the owner's approval.

### 2026-12-29 16:09 IST — HTTP fallback sync postponed the RFC full sync, so a SAP lock could stay in the app — PARTIAL (committed on `stable`, not deployed)

- **WHY:** a user unlocked in SAP got "Your SAP user account is locked, expired, non-dialog, or deleted." at sign-in. The owner approved the fix ("Fix it").
- **ROOT CAUSE:** `syncAllSapUsersAndRoles` wrote `lastFullSyncAt` after an HTTP fallback run as well. HTTP cannot see locks and keeps the stored `LOCKED` status. On the development Mac two backends share one database: `cds watch` (RFC) and `saps4hana-backend-dev` (no `node-rfc`, HTTP only). The HTTP runs kept the time fresh, so the RFC backend ran no full sync after 2026-12-29 10:01 UTC and relied on the `USH02` changes alone.
- **CHANGE:** `srv/authorization/userRoleSync.js`: only an RFC full sync sets `lastFullSyncAt`; without one it stays empty, which makes the next RFC run a full sync. `docs/architecture/sap-user-role-sync.md` says so.
- **NOT CHANGED:** the check at sign-in, the roles, the data model, the SAP reads and their fields. No SAP write.
- **TEST DECISION:** TEST ADDED in `test/unit/auth/authorization/userRoleSyncFullCycle.test.js`; it fails on the old code.
- **VALIDATION:** the new test passes. Unit suites: 413 of 414 passed, 5,406 tests passed, 13 skipped, 1 failed; unit-only coverage lines 98.13%, statements 96.54%, branches 84.83%, functions 95.31% (the last three are below 98%). `npm run test:coverage`: 466 of 467 suites, 6,043 tests passed, 13 skipped, 1 failed, so exit code 1; lines 98.64%, statements 97.32%, branches 86.01%, functions 98.25%. ESLint, secret scan, hygiene and documentation tests (59) and `git diff --check` pass.
- **THE ONE FAILURE is not from this change:** `namesForScreenReaders.test.js` reports "CheckBox : would be read with two names" in `GatePassDialog.fragment.xml`, which another session was editing at the same time. On `HEAD` with only this change that test passes (98 of 98).
- **LIVE CHECK (development system, database read-only, 2026-12-29 10:47 UTC):** after a Docker restart the HTTP runs at 10:41:32 and 10:46:06 UTC no longer moved `lastFullSyncAt`, and the RFC backend ran `rfc_full` at 10:46:52 UTC: status `ok`, 283 users, nobody revoked. It was the first since 10:01 UTC. The user of the report is `ACTIVE`, written by `RFC_FULL`.
- **SECOND TEST RUN:** 2026-12-29 16:18 IST, with the other session's gate pass changes of that moment in the folder: unit 414 suites, 5,407 tests passed, 13 skipped, lines 98.13%, statements 96.54%, branches 84.83%, functions 95.31%; `npm run test:coverage` exit code 0, 467 suites, 6,044 passed, 13 skipped, lines 98.64%, statements 97.32%, branches 86.02%, functions 98.25%; ESLint passes. The failure above is gone.
- **NOT VERIFIED:** a real sign-in, the server.
- **ROLLBACK:** `git revert`; no data affected.
- **NEXT:** the owner approves push, pull requests and deployment; then check one sign-in on the server.

### 2026-12-29 16:07 IST — Gate pass (item 4): with real orders the button has nothing to send — Blocked (owner's decision; no code changed)

- **READ-ONLY check (owner's sign-in, `DS4`, client 220):** 47 component rows on orders `4000050000` to `4000099999`. 39 are in plant `1520`, among them all 19 that are released and open. 8 are in another plant: 6 on orders that are not released, 2 are returns (movement type 262).
- **FAULT IN THE DESIGN:** the design took the plant of a component as the sending plant and leaves out what is "already in plant `1520`". In these orders `1520` is the plant where the part is used, so every real component would be left out. The sending plant is not on the order.
- **ALSO WRONG:** the warning about double demand. The order reserves in `1520`, the 301 reservation takes from the sending plant.
- **PROVEN:** item category `L`, goods issue `H` and the other codes the rules use are filled in SAP as expected.
- **TEST DECISION:** TEST NOT POSSIBLE, no behavior changed. **NOT DONE:** no reservation was created. **NEXT:** the owner says how the sending plant is chosen; then change `gatePass.js`, dialog and tests. Do not release `794668f5` before that.

### 2026-12-29 15:55 IST — Gate pass (item 4): "Request Gate Pass" built — PARTIAL (committed on `stable`, not deployed, not tried with SAP)

- **WHAT:** a button in the Components section of a released maintenance order. Its dialog lists all components with their open quantity, names the ones that are not sent and why (already in `1520`, no stock material, nothing open), warns that Stores sees the demand twice, and creates one reservation with movement type 301 to plant `1520`. Receiving location `FB01` is filled in and can be changed. Design approved by the owner ("Yes, build it").
- **SERVER:** `getGatePass` (read) and `requestGatePass` (write) read order and components from SAP themselves. Refused, with nothing posted: an order that is not released, a plant outside the user's plants, an open request of the same order (found by the item text `PM order <number>`), nothing to send. Duplicate protection as flow `PM_ORD_GATE_PASS`. The reservation is read back; an unclear SAP answer is reported as not confirmed, with the number.
- **RIGHTS:** `requestGatePass` belongs to the existing right `pmCreateOrder` (`Admin`, `MaintenanceUser`). No role gets another right. The checksum of `srv/auth/permissions.json` in `permissionsMatchCds.test.js` is updated on purpose for this. The user needs no right for plant `1520`, which only receives.
- **FILES:** `gatePass.js` (new), `MaintenanceOrderAdapter.js`, `sapServiceRegistry.js`, `service.cds`, `service.js`, `permissions.json`, two seed files, `GatePass.js` and `GatePassDialog.fragment.xml` (new), detail view and controller, both `i18n` files, E2E matrix, runbook `unresolved-sap-writes.md`, `system-metadata.md`.
- **TEST DECISION:** TEST ADDED — `maintenanceOrderGatePass.test.js`, two browser cases, cases in `maintenanceOrderServiceHandlers.test.js` and `duplicateProtectionWmPm.test.js`; TEST UPDATED — `roleDefinitions.test.js`, `permissionsMatchCds.test.js`, `maintenanceOrderExternalOperation.test.js`.
- **ASSUMPTIONS (not proven):** SAP accepts the chosen fields of `BAPI_RESERVATION_CREATE1` together; a normal user may read `RESB` and create reservations; the search for an open request in `RESB` is fast enough.
- **KNOWN LIMIT:** two users who send for the same order in the same second can both pass the check for an open request (comment in `gatePass.js`).
- **VALIDATION:** full Jest with coverage exit 0: 467/467 suites, 6,034 passed, 13 skipped, lines 98.64%; unit only exit 0: 414 suites, 5,397 passed, lines 98.12%; `npm run test:e2e:sap-free` 15/15 suites, 142 cases, simulated answers; ESLint, `ui5lint`, `npm run scan:secrets`, `git diff --check` exit 0. An earlier run of the order suite against `localhost:4004` failed only because that server was restarting; repeated on the private test server, 27/27 pass.
- **NEXT:** the owner's written "go" for one reservation in the test system, with a released order that has stock components outside `1520`; then release on the owner's approval.

### 2026-12-29 15:47 IST — Gate pass (item 4): interface to create the 301 reservation found — In Progress (no code changed)

- **READ-ONLY check (owner's sign-in, test system):** `BAPI_RESERVATION_CREATE1` is remote-enabled and has all fields for a 301 transfer with items; details in `docs/abap/system-metadata.md`. The draft service `UI_RESERVATION_HDR_MNG_V2` is not needed.
- **NOT PROVEN:** a create with this function, also with `TESTRUN`; whether SAP accepts an order number on a 301 reservation (existing ones have none), so the item text is the planned place for it.
- **TEST DECISION:** TEST NOT POSSIBLE, no behavior changed. **NEXT:** the owner approves the design; then build with tests; then a written "go" for one reservation.

### 2026-12-29 15:45 IST — Gate pass (item 4): what it is in SAP — In Progress (no code changed)

- **OWNER'S ANSWERS:** parts go from other plants to the fabrication plant `1520`; all components of the order; "find a program of ZGATEPASS".
- **READ-ONLY check in the test system (owner's sign-in; `TADIR`, `TSTC`, `TFDIR`, `DD03L`, `RKPF`, `RESB`, source by `RPY_PROGRAM_READ` and `RPY_FUNCTIONMODULE_READ_NEW`):**
  - CONFIRMED: no program or transaction is named `ZGATEPASS`. `ZMM_GATEPASS` is a SmartForm; the programs of `ZGATEENTRY` and `ZGATEENTRY_DNR` print it from a gate entry (`ZTGATE_HEADER`, `ZTGATE_ITEM`). `ZGATEPASS_H` and `ZGATEPASS_I` are the structures of that form.
  - CONFIRMED: a gate entry holds vehicle, driver and transporter, and takes a purchase order, a material document, a subcontracting document or a return delivery. The sources read hold no reservation, no movement type 301 and no maintenance order.
  - CONFIRMED: 17 reservations 301 to `1520` (2026-05-08 to 2026-11-04), none with an order number. Receiving locations: `FB01` 6, `HS01` 4, `MT01` 4, `MT02` 3; four of the five newest go to `FB01`, and those five come from plant `1120`.
  - INFERRED: reservation 301, then the goods movement by Stores, then the gate entry with that material document, then the printed gate pass.
  - NOT READ: `ZMM_GATEENTRY` (SAP refused the source). UNKNOWN: the interface to create a reservation (`UI_RESERVATION_HDR_MNG_V2` is only a candidate) and how to link a reservation to the order.
- **TEST DECISION:** TEST NOT POSSIBLE, no behavior changed. **OWNER'S DECISIONS (same day):** the button creates one 301 reservation, the gate entry and the printed pass stay in SAP; receiving location `FB01` proposed and changeable; the double demand is allowed with a clear warning before sending. **NEXT:** READ-ONLY check of the create interface.

### 2026-12-29 15:34 IST — External operation `PM02`: created and read back in SAP — PASS for the SAP create

- **WRITE, with the owner's "go" and typed confirmation:** one operation on order `4000058197` in the test system `DS4` ("Pre-Test", client role `T`), sent through the app's own `addOperation`: `PM02`, plant `1120`, work center `MECH`, "TEST external operation", `SERV`, `131`, `AE01`, `609000`, 1 `H`, no price.
- **RESULT:** SAP saved it. Read back: operation `0020`, status `REL`, all purchasing values as sent, `INR`, price unit 1. SAP created purchase requisition `10046475`.
- **LEFT IN SAP:** the test operation and the purchase requisition; the owner decides whether to remove them in SAP.
- **FILES:** `docs/abap/system-metadata.md`, this file. **TEST DECISION:** EXISTING TEST SUFFICIENT, `maintenanceOrderExternalOperation.test.js` holds the payload that was sent; no code changed.
- **NOT VERIFIED:** the dialog against the real SAP (only with simulated answers); an operation with a price; the text search of the four lists; users without purchasing rights.
- **NEXT:** commit after the owner's approval, then release and a check of the dialog on the live page; after that `PM03`.

### 2026-12-29 15:29 IST — External operation `PM02` with purchasing data — PARTIAL (no live create yet)

- **WHY:** SAP refused external operations ("Enter material group"), because the app sent no purchasing data; see the entry below with the first READ-ONLY check.
- **SAP, second READ-ONLY check (owner's sign-in):** the lists of `C_PURCHASEORDER_FS_SRV` answer in under 0.3 s. Existing operations use quantity 1, `INR` and price unit 1. `PM03` operations hold service lines (`ET_SERVICELINES`). Field list in `docs/abap/system-metadata.md`, "external operations".
- **CHANGE, server:** `addOperation` sends `MATL_GROUP`, `PUR_GROUP`, `PURCH_ORG`, `COST_ELEMENT`, `QUANTITY`, `BASE_UOM` and, with a price, `PRICE`, `PRICE_UNIT` 1 and `CURRENCY` for `PM02`; missing or wrong values are refused before SAP. `PM03` is refused. New function `searchPurchasing(field, query)` with the roles of the other searches; no new table read.
- **CHANGE, screen:** the "Add Operation" dialog shows these fields for `PM02` only, with value help, suggestions and names; `SERV`, `AE01`, `609000`, quantity 1 are proposed, purchasing group and unit are chosen by the user, price is optional. New file `ExternalOperation.js`, because the page controller is near 1,000 lines.
- **FILES:** `MaintenanceOrderAdapter.js`, `sapServiceRegistry.js`, `srv/pm/maintenance-order/service.cds`, `service.js`, `MaintenanceOrderDetail.controller.js`, `ExternalOperation.js`, `AddOperationDialog.fragment.xml`, both i18n files, `docs/abap/system-metadata.md`, `docs/e2e-coverage-matrix.md`, tests.
- **FOUND ON THE WAY:** the first version removed leading zeros from group codes such as `001`; fixed, with a test.
- **TEST DECISION:** TEST ADDED (`maintenanceOrderExternalOperation.test.js`, one browser case) and TEST UPDATED (service, roles, controller).
- **TESTED:** full Jest 467 suites, 6,006 passed, 13 skipped, lines 98.63 %; unit only, lint and secret scan: see the validation line below; 15 of 15 SAP-free browser suites, 140 cases, simulated answers.
- **TOOLS:** `ui5-mcp` API lookup failed; existing fragments, ui5lint and the browser suites were used instead.
- **NOT VERIFIED:** a create in SAP; the text search of the four lists (only the exact code was read live); the lists for a user without purchasing rights. **ASSUMPTIONS:** SAP may ask for more data than the existing operations show; only the live create proves it. **ROLLBACK:** revert the change; no database change.
- **NEXT:** the owner's written "go" for one `PM02` create, naming environment, order, purchasing group and unit. Then `PM03`.
- **VALIDATION:** full suite exit 0 with the repo thresholds (statements 97.32%, branches 85.98%, functions 98.26%, lines 98.63%). Unit only: 413 suites, 5,370 passed, 13 skipped, 0 failed (statements 96.54%, branches 84.79%, functions 95.37%, lines 98.13%); line gate above 98% met. This unit run exited 1, because it was started without `--coverageThreshold='{}'`: the full-suite threshold for functions in `srv/authorization` (90%) reads 88.59% with unit tests alone. ESLint and ui5lint without findings, secret scan 0 (tracked files only), accessibility 4 of 4, `git diff --check` clean.

### 2026-12-29 15:21 IST — External operation (item 2): cause and SAP fields found — In Progress (no code changed)

- **ERROR (owner, order `4000058197`, live app):** "Operation carried out externally: Enter material group; Error during processing of BAPI methods". The control key used was not named.
- **CAUSE:** `MaintenanceOrderAdapter.addOperation` sends no purchasing data, and the dialog has no fields for it.
- **SAP, READ-ONLY (owner's sign-in):** `IT_OPERATION` of `BAPI_ALM_ORDER_MAINTAIN` is `BAPI_ALM_ORDER_OPERATION` with `MATL_GROUP` (CHAR 9), `PUR_GROUP` (3), `PURCH_ORG` (4), `COST_ELEMENT` (10), `QUANTITY`, `BASE_UOM`, `PRICE`, `PRICE_UNIT`, `CURRENCY`, `VENDOR_NO`. In `T430`, `PM02` and `PM03` have `LIEF=+`; `PM03` also has `SERVICE=X`. All 10 `PM02` and 111 `PM03` operations in SAP have a material group, purchasing group and purchasing organization; cost element `609000` is on all 10 `PM02` and on no `PM03` operation; 3 of 10 and 106 of 111 have a price.
- **OWNER'S DECISIONS:** both keys, `PM02` first, `PM03` refused with a clear message until its service lines are proven; `SERV`, `AE01` and, for `PM02`, `609000` prefilled and changeable, purchasing group chosen by the user; price optional.
- **OPEN:** how SAP stores the service lines of `PM03`; whether the lists of `C_PURCHASEORDER_FS_SRV` answer for the value helps; units and currency in use. **TEST DECISION:** TEST NOT POSSIBLE — no code changed yet. **ROLLBACK:** none needed.
- **NEXT:** the owner runs the second READ-ONLY check; then tests, server, dialog. The live create needs the owner's written "go".

### 2026-12-29 15:13 IST — Live pages of release `3e10f310` checked, display only — PARTIAL (component save not tested)

- **WHAT:** READ-ONLY check in the owner's Chrome with the owner's sign-in. The release lock, the "Plant Materials" default, the material search and the removed Partners section work on four real orders. Table in `egm-reviews/BROWSER_CHECK_2026-12-28.md`, eighth check. No save was sent; no error in the server log.
- **SEARCH TIME:** 1.1 to 2.5 s with reads one after the other; the longest, "bearing", is near the 3 s limit.
- **OPEN:** one click on "Order & BOM" had no effect once; two repeats worked, cause unknown.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: `verifyMaintenanceActions` (documentation only).
- **NOT VERIFIED:** adding a component in SAP; the search with a normal maintenance user (rights on `MARA`, `MARC`). **ASSUMPTIONS:** none. **NEXT:** the live test, after the owner's written "go".

### 2026-12-29 15:09 IST — Release `3e10f310` deployed — PARTIAL (pages and SAP save not checked)

- **WHAT:** PR #151 (`stable` into `development`) and PR #152 (`development` into `main`), both merged by the owner. CI on `main` passed; the deployment ended at 15:08 IST. It holds `2638ed42` (maintenance order changes). The server ran `7d16d750` before, so BC-41 and BC-42 were already there.
- **SERVER (READ-ONLY):** `/opt/sap` is at `3e10f310`, the app is healthy without a restart, the new code is in the container, backup of 15:06 IST present, database container untouched, no error in the log about one minute after the start.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: `verifyMaintenanceActions` (documentation only).
- **NOT VERIFIED:** the pages in the browser, the material search in SAP through the app, a component on a released order. **ASSUMPTIONS:** none. **ROLLBACK:** revert the release; no database change. **NEXT:** the live test, after the owner's written "go".

### 2026-12-29 14:52 IST — Maintenance order: six fixes from the second review, material search — PARTIAL (committed on `stable`, not deployed)

- **REASON:** the independent review of the material search gave 6 findings, all accepted (checklist G1 to G6).
- **CHANGE G1, server:** `MaintenanceOrderAdapter.searchMaterials`: a "Plant Materials" search reads its tables one after the other over one shared SAP connection and stops at the first failure. Before, three parallel sign-ins could lock an SAP user whose password had changed, and took three of the 10 slots.
- **CHANGE G2 to G4, screen:** choosing a material, any change of the plant and emptying the material field drop a waiting or running search and its message. G4 was seen in the browser before the fix: the empty field stayed red.
- **CORRECTION of the 14:43 entry:** it said that late answers no longer fill the list after a change of the plant. That held only for a chosen plant, not for a typed one; now it holds for both. The known limit named there is gone.
- **CHANGE G5, G6:** tests for the branches that had none; `docs/e2e-coverage-matrix.md` counts only the cases of the order page.
- **TEST DECISION:** TEST ADDED: 1 adapter case, 7 dialog cases, 1 browser case with a failing search. TEST UPDATED: the simulated SAP refuses parallel reads; the browser case of the search also takes a suggestion.
- **NOT VERIFIED:** the time of a whole search one read after the other; the single reads measured on 2026-12-29 add up to about 1.5 s, the limit is 3 s. Also the server. **ASSUMPTIONS:** none beyond the 14:43 entry. **ROLLBACK:** revert; no database change. **NEXT:** push and release when the owner approves.
- **VALIDATION:** full unit and integration suite with coverage 465 suites, 5,970 passed, 13 skipped, lines 98.63 %; unit tests alone lines 98.13 %; all 15 browser suites without SAP pass; accessibility 4 of 4; ESLint, UI5 lint, secret scan and `git diff --check` clean.

### 2026-12-29 14:43 IST — Maintenance order: "Plant Materials" is the default material source — PARTIAL (committed on `stable`, not deployed)

- **REASON:** owner's plan of 2026-12-29, item 3 (checklist M1 to M7). It was blocked until the measurement below.
- **MEASURED IN SAP, READ-ONLY, by the owner on 2026-12-29:** 9,812 materials of type `ZCON`; 13,451 materials in plant 1110 not flagged for deletion; whole searches (no text, `A`, `BEARING`) 0.3 to 0.4 s, the limit was 3 s. Of 57,859 orders none has `PREL` without `REL`; the longest status line has 39 of 40 characters, so there is no sign that SAP cuts it. SAP accepted `sap-language=EN`.
- **CHANGE, server:** `MaintenanceOrderAdapter._searchPlantMaterials` reads the whole lists of the type and of the plant and cuts to 25 only after all conditions. Before, it looked at the first 300 plant rows or 200 text matches, so valid materials were missed. A material without an English text is found by its number. "Plant Materials" without a plant is refused with 400; before, it searched all plants and types.
- **CHANGE, screen:** the "Add Component" dialog starts with "Plant Materials". Suggestions there start at 3 characters (exception added to `docs/architecture/STANDARD.md`). A missing plant is asked for, a failed search shows its reason, and the search window says when it shows only the first 25. Late answers no longer fill the list after a change of source, plant or dialog. Four new texts in both i18n files.
- **BEYOND THE CHECKLIST:** choosing a plant also clears the message "Select a plant first" and the old suggestions.
- **KNOWN LIMIT:** a plant that is typed, not chosen, does not clear that message until the next material search.
- **TEST DECISION:** TEST ADDED: 10 adapter cases with a simulated SAP that applies the row limit (5 failed before the change), 7 dialog cases, 1 browser case. TEST UPDATED: two older plant cases replaced by these.
- **NOT VERIFIED:** the new search through the app in SAP; other plants than 1110; whether normal maintenance users may read `MARA` and `MARC` (without the right they now see an error); the server. **ASSUMPTIONS:** the owner's SAP user is typical for the times. **ROLLBACK:** revert; no database change. **NEXT:** push and release when the owner approves.
- **VALIDATION:** full unit and integration suite with coverage 465 suites, 5,962 passed, 13 skipped, lines 98.63 %; unit tests alone lines 98.13 %; all 15 browser suites without SAP pass, the maintenance order page with 23 cases; accessibility 4 of 4; ESLint, UI5 lint, secret scan and `git diff --check` clean.

### 2026-12-29 14:38 IST — Maintenance order: three fixes from the independent review — PARTIAL (committed on `stable`, not deployed)

- **REASON:** the review of the release lock and the Partners removal gave 3 findings, all accepted (checklist F1 to F3).
- **CHANGE F1:** the status codes are texts in the SAP logon language, and only the RFC reads asked for English. With another language a released order could have counted as not released, so that no component could be added. `MaintenanceOrderAdapter.js` now sends `sap-language=EN` with every read of the status text: list, status scan, detail, read-back after create.
- **CHANGE F2:** `MaintenanceOrderDetail.view.xml`: a completed or closed order that is also locked or flagged for deletion no longer shows a reason beside the hidden "Add Component" button.
- **CHANGE F3:** the browser cases check the colour of the header status.
- **TEST DECISION:** TEST ADDED: browser case `TECO DLFL`. TEST UPDATED: the adapter tests of the four reads expect the language; three browser cases check the colour.
- **NOT VERIFIED:** that SAP translates this text per user and follows the parameter; needs a READ-ONLY check with an SAP user whose logon language is not English. Also the server. **ASSUMPTIONS:** the SAP Gateway accepts `sap-language=EN`; the measurement script (M1) sends it too. **ROLLBACK:** revert; no database change. **NEXT:** push and release when the owner approves.
- **VALIDATION:** full unit and integration suite with coverage 465 suites, 5,947 passed, 13 skipped, lines 98.63 %; unit tests alone lines 98.12 %; all 15 browser suites without SAP pass; accessibility 4 of 4; ESLint, UI5 lint, secret scan and `git diff --check` clean.

### 2026-12-29 14:31 IST — Maintenance order: components only after release — PARTIAL (committed on `stable`, not deployed)

- **REASON:** owner's plan of 2026-12-29, item 1 (`egm-reviews/egm_lite_checklist.md`, L1 to L5). "Add Component" was open before the release, and the search for `REL` also matched `PREL`.
- **CHANGE, server:** `MaintenanceOrderAdapter.getDetail` and `srv/pm/maintenance-order/service.cds`: new fields `isReleased` and `componentsAllowed`, from whole status codes. `srv/pm/maintenance-order/service.js`: `addComponent` reads the order status first, for administrators too. Not released, completed, closed, locked or flagged for deletion: 409. Status not readable: 503. In each case nothing is posted, and the same request may be sent again after the release.
- **CHANGE, screen:** `MaintenanceOrderDetail.view.xml` and its controller: "Add Component" is off until the release, with the reason beside it; "Release" and the header colour use the server's fields. `MaintenanceOrders.controller.js`: `PREL` no longer has the colour of a released order. Two new texts in both i18n files.
- **EFFECT:** nobody can plan parts in this app before the release. "Add Operation" stays open.
- **ERROR FOUND AND FIXED DURING THE WORK:** a stray backslash in the new header colour binding raised a page error; the browser suites found it, lint and unit tests did not.
- **TOOLS:** `cds-mcp search_model` failed ("Failed to compile CDS model") and the `ui5-mcp` API lookup failed; used instead: the CDS files with `npx cds compile srv/` (exit 0), and controls already used in the app with UI5 lint.
- **TEST DECISION:** TEST ADDED: 10 adapter cases, 9 handler cases, 1 integration case (same key after release), 3 cases of the reason text, 1 view case, 4 browser cases. TEST UPDATED: simulated orders carry the new fields; the two component cases start from a released order.
- **NOT VERIFIED:** a real component in SAP; whether SAP cuts a long status line; the server. **ASSUMPTIONS:** simulated answers match the adapter. **ROLLBACK:** revert; no database change. **NEXT:** push and release when the owner approves; after deployment one live test on a released order with the owner's written "go".
- **VALIDATION:** full unit and integration suite with coverage 465 suites, 5,947 passed, 13 skipped, lines 98.63 %; unit tests alone lines 98.12 %; then, after the fix of the backslash, 1,032 unit tests of the screens, maintenance and tools again; all 15 browser suites without SAP pass; accessibility 4 of 4; ESLint, UI5 lint, secret scan and `git diff --check` clean. The browser build that the installed Playwright 1.57.0 expects is missing on this Mac, so the suites ran with the newer installed build 1260, set outside the repository.

### 2026-12-29 14:31 IST — Maintenance order: Partners removed — PARTIAL (committed on `stable`, not deployed)

- **REASON:** owner's plan of 2026-12-29, item 5 (checklist P1 to P6).
- **CHANGE:** the Partners section, the partner read from SAP, the CDS type `MaintenanceOrderPartnerItem`, the field `partners` and five texts are gone. Partner data in SAP is untouched. The supplier of a drawing upload starts empty and stays mandatory; before, it was the first partner or the order creator. `docs/architecture/STANDARD.md` and `docs/e2e-coverage-matrix.md` no longer name Partners.
- **TEST DECISION:** TEST UPDATED: adapter (no partner in the request or the answer), controller (supplier starts empty), browser case (section is gone).
- **NOT VERIFIED:** the server. **ASSUMPTIONS:** none. **ROLLBACK:** revert; no database change. **NEXT:** push and release when the owner approves.
- **VALIDATION:** same run as the entry above.

### 2026-12-29 14:31 IST — Maintenance order plan: checklist, two reviews, and what waits — BLOCKED (items 2, 3 and 4)

- **WHAT:** the owner's plan with 5 items became `egm-reviews/egm_lite_checklist.md`; two independent reviews gave 18 findings, 17 worked in, 1 contested there. Items 1 and 5 have their own entries.
- **ITEM 3, "Plant Materials" as the default, BLOCKED:** no code changed. Each whole search must take at most 3 seconds in SAP. The measurement script is READ-ONLY, lies outside the repository and was tried only against a simulated SAP. The owner runs it with their own SAP sign-in.
- **ITEM 2, external service operation, BLOCKED:** needs the exact error text, control key, order number and plant.
- **ITEM 4, gate pass with movement type 301, BLOCKED:** needs the owner's answers on plants, items and what the gate pass is.
- **TEST DECISION:** TEST NOT POSSIBLE for items 2, 3 and 4: the inputs above are missing. No SAP call was made. **NEXT:** the owner runs the measurement.

### 2026-12-29 12:57 IST — Notifications: no lost notification (BC-41), late answers (BC-42) — PARTIAL (not committed, not deployed)

- **REASON:** an independent review of the diff behind BC-37 to BC-40 gave 6 findings, all accepted; the owner asked to fix them (`egm-reviews/egm_lite_checklist.md`, second round).
- **CHANGE BC-41 (High), server:** `srv/pm/maintenance-notification/service.js`: a request key that was used for a notification with another type, description, plant, equipment or functional location is refused (409, "Nothing was saved this time"). Before, the first notification was reported as the new one. The two other 409 answers now use the wording of `transactionAttempt.js`, so the form turns Create off.
- **CHANGE BC-41, screen:** `CreateMaintenanceNotification.controller.js` and `CreateMaintenanceOrder.controller.js`: an equipment or a notification taken over starts an empty form with a new key.
- **CHANGE BC-42 (Low):** an answer changes the form only while the form still has the key that was sent; otherwise only the message is shown. A late plant lookup no longer brings the plant name back after Reset. Reset of the maintenance order form also clears the names of equipment, functional location and work center.
- **DOCUMENTS:** the wrong sentence about blocked releases in `docs/deployment/docker.md`, "Branch flow", is corrected; BC-37 to BC-40 are marked as on the server.
- **CHECKED, no fault (by reading the code):** second send in the dialogs for operation, component, cost center and drawing, and in the role screens.
- **KNOWN LIMIT:** the record of a request holds no long text, priority, reporter or dates. If only those are changed after a lost connection and the form is sent again, the server still answers with the first notification and its number. A comparison needs a new database column.
- **TEST DECISION:** TEST ADDED: 4 browser cases for the notification form and 1 for the order form, 6 integration cases, 10 unit cases; `createMaintenanceOrderController.test.js` was split from `maintenanceOrderDetailController.test.js`. TEST UPDATED: two older notification tests expected the old texts and codes, one of them repeated a request without its plant. Before the fix 9 unit, 7 integration and 3 browser cases failed. The browser case of the order form was written after the fix; its unit cases failed before it.
- **VALIDATION:** full unit and integration suite with coverage 465 suites, 5,921 passed, 13 skipped (live SAP tests and one local certificate check), lines 98.63 %; all 15 browser suites without SAP pass; accessibility 4 of 4, performance 3 of 3; ESLint and UI5 lint clean. A first coverage run failed on one of the older tests above, corrected and run again.
- **NOT VERIFIED:** real SAP answers and the server. **ASSUMPTIONS:** the simulated answers use the texts and codes of the server code. **ROLLBACK:** revert; no database change. **NEXT:** commit and push when the owner approves, then the release.

### 2026-12-29 12:36 IST — Release `d85c7b6a` deployed and checked on the server — PASS (display only)

- **WHAT:** PR #147 (`stable` into `development`) and PR #148 (`development` into `main`), both merged after green CI. The owner approved the deployment; it ended at 12:34 IST. It holds BC-37 to BC-40.
- **SERVER (READ-ONLY):** `/opt/sap` is at `d85c7b6a`, the app is healthy without a restart, backup of 12:33 IST present, database container untouched, no error in the log since the start (only the known CAP name warnings).
- **BC-40, PASS:** with the lock set by hand in the check's own browser tab, Create is off; opening the page again and Reset give an empty form without old names, and Create is on. No notification was created.
- **BC-38, PASS:** a completed order offers no "Add operation" and "Add component"; a released order offers both.
- **BC-37 and BC-39:** the new code is delivered to the browser. How it behaves was proven only with simulated answers, because an unclear SAP answer cannot be produced without a save.
- **CORRECTION:** `docs/deployment/docker.md`, "Branch flow", says GitHub blocks the next release as out of date when `development` lacks the merge commits of `main`. PR #148 showed "behind" while CI ran and could be merged normally after it. A direct update of `development` is refused by the repository rule. The document was not changed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: `verifyNotificationActions`, `verifyMaintenanceActions` (documentation only). **NOT VERIFIED:** a real save in SAP. **ASSUMPTIONS:** none. **NEXT:** none for this release (entry committed on `stable`).

### 2026-12-29 12:18 IST — Notifications: no second notification (BC-40), unclear changes (BC-39), and the rest of the audit — PARTIAL (committed on `stable`, not deployed)

- **REASON:** full audit of `27d9ba9b` on the owner's request. An independent review of the checklist (`egm-reviews/egm_lite_checklist.md`) gave 8 findings, all accepted; one of them is BC-40.
- **CHANGE BC-40 (High):** `CreateMaintenanceNotification.controller.js` and its view: after a created or a "NOT confirmed" notification, Create is off; opening the page again or Reset gives an empty form with a new key. An equipment taken over from Installed Equipment is filled in after that. Reset now also clears the names of plant and equipment. After a refusal or a lost connection the input stays and the same key is sent again.
- **CHANGE BC-39 (Medium):** `MaintenanceNotifications.controller.js`: only a 4xx answer to "Set in process" or "Complete" is a refusal. After any other failure a message box shows the reason and the list is read again.
- **CHANGE (Low):** two debug lines with their timers removed from `HandlingUnitLabelActions.js`; two fixed English messages of `MaintenanceOrderDetail.controller.js` moved into both text files; the setting `SMOKE_AUTH_USER` described in `tools/smoke-test-deployment.js`.
- **CHECKED, no fault:** purchase order, sales order, inquiry, return, delivery, billing, packing instruction and handling unit start with an empty form and a new key each time they open.
- **DELIBERATE:** after "NOT confirmed" the server could look the notification up on a second press; the screen gives that up, so all create forms behave the same.
- **SERVER, READ-ONLY (owner's Chrome, release `5d1514a7`):** the field lengths of `6e7c7f64` work on purchase order, sales order, return and delivery without reference. Nothing was saved. The item text column of the sales order is hidden there; its limit of 40 was read from the control.
- **TEST DECISION:** TEST ADDED: `test/e2e/pm/verifyNotificationActions.e2e.js` (14 cases; 8 failed before the fix, 14 pass after it) and `createMaintenanceNotificationController.test.js` (6 cases); TEST UPDATED: `maintenanceNotificationsController.test.js`, `blockSubmitIfNotConfirmed.test.js`, `e2eRunner.test.js`. The simulation code of both maintenance suites is now shared in `test/e2e/support/mockedActions.js`.
- **VALIDATION:** full unit and integration suite with coverage 464 suites, 5,904 passed, 13 skipped (live SAP tests and one local certificate check), lines 98.63 %; all 15 browser suites without SAP pass; accessibility 4 of 4, performance 3 of 3; ESLint, UI5 lint, secret scan and `git diff --check` clean. A first coverage run failed on one test, because the new suite was missing in `docs/e2e-coverage-matrix.md`; a first browser run failed because the browser path of this Mac was not set. Both corrected and run again.
- **NOT VERIFIED:** real SAP answers, and BC-37 to BC-40 on the server. **ASSUMPTIONS:** the simulated answers use the texts and codes of the server code; which errors SAP sends in practice is not proven. **ROLLBACK:** revert. **NEXT:** pull request into `development` when the owner asks for it.

### 2026-12-29 12:04 IST — Maintenance order page: unclear save (BC-37) and adding to a completed order (BC-38) — PARTIAL (committed on `stable`, not deployed)

- **REASON:** both faults were found by the new browser test (entry below); the owner asked to fix both.
- **CHANGE BC-37:** `MaintenanceOrderDetail.controller.js`, `_runLifecycleAction`: only a 4xx answer counts as a refusal and stays as before. After any other failure (saved but not read back, SAP not reachable, connection lost) a message box shows the reason and the order is read again, unless another order was opened meanwhile.
- **CHANGE BC-38:** `MaintenanceOrderDetail.view.xml`: "Add operation" and "Add component" are hidden on a completed (TECO) or closed (CLSD) order, with the same condition as the buttons in the header. Drawings can still be uploaded there.
- **TEST DECISION:** TEST UPDATED: 4 unit cases in `maintenanceOrderDetailController.test.js`; the two failing browser cases now pass. **VALIDATION:** full unit and integration suite with coverage 463 suites, 5,893 passed, 13 skipped, lines 98.63 %; `verifyMaintenanceActions` 16 of 16; Negative UI, Roles & Rights, quarantine and MIB label suites pass; ESLint, UI5 lint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** real SAP answers, the server, and what SAP does with a new operation on a completed order. The role matrix, write authorization, administration menu and password prompt browser suites were not run here; CI runs them. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` when the owner asks for it.

### 2026-12-29 12:00 IST — Browser test for changes on the maintenance order page — FAIL, 14 of 16 cases (fixed in the entry above, committed together)

- **REASON:** the page can release, schedule and complete an order, set its cost center, add operations and components, and take drawings. No browser test pressed these buttons.
- **CHANGE:** new suite `test/e2e/pm/verifyMaintenanceActions.e2e.js`, 16 cases. Every answer is simulated and the write guard is on, so nothing reaches SAP. Registered in `test/e2e/runAllE2E.js` (runs without SAP), in the CI group `other` (`.github/workflows/ci.yml`) and in `test/unit/tools/e2eRunner.test.js`. `docs/e2e-coverage-matrix.md` and `egm-reviews/BROWSER_CHECK_2026-12-28.md` updated. The app code is unchanged.
- **FOUND:** BC-37 (Medium): when SAP saved a release, schedule or completion but the order cannot be read back, the page keeps the old status and offers the button again. BC-38 (Low): a completed or closed order still offers "Add operation" and "Add component".
- **WORKS:** the question before each action and Cancel, one request per action with the right content, refusals by SAP, the lock after a cost center or operation that SAP did not confirm, the number as a number, drawing upload, approve and reject.
- **TEST DECISION:** TEST ADDED. **VALIDATION:** new suite 14 of 16, the two failures are BC-37 and BC-38; `e2eRunner.test.js` 19 of 19; ESLint clean on the three changed files.
- **NOT VERIFIED:** the full unit suite, the other browser suites, and what SAP does with a new operation on a completed order. **ASSUMPTIONS:** none. **ROLLBACK:** remove the suite and its three registrations. **NEXT:** the owner decides on the fix of BC-37 and BC-38.

### 2026-12-29 11:53 IST — Next Steps checked point by point and shortened — PASS (documentation; committed on `stable`)

- **REQUEST:** the owner asked to go through the old open points and close those already done.
- **METHOD (READ-ONLY):** code and Git on this Mac; on the server the switches, crontab, backup names, table sizes and counts, in a read-only database session; user list and returns in the owner's Chrome. No user name was printed, nothing was changed.
- **CLOSED, with proof:**
  - "Commit", "push", "pull request" and "deploy" lines from 2026-12-15 to 2026-12-29: the ten commits named in them are in `main`, and `6ca03f27` runs on the server.
  - All "deploy and try" lines of the browser check: tried on the server in the six checks of 2026-12-28 and 2026-12-29.
  - Lock guard: the user list marks the connection user, the own user and 10 system or service users as protected.
  - Apostrophe in code fields: every place that builds an address with a typed text now doubles it.
  - `SelectDialog`, the limiter `S4_HTTP_MAX_CONCURRENT`, "per call" in the test comments and the return without a typed price are in the code.
  - Returns tab "Other reasons": 87 returns, no error.
  - Server: `ROLE_MAP_PATH`, `CAP_SCOPE_ROW_MODE` and `S4_RFC_POOL_ENABLED` are not set; lingering is on; backup and health check run from the crontab with an alert; no unencrypted old backup is left; no Goods Receipt table exists; no approval request is open.
  - Write attempts: 5 rows, 2 confirmed and 3 rejected, none unclear.
  - `MaintenanceUser` has `MaintenanceOrderService`. The last 3 days show 2,142 good and 6 failed role syncs, without a warning about unresolved limits or `USER_ADDR`.
  - CI coverage and CI time: limits are met, the run on `main` took 221 s. `pg` 9 is not used.
  - Lines replaced by later ones: EGM steps 1 and 2, H8, M2, PRs 58 to 70, session loss Phase 1, PostgreSQL, port 5100 checks, Select Material 503, slow local login.
- **CORRECTION:** three points were listed as text only and are real settings on the server: the Content Security Policy only reports, a missing request key only warns, and the 12 `AIService` rows are still there. They are in the new list.
- **KEPT, NOT CHECKED AGAIN:** the small points in group 6 and the points with an "A:" number in groups 2, 4 and 5. Nothing was dropped without a proof or a later line that replaces it.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: the document, hygiene and coverage-matrix unit suites. **VALIDATION:** document, hygiene, coverage-matrix, deploy scope and secret scan suites 136 of 136; secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the points in groups 3 to 5 of the new list. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** group 1 of the new list.

### 2026-12-29 11:47 IST — Server check of release `6ca03f27` — PASS (display only)

- **DEPLOYED:** pull requests #142, #143 and #144 merged; deploy job finished 2026-12-29 11:44 IST. The three containers run, the app is healthy, backups of 11:42 exist, no error in the log after the start.
- **CHECKED (READ-ONLY, the owner's Chrome and sign-in; nothing saved, the saved theme not changed):** logo in all four themes; contrast of texts on 18 screens in `sap_horizon_dark`; unknown and real inquiry. All work.
- **CI:** the run on `main` with the split browser tests is green and took 221 s including the deployment; the run before the split took 605 s.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: the document, hygiene and coverage-matrix unit suites (documents only).
- **NOT VERIFIED:** orders due for delivery with rows in the dark theme; saving on any screen; users with fewer rights. **ASSUMPTIONS:** none. **NEXT:** pull request with `6e7c7f64` (owner's approval).

### 2026-12-29 11:36 IST — Create forms: plain text fields stop at the length SAP takes — PARTIAL (committed on `stable`, not deployed)

- **FOUND:** after the server check of `44d3c001` the length limits of all create forms were compared. 14 fields took any number of characters: five on the return form, seven in the dialog "delivery without reference", and the item text of purchase order and sales order (the latter is hidden).
- **CORRECTION to the log of that check:** the field Sales Organization on the sales order form already stops at four characters. The three 502 lines arose because the test script set the value past that limit; a user cannot type it.
- **CHANGE:** `maxLength` on the 14 fields. Lengths: the same fields on the sales order form, `srv/sd/customer-return/service.cds` and the SAP metadata in `srv/external/` (item text and material 40, customer reference 35).
- **NOT LIMITED ON PURPOSE:** fields with suggestions, because they also take a name to search for; number fields; the inquiry item text, because SAP metadata says 10 there and 40 for orders.
- **TEST DECISION:** TEST ADDED (`uiConsistency.test.js`: every plain text field of a create form has a limit).
- **VALIDATION:** the new test names exactly the 14 fields on the old pages and passes on the new. `npm run test:coverage` exit 0: 463 suites, 5,889 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 31 of 31. ESLint, UI5 lint, secret scan and `git diff --check` clean. Unit-only coverage was not measured again: no JavaScript of the app or the server changed.
- **NOT VERIFIED:** on the server; what SAP did with a longer text before (refused or cut). **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 11:34 IST — CI split of the browser tests measured on GitHub — PASS (one run)

- **CHECKED (read-only):** run `52459996389` (pull request #142, `7ac1ca40`), the first with three browser groups: all jobs green, 143 s from start to end. The four pull request runs before it took 243, 245, 294 and 298 s.
- **JOBS:** `negative-ui` 114 s, `role-matrix` 104 s, `other` 76 s. Before the split `other` took 236 to 288 s in these runs. The longest job is now a Jest shard (116 s).
- **CHANGE:** none, this entry only. **TEST DECISION:** EXISTING TEST SUFFICIENT: the document, hygiene and coverage-matrix unit suites.
- **NOT VERIFIED:** stability over more runs; a run on `main` with the split. **ASSUMPTIONS:** none. **NEXT:** nothing for this item.

### 2026-12-29 11:30 IST — BC-36: an inquiry that does not exist no longer shows the label "Open" — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the label turned every status except B and C into "Open", also a missing one.
- **CHANGE:** `SalesInquiryDetail.view.xml`: the label shows only when an inquiry is loaded. The other detail pages were read; none has a header status that is made up without data.
- **TEST DECISION:** TEST UPDATED (browser case B19 also refuses "Open").
- **VALIDATION:** B19 fails on the old page ("the page also says Open") and passes on the new. `npm run test:coverage` exit 0: 463 suites, 5,888 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 31 of 31. ESLint, UI5 lint, secret scan and `git diff --check` clean. Unit-only coverage was not measured again: no JavaScript of the app or the server changed.
- **NOT VERIFIED:** on the server. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 11:29 IST — Server check of release `44d3c001` — PASS (display only); new finding BC-36

- **DEPLOYED:** pull requests #140 and #141 merged; deploy job finished 2026-12-29 11:25 IST. The three containers run, the app is healthy, backups of 11:23 exist, no error in the log after the start.
- **CHECKED (READ-ONLY, the owner's Chrome and sign-in; nothing saved):** unknown purchase order, maintenance order, packing instruction and inquiry; a real purchase order and a real inquiry; leave question and menu mark on the sales order form. All work.
- **FINDING:** BC-36 (Low): an inquiry that does not exist shows the label "Open" beside the title. Not fixed.
- **LOG:** the "not found" lines and three 502 lines come from this check: the test word in the field Sales Organization is longer than SAP allows, and the read was refused.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: the document, hygiene and coverage-matrix unit suites (documents only): 83 of 83 pass, secret scan clean.
- **NOT VERIFIED:** saving on any screen; users with fewer rights. **ASSUMPTIONS:** none. **NEXT:** the owner decides on BC-36.

### 2026-12-29 11:18 IST — CI: "Negative UI paths" runs in four parallel parts in its own job — PARTIAL (committed on `stable`, not tried on GitHub)

- **REQUEST:** the owner asked for a shorter `Browser E2E other` job and approved the plan.
- **CAUSE (four GitHub runs of 2026-12-29, `52458196853`, `52457402655`, `52454209493`, `52453570622`):** the job took 236 to 288 s. "Negative UI paths" ran its cases one after another for 200 to 245 s; every other suite of the job ended after 49 to 66 s. On 2026-12-22 the job took 85 s; the browser check cases came after that.
- **CHANGE:** `verifyNegativeUi.e2e.js` deals its cases out to four parts, `runAllE2E.js` registers the parts, and `ci.yml` has a third group `negative-ui`. The case code and its waiting times are unchanged. The required check `browser-e2e-sap-free` keeps its name and waits for all groups. Three documents name three groups.
- **TEST DECISION:** TEST ADDED (`e2eRunner.test.js`: every case runs in exactly one part, parts of equal size).
- **VALIDATION (local, no SAP):** all three browser groups exit 0: `negative-ui` 31 of 31 cases in 62 s while `other` ran beside it (6 of 6 suites, 29 s), then `role-matrix` 3 of 3. The first browser run failed in every case: Playwright's browser build 1200 is not installed on this Mac; the runs above used the installed build 1260, set from outside the repository. `npm run test:coverage` exit 0: 463 suites, 5,888 tests passed, 13 skipped; lines 98.63 %, functions 98.26 %, statements 97.27 % and branches 85.83 % (the last two below 98 %, inside the limits of the repository). ESLint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the job times and the stability of the parts on GitHub (estimate: `negative-ui` 110 to 130 s, whole run about 2.5 minutes). Unit-only coverage was not measured again: no JavaScript of the app or the server changed.
- **ASSUMPTIONS:** a GitHub machine runs four parts at once without unstable cases, as it does for the role matrix. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval), then compare the job times on GitHub.

### 2026-12-29 11:09 IST — Fourth browser check, and BC-35: the logo is readable in the dark themes — PARTIAL (committed on `stable`, not deployed)

- **CHECKED (READ-ONLY, version `9f5c1f68`, the owner's Chrome and sign-in; nothing saved, locked or exported):** filter windows of maintenance orders, notifications and installed equipment; sorting, search and clearing of the user list; contrast of texts on 18 screens in `sap_fiori_3_dark`. All work.
- **FAULT:** BC-35: in both dark themes the logo is black on dark. **CAUSE:** the field behind it took the theme's colour.
- **CHANGE:** `style.css`: the field stays white. The logo file is not changed.
- **TEST DECISION:** TEST ADDED (browser case B20, all four themes).
- **VALIDATION:** B20 fails on the old style in both dark themes and passes on the new. `npm run test:coverage` exit 0: 463 suites, 5,887 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 31 of 31. ESLint, UI5 lint, secret scan and `git diff --check` clean. Unit-only coverage was not measured again: no JavaScript of the app or the server changed.
- **NOT VERIFIED:** the logo on the server; contrast in `sap_horizon_dark` except the logo. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 11:02 IST — BC-32, BC-33 and BC-34: a document that does not exist gives one clear message — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** BC-32: SAP answers 200 with an empty purchase order for an unknown number; the app passed it on, and the page showed the missing flags as "Complete" and "Release Completed (Approved)". An existing test assumed that SAP answers with nothing. BC-33: the text of SAP's 404 was passed on. BC-34: the page had no data after the failed read, so the warning strip showed its default text; data of an inquiry opened before could also stay.
- **CHANGE:** `purchaseOrder.handler.js` answers 404 for an empty single order. `PurchaseOrderDetail.controller.js` then says "Purchase Order not found." and leaves the page; both status texts show only when an order is there, so also not when SAP cannot be reached. `MaintenanceOrderAdapter.js` and `PackingInstructionAdapter.js` give their own "not found" text for "Resource not found"; the text of any other 404, for example a service that is not active, stays. `SalesInquiryDetail.controller.js` empties the page before another inquiry is read.
- **S/4 CHECK (five points):** service, address, sign-in and settings are unchanged; only the handling of the 404 and of the empty answer changes. The SAP answers were seen READ-ONLY on the server on 2026-12-29 (check above). No write path is touched.
- **TEST DECISION:** TEST ADDED (`s4Read.test.js` through the real service, five unit test files, browser case B19) and matrix rows updated.
- **VALIDATION:** the three new service tests and B19 fail on the old code and pass on the new. `npm run test:coverage` exit 0: 463 suites, 5,884 tests passed, 13 skipped (lines 98.63 %); the three service tests were added after that run and pass on their own (7 of 7). Unit tests only: 5,262 passed, lines 98.12 % (limit 98 %). Browser suite "Negative UI": 30 of 30. ESLint, UI5 lint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the four pages on the server with real SAP answers. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:54 IST — Third browser check: list, detail and "Back" on six more screens — PARTIAL (committed on `stable`)

- **CHECKED (READ-ONLY, version `9f5c1f68`, the owner's Chrome and sign-in; nothing saved):** inquiries, maintenance orders, notifications, handling units, packing instructions and returns; kept searches; addresses of documents that do not exist.
- **RESULT:** all six open the right document, and "Back" returns to the same place. A purchase order that does not exist is shown as complete and approved (BC-32, High): the server answers with an empty purchase order. Two details show a technical SAP text (BC-33), and the inquiry detail adds a misleading line (BC-34).
- **FILES:** `egm-reviews/BROWSER_CHECK_2026-12-28.md` (third check, three faults). No code was changed.
- **NOT VERIFIED:** sorting on other lists than purchase orders; the filter dialogs of maintenance orders and notifications; the user list; clicks were sent by script, not by hand.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** the owner decides on the fixes.

### 2026-12-29 10:48 IST — Deployment of `9f5c1f68` checked on the server — PASS (display only)

- **CHECKED (READ-ONLY, server log and the owner's Chrome and sign-in; nothing saved):** the deployment job ended with success at 10:45 IST, the backend is healthy, backups are of 10:44.
- **RESULT:** Leaving a filled purchase order form asks first, from the menu and with browser Back. "Cancel" keeps the input, "OK" leaves, and the form is empty when opened again. The sales order form opened twice without the error `Invalid path: /`; an untouched form closes without a question. Invoices, returns and plant maintenance show all digits and no cut-off subtitle at 1,280 and 375 pixels.
- **CONFIRMED FAULT:** after "Cancel" the menu marks "Overview" although the form is open. The fix `b5bfb90f` is on `stable` and not in this release.
- **LOG:** two purchase order reads at 10:45 IST were refused with the request to enter the SAP password again. This is the intended behaviour after a restart; no other error.
- **NOT VERIFIED:** the question on the sales inquiry, sales order and customer return forms with input on the server (tested locally by B17); the message list of the sales order after "Create" with missing entries; the browser's own question on closing the tab.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** pull request with the menu fix into `development` (owner's approval).

### 2026-12-29 10:42 IST — BC-05, BC-07 and BC-16 checked on the server — PASS (display only)

- **CHECKED (READ-ONLY, version `871d3364`, the owner's Chrome and sign-in; nothing saved, no label PDF requested from SAP):** the three fixes the previous entry names as not verified.
- **RESULT:** BC-05: "Preview Labels" shows "The SAP label PDF is switched off on this server until it has been proven. Use the 4x6 labels instead." `QUAR_LABEL_SAP_PDF_ENABLED` is not set on the server, so the request stops before SAP. BC-07: in a frame 1,024 pixels wide the invoice table ends at 992 pixels; the remaining columns move below the row and the action buttons are visible. BC-16: a list of 86 documents disappears when another plant is entered with a period over 31 days; the message names the limit.
- **NOT VERIFIED:** the second release `9f5c1f68`; its CI was still running at 10:42 IST and the server still had `871d3364`.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** check the server after the deployment of `9f5c1f68` (display only).

### 2026-12-29 10:40 IST — Deployment of `871d3364` checked on the server — PASS (display only)

- **CHECKED (READ-ONLY, server log and the owner's Chrome and sign-in; nothing saved):** the backend runs since 10:11 IST, healthy, with backups of 10:10. `node-forge` 1.5.0 is installed. The log of the last 30 minutes shows no error.
- **RESULT:** SAP figures and lists load, so the SAP connection works with the new package. BC-26: after opening a dashboard section no menu label covers the title. BC-28: "Net Value INR" shows 114,343,901.19 and "Net Value USD" 876,144.45. BC-29: a customer name search in the sales orders sends no request while typing and one on Enter; it took 1.4 s (before: 13.6 to 18.3 s). BC-30: the total stays 993 during that search. BC-31: the forms purchase order and sales order were opened four times each; no list opened by itself.
- **ALSO:** the SAP system log shows the newest entries first (BC-09). It had 144 entries, so the case of more than 500 is not proven on the server.
- **NOT VERIFIED:** BC-05, BC-07 and BC-16 on the server; the invoice table fits at 1,920 pixels, narrower windows were not tried.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** repeat the display check after the deployment of `9f5c1f68`.

### 2026-12-29 10:31 IST — Menu marks the right entry when the user stays on a create screen — PARTIAL (committed on `stable`, not deployed)

- **FAULT:** named as "INFERRED, not tested" in the entry of 2026-12-29 09:52 IST; now reproduced. After a press on "Overview" and "Cancel" in the question about lost input, the purchase order form stayed open, but the menu marked "Overview".
- **CAUSE:** the menu control marks the pressed entry itself, before the question is answered. The shell corrects the mark only when a page opens, and here none opens.
- **CHANGE:** `Component.js` reports that the user stays (`leaveCancelled`); `App.controller.js` then marks the entry of the page that is shown.
- **TEST DECISION:** TEST ADDED (one test in `AppController.test.js`) and TEST UPDATED (`unsavedInputGuard.test.js`; B17 checks the mark on all four forms).
- **VALIDATION:** the fault was reproduced in the browser before the change and is gone after it; the new check in B17 itself was not run on the old code. `npm run test:coverage` exit 0: 463 suites, 5,881 tests passed, 13 skipped. Unit tests only: 5,259 passed, lines 98.12 % (limit 98 %). Browser suite "Negative UI": 29 of 29. ESLint, UI5 lint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the screens on the server. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:25 IST — Secret scan finds SAP user names in Markdown tables — PARTIAL (committed on `stable`; CI pending)

- **CAUSE:** the rule "Real name in an SAP user field" knows only a field name followed by a colon or equals sign and a quoted name. A table with a user column passed it, so the list in the metadata document stayed unnoticed after the change of 2026-11-02.
- **CHANGE:** `tools/scan-secrets.js` reads Markdown tables: a value in a column USNAM, ERNAM, AENAM, BNAME or UNAME must be a neutral label or one of the names the old rule accepts. The report gives file and line, never the name.
- **ALSO CHECKED, no change needed:** private network addresses in tests are sample values; no host name of the SAP system was found. Technical SAP texts in error messages were seen only in a development run; CAP replaces the text of 5xx errors in production.
- **LIMIT:** names in running text, in columns with another heading and in test files are still not found.
- **TEST DECISION:** TEST ADDED (`scanSecrets.test.js`).
- **VALIDATION:** the new check reports 177 lines on the document as of `4cc69654` and none on the current one. The first full run had one failing test: the scan reported this log entry, because it quoted the form the old rule looks for; the entry was reworded. Second run: `npm run test:coverage` exit 0, 463 suites, 5,880 tests passed, 13 skipped. ESLint, secret scan and `git diff --check` clean.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:23 IST — SAP users in the metadata document replaced with neutral labels — PARTIAL (committed on `stable`; Git history is open)

- **CHANGE:** in section A6 of `docs/abap/system-metadata.md`, 177 users now have the labels `SAP_USER_30` to `SAP_USER_206`, the same kind as in the change of 2026-11-02. Types, dates and profiles are unchanged. The summary sentence below no longer names examples. The mapping is not stored anywhere. This closes the open finding of the next entry for the current files.
- **OPEN:** older commits in the public Git history still contain the IDs. Rewriting the history needs a force push and is not done; making the repository private is the owner's decision.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — document tests and secret scan.
- **VALIDATION:** each of the 177 IDs was searched for in the whole repository after the change. Left are only the ordinary word "DEEP" and the SAP standard user TMSADM in general SAP documentation and a profile name. The user column of the reservation tables in the same document holds only neutral labels. Document tests 83 passed, secret scan and `git diff --check` clean.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:22 IST — Real names replaced in test data; tile check covers more dashboard sections — PARTIAL (committed on `stable`)

- **WHY:** tests used names of customers, a supplier, contact persons and SAP users as sample data, and one code comment named a user. The repository is public. This continues the owner's change of 2026-11-02 (`a90e6dcb`), which replaced user names with neutral labels.
- **CHANGE:** invented names in 33 test files, and the name removed from a comment in `UserManagementAdapter.js`. No program logic changed. Names with an apostrophe stay names with an apostrophe, because the search tests need it. Customer numbers are unchanged.
- **B18:** also checks the subtitles in the dashboard sections Procurement, Warehouse and Maintenance at 1,280 and 375 pixels; this closes most of the open check of the subtitle entry. The Administration tiles have no subtitle.
- **OPEN FINDING, not changed:** section A6 of `docs/abap/system-metadata.md` still lists SAP users by their real ID. The change of 2026-11-02 replaced only some of them. Replaced names also remain in the Git history.
- **TEST DECISION:** TEST UPDATED (sample data and B18).
- **VALIDATION:** `npm run test:coverage` exit 0: 463 suites, 5,879 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 29 of 29, run before the last replacements in unit and integration tests. ESLint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** names that do not look like names were not searched for; the list of user IDs in the document was compared with tests and code, and no match of a real ID is left. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:12 IST — Tile subtitles wrap instead of being cut off (last part of BC-26) — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** UI5 keeps a tile subtitle on one line. The tiles of the list screens are always 176 pixels wide, so 13 subtitles on six screens were cut off at every window width; on phones also those of the dashboard. The smaller phone font in `style.css` never reached the text inside the subtitle.
- **CHANGE:** `style.css` only: subtitles may wrap, and the existing phone font now applies to the text. No text was changed.
- **TEST DECISION:** TEST UPDATED (B18 also checks the dashboard, its section Sales and six list screens at 1,280 and 375 pixels: no subtitle cut off, none over the figure). It fails on the old code on all eight screens and passes on the new code.
- **VALIDATION:** `npm run test:coverage` exit 0: 463 suites, 5,879 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 29 of 29. ESLint, UI5 lint, secret scan and `git diff --check` clean. No JavaScript of the app changed, so the unit-only coverage was not measured again.
- **LIMIT:** on a phone, UI5 hides the icon of a dashboard tile when the count has five digits, because both do not fit; the number is shown in full. This comes with the tile fix of today; before it, the last digit was missing instead.
- **NOT VERIFIED:** the screens on the server; the tiles of Procurement, Warehouse, Maintenance and Administration at phone width. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:08 IST — First password expiry email with 60 days checked on the server — PASS (read-only)

- **CHECKED (READ-ONLY, server log and app database, no SAP call by hand):** the server uses `SAP_PASSWORD_EXPIRATION_DAYS` 60. The daily run of 2026-12-29 10:00 IST has the status `ok`; the log says "Password expiry notification sent for 236 users".
- **RESULT:** 283 users read from SAP: 221 expired, 15 expire within 14 days, 37 valid, 10 exempt. All 236 messages (221 and 15) are marked as sent at the first attempt; none is waiting or failed. For all 273 stored users the expiry date is exactly 60 days after the last password change. The run of 2026-12-28 reported 215 users.
- **NOT VERIFIED:** the email in the recipient's mailbox; the log proves only that the mail server accepted it.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** none for this item.

### 2026-12-29 10:01 IST — Count tiles cut large numbers, empty cell on the dashboard (rest of BC-26) — PARTIAL (committed on `stable`, not deployed)

- **FAULT:** every count tile without a limit of its own showed only the first four digits: 24810 appeared as 2481, without any sign that a digit is missing. Same cause as BC-28, which was fixed for the net value tiles only. Measured before the change on the dashboard and six list screens.
- **CHANGE:** `truncateValueTo="10"` on the 43 number tiles that lacked it, in seven views. One CSS rule in `style.css`: a hidden tile takes no cell in the dashboard grid. The hidden tile "Create Inquiry" left a gap in the section Sales.
- **BC-26:** the gap is probably the "tile without icon and figure" of the browser check (INFERRED). No tile on the dashboard lacks its icon, and no subtitle is cut off there at 1,280, 1,440 and 1,920 pixels. On the list screens some subtitles are cut off, for example "Posting errors or blo…" on customer invoices; not changed.
- **TEST DECISION:** TEST ADDED (browser case B18 with simulated counts: all digits on the overview and in Sales, no empty cell).
- **VALIDATION:** `npm run test:coverage` exit 0: 463 suites, 5,879 tests passed, 13 skipped (lines 98.63 %). Browser suite "Negative UI": 29 of 29. The same measurement after the change shows 24810 on every measured tile, inside the tile at 1,280 pixels. ESLint, UI5 lint, secret scan and `git diff --check` clean. B18 was not run against the old code; the measurement before the change shows the fault. The unit-only coverage was not measured again: only two message texts changed in JavaScript.
- **NOT VERIFIED:** the screens on the server with real counts. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** pull request into `development` (owner's approval).

### 2026-12-29 10:01 IST — Two real customer names removed from message texts — PARTIAL (committed on `stable`, not deployed)

- **CHANGE:** the warning "Customer Sales Area Mismatch" of the sales order and inquiry forms named two real customers as examples, whether or not they fit the chosen sales area. The examples are gone; the rest of the text is unchanged. Files: `CreateSalesOrderPartnerManager.js`, `CreateSalesInquiryCustomerManager.js`.
- **OPEN:** seven test files still use the same names as sample data; not changed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the sales order and inquiry unit suites; no test asserts the example text. Validation and next step: see the entry above. **ASSUMPTIONS:** none. **ROLLBACK:** revert.

### 2026-12-29 09:57 IST — CI of PR #136: node-forge 1.5.0 closes new security advisories — PARTIAL (CI result pending)

- **CAUSE:** the job "Static checks, performance & smoke tests" stopped at "Dependency Vulnerability Audit" (run 52446494674): new advisories of severity high for `node-forge` up to 1.4.6. The package comes with `@sap-cloud-sdk/connectivity` through `jks-js`. The application code is not the cause.
- **CHANGE:** `package-lock.json` only: `node-forge` 1.4.5 to 1.5.0, the same change as Dependabot's PR #135. `jks-js` allows it (`^1.4.0`). 1.6.0 was not taken: it was published a few hours earlier.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `npm run scan:dependencies` and the full suite.
- **VALIDATION:** `npm run scan:dependencies` passes for both packages, no high finding. `npm run test:coverage` exit 0: 463 suites, 5,879 tests passed, 13 skipped; it ran with a not yet committed change of the create screens in the working copy.
- **NOT VERIFIED:** CI on the pushed commit; a live SAP connection with the new version. PR #135 targets `main`, which its own check refuses; it is not needed once this change reaches `main`.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** read the CI result of PR #136.

### 2026-12-29 09:52 IST — Leaving a create screen asks before input is lost — PARTIAL (not committed, not deployed)

- **CAUSE:** only the Cancel button asked. Browser Back, the menu and every other link left the form at once, and the form starts empty when it is opened again.
- **CHANGE:** one guard in `Component.js` for all ways out. Navigation inside the app waits for the answer. On browser Back the address is put back first and the page stays; "OK" then goes back. When the tab is closed or reloaded, the browser itself asks. Login is never held back. `BaseController.trackInput` takes the form content at the user's first click or key and compares it on leaving; defaults from SAP, messages and status texts do not count.
- **SCOPE:** purchase order, sales inquiry, sales order, customer return. The two maintenance create screens keep their input between visits, so Back loses nothing there; they are not changed.
- **FILES:** `Component.js`, `BaseController.js`, the four create controllers, `CreateCustomerReturnSubmitter.js`, `unsavedInputGuard.test.js` (new), `BaseController.test.js` and test helpers, `verifyNegativeUi.e2e.js` (B17; B13 and B16 now leave their filled form by loading an empty page).
- **TEST DECISION:** TEST ADDED (6 tests of the guard, 4 of the tracking, B17 for each of the four forms).
- **VALIDATION (both entries of this time):** `npm run test:coverage` exit 0: 463 suites, 5,879 tests passed, 13 skipped (lines 98.63 %, statements 97.27 %, branches 85.82 %, functions 98.25 %). Unit tests only: 410 suites, 5,257 passed, lines 98.12 % (limit 98 %). Browser suite "Negative UI": 28 of 28. ESLint, UI5 lint, secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the screens on the server; the browser's own question on closing the tab (only the event handler is tested); the suites that need SAP. In a closing question (about 0.3 seconds) a second Back stays on the form without a new question.
- **LIMIT:** if defaults from SAP arrive after the user's first click, the question can appear without own input. After "Cancel" in a question opened from the menu, the menu can still mark the other entry (INFERRED, not tested).
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** owner's approval to commit.

### 2026-12-29 09:52 IST — Sales order form: missing entries are listed again, and the form resets — PARTIAL (not committed, not deployed)

- **FAULT (found by B17, also in the committed code):** "Create" with missing entries threw `Invalid path: /` instead of opening the message list. Opened again, the form threw the same error and did not reset or load its defaults.
- **CAUSE:** the message list was attached to the page before it had its own model, so it used the page's OData model, where "/" is no valid path.
- **CHANGE:** one line in `CreateSalesOrderMessages.js`: the list gets its own model first. Inquiry and purchase order use a named model and do not have the fault.
- **TEST DECISION:** TEST ADDED (B17 submits the empty form, opens it again and fails on any uncaught page error). Validation, open checks and next step: see the entry above. **ASSUMPTIONS:** none. **ROLLBACK:** revert.

### 2026-12-29 09:34 IST — Complete test run for BC-26, BC-30 and BC-31 — PARTIAL (committed on `stable`, not deployed)

- **RESULT:** this closes the open checks named in the three entries of 2026-12-29 09:28 IST.
- **FAULT FOUND:** the first complete run had 3 failing tests in `test/unit/admin/adminDashboardDetailPane.test.js`. The stand-in for screen controls had no `getDomRef`, which the fix of BC-26 calls; every real UI5 control has it. The smaller test selection run before did not include `test/unit/admin`.
- **CHANGE:** one line in `test/unit/admin/adminDashboardListHelper.js`; no application code changed.
- **TEST DECISION:** TEST UPDATED.
- **VALIDATION:** `npm run test:coverage` exit 0: 462 suites, 5,869 tests passed, 13 skipped (lines 98.63 %, statements 97.27 %, branches 85.82 %, functions 98.25 %). Unit tests only: 409 suites, 5,247 passed, 13 skipped, lines 98.12 % (limit 98 %). Browser suite "Negative UI": 24 of 24, run before the change of the test helper.
- **NOT VERIFIED:** the screens on the server. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** deploy by pull request (owner's approval), then check the screens on the server.

### 2026-12-29 09:28 IST — BC-31: a prefilled type field no longer opens its list by itself — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** "Type" (purchase order) and "Order Type" (sales order) are prefilled and get the focus when the form opens. UI5 opens the list of such a field as soon as its entries arrive, so it depended on the speed of the answer.
- **CHANGE:** both lists are read only when the user types (`suspended` in the two views; `applySuggestionFilter` starts the read). The selection dialog is not affected.
- **FILES:** `CreatePurchaseOrder.view.xml`, `CreateSalesOrder.view.xml`, `ValueHelpService.js`, `valueHelpAudit.test.js`, `materialSelection.test.js`, `verifyNegativeUi.e2e.js` (B16).
- **TEST DECISION:** TEST ADDED (one unit test, B16). B16 fails on the old code for both forms and passes on the new code.
- **VALIDATION (all three entries of this time):** unit tests of purchase order, sales order, inquiry, dashboard and frontend: 1,299 tests, 1,298 passed; the one failure was a missing mock reset in the test, corrected, that file then passed 10 of 10. Browser cases B1 to B8 and B14 to B16 pass; `git diff --check`, ESLint, UI5 lint and secret scan clean.
- **NOT VERIFIED:** the complete suite with coverage, the unit-only coverage gate and the browser cases B9 to B13. That run was stopped on 2026-12-28 before it ended and was not started again. On 2026-12-29 Docker is not running on the development Mac, and the test database needs it; only the document tests, which use no database, were run without it. Also not verified: the screens on the server.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** run the missing checks, then the owner's approval to commit.

### 2026-12-29 09:28 IST — BC-30: the total tile keeps its number during a search — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the tile and the title of the list shared one number, and each search overwrote it. This concerned purchase orders, sales orders and inquiries.
- **CHANGE:** the tile shows only the total read by the server and "-" when it cannot be read; the title shows the number found. The title of the purchase order list now has that number too.
- **FILES:** controllers and views of the three lists, three unit test files, `verifyNegativeUi.e2e.js` (B14).
- **TEST DECISION:** TEST UPDATED. B14 fails on the old code for all three lists and passes on the new code. Validation, open checks and next step: see the BC-31 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert.

### 2026-12-29 09:28 IST — BC-26: no menu label over the page title after a section change — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the dashboard hides the section that holds the focus. UI5 then moves the focus to the first menu entry, and a focused entry of the narrow menu opens its label over the page.
- **CHANGE:** before the section changes, the focus goes to the container of all sections. A focus in the menu itself stays there.
- **FILES:** `Dashboard.controller.js`, `Dashboard.view.xml`, `style.css`, two dashboard test files, `verifyNegativeUi.e2e.js` (B15).
- **TEST DECISION:** TEST ADDED (one unit test, B15). B15 fails on the old code and passes on the new code. Validation, open checks and next step: see the BC-31 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **LIMIT:** the other parts of BC-26 (a tile without icon and figure, subtitles cut off) are not changed.

### 2026-12-28 17:51 IST — BC-29: a list search sends one request, not one per letter — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** `liveChange` filtered the list on every letter. Each filter is a request to SAP, and one batch runs them one after the other: 13.6 to 18.3 s for a customer name in the sales orders.
- **CHANGE:** the search starts with Enter, the magnifier or the clear button. Changed in all six lists that search in SAP: purchase orders, sales orders, inquiries, invoices, returns, orders due. `onLiveSearch` and the reads of `newValue` in these lists are removed. Searches in rows that are already loaded stay live.
- **USER IMPACT:** the list no longer changes while typing.
- **FILES:** six list views, `SalesOrderTableManager.js`, `SalesInquiries.controller.js`, `CustomerReturnTableManager.js`, `CustomerInvoiceFilterManager.js`, `verifyNegativeUi.e2e.js` (B14), `docs/e2e-coverage-matrix.md`.
- **LIVE (READ-ONLY):** the SAP reads of one name search take about 2 s together.
- **TEST DECISION:** TEST ADDED (B14: typing sends 0 requests, Enter 1, clear button 1, in all six lists). **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **VALIDATION (both entries of this time):** complete suite with all coverage limits: 462 suites, 5,867 passed, 13 skipped, exit 0 (lines 98.63%, statements 97.27%, branches 85.82%, functions 98.25%). Unit only: 409 suites, 5,245 passed, lines 98.12%, statements 96.50%, branches 84.65%, functions 95.34%. That run ended with exit code 1, because the folder limits were left on (`srv/authorization` functions 88.59%, not touched here); the unit gate itself is met. Browser suite "Negative UI paths" 22 of 22; ESLint, UI5 lint, secret scan and `git diff --check` clean. `ui5-mcp` could not load the API reference; the behavior was proven in the browser instead.
- **NOT VERIFIED:** the time on the server. **NEXT:** owner's approval for the pull request into `development`.

### 2026-12-28 17:51 IST — BC-28: net value tiles on customer returns show the full amount — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** UI5 shows only four characters of a number unless told otherwise: 114,343,901.19 became 114.
- **CHANGE:** `truncateValueTo` is set and the tile is twice as wide. The icon is removed, because UI5 does not show it in this tile size. The other number tiles hold counts below 10,000 or already have the setting.
- **FILES:** `CustomerReturns.view.xml`, `verifyNegativeUi.e2e.js` (B8).
- **TEST DECISION:** TEST UPDATED (B8 reads 114,343,901.19 from the tile). Seen at 1,440 and 390 pixels; on a phone the right edge of the tile is outside the screen, the amount is not. **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **NOT VERIFIED:** the tile on the server. **NEXT:** as above.

### 2026-12-28 17:44 IST — Changed screens tried on the server — PARTIAL (read-only; four faults not tried, four new faults)

- **DONE:** the screens changed by the seven deployed commits were opened in the owner's Chrome on `fbc0a5f8`. READ-ONLY: a guard in the page blocked every write and never had to act; unsaved test input was discarded.
- **WORKS:** BC-06 (4.6 s), BC-08, BC-10, BC-11, BC-13, BC-14, BC-15, BC-17, BC-18, BC-20, BC-21, BC-22, BC-25, BC-27; BC-19, BC-23 and BC-24 where seen. READ-ONLY SAP (`KNVV`): the four customers tried have no payment terms or Incoterms, so the empty fields are right.
- **NEW FAULTS:** BC-28 (High): net value tiles on customer returns show 114 INR instead of 114,343,901.19, because UI5 cuts after four characters. BC-29 (High): a customer name search in the sales orders takes 13.6 to 18.3 s, because each typed letter sends its own request and a batch runs them one after the other (server log: 25 and 15 requests). BC-30 and BC-31 (Low). BC-26 is now reproduced.
- **FILES:** `egm-reviews/BROWSER_CHECK_2026-12-28.md`, `WORKSTATUS.md`. No code changed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene`. **ASSUMPTIONS:** none.
- **NOT VERIFIED:** BC-05, BC-07, BC-09, BC-16; saving on any screen; other users' rights. **NEXT:** the owner decides on fixing BC-28 and BC-29.

### 2026-12-28 17:34 IST — Deployment of the seven browser check commits, server checked — PARTIAL (deployed; not tried with real data)

- **DONE BY THE OWNER:** PR #133 (`stable` into `development`) and PR #134 (`development` into `main`, `fbc0a5f8`) merged. They carry `eb3736ae`, `7da6ba28`, `620c4338`, `1d0bc03d`, `85eb26d1`, `ad245eab` and `392469cd`.
- **CI:** run 52290190780 on `main`: all jobs passed, the deployment finished at 17:33 IST. Two separately controlled jobs were skipped as always: the full browser suite and the SAP validation.
- **VERIFIED (read-only):** the server's checkout is `fbc0a5f8`; the backend is healthy with no restart; the start page answers 200; the delivered app bundle holds the new code; the log since the start shows only the known CAP warnings about action names. A backup was written at 17:31 IST, before the restart. Disk use 8 %.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — no code changed. **ASSUMPTIONS:** none. **NOT VERIFIED:** the changed screens with real data on the server; saving. **ROLLBACK:** deploy `c26d5fd1` again.

### 2026-12-28 17:17 IST — BC-10, second part: a customer return takes over the lines of its reference, value helps with names — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** (1) When an invoice or sales order is chosen or typed on "Create customer return", its lines become the items: material, quantity, unit, plant and SAP item number. Lines without a material or a quantity are left out. Items the user has entered are never replaced; another reference replaces only lines taken over before. If SAP has no lines, or the read fails, a message says so. (2) Sales organization, distribution channel, division, unit and storage location have suggestions, a value help and the SAP name; storage locations are those of the plant of the row. (3) Each row has its own delete button. The old button could delete only the last row, which is not enough when several lines are taken over.
- **HOW:** new read `getReferenceItems` in the return service. It uses the document search the price copy already had (`customerReturnPrice.js`), so both find the same document. The storage locations are a new value help of the sales order service, because sales roles may not read the purchasing service.
- **FILES:** `srv/sd/customer-return/` (`service.cds`, handler), `srv/sd/sales-order/` (`service.cds`, `valueHelp.config.js`), `CustomerReturnAdapter.js`, `customerReturnPrice.js`, view, controller, item manager, value help and service of the return screen, both `i18n` files, `roundTripCustomerReturn.e2e.js`.
- **SAP (READ-ONLY):** one invoice and one order gave their line with the right material, quantity, unit and plant in 0.2 to 0.7 s, also when the wrong kind was stated; an unknown number gave no lines. Storage locations of one plant: 0.3 to 0.4 s, with names.
- **ASSUMPTIONS:** the storage location is not taken over, because where returned goods go is the user's decision. The full quantity of the line is filled in; the user lowers it for a part return. Quantities already returned are not subtracted, and rejected order lines are taken over too.
- **LIMIT:** the unit is SAP's internal code. It equals the displayed code for `KG` and `NOS`, the units found in invoices; 93 other units have two different codes (marked with `shortcut:` in the code). In a window of 700 pixels long material numbers are cut off in the field.
- **DATABASE:** no change.
- **TEST DECISION:** TEST ADDED (`createCustomerReturnTakeOver.test.js`, new cases in `customerReturnPrice.test.js`, `customerReturnHandler.test.js`, `customerReturnService.test.js`, browser case B13) and TEST UPDATED (`createCustomerReturnValueHelp.test.js`, its helper).
- **TESTED:** `npm run test:coverage`: 462 suites, 5,867 passed, 13 skipped, lines 98.6 %. Unit tests only: 409 suites, 5,245 passed, 13 skipped, lines 98.1 %. After the last small fix (see BC-13) the warehouse and frontend unit tests ran again: 769 passed. ESLint, UI5 lint and secret scan are clean. Browser suite without SAP: Negative UI B1 to B13, 21 of 21 pass. Layout looked at in pictures at 1,440 and 700 pixels.
- **ROLLBACK:** revert. **NOT VERIFIED:** the screen with real data in the browser and on the server; whether every sales user may read the invoice and order tables and the storage locations in SAP; saving a return (needs a written "go"); `roundTripCustomerReturn.e2e.js` was adapted but not run.

### 2026-12-28 17:17 IST — BC-13, second part: selection dialogs for the handling unit filters — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** plant, storage location, packaging material and shipping point have a selection dialog with search, also in the "Create" dialog of handling units (same fields, same cause).
- **FAULTS FOUND AND FIXED ON THE WAY:** (1) The lists were cut at 500 rows, but SAP holds 719 storage locations; the limit is now 2,000. (2) The shared dialog (`PmValueHelp.js`, also used by maintenance) showed at most 100 entries; the limit is now 5,000.
- **FILES:** `HandlingUnits.controller.js`, `HandlingUnits.view.xml`, `CreateHandlingUnitDialog.fragment.xml`, `PmValueHelp.js`, `HandlingUnitHierarchyKpiReader.js`.
- **SAP (READ-ONLY):** 30 plant rows, 221 packaging materials, 60 shipping points, 719 storage location rows.
- **LIMIT:** a storage location code that exists in several plants is listed once, with the name from the first plant, as in the suggestions before.
- **TEST DECISION:** TEST ADDED (`handlingUnitsController.test.js`, browser case B13). The first run of B13 failed: the chosen code reached the search but was not shown in the field; fixed, then passed. Full checks: see the BC-10 entry.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the dialogs with real data on the server; the value helps of the "Create" dialog in a browser.

### 2026-12-28 17:07 IST — BC-15: SAP names beside the codes on the three create screens — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** Create purchase order, sales order and sales inquiry show the SAP name beside every code, whether it is typed, picked or filled in by the app. In the item tables the name stands below the field. "Customer Group 2" of the inquiry has a value help. The inquiry hides port of loading, port of discharge and contact person, because this app cannot send them; the notice at the top of the page still names them.
- **HOW:** one shared function, `BaseController.codeName`, reads the name once per code from the value help the field already has. If SAP refuses one name, the others still appear. A code unknown to SAP, or without a name there, shows no name.
- **FAULTS FOUND AND FIXED ON THE WAY:** (1) The tax code list held the codes of all countries. For 14 of the 64 Indian codes, for example `EA`, `EB` and `T1`, it showed the name from another country. It now lists only the codes of procedure `ZTAXIN`. (2) The inquiry type value help ignored the search text and the filter; a question for `ZIN` was answered with `IN`.
- **FILES:** `BaseController.js`, `ValueHelpService.js`, the views and controllers of the three screens, `CreatePurchaseOrderMessages.js`, `CreateSalesInquiryValueHelp.js`, `srv/mm/purchase-order/service.cds`, `srv/sd/sales-inquiry/service.cds`, its `valueHelp.config.js`, `salesInquiryMasterData.js`, `STANDARD.md`, test helper `roundTrip.js`.
- **DATABASE:** no change. The new value help is marked `@cds.persistence.skip`; without it the next start would have created a table (found by `retainedTables.test.js`).
- **SAP (READ-ONLY):** every value help used was read with the app's own code in 0.04 to 0.7 s. Customer Group 2 comes from table `TVV2T` (9 entries). Both company codes are in India (`T001`), and India uses `ZTAXIN` (`T005`).
- **TEST DECISION:** TEST ADDED (`codeNames.test.js`, new cases in `salesInquiryValueHelp.test.js`, `valueHelpAudit.test.js`, `headerValueHelpRouting.test.js`, browser case B12) and TEST UPDATED (`namesForScreenReaders.test.js` now also checks fields in a box of a table row; `viewContractConsistency.test.js`; two controller stubs).
- **TESTED:** first full run: 3 tests failed (the unwanted table, a test file of 501 lines); both causes fixed. Second run, `npm run test:coverage`: 461 suites, 5,851 passed, 13 skipped, lines 98.6 %. Unit tests only: 408 suites, 5,229 passed, 13 skipped, lines 98.1 %. ESLint, UI5 lint and secret scan are clean. Browser suite without SAP: Negative UI B1 to B12, 20 of 20 pass. Layout looked at in pictures at 1,440 and 700 pixels.
- **LIMIT:** in a narrow window (700 pixels) long names in the form are cut off with "...".
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the screens with real data in the browser and on the server; whether every purchasing and sales user may read the names and table `TVV2T` in SAP; saving; the round trip suites for the three screens were not rerun, only their field helper (in B12).

### 2026-12-28 16:52 IST — BC-17 in part: slow pages read SAP faster — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** (1) Audit log: SAP has no row limit for this function, so the app fetched every row of the time window to show the newest 500. It now reads the newest 15 minutes first and goes further back only while rows are missing. (2) Handling unit detail: the three SAP reads start together instead of one after the other. (3) Customer defaults of sales orders and inquiries: the customer's sales data is read at the same time as the other values.
- **FILES:** `SecurityAuditLogAdapter.js`, `HandlingUnitDetailReader.js`, `salesInquiryCustomerDefaults.js`.
- **BEHAVIOR:** the rows, their order and the "more rows" hint are the same as before. SAP's information texts ("n log records found") are left out when the window was read in several calls, because they would name only a part of it. With a user filter the log is still read in one call.
- **SAP (READ-ONLY):** audit log, four hours: 33,365 rows in one call took 3.4 to 5.5 s; the new way took 2.0 s including the sign-in and gave the same first row, last row and count. Fifteen minutes alone take 0.3 s. Half an hour read completely: 4,247 rows both ways. Handling unit: first call one after the other 3.3 s (0.1 + 2.1 + 1.0), four other units with the new code 0.2 to 0.3 s each; SAP's own buffer makes later calls faster, so the expected gain on the first call is about a third (calculated, not measured). Customer defaults, six customers: 0.27 to 0.65 s before, 0.14 to 0.48 s after, same values.
- **LIMIT:** the 5.6 s for customer defaults seen in the browser could not be reproduced from here; the reason on the server is **UNKNOWN**. Measure again after a deployment.
- **TEST DECISION:** TEST ADDED (`SecurityAuditLogAdapter.test.js`, `handlingUnitAdapter.test.js`, `salesInquiryCustomerDefaults.test.js`), one UPDATED. Full checks: see the BC-23 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages on the server.

### 2026-12-28 16:52 IST — BC-23: SAP names beside the codes on display pages — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** Purchase order list and detail show the name of the document type. Inquiry detail shows the names of inquiry type, sales organisation, distribution channel and division. The user list and its export show the user type as a word instead of a letter. The notification dialog shows the names of the notification type and the plant.
- **PAYMENT TERMS:** SAP has no name for several terms, for example `AT01`. The page showed the code twice for them; it now shows the code once.
- **FILES:** `srv/mm/purchase-order/service.cds`, `srv/sd/sales-inquiry/service.cds`, `srv/pm/maintenance-notification/service.cds` (added fields only), `salesInquiryDetailReader.js`, `MaintenanceNotificationAdapter.js`, `formatter.js`, `AdminUserListSection.js` and the views of these pages.
- **BEHAVIOR:** the names are read beside the document and kept for five minutes. If SAP refuses them, the page still opens and shows the code; notification types then use the names stored in the app.
- **SAP (READ-ONLY):** the names of all four inquiry fields and of the notification types were read with the new code. SAP cuts the notification type names at 20 characters ("Calibration Notifica").
- **FINDING, NOT CHANGED:** `CreateSalesOrderPartnerManager.js:58` shows two real customers as an example in a fixed error text.
- **TEST DECISION:** TEST ADDED (`salesInquiryDetailReader.test.js`, `adapterErrorPaths.test.js`, `formatter.test.js`, browser case B11).
- **TESTED:** `npm run test:coverage`: 460 suites, 5,841 passed, 13 skipped, lines 98.6 %. Unit tests only: 407 suites, 5,219 passed, 13 skipped, lines 98.1 %. ESLint, UI5 lint and secret scan are clean. Browser suite without SAP: Negative UI B1 to B11 pass, run again after the user list was added to B11.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages with real data and on the server; whether every sales and maintenance user may read the names in SAP.

### 2026-12-28 16:42 IST — BC-18: a released purchase order is shown as released — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** The detail page of a purchase order now shows "Release Completed (Approved)" when SAP says so, and "Classic Release Strategy" when no flexible workflow is used. The completeness was reversed as well: SAP's flag means "Purchase order not yet complete" (label in `C_PURCHASEORDER_FS_SRV.edmx`), but the page showed "Complete" for it.
- **FILES:** `PurchaseOrderDetail.view.xml`.
- **REASON:** UI5 hands a true/false value to a text binding as "Yes" or "No"; the text "No" counts as true. So every order showed "Pending Release".
- **SAP (READ-ONLY):** 2,000 orders read: release is open for the 104 "In Approval" and 9 "Rejected" orders, and complete for all 1,202 "Sent" and 662 "Follow-On Documents" orders. The "incomplete" flag is set on the 23 drafts only.
- **TEST DECISION:** TEST ADDED: browser case B10. Full checks: see the BC-24 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages with real data and on the server.

### 2026-12-28 16:42 IST — BC-19: numbers are shown without leading zeros — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** Items, materials, schedule lines, transfer orders and contact persons are shown without leading zeros on purchase orders, sales inquiries, returns, orders due, MIB labels and quarantine labels. One shared function `withoutZeros` in `model/formatter.js`; requests to the server keep the original number.
- **FILES:** `model/formatter.js`, the views of these screens, `salesInquiryMasterData.js`, `SalesOrderDocumentCreator.js`.
- **SAP CONTRACT:** the contact person list now gives the short number. When a sales order is created, the number is filled up to 10 digits again (`KNVK-PARNR`), so SAP gets the same value as before for a person chosen from the list. A number typed without zeros is now filled up too. No live create was run.
- **TEST DECISION:** TEST ADDED (`formatter.test.js`), four UPDATED. Full checks: see the BC-24 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages with real data and on the server.

### 2026-12-28 16:42 IST — BC-20: one format for dates and amounts — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** Dates are shown as `dd-MM-yyyy` in every list, detail page and date field; amounts have thousands separators and two decimals. Shared functions `formatDate` and `formatAmount` in `model/formatter.js`.
- **FILES:** `model/formatter.js`, `CustomerReturnFormatters.js` and the views of purchase orders, inquiries, sales orders, invoices, returns, orders due, maintenance orders, notifications, handling units, packing instructions, MIB and quarantine labels.
- **REASON:** Each screen had its own format, or UI5's format for the browser language.
- **LIMIT:** two decimals for every currency; wrong for currencies without decimals such as JPY (noted in the code). Quantities keep SAP's three decimals.
- **TEST DECISION:** TEST ADDED (`formatter.test.js`, browser case B10), one UPDATED. Full checks: see the BC-24 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages with real data and on the server.

### 2026-12-28 16:42 IST — BC-24: value help rows can be told apart — PARTIAL (committed on `stable`, not deployed)

- **CHANGED:** The lists for distribution channel and division show the sales area beside each row, because SAP has one row per sales area. Payment terms without a name in SAP show an empty name instead of the code twice (5 of 83). The empty first storage location is gone. The account assignment list says "This document type allows no account assignment." when the rules of the document type allow none.
- **FILES:** `ValueHelpService.js`, `CreateSalesOrder.view.xml`, `CreateSalesInquiry.view.xml`, `srv/mm/purchase-order/service.cds`, `salesInquiryMasterData.js`.
- **OPEN:** the plants 0001 and 0003 are real entries in SAP. The app does not hide them; whether they may be hidden is the owner's decision.
- **BC-26 not reproduced:** in a test browser of 1,440 pixels every tile has its icon, no subtitle is cut off and nothing covers the title. It stays open; the window size and a picture are needed.
- **SAP (READ-ONLY):** SAP accepts the filter for the storage locations: 718 rows, the empty one is gone.
- **TEST DECISION:** TEST ADDED (`valueHelpRows.test.js`), one UPDATED.
- **TESTED:** `npm run test:coverage`: 460 suites, 5,832 passed, 13 skipped, lines 98.6 %. Unit tests only: 98.1 %, run again on the final code. ESLint, UI5 lint, secret scan and `git diff --check` are clean. Browser suites without SAP: Negative UI B1 to B10, quarantine labels and MIB labels pass. The first run of B10 failed on the invoice list, because that controller is not based on `BaseController`; fixed, and B10 now fails on any missing formatter. Live READ-ONLY: 83 payment terms, none repeats its code; 3,024 contact persons, none with leading zeros.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages with real data and on the server.

### 2026-12-28 16:31 IST — BC-08: sales orders and orders due are found by customer name — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** SAP refuses every filter on the customer name of sales orders (HTTP 501), so the name was not searched. The search of orders due compared only numbers.
- **CHANGE:** the server reads the customers that have orders, compares the names itself and asks SAP for their numbers. More than 200 matching customers give a message that asks for a longer search, because SAP refuses a longer address (HTTP 414). For orders due the names of all rows are read before the comparison.
- **LIMIT:** the newest 10,000 sales orders are read for the names; SAP holds 993 today.
- **FILES:** `salesOrderReader.js`, `SalesOrderTableManager.js`, `outboundDelivery.handler.js`, `OrdersDueTableManager.js`, both `i18n` files.
- **LIVE PROOF (READ-ONLY):** `SD_F1873_SO_WL_SRV`: "limited" 315 orders, "pharma" 94, an unknown word 0, each in about 2 seconds. Orders due of one plant: 3 of 291 rows by name, all correct.
- **TEST DECISION:** TEST ADDED, two UPDATED. Full checks: see the BC-27 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the pages on the server.

### 2026-12-28 16:31 IST — BC-14: packing instructions are found by number, components show names — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** only the external name was searched; SAP fills it in 6 of 109 packing instructions.
- **CHANGE:** the search covers the number and the external name, in small or capital letters. The detail page shows the material name under the number. If SAP refuses the names, the page still opens with the numbers.
- **SAP CONTRACT (READ-ONLY, live):** GET `API_PACKINGINSTRUCTION/PackingInstructionHeader` with `substringof` on `PackingInstructionNumber`; GET `SD_F2369_INQY_FS_SRV/I_Material` (`Material`, `Material_Text`), entered as optional in `sapServiceRegistry.js`. "box" finds 13; both components of the document read have a name.
- **FILES:** `PackingInstructionAdapter.js`, `service.cds`, `sapServiceRegistry.js`, two views, both `i18n` files.
- **TEST DECISION:** TEST ADDED, two UPDATED. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** whether warehouse users may read the material names in SAP.

### 2026-12-28 16:31 IST — BC-21: the number in the title follows the search and the tab — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** returns always showed the total; orders due showed the figure of the tab and ignored the search.
- **CHANGE:** both titles show the number of rows the table found.
- **FILES:** `CustomerReturns.view.xml`, `CustomerReturns.controller.js`, `CustomerReturnTableManager.js`, `OrdersDueForDelivery.view.xml`, `OrdersDueTableManager.js`.
- **TEST DECISION:** TEST UPDATED (unit) and ADDED (browser case B8 for returns; answers simulated). **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** orders due in a browser.

### 2026-12-28 16:31 IST — BC-22: readable time and SAP's own grade in the audit log — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the app showed every grade from 3 up as an error. SAP uses 2 low, 5 medium and 9 high; a successful sign-in (`AU1`) is 5. The time was SAP's raw text.
- **CHANGE:** high is red, medium is orange, low is blue, and SAP's grade stands beside the event. Time as `2026-12-28 10:53:36 UTC`, in the detail window too.
- **EFFECT:** successful sign-ins are orange, not neutral, because SAP grades them medium. RFC calls (`CUZ`) stay red, because SAP grades them high.
- **FILES:** `SapLogsLogic.js`, `AdminLogsSection.js`, `SapLogs.fragment.xml`, `SapLogsDetailDialog.fragment.xml`.
- **LIVE PROOF (READ-ONLY):** grades of 9,325 events of one hour read from SAP. **TEST DECISION:** TEST UPDATED. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the page in a browser.

### 2026-12-28 16:31 IST — BC-25: invoices newest first, cancelled ones say so, tiles add up — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** (1) no order was sent to SAP; (2) UI5 handed the "cancelled" mark to the status text as "Yes" instead of true; (3) SAP writes "0000" for "no year"; (4) 70 invoices that are never posted, for example pro forma, were in no tile.
- **CHANGE:** newest first; the mark arrives unchanged; no year is shown when there is none; new tile "Not Relevant for G/L".
- **FILES:** `CustomerInvoiceAdapter.js`, `customerInvoice.handler.js`, `service.cds`, `CustomerInvoices.view.xml`, `CustomerInvoiceFilterManager.js`, both `i18n` files.
- **LIVE PROOF (READ-ONLY):** 56 + 287 + 112 + 70 = 525; first page from 2026-12-10 back to 2026-09-11.
- **TEST DECISION:** TEST ADDED (browser case B8), one UPDATED. **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the page on the server.

### 2026-12-28 16:31 IST — BC-27: Cancel on a create screen asks first — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** Cancel left the purchase order form at once. Customer return, maintenance order and notification had the same fault.
- **CHANGE:** one shared question in `BaseController.js` for all four, as on sales orders and inquiries. After a successful save there is no question.
- **LIMIT:** the browser's own Back button still leaves without a question, on every create screen.
- **FILES:** `BaseController.js`, four create controllers, three views, both `i18n` files.
- **TEST DECISION:** TEST ADDED (unit for four screens; browser case B9 for purchase order and return).
- **CHECKS FOR ALL SIX ENTRIES:** `npm run test:coverage`: 459 suites, 5,826 passed, 13 skipped; lines 98.6. Unit tests only: lines 98.1. Browser suite "Negative UI" (B1 to B9) passes; with the old invoice view B8 fails and shows "Transferred". ESLint, UI5 lint, secret scan and `git diff --check`: no findings.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** after a deployment try all six on the server.

### 2026-12-28 16:21 IST — BC-05 and BC-16: quarantine labels give the reason and never show another plant's list — PARTIAL (committed on `stable`, not deployed)

- **CAUSE (BC-05):** "Preview Labels" is switched off on purpose, but in production CAP replaces the text of every 5xx answer with "Service Unavailable". **(BC-16):** a refused input left the rows of the previous search in place.
- **CHANGE:** an error that is marked as safe to show keeps its text (`rejectWithSapError`); the switched-off and "not available" answers have the mark. All other 5xx texts stay hidden. A refused input empties the list.
- **SIDE EFFECT:** other services that already set this mark for a 5xx error now also show their text, for example "The plant of delivery ... could not be read from SAP. Try again."
- **FILES:** `srv/common/sapRequestError.js`, `QuarantineLabelAdapter.js`, `QuarantineLabelTableManager.js`.
- **TEST DECISION:** TEST ADDED. A small CAP service in production mode returned the marked text and still hid an unmarked one. Browser suite "Quarantine labels (mocked)": 7 of 7 cases pass. Full checks: see the BC-11 entry.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the page on the server.

### 2026-12-28 16:21 IST — BC-09: both SAP logs show the newest entries — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** entries were sorted oldest first and then cut at 500. The security audit log had the same fault: SAP returned 9,658 entries for one hour, oldest first.
- **CHANGE:** both logs are sorted newest first before the cut. Further pages go back in time.
- **FILES:** `SystemLogAdapter.js`, `SecurityAuditLogAdapter.js`, comment in `sap-logs-service.cds`.
- **LIVE PROOF (READ-ONLY):** `RSAU_API_GET_LOG_DATA` for one hour: 500 entries, the newest less than a second old. `RSLG_READ_SLG`: 356 entries, newest first; not above 500 at that time, so its cut is proven by unit test only.
- **TEST DECISION:** TEST ADDED, one UPDATED (it expected oldest first). **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NOT VERIFIED:** the page on the server.

### 2026-12-28 16:21 IST — BC-10, first part: invoices can be found as the reference of a return — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the chosen category was not sent, and SAP's value help `C_ReturnsReferenceDocVH` holds only orders (1,146, no invoice).
- **CHANGE:** for "Invoice" the search reads the invoices that are not cancelled, newest first, through the existing invoice adapter. A refused read now shows a message instead of an empty list.
- **SAP CONTRACT (READ-ONLY, live):** GET `SD_CUSTOMER_INVOICES_MANAGE/C_BillingDocument_F0797`, `SDDocumentCategory eq 'M'`, as the signed-in user; 282 invoices match; search by number finds the one invoice. No write changed.
- **ACCESS:** the invoice list is already open to every role that may open this form. SAP checks its own rights in addition.
- **FILES:** `CustomerReturnValueHelp.js`, `customerReturn.handler.js`, `service.cds`, `sapServiceRegistry.js`, `CustomerReturnService.js` (UI), `CreateCustomerReturnReferenceDoc.js`, `CreateCustomerReturn.controller.js`, `test/e2e/sd/roundTripCustomerReturn.e2e.js` (now chooses "Sales Order" first; not rerun).
- **TEST DECISION:** TEST ADDED (unit; browser case B7). **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **OPEN IN BC-10:** no value help for sales area, unit and storage location; items are not taken over. **NOT VERIFIED:** saving a return with an invoice (needs a written "go").

### 2026-12-28 16:21 IST — BC-13, first part: the status of handling units is a selection list — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the field took one character, SAP's status code. "Active" is `B`; the first letter `A` means "Planned".
- **CHANGE:** a list with the names SAP delivers, starting with "All".
- **FILES:** `HandlingUnits.view.xml`, `HandlingUnits.controller.js`, both `i18n` files.
- **LIVE PROOF (READ-ONLY):** SAP delivers Planned, Active, Shipped, Deleted and In Transit.
- **TEST DECISION:** TEST ADDED (unit; browser case B7: choosing "Active" sends `B`). **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **OPEN IN BC-13:** the other filters have suggestions but no value help dialog.

### 2026-12-28 16:21 IST — BC-11: a new sales order is "Ready to Submit" only when it is complete — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** the status looked only at the customer and at errors of an earlier check.
- **CHANGE:** the status also needs every required field, the same list the check on saving uses, and complete items. Otherwise it says "Draft (Required Fields Missing)".
- **DECISION:** the requested delivery date does not count, because the form does not require it.
- **FILES:** `SalesOrderValidator.js`. The inquiry form already works this way.
- **TEST DECISION:** TEST ADDED (unit).
- **CHECKS FOR ALL FIVE ENTRIES:** `npm run test:coverage`: 458 suites, 5,816 passed, 13 skipped; lines 98.6. Unit tests only: lines 98.09. Browser suites "Negative UI" and "Quarantine labels" pass. B7 failed at first because of a wrong selector in the test; corrected. ESLint, UI5 lint, secret scan and `git diff --check`: no findings.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** after a deployment try all six on the server.

### 2026-12-28 16:10 IST — BC-06: the status buttons of maintenance orders answer in about 5 seconds — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** SAP cannot filter orders by status, so all 57,732 orders are read. SAP spends about 6 of 7 seconds per page on computing the status texts.
- **CHANGE:** the status now comes from SAP table `JEST`; from the order service only the order numbers are read. For Created, the few orders that are no longer Created are read, because nearly all orders are. Sorting, other filters, paging and the check for an incomplete read are unchanged.
- **FALLBACK:** a user whose SAP rights do not allow table `JEST` gets the same list the old, slow way; the server log says so.
- **FILES:** `srv/integration/s4hana/pm/maintenance-order/orderStatusTable.js` (new), `MaintenanceOrderAdapter.js`, `sapServiceRegistry.js`; test `maintenanceOrderStatusTable.test.js` (new).
- **SAP CONTRACT (READ-ONLY, live):** `RFC_READ_TABLE` on `JEST` as the signed-in user; `API_MAINTENANCEORDER;v=2` GET with `$select=MaintenanceOrder`. The field `MaintOrdProcessPhaseCode` could be filtered but is empty on all orders.
- **LIVE PROOF (READ-ONLY):** `JEST` and the status texts name the same orders for Created (57,538), Released (101), Completed (89), Closed (4), Locked (1) and Deletion Flag (0). With the changed code: Created 5.0 s, Released 4.4 s, Completed 4.4 s, Closed 4.2 s, Released in plant 1120 2.9 s; before about 29 s. The rows of each first page have the status.
- **TEST DECISION:** TEST ADDED. Checks: see the BC-07 entry.
- **ASSUMPTIONS:** no user status has the same code as one of these six system statuses (true for all orders on 2026-12-28). **ROLLBACK:** revert.
- **NOT VERIFIED:** the buttons in a browser; which maintenance users may read `JEST` (SAP Basis: `S_TABU_NAM`, `ACTVT = 03`, `TABLE = JEST`).

### 2026-12-28 16:10 IST — BC-07: no invoice column is cut off in a narrow window — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** all columns showed from 1,024 pixels, but their fixed widths need about 1,260 pixels, and the page does not scroll sideways.
- **CHANGE:** columns move under their row earlier: tax and accounting document below 1,400 px, type and net amount below 1,200 px, status below 850 px, actions below 700 px. The customer name always has at least 100 px.
- **FILES:** `CustomerInvoices.view.xml`, `test/e2e/negative/verifyNegativeUi.e2e.js`, `docs/e2e-coverage-matrix.md`.
- **TEST DECISION:** TEST ADDED (browser case B6, 16 widths from 360 to 1,920 px, runs in CI without SAP).
- **TESTED:** `node test/e2e/runAllE2E.js --sap-free --only="Negative UI"`: all cases pass. Control run with the old view: B6 fails, with 217 px cut off at 1,024 px as on the server. The file was restored after it.
- **CHECKS FOR BC-06 AND BC-07:** `npm run test:coverage`: 458 suites, 5,809 passed, 13 skipped, exit 0; lines 98.6, statements 97.24, branches 85.76, functions 98.23. Unit tests only: lines 98.09, statements 96.46, branches 84.58, functions 95.28. ESLint first reported an undeclared `window` in the new browser case; corrected, now no findings. UI5 lint, secret scan and `git diff --check`: no findings.
- **NOT VERIFIED:** the page with real invoices; the check used an empty table. **ASSUMPTIONS:** none. **ROLLBACK:** revert.
- **NEXT:** after a deployment try both on the server.

### 2026-12-28 16:03 IST — BC-01 to BC-04 and orders due for delivery tried on the server — PASS (display only)

- **CHECKED (READ-ONLY, owner's Chrome and sign-in, about 16:00 to 16:03 IST, version `c26d5fd1`):** nothing was saved, printed or downloaded.
- **BC-01:** long searches answer in all seven lists. Purchase orders 159, inquiries 49, invoices 60, maintenance orders 759, notifications 758, installed equipment 1. Sales orders: only searches without a match were tried; they give an empty list. Texts longer than every field give an empty list everywhere.
- **BC-02:** the label PDF appears on the MIB page and on the quarantine page (200 pages).
- **BC-03:** plant 1110: 4,074 units, the newest from today; location `CS02`: 1,703; both together: 2; no filter: 18,323. A filtered list takes about 2.3 seconds.
- **BC-04:** the line follows a typed, a chosen and a cleared reference document; a line with its own document keeps it. The form was left without saving.
- **ORDERS DUE FOR DELIVERY (`8ec18c6f`):** plant 1110 shows 90 ready lines with ship-to names and the whole "Create Delivery" button. The text for the empty table is set to "Enter a plant ..."; the empty table itself was not looked at.
- **SEEN, NOT CHANGED:** when the plant is cleared there, the field turns red but the old rows stay.
- **ROLE SYNC AFTER THE RESTART:** two short runs, both `ok`; a full run had not been due yet. No error in the server log.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the tests named in the entries of the four fixes.
- **NOT VERIFIED:** saving a return (needs a written "go"), a user limited to plants, the drawing preview, printing, phones.
- **ASSUMPTIONS:** none. **ROLLBACK:** deploy `01edcf96`. **NEXT:** the owner decides which of the 23 open faults come next; recommended: BC-06 and BC-07.

### 2026-12-28 15:59 IST — BC-01 to BC-04 and the orders due for delivery fixes deployed — PARTIAL (server checks passed; the fixed screens are not tried yet)

- **CHANGE:** pull requests 131 (`907c58f7`) and 132 (`c26d5fd1`) merged with all required CI checks green; `c26d5fd1` deployed to `sapserver` (CI run 52275304510, approved by the owner). It contains `43f5ec14` and `8ec18c6f`.
- **VERIFIED (read-only, 15:58 IST):** version `c26d5fd1`; backend healthy; no error in its log.
- **BACKUP:** `db-2026-12-28-1556.dump.age` and `config-2026-12-28-1556.tgz.age` were written before the start. The content was not decrypted.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the CI suites of both pull requests.
- **NOT VERIFIED:** BC-01 to BC-04 and the orders due for delivery page on the server. After the restart SAP asks the owner for the password again.
- **ROLLBACK:** deploy `01edcf96`; the database structure is unchanged. **ASSUMPTIONS:** none. **NEXT:** try the four fixes on the server without saving.

### 2026-12-28 15:43 IST — BC-01: a longer search text no longer fails in seven lists — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** SAP refuses a whole read (HTTP 400 "Reduce search term length") when the search text is longer than one of the searched fields.
- **CHANGE:** the server compares a text only with fields that are long enough. When no field is long enough, SAP is asked for an empty key and answers with no rows. One new shared file, `srv/integration/s4hana/searchTerm.js`, serves all lists. The value helps of maintenance and customer returns had the same fault and are fixed too. The special case for the order type in the sales order screen is removed, because the server now covers it.
- **FILES:** `searchTerm.js` (new), `SapRequestContext.js`, `salesOrderReader.js`, `CustomerInvoiceAdapter.js`, `CustomerReturnValueHelp.js`, `MaintenanceOrderAdapter.js`, `MaintenanceNotificationAdapter.js`, `SalesOrderTableManager.js`; tests `searchTerm.test.js` (new) and five changed ones.
- **SAP CONTRACT (READ-ONLY, live):** field lengths from `$metadata` of each service; for the CAP lists from the imported CDS model. Entity sets, authentication, paging and error handling are unchanged. No write.
- **LIVE PROOF (READ-ONLY, changed code):** purchase orders by a full supplier name 159 rows; inquiries and invoices by a 20-character part of a customer name 49 and 60; maintenance orders by a 24-character text 759; notifications by a 14-character text 758; texts longer than every field: 0 rows and no error, also for sales orders and equipment.
- **TEST DECISION:** TEST ADDED. Checks: see the BC-04 entry. **ASSUMPTIONS:** none. **ROLLBACK:** revert; no data is involved.
- **NOT VERIFIED:** the seven screens in a browser with a signed-in SAP user.

### 2026-12-28 15:43 IST — BC-02: the label preview shows the PDF — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** UI5 shows a PDF only from an accepted address. `blob:` addresses, which the app creates for labels, are not accepted by default, and UI5 gives no error.
- **CHANGE:** `Component.js` accepts `blob:` and names UI5's default protocols (`http`, `https`, `ftp`) again, because the first entry replaces the default list.
- **WHY THE TESTS MISSED IT:** they checked only that an address was set. `verifyMibLabels.e2e.js` and `verifyQuarantineLabels.e2e.js` now also check that UI5 accepts it.
- **TEST DECISION:** TEST ADDED (`componentAuthGate.test.js`), TEST UPDATED (`themeService.test.js`, both browser suites).
- **TESTED:** `node test/e2e/runAllE2E.js --sap-free --only=labels,password,"Negative UI"`: 4 of 4 suites pass. Control run with the old `Component.js`: both label suites fail in five cases ("PDF not shown"). The file was restored after it.
- **NOT VERIFIED:** a real label on the server; the drawing preview, which uses the same control. **ASSUMPTIONS:** none. **ROLLBACK:** revert.

### 2026-12-28 15:43 IST — BC-03: handling units are found by the plant and storage location of their items — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** SAP leaves the plant empty on 17,345 of 18,323 unit headers and keeps it on the items. The filter looked at the header only.
- **CHANGE:** with a plant, a storage location or a user limited to plants, the server reads the unit keys and the matching items and compares them; a value on the header wins, as on the detail page. Only the shown units are read in full. An incomplete SAP answer is an error, not a shorter list. The status tiles of users limited to plants had the same fault and use the same code.
- **FILES:** `srv/integration/s4hana/wm/handlingUnitPlantFilter.js` (new), `HandlingUnitListReader.js`, `HandlingUnitHierarchyKpiReader.js`; tests `handlingUnitPlantFilter.test.js` (new), `handlingUnitAdapter.test.js`, `handlingUnitAdapterPlantAuth.test.js`.
- **SAP CONTRACT (READ-ONLY, live):** `C_HANDLINGUNITMONITOR_CDS`, sets `HandlingUnit` and `I_HandlingUnitItemCombined`, GET only, pages of 5,000. SAP cannot filter headers by item.
- **LIVE PROOF (READ-ONLY, changed code):** plant 1110: 4,074 units instead of 259, the newest from today; location `CS02`: 1,703 instead of 0; tiles for a user limited to 1110: 4,074 in total.
- **AUTHORIZATION EFFECT:** users limited to plants now see the units of their plants that were hidden before. A unit of another plant stays hidden.
- **SPEED:** a plant or location filter takes 2 to 6 seconds; without one 0.6 seconds. The time grows with the number of units.
- **TEST DECISION:** TEST ADDED. **ASSUMPTIONS:** a unit has items of one plant only (true for all units on 2026-12-28). **ROLLBACK:** revert.
- **NOT VERIFIED:** the screen in a browser with a signed-in SAP user, also one limited to plants.

### 2026-12-28 15:43 IST — BC-04: the lines of a customer return follow a changed reference document — PARTIAL (committed on `stable`, not deployed)

- **CAUSE:** only empty lines were filled, so a second choice left the first document on the line, and the line's value is sent to SAP.
- **CHANGE:** a changed or cleared document in the header is taken over by every line that had the old one. A line where the user entered another document keeps it. The item number of the reference is not changed.
- **FILES:** `CreateCustomerReturnItemManager.js`, `CreateCustomerReturnReferenceDoc.js`, `CreateCustomerReturn.controller.js`; test `createCustomerReturnController.test.js`.
- **TEST DECISION:** TEST ADDED.
- **CHECKS FOR BC-01 TO BC-04:** `npm run test:coverage`: 457 suites, 5,803 passed, 13 skipped, exit 0; lines 98.6, statements 97.24, branches 85.76, functions 98.23. Unit tests only (before the last one-line reset in `CreateCustomerReturn.controller.js`): lines 98.09, statements 96.46, branches 84.58, functions 95.27. ESLint, UI5 lint, secret scan and `git diff --check`: no findings.
- **NOT VERIFIED:** the screen with real documents, and saving a return (needs a written "go"). The SAP dry run `roundTripCustomerReturn.e2e.js` was not run.
- **NOTE:** the `ui5-mcp` API reference failed (its version file for 1.136.5 does not exist); SAP's own source of the installed UI5 version was read instead. The Playwright browser of the installed version is missing on this Mac; an installed newer one was used.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert. **NEXT:** after a deployment try the four faults on the server.

### 2026-12-28 15:29 IST — Every screen checked in a real browser on the server — PARTIAL (27 faults open, nothing fixed)

- **WHY:** the owner reported that many things do not work in real use. Automatic browser tests cannot see real SAP data.
- **CHECKED (READ-ONLY, owner's Chrome and sign-in, 14:57 to 15:28 IST, version `01edcf96`):** 26 of 28 screens open with real data. `login` and `roleRights` were not checked.
- **RESULT:** 7 High, 11 Medium, 9 Low, with cause and place in [BROWSER_CHECK_2026-12-28.md](egm-reviews/BROWSER_CHECK_2026-12-28.md). The most serious: a longer search text fails in seven lists (BC-01); label PDFs stay empty (BC-02); the plant filter of handling units leaves out most units (BC-03); a changed reference document of a return is not taken over (BC-04).
- **PROOF FOR BC-02:** with `blob:` addresses allowed in the checker's own tab only, the quarantine label PDF appeared. The tab is closed; the app is unchanged.
- **FILES:** `egm-reviews/BROWSER_CHECK_2026-12-28.md` (new), `egm-reviews/egm_lite_checklist.md` (new), `docs/INDEX.md`, `WORKSTATUS.md`. No application code.
- **SIDE EFFECT:** the searches that reproduce BC-01 left SAP 400 and 502 errors in the server log of that time. Nothing was saved, printed or downloaded.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex` and `repoHygiene`.
- **TESTED:** `npx jest test/unit/tools/docsIndex test/unit/tools/repoHygiene --silent --coverage=false`: 2 suites, 7 tests passed. `git diff --check`: no findings.
- **NOT VERIFIED:** saving on every screen, users with fewer rights, printing, phones; the full list is in the report.
- **ASSUMPTIONS:** causes marked "assumed" in the report. **ROLLBACK:** not needed. **NEXT:** the owner decides which faults are fixed first. Nothing is committed.

### 2026-12-28 14:53 IST — Orders Due for Delivery: plant hint, ship-to names, action button — PARTIAL (`8ec18c6f`, not pushed, not deployed)

- **CHANGE:** (1) without a plant the empty table says "Enter a plant to load the orders due for delivery." instead of "No orders due for delivery found in SAP Gateway"; (2) the ship-to party shows its name with the number below, as in the sales order list; (3) the action column is wider, so "Create Delivery" is not cut off (13 px before). So that the name has room, item, shipping point (below 1,200 px), delivery block and approval status (below 1,000 px) move under the row.
- **REASON:** owner's request "Fix all three", after the check on the server.
- **SAP CONTRACT (READ-ONLY, verified live):** `LE_SHP_QC_DLVREF_SRV` `$metadata`: `C_SalesOrderDueForDeliveryVH` has no name; `I_Customer_VH` of the same service has `Customer` and `CustomerName`. The names are read for the customers of the shown page only. If that read fails, the list still shows the numbers.
- **DATABASE:** no change. `ShipToPartyName` is a `virtual` element.
- **FILES:** `srv/le/outbound-delivery/service.cds`, `srv/le/outbound-delivery/handlers/outboundDelivery.handler.js`, `srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryOrdersDue.js`, `OutboundDeliveryAdapter.js`, `OrdersDueForDelivery.view.xml`, `test/unit/le/ordersDueShipToNames.test.js` (new), `test/unit/le/outboundDeliveryHandler.test.js`, `test/e2e/le/verifyLeScreens.e2e.js`, `docs/e2e-coverage-matrix.md`.
- **TEST DECISION:** TEST ADDED.
- **TESTED:** live read through the changed adapter: 116 rows of shipping point 1104, all with a name, 142 ms. `node test/e2e/le/verifyLeScreens.e2e.js` on a separate local server with sample answers in place of SAP: all six checks pass, exit 0; the new check passes at 1440, 1200, 1190, 1024, 990 and 768 px and fails with the old view.
- **FULL CHECKS:** `npm run test:coverage`: 455 suites, 5,784 passed, 13 skipped, exit 0; lines 98.59, statements 97.22, branches 85.71, functions 98.21. Unit tests only: lines 98.08, statements 96.44, branches 84.52, functions 95.23. ESLint, UI5 lint, secret scan and `git diff --check`: no findings.
- **NOT VERIFIED:** the page with a signed-in SAP user and real data; test users cannot read SAP. Widths between 600 and 767 px and phones.
- **NOTE:** `ui5-mcp` API reference failed (its version file for 1.136.5 does not exist); the existing sales order view was the pattern. The Playwright browser of the installed version is missing on this Mac; an installed newer one was used.
- **ASSUMPTIONS:** none. **ROLLBACK:** revert the commit; no data is involved. **COMMIT:** `8ec18c6f` was made at 14:53 outside this session, before these results were entered. **NEXT:** commit this correction, then push after the owner's approval.

### 2026-12-28 14:44 IST — Screens checked on the server after the deployment of `01edcf96` — PASS (display only)

- **CHECKED (READ-ONLY, in Chrome, signed in by the owner):** the sales order list shows 993 orders. "Orders Due for Delivery" loads 90 lines ready to deliver for plant 1110. The dialog "Create Outbound Delivery (No Reference)" opens with its four delivery types and the shipping points from SAP; it was closed with "Cancel".
- **RESULT:** every request listed for these pages answered 200, no error in the browser console or the server log. Nothing was created or saved.
- **NOT VERIFIED:** creating a sales order or a delivery (needs a separate "go" for a SAP write); other users and roles.
- **FINDINGS, not changed:** (1) without a plant the list says "No orders due for delivery found in SAP Gateway", although the page is only waiting for a plant; (2) the ship-to party column showed only numbers, no names; (3) the action button is cut off on the right at a window width of about 1,570 pixels.
- **TEST DECISION:** TEST NOT POSSIBLE — a check of the running server without a code change.
- **ASSUMPTIONS:** none. **NEXT:** the owner decides on the three findings; check the expiry email on 2026-12-29 after 10:00.

### 2026-12-28 14:32 IST — Removal of two unused functions and schema protection deployed — PASS (server checks; screens not opened)

- **CHANGE:** pull requests 129 and 130 merged with all CI checks green; `01edcf96` deployed to `sapserver` (CI run 52261262117, approved by the owner). `stable` contains `development` and `main` again (`a4b45d76`).
- **VERIFIED (read-only, 14:31 IST):** version `01edcf96`; backend healthy, `/health/ready` answers 200; no error and no "schema is newer" warning in the log; 46 tables and 369 user roles; the stored model no longer contains `checkATP`; the unused table is kept.
- **BACKUP:** the first deployment with its own backup: `db-2026-12-28-1430.dump.age` and `config-2026-12-28-1430.tgz.age` were written at 14:30:02, the backend started at 14:30:50. The content was not decrypted.
- **ROLE SYNC AFTER THE RESTART:** the first one ran from 14:33:00 to 14:33:20 with status `ok`; no error in the log.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/integration/retainedTables.test.js` and the CI suites.
- **NOT VERIFIED:** the screens in a browser on the server, and calls from programs outside this repository.
- **ROLLBACK:** deploy `36af3cbc`; its start on the same database structure was tested in a throwaway database.
- **ASSUMPTIONS:** none. **NEXT:** check the expiry email on 2026-12-29 after 10:00.

### 2026-12-28 14:21 IST — Five old SQLite files deleted on the server — PASS

- **WHY:** leftovers from before PostgreSQL with unencrypted user data; nothing used them.
- **CHANGE (approved by the owner, 2026-12-28):** deleted `/opt/sap/db.sqlite`, `/opt/sap/db.sqlite-shm`, `/opt/sap/db.sqlite-wal`, `/home/cis/db-last.sqlite` and `/home/cis/db-backups/db.sqlite.bak-20261203-1807`. The empty folder `/home/cis/db-backups` stays.
- **CHECKED BEFORE:** checksums equal to the audited files, no visible open handle, no container mount. The audit had found every record in PostgreSQL by key.
- **VERIFIED AFTER:** the five files are gone; the backend is healthy without a restart and without an error in its log; PostgreSQL still has 46 tables, 369 user roles and 3,649 audit log rows.
- **TEST DECISION:** TEST NOT POSSIBLE — a file deletion on the server without a code change.
- **ROLLBACK:** none, the files cannot be restored; older values that were updated later are gone.
- **ASSUMPTIONS:** none. **NEXT:** release `stable` when the owner decides; check the expiry email on 2026-12-29 after 10:00.

### 2026-12-28 14:20 IST — Four old settings files deleted on the server — PASS

- **WHY:** `/opt/sap` held four old copies of `.env` with passwords and keys, most of them still valid. No script, document or cron job used them.
- **CHANGE (approved by the owner, 2026-12-28):** deleted `.env.bak-20261123`, `.env.bak-20261130`, `.env.bak-20261130-0638` and `.env.bak-20261228-1124`. Nothing else was changed.
- **VERIFIED:** the four files are gone; `.env` has the same checksum as before; the three containers run and the backend is healthy, without a restart. No value was displayed or recorded.
- **TEST DECISION:** TEST NOT POSSIBLE — a file deletion on the server without a code change.
- **ROLLBACK:** none, the files cannot be restored. The current `.env` is part of every encrypted configuration backup.
- **OPEN:** the file of 2026-11-23 held an older SAP user and password. If that user still exists with this password, SAP Basis should lock it or change the password.
- **ASSUMPTIONS:** none. **NEXT:** the owner decides on the five old SQLite files.

### 2026-12-28 13:33 IST — Second database audit; every table and column protected by a test — PARTIAL (committed on `stable`; CI has not run)

- **CORRECTION of the SQLite entry below:** it named only `/opt/sap/db.sqlite`. Two more old databases are on the server: `/home/cis/db-last.sqlite` (2026-12-17, the last one before PostgreSQL) and `/home/cis/db-backups/db.sqlite.bak-20261203-1807`. PostgreSQL has 46 tables: 45 of the app and `cds_model`.
- **AUDIT (read-only; searched by file content):** `integrity_check` `ok` and `foreign_key_check` without problems in all three databases. Every record is in PostgreSQL by key; the values were compared only for `/opt/sap/db.sqlite`. No mount, cron job or visible open handle uses them. They hold unencrypted user data, and `/opt/sap/db.sqlite` still marks 430 sent emails as pending.
- **SCHEMA PROOF:** the live structure without user data was loaded into a throwaway database. Live, upgraded and new databases have the same structure (0 differences). Upgrade, going back to `36af3cbc`, going forward again, and a later version with a new table all work.
- **CHANGE:** `docs/deployment/postgresql.md` states that no entity or column may leave the model. `test/integration/retainedTables.test.js` compares the whole model with the new `test/integration/deployedSchema.json` (45 tables, 491 columns, equal to the live server). A test title in `catalogueSeed.test.js` no longer names HANA.
- **TEST DECISION:** TEST UPDATED — `test/integration/retainedTables.test.js`; it also proves that it notices a removed table, a removed column and a new column with a reserved name.
- **VALIDATION (after the review fixes):** complete suite with all coverage limits: 454 suites, 5,778 passed, 13 skipped, exit 0 (lines 98.59%, statements 97.22%, branches 85.71%, functions 98.21%). The changed tests take 5 s instead of about 240 s. ESLint, CAP production build and secret scan pass. Unit-only coverage was not measured again: no file under `srv/` changed.
- **NOT VERIFIED:** 555 files in `/opt/sap` and `/tmp` were not readable, and Docker's own storage was not searched; the content of the encrypted backup; the local PostgreSQL database on the Mac.
- **REVIEW (independent, all six findings fixed):** the test missed new columns with a reserved name (`"user"`) and compiled the model 491 times; the new rule was too broad and left out a silent case; this file was incomplete. Older error found on the way: `postgresql.md` called longer texts always safe, but the start stops when a view uses the column (15 of the 45 tables have a view; proven in a throwaway database).
- **ALSO NOTICED:** four old copies of the settings file (`.env.bak-*`) are in `/opt/sap` on the server; their content was not read.
- **OWNER DECIDES:** deleting the five old SQLite files (recommended), the `AIService` rows and the four empty tables (recommended: keep the tables).
- **ROLLBACK:** revert the commit; no data is affected. **ASSUMPTIONS:** none.

### 2026-12-28 13:26 IST — SQLite and schema clean-up; schema upgrade repaired — PARTIAL (committed on `stable`, not deployed)

- **CORRECTION of the 13:20 entry (`3786e2b4`, on `stable`, not pushed):** removing the entity `DeliveryWithoutRefTypes` from the model was wrong. Its table exists on the server and CAP refuses to drop a table. Proven in a throwaway PostgreSQL database with the server's version `36af3cbc`: `3786e2b4` starts only as "newer schema", and a later version with one new table fails at start ("Dropping tables is not supported"). The complete suite did not show it, because it starts with new databases.
- **FIX:** the entity is back in `srv/le/outbound-delivery/service.cds` with `@cds.api.ignore`: the table stays in the schema, and the API answers 404. Its handler and SAP call stay removed. `$metadata` still names the entity. The same upgrade test now passes, also with a new table.
- **SQLITE AUDIT (read-only):** no SQLite file in the repository folder, no SQLite package, setting or code; the app uses PostgreSQL only. The bundled `@sap/cds-dk` brings its own `@cap-js/sqlite`, which the app does not use.
- **CHANGE:** `.gitignore` has two patterns instead of eight (`*.sqlite*`, `*.db`) and still ignores all old names; `docs/deployment/docker.md` no longer describes `db-*.sqlite` backups, because none is left.
- **SERVER (read-only, nothing changed):** `/opt/sap/db.sqlite` (2026-12-09, with `-shm` and an empty `-wal`) is a leftover: not mounted, not in `.env` or cron, no open handle seen. Its integrity check is `ok`; every key of its six filled tables is also in PostgreSQL (the values were not compared). PostgreSQL: no orphaned roles, rights or scopes, no duplicates, no invalid index, no checksum failure.
- **OWNER DECIDES:** delete the three `db.sqlite*` files on the server; delete the 12 rows of the right `AIService` (one resource, one right, nine role rights, one link) and the later `sdCheckAvailability` rows; drop four empty unused tables (three AI tables, `DeliveryWithoutRefTypes`), which needs a small migration because CAP cannot drop them.
- **TEST DECISION:** TEST ADDED — `test/integration/retainedTables.test.js`: the four unused tables stay in the schema and the unused entity is not served.
- **VALIDATION:** complete suite with all coverage limits: 454 suites, 5,776 passed, 13 skipped, exit 0 (lines 98.59%, statements 97.22%, branches 85.71%, functions 98.21%). Unit only: lines 98.08%, statements 96.43%, branches 84.52%, functions 95.22%. ESLint, CAP production build and secret scan pass. Every column of the app's own tables is named in the code; every table has a use there except the four unused ones.
- **NOT VERIFIED:** the browser suites and the image build (CI), the start on the server's database, and the content of the encrypted backup of 2026-12-28 13:18 (only its owner can decrypt it).
- **ROLLBACK:** revert the commit; no data is affected. **ASSUMPTIONS:** none.

### 2026-12-28 13:20 IST — `checkATP` and `DeliveryWithoutRefTypes` removed — PARTIAL (local, not committed, not deployed)

- **WHY:** no screen and no other app code called them (owner's decision, 2026-12-28). `checkATP` sent a POST to SAP `LORD_ODATA_ORDER_SRV/CheckATP`, whose effect on the order was never verified. `runIntegrationDiagnostics` stays.
- **CHANGE:** the action and the entity are gone from `srv/sd/sales-order/service.cds` and `srv/le/outbound-delivery/service.cds`, with their handlers, adapter methods and SAP calls. Also gone: the right `sdCheckAvailability` (`srv/auth/permissions.json`, four seed files) and the option `"ui": false` (`srv/auth/permissions.js`), which only this right used. `docs/architecture/sign-in-and-roles.md` and `docs/e2e-coverage-matrix.md` are updated.
- **SECURITY BASELINE:** the checksums of `srv/auth/permissions.json` and `srv/auth/permissions.js` in `permissionsMatchCds.test.js` are updated on purpose. No role gains a right.
- **DATABASE:** nothing is deleted. The rows of `sdCheckAvailability` stay in the server database without effect, like the row `AIService` after the AI removal; deleting them needs the owner's written approval.
- **TEST DECISION:** TEST UPDATED — tests of the removed code are removed; `permissionsMatchCds.test.js` proves that CDS model, rights file and seeds agree.
- **VALIDATION:** `cds compile srv/` exit 0; ESLint, secret scan and the CAP production build pass. Complete suite with all coverage limits: 453 suites, 5,774 passed, 13 skipped, exit 0 (lines 98.59%, statements 97.22%, branches 85.71%, functions 98.21%); seven tests fewer, all of the removed code. Unit only: 401 suites, 5,156 passed, lines 98.08%, statements 96.43%, branches 84.52%, functions 95.22%. The cds-mcp server could not compile the model, so the project files were used.
- **NOT VERIFIED:** the browser suites and the image build (CI of the pull request), the start on the server's database, and whether a program outside this repository called them: the server log of 2026-12-28 from 12:26 names neither. No call to SAP was made.
- **ROLLBACK:** revert the commit; no data is affected.
- **ASSUMPTIONS:** none. **NEXT:** the owner decides on commit and push.

### 2026-12-28 13:03 IST — Code scanning alert 19 closed — PASS (in `main`, `aa645e5d`)

- **CHANGE:** pull request 125 merged into `development` (`2bd531f8`), pull request 126 into `main` (`aa645e5d`); `stable` brought up to date with both (`57f87e4e`, no file changed). This completes the entry of 12:49 below.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/frontend/namesForScreenReaders.test.js`; CI on both pull requests and on `main` passed.
- **VERIFIED (read-only, GitHub):** alert 19 is `fixed` since 2026-12-28 13:01 IST; 0 open code scanning alerts.
- **DEPLOYMENT:** none; the job "Deploy to sapserver" was skipped, because no runtime file changed. The backup before a deployment (entry of 12:37) is therefore still not tried.
- **ASSUMPTIONS:** none. **NEXT:** none for this alert.

### 2026-12-28 12:49 IST — Code scanning alert 19: comments in a test's XML reader — PARTIAL (committed on `stable`, not in `main`)

- **WHY:** CodeQL reports `js/incomplete-multi-character-sanitization` (high) in `test/unit/frontend/namesForScreenReaders.test.js:23`: comments were removed in one pass, so a `<!--` could remain. Not exploitable: the test reads only the views and fragments of this repository and its own fixed strings.
- **CHANGE:** `parse` in that file matches comments together with the elements and skips them, as `test/a11y/fioriAccessibility.test.js` does. No application code changed.
- **TEST DECISION:** TEST UPDATED — `test/unit/frontend/namesForScreenReaders.test.js`: an element inside a comment is ignored, the element after it is still checked.
- **CHECKED BEFORE THE CHANGE:** old and new reading give the same 6,466 tags in all 64 views and fragments, 23 of them with comments.
- **VALIDATION:** the changed suite passes (97 tests); complete suite with the coverage thresholds: 453 suites, 5,781 passed, 13 skipped; ESLint, secret scan and `git diff --check` pass. Unit-only coverage: lines 98.08%, statements 96.44%, functions 95.19%, branches 84.47% (the last three are below 98%).
- **NOT VERIFIED:** CodeQL on the change.
- **ASSUMPTIONS:** none. **NEXT:** goes to `main` with the next release; then check on GitHub that the alert is closed.

### 2026-12-28 12:37 IST — Every deployment makes a backup first — PARTIAL (committed on `stable`, not used by a deployment yet)

- **WHY:** the backup before a deployment depended on a person; the deployment of 2026-12-28 12:26 ran without a new one.
- **CHANGE:** `tools/docker/deploy-sapserver.sh` runs `backup.sh` of the deployed version before it changes anything. When the backup fails, it stops with "backup failed; nothing was deployed"; the running app, the code and the images stay as they are. `docs/deployment/docker.md` and the description of the manual start in `.github/workflows/ci.yml` say so.
- **TEST DECISION:** TEST ADDED — `test/unit/tools/deploySapserver.test.js`: the backup runs on the old version before any Docker call; a failed backup deploys nothing. Both tests fail without the new step.
- **VERIFIED ON THE SERVER (read-only):** the GitHub runner works as `cis`, the account that owns `/opt/sap/backups` and makes the nightly backup.
- **VALIDATION:** `test/unit/tools` 33 suites, 368 passed; ESLint on `tools` and `test/unit/tools` and the secret scan pass; complete suite in three parts: 453 suites, 5,781 passed, 13 skipped (two more than before: the new tests).
- **NOT VERIFIED:** a real deployment with it. This change alone starts none, because the script is not a runtime file.
- **RISK:** while the backup cannot run (for example the database is down or the disk is full), GitHub cannot deploy; then follow the manual update steps in `docs/deployment/docker.md`.
- **ASSUMPTIONS:** none. **NEXT:** goes to `main` with the next release; check the new backup files after that deployment.

### 2026-12-28 12:33 IST — Five declared development packages deployed — PASS

- **CHANGE:** pull request 121 merged into `development` (`15a63a4e`), pull request 122 into `main` (`8d740164`); the owner approved the deployment. No app code, database, configuration or `.env` change.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — CI on both pull requests and on `main` passed.
- **VERIFIED (read-only):** the server runs `8d740164`; backend started 12:26:25, healthy, no restarts, 0 errors in the log. First full SAP role sync on it at 12:32:34: status `ok`, 283 users, 329 capabilities, 0 users revoked, 12.9 s, the same result as before.
- **NOT DONE:** no server backup right before this deployment; the newest is from 11:57.
- **NOT VERIFIED:** a sign-in and the screens on the new version.
- **ASSUMPTIONS:** none. **NEXT:** check the expiry email on 2026-12-29 after 10:00.

### 2026-12-28 12:12 IST — Correction: `axios` is not declared after all — PASS (committed on `stable`, not deployed)

- **ERROR:** the entry of 12:04 below says PASS, but CI of pull request 121 failed (`capEnforcementLive.test.js`, "enforces DB rights inside OData $batch"). Only the tests that load the six packages had been run, not the complete suite.
- **ROOT CAUSE:** `@cap-js/cds-test` (`lib/xaxios.js`) reads our `package.json`. If `axios` is listed there, every `cds.test` suite uses real `axios` instead of the built-in client. Real `axios` asks for JSON, so the `$batch` answer has another format. The app is not affected.
- **CHANGE:** `axios` is removed from `devDependencies`; its only direct use, `test/integration/integrationDiagnosticsEndpoint.test.js`, uses Node's `fetch`. The other five packages stay declared. Do not add `axios` to `package.json` without adapting the `cds.test` suites.
- **TEST DECISION:** TEST UPDATED — `test/integration/integrationDiagnosticsEndpoint.test.js`; the failing test itself is unchanged.
- **VALIDATION:** complete suite in three parts: 452 suites, 5,779 passed, 13 skipped, the same numbers as before the package change; ESLint passes; `npm ci --dry-run` exit 0; no installed package changed its version. Not verified: CI on the corrected commit.
- **ASSUMPTIONS:** none. **NEXT:** pull request 121 into `development` once its CI is green.

### 2026-12-28 12:04 IST — Six packages that tests and tools use are declared — PASS (committed on `stable`, not deployed)

- **WHY:** `axios`, `pg`, `yaml`, `istanbul-lib-coverage`, `istanbul-lib-report` and `istanbul-reports` were installed only because other packages need them. An update that drops one would break tests or CI.
- **CHANGE:** added to `devDependencies` in `package.json` and `package-lock.json`, in the installed versions. The outdated `shortcut:` comment about `yaml` in `test/unit/tools/e2eRunner.test.js` is removed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools` (`checkCoverage`, `deployScope`, `dockerConfig`, `e2eRunner`), `test/postgres/queryQueue.test.js` and `test/integration/integrationDiagnosticsEndpoint.test.js` load these packages.
- **VALIDATION:** `test/unit/tools` 32 suites, 366 passed; the other two suites 11 passed; ESLint on `tools` and `test/unit/tools` and the dependency scan pass (0 findings); `npm ci --dry-run` exit 0. No installed package changed its version; the list of 369 production packages is identical before and after.
- **ERROR ON THE WAY:** npm first raised `axios` to 1.23.0, which production uses too through the SAP Cloud SDK; the lockfile was restored and 1.22.0 kept.
- **NOT VERIFIED:** complete suite and image build (CI of the next pull request).
- **ASSUMPTIONS:** none. **NEXT:** goes into `development` and `main` with the next release.

### 2026-12-28 12:02 IST — Removal of the four test-only functions deployed — PASS

- **CHANGE:** pull request 119 merged into `development` (`fac41fac`), pull request 120 into `main` (`3be163a4`). The owner made a server backup at 11:57 (`db-2026-12-28-1157.dump.age`, `config-2026-12-28-1157.tgz.age`) and approved the deployment. No database, configuration or `.env` change.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — CI on both pull requests and on `main` passed, including the browser suites and the image build.
- **VERIFIED (read-only):** the server runs `3be163a4`; backend started 11:59:56, healthy, no restarts, 0 errors in the log. First full SAP role sync on the new version at 12:02:07: status `ok`, 283 users, 329 capabilities, 0 users revoked, 13.5 s; the last full sync on the old version (11:57:01) read the same numbers in 12.9 s.
- **NOT VERIFIED:** a sign-in and the screens on the new version; a test restore of the 11:57 backup.
- **ROLLBACK:** revert the merge on `main` and deploy again; no data is affected.
- **ASSUMPTIONS:** none. **NEXT:** check the expiry email on 2026-12-29 after 10:00.

### 2026-12-28 11:49 IST — Four functions that only tests used are removed — PASS (committed on `stable`, not deployed)

- **WHY:** Open point of the clean-up: `syncSapRolesToUserRoles`, `syncSapScopesToUserScopes` (`srv/authorization/userRoleSync.js`), `getServiceEntitlement` and `findODataServiceByPath` (`srv/integration/s4hana/sapServiceRegistry.js`) had no caller in the app.
- **CHANGE:** the four functions are deleted. The app's behaviour is unchanged: `syncAllSapUsersAndRoles` and `reconcileSapRolesAtSignIn` keep using the same inner code.
- **TEST DECISION:** TEST UPDATED — the rules those tests protected are now checked through the live functions: a manual role revocation survives the next sync, SAP removals revoke roles and scopes, sign-in never keeps `Admin` from SAP, a failed audit rolls the grant back, the full sync waits for another writer. A test of `APP_DEFAULT_ROLES` that checked nothing is replaced by a real one.
- **VALIDATION:** complete suite with all coverage limits: 452 suites, 5,779 passed, 13 skipped, exit 0 (lines 98.59%, statements 97.22%, branches 85.65%, functions 98.17%). Unit only: 400 suites, 5,161 passed, lines 98.08%, statements 96.44%, branches 84.47%, functions 95.19%. ESLint and CAP production build pass. Both security rules (manual revocation, no `Admin` from SAP) were broken on purpose; the new tests failed as they should, and the file was restored.
- **ERROR ON THE WAY:** the first run of the new PostgreSQL test failed because of a wrong import in the test; corrected, 20 of 20 pass.
- **NOT VERIFIED:** browser suites and image build (CI of the pull request); no run against SAP.
- **FINDING, NOT CHANGED:** `CAP_SERVICE_ENTITLEMENTS` in `sapServiceRegistry.js` is now read only by tests; the contract test compares it with what the adapters really call.
- **ASSUMPTIONS:** none. **NEXT:** pull request into `development`.

### 2026-12-28 11:41 IST — Unencrypted old database and backups deleted, one backup copied off the server — PASS (server and owner's Mac, no code change)

- **WHY:** `/opt/sap/data/db.sqlite` (2026-12-17, before PostgreSQL) was still on the server, unencrypted. The owner's Mac held three unencrypted backup files of 2026-12-01, one of them with the server's `.env` and TLS key.
- **CHANGE (each deletion approved by the owner):** deleted `/opt/sap/data/db.sqlite` on the server, and `config-2026-12-01-1137.tgz`, `db-2026-12-01-1137.sqlite` and `db.sqlite.2026-12-01-1134` in `~/sap-backups` on the Mac. Copied `db-2026-12-28-1044.dump.age` and `config-2026-12-28-1044.tgz.age` to that folder; checksums equal the server's.
- **CHECK BEFORE DELETING (read-only):** no container mounts the file and no process had it open. The keys of 19 tables were compared: every record exists in PostgreSQL. Three tables with one status row each were not compared.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — no code changed; `test/unit/tools/docsIndex`, `repoHygiene`.
- **VALIDATION:** after the deletion the app is ready, all three containers run, and the role sync of 11:41 is `ok`.
- **ROLLBACK:** none; the deletions are final. The data is in PostgreSQL and its nightly encrypted backup.
- **NOT VERIFIED:** where the private key for the backups is kept; the copied files were not decrypted.
- **NEXT:** IT copies `/opt/sap/backups` off the server every day (H5/N5 stay open; the copy on the Mac is made once only); the owner confirms the private key is safe outside the server and turns on FileVault on the Mac.

### 2026-12-28 11:28 IST — Correction: 45 users hold `SAP_ALL`, not 31 — PASS (documentation)

- **CORRECTION:** earlier entries of 2026-12-28 name 31 users. That is only the number with the app's warning, which the sync sets for active personal users alone (`srv/authorization/userRoleSync.js`, blocked users are skipped). The profiles stored by the last sync show 45: 31 active and 7 locked personal users (type A), 5 of type B and 2 of type S. The SAP connection user is one of the type B users.
- **DECISION SCOPE:** the owner's decision to accept `SAP_ALL` covers the 31 active personal users. The other 14 are open again under Next Steps.
- **CHANGE:** this entry and the Next Steps line. Nothing changed in the app, on the server or in SAP.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/docsIndex`, `repoHygiene`.
- **VALIDATION:** counted read-only in the application database on the server, 2026-12-28.
- **NEXT:** the owner decides on the 7 locked users; SAP Basis explains the 6 technical users and handles H4.

### 2026-12-28 11:27 IST — Password validity on the server set to SAP's 60 days — PASS (server setting, no code change)

- **WHY:** The app assumed 90 days, because `SAP_PASSWORD_EXPIRATION_DAYS` was not set. SAP uses 60 (`login/password_expiration_time`, read with `SPFL_PARAMETER_GET_VALUE`, READ-ONLY; no user has a security policy of their own). Expiry dates were 30 days late, and the warning came after the password had already expired.
- **CHANGE (approved by the owner):** `SAP_PASSWORD_EXPIRATION_DAYS=60` and one comment line added to `/opt/sap/.env`; only the backend container recreated, with the same image (`fc874f2d`).
- **BACKUP / ROLLBACK:** copy `/opt/sap/.env.bak-20261228-1124` (mode 600). To undo: remove the line, then `docker compose up -d --no-build --no-deps backend` in `/opt/sap`.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — no code changed; the unit tests of `UserPasswordExpiryUtil` cover the calculation.
- **VALIDATION (read-only):** container healthy 11:25:06 after a restart at 11:24:47; the app's own calculation now gives 173 expired, 15 expiring soon and 35 valid of 223 active dialog users (before: 162, 5, 56). Start page answers 200 through the proxy; first full role sync after the restart (11:27:01) `ok`, 283 users, 13.3 s; no warning in the log.
- **NOT VERIFIED:** the daily email with the new number (next run 2026-12-29 10:00) and the password expiry page in the browser.
- **NEXT:** if SAP Basis changes `login/password_expiration_time`, change this setting too: the app does not read it from SAP.

### 2026-12-28 11:17 IST — 31 users with `SAP_ALL`: accepted by the owner — PASS (decision recorded)

- **DECISION (owner):** the organization gave these rights on purpose; no review is needed.
- **CHANGE:** the open point under "After the server check" in Next Steps is closed. Nothing changed in the app or in SAP.
- **REMAINING RISK:** `SAP_ALL` applies in SAP itself, not only in this app, so one stolen password of these users opens all of SAP. The app keeps showing its warning for them.
- **STILL OPEN:** H4, `SAP_ALL` of the SAP connection user (`S4_USERNAME`), is a separate point and is not covered by this decision.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/docsIndex`, `repoHygiene`.
- **NEXT:** nothing for these users; H4 waits for SAP Basis.

### 2026-12-28 11:11 IST — Missing settings documented in the example files — PASS (documentation, committed on `stable`)

- **WHY:** The code reads settings that no template named. The owner asked to document them.
- **CHANGE:** `.env.example` and `.env.docker.example` have a new "Optional settings" part: SAP timeouts, call limits and connection pool, role sync, password expiry, SAP logs, customer return route, notification fields, sign-in diagnostics. All lines are commented out and show the default read from the code. `.env.docker.example` also gets the mail, lock monitor, drawing and label settings that only `.env.example` had, with the same values. Four development-only settings are in `.env.example` alone.
- **LEFT OUT ON PURPOSE:** `JEST_WORKER_ID` and `ALLOW_LIVE_SAP_TOOLS` (set by tests and tools), `S4_USER` (fallback name outside production), `S4_SYSTEM_LABEL` (only read when the SAP configuration cannot be read).
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/dockerConfig.test.js`, `scanSecrets.test.js`.
- **VALIDATION:** a script compared both files with every `env.` read in `srv/` and `server.js`: only the settings above are missing, none is listed twice, none is unknown to the code. `test/unit/tools` 32 suites, 366 passed; secret scan and `git diff --check` clean.
- **NOT VERIFIED:** the settings were not switched on one by one; the texts come from reading the code.
- **ASSUMPTIONS:** none. **BLOCKED:** nothing. No code, `.env` file or server was changed.
- **NEXT:** goes to `development` and `main` with the next release, which needs the owner's approval.

### 2026-12-28 11:08 IST — One SAP connection per role sync: deployed and checked on the server — PASS (`fc874f2d`, PR 115 and 116)

- **WHY:** The owner approved the merges and the deployment.
- **CHANGE:** none in code; this entry and the status lines only.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — CI passed on both pull requests and on `main`.
- **VALIDATION (read-only):** backend restarted 11:05:44 and is healthy. The first full role sync on the new version (11:07:54) took 13.6 s; the three before took 37.5 to 39.8 s. Same result: status `ok`, 283 users, 329 capabilities, no role or scope changed, 31 users flagged with `SAP_ALL`. No warning or timeout in the log.
- **NOT VERIFIED:** the number of connections on the server was not counted (293 against 1 was measured from the development Mac); behaviour in a real network drop (unit test only). No new backup was made before this deployment; the newest is from 10:44 the same day.
- **ROLLBACK:** revert PR 116 and deploy again; no data affected.
- **NEXT:** see "After the server check" under Next Steps.

### 2026-12-28 10:55 IST — Role sync reads SAP over one connection — PARTIAL (committed on `stable`, not deployed)

- **WHY:** The owner decided it. A full role sync opened a new SAP connection for each table read, 234 to 293 per run, every six minutes.
- **CHANGE:** `RfcClient.withSharedConnection` (new) sends all calls of a READ-ONLY job over one connection, one after the other. A failed or timed-out call gives the connection up; the existing retry then uses a new one. `SapAuthorizationReader.withSharedConnection` and `sapSyncScheduler.js` use it for the whole sync. A connection that SAP closed in between (`RFC_CLOSED`) counts as a temporary error and is retried. Writes, sign-in and the lock check are unchanged.
- **SAP CONTRACT:** unchanged: `RFC_READ_TABLE` on the same tables and fields, as the SAP connection user, with the same timeout and retries.
- **TEST DECISION:** TEST ADDED (`test/unit/rfcClientSharedConnection.test.js`, one case in `sapSyncSchedulerGuards.test.js`).
- **VALIDATION:** unit 400 suites, 5,161 passed, 13 skipped; unit-only line coverage 98.08%; integration, accessibility and smoke 45 suites, 581 passed; ESLint (`srv`, `test/unit`), secret scan, `git diff --check` and CAP production build pass. READ-ONLY comparison with SAP from the development Mac through the sync's reader: 1 connection and 12.3 s instead of 293 connections and 39.8 s; users (283), roles (904), authorizations and scopes identical.
- **NOT VERIFIED:** the sync on the server with this change; behaviour in a real network drop (unit test only); browser suites and image build.
- **ROLLBACK:** `git revert`; no data or setting affected.
- **NEXT:** the owner approved commit and push; pull requests and deployment need a separate approval; then check one full sync on the server.

### 2026-12-28 10:51 IST — SAP connection fixes deployed and checked on the server — PARTIAL (`5ee58703`, PR 112, 113 and 114)

- **WHY:** The owner approved the merges and the deployment of the two fixes from the server check of 2026-12-26.
- **CHANGE:** none in code; this entry and the status lines only. Backup before the deployment: `db-2026-12-28-1044.dump.age` and `config-2026-12-28-1044.tgz.age`.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — CI passed on every pull request and on `main`.
- **VALIDATION (read-only):** backend restarted 10:46:30 and is healthy. The first full role sync on the new version (10:50:39) read 283 users with status `ok`, without a `UST04` warning, and changed no role or scope. 31 users now carry the `SAP_ALL` warning, so the `UST04-PROFILE` fix works with SAP. No connection timeout since the restart.
- **NOT VERIFIED:** the closing of late connections on the server (it needs a network drop; proven by unit test only); no screen was opened with SAP.
- **ROLLBACK:** revert PR 114 and deploy again; no data affected.
- **NEXT:** the SAP security team reviews the 31 users with the profile `SAP_ALL`; the network team looks for the cause of the packet loss of 2026-12-26; decide on one connection per role sync instead of about 234.

### 2026-12-26 17:23 IST — Server check: network loss to SAP, late RFC connections, wrong UST04 field — PARTIAL (committed on `chore/repo-cleanup`, not deployed)

- **WHY:** The owner asked to fix the issues on sapserver. The inspection was read-only; nothing on the server was changed.
- **DEPLOYED STATE:** the server runs `b172cfea` (PR 109, 110, 111), so the final clean-up is deployed since 2026-12-26 16:10. The app and the database are healthy, `ROLE_MAP_PATH` is not in `.env`, and the nightly backups work.
- **ROOT CAUSE 1, not in the app:** the network between sapserver and the SAP host drops out for one to several minutes at a time. Measured 17:21 to 17:22: 90% packet loss to the SAP host, on the gateway, dispatcher and web port alike, with 0% loss to the local router and to the internet. At 17:22:30 it recovered by itself. During such a window the lock check and the role sync fail with `connection open timed out after 30000ms` (22 times in two hours); they keep the last verified data and try again.
- **FIX 2:** `RfcClient.js`: without the pool, a connection that opened after the 30 s limit was never closed. It is closed now.
- **FIX 3:** `SapAuthorizationReader.js` read `UST04-PROFN`; the field is `PROFILE` (field list read from SAP, READ-ONLY, no rows). The read failed at every sync (AD 718), so holders of `SAP_ALL` were never flagged. Profiles still decide no role.
- **TEST DECISION:** TEST ADDED (`rfcClientTimeout.test.js`, failed before the fix) and TEST UPDATED (`sapAuthorizationReaderEdges.test.js`).
- **VALIDATION:** unit 399 suites, 5,150 passed, 13 skipped; integration, accessibility and smoke 45 of 45 suites; unit-only line coverage 98.08% (gate: above 98%); CAP production build, ESLint, secret scan and `git diff --check` pass. Not run again: UI5 build (no UI change), image build, browser suites.
- **FOLLOW-UP (2026-12-28 10:30 IST, read-only):** no connection timeout on the server since the evening of 2026-12-26; the server still runs `b172cfea`.
- **OPEN, not fixed:** one role sync opens about 234 SAP connections in 30 seconds, one per table read. SAP answered normally during that burst (at most 67 ms), so it does not cause the outages.
- **NOT VERIFIED:** both fixes against SAP; the cause of the packet loss.
- **ROLLBACK:** `git revert`; no data affected.
- **NEXT:** the owner approved commit and push; pull requests and deployment need a separate approval; the network team checks the link between the router of sapserver and the SAP host.

### 2026-12-26 16:08 IST — GitHub CI run by hand on the final clean-up — PASS for CI (commit `5c8021da`, pushed to `chore/repo-cleanup`; not deployed, not tried with SAP)

- **WHY:** CI starts only for pull requests into `development` or `main` and pushes to `main`, so it had never run on the clean-up. The owner asked for the run.
- **CHANGE:** none in code; this entry and the status lines only.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the CI workflow itself.
- **VALIDATION:** run `51935410469`: all 12 jobs that ran passed (five Jest shards, static checks, coverage and validation, UI5 build, image build with smoke test, SAP-free browser suites). Skipped as intended: SAP validation, full browser suite, deployment. No branch rule requires the renamed UI5 job.
- **NEXT:** a pull request into `stable` needs the owner's approval; check the server's `.env` for `ROLE_MAP_PATH` before a deployment.

### 2026-12-26 15:44 IST — Final clean-up: SAP BTP setup, archives, one-off tools and unused code removed — PARTIAL (committed on `chore/repo-cleanup`, not deployed, not tried with SAP)

- **WHY:** The owner asked to delete everything obsolete, duplicate or misleading. Owner's answers: delete the BTP setup, delete everything historical, keep five server functions without a screen, delete four local output folders.
- **REMOVED, SAP BTP:** `mta.yaml`, `mta/`, `xs-security.json`, both app routers, `docker/cap/`, `compose.yaml`, `compose.sap-dev.yaml`, `config/connectivity/`, `config/destinations/`, their tools, tests, documents, npm scripts and CI steps; XSUAA sign-in, Destination service lookups, the Cloud Foundry instance checks and the `cap-local` role in the code.
- **REMOVED, other code:** the policy mode switch (screen, action, rights) because it had no effect; `createPMNotification` (duplicate of `createNotification`); nine value helps without a caller; unused functions in `srv/auth/`, the drawing adapter and the role comparison.
- **REMOVED, documents and tools:** `docs/archive/`, `docs/evidence/`, `docs/audits/`, `docs/wm-discovery/`, most of `docs/abap/`, old plans and reports, finished `egm-reviews/`, `tools/archive/` and one-off tools; the finished SAPSERVER checklist (its way back named a commit from before PostgreSQL); the plan for Incoterms on orders (blocked, named settings that do not exist).
- **BEHAVIOUR CHANGES:** (1) `NODE_ENV=production` without `CDS_ENV=selfhosted` refuses to start; `docker-compose.yml` sets both. (2) `ROLE_MAP_PATH` is not read any more, only `APP_ROLE_MAP_FILE`. (3) The login screen never accepts `LOCAL_DEV_PASSWORD`. (4) An open approval request to change the policy mode can only be rejected. (5) `docker-compose.dev.yml` passes `ENABLE_DEV_TOKEN_ISSUER` and `LOCAL_AUTH_SECRET` on, so sign-in can be switched on there. (6) The audit screen has no "shadow" filter; old entries stay under "all".
- **MOVED OR NEW:** `docs/deployment/sap-connection-user-role.md`, `docs/runbooks/unresolved-sap-writes.md`, `docs/decisions/ADR-0008-sap-write-attempts.md` (new file); ADR-0005 rewritten for self-hosted production only.
- **DATA:** no table, row, credential or `.env` file was touched. Database tables that only old features used stay.
- **TEST DECISION:** TEST UPDATED (tests of removed features deleted, the others adapted) and TEST ADDED (`test/unit/wm/packingInstructionReplay.test.js`, more cases in `scopeAndPolicyValidator.test.js`). Unit line coverage had dropped to 97.99%; the new tests bring it back above 98%. The digests of the frozen security files in `permissionsMatchCds.test.js` are new: before the commit the sign-in, startup and authorization diff was read again: no role, right or route changed; the role registry lost only its BTP names and the deleted `createPMNotification` action.
- **VALIDATION:** Unit 399 suites, 5,149 passed, 13 skipped. Integration, accessibility and smoke 45 suites, 581 passed. PostgreSQL 7 suites, 38 passed. Performance 3 passed. SAP-free browser suites 10 of 10. Unit-only coverage: lines 98.07%, statements 96.44%, branches 84.52%, functions 95.18%; merged: lines 98.57%, all thresholds pass. ESLint, UI5 linter, UI5 build, CAP production build, secret scan and `git diff --check` pass. The production image builds and passes all 12 checks of `tools/docker/smoke-selfhosted.sh`; after that only documents, comments, templates, tests, the audit filter and the development Compose file changed. There is no type check: the project has no TypeScript. In one browser run the runner did not end after all suites had passed and was stopped by hand; a later run ended normally. Cause unknown.
- **REVIEW:** two independent reviewers with fresh context: no blocker. Their findings in documents, comments and tests are fixed, except the points under Next Steps.
- **NOT VERIFIED:** SAP, the server, CI on GitHub, the development Compose stack in operation, the image with the RFC library.
- **ROLLBACK:** `git revert` of this commit brings every tracked file back. `mta_archives/`, `dev_rfc.log`, `test-results/` and `coverage/` were not in Git and are gone.
- **NEXT:** see Next Steps.

### 2026-12-26 15:08 IST — `express` declared as a dependency — PARTIAL (committed on `chore/repo-cleanup`)

- **WHY:** `server.js` and `srv/common/readOnlyBatch.js` need `express`, but it came only through `@sap/cds`. An upgrade there could have removed it. The owner chose this ("Declare express").
- **CHANGE:** `"express": "^5.2.1"` in `package.json` and in the root entry of `package-lock.json`. The installed version stays 5.2.1; no other package changes. `npm install` would have raised it to 5.3.0, so the line was added by hand.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/integration/health.test.js` and the integration tests that start the server.
- **VALIDATION:** `npm run test:coverage` exit 0, 463 suites, 5,931 passed, 13 skipped; `validate:mta`, CAP production build and secret scan pass. `npm ci --dry-run` passes with Node 22 (npm 10) and the repository's `.npmrc`; the production packages are the same 179 as before. No Docker image was built and CI did not run.
- **ROLLBACK:** remove the two lines. No data affected.
- **NEXT:** the owner approved commit and push; a pull request and merge need a separate approval.

### 2026-12-26 15:04 IST — Repository clean-up: unused code, dead SAP count, ignored switch, stale references — PARTIAL (committed on `chore/repo-cleanup`)

- **WHY:** The owner asked for a repository-wide clean-up, and then for a second, independent verification. The second round found leftovers the first one missed.
- **REMOVED, behaviour changes:** the dashboard no longer asks SAP for the reservation count (`UI_RESERVATION_ITM_MNG_V2`). Its tile went away with the goods issue removal (`e5ab2aae`), but the query stayed. The dashboard makes 12 SAP calls, not 13.
- **REMOVED, no caller (UI):** `statusCodeName`, `purchasingOrgDisplay`, `getOrdersDueForDelivery` and `getShippingPoints` of the UI service, `getCustomerReturns`, `getSalesOrders`, `getSalesOrder`, `formatTimestampDate`, `_isTokenExpired`, `_fallbackLoadSession`, `sanitizeLocalStorage`, `getModel` of six services, the stored model of two services, `_readEntitySet` of the invoice service, three unused service variables.
- **REMOVED, no caller (server and tools):** `extractFilterParams`, `sapKeyOpt`, `resolveRightsForRoles`, `updateEvents`, `installCapDbAuthorization` (the server installs the check in `server.js`), `resolveBaseUrl`, four unused constants or exports, the flow `scan-to`, one unused import, `_redact` in `tools/verify-su01-bapi-contracts.js`.
- **REMOVED, settings and files:** `WM_ALLOW_MISMATCHED_TR` (no code read it), `LOCAL_AUTH_REQUIRED` in `compose.yaml`, the CI trigger for the deleted branch `feature01`, a duplicate `LE_SHP_QC_DLVNOREF_SRV.xml` (the copy in `docs/delivery-metadata/` stays), two Postman folders for removed services. `API_MATERIAL_DOCUMENT_SRV.xml` moved to `docs/sap-metadata-reference/`. Four local leftovers, not in Git: two SQLite side files, an empty log, a `.DS_Store`.
- **CORRECTED:** references to removed files, services and scripts in `README.md`, `docs/DOCKER.md`, the release checklist, the rollback runbook, the WM test runbook, the service map, `status-codes.md`, the token storage document and three architecture documents; the order of two comments in `.env.example`.
- **KEPT, owner decides:** see Next Steps. **KEPT, needed:** functions served to other systems, the checks in `sapKey.js` for fields without a caller (they only refuse bad input), test hooks, BTP files (ADR-0005), evidence and history.
- **REVIEW:** two independent reviewers without this session's conclusions. The first found no live caller of a removed function and six smaller points; the second found the dead SAP count, the ignored switch and the stale runbook steps. A third reviewer read the complete final diff: no defect in code, tests or behaviour, six document points. All proven points are fixed or listed in Next Steps.
- **DATA:** no database, table, row or SAP object changed. **ROLLBACK:** `git restore`; no backup needed.
- **TEST DECISION:** TEST UPDATED and TEST ADDED — the exempt services are now written out in `capEnforcer.test.js`; two cases for return items in `customerReturnService.test.js`. Both were tried against deliberately broken code and failed as they should.
- **VALIDATION:** `npm run test:coverage` exit 0, 463 suites, 5,931 passed, 13 skipped. Unit only: 411 suites, 5,309 passed, lines 98.03%, statements 96.36%, functions 95.1%, branches 84.5%. Performance 3 of 3. Browser without SAP: 10 of 10 suites, purchase order screens without page errors. ESLint and UI5 lint no findings; UI5 and CAP production builds, `validate:mta`, secret scan and `git diff --check` pass. After these runs only documents changed and one import in `purchaseOrder.handler.js` was put back; its tests, the document tests, ESLint and the secret scan ran again and pass. `npm test` ran in full after the first round only (464 suites, exit 0); the coverage run holds the same tests except the performance suite, which ran separately.
- **NOT RUN:** SAP calls, screens with real SAP data, deployment, CI. There is no TypeScript, so no type check exists.
- **NEXT:** the owner approved commit and push; a pull request and merge need a separate approval.

### 2026-12-26 14:27 IST — Clean-up after the AI removal: `npm test` exit code, instructions, plans, stale status — PARTIAL (committed on `chore/remove-ai` with this entry, not pushed)

- **WHY:** The owner asked to fix the failing tests and to remove every reference that could mislead an agent, and released `egm-reviews/ai-cleanup/egm_lite_checklist.md` with "exec".
- **CORRECTION to the entry below:** the AI removal is committed, as `fa44bcb6` and `23ad8e14`, not by this agent.
- **FIXED:** `sdHandlersBatch5.test.js` let three requests run on after the test, which gave `npm test` exit code 1; all four invoice counts now fail in the test. `verifyRoleRightsScreens.e2e.js` waits up to 10 s for the auditor notice; before, it looked once.
- **REMOVED:** the skill `sap-ai-integration-privacy`, its three links, its rule in `AGENTS.md` and its row in `skills/README.md`; the plan `egm-reviews/ai-agent-platform/`.
- **CORRECTED:** the Viewer description, five comments, a test title and a test header, two architecture tables, the read-only exception for `askAI` and `chat` in `permissionsMatchCds.test.js`; a "removed" note on four audits and `egm-reviews/README.md`.
- **CLOSED in Current Status and Next Steps, because the feature is gone:** agent platform (Phase 0 and Phase 1, defects D1 to D10), Python sidecar, purchase order agent, AI request limit (A1), masking of names for the AI provider, AI stream stop check, Ask AI status counts, the `MaintenanceUser` grant for `AIService` in F8-B and in the step "CAP + SAP authorization fixes", two deleted files in the apostrophe item, privacy and retention at the AI provider (Phase 2 F-08). The other parts of those items stay open.
- **KEPT ON PURPOSE:** history (`docs/archive/`, old entries, audit texts), the agent tables, the secret-scan patterns, general AI texts in the copied SAP skills.
- **DATA:** no database changed. A database that already has the Viewer text with "AI" keeps it: startup replaces only the oldest shipped text.
- **ROLLBACK:** revert the commit; no schema change, no backup needed.
- **TEST DECISION:** TEST UPDATED — the two tests above and the file digest in `permissionsMatchCds.test.js`.
- **VALIDATION, tests:** `npm test` exit 0, 464 suites, 5,957 passed, 13 skipped. `npm run test:coverage` exit 0, 463 suites, 5,954 passed. Unit only: 411 suites, 5,332 passed, lines 98.03%, statements 96.36%, branches 84.47%, functions 95.12%. Four tests fewer than before: the link checks of the deleted skill.
- **VALIDATION, browser without SAP (installed Chrome):** all SAP-free suites passed. Roles & Rights passed four of four times beside `npm test`; the earlier single failure did not come back, its cause stays unproven.
- **VALIDATION, other:** ESLint 0 errors, 1 older warning; UI5 lint no findings; secret scan passed; `git diff --check` clean. A throwaway database filled by `6475eba2` starts with this version: nine `AIService` grants, 124 role grants, one agent session, 62 tables before and after. The MCP settings of all six agent configurations name the same servers and versions.
- **NOT RUN:** SAP calls, screens with real SAP data, deployment, CI.
- **REVIEW:** an independent reviewer read the complete diff and found no defect in code or tests. It found two open steps that still named the removed feature (the `AIService` grant check and F-08); both are corrected here.
- **NEXT:** the owner approved this commit; push and merge need a separate approval.

### 2026-12-26 14:12 IST — AI feature removed (Ask AI chat, agent and backend) — PARTIAL (branch `chore/remove-ai`, uncommitted, not deployed)

- **WHY:** The owner asked to remove the AI feature and approved the plan ("Approve plan").
- **REMOVED:** `srv/ai/`, `srv/common/aiClient.js`, the `/ai/*` routes in `server.js`, the AI switches in `productionGuard.js`, six `PurchaseOrderAi*.js` files, `AskAIDialog.fragment.xml`, the Ask AI button, its styles and 31 texts per language file, `AIService` in `permissions.json`, `capEnforcer.js` and the seed files, the AI routes of three router files, the AI block of `.env.example`, `openai` and `@sap-ai-sdk/orchestration` (seven packages in the lock file), and the AI-only tests.
- **MOVED:** the Status filter of the purchase order list was in an AI file. It is now in `PurchaseOrderTableFilter.js`, same behaviour.
- **EDITED:** `srv/service.cds`, `docker/proxy/Caddyfile` (no stream setting), CI group list, connectivity and smoke tools, the E2E runner, current documents, the Postman collection, two links in `egm-reviews/egm_lite_checklist.md`. `aiStreamAuth.test.js` is now `uploadDrawingAuth.test.js` and keeps the upload cases.
- **KEPT ON PURPOSE:** `db/ai/agent-session.cds` and its indexes. Without them the app starts, but CAP refuses to drop a table, so the next release with any schema change stops at startup (tried on a throwaway database). The secret-scan patterns for leaked AI keys stay too.
- **DATA:** no row or table changed. The local database holds nine `AIService` role grants, one right, one resource, one link and the module `ai` (read only). They grant nothing now, because the service does not exist. Other databases were not checked.
- **ROLLBACK:** revert the commit. No backup is needed, because the schema does not change.
- **TEST DECISION:** TEST UPDATED — shared tests that used `AIService` as a sample. TEST ADDED — cases in `supplierDrawing.test.js` and `sessionPersistence.test.js`, because the removal took unit line coverage to 97.99%, below the gate.
- **VALIDATION, `npm test`: exit code 1, although all 464 suites passed (5,961 passed, 13 skipped, 0 failed).** `test/unit/sd/sdHandlersBatch5.test.js` fails one of four invoice counts and leaves the other three requests running; Jest then sets exit code 1 in a single-process run. The same happens with the code before this change (`6475eba2`). Not fixed: outside this task.
- **VALIDATION, other suites:** `npm run test:coverage` exit 0, 5,958 passed, 13 skipped. Unit only: 411 suites, 5,336 passed, lines 98.03%, statements 96.36%, branches 84.47%, functions 95.12%.
- **VALIDATION, lint and scan:** ESLint 0 errors, 1 older warning; UI5 lint no findings; secret scan passed; `git diff --check` clean.
- **VALIDATION, database:** a throwaway database filled by the old version starts with the new version; nine `AIService` grants, 124 role grants, one agent session and 62 tables before and after.
- **VALIDATION, browser without SAP (installed Chrome, because the Playwright browser is missing here):** all SAP-free suites passed. Roles & Rights failed once ("expected read-only SecurityAuditor notice strip") while `npm test` and other browser runs used the machine, and passed when repeated; the cause is not proven. The Purchase Order list and create screens open without page errors, the Ask AI button is gone, and the Status filter sends the right filter for `04` and `Deleted`. `/ai/chat/stream`, `/ai/agent/approve` and `/odata/v4/ai` answer 404.
- **NOT RUN:** SAP calls, purchase order list and create with real SAP data, router and Caddy containers, deployment, CI.
- **STALE, not changed because the owner excluded them:** `AGENTS.md` (AI skill line), `skills/README.md`, `skills/bank-integration/`, `skills/sap-ai-integration-privacy/`, `egm-reviews/ai-agent-platform/`, `docs/archive/`. Dated reports in `docs/audits/` also keep their AI text.
- **NEXT:** the owner approves the commit; then rebuild the local `backend` container.

### 2026-12-26 13:58 IST — AI agent Phase 0: off switch added, Python sidecar removed — PARTIAL (local, uncommitted, not deployed)

- **WHY:** The owner approved Phase 0 of the AI agent platform plan ("Start Phase 0").
- **CHANGED, off switch:** `isAIAgentEnabled` in `srv/common/productionGuard.js`; `srv/ai/service.js` answers 503 for turn, approve and reject while it is off; new route `GET /ai/agent/status` in `server.js`; the Agent button shows only when the server has the switch on (`PurchaseOrderAiWidget.js`, `PurchaseOrders.controller.js`, `AskAIDialog.fragment.xml`); `.env.example`.
- **REMOVED:** `agent/` with its local `.venv`, `srv/ai/langgraphClient.js` and its test, the Compose service, three `.env.example` keys, the internal tool route, and the `srv/ai/mmTools.js` change from `8d94ff29`. The `saps4hana-agent` container was stopped and deleted; it had no volumes. The image `saps4hana-mm-agent:latest` is still on the machine.
- **DOCS:** `ARCHITECTURE.md`, `authentication-middleware-ordering.md`, the plan.
- **TEST DECISION:** TEST ADDED — `test/unit/ai/agentHttpContext.test.js`, `test/integration/aiAgentSwitch.test.js`. TEST UPDATED — `mmAgent.test.js`, `productionGuard.test.js`, `purchaseOrdersAskAIDialog.test.js`, `verifyPurchaseOrderAskAI.e2e.js` (it clicked Clear instead of Close while the Agent button was visible).
- **VALIDATION, coverage:** unit only: 420 suites, 5,435 passed, 13 skipped; lines 98.01% (gate above 98%), statements 96.22%, branches 84.26%, functions 95.01%. Full suite: lines 98.62%, statements 97.13%, branches 85.55%, functions 98.15%.
- **VALIDATION, full suite: no single run was green.** Run 1: `goodsReceiptDecommissioned` failed, because it reads every file Git lists and the deleted `langgraphClient.js` is not committed. Run 2, with a temporary Git index holding the deletion: that test passed, and `deployScope` failed, because its own Git commands used the temporary index. Each passes in the other setup (6,068 passed, 1 failed, 13 skipped per run). Run the suite again after the commit.
- **VALIDATION, browser:** the Ask AI suite passed with the switch off and on, on the private server without SAP, with the installed Chrome because the Playwright browser is missing here.
- **VALIDATION, other:** `test/unit/tools` 427/427; ESLint 0 errors, 1 older warning; UI5 lint no findings; secret scan 0 findings, new files included; `git diff --check` clean. The context test fails when the old kind of `mmTools.js` change is put back.
- **NOT RUN:** SAP calls, real AI provider, deployment.
- **NEXT:** the owner approves the commit; then rebuild the local `backend` container.

### 2026-12-26 13:52 IST — Owner decision: agent drafts are saved in the create form — PASS (documentation only)

- **WHY:** The owner answered decision 6 of the AI agent platform plan with "In the create form".
- **CHANGED:** `egm-reviews/ai-agent-platform/concepts_brief.md`: decision recorded, requirements for approval inside the chat removed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene`, `codexInstructionBudget` and `skillLinks` in `test/unit/tools/`.
- **VALIDATION:** the four suites passed, 63/63 tests; `git diff --check` clean.
- **NEXT:** the owner approves Phase 0.

### 2026-12-26 13:51 IST — Independent review of the AI agent platform plan — PARTIAL (plan revised; owner decision and approval open)

- **WHY:** The owner asked to start the review. Seven independent read-only reviewers completed it.
- **CHANGED:** `egm-reviews/ai-agent-platform/concepts_brief.md`, second version, with a review record. No application code changed.
- **CORRECTION to the 13:43 entry:** D1 has two causes, the wrong header name and the wrong place. Renaming the header alone does not fix it.
- **FINDINGS (not fixed):** D7 the credential filter changes the order after validation; D8 the hourly limit counts turns, not provider calls; D9 order lists do not say that more rows exist; D10 rejecting does not check that the row was still open. The Ask AI browser test clicks Clear instead of Close (read, not run).
- **FINDING:** the `srv/ai/mmTools.js` change in `8d94ff29` drops the HTTP response object, which the SAP password prompt needs; remove it with the sidecar.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene`, `codexInstructionBudget` and `skillLinks` in `test/unit/tools/`.
- **TESTED:** throwaway scripts outside the repository, no SAP or database: header delivery, HTTP context, credential filter, `isNotConfirmed` for a failed read-back. Each confirmed the finding.
- **VALIDATION:** the four suites passed, 63/63 tests; `git diff --check` clean.
- **NOT RUN:** full Jest suite, E2E and SAP calls, because no code changed.
- **NEXT:** the owner decides form or chat approval, then approves Phase 0.

### 2026-12-26 13:45 IST — Owner decision: the agent runtime stays Node.js — PASS (documentation only)

- **WHY:** The owner answered decision 1 of the AI agent platform plan with "Keep Node.js".
- **CHANGED:** `egm-reviews/ai-agent-platform/concepts_brief.md` (status, Phase 0, alternatives, decision table). The Python sidecar files are untouched.
- **FINDING:** the sidecar was committed as `8d94ff29` at 2026-12-26 13:43 IST, not by this agent, and `origin/stable` contains it. Entries below that call it uncommitted or not pushed are out of date. It is off by default (`AI_AGENT_RUNTIME=node`).
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex` and `repoHygiene` in `test/unit/tools/`.
- **VALIDATION:** `docsIndex`, `repoHygiene`, `codexInstructionBudget` and `skillLinks`: 63/63 tests passed; `git diff --check` clean.
- **NEXT:** independent review of the plan, then the owner's approval for Phases 0 and 1, including the removal of the sidecar.

### 2026-12-26 13:43 IST — Plan for the AI agent platform — PARTIAL (draft; owner decision and independent review open)

- **WHY:** The owner asked for a plan for a five-layer agent system (LangGraph, sub-agents, vector search, approvals, queues, tracing).
- **CHANGED:** added `egm-reviews/ai-agent-platform/concepts_brief.md`. No application code, configuration or dependency changed.
- **FINDINGS (code read, not fixed):** D1 `srv/ai/mmAgent.js:295` sends `x-idempotency-key`, but `srv/common/transactionAttempt.js:65` reads `idempotency-key`, so agent approvals have no duplicate protection, and the unit test asserts the wrong name; D2 an unconfirmed SAP create is stored as `FAILED`; D3 the approval card does not show the data that is sent; D4 a crash leaves a proposal at `APPROVED`; D5 agent rows hold SAP results and are never deleted (ADR-0002); D6 `get_purchase_order` sends all fields to the AI provider (wider than the decision of 2026-12-17).
- **FINDING:** the proposed `pgvector:pg16` image cannot open the PostgreSQL 18 data of this stack.
- **FINDING:** the 13:01 IST status reports 97.98% unit line coverage, below the 98% gate.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `repoHygiene`, `codexInstructionBudget` and `skillLinks` in `test/unit/tools/`.
- **VALIDATION (`2026-12-26 13:44 IST`):** the four suites passed, 63/63 tests; `npm run scan:secrets` 0 findings (tracked files only; the new document is untracked); `git diff --check` clean.
- **NOT RUN:** full Jest suite, E2E and SAP calls, because no code changed. The defects were found by reading; none was reproduced.
- **NEXT:** owner chooses the runtime; then the independent review.

### 2026-12-26 13:43 IST — Fixed LangGraph sidecar tool bridge (middleware order, `jti` turn context, `req.headers`, JSON decoder) — PARTIAL (committed & pushed on `stable`; final read-only browser check pending password re-entry)

- **WHY:** Live local Docker read-only Ask AI Agent-mode testing (`AI_AGENT_RUNTIME=langgraph`, `NVIDIA_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b`) uncovered four defects in sequence:
  1. `403 HTTPS_REQUIRED` from `sessionCookie.requireHttpsOutsideLocalhost` on container-to-container `http://backend:4004/ai/agent/internal/tool`.
  2. `capEnforcer denied PurchaseOrderService (read) ... IDENTITY_NOT_MAPPED` because `verifyTurnToken` rebuilt a minimal user without `attr`/SAP session.
  3. `A production SAP call without an HTTP request context must explicitly set allowSystemCredentials: true` because `mmTools.js` omitted `http: { req }`.
  4. `Cannot read properties of undefined (reading 'x-sap-request-language')` in `@sap/cds/lib/i18n/locale.js` because `{ ...req, user }` in `srv/ai/service.js` dropped `IncomingMessage.prototype.headers`.
  5. Multi-line `tool_call` JSON from `nemotron-3.5-lightning-30b-a3b` fell through `parse_agent_output` verbatim in `agent/app/graph.py`.
- **CHANGED:** `server.js`, `srv/ai/langgraphClient.js`, `srv/ai/service.js`, `srv/ai/mmTools.js`, `agent/app/graph.py`.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/ai/langgraphClient.test.js`, `test/unit/ai/mmAgent.test.js`, `agent/tests/test_graph.py`.
- **TESTED:**
  - `cd agent && .venv/bin/pytest tests` → `4 passed, 1 warning in 0.35s`.
  - `npx eslint server.js srv/ai/langgraphClient.js srv/ai/service.js srv/ai/mmTools.js` → `No issues found`.
  - `npx jest test/unit/ai/ --runInBand` → `5/5 suites, 50/50 tests PASS`.
  - `npm run scan:secrets` → `0 secrets, credentials, or private keys detected`.
  - `docker compose -f docker-compose.yml --profile agent up -d --build backend agent` → `backend` (`/health/ready` `{"status":"UP"}`) and `agent` (`/health` `{"status":"UP","checkpointer":"memory"}`) healthy.
- **NOT VERIFIED:** Final read-only browser Ask AI Agent-mode turn after the `req.user = user` rebuild (paused at `Enter your SAP password again`); Playwright E2E; live SAP writes (needs explicit written "go").
- **NEXT:** Re-enter SAP password in the browser and verify `"List the 5 most recent purchase orders"` returns 5 PO rows in Agent mode.

### 2026-12-26 13:01 IST — Option B Python LangGraph sidecar: `pytest` and Docker Compose build/health verified locally — PARTIAL (local, uncommitted; browser Agent turn and live SAP writes pending)

- **TESTED:**
  - `agent/.venv` (Python 3.12.16, `/opt/homebrew/bin/python3.12`): `pip install -e ".[dev]"` + `pytest tests` → `4 passed, 1 warning in 0.21s` (`tests/test_graph.py`).
  - `docker compose -f docker-compose.yml --profile agent up -d --build` → `saps4hana-mm-agent:latest` and `saps4hana-fullstack:latest` built and started; `saps4hana-agent` (`Up (healthy)`, `GET http://127.0.0.1:8001/health` → `{"status":"UP","checkpointer":"memory"}`), `saps4hana-backend` (`Up (healthy)`, `GET http://127.0.0.1:4004/health/ready` → `{"status":"UP"}`), `saps4hana-postgres` (`Up (healthy)`).
- **NOT VERIFIED:** Browser read-only Ask AI Agent-mode turn (`POST /v1/turns` → `POST /ai/agent/internal/tool`); Playwright E2E; live SAP write (needs explicit written "go").
- **NEXT:** Verify read-only Ask AI Agent-mode turn in browser on `http://127.0.0.1:4004`; approve commit on `stable` when ready.

### 2026-12-25 17:38 IST — Restricted PM `Plant Materials` search to owner-selected `MTART = ZCON` — PARTIAL (local, uncommitted; live SAP read check on `Plant Materials` pending server restart)

- **WHY:** Owner selected `ZCON` (Consumable Materials, confirmed on order `4000057846` component `8000002437` via live `T134T` / `MARA` read) so `Plant Materials` excludes non-consumable material types (`ZFRT`, `ZSFG`, `ZROH`, etc.). `Order & BOM` scope stays unfiltered by `MTART`.
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js` (added `PM_PLANT_MATERIAL_TYPES = Object.freeze(['ZCON'])`, `_filterAllowedPlantTypes`, updated `_searchPlantMaterials`), `test/unit/pm/maintenanceOrderMaterialSearch.test.js`.
- **TEST DECISION:** TEST UPDATED — `test/unit/pm/maintenanceOrderMaterialSearch.test.js` (verifies `ZCON` kept and `ZFRT` excluded in both query and empty-query `PLANT` searches).
- **TESTED:** `npx jest test/unit/pm/maintenanceOrderMaterialSearch.test.js test/unit/pm/maintenanceOrderSearchIdentity.test.js test/unit/pm/maintenanceOrderAdapterEdgeCases.test.js test/integration/maintenanceOrderService.test.js --runInBand` (4/4 suites, 90/90 tests PASS); `eslint` (No issues found); `git diff --check` (clean).
- **NOT VERIFIED:** Live `Plant Materials` browser check after restart; normal maintenance user PFCG read access to `MARC`/`MARA`/`RESB`/`EQST`/`TPST`/`STPO`.
- **NEXT:** Restart `localhost:4004` (if not auto-reloading) to confirm `Plant Materials` returns only `ZCON` materials for plant `1110`; approve commit.

### 2026-12-25 17:32 IST — Restored missing `scope` / `source` / registry entries from `959c8ed4`; live browser verification PASS — PASS for read-only UI + SAP read scope (local, uncommitted; write E2E not run)

- **ROOT CAUSE OF 400:** Commit `959c8ed4` dropped `source: String(40)` and `scope: String(10)` from `service.cds`, `data.scope` from `service.js`, and `MARC`/`RESB`/`EQST`/`TPST`/`STPO` from `sapServiceRegistry.js` (plus `scope: 'ORDER'` assertions in two tests).
- **CHANGED:** `srv/pm/maintenance-order/service.cds`, `srv/pm/maintenance-order/service.js`, `srv/integration/s4hana/sapServiceRegistry.js`, `test/integration/maintenanceOrderService.test.js`, `test/unit/pm/maintenanceOrderServiceHandlers.test.js`.
- **TEST DECISION:** TEST UPDATED — `test/integration/maintenanceOrderService.test.js` and `test/unit/pm/maintenanceOrderServiceHandlers.test.js`.
- **TESTED:** `npx cds compile srv/pm/maintenance-order/service.cds --to json` (exit 0); `npx jest test/integration/maintenanceOrderService.test.js test/unit/pm/maintenanceOrderServiceHandlers.test.js test/unit/pm/maintenanceOrderMaterialSearch.test.js --runInBand` (3/3 suites, 77/77 tests PASS); `eslint` (No issues found).
- **LIVE BROWSER CHECK (READ-ONLY on `localhost:4004`, order `4000057846`):**
  - `$metadata` exposes `query`, `plant`, `maintenanceOrder`, `scope` on `searchMaterials`.
  - `Order & BOM` (default): `HTTP 200`, returned only `8000002437 | Reducing flange, MSPFA, 40NB x 15NB | Order component`.
  - `Plant Materials`: `HTTP 200`, returned only `Plant 1110` rows (`8000004880`, `8000004879`, `8000004866`, `8000004173`, `8000002917`, ...).
  - 0 console errors/warnings; 0 HTTP >= 400 responses (all 40 XHR/fetch requests returned 200/304).
- **NOT VERIFIED:** Normal maintenance user PFCG read access to `MARC`/`RESB`/`EQST`/`TPST`/`STPO`; `addComponent` live SAP write round trip (needs explicit written "go"); `ui5lint` (not installed in root `package.json`).
- **NEXT:** Owner approval to commit these 5 restored files (plus `WORKSTATUS.md`); optionally decide whether to add a `Z*` `MTART` filter for `Plant Materials`.

### 2026-12-25 17:22 IST — Add Component hybrid material filtering (Option C: Order & BOM first, Plant MARC toggle) — PARTIAL (local, uncommitted; browser E2E and normal-user table auth not yet verified)

- **SAP DISCOVERY (READ-ONLY on order `4000057846`):**
  - `BAPI_ALM_ORDER_GET_DETAIL`: Order `4000057846`, type `ZCAL`, plant/planning plant `1110`, work center `INST`, equipment `10001119`, FL `?0100000000000001042`, no assembly, 1 component (`8000002437`, `Reducing flange, MSPFA, 40NB x 15NB`, `100.000 NOS`, `MT01`, reservation `0000557797/0001`).
  - `RESB` returned that 1 row; `MARA` showed custom material type `ZCON` (Consumable Materials). Standard `ERSA` and `HIBE` returned 0 rows in `MARA`; `T134T` lists 20 custom `Z*` types (`ZCON`, `ZSAT`, `ZENG`, `ZCAP`, `ZSER`, `ZNVM`, etc.).
  - `EQST` had only 1 row across the system (plant `1120`, 0 in `1110`); `TPST` had 0 rows; `STPO` is readable. No `MTART` filter was hardcoded.
- **CHANGED:**
  - `srv/integration/s4hana/sapServiceRegistry.js`: added `MARC`, `RESB`, `EQST`, `TPST`, `STPO` to `MaintenanceOrderService.tables`.
  - `srv/pm/maintenance-order/service.cds` & `service.js`: added `source` to `ValueHelpOption` and optional `scope : String(10)` (`ORDER` | `PLANT`) to `searchMaterials`.
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js`: implemented `_searchOrderLinkedMaterials` (`RESB`, `getDetail` backup, `EQST`/`TPST`→`STPO`), `_searchPlantMaterials` (`MARC` active rows intersected with `MAKT`), `_enrichMaterials`, and `_matnrInWhere` (<=72-char `RFC_READ_TABLE` lines); preserved legacy 1-arg `MAKT` behavior.
  - `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/AddComponentDialog.fragment.xml`, `MaterialValueHelpDialog.fragment.xml`, `controller/MaintenanceOrderDetail.controller.js`, `i18n/i18n.properties`, `i18n/i18n_en.properties`: added `Order & BOM` / `Plant Materials` `SegmentedButton` (default `ORDER`) and `Source` column in the value help dialog.
  - `test/unit/pm/maintenanceOrderMaterialSearch.test.js` (new), `test/integration/maintenanceOrderService.test.js`, `test/unit/pm/maintenanceOrderServiceHandlers.test.js`.
- **TEST DECISION:** TEST ADDED + TEST UPDATED — added `test/unit/pm/maintenanceOrderMaterialSearch.test.js` and updated `test/integration/maintenanceOrderService.test.js` and `test/unit/pm/maintenanceOrderServiceHandlers.test.js`.
- **TESTED:** `npx jest` on 7 PM/i18n suites (7/7 suites, 150/150 tests PASS); `eslint` (No issues found); `npx cds compile srv/pm/maintenance-order/service.cds --to json` (exit 0); `git diff --check` (clean). Live browser check on `localhost:4004` rendered the `Order & BOM` / `Plant Materials` toggle and `Source` column cleanly, but returned `400 Bad Request: Property "scope" does not exist in saps4hana.pm.MaintenanceOrderService.searchMaterials` because the running CAP backend on port 4004 still has the old CDS model loaded.
- **NOT VERIFIED:** Normal maintenance user PFCG read access to `MARC`/`RESB`/`EQST`/`TPST`/`STPO`; live `Order & BOM` and `Plant Materials` rows after restarting the `localhost:4004` backend; `ui5lint` (not installed in root `package.json`).
- **NEXT:** Restart the running CAP backend on `localhost:4004` so it loads the updated `service.cds`, then re-run the read-only browser check on order `4000057846`.

### 2026-12-25 17:16 IST — Add Component material value help passes plant & order context, enforces scope, clears stale items, guards overlapping requests — PARTIAL (local, uncommitted; global MAKT query still pending Option A/B/C & READ-ONLY SAP check)

- **WHY:** `/egm-resolve` on the Add Component investigation for order `4000057846` (approved `goldfish_review_report.md`). Applied all 3 `PROPOSE FIX` items (Issues 2, 5, 6); bypassed all 3 `ESCALATE` items (Issues 1, 3, 4).
- **CHANGED:** `srv/pm/maintenance-order/service.cds`, `srv/pm/maintenance-order/service.js`, `app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js`, `test/integration/maintenanceOrderService.test.js`, `test/unit/pm/maintenanceOrderServiceHandlers.test.js`.
- **TEST DECISION:** TEST UPDATED — `test/integration/maintenanceOrderService.test.js` and `test/unit/pm/maintenanceOrderServiceHandlers.test.js` (pass `plant` & `maintenanceOrder`, verify 403 for out-of-scope plant/order before SAP).
- **TESTED:** `npx jest test/integration/maintenanceOrderService.test.js test/unit/pm/maintenanceOrderServiceHandlers.test.js test/unit/pm/maintenanceOrderSearchIdentity.test.js test/unit/pm/maintenanceOrderAdapterEdgeCases.test.js test/unit/pm/maintenanceOrderDetailController.test.js --runInBand` (5/5 suites, 115/115 tests PASS); `eslint` on changed server/test JS files (0 errors; controller ignored by eslint config); `git diff --check` clean; `npx ui5lint` failed (`ENOTFOUND registry.npmjs.org` — not installed in root `package.json`).
- **NOT VERIFIED:** `MaintenanceOrderAdapter.searchMaterials` still reads global `MAKT` (Issue 1, `ESCALATE`); `sapServiceRegistry.js` table allowlist (Issue 3, `ESCALATE`); tenant `MARA-MTART` codes (Issue 4, `ESCALATE`); live SAP data for order `4000057846`; browser E2E.
- **NEXT:** Owner chooses Option A, B, or C and approves READ-ONLY SAP check on order `4000057846` before modifying `MaintenanceOrderAdapter.js` or `sapServiceRegistry.js`.

### 2026-12-25 16:56 IST — Checklist run: validation of the seven changes below — PARTIAL (local, uncommitted; no live SAP write)

- **SCOPE:** the seven entries below come from `egm-reviews/egm_lite_checklist.md`, which the owner released with "exec".
- **JEST:** full suite with coverage (8 workers) exit 0: 470/470 suites, 6,041 passed, 13 skipped, lines 98.62%. One unused test variable was removed afterwards (that suite and ESLint on the file passed again; the full suite was not repeated).
- **LINT AND BUILD:** `npm run lint` exit 0 (one older warning in `test/unit/sd/customerReturnPrice.test.js:9`); UI5 lint no findings; `cds compile` exit 0; `npm run scan:secrets` 0 findings; `git diff --check` clean.
- **BROWSER:** `runAllE2E.js --sap-free` exit 0, 11/11 suites. The accessibility suite against an isolated server passed: 22 routes, nothing new against the baseline. A look at 12 changed pages: one emphasized button at most, no raw text keys. `verifyActionFailures` was not run, because it needs SAP data; it does not cover operation and component.
- **SAP:** one READ-ONLY check in development (see P2). No SAP write.
- **NOT VERIFIED:** adding an operation or component and packing or unpacking against SAP; how SAP answers a real 500 after saving; a real screen reader.
- **TOOL:** the `ui5-mcp` API reference was not reachable, so UI5 1.136.22 source files, `ui5lint` and the running app were used.
- **ASSUMPTIONS:** SAP sends a class and number with a 500 that has a business reason. If it does not, a refused request is shown as open: one more check for the user, no second booking.
- **NEXT:** independent review of the change (`review`), then the owner's approval to commit.

### 2026-12-25 16:56 IST — 66 unused texts removed from both i18n files — PARTIAL (local, uncommitted)

- **WHY:** they were left over from the earlier maintenance screens. 1,938 keys became 1,872.
- **CHECK:** none of the 66 is used in `app/`, `srv/`, `tools/` or as a text in a test. The 31 keys whose name is built at run time stay.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/frontend/maintenanceTexts.test.js` (every used key exists in both files) and the parity check of both files.
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — Every page has one named main area for screen readers (U4) — PARTIAL (local, uncommitted; no real screen reader)

- **CHANGE:** `landmarkInfo` on the pages of all 27 views. The name is the existing page title, so no new text was needed. The user list inside the dashboard is a named region, not a second main area.
- **CORRECTION TO THE SCAN:** the three object pages already had a main area, but all three were named "Object details". They now carry their own name.
- **EVIDENCE:** read from the running app on all 27 routes. Before: 24 without exactly one named main area. After: 0.
- **NOT CHANGED:** some smaller areas inside the pages still have no name (forms, tab bars). UI5 creates them.
- **TEST DECISION:** TEST UPDATED — `test/unit/frontend/namesForScreenReaders.test.js` (28 new cases).
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — One main button where two were visible together (U8) — PARTIAL (local, uncommitted)

- **CHANGE:** the emphasis is removed from: the lower Create button on the customer return; Create and Print All on handling units; Create on packing instructions; the list Go button on batch stickers and quarantine labels; the three add buttons on the maintenance order; the row buttons and the billing button on orders due; the row Unlock button in the user list. What the buttons do is unchanged.
- **EVIDENCE:** measured in the running app before the change for all pages except orders due and the user list. Those two show the buttons only with data; the decision there comes from the view.
- **FOUND, NOT CHANGED:** on orders due the action column is cut off at 1,440 px width. The purchase order list also shows Go and Create together (`PurchaseOrders.view.xml`). It is not in the approved list.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — UI5 lint and the browser suites; a look only, no behavior.
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — Codes with an apostrophe no longer break a request (U1, rest) — PARTIAL (local, uncommitted)

- **CHANGE:** new `app/fiori-app/webapp/service/ODataText.js`. Twelve files in sales, delivery, purchase order and administration use it for 36 values.
- **TEST DECISION:** TEST UPDATED — `test/unit/frontend/apostropheInSearch.test.js`: ten new cases, one of which fails when any module puts a value between quotes without doubling its apostrophes. Eight module loaders in other suites got the new dependency.
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — Drawing lists without an order read the plants in groups of 50 (P2, rest) — PARTIAL (local, uncommitted)

- **CHANGE:** `MaintenanceOrderAdapter.readPlants` reads number and plants for up to 50 orders per call. `filterRowsByOrderPlantScope` uses it for the drawing list and the audit log; before, each order was one SAP read.
- **RULES:** an order outside the plant limit, unknown to SAP or without any plant is never shown. A group refused with 403 is read order by order. 401 passes unchanged. Any other failure ends with 503 instead of a shorter list.
- **SAP (READ-ONLY, development, 2026-12-25):** a filter with 50 known order numbers returned all 50, each with a plant, in 355 ms.
- **INTEGRATION POINTS:** (1) interface: the maintenance order service already in use; (2) direction: read only; (3) identity: the signed-in user; (4) errors: as above; (5) registry: unchanged.
- **TEST DECISION:** TEST UPDATED — `supplierDrawingAuth.test.js`, `maintenanceOrderAdapter.test.js`, `maintenanceOrderServiceHandlers.test.js`.
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — An SAP error 500 without a reason counts as "result open" — PARTIAL (local, uncommitted; simulated answers only)

- **WHY:** the scan left open whether SAP can answer 500 after it has saved. Until that is proven, the app must not offer a second try with the same key.
- **CHANGE:** `srv/integration/s4hana/S4HttpErrors.js`: a write answered with 500 and no business reason gives `SAP_WRITE_NOT_CONFIRMED`. A 500 with a business reason stays a refusal. The posting block of invoices and the reading of billing types look at the original answer.
- **EFFECT FOR USERS:** after such an error the user checks SAP and opens the form again, also when SAP saved nothing.
- **TEST DECISION:** TEST ADDED — `test/unit/common/unexplainedServerError.test.js`. TEST UPDATED — `s4HttpClient.test.js`, `unansweredSapWrite.test.js`, `unconfirmedSapResult.test.js` (their expectation for a bare 500 changed on purpose).
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:56 IST — Operation, component, pack and unpack cannot be booked twice (S2, rest) — PARTIAL (local, uncommitted; not tried with SAP)

- **CHANGE:** the four actions send an `Idempotency-Key` and use the existing attempt table. A repeat is answered with 409 `REQUEST_ALREADY_SAVED`. New `app/fiori-app/webapp/service/WriteKeys.js` keeps the key and the block per object and action.
- **CORRECTS batch 5:** the block after an open result ended as soon as any dialog on the order was opened. It now ends only after the page was read again and the user confirms.
- **NOT COVERED:** a reload or a second browser tab gets a new key. Release, schedule, technical completion and cost center set a value and are left out.
- **DEVIATION FROM THE CHECKLIST:** no second plant-limited user in the integration test, because a repeat no longer reads or returns SAP data. The existing handler tests cover the plant refusal.
- **DOCS:** runbook section 6.7 and `docs/architecture/ARCHITECTURE.md`.
- **TEST DECISION:** TEST ADDED — `writeKeys.test.js`, `handlingUnitDetailController.test.js`. TEST UPDATED — `duplicateProtectionWmPm.test.js`, `maintenanceOrderDetailController.test.js`, `transactionAttempt.test.js`, `blockSubmitIfNotConfirmed.test.js` (two rows removed, replaced by the new suites).
- **DATABASE:** no change. **ROLLBACK:** revert this change. **COMMIT / PUSH / DEPLOY:** none; each needs the owner's approval.
- **VALIDATION:** see the entry "Checklist run: validation" of the same time.

### 2026-12-25 16:23 IST — Customer returns: the BAPI route takes the sales price from the referenced SAP document — PARTIAL (local, uncommitted; no live create)

- **REASON:** batch 10 of the full skill scan, finding S3 (R1-1). The owner chose "BAPI with SAP price" (decision D-3). This choice is not a "go" for a SAP write.
- **CHANGED:**
  - New `srv/integration/s4hana/sd/customer-return/customerReturnPrice.js`: reads the invoice (`VBRK`, `VBRP`) or the sales order (`VBAK`, `VBAP`) and its `ZPR1` price (`PRCD_ELEMENTS`). The line is found by material, because the form only numbers its rows. The app refuses the return before the create when the document belongs to another customer, does not hold the material, has no price, or has different prices for the material.
  - `CustomerReturnRfcCreator.js`: sends the price in `RETURN_CONDITIONS_IN`; no longer sends `LOGIC_SWITCH-PRICING` G, with which SAP left out most price rows (return 4500186 against 4500185).
  - `CustomerReturnWriter.js`: checks reference, storage location and price of every item in SAP, not only the first. When the read-back fails after the commit, the message names the return number.
  - The user is told when a return has no price (no reference document) and when freight or other manual price parts were not copied (handler, `customerReturnUtils.js`, `CreateCustomerReturnSubmitter.js`, two texts in both `i18n` files).
  - `sapServiceRegistry.js`, `docs/deployment/rfc-production-readiness.md` (tables), `docs/architecture/sap-remediation-plan-stage4.md` (D-3), `docs/e2e-coverage-matrix.md`, scan report.
- **NOT CHANGED:** the Lean Order route stays the default until a live create proves the BAPI route (`CUSTOMER_RETURN_ROUTE=rfc` switches it on). A return without a reference document is still allowed.
- **INTEGRATION FACTS:** `BAPI_CUSTOMERRETURN_CREATE` (RFC, function interface read 2026-10-29 and 2026-12-25), then `BAPI_TRANSACTION_COMMIT` with `WAIT`; signed-in user's SAP rights; duplicate protection by the form's request key; no retry.
- **READ-ONLY SAP CHECK (development, no write):** the new lookup ran for all 178 returns that refer to an invoice. It found the price that SAP holds on the return in 178 of 178 cases. In 38 of them the invoice also has freight or another manual price part. 36 of 592 invoice and material pairs have several lines.
- **TEST DECISION:** TEST ADDED (`test/unit/sd/customerReturnPrice.test.js`, two cases in existing files) and TEST UPDATED (`customerReturnRfcCreator.test.js`).
- **VALIDATION:** full Jest run 467 of 467 suites, 5,922 passed, 13 skipped, lines 98.61%; ESLint, UI5 lint, CDS compile and secret scan exit 0; `git diff --check` clean. Browser E2E without SAP (`runAllE2E.js --sap-free`): exit 0; it does not create a return through the BAPI route. Documentation tests after the last edit: 427 passed.
- **NOT VERIFIED:** that the BAPI accepts the price and SAP marks the return complete; the read rights of normal users on the three tables; the two new messages in a browser. The UI5 MCP API reference was not reachable earlier in this session; the UI change adds two text keys only.
- **ROLLBACK:** leave `CUSTOMER_RETURN_ROUTE` unset; the old route is unchanged.
- **NEXT ACTION:** the owner gives a written "go" for one live create.

### 2026-12-25 16:17 IST — Customer returns: why the BAPI route left the price empty — BLOCKED (owner's decision; no code changed)

- **REASON:** batch 10 of the full skill scan, finding S3 (R1-1, decision D-3).
- **CHANGED:** documents only: this file and the S3 section of `docs/audits/full-skill-scan-2026-12-25.md`.
- **READ-ONLY SAP CHECKS (RFC_READ_TABLE, development system, no write):**
  - `API_CUSTOMER_RETURN_SRV` 0001 exists in the backend (`/IWBEP/I_MGW_SRH`), but is still not registered in Gateway (`/IWFND/I_MED_SRH`).
  - Returns 4500185 and 4500186 (BAPI route, 2026-10-29) hold the reason and the reference, but no `ZPR1` price row. The referenced order 5000446 has `ZPR1` 6500.00 INR per KG, entered by hand (`KHERK` C).
  - `ZPR1` is mandatory in procedure `ZDOMPP`, and there is no condition record for it (`KONH` is empty for `ZPR1`). In 2,916 of 2,953 price rows it was entered by hand.
  - 178 of 186 returns refer to an invoice (`VGTYP` M), 3 to an order (C), 5 to nothing. The 2026-10-29 tests used an order.
  - `BAPI_CUSTOMERRETURN_CREATE` has the table `RETURN_CONDITIONS_IN` (`BAPICOND`), which the app does not fill.
- **CONCLUSION:** new pricing (`PRICING` B) cannot find a `ZPR1` price, so it is no longer a candidate (INFERRED from the missing condition records). The remaining candidate is to read the `ZPR1` row of the referenced document in SAP and send it in `RETURN_CONDITIONS_IN`. NOT VERIFIED: that the BAPI accepts it and the return is then complete; only a live create shows this.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — documentation tests (`repoHygiene.test.js` and the other suites in `test/unit/tools`); no behaviour changed.
- **VALIDATION:** `jest test/unit/tools --coverage=false`: 39 of 39 suites, 427 tests passed; `git diff --check` clean; `npm run scan:secrets` passed. The full test run was not repeated, because no code changed.
- **BLOCKED:** route decision; written "go" for one live create after the change is built.
- **NEXT ACTION:** the owner answers the two questions in Next Steps.

### 2026-12-25 16:15 IST — E2E matrix lists every action; error paths of the handling unit code tested; Fiori skill without dead links — PASS (documents and tests only; local, uncommitted)

- **WHY:** scan findings T1, T2 and T3.
- **T1, matrix:** `docs/e2e-coverage-matrix.md` lists all 61 actions; 24 were missing (the scan said 19). The test now compares the list with the CDS model.
- **T1, wrong rows:** `maintenanceOrderDetail` and `maintenanceNotifications` were marked "N/A, read-only", but both screens change SAP data. They are now 🔴 with a dated reason. `maintenanceOrders` was 🔴 for the create action, which has its own row and a live run; the list only reads, so it is N/A.
- **T2, tests:** `sapKey.js` branch coverage 50% to 100%, `HandlingUnitAdapter.js` 39% to 94%. The tests cover refused input, missing plant rights, failed SAP reads, refusals by SAP and creates that could not be read back. They found no fault in the code.
- **T3, skill:** `skills/sap-fiori-guidelines/SKILL.md` no longer points to 18 files that are not in the repository. It names the sources to use instead. `skills/README.md` says so, and a test checks the files each skill names.
- **TEST DECISION:** TEST ADDED — `test/unit/common/sapKey.test.js`, `test/unit/wm/handlingUnitErrorPaths.test.js`. TEST UPDATED — `e2eCoverageMatrix.test.js` (failed before the matrix was corrected), `skillLinks.test.js`.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 466/466 suites, 5,900 passed, 13 skipped, lines 98.6%. ESLint, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0.
- **NOT RUN:** browser E2E, because no application code changed. No SAP call.
- **NOT VERIFIED:** which screen calls which action for the other services; the matrix says so.
- **ROLLBACK:** revert this change.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 16:11 IST — Maintenance: user search by name, priorities from SAP, no assumed controlling area, translatable texts — PARTIAL (local, uncommitted)

- **WHY:** scan findings P3, P4, P5, P6 and U9.
- **P3, "Reported by" search:** `BAPI_USER_GETLIST` is called with `WITH_USERNAME = 'X'` and without `MAX_ROWS`. **Correction to the scan:** the limit of 500 cut nothing, because SAP has 283 users. The real fault was that SAP returned no names, so a search by name found nobody.
- **P4, order priorities:** read from `T356_T` for priority type `PM` instead of a fixed list, cached for 10 minutes. If SAP refuses the read, the list is empty and a warning is logged; the other lists stay.
- **P5, cost center search:** the controlling area is required (400 without it). The browser no longer assumes `1000`; it tells the user when the order has no controlling area.
- **P6:** `PM_DMS_GOS_ATTACH_ENABLED` is described in `.env.example` with its default `false`.
- **U9:** the texts of the maintenance screens come from both `i18n` files (107 new keys), including value help titles, messages and placeholders. The wording is the same, except "Rev" in the drawing table, which is now "Rev.".
- **SAP EVIDENCE (READ-ONLY, DS4 client 220, 2026-12-25):** in 20,000 orders read from `AFIH` every order has priority type `PM`, also where its order type names none. The new code returned the four priorities and all 283 users; a search by a name that is in no user ID found its user.
- **INTEGRATION POINTS:** (1) interfaces: `RFC_READ_TABLE` on `T356_T`, `BAPI_USER_GETLIST`; (2) direction: read only; (3) identity: the signed-in user, no new read as the connection user; (4) errors: priorities empty with a warning, user search as before; (5) registry: `T356_T` added to `MaintenanceOrderService` in `sapServiceRegistry.js`.
- **TEST DECISION:** TEST ADDED — `test/unit/frontend/maintenanceTexts.test.js`, and cases in `maintenanceOrderActions.test.js` and `maintenanceOrderSearchIdentity.test.js`. TEST UPDATED — `adapterAndService.test.js`, `maintenanceOrderDetailController.test.js`. The new checks failed before the change.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 464/464 suites, 5,779 passed, 13 skipped, lines 98.6%. ESLint, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0. `runAllE2E.js --sap-free` exit 0. In a browser with simulated SAP answers: the detail page with and without a controlling area, and the value helps for cost center, priority and plant; no page errors.
- **TOOL:** the `ui5-mcp` API reference was not reachable earlier today, so `ui5lint` and the running app were used.
- **NOT VERIFIED:** the screens with real SAP data; the reads as a normal maintenance user (the SAP check ran as the connection user).
- **ROLLBACK:** revert this change; no database or SAP change.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 16:00 IST — Fields, tables and the preview image have names for screen readers — PARTIAL (local, uncommitted)

- **WHY:** scan findings U2, U3, U5 and U6. A screen reader said only "combo box" or "table" in several places.
- **CHANGED, fields:** the labels on the Roles and Rights and SAP Logs toolbars are linked to their fields (30 `labelFor`). Four filter lists without a visible label and five fields grouped in a box inside a form have a hidden name.
- **CHANGED, tables:** 26 tables and lists without a title have a name.
- **CHANGED, image and dialogs:** the drawing preview has the file name as alternative text. Create Delivery starts at Shipping Point and Upload Drawing at Equipment, because their first field is read-only. Cancel Invoice and the notification detail start at the closing button, because their first button starts an action.
- **TEXTS:** four new keys in both `i18n` files. Layout: the partners table of the maintenance order now sits in a `VBox` with its hidden name.
- **CORRECTION TO THE SCAN:** fields in item tables already had a name; UI5 takes it from the column header. My first version named them again and the browser read "Material Material", so I removed those names.
- **DOCUMENTS:** `docs/architecture/STANDARD.md` section 4a, scan report.
- **TOOL:** `ui5-mcp` could not reach its API reference. Used instead: the labeling rules in `skills/ui5-best-practices-accessibility`, `ui5lint` and the running app.
- **TEST DECISION:** TEST ADDED — `test/unit/frontend/namesForScreenReaders.test.js` checks every view and fragment. It failed before the change.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 463/463 suites, 5,744 passed, 13 skipped, lines 98.6%. ESLint, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0. `runAllE2E.js --sap-free` exit 0. Accessibility E2E (axe, 22 routes) on an isolated server without SAP: PASS, nothing new against the baseline. In the browser the names of the fields and tables were read on the create forms (two also at phone width), the Roles and Rights tabs and ten dialogs; the first focus was right in the four dialogs. The table names on the detail pages and SAP Logs point to existing texts.
- **NOT VERIFIED:** a real screen reader; the bulk user result dialog in a browser; the detail pages with real SAP data.
- **ROLLBACK:** revert this change; no database or SAP change.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 15:50 IST — One user can send at most 60 AI requests per hour — PARTIAL (local, uncommitted)

- **WHY:** scan finding A1. Nothing limited the number of AI requests, so one user or a faulty script could cause high provider costs. AI is off by default in production.
- **CHANGED:** `srv/ai/service.js` counts each request per user right before it goes to the provider. The stream, `chat` and `askAI` share one count, and each question in an OData `$batch` counts. Above the limit the answer is 429 with the time to wait. Requests refused for wrong input do not count. The counter comes from the installed `express-rate-limit`.
- **CONFIGURATION:** new variable `AI_MAX_REQUESTS_PER_HOUR` in `.env.example`, default 60.
- **ASSUMPTION:** the number 60 per hour is my choice; no business rule was found.
- **LIMITS:** the count is kept in memory, so a restart clears it, and each app instance counts for itself. When a stream fails before its first text, the screen asks again through `chat`; that counts as a second request. The size and cost of a request are not limited further.
- **TEST DECISION:** TEST ADDED — `test/integration/aiRequestLimit.test.js` (2 cases, both failed before the change).
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 462/462 suites, 5,673 passed, 13 skipped, lines 98.6%. `npm run lint`, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0; `git diff --check` clean.
- **NOT VERIFIED:** a real AI provider; the chat screen in a browser after a 429. In the code the chat shows the server's text.
- **ROLLBACK:** revert this change; no database change.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 15:46 IST — Handling unit, packing instruction and drawing upload cannot be created twice from one form; a failed upload continues — PARTIAL (local, uncommitted)

- **WHY:** scan findings S2 (last three create actions), P1 (a failed upload left an SAP document behind and the next try created another) and P2 (drawing lists read the whole table).
- **CHANGED, duplicates:** the three create actions use `withOptionalIdempotency` (flows `WM_HU_CREATE`, `WM_PI_CREATE`, `PM_DRW_UPLOAD`), and each opened dialog sends one key. A repeated packing instruction reads its id from SAP again, so the screen can open it.
- **CHANGED, drawing upload:** moved to `srv/pm/maintenance-order/drawingUpload.js`. The app records the SAP document before it sends the file. When SAP refuses the file, uploading again from the same dialog adds the file to that document. If order, equipment, revision or document number changed, a new document is created and the old one is logged.
- **CHANGED, open results:** a file check-in without an answer from SAP, or a file that SAP saved but the app could not record, is now "NOT confirmed". Before, it looked like a plain failure and a second try was possible. The upload button turns off after such an answer, and upload errors now stay on screen until closed.
- **CHANGED, lists:** drawing and audit lists filter in the database and return the newest 500 rows. When the limit is reached, this is written to the log.
- **DATABASE:** `TransactionAttempt.documentNumber` grows from 20 to 40 characters (drawing numbers of the app have 21). The startup deployment does this; no data is changed. Required before the deployment: a backup ("Backups and restore drill" in `docs/deployment/docker.md`). Rollback: start the previous version; it accepts the longer column, but it would list `UPLOADING` rows.
- **LIMITS:** a second tab, a reload or a dialog that is closed and opened again gets a new key; an upload then creates a new SAP document. `UPLOADING` rows are kept and are not cleaned up. Without an order number, a user with limited plants still causes one SAP read per order. The screen always sends an order. Pack, unpack and changes to maintenance orders have no key.
- **TEST DECISION:** TEST ADDED — `duplicateProtectionWmPm.test.js`, plus cases for the check-in and the upload dialog. TEST UPDATED — packing instruction, handling unit and submit-block tests. 30 cases failed before the change.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 461/461 suites, 5,670 passed, 13 skipped, lines 98.59%. One more case was added after that run; its file and the documentation tests pass (440 tests). `npm run lint`, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0; `git diff --check` clean. SAP-free E2E on an isolated server, with the installed Playwright browser build 1260: "Write authorization" and "Negative UI paths" PASS. One-off browser check of the three dialogs with mocked answers: a refusal keeps the same key for the next try; an unconfirmed answer turns the button off.
- **NOT VERIFIED:** SAP (no call was made), the round-trip E2E scripts for handling unit and packing instruction, unit-only coverage, the column change on a copy of the production database.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 15:39 IST — Four more create actions cannot create a second SAP document from the same form — PARTIAL (local, uncommitted)

- **WHY:** finding S2. A repeated request for a customer return, billing document, delivery without reference or sales inquiry could create a second document.
- **CHANGED, server:** the four handlers use the existing `withOptionalIdempotency` (flows `SD_RET_CREATE`, `SD_BIL_CREATE`, `LE_DLV_NOREF_CREATE`, `SD_INQ_CREATE`). Permission and plant checks still run first. A repeat of a confirmed request answers with the same number; a repeated return still names the entries SAP did not receive.
- **CHANGED, open results:** when SAP answers a create without a number, the result is now "NOT confirmed" instead of refused, so the same form cannot send it again. For billing this applies only when SAP gives no error message. The number of a return or inquiry that could not be read back is kept with the attempt.
- **CHANGED, browser:** each open form sends one key (`newIdempotencyKey` in `BaseController.js`). For billing, loading the delivery status starts a new key. After an unconfirmed answer billing is turned off until the status is loaded again; before, the button stayed active.
- **CHANGED, customer return request:** the form now posts directly instead of through the UI5 model, because only a direct request can carry the key. The old model path and its message lookup are removed. E2E scripts updated to match.
- **LIMITS:** the key belongs to one open form. A second tab, a reload, or entering the data again can still create a duplicate. A call without a key is still accepted (`IDEMPOTENCY_KEY_MODE=warn`). With `enforce`, these four actions now also require a key.
- **OPERATIONS:** unresolved attempts of these flows now appear in `tools/reconcile-tx-attempts.js`; runbook 6.7 and `ARCHITECTURE.md` updated.
- **TEST DECISION:** TEST ADDED — `duplicateProtectionSdLe.test.js` (23 cases, all failed before the change), `idempotencyKeyInForms.test.js`, cases in the return, delivery and billing screen tests. TEST UPDATED — tests that expected the old texts and the old request path.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 460/460 suites, 5,641 passed, 13 skipped, lines 98.59%. `npm run lint`, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0; `git diff --check` clean. SAP-free E2E on an isolated server: "Write authorization" and "Negative UI paths" (11 cases) PASS. The UI suite first failed because Playwright's browser build 1200 is not installed; it passed with the installed build 1260, set from outside the repository. A one-off browser check of the return form with a mocked unconfirmed answer: one request, with a key; the warning shows and Create is turned off.
- **NOT VERIFIED:** SAP (no call was made), the round-trip and submit-failure E2E scripts (need an SAP sign-in), unit-only coverage.
- **ROLLBACK:** revert this change; no table or configuration changes.
- **NEXT:** commit on the owner's approval.

### 2026-12-25 15:31 IST — Authorization change for plant patterns approved; frozen baseline updated — PARTIAL (digest update uncommitted)

- **WHY:** the owner approved the change to `srv/auth/scope.js` and `srv/auth/roleScope.js` described in the entry below ("Approve the change").
- **CHANGED:** the two digests in `test/unit/auth/permissionsMatchCds.test.js`. No other digest and no application code.
- **TEST DECISION:** TEST UPDATED — `permissionsMatchCds.test.js`.
- **VALIDATION:** full suite with coverage (8 workers) exit 0: 458/458 suites, 5,610 passed, 13 skipped, lines 98.57%. `npm run lint`, UI5 lint, `cds compile`, `npm run scan:secrets` exit 0; `git diff --check` clean.
- **NOT VERIFIED:** browser, E2E, SAP.
- **NOTE:** the code was committed as `c7a3df72` during this work, not by the agent and without the digest update.
- **NEXT:** commit the digest update on the owner's approval.

### 2026-12-25 15:28 IST — Plant and warehouse patterns work in every check; apostrophes work in search — PARTIAL (local, uncommitted)

- **WHY (S4):** a limit such as `11*` or `1100..1199` could be saved, or came from SAP, but warehouse, delivery and maintenance checks compared exact text and refused every plant. The scan report named one compare; ten files used the list that way, and SAP filters and plant fields need real codes.
- **WHY (U1):** search text with an apostrophe was sent without doubling it, so the request was refused.
- **CHANGED, authorization:** `roleScope.js` holds the one matcher (`isPattern`, `codeMatches`, `intersectCodes`). `scope.js`, `scopeResolver.js`, `capEnforcer.js` and the WM, LE and PM code use it. A pattern sent in a request is never accepted as a plant.
- **FOUND AND FIXED, too much access:** combining the SAP limit `11*` with a manual range `1100..2000` gave `1100..2000`, more than SAP allows. A value is now kept only when it lies completely inside the other limit. A plant revoked by an administrator stayed allowed through a pattern that covers it; the pattern is now dropped (refuses rather than allows).
- **CHANGED, SAP reads:** for a pattern limit, the handling unit list and counts use the plants of the existing plant value help (first 500), and a shipping point is checked by reading its plants from `TVSTZ` (new filter on a table already read; READ-ONLY). Limits without a pattern read SAP as before. No SAP call was made.
- **CHANGED, warehouses:** a warehouse pattern from SAP is used; before, it was ignored and the plant mapping decided. Plant patterns give the mapped warehouses.
- **CHANGED, browser:** the orders due and quarantine label screens do not pre-fill a pattern; for pattern limits the server decides on a typed plant. Doubling of apostrophes in customer return search, material lookup by name (sales order, inquiry), create notification, and the shared list reader in `ODataClient.js`.
- **EFFECT:** two limits that only overlap (`11*` with `1100..2000`) now allow nothing. An administrator must enter one that lies inside the other.
- **TEST DECISION:** TEST ADDED — `scopePatterns.test.js`, `apostropheInSearch.test.js`, a case in `wmServices.test.js`; all failed before the change except cases added for gaps found during the review. TEST UPDATED — `outboundDeliveryService.test.js` (new `patterns` field).
- **VALIDATION:** full suite with coverage (the `test:coverage` command with 8 workers instead of 4) exit 1: 457/458 suites, 5,609 passed, 13 skipped, **1 failed**, lines 98.57%. The failure is the frozen-baseline guard in `permissionsMatchCds.test.js`; it names `srv/auth/scope.js` and `srv/auth/roleScope.js` and stays red until the review. Earlier runs also failed on errors in the new and one existing test; corrected. `npm run lint` exit 0; UI5 lint no findings; `cds compile` exit 0; `npm run scan:secrets` exit 0; `git diff --check` clean. A script compared all pairs of 15 limits over 4,009 codes: 902,025 checks, none wider than either limit.
- **NOT VERIFIED:** browser, E2E dry-run (needs an SAP sign-in), SAP, whether pattern limits are stored today, unit-only coverage.
- **ROLLBACK:** revert this change; no data or configuration is affected.
- **NEXT:** owner reviews the authorization change.

### 2026-12-25 15:19 IST — Customer returns need a customer reference; no invented number — PARTIAL (local, uncommitted)

- **WHY:** finding S6. With an empty reference the app posted `RET-` and six digits of the clock to SAP as the customer's purchase order number. The owner decided to make the field mandatory.
- **CHANGED, server:** `customerReturn.handler.js` and both create routes in `CustomerReturnWriter.js` (Lean Order and BAPI) refuse an empty or blank `PurchaseOrderByCustomer` with 400 before any SAP call. The invented number is removed.
- **CHANGED, form:** the field is marked as required, `CreateCustomerReturnSubmitter.js` stops the submit without it, and the validation message names it (both i18n files).
- **CHANGED, E2E:** `roundTripCustomerReturn.e2e.js` fills the field and checks it in the payload (`verifySubmitFailures.e2e.js` uses the same fill step). `testData.example.json` has the new field; a local `testData.json` for a live run needs it too.
- **SAP CONTRACT:** same field and format as before (`PurchaseOrderNumber`, BAPI `PURCH_NO_C`); only the invented value is gone. No SAP call was made.
- **EFFECT ON CALLERS:** any other caller of `createCustomerReturn` that sends no reference now gets 400.
- **TEST DECISION:** TEST ADDED — eight cases in `customerReturnWriterEdgeCases`, `customerReturnHandler` and `createCustomerReturnSubmit`; all failed before the change. TEST UPDATED — existing return payloads now carry a reference.
- **VALIDATION:** full suite with coverage (the `test:coverage` command with 8 workers instead of 4) 456/456 suites, 5,585 passed, 13 skipped, lines 98.54%, exit 0. `npm run lint` exit 0; UI5 lint no findings; `cds compile` exit 0; `npm run scan:secrets` exit 0; `git diff --check` clean. Unit-only coverage was not run.
- **BLOCKED:** `node test/e2e/sd/roundTripCustomerReturn.e2e.js` (READ-ONLY dry-run) exit 1: `getReferenceDocuments` answered HTTP 401 before the form was opened. The local app needs a signed-in SAP session.
- **NOT VERIFIED:** browser, SAP.
- **ROLLBACK:** revert this change; no data or configuration is affected.
- **NEXT:** owner approves the commit of this change and the warnings entry below.

### 2026-12-25 15:14 IST — Sales order and customer return name the entries SAP did not receive — PARTIAL (local, uncommitted)

- **WHY:** findings S5 and S3. The create service `LORD_ODATA_ORDER_SRV` has no field for Incoterms, return reason, reference document or storage location (recorded metadata: `docs/sap-metadata-reference/LORD_ODATA_ORDER_SRV.edmx`). The app dropped these entries and showed plain success.
- **CHANGED, sales order:** `salesOrder.handler.js` reports each lost field as a CAP warning (`sap-messages` header, code `FIELD_NOT_SENT_TO_SAP`); the action still returns the order number. `ODataClient.js` has a new optional `onMessages`; `SalesOrderService.js` and `CreateSalesOrder.controller.js` show a warning. Only fields the user changed are named, because SAP fills the customer defaults itself.
- **CHANGED, customer return:** `CustomerReturnWriter.js` returns the new `NotSentToSap` list (`service.cds`), and `CreateCustomerReturnSubmitter.js` shows a warning instead of plain success. The reason is mandatory, so every return on the default route now shows it. The BAPI route is unchanged.
- **ALSO:** two texts in both i18n files; `roundTripCustomerReturn.e2e.js` accepts the warning in live mode.
- **SAP CONTRACT:** nothing that is sent to SAP changed. No SAP call was made.
- **KNOWN LIMIT:** when a repeated request is answered from the stored attempt, the sales order warning is not repeated.
- **TEST DECISION:** TEST ADDED — `lostSapAnswerIsRemembered` (real HTTP), `customerReturnCreate`, `createCustomerReturnSubmit`, `createSalesOrderController`, `salesOrderUiService`. All five failed before the change. One assertion in `salesOrderUiService` was adapted to the two new optional arguments.
- **VALIDATION:** `npm run test:coverage` 456/456 suites, 5,577 passed, 13 skipped, lines 98.54%, exit 0. An earlier run had one failure: the new `salesOrderUiService` test passed its diagnostics stub in the wrong position; corrected in the test. ESLint (`srv` and the changed test folders) exit 0; UI5 lint no findings; `cds compile` exit 0; `npm run scan:secrets` 0 secrets; `git diff --check` clean. Unit-only coverage was not run.
- **NOT VERIFIED:** browser, E2E dry-run, SAP.
- **ROLLBACK:** revert this change; no data or configuration is affected.
- **NEXT:** owner approves the commit and decides S6.

### 2026-12-25 15:08 IST — Self-hosted production ignores a Bearer header when it chooses the SAP user — PARTIAL (committed locally, not pushed)

- **WHY:** finding S1. `resolveSapAuth` used the `userJwt` mode for every production request with a Bearer header, before it looked at the SAP session. That mode is only for BTP; on the self-hosted server the calls then ran as the connection user.
- **CHANGED:** `srv/integration/s4hana/SapRequestContext.js`: the `userJwt` mode now needs `isBtp(env)`. HTTP and RFC calls both use this function, so no caller changed. BTP behavior is unchanged.
- **BEHAVIOR:** with a session, SAP calls run as the signed-in user. Without one, the answer is 401 `SAP_SESSION_REQUIRED`.
- **TEST DECISION:** TEST ADDED — two tests in `test/unit/auth/sapSessionIsolation.test.js` (HTTP and RFC, with and without a session). Both failed before the fix.
- **SAP CONTRACT:** no service, payload, timeout or retry changed. No SAP call was made.
- **ROLLBACK:** revert this change; no data or configuration is affected.
- **VALIDATION:** `npm run test:coverage` exit 0, 456/456 suites, 5,571 passed, 13 skipped, lines 98.54%; `npm run lint` exit 0; `npm run scan:secrets` 0 secrets; docs and hygiene tests 51/51; `git diff --check` clean. An offline script with placeholder values showed the signed-in user for HTTP and RFC calls, with and without a Bearer header. Unit-only coverage and E2E were not rerun.
- **NOT VERIFIED:** the live server and SAP; whether the header was ever used this way in the past.
- **NEXT:** owner approves push and deployment.

### 2026-12-25 13:55 IST — Added `initialFocus` to all 9 `<Dialog>` definitions across 7 UI5 fragments — PASS (local, uncommitted)

- **CHANGED:** added `initialFocus` attributes to `userBulkConfirmDialog` (`userBulkReason`), `userBulkProgressDialog` (`btnBulkCancel`), `userBulkResultDialog` (`btnBulkDownload`), `huCreateDialog` (`huCreatePkgMat`), `huPackDialog` (`huPackMaterial`), `huQrDialog` (`huQrDownloadSvg`), `huSizeDialog` (`huSizeConfirm`), `huQrLayoutDialog` (`huQrLayoutConfirm`), and `piCreateDialog` (`piCreateName`) per `ui5-best-practices-accessibility`.
- **VERIFIED FALSE POSITIVE:** `MibLabel.view.xml:88` (`mibDownloadSelected`) and `QuarantineLabels.view.xml:81` (`qlDownloadSelected`) already have `text=` bindings on the next line; no change needed.
- **TEST DECISION:** `EXISTING TEST SUFFICIENT` — `npm --prefix app/fiori-app run lint` (`ui5lint`), `npm run scan:secrets`, `git diff --check`.
- **EXECUTED:** see command output below.
- **NEXT:** approve committing and pushing these 8 files to `origin/stable`.

### 2026-12-25 13:47 IST — Added 4 SAFE official SAP skills + `bank-integration` playbook — PASS (local, uncommitted)

- **CHANGED:** added canonical skills under `skills/` with discovery symlinks in `.agents/skills/`, `.claude/skills/`, and `.opencode/skills/`:
  - `ui5-best-practices` (`UI5/plugins-coding-agents`, SAFE)
  - `ui5-best-practices-accessibility` (`UI5/plugins-coding-agents`, SAFE; `tests/` fixtures excluded)
  - `ui5-best-practices-integration-cards` (`UI5/plugins-coding-agents`, SAFE)
  - `clean-core-general` (`SAP/ai-skills-library`, SAFE)
  - `bank-integration` (project-authored playbook aligned with `AGENTS.md` and `docs/architecture/STANDARD.md`)
  Updated `skills/README.md` catalog.
- **AUDIT NOTE:** checked local `skills/sap-fiori-guidelines/SKILL.md` (flagged `DO_NOT_INSTALL` upstream on `skills.cloud.sap`): pure markdown design guidelines, no scripts or unsafe commands; left unchanged.
- **TEST DECISION:** `EXISTING TEST SUFFICIENT` — `skillLinks.test.js`, `codexInstructionBudget.test.js`, `docsIndex.test.js`, `scan:secrets`, `git diff --check`.
- **EXECUTED:** see verification output below.
- **NEXT:** approve committing and pushing these skill additions to `origin/stable`.

### 2026-12-25 13:32 IST — Added process-wide concurrency limiter to `S4HttpClient` — PASS (local, uncommitted)

- **ROOT CAUSE:** 16 `new S4HttpClient(` sites had no process-wide cap on outbound HTTP calls to S/4HANA Gateway (unlike `RfcClient`, which shares a `WeakMap` per-`env` limiter).
- **CHANGED:** `srv/integration/s4hana/S4HttpClient.js` — added `limiterFor(env)` (`WeakMap`) and `maxConcurrentFor(env)` (`S4_HTTP_MAX_CONCURRENT`, default 20, `0` = unlimited) in `_execute` via `_withConcurrency`. Queue timeout throws `S4HttpError` with HTTP `503` / `S4_HTTP_QUEUE_TIMEOUT`.
- **TEST DECISION:** `TEST UPDATED` — added 3 tests in `test/unit/s4HttpClient.test.js` (shared cap across clients, 503 queue timeout, `0` disables limit).
- **EXECUTED:** `npx jest test/unit/s4HttpClient.test.js`, `eslint`, `scan:secrets`, and `git diff --check`.
- **NOT VERIFIED:** effect of the 30 s `S4_HTTP_TIMEOUT_MS` default on real slow SAP reads (needs live timing).
- **NEXT:** approve committing and pushing these 3 files to `origin/stable`.

### 2026-12-25 13:08 IST — Overrode `axios` `1.22.0` in `docker/approuter` and `domutils` `4.1.2` in root + `app/fiori-app` (all 8 Dependabot alerts fixed locally) — PASS (uncommitted)

- **ROOT CAUSE:** 8 open Dependabot alerts on `main`: `docker/approuter/package-lock.json` had `axios@1.20.0` (alerts #162 high, #168 medium); root `package-lock.json` (#172 high, #169 medium, #159 medium) and `app/fiori-app/package-lock.json` (#166 high, #163 medium, #160 medium) had `domutils <= 4.0.2`.
- **CHANGED:** added `"axios": "1.22.0"` override in `docker/approuter/package.json` (lockfile updated, 2 -> 0 vulnerabilities); added `"domutils": "^4.1.2"` override in `package.json` (dev highs 16 -> 11) and `app/fiori-app/package.json` (dev highs 15 -> 11). Avoided a major `@sap/approuter` 23 -> 24 jump.
- **TEST DECISION:** `EXISTING TEST SUFFICIENT` — `npm run scan:dependencies`, `ui5lint`, `ui5 build --all`, `eslint .`, `scan:secrets`, and `npx jest test/unit/tools`.
- **EXECUTED:** `npm --prefix docker/approuter audit` 0 vulnerabilities; `npm run scan:dependencies` exit 0 (Root 0, Fiori App 0); `ui5lint` 0 findings; `ui5 build --all` succeeded (1.5 s); `eslint .` exit 0; `scan:secrets` 0 findings (1,523 tracked files); `npx jest test/unit/tools` 39/39 suites, 399/399 passed; `git diff --check` clean.
- **DEPLOY WATCH:** `CI Pipeline` run `51747853768` on `main` (`98a7ce73`, PR #98 merge) including `Deploy to sapserver (/opt/sap)` completed with **`success`**.
- **ROLLBACK:** `git checkout -- package.json package-lock.json app/fiori-app/package.json app/fiori-app/package-lock.json docker/approuter/package.json docker/approuter/package-lock.json && npm ci`.
- **NEXT:** approve committing and pushing these 7 files to `origin/stable` (then `stable` -> `development` -> `main` closes all 8 Dependabot alerts and supersedes Dependabot PR #91).

### 2026-12-25 12:43 IST — Lock monitor logs `errorString`/`key`/`code` when `e.message` is empty — PASS (local, uncommitted)

- **ROOT CAUSE:** `srv/admin/lockNotifier.js` logged `e.message` directly in `LOG.error` (`pollOnce` lines 55, 86; `runCycle` line 231), which prints an empty message for `node-rfc` errors that expose `errorString`, `key`, or `code`.
- **CHANGED:** added and exported `describeError(e)` in `srv/admin/lockNotifier.js` and used it in all 3 `LOG.error` lines; added unit test in `test/unit/admin/lockMonitorModules.test.js`. Also verified finding #1 (unreachable SAP host at login) is already handled in `AuthAdapter.js:199-214` (HTTP 503, no throttle increment).
- **TEST DECISION:** `TEST UPDATED` — `test/unit/admin/lockMonitorModules.test.js`.
- **EXECUTED:** `npx jest test/unit/admin/lockMonitorModules.test.js test/unit/admin/lockNotifierRules.test.js`, `eslint`, `scan:secrets`, and `git diff --check`.
- **NEXT:** approve committing and pushing these 3 files.

### 2026-12-25 12:40 IST — Replaced `@aether.co.in` addresses in `passwordExpiryNotifier.test.js` with `@example.test` — PASS (local, uncommitted)

- **CHANGED:** `test/unit/admin/passwordExpiryNotifier.test.js` lines 5, 165, 183, 218, 233 (`admin@aether.co.in` / `security@aether.co.in` -> `@example.test`). Historical archives under `docs/archive/` left untouched (per archive policy).
- **TEST DECISION:** `EXISTING TEST SUFFICIENT` — `test/unit/admin/passwordExpiryNotifier.test.js`.
- **EXECUTED:** `npx jest test/unit/admin/passwordExpiryNotifier.test.js`, `eslint`, `scan:secrets`, and `git diff --check`.
- **NEXT:** approve committing these 2 files.

### 2026-12-25 12:38 IST — Removed manual `PriceCondSet` / hardcoded `ZPR1` from `CustomerReturnWriter.js` — PARTIAL (local, uncommitted; live SAP create not run)

- **ROOT CAUSE:** `CustomerReturnWriter.js:81-90` still posted `PriceCondSet` with hardcoded `CondTypeCode: 'ZPR1'` when `UnitPrice` was supplied, inconsistent with `SalesOrderDocumentCreator.js:70` ("SAP pricing determines the price; a typed price is never posted"). No UI or CAP handler sends `UnitPrice`.
- **CHANGED:** removed the `PriceCondSet` block from `srv/integration/s4hana/sd/customer-return/CustomerReturnWriter.js`; updated `test/unit/sd/customerReturnCreate.test.js` to assert `ItemSet[0]` has no `PriceCondSet` even when `UnitPrice` is passed.
- **TEST DECISION:** `TEST UPDATED` — `test/unit/sd/customerReturnCreate.test.js`.
- **EXECUTED:** `npx jest test/unit/sd/customerReturnCreate.test.js test/unit/sd/customerReturnWriterEdgeCases.test.js`, `eslint`, `scan:secrets`, and `git diff --check` (all exit 0).
- **NOT VERIFIED:** live SAP create via `LORD_ODATA_ORDER_SRV` without `PriceCondSet` (needs written go per call).
- **NEXT:** approve committing these 3 files.

### 2026-12-25 12:35 IST — Corrected E2E live-write go comments from "per run" to "per call" — PASS (comments/JSON readme only; uncommitted)

- **CHANGED:** `test/e2e/support/roundTrip.js:10`, `test/e2e/support/liveWriteGate.js:9`, and `test/e2e/live/testData.example.json:2` now state the `AGENTS.md` rule accurately: written go per call (not per run).
- **TEST DECISION:** `EXISTING TEST SUFFICIENT` — `test/unit/tools/e2eLiveWriteGate.test.js`, `test/unit/tools/e2eRoundTripKit.test.js`, JSON validity check, `eslint`, and `git diff --check`.
- **EXECUTED:** see command output below.
- **NEXT:** approve committing these 4 files.

### 2026-12-25 12:34 IST — Sales order delivery dialog blocks resubmission after unconfirmed outcome — PARTIAL (local, uncommitted; live browser/E2E check pending)

- **ROOT CAUSE:** `SalesOrderDeliveryActions.js` did not call `blockSubmitIfNotConfirmed` after an unconfirmed delivery error and did not guard `_bDialogBusy` against double clicks (unlike its sibling `OrdersDueDeliveryCreator.js`).
- **CHANGED:** `app/fiori-app/webapp/modules/sd/sales-order/controller/SalesOrderDeliveryActions.js` — added `_bDialogBusy` double-click guard, `_oUnconfirmedOrders` resubmission check, `blockSubmitIfNotConfirmed(oDialogModel, sErrorMessage)`, and `formatAuthorizationError` on SAP 403 errors (matching `OrdersDueDeliveryCreator.js`).
- **TEST DECISION:** `TEST UPDATED` — added 3 tests and wired `realBlockSubmit` in `test/unit/sales-order/salesOrdersDeliveryDialog.test.js`.
- **EXECUTED:** `npx jest test/unit/sales-order/salesOrdersDeliveryDialog.test.js` exit 0 (13/13 passed); `npm --prefix app/fiori-app run lint` 0 findings; `npm run lint` exit 0; `npm run scan:secrets` exit 0 (0 findings, 1,523 tracked files); `git diff --check` clean.
- **NEXT:** approve committing this change with the PM cache-key fix (or separately), and verify in browser / E2E.

### 2026-12-25 12:34 IST — PM notification `getValueHelps` cache keyed per user — PASS (local, uncommitted)

- **ROOT CAUSE:** `MaintenanceNotificationAdapter.getValueHelps()` cached SAP `TQ80`/`TQ80_T`/`T356`/`T356_T` reads under a single shared key (`valueHelps:pm`) for all users.
- **CHANGED:** `srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter.js` (`getValueHelps(userId = '')` keys the cache as `valueHelps:pm:<USER>`) and `srv/pm/maintenance-notification/service.js` (passes `req.user?.id`).
- **TEST DECISION:** `TEST UPDATED` — added per-user cache isolation test in `test/unit/pm/maintenance-notification/adapterAndService.test.js`.
- **EXECUTED:** `npx jest test/unit/pm/maintenance-notification/` exit 0 (all suites green); `npm run lint` exit 0; `npm run scan:secrets` exit 0; `git diff --check` clean.
- **NEXT:** approve committing these changes.

### 2026-12-25 12:30 IST — Migrated remaining 4 `SelectDialog` usages to `TableSelectDialog` — PARTIAL (uncommitted; live browser/E2E check pending)

- **CHANGED:** migrated `app/fiori-app/webapp/service/ValueHelpService.js`, `app/fiori-app/webapp/modules/sd/customer-return/controller/CreateCustomerReturn.controller.js`, `CreateCustomerReturnValueHelp.js` (Customer and Material dialogs), and `CreateCustomerReturnReferenceDoc.js` (Reference Document dialog) from `sap.m.SelectDialog` / `StandardListItem` to `sap.m.TableSelectDialog` / `ColumnListItem` / `ObjectIdentifier` / `Text` per `docs/architecture/STANDARD.md` §6 (`contentWidth`, `busyIndicatorDelay: 0`, responsive `minScreenWidth="Tablet" demandPopin="true"` columns). Removed the resolved "Known gap" line from `docs/architecture/STANDARD.md`. Updated `test/unit/sd/createCustomerReturnHelper.js`, `createCustomerReturnValueHelp.test.js`, `test/unit/purchase-order/valueHelpAudit.test.js`, `materialSelection.test.js`, `purchaseOrdersValueHelp.test.js`, and the dialog/row selector in `test/e2e/sd/roundTripCustomerReturn.e2e.js`.
- **TEST DECISION:** `TEST UPDATED` — updated 5 unit test files and 1 E2E selector for `TableSelectDialog` / `ColumnListItem` cells.
- **EXECUTED:** `npx jest test/unit/sd/createCustomerReturnValueHelp.test.js test/unit/purchase-order/valueHelpAudit.test.js test/unit/purchase-order/materialSelection.test.js test/unit/purchase-order/purchaseOrdersValueHelp.test.js test/unit/frontend/valueHelpDialogs.test.js test/unit/tools/docsIndex.test.js` exit 0 (6/6 suites, 45/45 passed); `npm --prefix app/fiori-app run lint` (`ui5lint`) 0 findings; `npm run lint` exit 0; `git diff --check` clean.
- **MCP NOTE:** `ui5-mcp` `get_api_reference` failed (`https://sdk.openui5.org/1.136.5/resources/sap-ui-version.json` 404); fell back to existing `MaterialValueHelpDialog.js`, `PmValueHelp.js`, and `ui5lint`.
- **NOT VERIFIED:** live browser / Playwright E2E execution (`roundTripCustomerReturn.e2e.js` requires live SAP/auth flow).
- **NEXT:** approve committing these changes, and verify the dialogs in a browser / E2E run.

### 2026-12-25 12:27 IST — `@sap/cds-dk` updated to `10.2.2` under Node `v22.24.0` — PASS (local, uncommitted)

- **CHANGED:** `package-lock.json` only (`33 insertions(+), 35 deletions(-)`): `@sap/cds-dk` `10.2.1` -> `10.2.2`, removing its bundled `tar@7.5.22` and updating its bundled `ws@8.22.1` -> `8.23.3`. `package.json` unchanged.
- **RESULT:** `npm audit` high-severity dev-only advisories dropped from 18 to 16 (`@sap/cds-dk` and `ws` removed; `tar` remains only in the other dev chain). Production `npm audit --omit=dev` remains 0.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `npm run scan:dependencies` and `npx jest test/unit/tools`.
- **EXECUTED:** `npm update @sap/cds-dk` (Node `v22.24.0`, npm `10.9.9`) exit 0; `npm audit --omit=dev` 0 vulnerabilities; `npm run scan:dependencies` exit 0 (Root 0, Fiori App 0); `npx jest test/unit/tools` exit 0 (39/39 suites, 399/399 passed); `npm run lint` exit 0; `npm run scan:secrets` exit 0 (0 findings, 1,523 tracked files); `git diff --check` clean.
- **ROLLBACK:** `git checkout -- package-lock.json && npm ci`. **NEXT:** approve committing `package-lock.json` and `WORKSTATUS.md`.

### 2026-12-25 12:21 IST — `.nvmrc` added and offline fail-open bug fixed in `tools/scan-dependencies.js` — PARTIAL (uncommitted; `@sap/cds-dk` audit update blocked by npm 12 `EALLOWREMOTE`)

- **ROOT CAUSE:** `npm ci` warnings came from running Node `v26.13.1` / npm `12.2.2` against a Node 22 baseline (CI/Docker) and from dev-only advisories (`@sap/cds-dk`, `@ui5/cli`, `cds-plugin-ui5`). Production `npm audit --omit=dev` has 0 vulnerabilities. While checking offline, `tools/scan-dependencies.js` passed with `Total: 0` when `npm audit --omit=dev --json` returned an error object without `metadata.vulnerabilities`.
- **CHANGED:** added `.nvmrc` (`22`); updated `analyzeAuditReport()` in `tools/scan-dependencies.js` to return `ok: false` when `report.error` is present or `metadata.vulnerabilities` is missing; added two unit tests in `test/unit/tools/scanDependencies.test.js`. `package-lock.json` and `allowScripts` left unchanged.
- **NOT CHANGED:** `npm audit fix --dry-run` could not update `tar@7.5.22` and `ws@8.22.1` (bundled inside `@sap/cds-dk@10.2.1`) and failed with `EALLOWREMOTE` trying to fetch `@sap/cds-dk@10.2.2.tgz` under npm `12.2.2`. `npm audit fix --force` was NOT run because it downgrades `@ui5/cli` from `^4.0.71` to `2.14.20`. `whatwg-encoding@3.1.1` (transitive under `@ui5/cli` -> `cheerio` -> `encoding-sniffer`) and `node-rfc@3.3.1` (optional dependency) remain as-is.
- **TEST DECISION:** TEST UPDATED — added two unit tests in `test/unit/tools/scanDependencies.test.js`.
- **EXECUTED:** `npx jest test/unit/tools/scanDependencies.test.js` exit 0 (10/10 passed); offline `npm run scan:dependencies` exit 1 (fails closed); online `npm run scan:dependencies` exit 0 (Root 0, Fiori App 0); `npm run lint` exit 0; `npm run scan:secrets` exit 0 (0 findings, 1,523 tracked files); `git diff --check` clean.
- **VERIFIED (`2026-12-25 12:23 IST`):** installed Node `v22.24.0` (npm `10.9.9`) with `nvm install 22`; `nvm use` picked up `.nvmrc`; `npm ci` exited 0 with no `EBADENGINE` or `allowScripts` warnings (only the 2 deprecated warnings and 18 dev-only high-severity advisories remain).
- **NEXT:** approve committing these changes (`.nvmrc`, `tools/scan-dependencies.js`, `test/unit/tools/scanDependencies.test.js`, `WORKSTATUS.md`), and decide separately whether to bump `@sap/cds-dk` to `10.2.2` under Node 22.

### 2026-12-25 12:15 IST — `axios` updated to 1.22.0 so that the dependency audit in CI passes — PARTIAL (new CI run pending)

- **ROOT CAUSE:** pull request 92 (`stable` into `development`) failed in "Dependency Vulnerability Audit": `npm audit` reports high-severity advisories (GHSA-6746-99mh-37fc, GHSA-26pv-57r2-4g6r) for `axios` up to 1.21.1. The lockfile had 1.20.0, the same as `main`. "Build, Test & Validate" failed only because it needs that job.
- **CHANGED:** `package-lock.json` only: `axios` 1.20.0 to 1.22.0. `proxy-from-env` is gone because `axios` now has its own proxy code. `axios` comes in through the SAP Cloud SDK and `mbt`, whose version ranges allow 1.22.0. 1.23.0 was not used because it is three days old.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `npm run scan:dependencies`: red before, exit 0 now.
- **EXECUTED:** in a fresh clone after `npm ci`: `npm run scan:dependencies` 0 findings; `npm run test:coverage` exit 0, 456/456 suites, 5,544 passed, 13 skipped, lines 98.51%, statements 97.05%, functions 97.80%, branches 85.46%; `npm run test:performance`, `npm run lint` exit 0; `npm run scan:secrets` 0 findings.
- **NOT VERIFIED:** real SAP calls with the new version, and the smoke test, which runs in CI. No SAP call was made.
- **CORRECTION:** entries below that say "not pushed" are out of date: `stable` was pushed on 2026-12-25 at 12:10 IST from the Antigravity IDE.
- **ROLLBACK:** revert this commit and run `npm ci`. **NEXT:** read the CI result of pull request 92.

### 2026-12-25 12:11 IST — Email address removed from an archived SAP log sample — PASS (current files only; uncommitted)

- **CHANGED:** the value of `SMTP_ADDR` in `tools/archive/syslog-investigations/phase1_smoke_results.json` is now `<redacted>`. No program reads this file.
- **NOT CHANGED:** the address stays in Git history and in the other branches of the public repository. SAP usernames in code, tests and history also stay.
- **FINDING:** `stable` was pushed to `origin/stable` (`e92aac67`) at 2026-12-25 12:10 IST by the Antigravity IDE, according to its Git log, and a pull request from `stable` into `development` was opened right after. This agent did neither. The entries below that say "not pushed" are out of date.
- **TEST DECISION:** TEST NOT POSSIBLE — a data value in an archived file that no code reads. Checked instead: the file is valid JSON and the address is in no tracked file.
- **EXECUTED:** Jest `test/unit/tools` and `test/unit/guard` green; `npm run lint` exit 0; `npm run scan:secrets` 0 findings; `git diff --check` clean.
- **FINDING, NOT CHANGED:** the same record still names an SAP user (`SLGUSER`), and `test/unit/admin/passwordExpiryNotifier.test.js` uses two addresses with the same mail domain. Whether they belong to real people is UNKNOWN.
- **NEXT:** owner approves the commit, and decides about the Git history or a private repository.

### 2026-12-25 12:04 IST — Two document links to a file that Git ignores removed — PASS (documentation only; committed with this entry in local `stable`, not pushed)

- **ROOT CAUSE:** `docs/audits/roles-rights-assignment-comparison.md` and `docs/audits/roles-rights-inventory.md` linked to `config/app-users.json`, which `.gitignore` excludes. The file exists on this machine, so `test/unit/tools/docsIndex.test.js` passed here, but it fails in a fresh checkout. This affects every commit since `1296bd3e`, where the test was added.
- **CHANGED:** both links are now plain file names.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex.test.js`, "resolve in AGENTS.md, README.md, docs/, skills/ and egm-reviews/": red in clean copies of `59cee8ed`, `6c1ced87` and `9b418594`, green in a fresh clone with this change.
- **EXECUTED:** `npm run test:coverage` in a fresh clone with this change: exit 0, 456/456 suites, 5,544 passed, 13 skipped; lines 98.51%, statements 97.05%, functions 97.80%, branches 85.46%. Two earlier clone runs failed because of the test setup, not the repository: a symlinked `node_modules` (root hygiene test), then a missing `app/fiori-app/node_modules` (seven label suites). `npm run lint` exit 0; `npm run scan:secrets` 0 findings.
- **CORRECTION:** the earlier entries of today report a green full suite. That was true only in this working folder; a fresh checkout failed on this link test.
- **LIMIT:** the link test accepts a link to an ignored file when that file exists locally, so this can happen again. Not changed.
- **NOT VERIFIED:** the CI run itself. **NEXT:** owner approves the push of `stable`.

### 2026-12-25 12:03 IST — Review fixes, lock guard and UI fix committed in local `stable` — PASS (commits only; not pushed, not deployed)

- **CHANGE:** three commits, approved by the owner: `59cee8ed` (CSS classes), `6c1ced87` (lock guard with its tests and `ARCHITECTURE.md`), and the commit that holds this entry (review fixes of the rules and this file). The three entries below still say "uncommitted"; this entry corrects them.
- **FINDING:** the files were staged by the Antigravity IDE (`git add -A` at 11:57:19 and 12:01:26 in its Git log). Who triggered it is UNKNOWN.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the full suite on the same code before the commits: 456/456 suites, 5,544 passed, 13 skipped; unit lines 98.14%; `npm run lint`, the UI5 lint and `npm run scan:secrets` clean. After it only this file changed.
- **NOT VERIFIED:** real SAP, the browser and CI. No SAP call was made.
- **NEXT:** owner approves the push of `stable`.

### 2026-12-25 11:57 IST — Two CSS classes without a rule removed from three PM views — PARTIAL (local, uncommitted, not checked in a browser)

- **ROOT CAUSE:** the PM redesign (`86230319`, `2d10d176`) put the classes `pmTouchBtn` and `pmStatusChip` on buttons, but `style.css` never defined them. `test/unit/controller/uiConsistency.test.js` failed on the first one; `pmStatusChip` was hidden behind it.
- **CHANGED:** both classes removed from `MaintenanceOrders.view.xml`, `MaintenanceNotifications.view.xml` and `InstalledEquipment.view.xml`. No style is lost: no rule, script or test used them, and `.pmTouchPage .sapMBtn` already gives every button on these pages the 44px phone height.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/controller/uiConsistency.test.js` ("every custom CSS class used in a view is defined in style.css"); red before, green now.
- **EXECUTED:** `npm run test:coverage` exit 0: 456/456 suites, 5,544 passed, 13 skipped; lines 98.53%, statements 97.07%, functions 97.80%, branches 85.47%. Unit only: 406/406 suites; lines 98.14%, statements 96.38%, functions 95.58%, branches 84.32%. `npm run lint` and the UI5 lint exit 0; `npm run scan:secrets` 0 findings; `git diff --check` clean.
- **NOT VERIFIED:** the three pages in a browser (Playwright browser not installed). No SAP call was made.
- **ROLLBACK:** revert the three views. **NEXT:** owner approves the commit.

### 2026-12-25 11:56 IST — The SAP connection user can no longer be locked from the app — PARTIAL (local, uncommitted, not deployed, not tried with SAP)

- **ROOT CAUSE:** `UserManagementAdapter.getConnectionUser()` resolved the RFC settings with the caller's SAP session, so in a self-hosted user request it returned the signed-in administrator. The guard in `lockUser` then compared with the wrong name. The user list had the same wrong value for its "protected" mark.
- **CHANGED:** `srv/integration/s4hana/admin/UserManagementAdapter.js`: the lookup passes `allowSystemCredentials: true`. It only reads settings and makes no SAP call; the lock itself still runs in the administrator's own SAP session. `docs/architecture/ARCHITECTURE.md` lists this use.
- **EFFECT:** the admin user list, detail, lock and unlock answer 503 when the connection user cannot be read (for example `S4_USERNAME` or `S4_PASSWORD` missing). The guard fails closed.
- **TEST DECISION:** TEST ADDED — `test/unit/admin/userManagementAdapterLock.test.js`, two tests with a real session and a real `RfcClient`, node-rfc faked. Without the fix the first one fails: the lookup returns `ADMIN1` and `TECH_USER` is locked.
- **EXECUTED:** the lock test file 15/15. Admin unit and integration suites 38/38. `npm run lint` exit 0; `npm run scan:secrets` 0 findings; `git diff --check` clean. `npm run test:coverage`: **exit 1**, 455/456 suites, 5,543 passed, 13 skipped, 1 failed; lines 98.53%, statements 97.07%, functions 97.80%, branches 85.47%. Unit only: 405/406 suites, the same failure; lines 98.14%, statements 96.38%, functions 95.58%, branches 84.32%.
- **OLDER FAILURE, NOT CHANGED:** `test/unit/controller/uiConsistency.test.js` (`pmTouchBtn` not defined in `style.css`) fails the same way on `2d10d176`.
- **NOT VERIFIED:** real SAP and the browser. The Playwright browser is not installed on this machine. No SAP call was made.
- **ROLLBACK:** revert the one-line change; no data or schema change.
- **NEXT:** owner approves the commit; fix the red UI test before a pull request.

### 2026-12-25 11:51 IST — Review fixes: rule wording and open points restored — PASS (documentation only; uncommitted, not pushed)

- **WHY:** An independent read-only review of `1296bd3e` said "do not push": open points were visible only in the archive, and `AGENTS.md` had lost some qualifiers. The owner asked to fix the findings.
- **RULES:** `AGENTS.md`: lost qualifiers restored, "missing tests are never silently treated as not applicable" restored, the test skill is read before writing tests, force-push and branch deletion need approval, named skills are binding. `skills/sap-ui5/SKILL.md`: fallback when ui5-mcp fails. `skills/sap-test-validation/SKILL.md`: the coverage gate applies to code and test changes. "Go" is per call in `docs/sap-test-classification.md`. `docs/deployment/docker.md` names the approval rule.
- **STATUS:** Open points restored to Next Steps with archive line numbers. Two carried-over points corrected and six stale next steps annotated.
- **NOT FIXED:** the lock guard, the personal data and the other code findings; they need a code or data change, which the owner excluded from this task.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `docsIndex`, `codexInstructionBudget`, `repoHygiene`, `skillLinks`.
- **SAP:** no SAP call. **DATABASE:** no change. **COMMIT / PUSH / DEPLOY:** none.
- **VALIDATION (2026-12-25 11:51 IST):** the eight documentation and hygiene suites: 96/96 tests passed; `npm run lint` exit 0; `npm run scan:secrets` 0 findings; `git diff --check` clean. `AGENTS.md` is 15,717 bytes. Not run: full Jest suite, UI5 lint, E2E.
- **NEXT:** owner approves the commit, then the push of `stable`.

### 2026-12-25 11:43 IST — Correction: PM responsive redesign is PARTIAL, committed and pushed

- **CHANGE:** Corrects two older notes, which stay unchanged. The Current Status line of 2026-12-25 11:30 IST says "PASS for UI scope (local, uncommitted, not pushed)"; the log entry of 2026-12-25 11:20 IST says PARTIAL and "uncommitted, not pushed".
- **CORRECT STATUS:** PARTIAL. The Playwright E2E suites for the changed PM screens were not run (the Playwright browser is not installed on this machine). Commits `86230319` and `2d10d176` hold the work and are in `origin/stable`.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/repoHygiene.test.js`; this is a status correction only.
- **NEXT:** Install the Playwright browser and run the PM E2E suites before calling the redesign PASS.

### 2026-12-25 11:43 IST — Project rules aligned, documentation index added, WORKSTATUS.md rotated — PASS (documentation only; committed in local `stable`, not pushed)

- **WHY:** The owner asked for one rule in one place, a shorter `AGENTS.md`, and a clear approval rule; the edit list was approved with "exec".
- **RULES:** `AGENTS.md` went from 23,549 to 15,183 bytes. New: no commit, push, merge, pull request or deployment without the owner's approval for that action. The SAP write "go", secrets, data safety, stop rule and "no test = no completion" stay in the file. Details moved to `skills/sap-test-validation/SKILL.md` ("Test layers", "Pre-report gate") and `docs/INDEX.md` ("Where new files go"). Duplicates and contradictions removed in the skills, `skills/README.md` and `docs/architecture/STANDARD.md` (`TableSelectDialog` for every value help; four known `SelectDialog` places recorded, not changed).
- **DOCS:** New `docs/INDEX.md`. `README.md`, `docs/deployment/docker.md`, `docs/release-evidence-checklist.md`, `docs/runbooks/rollback-and-reconciliation.md`, `docs/architecture/ARCHITECTURE.md`, ADR-0002 and ADR-0005 corrected against the code. All ten files in `docs/architecture/transformation/` are marked as proposed or snapshot. Eight broken links fixed.
- **ROTATION:** 313 log entries, the status notes up to 2026-12-19 and nine closed next steps moved verbatim to `docs/archive/WORKSTATUS-archive-2026-12-19.md`. Kept plus moved bytes equal the original 1,021,361 bytes. The secret scan passed before the move, because it skips `docs/archive/`.
- **TEST DECISION:** TEST ADDED — `test/unit/tools/docsIndex.test.js` (index complete, status and "read when" present, links resolve).
- **PROPOSED CHECKS (not built; owner decides):** (1) test: `AGENTS.md` under 16,000 bytes; (2) test: no new `SelectDialog` outside the four known places; (3) test or ESLint rule: S/4 clients only in `srv/integration/s4hana/`; (4) test: the MCP server versions are the same in all agent configurations; (5) CI: unit-only line coverage above 98%; (6) GitHub ruleset: merge commits only; (7) CI: a pull request that changes code also changes `WORKSTATUS.md`; (8) agent permission settings: ask before `git commit`, `git push` and deployment commands; (9) test: new files only in the documented folders.
- **SAP:** no SAP call. **DATABASE:** no change. **COMMIT:** in local `stable`, approved by the owner on 2026-12-25. **PUSH / DEPLOY:** none.
- **VALIDATION (2026-12-25 11:44 IST):** `npx jest codexInstructionBudget repoHygiene skillLinks e2eCoverageMatrix deployScope scanSecrets noGiQueueGuard docsIndex`: 8/8 suites, 96/96 tests passed. The new test was also run against a deliberately broken index and failed as intended (missing document, missing "read when", broken link). `npm run lint`: exit 0. `npm run scan:secrets`: 1,522 files, 0 findings. `git diff --check`: clean.
- **NOT RUN:** full Jest suite, UI5 lint, E2E and builds, because no application code changed. The status words in `docs/INDEX.md` come mostly from each document's own header, not from a check against the code.
- **NEXT:** Owner approves the push of `stable`.

### 2026-12-25 11:20 IST — Full PM Module responsive/mobile-friendly redesign — PARTIAL (local, uncommitted, not pushed)

- **CHANGE:**
  - **Lists (`MaintenanceOrders.view.xml`, `MaintenanceNotifications.view.xml`, `style.css`):** Added phone-only full-width `Load More` button (`pmPhoneLoadMore`) and hid First/Prev/Next/Last bar on `<= 599px` (`pmDesktopPager`).
  - **PM Dashboard (`Dashboard.view.xml`, `Dashboard.controller.js`):** Added 5 permission-gated quick action buttons (`Report a Problem`, `Create Order`, `Orders`, `Notifications`, `Equipment`) and fixed `NumericContent` 4-digit count truncation (`truncateValueTo="10"`).
  - **Installed Equipment (`InstalledEquipment.view.xml`, `InstalledEquipment.controller.js`, `EquipmentFilterDialog.fragment.xml`):** Shared list layout, zero fixed column widths with pop-in, Plant Filter dialog, `PmListState` persistence, clear error/empty + Retry, phone `Load More`, `.pmTouchPage` >=44px targets.
  - **Order Detail (`MaintenanceOrderDetail.view.xml`):** Applied `.pmTouchPage`, removed all fixed column widths on Operations/Components/Drawings/Partners tables with `minScreenWidth` + `demandPopin="true"` + `popinDisplay="Inline"`, renamed sections to `Overview` and `Drawings`.
  - **Create Forms (`CreateMaintenanceOrder.view.xml`, `CreateMaintenanceNotification.view.xml`):** Essential required fields open by default, optional fields collapsed in `Panel expandable="true" expanded="false"`, fixed `<Page><footer><OverflowToolbar>` with Cancel/Reset/Submit.
  - Added new shared PM i18n keys to `i18n.properties` and `i18n_en.properties`.
- **TEST DECISION:** TEST ADDED (`test/unit/pm/installedEquipmentController.test.js`).
- **VALIDATION:**
  - `npx jest test/unit/pm/ test/unit/tools/e2eCoverageMatrix.test.js test/unit/tools/repoHygiene.test.js`: PASS (27/27 suites, 314/314 tests).
  - `npm run lint`: PASS.
  - `npm --prefix app/fiori-app run lint`: PASS (`Success! No findings detected.`).
  - `git diff --check`: PASS.
  - Browser AFTER screenshots & live check across all 7 PM screens: **PASS** — zero console errors/warnings, zero horizontal scroll (`docOverflow: false`), full counts `57509`/`52283` on Dashboard, phone `Load More` (279×50px) with desktop pager hidden on Orders/Notifications/Equipment, Order Detail `opwrapper` overflow fixed (169px → 0px) with clean 5 sections (`OVERVIEW`, `OPERATIONS`, `COMPONENTS`, `DRAWINGS`, `PARTNERS`), Create forms open `Required Details` / collapsed `Optional Details` / fixed bottom footer.
  - Final double-check (2026-12-25 11:30 IST): **PASS** — `Create Notification` footer @ 360px shows `Create Notification` (`162×50px`) directly; `Installed Equipment` @ 360px shows `Report` (`79×50px`, zero clipping); `#/pm/maintenance-orders` & `#/pm/maintenance-orders/4000057846` @ 768px confirm compact `32px` density and `0px` overflow (`opwrapper` `703/703`); `i18n.properties` / `i18n_en.properties` exact key parity; zero console errors/warnings.
  - **NOT VERIFIED:** Live SAP write actions (disallowed by write-gate) and Playwright `verifyPmScreens.e2e.js` (Chromium binary `chromium_headless_shell-1200` not installed).
- **NEXT STEP:** Review uncommitted diff and commit when ready.

### 2026-12-25 11:06 IST — PM Maintenance Orders & Notifications responsive/mobile-friendly UI redesign — PARTIAL (local, uncommitted, not pushed)

- **REASON:** Make `#/pm/maintenance-orders` and `#/pm/maintenance-notifications` simple, responsive, and mobile-friendly across 360px, 768px, and 1440px (UI-only, standard SAPUI5/Fiori controls, no backend/SAP/auth/dependency changes).
- **CHANGE:**
  - Added `app/fiori-app/webapp/modules/pm/PmListState.js` (shared priority text/state, `dd-MM-yyyy` date formatter, count formatter, OData string encoder, active filter counter, and in-memory filter/search/page persistence across navigation).
  - Added `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/OrderFilterDialog.fragment.xml`, `app/fiori-app/webapp/modules/pm/maintenance-notification/fragment/NotificationFilterDialog.fragment.xml`, and `app/fiori-app/webapp/modules/pm/maintenance-notification/fragment/NotificationDetailDialog.fragment.xml`.
  - Updated `MaintenanceOrders.view.xml`, `MaintenanceOrders.controller.js`, `MaintenanceNotifications.view.xml`, and `MaintenanceNotifications.controller.js` to share one layout and label set: header with single `Emphasized` primary CTA, top `SearchField` + `Filters (N)` dialog button + `Refresh`, wrapping quick status filter chips, explicit loading/empty/error states with Retry and Clear Filters buttons, 6 key table columns only (Number, Description, Equipment, Priority, Status, Date), row navigation to detail, and filter/search state restoration on back. Removed fixed `176px` inline Actions column on Notifications and auto-opening `startSuggestion="0"` on Orders Plant filter.
  - Updated `CreateMaintenanceOrder.view.xml` (moved hardcoded labels to i18n, added `pmTouchPage`) and `CreateMaintenanceNotification.view.xml` (added `pmTouchPage`).
  - Added scoped `.pmTouchPage` / `.pmTouchDialog` / responsive styles in `app/fiori-app/webapp/css/style.css` for >=44px touch targets and clean wrapping on mobile/tablet.
  - Added shared PM i18n keys to both `app/fiori-app/webapp/i18n/i18n.properties` and `app/fiori-app/webapp/i18n/i18n_en.properties`.
- **TEST DECISION:** TEST ADDED (`test/unit/pm/pmListState.test.js`, `test/unit/pm/maintenanceNotificationsController.test.js`) and TEST UPDATED (`test/unit/pm/maintenanceOrdersController.test.js`).
- **VALIDATION:**
  - `npx jest test/unit/pm/ test/unit/tools/e2eCoverageMatrix.test.js test/unit/tools/repoHygiene.test.js`: PASS (26/26 suites, 311/311 tests).
  - `npm run lint`: PASS.
  - `npm --prefix app/fiori-app run lint`: PASS (`Success! No findings detected.`).
  - `git diff --check`: PASS.
  - Browser BEFORE screenshots captured at 360px, 768px, 1440px for both pages.
  - Browser AFTER screenshots & live read-only check (after fixing `buttons` aggregation in both filter dialogs and replacing `ObjectIdentifier` with `Text` in `NotificationDetailDialog` `ColumnLayout` form): **PASS** at 360px, 768px, and 1440px — zero horizontal scroll, zero clipped toolbars, zero Plant auto-open dropdown, exact 6 columns, all app buttons >=44px, and all 3 dialogs (`pmMaintOrdersFilterDialog`, `pmMaintNotifsFilterDialog`, `pmMaintNotifDetailDialog`) open/close cleanly with zero console errors.
  - Updated `test/e2e/pm/verifyPmScreens.e2e.js` to assert the new 6-column table layout (Number, Description, Equipment, Priority, Status, Date) instead of the removed Plant/Functional Location columns; ESLint + `git diff --check` PASS.
  - **NOT VERIFIED:** Live create/update/lifecycle SAP write actions (disallowed by write-gate), error/empty states against a failing backend in browser, and running `verifyPmScreens.e2e.js` (Playwright Chromium `chromium_headless_shell-1200` is not installed in this environment).
- **NEXT STEP:** Review uncommitted diff and decide whether to commit; run `npx playwright install` then `node test/e2e/pm/verifyPmScreens.e2e.js` if you want automated Playwright confirmation.

### 2026-12-22 14:14 IST — Coverage gate measured, orders due item filter tested — PASS (tests only, local, not pushed)

- **REASON:** the entries of 13:48 to 14:09 left the unit coverage open. The measurement showed that the new item and schedule line filters of orders due had no test.
- **TEST DECISION:** TEST ADDED in `test/integration/sdRawFilter.test.js`.
- **VALIDATION:** unit tests alone: lines 98.14% (gate above 98%: PASS), statements 96.38%, branches 84.32%, functions 95.58%. This run ended with exit 1 because the threshold for functions in `srv/authorization` (90%) is set for the complete suite; unit tests alone reach 88.91%. Complete suite with the thresholds of `jest.config.js`: exit 0, 453/453 suites, 5525 tests PASS, 13 skipped; lines 98.53%, statements 97.07%, branches 85.47%, functions 97.8%. ESLint on the test file PASS.

### 2026-12-22 14:12 IST — Customer returns: the whole list in the order the screen asks for — PARTIAL (local, not deployed, not tried with SAP)

- **CHANGE:** `customerReturn.handler.js` sorts by the requested `$orderby` (return date, then number) also without a search. It reads all returns for this, as the search and the figures of the same page already do. This takes back the SAP-side page of audit fix 5 (2026-12-18) for requests with `$orderby`; that check counted 186 returns. This closes the BLOCKED item of 14:09: the SAP metadata is not needed.
- **RISK:** each page of the list now reads all returns; the read time with SAP was not measured.
- **TEST DECISION:** TEST UPDATED `test/integration/sdRawFilter.test.js` (with and without a search).
- **VALIDATION (local, no SAP):** complete Jest suite in three shards: 453/453 suites, 5524 tests PASS, 13 skipped. SAP-free browser suites 11/11 PASS. Page sweep, 25 addresses: no "undefined". ESLint, secret scan, `git diff --check` PASS.

### 2026-12-22 14:09 IST — Customer returns: search results in the order the screen asks for — PARTIAL (local, not deployed, not tried with SAP)

- **CHANGE:** with a search the server holds all rows, so `customerReturn.handler.js` now sorts them by `$orderby` before the page is cut. Without a search SAP cuts the page and still sorts by number.
- **BLOCKED:** whether SAP can sort `CustomerReturnDate` is Not verified. One READ-ONLY GET of `SD_F2651_CRT_CREATE_SRV/$metadata` was prepared and refused by the permission check of the agent's environment; no SAP call was made.
- **TEST DECISION:** TEST UPDATED `test/integration/sdRawFilter.test.js`.
- **VALIDATION (local, no SAP):** complete Jest suite in three shards: 453/453 suites, 5523 tests PASS, 13 skipped. ESLint PASS. Page sweep, 25 addresses: no "undefined". The SAP-free browser suites last ran at 14:06, before this change.

### 2026-12-22 14:06 IST — Filters that were ignored, detail pages without data, dashboard tiles, unknown addresses — PARTIAL (committed in local `stable`, not pushed, not deployed, not tried with SAP)

- **REQUEST:** "Next Find and fix. Until All Fix Don't Stop." Taken: the open filter item, the detail pages, unknown addresses, the remaining READ handlers and the open items of this file that need nobody else.
- **FIXED 1, maintenance order:** when the order could not be read, Release, Schedule, TECO, Set Cost Center, Add Operation, Add Component and Upload Drawing stayed active and could have changed an order the user never saw. They now need the loaded order.
- **FIXED 2, ignored filters:** customer invoices, customer returns and orders due dropped a filter they do not know and answered with too many rows. New `assertFilterSupported` (`srv/common/filterUtils.js`) answers 400. Orders due also apply `SalesOrderItem` and `ScheduleLine` now.
- **FIXED 3, sorting:** orders due ignored the sort order the screen asks for (goods issue date, then order). New `applyOrderBy` sorts before the page is cut. Shipping points and the two lists for a delivery without reference apply filter and sort order too.
- **FIXED 4, `in`:** `cqnFilterEvaluator.js` did not know `in` and dropped it with every condition after it.
- **FIXED 5, material search:** `MaterialName` inside a nested filter was sent to SAP unmapped (`salesInquiryCatalogReader.js`). Found by reading the code.
- **FIXED 6, "undefined":** handling unit and packing instruction showed "undefined" in title and figures when SAP gave no data.
- **FIXED 7, dashboard:** tiles that could not load, and the create tiles, showed 0. They show no figure now.
- **FIXED 8, unknown address:** the dashboard opened with tiles that loaded forever. The address is now replaced by the dashboard's own.
- **CHECKED, NOTHING TO DO:** `docs/architecture/ARCHITECTURE.md` already describes `SupplierDrawing`.
- **BEHAVIOUR CHANGE FOR API CALLERS:** 400 where too many rows came back before. The filters the three screens send are covered by tests.
- **TEST DECISION:** TEST ADDED `test/unit/frontend/detailPageNotLoaded.test.js`; TEST UPDATED `sdRawFilter.test.js`, `filterUtils.test.js`, `cqnFilterEvaluatorExtra.test.js`, `componentAuthGate.test.js`, `themeService.test.js`, `salesInquiryCatalogReaderEdges.test.js`.
- **VALIDATION (local, no SAP):** complete Jest suite in three shards: 453/453 suites, 5522 tests PASS, 13 skipped. SAP-free browser suites 11/11 PASS. Page sweep in Chromium, 25 addresses: no "undefined", no page errors, no 4xx answers. ESLint, UI5 linter, secret scan, `git diff --check` PASS. The first run of the new view test failed on its own button pattern; corrected.
- **NOT VERIFIED:** real SAP, the server, pages with real data; unit line coverage was not measured.

### 2026-12-22 13:57 IST — List filters: one value per field, or a clear refusal — PARTIAL (local, not committed, not deployed, not tried with SAP)

- **REQUEST:** "Next Find and fix". Taken: the open item of 13:55.
- **REPRODUCED (HTTP, SAP mocked):** sales orders, sales inquiries, customer invoices and customer returns answered `X eq '1' or X eq '2'` with document 1 only, and `not (X eq '1')` with document 1, the opposite. For sales orders and inquiries every further condition next to the key was ignored too.
- **CAUSE:** `extractFilterParam` (`srv/common/filterUtils.js`) took the first `field eq value` it found in the parsed filter or in the URL, whatever stood around it.
- **CHANGE:** it reads the parsed filter with its nesting. A comparison under `or` or `not`, an `in` list, or two different values for one field give 400 "The filter on ... is not supported". New `extractKeyLookup`: sales orders and inquiries read one document only when the filter is nothing but the key; any other filter goes to the list read as a whole. The URL is read only when CAP gives no parsed filter.
- **BEHAVIOUR CHANGE FOR API CALLERS:** invoices, returns and orders due answer 400 where they gave wrong rows before. The screens send single values joined with `and` (checked in their filter code) and are not affected.
- **TEST DECISION:** TEST ADDED in `test/unit/common/filterUtils.test.js` (9) and `test/integration/sdRawFilter.test.js` (5, five entities over HTTP).
- **VALIDATION (local, no SAP):** complete Jest suite in three shards: 452/452 suites, 5500 tests PASS, 13 skipped. SAP-free browser suites 11/11 PASS. ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** real SAP, the server, unit line coverage.

### 2026-12-22 13:55 IST — Reads in one `$batch` fail independently; sales order list fallback — PARTIAL (commit `069d67b8` in local `stable`, not pushed, not deployed, not tried with SAP)

- **REQUEST:** "Next Find and fix". Read as: find the next browser errors and fix them. All 21 routes without a key were opened in Chromium on the isolated server (no SAP).
- **FOUND AND FIXED 1:** CAP stops a multipart `$batch` at the first error, so one failed value help cancelled all later ones of the page (47 log lines "HTTP request was not processed because the previous request failed"). `srv/common/readOnlyBatch.js` (new, registered in `server.js` after the CSRF check) adds `Prefer: odata.continue-on-error` when every part is a `GET`. A batch with a write, such as invoice release or cancel, still stops at the first error; a 401 still stops every batch.
- **FOUND AND FIXED 2:** `salesOrderReader.js` took the builder method `query.where` of a CAP query for a filter. The HTTP fallback of the sales order list therefore always failed without a filter and hid the SAP error.
- **FOUND AND FIXED 3:** `_cqnWhereToODataFilter` skipped nested expressions and lists and could send SAP a broken filter. Nested expressions are translated; for a part it does not know it gives no filter, and the reader refuses.
- **FOUND, NOT CHANGED:** see Next Steps, filter with `or` on the key.
- **TEST DECISION:** TEST ADDED `test/unit/common/readOnlyBatch.test.js`, `test/integration/readOnlyBatch.test.js`, two tests in `salesOrderAdapterRead.test.js`.
- **VALIDATION (local, no SAP):** the same page sweep afterwards: 0 cancelled reads, 0 filter errors, 0 page errors; the remaining errors come from the missing SAP connection. Complete Jest suite in two shards: 452/452 suites, 5486 tests PASS, 13 skipped. SAP-free browser suites 11/11 PASS. ESLint, UI5 linter, secret scan, `git diff --check` PASS. This run also covers the CSRF change of 13:48.
- **NOT VERIFIED:** real SAP, the server, detail pages with a key; unit line coverage was not measured.

### 2026-12-22 13:48 IST — Frontend: CSRF token before the first `$batch` of each OData model — PARTIAL (commit `069d67b8` in local `stable`, not pushed, not deployed)

- **REPORTED:** the owner saw `403 (Forbidden)` on `$batch` of outbound delivery, customer invoice, sales order and purchase order on the server.
- **CAUSE:** UI5 sends its first `$batch` with `X-CSRF-Token: Fetch`; `srv/auth/csrf.js` refuses it with 403 `Required`; UI5 then gets a token (`HEAD`) and repeats the request. No data was missing because of it, but each model showed one 403 per page load.
- **CHANGE:** `app/fiori-app/webapp/Component.js` registers a UI5 security token handler (`sap/ui/security/Security`) when the file loads; all models share one token request of `ODataClient`. When no token can be read, the handler returns `Fetch`, which is the earlier behaviour. The server check is unchanged.
- **FIRST ATTEMPT FAILED:** registered in `init()`, the handler had no effect: UI5 creates the manifest models in the component's constructor. Found in the browser check, not by the unit test; the unit test now covers it.
- **TEST DECISION:** TEST ADDED in `test/unit/controller/componentAuthGate.test.js` (2); TEST UPDATED `test/unit/controller/themeService.test.js` (stub for the new dependency; it failed once without it).
- **VALIDATION (local, no SAP):** Chromium with a real session cookie on the isolated server, sales orders, purchase orders, invoices, orders due: before 403, `HEAD` 200, `$batch` 200; after `HEAD /odata/v4/auth/` 200 and `$batch` 200, no 403; with the token request blocked the earlier sequence, `$batch` 200. This check was a temporary script, not in the repository. SAP-free browser suites 11/11 PASS. Jest `test/unit/controller`, `frontend`, `tools`, `auth` and `csrfSession.test.js`: 136/136 suites, 1462/1462 tests PASS after the stub was added. ESLint, UI5 linter, secret scan and `git diff --check` PASS.
- **NOT VERIFIED:** the server; the other OData models in the browser; the complete Jest suite.

### 2026-12-22 13:38 IST — `main` (`1468b68b`) deployed to `sapserver` by manual start — PASS

- **REQUEST:** the owner asked for the start of the run and approved `sapserver-production`. First real use of `deploy_to_sapserver`.
- **BEFORE:** run `51005327989` of PR 90 skipped the deployment, as intended: no runtime file among 7 changed files. The build tool update of PR 86 was still missing on the server.
- **BACKUP:** 13:31, `db-2026-12-22-1331.dump.age` and `config-2026-12-22-1331.tgz.age` on the server; no restore tested.
- **RESULT:** run `51006126861`: all required checks passed, deployment job successful. `/opt/sap` moved from `dabf2cfa` to `1468b68b`; backend and proxy restarted, backend healthy, `/health/ready` `UP`, HTTPS start page 200, no error line in the backend log at 13:37.
- **TEST DECISION:** TEST NOT POSSIBLE for the sign-in: it needs a personal SAP password.
- **CONFIRMED BY THE OWNER (2026-12-22 13:38 IST):** sign-in and one list work on the server.
- **NOT VERIFIED:** an automatic deployment by a merge.
- **ROLLBACK:** the previous image has the tag `saps4hana-fullstack:before-update` (`docs/deployment/docker.md`).

### 2026-12-22 13:28 IST — CI: duplicate run on pushes to `development` removed — PARTIAL (not committed, not tried on GitHub)

- **OWNER DECISION:** "Remove duplicate".
- **REASON:** a push to `development` and the pull request from it into `main` test the same commit (example `8259b588`: runs `51002782634` and `51002996186`). A release then needs three runs instead of four; expected saving about 20 billed minutes, not measured.
- **CHANGE:** `.github/workflows/ci.yml`: `push` only for `main`. Pull requests into `development` and `main`, manual runs and all gates are unchanged.
- **CHECKED ON GITHUB (read only):** the rules of both branches allow changes only through a pull request that is up to date and has passed `Build, Test & Validate` and `Browser E2E, SAP-free suites (PR gate)`. `main` has its own Jest cache, which pull requests may read.
- **DOCS:** `docs/deployment/docker.md`.
- **TEST DECISION:** TEST UPDATED `e2eRunner.test.js`: push only for `main`; pull requests into `development` and `main` must run the gates.
- **VALIDATION (local):** `test/unit/tools` 393/393, ESLint for `test/unit/tools`, secret scan, `git diff --check` PASS; `actionlint` shows the same three findings as before. The other suites were not run: no application file changed.
- **KNOWN LIMIT:** a problem on `development` shows only when the pull request into `main` is opened.
- **ALSO:** PR 89 (automatic start of the deployment) is merged into `development` (`0d1cb201`), not in `main`.
- **ROLLBACK:** revert the commit.
- **NEXT:** commit, pull request from `stable` into `development`, then `main`.

### 2026-12-22 13:18 IST — Automatic start of the deployment restored — PARTIAL (committed in `stable`, not in `main`, not tried on GitHub)

- **OWNER DECISION:** "Bring back automatic". Replaces the entry of 12:33 (commit `46b6d557`).
- **CHANGE:** `.github/workflows/ci.yml`: a push to `main` that changes runtime files starts `deploy-sapserver` after all gates; the job waits for the approval of `sapserver-production`. That approval was never removed (checked on GitHub: required reviewer is the owner, unchanged since 2026-12-17).
- **KEPT:** the manual start with `deploy_to_sapserver`, only for the owner on `main`. `deployScope.js` compares only with the previous `main`, so a rejected, failed or missed release needs it.
- **ADDED PROTECTION:** a push does not deploy while the repository is private, because GitHub asks for no approval there below the Enterprise plan.
- **DOCS:** `docs/deployment/docker.md` (also the "Branch flow" line, which had stayed wrong), `saps4hana-session-loss-on-deploy-2026-12-19.md` (SD-02), comment in `tools/docker/deployScope.js`.
- **TEST DECISION:** TEST UPDATED `deployScope.test.js` (real conditions for push, private repository, other branch, other user, missing tick) and `e2eRunner.test.js`.
- **VALIDATION (local):** `test/unit/tools` 393/393, ESLint for `tools` and `test/unit/tools`, secret scan, `git diff --check` PASS; `actionlint` shows the same three findings as before. The other suites were not run: no application file changed.
- **NOT VERIFIED:** a real automatic or manual deployment on GitHub with this version.
- **ALSO TODAY:** the repository setting "Allow auto-merge" is on (owner's request). PR 87 is merged into `development`, PR 88 into `main` (`64b02cc8`, CI run `51003144323` passed). Backup on the server at 13:14, database and configuration files present, no restore tested. Nothing deployed since `dabf2cfa`.
- **ROLLBACK:** revert the commit.
- **NEXT:** commit, pull request from `stable` into `development`, then `main`.

### 2026-12-22 13:08 IST — Dependabot fixes released to `main` — PASS (`main` CI run still going at the time of this entry)

- **MERGED:** PR 85 into `development` (`421617c0`), PR 86 into `main` (`b509f0ff`, merged by the owner). All checks of PR 86 passed (run `51001273819`).
- **RESULT:** GitHub shows the 10 alerts 1, 2, 26, 30, 63, 118, 121, 123, 124 and 153 as fixed; no Dependabot alert is open.
- **CHANGE:** only this file.
- **TEST DECISION:** TEST NOT POSSIBLE: a release record, no code.
- **NOT VERIFIED at that time:** the result of the CI run for `b509f0ff`. It passed later (run `51001958768`).

### 2026-12-22 12:53 IST — CI: less waiting in the Jest, browser and coverage jobs — PASS on GitHub (commit `e0549d3f` in `stable`, not in `development`)

- **REQUEST:** optimize the whole CI workflow, not only the Jest shards.
- **BASELINE:** five GitHub runs with today's jobs (`50993437905`, `50993922067`, `50996299001`, `50996824475`, `50997358155`): 141 to 162 s, median 151 s, 21 to 23 billed minutes. In all five the path Jest shards plus `Build, Test & Validate` ended last, 9 to 29 s after the browser tests. A job waits 1 to 3 s for a machine.
- **FOUND:** the first test starts 14 to 16 s after the test command, against about 2 s locally with the image `postgres:18` (740 MB) already loaded. INFERRED: most of it is loading the image. `Build, Test & Validate` spends about 17 of its 32 s on the npm cache and 999 packages, but uses 8.
- **CHANGE, `.github/workflows/ci.yml`:** (1) `jest-shard`, `checks` and `e2e-shard` load `postgres:18` in the background during the installation. (2) The `ci` job installs only `tools/ci/package.json` (new, with lockfile); the list of test files comes from `checks` as artifact `jest-test-files`, and a missing list fails the job. (3) Jest's compiled files are kept in the GitHub cache per shard; pull requests only read it. (4) The browser jobs load only the headless Chromium.
- **NOT CHANGED:** tests, coverage limits, five shards, `fail-fast: false`, required check names, triggers, deployment, `sapserver` runner, manual SAP and browser runs (except (4)).
- **CHECKED, NO CHANGE:** `npm ci` without audit and funding messages is not faster. The Jest, `checks` and browser jobs need both installations. The two browser groups take equally long (run step 81 and 83 s median). UI5/MTA and Docker end long before the slowest job.
- **OWNER DECISION (2026-12-22 12:54 IST, "Keep it out"):** the distribution of the Jest files by duration stays out. The automatic number of shards is not built either. Reason: 139 s against 138 s on GitHub. New simulation from three runs, slowest shard: five shards by name 52 to 53 s, by duration 44 to 50 s; eight shards by name 36 to 43 s, by duration 29 to 38 s.
- **TEST DECISION:** TEST ADDED: image name and place of the background step, cache key and save rule, source of the test file list (`e2eRunner.test.js`), package versions equal to the root lockfile (`checkCoverage.test.js`).
- **VALIDATION (local):** five Jest shards 449 files, each once, 5,466 passed, 13 skipped; merged coverage limits PASS (lines 98.53%); performance 3/3. The real merge step of `ci.yml`: complete input exit 0; missing shard, missing result file, missing list, empty or wrong number of shards exit 1. Lists for 3, 5 and 8 shards hold every file once. SAP-free E2E 11/11 with only the headless Chromium of this Playwright version installed. ESLint, secret scan, dependency scan, `git diff --check` PASS. `actionlint`: the same three findings as before the change. Jest cache, one shard, two measurements: 20.9 and 19.7 s empty, 16.0 and 15.7 s filled.
- **MEASURED ON GITHUB (2026-12-22 13:07 IST), four manual runs one after another, all checks passed:** `51000045840` 152 s (empty Jest cache, does not count), `51000500113` 135 s, `51000902875` 133 s, `51001305323` 132 s. Median of the last three 133 s against 151 s; machine time 780 s against 928 s; 20 against 21 billed minutes. In the last run two shards waited 37 and 40 s for a machine.
- **WHERE THE TIME WENT (median per job step, before and after):** Jest shard step 70 and 47 s, performance step 22 and 12 s, browser group `other` 83 and 61 s, `role-matrix` 81 and 78 s, `Build, Test & Validate` 28 to 33 s and 9 to 10 s.
- **JEST CACHE, NOT PROVEN ALONE:** the shard steps add up to 265 s with an empty cache (one run) and 251, 239 and 218 s with a filled one. All runs tested the same commit, so this is the best case. Kept.
- **NOT VERIFIED:** a pull request that reads the cache of its base branch.
- **RISK:** the Jest cache is new storage on GitHub, five entries per push (about 7 MB each). `tools/ci/package.json` must follow the root lockfile; the test reports a difference.
- **ROLLBACK:** revert the commit. No schema, data or runtime change.
- **NEXT:** see Next Steps.

### 2026-12-22 12:42 IST — 37 Dependabot alerts for `tar` dismissed on GitHub — PASS

- **OWNER DECISION:** dismiss them ("Dismiss on GitHub"). Reason on GitHub: `tolerable_risk`, with a comment that names the blocker.
- **ALERTS:** root 127 to 136, 138 to 144, 149, 150; UI5 app 32, 34 to 41, 44 to 50, 59, 60. The vulnerable versions stay installed in the development tools.
- **TEST DECISION:** TEST NOT POSSIBLE: a setting on GitHub, no code.
- **STILL OPEN on GitHub:** the 10 alerts fixed in the entry below, until that change is in `main`.
- **ROLLBACK:** reopen the alerts on GitHub.

### 2026-12-22 12:41 IST — Dependabot alerts: 10 of 47 fixed, 37 for `tar` blocked upstream — PARTIAL (committed in `stable`, not in `main`)

- **REQUEST (owner):** fix all Dependabot alerts. GitHub showed 47 open (24 root, 23 UI5 app), all in development packages.
- **CHANGE:** `overrides` in `package.json` and `app/fiori-app/package.json`, both lockfiles refreshed: `css-what` 8.1.0, `minimatch` 11.0.21, `glob` 14.0.9, `sigstore` 5.0.3 (brings `@sigstore/core` 4.0.2; the root override for it is removed). `glob` is raised everywhere because `glob` 10 cannot work with `minimatch` 11, which no longer uses regular expressions. No package of the production installation changed.
- **BLOCKED, `tar` (19 alerts root, 18 UI5 app):** the fix is only in 8.x. An override to 8.1.12 was tried and removed: `pacote` failed with `this.dest.on is not a function`, because `tar.x()` returns no stream any more. The newest `pacote` (22.0.2) still requires `tar` `^7.4.3`; the install script of `mbt` 1.2.49 and `@sap/cds` 10.1.1 use the same stream. `@sap/cds-dk` 10.2.1 (newest) ships its own `tar` 7.5.22, which an override does not change.
- **USE OF `tar` HERE:** `@ui5/project` loads `pacote` only to download UI5 framework packages, and no `ui5*.yaml` has a `framework` section; the `mbt` install script unpacks the SAP release from GitHub. INFERRED: low risk; not proven for every tool path.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: Jest, SAP-free E2E and the UI5 build run on these packages.
- **VALIDATION:** three Jest shards 449 files, each once, 5,463 passed, 13 skipped; merged coverage limits PASS (lines 98.53%); performance 3/3; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, dependency scan, `git diff --check` PASS. Node 22.23.5 in Docker: `npm ci` for both lockfiles, UI5 build, `mbt` install and `css-what` through `require` work. `pacote` with the new `sigstore`: download, signature and attestation check, packing work. `npm audit` root: 13 findings (before: 52 on 2026-12-22 10:55), UI5 app: 11.
- **STILL OPEN in `npm audit`, no open Dependabot alert:** `pacote`, `parse5` (both lockfiles), `ws` inside `@sap/cds-dk`.
- **NOT VERIFIED:** CI on GitHub; closing of the 10 alerts, which happens only when the change is in `main`.
- **ROLLBACK:** revert the four package files and run `npm ci`; no schema or data change.
- **NEXT:** pull request from `stable` into `development`, then `main`. The `tar` alerts: see the entry above.

### 2026-12-22 12:33 IST — Deployment to `sapserver` starts only by hand — PARTIAL (committed in `stable`, not in `main`, not tried on GitHub)

- **REQUEST:** the owner asked for it, so that the repository can become private. There GitHub offers no required reviewers on the Free, Pro and Team plans.
- **CHANGE:** `.github/workflows/ci.yml`: new option `deploy_to_sapserver` of the manual start. `deploy-sapserver` runs only when the repository owner starts it on `main` with this option and all four gates passed. A push to `main` never deploys; `deploy-scope` only shows a notice when runtime files changed. The environment `sapserver-production`, its approval while the repository is public, the runner and the deployment script are unchanged.
- **DOCS:** `docs/deployment/docker.md` (steps for the owner), `saps4hana-session-loss-on-deploy-2026-12-19.md` (SD-02), comment in `tools/docker/deployScope.js`.
- **TEST DECISION:** TEST UPDATED: `deployScope.test.js` evaluates the real condition: owner on `main` with the option deploys; push, pull request, other branch, other user and a missing tick do not. `e2eRunner.test.js` updated.
- **VALIDATION (local):** `test/unit/tools` 388/388, ESLint, secret scan, `git diff --check` PASS; `actionlint` no syntax or expression error.
- **NOT VERIFIED:** a real manual deployment on GitHub.
- **KNOWN LIMIT:** in a private repository on the GitHub Free plan the environment rules do not apply. A person with write access could change the workflow in a branch and use the `sapserver` runner. Today only the owner has access.
- **ROLLBACK:** revert the commit; the automatic deployment then returns.
- **NEXT:** pull request from `stable` into `development`, then into `main`.

### 2026-12-22 12:31 IST — Release of PR 79 deployed, PR 81 and PR 82 merged, repository visibility checked — PARTIAL (server not checked after the deployment)

- **DEPLOYED:** the owner approved the second attempt of `main` run `50986858706`. The log shows `/opt/sap` moved from `8d6acf11` to `dabf2cfa`, database healthy, backend and proxy started, no error line.
- **MERGED:** PR 81 into `development` (`b2de91ba`), PR 82 into `main` (`fc5b6e6e`). `main` run `50994594170`: all checks passed; the deployment was skipped, as expected, because no runtime file changed.
- **CODE SCANNING:** no open alert.
- **REPOSITORY VISIBILITY (read only, owner decides):** the repository is public, has 0 forks, and its documents describe open security findings. GitHub's documentation says: on the Free, Pro and Team plans required reviewers work only in public repositories, and code scanning stops in a private repository without a paid licence. **Risk:** after a change to private, a merge of runtime files into `main` could deploy without the owner's approval. Needed first: another approval step, for example a deployment that is started by hand.
- **USE OF CI:** 301 runs of `ci.yml` since 2026-11-22. With 15 to 22 billed minutes per run that is at most about 4,500 to 6,600 minutes; shorter and cancelled runs make it less. Estimate, not a bill.
- **CHANGE:** only this file.
- **TEST DECISION:** TEST NOT POSSIBLE for the server: a sign-in needs a personal SAP password.
- **NEXT:** the owner checks the app, sends the `SAP_ALL` handover to SAP Basis and decides on the visibility.

### 2026-12-22 12:13 IST — CI: distribution of the Jest files by duration removed, exit code test added — PARTIAL (commit in `stable`, pull request and run on GitHub pending)

- **REQUEST:** independent diff review: 0 blockers, 7 findings, all accepted. The owner decided `exec remove` on 2026-12-22.
- **CHANGE:** removed `tools/ci/jest-sequencer.js`, `jest-timings.json`, `jestSequencer.test.js`, `testSequencer` in `jest.config.js` and `--write-jest-timings`. Reason: over 600 lines and a manual refresh without a measurable gain. Kept: five shards, the number of shards in one place, `check-test-files.js`, the report `ci-timings.js`.
- **DOCS:** `docs/deployment/docker.md`, `alternatives.md` (closed), `egm_lite_checklist.md` (measured result, reason, corrections).
- **TEST DECISION:** TEST ADDED in `ciTimings.test.js`: real exit codes of `check-test-files.js`. With a deliberately broken exit code the test fails.
- **VALIDATION (local):** five Jest shards 449 files, each once, 5,462 passed, 13 skipped; merged coverage limits PASS (lines 98.53%); real merge step of `ci.yml` exit 0; performance 3/3; ESLint, secret scan, dependency audit PASS; `actionlint` no syntax or expression error. The browser groups did not change.
- **MEASURED LATER:** the `development` run of PR 80 (`50992118757`, with distribution by duration) took 161 s, all checks passed. Slow single runs also happen with it.
- **NEXT:** pull request from `stable` into `development`, then into `main`. This release does not deploy: it changes no runtime file.
- **FOUND:** the waiting release of PR 79 (diagnostics limit) does not come with the next release either. `deployScope.js` compares only with the previous `main`, and that already contains those files. Checked with the real script: `runtime=false` for the next release, `runtime=true` for the failed run. The failed jobs of run `50986858706` were started again on 2026-12-22.

### 2026-12-22 11:59 IST — CI: Jest shards of about equal duration, check of the test files, run time report — PASS on GitHub, no measurable gain in total time (commit `0a9fc794`, PR 80 merged into `development`); the distribution by duration is removed again, see the entry above

- **REQUEST:** option B of `egm-reviews/ci-speed-up/alternatives.md`, approved with `exec` on 2026-12-22.
- **CHANGE:** `tools/ci/jest-sequencer.js` and `jest-timings.json` (split by duration, used through `jest.config.js`); `tools/ci/check-test-files.js` (every test file ran exactly once); `tools/ci/ci-timings.js` (report, refresh of the durations). `ci.yml`: the number of shards stands only in the matrix; the coverage job checks the number of results and the test files.
- **DOCS:** `docs/deployment/docker.md`, section "Automated CI/CD deployment".
- **TEST DECISION:** TEST ADDED: `jestSequencer.test.js`, `ciTimings.test.js`. TEST UPDATED: `e2eRunner.test.js`.
- **VALIDATION (local):** all Jest files with 3, 5 and 8 shards: 450 files, each once, 5,476 passed, 13 skipped, 0 failed; merged coverage equal (lines 98.53%, branches 85.37 to 85.38%). The real merge step of `ci.yml` ends with 0 for complete results and with 1 for a missing shard, a missing coverage file, an empty number and a doubled shard. `actionlint` 1.7.12 (`sha256:b1934ee5…`): no syntax or expression error; 3 notes on lines that did not change. ESLint, secret scan, dependency audit, performance 3/3 PASS. The browser groups did not change and run on GitHub.
- **MEASURED (GitHub, first split `dd3029b4`):** runs `50989220382`, `50989217396`, `50989733838`: 138, 168 and 136 s, median 138 s, 22 billed minutes. Before: 187, 199 and 186 s, median 187 s, 15 billed minutes.
- **FOUND, NOT CHANGED:** with a single Jest worker, one test in the group of shard 6 of 8 leaves exit code 1 although all tests pass. It happens without this change too. CI uses 4 workers and is not affected.
- **MEASURED (GitHub, this version):** runs `50990735881`, `50990727833`, `50991171904`: 138, 139 and 146 s, median 139 s, 22 billed minutes. All jobs passed; in each run 450 test files ran once and the coverage limits were met.
- **RESULT:** the split into more jobs saves about 48 s (median 187 to 139 s, 26%). The distribution by duration adds no measurable gain to the median (138 to 139 s). The difference between the fastest and slowest shard fell from 21 to 59 s to 11 to 19 s, and the slowest shard from a median of 109 to 104 s. The simulated gain of 14 to 17 s did not appear. Machine time rose from 683 to 942 s, billed minutes from 15 to 22.
- **NOT VERIFIED:** whether the smaller difference between shards lasts; three runs per version are few.
- **CORRECTION:** the first two runs of each version overlapped; only the third ran alone. Both median runs ended with the browser tests, so shorter Jest shards could not help there.
- **NEXT:** done, see the entry above.

### 2026-12-22 11:45 IST — CI performance, second round: evidence and options — IN PROGRESS (waits for the owner's choice; not committed)

- **REQUEST:** optimize the whole CI workflow (dynamic Jest shards, installs, browser suites, reporting) with EGM Lite.
- **CHANGE:** `egm-reviews/ci-speed-up/alternatives.md` only. No workflow change.
- **MEASURED:** three green runs of the old workflow: 186 to 198 s, 15 to 16 billed minutes. Simulated with real timings: distribution by duration makes the slowest of five shards 14 to 17 s shorter.
- **FAILED ON GITHUB:** `main` run `50986858706` (PR 79) in `test/postgres/databaseDeploy.test.js`: `Pool resource could not be acquired within 1s`. The deployment was skipped, so the diagnostics request limit is not on `sapserver`. The fix is in local commit `dd3029b4`, not pushed.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: `repoHygiene.test.js` (documents only).
- **DECISION (2026-12-22):** the owner chose option B. Checklist: `egm-reviews/ci-speed-up/egm_lite_checklist.md`.
- **REVIEW AND APPROVAL (2026-12-22):** independent review of the checklist: 0 blockers, 9 findings, all accepted. The owner approved the work with `exec`.
- **NEXT:** publish `dd3029b4`, measure it, then build option B. `stable` is one commit ahead of and four behind `origin/stable`.

### 2026-12-22 11:35 IST — Shorter GitHub CI runs: browser E2E in two groups, Jest in five shards — PARTIAL (in the `stable` working copy, not committed)

- **REQUEST:** the owner approved `egm-reviews/ci-speed-up/plan.md` with option A on 2026-12-22.
- **CHANGE:** `.github/workflows/ci.yml`: new job `e2e-shard` (groups `role-matrix` and `other`); `browser-e2e-sap-free` keeps the required name and fails unless both groups passed; `jest-shard` has five shards; new job `checks` (secret scan, dependency audit, ESLint, performance, smoke test), which `ci` also needs. No check was removed. The concurrency groups did not change (option A).
- **DOCS:** `docs/deployment/docker.md`, `docs/e2e-coverage-matrix.md` (also the missing SAP password prompt suite), `docs/sap-test-classification.md`.
- **TEST DECISION:** TEST UPDATED: `test/unit/tools/e2eRunner.test.js` (required jobs, moved steps); TEST ADDED there: every SAP-free suite runs in exactly one group, and the browser gate is never skipped.
- **VALIDATION:** five Jest shards 448/448 suites, 5,457 passed, 13 skipped; merged coverage limits PASS (206 files, lines 98.53%); performance 3/3; browser groups 3/3 and 8/8 suites; ESLint, secret scan, dependency audit PASS. Smoke test 9/9 in a clean copy without `.env`, as in CI; an earlier try in the working copy, which has local settings, failed 3 of 9 with 401.
- **NOT VERIFIED:** the real times and the required checks on GitHub (about 125 s estimated, before 161 to 199 s).
- **FOUND, NOT CHANGED:** `ci` is not started when someone cancels a run by hand (`!cancelled()`); `README.md` names `feature/**` as a CI trigger, which `ci.yml` does not have.
- **NEXT:** commit and push `stable`, open the pull request into `development`, read the job times; above 130 s report the slowest job.

### 2026-12-22 11:31 IST — Plan to shorten the GitHub CI runs — IN PROGRESS (plan only, waits for the owner's approval; not committed)

- **REQUEST:** shorten the CI jobs as much as possible, with an EGM review of the plan first.
- **CHANGE:** `egm-reviews/ci-speed-up/plan.md` and `goldfish_review_report.md`. No workflow change yet.
- **MEASURED:** three green runs take 161 to 199 s. The browser E2E job (160 to 197 s) and the slowest Jest shard plus `Build, Test & Validate` decide the total.
- **PLAN:** browser E2E in two groups, Jest in five shards, the other checks in their own job; about 125 s estimated.
- **REVIEW:** three independent reviewers, 0 blockers. One concurrency group per run on `main` was removed from the steps: an older deployment could arrive after a newer one.
- **VALIDATION:** both browser groups pass locally (3 suites in 45 s, 8 suites in 32 s); `repoHygiene` 3/3, secret scan, `git diff --check` PASS.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: `repoHygiene.test.js` (documents only).
- **NEXT:** the owner approves the plan with option A or B; then implement it in `stable`.

### 2026-12-22 11:21 IST — Test database helper waits as long as the app for a connection — PARTIAL (in the `stable` working copy, not committed)

- **PROBLEM:** the CI run of `development` for PR 76 (`50983378199`) failed in `test/postgres/databaseDeploy.test.js`: `Pool resource could not be acquired within 1s`. That push changed only documents.
- **CAUSE:** `connectEmptyDatabase` in `test/support/database.js` did not pass the app's pool setting, so CAP's default of 1 s applied instead of 30 s. Production uses 30 s and is not affected.
- **CHANGE:** the helper passes the pool setting of `cds.requires.db`.
- **REPRODUCED:** with every new connection delayed by 1.5 s the old helper fails with the same error, the new one passes.
- **TEST DECISION:** TEST UPDATED: the shared helper of the existing database tests.
- **VALIDATION:** all Jest suites in 3 shards 449/449, 5,458 passed, 13 skipped; ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** the CI run on GitHub.
- **NEXT:** commit in `stable`; the next pull request into `development` runs it in CI.

### 2026-12-22 11:17 IST — Handover to remove `SAP_ALL` from the connection user (H4) — BLOCKED (SAP Basis)

- **REQUEST (owner):** remove `SAP_ALL`. This is a change in SAP by Basis; from here only the handover was checked and corrected. No SAP call was made.
- **CHANGE:** `docs/audits/f24-connection-user-minimum-role-2026-12-08.md`: the proposed role listed 4 of the 14 tables the code reads (the rest stood only in a later note); the rollout did not test the 2-minute role sync or maintenance orders; it said calls outside a request always run as the connection user, which production now refuses. New: a separate System user instead of changing the old one, a way back, and a list of checks, because several missing authorizations cause no visible error.
- **RISK FOUND:** the app refuses a sign-in only for the user now in `S4_USERNAME`. After the switch the old user can sign in until Basis removes its authorizations or locks it.
- **ASSUMPTIONS:** authorization objects and values are standard SAP, Not verified here; who else uses the old user is UNKNOWN.
- **TEST DECISION:** TEST NOT POSSIBLE: document only; the role needs a trace in SAP.
- **VALIDATION:** tables and functions compared with the code; repository hygiene test, secret scan and `git diff --check` PASS.

### 2026-12-22 11:15 IST — README: `config/` is not all frozen — PASS (in the `stable` working copy, not committed)

- **REQUEST (owner):** correct the README line that called all of `config/` frozen BTP configuration.
- **CHANGE:** `README.md` lists `role-map.json`, `role-scope.json` and `schema/` as app configuration used in production (`sapRoleMapper.js:37`, `roleScope.js:17`, `purchaseOrder.validation.js:7`); only `config/connectivity/` and `config/destinations/` stay under frozen BTP configuration.
- **TEST DECISION:** TEST NOT POSSIBLE: documentation text only.
- **VALIDATION:** repository hygiene test, secret scan and `git diff --check` PASS.

### 2026-12-22 11:13 IST — Code scanning alerts 11, 12 and 15 — PARTIAL (commit `9472ebc2` in `stable`, not in `main`, not deployed)

- **REQUEST (owner):** plan and fix the three open alerts; plan reviewed with EGM, accepted with option A ([plan](egm-reviews/code-scanning-fixes/plan.md), [report](egm-reviews/code-scanning-fixes/goldfish_review_report.md)).
- **CHANGE, server:** `GET /admin/diagnostics/sap` and `GET /health/diagnostic` (`srv/common/health.js`) share a limit of 10 requests per minute per signed-in user, anonymous requests per address; then HTTP 429 with `Retry-After`. The public health probes are not limited.
- **NEW PACKAGE:** `express-rate-limit` 8.7.6 (MIT). No installed package limits requests; `loginThrottle` counts failed sign-ins only, and CodeQL recognises known packages.
- **CHANGE, test:** `runWithAlert.test.js` starts the script by its relative path (alert 15, no real risk).
- **OPEN (owner's choice, option A):** the CAP function `runIntegrationDiagnostics` stays without a limit.
- **TEST DECISION:** TEST ADDED in `integrationDiagnosticsEndpoint.test.js` (limit over both routes, own count per user). TEST UPDATED: `healthHelpers`, `batch18EdgeCases`, `batch26EdgeCases`, `runWithAlert`.
- **VALIDATION:** full Jest with coverage 448/448 suites, 5,455 passed, 13 skipped, lines 98.53%, `health.js` 100%; SAP-free E2E 11/11; ESLint, secret scan, dependency scan, `npm ci --dry-run`, `git diff --check` PASS.
- **NOT VERIFIED:** that GitHub closes the alerts; the limit on the server with a real Admin sign-in; the Docker image build (CI builds it).
- **ROLLBACK:** revert the commit and run `npm ci`; no schema or data change.

### 2026-12-22 11:05 IST — Security policy — PARTIAL (commit `6b777b72` in `stable`, pushed, not in `main`)

- **REQUEST (owner):** define how users report security vulnerabilities for this repository.
- **CHANGE:** new `.github/SECURITY.md`: employees tell the application administrator, everyone else uses GitHub's private report form. Also supported version, scope, testing rules and what happens next. It is in `.github/` because the root is reserved.
- **CHECKED ON GITHUB (read only):** repository public; private vulnerability reporting, secret scanning and push protection are on; no open secret alerts; 3 open code scanning alerts (rate limit on two diagnostics routes, one test file).
- **REVIEW:** two independent EGM reviewers. Fixed: `config/` was wrongly called frozen; the fix was promised in the private report, which does not match the branch flow; employees had no clear route; secrets in old commits; problems found in other versions. Not added: a reply time, which the owner must choose.
- **ASSUMPTION:** the application administrator is the right contact for employees.
- **TEST DECISION:** TEST NOT POSSIBLE: a text file; GitHub shows it only from `main`.
- **ROLLBACK:** delete the file.

### 2026-12-22 10:55 IST — `http-cache-semantics` 4.3.0 — PARTIAL (commit `9c7c6e8c` in `stable`, pushed, not deployed)

- **REQUEST (owner):** apply the update of Dependabot PR 74 in `stable`. That PR goes straight into `main`, so the branch-flow step in CI refuses it; its other checks passed.
- **CHANGE:** root `package-lock.json`, `http-cache-semantics` 4.2.0 to 4.3.0 (GHSA-f27v-pv5m-c5g6, high). Same three lines as PR 74. Used only by the build tool `@ui5/cli`; the UI5 app's lockfile already had 4.3.0.
- **NOTE:** Dependabot security updates open into `main`, so each one will fail that CI step; apply them in `stable`.
- **TEST DECISION:** EXISTING TEST SUFFICIENT: UI5 build, which runs `@ui5/cli`, and the existing Jest suites.
- **VALIDATION:** unit tests 399/399 suites, 4,932 passed, 13 skipped; integration, accessibility and PostgreSQL tests 49/49 suites, 522 passed; SAP-free E2E 11/11; UI5 build, ESLint, UI5 lint, secret scan, `git diff --check` PASS; `npm ci --dry-run` accepts the lockfile; `npm audit` no longer lists the package.
- **STILL OPEN:** `npm audit` reports 52 findings in the root, none for this package.
- **NOT VERIFIED:** CI for `stable`; coverage was not measured (no source change).
- **ROLLBACK:** restore `package-lock.json` and run `npm ci`; no schema or data change.

### 2026-12-21 18:03 IST — Vendor and customer currency for users without table rights — PARTIAL (committed in `stable`, not pushed, not deployed)

- **FOUND (READ-ONLY SAP, role data, no names recorded):** of 85 active users with `ME21N`, 6 may read table `LFM1` (group `FA`); of 70 with `VA01`, 22 may read `KNVV` (group `VA`); of 47 with `VA11`, 23. For everyone else the lookups of PR 68 and 69 fail with only a log line: no vendor currency, and sales forms that open empty and stay empty.
- **SOURCE (READ-ONLY SAP):** `API_BUSINESS_PARTNER` (`A_SupplierPurchasingOrg`, `A_CustomerSalesArea`). By role data 81 of 85 and 67 of 70 of these users may call it. Compared with the tables: 1,200 of 1,200 customer sales areas identical in seven fields; 4,437 of 4,509 vendor rows, all with the same currency; 72 vendor rows are not in the service, there the last order's currency is used.
- **CHANGE:** `supplierCurrency.js` and `salesInquiryCustomerDefaults.js` read the service with the signed-in user's SAP login instead of the tables. No system credentials. One read per customer instead of up to two. Registered in `sapServiceRegistry.js`; `LFM1` and `KNVV` removed from the three services that no longer use them.
- **TEST DECISION:** TEST UPDATED `supplierCurrency.test.js`, `salesInquiryCustomerDefaults.test.js`, `salesInquiryCustomerDefaultsEdges.test.js`. The case "failed read must not take another sales area's terms" is gone with the second read; a failed read is covered.
- **VALIDATION:** full Jest in 3 shards 449/449 suites, 5,457 passed, 13 skipped, lines 98.53%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, `git diff --check` PASS. Both functions run read-only against SAP: about 150 to 200 ms, expected values.
- **NOT VERIFIED:** a sign-in as a normal purchasing or sales user; role data shows the start authorization, SAP may still hide single rows. The role check used the transactions in the role menus.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 17:53 IST — Package updates and code scanning findings — PARTIAL (committed in `stable`, not pushed, not deployed)

- **REQUEST (owner):** do all fixes in `stable`.
- **CHANGE, packages:** compatible updates in the root and the UI5 app (`terser` 5.51.4, `fast-xml-parser` 5.12.1, `eslint` 10.17.0 and others); `ws` 8.23.4 in both approuters; `@sap/approuter` 23.5.0 in the frozen BTP router, as in the local one. This covers the open Dependabot PRs 62, 65 and 66; PRs 60 and 61 bring nothing new.
- **CHANGE, server:** a long run of blanks in the `Authorization` header was read in quadratic time (`health.js`, `localTokenUtil.js`): 1,231 ms for 50,000 blanks before, 1 ms now. Node's own header size limit made this small in practice.
- **CHANGE, CI and tools:** the workflow token is read-only (`permissions: contents: read`); two incomplete replacements in tests; an archived script no longer prints the SAP user name.
- **STILL OPEN:** `npm audit` reports 49 findings in the root and 32 in the UI5 app, all in build and test tools (`@ui5/cli`, `@sap/cds-dk`, `jest`), none in production packages (0). npm offers only downgrades or no fix; forcing major versions into those tools was not done.
- **STILL OPEN, code scanning:** missing rate limit on the two diagnostics routes (`health.js`), which require an Admin sign-in; and `runWithAlert.test.js`, a test that uses its own path.
- **TEST DECISION:** TEST ADDED `test/unit/common/healthHelpers.test.js` (blank run in the header).
- **VALIDATION:** full Jest in 3 shards 449/449 suites, 5,458 passed, 13 skipped, lines 98.53%; SAP-free E2E 11/11; UI5 build; ESLint, UI5 lint, secret scan, `git diff --check` PASS; `npm ci --dry-run` with npm 10 accepts all three lockfiles; both approuters start with 23.5.0 and forward `/health` (fake services).
- **NOT VERIFIED:** CI; the BTP router against real BTP services.
- **ROLLBACK:** revert the commit and run `npm ci`; no schema or data change.

### 2026-12-21 17:44 IST — Branch flow written down and enforced — PARTIAL (committed in `stable`, not pushed; CI step not yet run on GitHub)

- **OWNER DECISION:** all changes are made in the permanent branch `stable`, created from `development`; `stable` goes into `development`, and only `development` goes into `main`.
- **FOUND:** Dependabot opens security updates against the default branch `main`; PRs 63, 64 and 67 went straight in and left `development` behind.
- **CHANGE:** the required CI check `Build, Test & Validate` fails a pull request into `main` that does not come from `development` (`.github/workflows/ci.yml`). Rule in `AGENTS.md`, details in `docs/deployment/docker.md` ("Branch flow"). To stay inside the size limit of `AGENTS.md`, its workflow line, there twice, now stands once.
- **CHANGE on GitHub:** the open Dependabot PRs 60, 61, 62, 65 and 66 now go into `development` instead of `main`.
- **TEST DECISION:** TEST UPDATED `test/unit/tools/deployScope.test.js` (one new test).
- **VALIDATION:** tooling unit tests 380/380, ESLint, secret scan, `git diff --check` PASS; the new test fails on the old workflow file. The first runs failed on the `AGENTS.md` size limit and on the position of the CI step; both corrected, no limit or existing test changed.
- **LIMIT:** Dependabot still opens new security PRs against `main`; their base branch must be changed by hand. They cannot be merged into `main` any more once this is there.

### 2026-12-21 17:33 IST — Branch cleanup, `main` merged back into `development` — PASS (deployment pending)

- **REQUEST (owner):** keep only `main` and `development`; merge what is required; delete merged branches; no force-push; keep unmerged work.
- **FOUND:** no feature or fix branch has unmerged commits. `development` lacked three dependency updates merged straight into `main` (PRs 63, 64, 67), so PR 70 (`development` into `main`) was blocked as out of date.
- **CHANGE:** `main` merged into `development` without conflicts (branch `chore/sync-main-into-development`); only package files change.
- **KEPT:** the branches of the open Dependabot PRs 60, 61, 62, 65 and 66: not merged. (Corrected in the next entry: PRs 60 and 61 bring nothing new, PR 63 had already raised `@sap/approuter` to 23.5.0.)
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the full CI run of the pull request; no source code changes.
- **RESULT (17:41 IST):** PR 71 merged into `development`, PR 70 into `main`, both after all CI checks passed; `main` and `development` have the same content. Deleted 19 local and 17 GitHub branches, each checked as contained in `main` or `development` first. Left: `main`, `development` and the five Dependabot branches.
- **NEXT:** the deployment of PR 57 still waits for approval on GitHub and holds up the run of PR 70. Before approving the deployment of PR 70, confirm that purchasing users can read SAP table `LFM1` (**Not verified**).

### 2026-12-21 17:22 IST — Sales inquiry form opens without a sales area — PARTIAL (not committed, not deployed)

- **OWNER DECISION (2026-12-21):** same change as in the sales order form.
- **CHANGE:** the inquiry form no longer fills in `1000/10/52` (or the first sales area of the list). A customer's only sales area is filled in and removed again when the customer changes. Choosing the sales area after the customer now reads the customer again, so currency and terms fit it; before, they stayed those of the old sales area. A late answer for the earlier sales area is ignored.
- **CHANGE, server:** `getSalesInquiryDefaults` returns only today's dates.
- **FILES:** `CustomerValues.js` (sales area helpers, now shared by both forms), `SalesInquiryPayloadBuilder.js`, `CreateSalesInquiry.controller.js`, `CreateSalesInquiryCustomerManager.js`, `CreateSalesInquiryHeaderSync.js`, `SalesOrderPayloadBuilder.js`, `salesInquiryMasterData.js`. Superseded `applyConfigurationDefaults` of the inquiry removed.
- **TEST DECISION:** TEST ADDED `test/unit/sales-inquiry/createSalesInquirySalesArea.test.js` (5); TEST UPDATED where the prefill was pinned, and `roundTripSalesInquiry.e2e.js`.
- **VALIDATION:** full Jest in 3 shards 449/449 suites, 5,456 passed, 13 skipped, lines 98.53%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. The 5 new tests fail on the committed code. Browser on the isolated server with stubbed customers: both forms open empty, a customer with one sales area fills it, a customer with several leaves it empty.
- **NOT VERIFIED:** the SAP dry-run of `roundTripSalesInquiry.e2e.js`; a real inquiry (live write).
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 17:15 IST — Currency from customer or vendor master, empty sales area and plant — PARTIAL (not committed, not deployed)

- **OWNER DECISION (2026-12-21):** the currency is based on the customer or vendor; the sales order form opens without sales area and plant, per SAP standard.
- **EVIDENCE (READ-ONLY SAP, `RFC_READ_TABLE`):** 988 of 993 sales orders have the currency of the customer's sales area (`KNVV-WAERS`, never empty in 1,200 rows); 3,117 of 3,158 purchase orders have the vendor's (`LFM1-WAERS`, 1 of 4,508 empty). 977 of 1,066 customers have exactly one sales area; 10 have sales areas in different currencies. Plant: the material's delivering plant (`MVKE-DWERK`) is empty for 969 of 1,035 order items, so it cannot be derived.
- **ROOT CAUSE:** the app took the customer's currency from any earlier inquiry and the vendor's from the last purchase order, not from master data.
- **CHANGE, customer defaults (order and inquiry):** currency from `KNVV-WAERS`; with several possible sales areas only when all have the same one. Terms are no longer taken from the first of several sales areas; sales areas marked for deletion do not count.
- **CHANGE, sales order form:** sales area and plant open empty. A customer's only sales area is filled in and removed again when the customer changes. The currency is read-only once the customer's is known (SAP takes no other). A customer in another currency than INR with `ZDOM` gets a visible error; this replaces the 17:02 behaviour, which showed INR although SAP would have saved the customer's currency. If SAP saves any order in another currency than shown, the user gets the order number and that message.
- **CHANGE, purchase order:** currency from `LFM1-WAERS`, else from the last order; still editable, and still limited by the document type (`ZDOM`: INR). New `srv/integration/s4hana/mm/purchase-order/supplierCurrency.js`; `LFM1` and `RFC_READ_TABLE` added to the service registry.
- **AUTHORIZATION:** purchasing users need read access to table `LFM1` in SAP. Without it the form uses the last order's currency, as before.
- **TEST DECISION:** TEST ADDED `supplierCurrency.test.js` (6) and cases in `orderTypeCurrency`, `salesInquiryCustomerDefaultsEdges`, `getSupplierDefaultsHandler`; TEST UPDATED where the old defaults or the old source were pinned, and the live sales order round trip (`roundTripSalesOrder.e2e.js`). 19 tests fail on the committed code.
- **VALIDATION:** full Jest in 3 shards 448/448 suites, 5,454 passed, 13 skipped, lines 98.53%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. The new lookups were run against SAP (READ-ONLY): one sales area, several with one currency, several currencies, a USD vendor, all as expected. Browser on the isolated server with stubbed customers: form opens empty, only sales area filled, currency read-only, `ZDOM` with a USD customer shows the error, `ZEXP` does not.
- **NOT VERIFIED:** a real order (live write); the SAP dry-run of `roundTripSalesOrder.e2e.js`; whether purchasing users may read `LFM1`.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 17:02 IST — Domestic orders (`ZDOM`) in INR only — PARTIAL (not committed, not deployed)

- **OWNER DECISION (2026-12-21):** `ZDOM` means domestic, so only INR.
- **EVIDENCE (READ-ONLY SAP):** `TVAKT` calls sales type `ZDOM` "Domestic Sales Order"; 550 of 552 such orders are in INR, 2 in USD, and all 552 belong to customers with INR in `KNVV`. Purchase orders of type `ZDOM`: 2,223 in INR, 9 USD, 1 EUR, 9 without currency.
- **CHANGE, sales order:** choosing `ZDOM` sets INR for every customer; another currency is refused by the form and by the server. Another type no longer keeps the prefilled INR: it takes the customer's own currency.
- **CHANGE, sales order after saving:** `DocumentCurrency` of `LORD_ODATA_ORDER_SRV` is read-only (`sap:creatable="false"`), SAP takes the customer's currency. If SAP saved a `ZDOM` order in another currency, the user now gets the order number with that message.
- **CHANGE, purchase order:** the INR-only rule for `ZDOM` already existed on screen and server (`purchaseOrderRules.json`). A supplier's last purchase order in USD no longer replaces INR; this holds for every type with allowed currencies.
- **FILES:** new `srv/common/fixedOrderCurrency.js`; `salesInquiry.validation.js`, `SalesOrderDocumentCreator.js`, `SalesOrderValidator.js`, `SalesOrderPayloadBuilder.js`, `CreateSalesOrderHeaderSync.js`, `CreateSalesOrderPartnerManager.js`, `PurchaseOrderDefaults.js`.
- **TEST DECISION:** TEST ADDED `test/unit/sales-order/orderTypeCurrency.test.js` (12) and one in `headerValueHelpLifecycle.test.js`; TEST UPDATED: two tests used a `ZDOM` order in EUR, now `ZEXP`. 7 of the new tests fail on the old code, the others guard what must not change.
- **VALIDATION:** full Jest in 3 shards 447/447 suites, 5,439 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. Browser on the isolated server with a stubbed USD customer: `ZDOM` INR, `ZEXP` USD, back to `ZDOM` INR, typed USD marked as error.
- **FOUND, NOT CHANGED:** for the other order types a currency typed by the user is not sent either (read-only in SAP); SAP uses the customer's currency without a message.
- **NOT VERIFIED:** a real `ZDOM` order (live write).
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 16:55 IST — Late SAP answers do not change the wrong item row or detail page — PARTIAL (not committed, not deployed)

- **PROBLEM, item rows (sales order, inquiry, purchase order):** the answer of a material lookup was written to the row position without a check. After changing material `A` to `B`, a slow answer for `A` put `A` back; after deleting a row it filled the row that had moved up. The purchase order looks up on every key press, so it was the most exposed.
- **PROBLEM, same rows:** text, unit and (purchase order) material group of the previous material stayed when the new material was not found or could not be read, and could be sent to SAP.
- **PROBLEM, maintenance order page:** when the next order could not be read, the previous order stayed on screen while Release, Schedule, TECO and the dialogs acted on the new number. Late answers could do the same.
- **PROBLEM, handling unit, packing instruction and inquiry pages:** a late answer for the previous object replaced the shown one. For a handling unit, pack and unpack act on the number in the URL with the item data on screen.
- **CHANGE:** new `webapp/model/MaterialRow.js`, used by all nine places that fill a material in the three forms: an answer only reaches the row and material it was asked for; values SAP filled in for the previous material are taken out, values the user changed stay. The four pages start empty for another object and ignore answers for an earlier one. The purchase order page binds to the object itself and was not affected.
- **TEST DECISION:** TEST ADDED: `test/unit/frontend/materialRow.test.js` (12), `test/unit/frontend/detailPageLateAnswer.test.js` (5). All 17 fail on the old code.
- **VALIDATION:** full Jest in 3 shards 446/446 suites, 5,426 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. Browser on the isolated server with stubbed answers: a maintenance order that cannot be read shows its error and no other order; the material rule works in the three loaded form models.
- **NOT VERIFIED:** against real slow SAP answers; whether earlier documents or changes were affected.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 16:45 IST — Values of a previous customer or supplier do not stay in the form — PARTIAL (commit `6a3b92d5`, not deployed)

- **PROBLEM, sales order:** the values of a customer only filled blank fields. After changing the customer or the sales area, the first customer's payment terms, Incoterms, sales office, ship-to party and contact person stayed and were sent to SAP. A slow answer for the first customer could also overwrite the second.
- **PROBLEM, sales inquiry:** the same for currency, sales office, sales group and customer name when the new customer has no earlier documents.
- **PROBLEM, purchase order:** the same for currency, payment terms and Incoterms when the new supplier has no earlier purchase order or its history could not be read; the note "derived from last PO" stayed as well.
- **PROBLEM, customer return:** the old customer name stayed next to the new number (display only).
- **CHANGE:** the forms remember which values SAP filled in and take them out when the customer, sales area or supplier changes. What the user typed stays, except ship-to party and contact person, which belong to one customer. A purchase order field gets back what it held before (for example the currency of the configuration). Late answers for an earlier choice are ignored. The inquiry shows the customer name also without earlier documents.
- **FILES:** new `modules/sd/common/CustomerValues.js`; `SalesOrderModel.js`, `CreateSalesOrderPartnerManager.js`, `SalesInquiryModel.js`, `SalesInquiryPayloadBuilder.js`, `CreateSalesInquiryCustomerManager.js`, `PurchaseOrderSupplierDefaults.js`, `PurchaseOrderDefaults.js`, `PurchaseOrderModel.js`, `CreatePurchaseOrderHeaderSync.js`, `CreateCustomerReturnItemManager.js`.
- **TEST DECISION:** TEST ADDED (`createSalesOrderCustomerChange.test.js`, and in the inquiry, purchase order and return controller tests); one return test fixture corrected. All 9 new tests fail on the old code.
- **VALIDATION:** full Jest in 3 shards 444/444 suites, 5,409 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. Browser on the isolated server with stubbed SAP answers: order, inquiry and purchase order forms filled for the first customer or supplier, empty again after choosing the second (checked before the last two-line change that shows the inquiry customer name).
- **FOUND, NOT CHANGED (owner decision):** the sales order form opens with type `ZDOM`, sales area `1000/10/52`, plant `1120` and `INR`. These are built into the server (`salesOrderReader.js` `getSalesOrderDefaults`), not read from SAP or configuration. READ-ONLY SAP: 527 of 993 orders (53%) have this type and area, 307 orders are in USD, and 284 of 562 items of 2026 are in plant `1120`. Because `INR` is prefilled, the customer's own currency is not applied. They are visible and can be changed.
- **NOT VERIFIED:** a real order, inquiry or purchase order in SAP (live write); whether earlier documents were created with wrong terms.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 16:34 IST — Company code from the order; no made-up values in maintenance orders and MIB labels — PARTIAL (PR #59 merged into `development`, not in `main`)

- **REASON:** same defect as the 16:22 IST entry, searched in the other forms.
- **EVIDENCE (READ-ONLY SAP):** 19 plants belong to company code `1000`, 9 to `2000`; 7 maintenance orders exist in `2000`. For all 7, `API_MAINTENANCEORDER` `CompanyCode`, `ILOA-BUKRS` and the settlement rule `COBRB-BUKRS` are `2000`. All 8 checked orders of company `1000` show `1000` in the API and `ILOA`.
- **CHANGE, cost center:** `maintainAccountAssignment` always sent `1000` as company code (`LOC_COMP_CODE`, `COMP_CODE`). It now reads `CompanyCode` of the order from SAP first. No company code or a failed read: nothing is written and the user gets the error.
- **CHANGE, add operation / add component:** a blank control key went to SAP as `PM01`, operation as `0010`, unit as `NOS`, item category as `L`; the dialog also guessed work center `MECH` and unit `NOS`. Screen and server now refuse the missing value; work center, operation and unit are not guessed. The unit still comes from the chosen material. Control key `PM01`, item category `L` and quantity `1` stay visible, editable suggestions in the dialog.
- **CHANGE, MIB label:** without storage unit and transfer order both stickers printed the invented number `1000058465` as barcode. They now print no barcode.
- **FILES:** `MaintenanceOrderAdapter.js`, `MaintenanceOrderDetail.controller.js`, `MibLabelLayout.js`, `MibStandardSticker.js` and their unit tests.
- **TEST DECISION:** TEST ADDED and TEST UPDATED. 13 of the new or changed tests fail on the old code.
- **VALIDATION:** full Jest in 3 shards 443/443 suites, 5,400 passed, 13 skipped, lines 98.52%; one run before that had 1 failure (test fixture without the new company code read, corrected). SAP-free E2E 11/11. ESLint, UI5 lint, secret scan, repoHygiene, `git diff --check` PASS. Browser on the isolated server with stubbed reads: Add Component opens with an empty unit, submit without unit sends nothing, submit with `KG` sends `KG`.
- **NOT VERIFIED:** a real cost center save, operation or component in SAP (live write); whether SAP rejected or accepted the wrong company code before.
- **FOUND, NOT CHANGED:** fallback values in sales master data (`salesInquiryMasterData.js`, `salesOrderReader.js`), purchase order defaults (`PurchaseOrderConfigDefaults.js`) and the invoice transfer status (`CustomerInvoiceAdapter.js:288`, `:400`); reachability not checked.

### 2026-12-21 16:28 IST — Sample values removed from the customer return and delivery forms — PARTIAL (commit `4894b8aa`, PR #58 merged into `development`, not in `main`)

- **REASON:** owner decision (2026-12-21) on the finding of 16:22 IST: pressing Create on the untouched delivery form would have posted a delivery with sample data, and the return form replaced the material and plant the user had typed.
- **CHANGE, customer return:** the lists for 8 customers and 19 reference documents, the preferred customer order and the rule for material 4000000123 are deleted. Reason, sales area, quantity, unit, plant and storage location start empty; the built-in plants and reasons shown before SAP answered are gone, and a failed read shows a message. The three lists have `forceSelection="false"`, otherwise UI5 picks the first entry. The sales area may be left empty: the server then uses the customer's only sales area in SAP or lists them.
- **CHANGE, delivery without reference:** shipping point, plant, storage location, ship-to party and items start empty (`_newDeliveryNoRefData`, one place instead of two).
- **KEPT:** return type `ZRET` (the SAP list of return types returned 0 rows, READ-ONLY 2026-12-21), delivery type `LO2`, today's date, example texts in empty fields.
- **TEST DECISION:** TEST ADDED/UPDATED in `createCustomerReturnController`, `createCustomerReturnValueHelp`, `createCustomerReturnSubmit`, `ordersDueDeliveryNoRef`; the round-trip browser tests of both forms and `verifySubmitFailures` now fill in every field.
- **VALIDATION:** full Jest in three parallel parts 442/442 suites, 5,384 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, `git diff --check` PASS. Browser check on a private server that cannot reach SAP, plants and reasons stubbed: both forms empty, lists stay blank, submitting the empty form is refused in both.
- **NOT VERIFIED:** the changed round-trip browser tests (`npm run test:e2e:sap`, dry-run) were not run, they need a server with SAP; a real return or delivery.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 16:22 IST — Forms no longer fill in missing values before a SAP write; all plants offered for returns — PARTIAL (commit `6eb87452`, PR #58 merged into `development`, not in `main`)

- **PROBLEM 1:** the customer return screen replaced a blank or 0 quantity with 1, unit with KG, plant with 1110, storage location with FG01 and sales area with 1000/10/52 before sending. The server checks these fields, but never saw them empty. Only the first item was checked.
- **PROBLEM 2:** both return routes of the server (`createCustomerReturn`, `createCustomerReturnViaRfc`) left out items without a material and created the return without them.
- **PROBLEM 3:** delivery without reference: a blank quantity became 1 and a blank unit KG, in the screen and on the server; one complete item was enough to submit.
- **PROBLEM 4:** the plant list of the return screen read 50 rows of `I_AllwdPlantsPerSlsOrgVH`, which has one row per plant and sales area. READ-ONLY SAP 2026-12-21: 217 rows, 30 plants, only 8 plants in the first 50 rows.
- **CHANGE:** `CreateCustomerReturnSubmitter.js`, `OrdersDueDeliveryNoRef.js`, `OutboundDeliveryService.js`, `CustomerReturnWriter.js`, `DeliveryNoRefAdapter.js`, `CustomerReturnValueHelp.js`, both i18n bundles: a missing value is an error message, a blank storage location of a return stays blank, no row limit on the plants.
- **TEST DECISION:** TEST ADDED in `createCustomerReturnSubmit`, `customerReturnWriterEdgeCases`, `customerReturnValueHelpEdges`, `ordersDueDeliveryNoRef`, `deliveryNoRefAdapterEdgeCases`; TEST UPDATED — fixtures with a missing unit or plant (`createCustomerReturnSubmit`, `localToday`).
- **VALIDATION:** full Jest in three parallel parts 442/442 suites, 5,380 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, UI5 lint, secret scan, `git diff --check` PASS. 15 of the tests fail on the old code. READ-ONLY SAP: the plant read without row limit returns all 217 rows (30 plants).
- **NOT VERIFIED:** a real customer return or delivery in SAP (live write, needs the user's go); the screens with real SAP data.
- **FOUND, NOT CHANGED:** both forms open with sample values. Delivery without reference: ship-to party 10135, material 4000000186, plant 1110. Customer return: built-in lists put a fixed material and plant into the items for 8 customers and 19 reference documents, and replace what the user typed when such a document is chosen. The owner decides.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 16:20 IST — Maintenance order status filter searches all orders — PARTIAL (commit `1b09a836`, PR #58 merged into `development`, not in `main`)

- **PROBLEM 1:** SAP cannot filter on the status texts (`sap:filterable="false"`), so the app filtered the newest 200 orders itself. READ-ONLY SAP counts 2026-12-21: 56,909 orders, CRTD 56,715, REL 101, TECO 89, CLSD 4, LKD 1; the newest 200 are all CRTD. The filters Released, Technically completed and Closed therefore showed no order. The filterable field `MaintOrdProcessPhaseCode` is empty on every order, so it cannot replace the scan.
- **PROBLEM 2:** the choices `LOCK` and `DLT` do not match the codes on orders. `TJ02T` (READ-ONLY): `LKD` = Locked (I0043), `DLFL` = Deletion Flag (I0076); one order holds `LKD`.
- **CHANGE:** `MaintenanceOrderAdapter.js`: with a status, the numbers and statuses of all orders matching the other filters are read in pages of 5,000 (4 at a time); the matching page is then read in full. The matches are kept 5 minutes per user for the next pages; the first page always reads SAP again. An incomplete read is an error, not a shorter list. Choices and colours use `LKD` and `DLFL`, also in `MaintenanceOrders.controller.js`.
- **TEST DECISION:** TEST ADDED — `maintenanceOrderStatusFilter.test.js` (5), `maintenanceOrdersController.test.js` (6 cases); TEST UPDATED — `maintenanceOrderAdapter.test.js`. 5 of the adapter tests fail on the old code.
- **VALIDATION:** full Jest in three parallel parts 442/442 suites, 5,360 passed, 13 skipped, lines 98.52%, run before the last screen edit; after it the PM, common, i18n and tools tests 89/89 suites, 959 passed, SAP-free E2E 11/11, ESLint, UI5 lint, secret scan, `git diff --check` PASS. READ-ONLY SAP with the new code: REL 101, TECO 89, LKD 1, every row holds the status, two pages without gaps.
- **NOT VERIFIED:** the filter in a browser with real SAP data.
- **RISK:** a status filter without a plant takes about 29 seconds and 12 SAP reads; the largest plants hold 24,047 and 21,163 orders, so about half of that with a plant. Later pages take about 1 second.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 15:40 IST — Approval status of orders due for delivery: no row cap, leading zeros — PARTIAL (not deployed)

- **PROBLEM 1:** `_fetchApprovalStatusMap` read at most 1,000 orders with an approval status, approved ones included and in no fixed order. An order left out has a blank status and is shown as ready to deliver. READ-ONLY SAP count 2026-12-21: 993 (A 439, B 533, C 9, D 12); 121 of the not approved orders were due for delivery. No order was left out yet. The check before a delivery is created reads one order and was not affected by the cap.
- **PROBLEM 2:** that check compared the number as text. SAP finds `0005000461` but answers `5000461` (confirmed READ-ONLY), so an order in approval sent with leading zeros passed the app's check. The screens send numbers as SAP shows them; whether SAP itself refuses such a delivery is NOT VERIFIED.
- **PROBLEM 3 (minor):** maintenance order status texts were cached for 30 minutes when only one of the two SAP reads had worked, so codes were shown instead of texts.
- **CHANGE:** `OutboundDeliveryOrdersDue.js` reads every page of 1,000, sorted by order; a failed or repeated page gives "unknown" (not deliverable). `OutboundDeliveryCreator.js` compares without leading zeros. `MaintenanceOrderAdapter._getStatusMaps` caches only when both reads worked.
- **TEST DECISION:** TEST ADDED — `outboundDeliveryAdapter.test.js` (3), `outboundDeliveryAdapterCreate.test.js` (1), `maintenanceOrderAdapter.test.js` (1); all 5 fail on the old code.
- **VALIDATION:** full Jest in three parallel parts 441/441 suites, 5,355 passed, 13 skipped, lines 98.52%; SAP-free E2E 11/11; ESLint, secret scan, `git diff --check` PASS. READ-ONLY SAP: the new code returns 993 orders with the same split as the SAP counts (one page).
- **NOT VERIFIED:** creating a delivery against real SAP (a live write); more than 1,000 real orders.
- **FOUND, NOT FIXED:** the status filter of the maintenance order list searches only the newest 200 of 56,909 orders (`MAX_TOP`), so older orders with that status are missing and the count is too low.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 14:25 IST — Maintenance orders use the user's maintenance and planning plants — PARTIAL (commit `4fb61f46`, PR #54 and #55 merged, deployed to `sapserver` 2026-12-21 about 14:38 IST)

- **PROBLEM:** order create, order changes and supplier drawings compared an order with the user's `PLANT` values only. A maintenance user holding only `MAINT_PLANT` / `WORK_PLANT` was refused every order (reproduced in a test on the code of `da2443b4`). On `sapserver` 31 of 72 maintenance users have no `PLANT` value in that role; 19 of them have none in any role.
- **CHANGE (owner's yes, 2026-12-21):** new `srv/pm/maintenance-order/orderPlantScope.js`: planning plant against `WORK_PLANT`, maintenance plant against `MAINT_PLANT`, when the user holds both; a `PLANT` value of the same role still limits further; without both, `PLANT` alone decides as before. `srv/auth/dbScopeContext.js` records which dimensions hold a value, so `*` is not mistaken for "no value". `docs/architecture/sign-in-and-roles.md` updated.
- **FAILED ON THE WAY:** the first version changed `srv/auth/scope.js`, which `permissionsMatchCds.test.js` keeps frozen (1 test failed). That edit was undone; the baseline is unchanged.
- **TEST DECISION:** TEST ADDED — `orderPlantScope.test.js`, one service test in `maintenanceOrderServiceHandlers.test.js` (fails on the old code).
- **NOT VERIFIED:** an order change against real SAP (a live write).
- **RISK:** these users get write access to orders of their own plants. A user with `PLANT` values is now also held to their maintenance and planning plants.
- **ROLLBACK:** revert the commit; no schema or data change.
- **VALIDATION:** full Jest in three parallel parts 441/441 suites, 5,350 passed, 13 skipped; SAP-free E2E 11/11; ESLint, secret scan, `git diff --check` PASS. Unit-only on the final code: 392/392 suites, lines 98.14% (gate >98%, thresholds switched off for the parallel parts); `orderPlantScope.js` 100%.

### 2026-12-21 13:34 IST — Notification status changes check the plant; SAP role and password dates use the local day — PARTIAL (local commit `da2443b4`, not deployed)

- **PROBLEM 1 (authorization):** `setInProcess` and `completeNotification` receive only a notification number, so the central scope check had no plant to compare. A maintenance user of plant 1120 could complete a notification of plant 1130 by its number, unless SAP itself refused it.
- **PROBLEM 2:** `_sapDateToIso` stored a SAP role day as a UTC day. A role starting today was active only from 05:30 IST, and one ending today stayed active until 05:29 IST the next day unless a sync removed it first.
- **PROBLEM 3:** `calculatePasswordStatus` took "today" from UTC, so the days left on a password were one too many between 00:00 and 05:30 IST. The 10:00 email was not affected.
- **CHANGE:**
  - `srv/pm/maintenance-notification/service.js`: both actions first read the notification (READ-ONLY `BAPI_ALM_NOTIF_GET_DETAIL`) and check planning plant, maintenance plant and type with the existing `rowInWriteScope`, as billing documents do. Outside: 403. Not found: 404. Not readable: refused. Nothing is changed in SAP in these cases.
  - `MaintenanceNotificationAdapter.getNotificationDetail` pads a numeric number to 12 digits, because the list shows it without leading zeros.
  - `srv/authorization/userRoleSync.js` and `UserPasswordExpiryUtil.js` use the local day.
- **TEST DECISION:** TEST ADDED (`maintenanceNotificationService.test.js`, `adapterErrorPaths.test.js`) and TEST UPDATED (`localToday.test.js`, `notificationServiceAndValidatorEdgeCases.test.js`). 15 of these tests fail on the code of `3649c338`.
- **VALIDATION:** `npm run test:coverage` 440/440 suites, 5,336 passed, 13 skipped, lines 98.52%, exit 0; unit-only 391/391 suites (two halves, thresholds switched off), 4,814 passed, lines 98.14%; SAP-free E2E 11/11; ESLint, secret scan, `git diff --check` PASS. `app/` not touched.
- **NOT VERIFIED:** both actions against real SAP (a live write); whether SAP refused a foreign plant itself before this change.
- **RISK:** each status change makes one more SAP read, and is refused when that read fails. The next full sync rewrites the stored start date of about 330 role rows once.
- **ASSUMPTIONS:** a notification without a maintenance plant is judged by its planning plant alone.
- **ROLLBACK:** revert the commit; no schema change. The next sync writes the old dates back.

### 2026-12-21 13:28 IST — Pack and unpack check the plant of the item's stock — PARTIAL (committed locally as `3649c338`, not deployed)

- **PROBLEM (security):** `HandlingUnitBapiWriter.pack` and `unpack` checked only the plant of the handling unit, not the plant of the item. A clerk limited to plant 1130 could pack stock of plant 1120 into a handling unit of plant 1130, unless SAP itself refused it.
- **HOW FOUND:** SAP-free E2E `verifyWriteAuthorization` failed (10/11) after the handling unit change of today ("A failed read is no longer taken as ..."). It had passed before only because a failed SAP read was answered with 403. The E2E had not been run for that earlier entry.
- **CHANGE:** `pack` and `unpack` refuse an item plant outside the user's plants with 403, before any SAP call. The E2E test is unchanged.
- **TEST DECISION:** TEST UPDATED — `handlingUnitAdapterPlantAuth.test.js`; fails without the check.
- **VALIDATION:** SAP-free E2E 11/11; `npm run test:coverage` 440/440 suites, 5,319 passed, 13 skipped, lines 98.51%; unit-only 391/391, 4,797 passed, lines 98.14%, exits 1 for `srv/authorization` functions 88.91% (known). ESLint, `git diff --check` PASS.
- **NOT VERIFIED:** pack and unpack against real SAP (a live write).
- **RISK:** a user who packs stock of a plant outside their own scope is now refused; they need that plant in their scope.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 13:24 IST — "Today" is the local day, not the UTC day — PARTIAL (not committed, not deployed)

- **PROBLEM:** the code took today's date from `toISOString()`, which is the UTC day. From 00:00 to 05:30 IST that is still yesterday, and on the 1st it is the previous month. Affected as default when no date was entered: billing document date, customer return, inquiry, sales order and purchase order dates, drawing numbers, planned goods issue date ("tomorrow" became today), and the prefilled dates of the purchase order, sales order, inquiry and customer return screens.
- **ALSO:** the account validity check in `srv/authorization/userRoleSync.js` used the UTC day, so in that window an account that expired yesterday was still valid in the app and one starting today was not. Role validity already used the local day.
- **CHANGE:** new `todayYMD()` in `srv/common/dateUtils.js` (server time zone, `TZ`), used in all backend places; the screens use the browser's local day.
- **EVIDENCE:** READ-ONLY check on `sapserver`: host and container run in `Asia/Kolkata`. Earlier the same day the server had no `TransactionAttempt` rows, so no SAP document created through the app with a wrong date is known.
- **TEST DECISION:** TEST ADDED — `test/unit/common/localToday.test.js` (child process at 01:30 IST on 1 January; also refuses new uses of the UTC day). Both tests fail on the old code. TEST UPDATED — `customerReturnRfcCreator.test.js`, `salesInquiryRfcCreator.test.js` expected the UTC day.
- **VALIDATION:** `npm run test:coverage` 440/440 suites, 5,319 passed, 13 skipped, lines 98.51%. Unit-only 391/391 suites, 4,797 passed, lines 98.14% (gate >98); exits 1 for `srv/authorization` functions 88.91% (<90, known before this change). ESLint, UI5 lint, secret scan, `git diff --check` PASS. SAP-free E2E 11/11 after the fix in the entry above (the first run was 10/11).
- **NOT VERIFIED:** a real SAP document created between 00:00 and 05:30 IST. SAP was not called.
- **RISK:** a server without `TZ` (the frozen BTP setup) runs in UTC and keeps the old day; set `TZ` there before using it.
- **FINDING, not changed:** role assignments store their start and end as UTC times (`_sapDateToIso`), so a role can start up to 5.5 hours late. The password days in the user list also use the UTC day during that window.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 13:20 IST — A failed read is no longer taken as "nothing found" (scope limit, customer terms, handling units) — PARTIAL (not committed, not deployed)

- **PROBLEM 1 (security):** `setUserScope` refuses a manual user scope above the SAP limit. When the read of that limit failed, it was taken as "no limit" and the grant went on (`srv/authorization/role-rights/scopeManagement.js`).
- **PROBLEM 2:** `getCustomerDefaults` (sales order and inquiry) widens the `KNVV` search to all sales areas when the chosen one has no row. A failed read also triggered this, so payment terms, Incoterms, sales office and group could come from another sales area.
- **PROBLEM 3:** when the plant check of a handling unit failed, plant-limited users saw "no serial numbers" or "Not authorized" instead of the SAP failure. No data was exposed and nothing was posted.
- **CHANGE:** a failed limit read stops the grant; a failed `KNVV` read leaves the fields empty and is logged; serial numbers, packing tree, pack, unpack and delete report the SAP failure (502, or SAP's own 401/403) before any BAPI.
- **TEST DECISION:** TEST UPDATED — `universalSapRbacSync.test.js`, `salesInquiryCustomerDefaultsEdges.test.js`, `handlingUnitAdapterPlantAuth.test.js`; each fails on the old code of each of the five files.
- **VALIDATION:** `npm run test:coverage` 439/439 suites, 5,316 passed, 13 skipped, lines 98.51%. Unit-only 390/390 suites, 4,794 passed, lines 98.14% (gate >98); exits 1 for `srv/authorization` functions 88.91% (<90, known before this change). ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** a failing read against real SAP, and the screens in a browser. SAP was not called.
- **FINDING, not changed:** when the chosen sales area really has no `KNVV` row, the values still come from the customer's first other sales area without a hint to the user. An existing test expects this; owner decision.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 13:16 IST — A failed SAP read no longer takes roles away; audit log without empty entries — PARTIAL (committed locally by the owner as `4087068f`; not pushed, not deployed)

- **PROBLEM 1:** `SapAuthorizationReader` turned a failed `AGR_TCODES` read into "no transactions". Roles proven only by a transaction in the role menu were then revoked, and the run reported `ok`. The neighbouring reads (`AGR_1251`, `AGR_AGRS`, `AGR_1252`) already abort the sync.
- **PROBLEM 2:** every full sync wrote a `policy_change` audit entry even when it changed nothing (about 240 a day on the server, 1,717 of 1,725 entries in 7 days), which hides real changes.
- **PROBLEM 3:** a failed `UST04` read was not logged, so `SAP_ALL` holders silently lost their warning.
- **CHANGE:** `AGR_TCODES` failure aborts the sync and keeps the last verified roles (scheduler retries with backoff); at sign-in with SAP-derived roles it is handled like an `AGR_1251` failure. `UST04` failure is logged and the sync goes on. The run's audit entry is written only when roles, scopes or users changed, or the run failed. Every run is still in `SapSyncRun`. `docs/architecture/sap-user-role-sync.md` updated.
- **TEST DECISION:** TEST ADDED — `test/unit/auth/authorization/syncFailedReads.test.js` (real reader and database, scripted RFC); fails on the old code of each file.
- **VALIDATION:** `npm run test:coverage` 439/439 suites, 5,314 passed, 13 skipped, lines 98.49%. Unit-only 390/390 suites, lines 98.11% (gate >98); exits 1 for `srv/authorization` functions 88.67% (known before this change). ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** a failing read against real SAP. SAP was not called.
- **RISK:** the connection user must keep read access to `AGR_TCODES` when `SAP_ALL` is removed; it is in the role proposed to SAP Basis (`docs/audits/f24-connection-user-minimum-role-2026-12-08.md`). Without it the sync stops instead of revoking roles.
- **ROLLBACK:** revert the commit; no schema or data change. Existing audit entries are not touched.

### 2026-12-21 13:06 IST — Password email, SAP message and package fixes deployed to `sapserver` — PARTIAL (first new email open)

- **WHAT HAPPENED:** PR #52 merged into `development` (`517e446b`) and PR #53 into `main` (`3da5f5b2`). Run `50751621387`: CI and `Auto-Deploy to sapserver` success, 13:05 IST.
- **SERVER CHECK (SSH, read-only):** commit `3da5f5b2`, backend healthy, `/health/ready` UP, no error in the backend log, no open failure alert. Inside the running container: `node-forge` 1.4.5, `semver` 7.8.6, the settled-request message and the retry are present, and a sample user with one day left is rendered as `EXPIRING_SOON`. The owner reports that sign-in works after this deployment.
- **CHANGE HERE:** this file only. TEST DECISION: TEST NOT POSSIBLE — a status note has no behavior.
- **NOT VERIFIED:** a real password email with the new content (2026-12-22 10:00 IST); the nightly backup through the alert script (02:00 IST); the new SAP messages in a browser.
- **NEXT:** after 10:00 IST on 2026-12-22, check both runs. Owner: fill `LOCK_NOTIFY_APP_URL` in the server's `.env` if the emails should have a link.

### 2026-12-21 12:51 IST — A failed daily password check or email is tried again — PARTIAL (deployed 2026-12-21 13:05 IST)

- **PROBLEM:** when the SAP read or the email failed at 10:00, nothing ran again until the next day: failed alerts were marked for a retry after 60 s, but no run ever followed. Since `03e71e71` (this morning, live) each day covers only its own check, so that day's email was lost instead of being sent a day late.
- **CHANGE:** `srv/admin/passwordExpiryNotifier.js` runs the check again after 15 minutes, at most 4 times, then waits for the next day. Alerts are not queued twice. If the mail server accepted an email but its answer was lost, one repeat is possible.
- **TEST DECISION:** TEST ADDED — one test each in `notifiersEdgeCases.test.js` and `passwordExpiryNotifier.test.js`; both fail on the old code.
- **VALIDATION:** `npm run test:coverage` 438/438 suites, 5,312 passed, 13 skipped, lines 98.47%. Unit-only 389/389 suites, lines 98.1% (gate >98); exits 1 for `srv/authorization` functions 88.67% (known, code not touched). ESLint, secret scan, `git diff --check` PASS.
- **NOT CHANGED:** a run missed because the app is down or restarting at 10:00 is skipped until the next day; not running at startup is deliberate in the code.
- **COMMITTED MEANWHILE, not by the agent:** `51e5cbfc` (12:48 IST, local only) holds the email status fix of the entry below.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 12:48 IST — Password email shows the most urgent users correctly — PARTIAL (deployed 2026-12-21 13:05 IST)

- **PROBLEM:** in the password expiry email, users with 1 day or less left were listed as `VALID` with a green `ACTIVE` badge and were missing from the "expiring soon" count: queued events carry the milestone `1_day`, and the code looked for `days`. "Last Changed" was always empty, and the app link was read from `APP_URL`, which no document or example file names.
- **CHANGE:** `srv/admin/passwordExpiryEmail.js` recognizes all `*_day(s)` milestones; `passwordExpiryNotifier.js` adds the last change date that the same check read from SAP, and uses `LOCK_NOTIFY_APP_URL` when `APP_URL` is not set. `.env.example` says the setting covers both emails.
- **TEST DECISION:** TEST ADDED (`passwordExpiryEmail.test.js`) and TEST UPDATED (`passwordExpiryNotifier.test.js`); both fail on the old code. The earlier tests passed a ready-made status, so they missed it.
- **VALIDATION:** `npm run test:coverage` 438/438 suites, 5,310 passed, 13 skipped, lines 98.47%; ESLint, secret scan, `git diff --check` PASS. Unit-only coverage run not repeated.
- **NOT VERIFIED:** a real email.
- **OPEN (owner):** `LOCK_NOTIFY_APP_URL` is empty in the server's `.env`, so both emails have no link to the app.
- **COMMITTED MEANWHILE, not by the agent:** `d0bf4240` (12:46 IST, local only) holds the message fix and the dependency update of the two entries below.
- **ROLLBACK:** revert the commit; no schema or data change.
- **NEXT:** deploy before the next password check, 2026-12-22 10:00 IST.

### 2026-12-21 12:45 IST — Known advisories in `node-forge` and `semver` removed — PARTIAL (deployed 2026-12-21 13:05 IST)

- **REASON:** `npm audit --omit=dev` reported 2 moderate findings (audit finding M-C). Both packages come in through `@sap-cloud-sdk/connectivity`; `srv/`, `server.js` and `tools/` do not load them directly. Exploitability in this app NOT VERIFIED.
- **CHANGE:** `package-lock.json` only: `node-forge` 1.4.2 → 1.4.5, `semver` 7.8.5 → 7.8.6 and two development copies 6.3.1 → 6.3.2. The 14 unused exceptions in `tools/dependency-audit-allowlist.json` are removed, so a new high finding in those packages blocks CI again. Audit report updated.
- **TEST DECISION:** TEST UPDATED — `scanDependencies.test.js` accepts an empty exceptions list.
- **PROBLEMS ON THE WAY:** (1) `npm install` said "up to date" with the old files still on disk, so the first full run did not test the update; repaired and every installed version compared with the lockfile (1,113 packages, 0 mismatches). (2) npm 12 added two unrelated `"optional": true` flags to the lockfile; not kept.
- **VALIDATION:** with the new versions installed: `npm run test:coverage` 438/438 suites, 5,309 passed, 13 skipped, lines 98.47%; `npm run scan:dependencies` 0 findings; `npm ci --dry-run` accepts the lockfile; ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** the Docker image build with the new lockfile (CI does it); the unit-only coverage run was not repeated, because no `srv/` code changed after it.
- **ROLLBACK:** revert the commit.

### 2026-12-21 12:40 IST — Correct message when a lost SAP write was settled by an operator — PARTIAL (deployed 2026-12-21 13:05 IST)

- **REASON:** open item of audit finding H-C. After an operator settled a request with `tools/reconcile-tx-attempts.js`, sending it again answered "This request is still being processed".
- **CHANGE:** `claim()` in `srv/common/transactionAttempt.js`, shared by all create flows: `RECONCILED_FOUND` names the SAP document and says not to send it again; `RECONCILED_NOT_FOUND` says it was not saved and to reopen the form. New code `REQUEST_SETTLED`, still status 409. The request stays refused and SAP is not called, as before. Updated: `docs/runbooks/rollback-and-reconciliation.md` and the audit report.
- **TEST DECISION:** TEST UPDATED — `test/unit/common/transactionAttempt.test.js`; it fails on the old code.
- **VALIDATION:** `npm run test:coverage` 438/438 suites, 5,309 passed, 13 skipped, lines 98.47%. Unit-only 389/389 suites, lines 98.1% (gate >98); exits 1 for `srv/authorization` functions 88.67% in a unit-only run (known, code not touched). ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** the message in a browser. SAP was not called. The server has no `TransactionAttempt` row (read-only count, 2026-12-21), so no user is affected now.
- **ALSO:** the supplier drawing item in Next Steps was already fixed and is closed. `IDEMPOTENCY_KEY_MODE=enforce` stays off: with no create on the server there is no evidence yet that every client sends a key.
- **ROLLBACK:** revert the commit; no schema or data change.

### 2026-12-21 12:31 IST — Failure alerts active on `sapserver` — PASS (first nightly backup through the wrapper open)

- **WHAT HAPPENED:** PR #49 merged into `development` (`32ccf357`) and PR #50 into `main` (`b0ca3c27`); CI passed, no deployment (no runtime file changed). At the owner's request `/opt/sap` was fast-forwarded to `b0ca3c27` without a restart, and the two crontab lines of user `cis` now run `backup.sh` and `healthcheck.sh` through `tools/docker/run-with-alert.sh`.
- **CHANGE HERE:** this file only. TEST DECISION: TEST NOT POSSIBLE — a status note has no behavior.
- **CHECKED:** the health check run by hand in an environment like cron's (exit 0), then started by cron itself at 12:35 IST: no alert, nothing new in `health.log`. Test alert and all-clear sent at 12:36 IST with the owner's go: both accepted by the mail server, and the owner reports that both arrived.
- **NOT VERIFIED:** the nightly backup through the wrapper (first run 2026-12-22 02:00 IST).
- **ALSO CHECKED:** `TRUST_PROXY_HOPS` is in the server `.env` twice with the same value (1), and the app uses 1: harmless, nothing changed.
- **ROLLBACK:** `crontab /opt/sap/backups/crontab-before-alerts.txt` on the server.
- **NEXT:** read `backup.log` after 02:00 IST.

### 2026-12-21 12:12 IST — Email when a backup or health check fails — PASS (active on the server 2026-12-21; test alert received)

- **REASON:** cron wrote failures only to log files. The owner chose the lock-alert recipients (`LOCK_NOTIFY_TO`). The server's postfix has no relay host, so cron `MAILTO` is not used.
- **CHANGE:** new `tools/docker/run-with-alert.sh` runs a cron job and emails with `curl` and the SMTP settings in `.env` when the job exits non-zero or prints anything: at the start or change of a problem, once a day while it lasts, and when it ends. `healthcheck.sh` retries for about 40 s, so a deployment restart is not reported. `docs/deployment/docker.md` has the crontab lines.
- **TEST DECISION:** TEST ADDED — `test/unit/tools/runWithAlert.test.js` (5 tests).
- **VALIDATION:** `test/unit/tools`, 37/37 suites, 379 passed; ESLint, secret scan, `git diff --check` PASS. On the server: SMTP sign-in with these settings over verified TLS succeeded; no email was sent.
- **NOT VERIFIED:** a real alert email; the crontab on the server (unchanged so far).
- **LIMIT:** it cannot report that the whole server, its network or cron is down.
- **NEXT:** merge into `main`. These files do not count as runtime files, so no deployment runs: fast-forward `/opt/sap` by hand (no restart), then change the two crontab lines.

### 2026-12-21 12:09 IST — Password email and backup fixes deployed to `sapserver` — PARTIAL (first new email open)

- **WHAT HAPPENED:** PR #47 merged into `development` (`61de3e40`), PR #48 into `main` (`43f83b7b`, 12:04 IST). Run `50744004880`: CI and `Auto-Deploy to sapserver` success.
- **SERVER CHECK (SSH):** commit `43f83b7b`, backend healthy, `/health/ready` UP, both fixes present, no error in the backend log. `backup.sh` run once by the agent at 12:09 IST: exit 0 (before: 1), new encrypted database and configuration files written.
- **CHANGE HERE:** this file only. TEST DECISION: TEST NOT POSSIBLE — a status note has no behavior.
- **NOT VERIFIED:** the password email with the new content (next check 2026-12-22 10:00 IST); deletion of a backup older than 14 days on the server (none is that old yet); restore.
- **NEXT:** after 10:00 IST on 2026-12-22, check that no alert of that day is still pending and that the email names users about to expire first.

### 2026-12-21 11:49 IST — Password email reports today's users again; backup cleanup runs again — PARTIAL (deployed 2026-12-21; first new email open)

- **SERVER CHECK (SSH, read-only except the backup below):** `20f90c04` running, backend healthy, `/health/ready` UP, database UP, role sync and lock check `ok`, no deadlock, no backend error since the deployment, 7% disk used, certificate valid to 2027-11-23.
- **BACKUP:** ran `/opt/sap/backup.sh` at 11:44 IST; encrypted database and configuration files written. Exit code 1 from the defect below. Restore NOT TESTED.
- **PROBLEM 1 (password expiry email):** each daily check queues about 214 users, but one run sent at most 100, oldest first. 1,881 alerts were unsent and the 2026-12-21 email reported the 2026-12-13 check. **FIX:** `srv/admin/passwordExpiryStore.js` and `passwordExpiryNotifier.js` claim all events of the current cycle, users about to expire first (the email lists 50 and counts the rest); the monitor counts pending events of the current cycle. Older unsent rows stay in the table until the one-year retention.
- **PROBLEM 2 (`backup.sh`):** `chmod 600 backups/*` failed on three files owned by root (2026-12-17), so the script stopped before deleting backups older than 14 days. **FIX:** it changes only its own two new files and deletes only old `*.age` files. Docs updated: `docs/deployment/docker.md`, `docs/deployment/postgresql.md`.
- **TEST DECISION:** TEST ADDED — `test/unit/tools/backupScript.test.js`, and one test each in `passwordExpiryStore.test.js` and `passwordExpiryNotifier.test.js`. All three fail on the old code.
- **VALIDATION:** `npm run test:coverage` 437/437 suites, 5,304 passed, 13 skipped, lines 98.47% (includes the 7 PostgreSQL suites; the earlier 437 also counted the performance suite, not run now). Unit-only 388/388 suites, lines 98.1% (gate >98); that command exits 1 because `srv/authorization` functions are 88.67% in a unit-only run (threshold 90, met in the full run; code not touched here). ESLint, secret scan, `git diff --check` PASS.
- **NOT VERIFIED:** both fixes on the server; a real email with the new content.
- **OPEN ON THE SERVER (owner):** no failure alert reaches anybody, because cron writes the output of `backup.sh` and `healthcheck.sh` only to log files; `TRUST_PROXY_HOPS` is in `.env` twice; `data/db.sqlite` (2026-12-17, before PostgreSQL) is still there unencrypted; restore drill; `SAP_ALL` of the SAP connection user.
- **ROLLBACK:** revert the commit; no schema or data change.
- **NEXT:** commit, pull request into `development`, then `main` (deploys), before the next password check at 10:00 IST.

### 2026-12-21 11:41 IST — Login fixes merged into `main` and deployed to `sapserver` — PASS (server check reported by the owner)

- **WHAT HAPPENED:** PR #45 merged into `development` (`6506c41e`, 11:27 IST) and PR #46 from `development` into `main` (`20f90c04`, 11:33 IST), both by the owner. All CI jobs passed. Run `50739919893`, attempt 1: `Auto-Deploy to sapserver` success, 11:37 to 11:39 IST; its script requires `/health/ready` = `UP` and rolls back otherwise.
- **SECOND ATTEMPT:** a re-run of the same workflow at 11:39 IST was cancelled before its deployment job ran a step, so GitHub shows the run as "cancelled". It did not touch the server.
- **CHANGE HERE:** this file only. TEST DECISION: TEST NOT POSSIBLE — a status note has no behavior.
- **NOT VERIFIED:** whether `/opt/sap/backup.sh` ran before the deployment (the deploy script does not run it); whether any production query needs more than 30 s.
- **ROLLBACK:** the deploy script tagged the previous healthy image `saps4hana-fullstack:before-update` on the server; steps in `docs/deployment/docker.md`.
- **SERVER CHECK (2026-12-21 11:41 IST):** the owner reports that sign-in and the pages work on the server. Not observed by the agent.
- **NEXT:** confirm that a current backup exists; watch the backend log for `PostgreSQL connection lost` during the first day.

### 2026-12-21 11:22 IST — Fix the SAP audit log user filter; close the remaining login findings — PARTIAL (deployed 2026-12-21 11:39 IST; filter not tried on the screen with real SAP)

- **REQUEST / SCOPE:** Owner: fix all issues first, then run CI. Covers the open findings of today's login work. No push, no CI run.
- **CHANGE:** `srv/integration/s4hana/admin/SecurityAuditLogAdapter.js` sent `IT_USER`, which `RSAU_API_GET_LOG_DATA` does not have, so every audit log read with a user filter failed with `field 'IT_USER' not found`. It now sends only `IT_R_USER`. The transaction and event filters had no caller and used names SAP does not list (`IT_TCODE`, `IT_EVENT`); they are removed. `docs/abap/SAP_SYSLOG_DISCOVERY.md` corrected.
- **EVIDENCE:** the owner-approved READ-ONLY read at 11:12 IST today used exactly these parameters (`IS_INTERVAL`, `ID_FILE_SEL_SIMPLE`, `IT_R_USER`) and returned 16 rows, all for the requested user. No new SAP call for this change.
- **CLOSED WITHOUT CODE, "Kennwort" message:** three real wrong passwords today were answered with "Invalid username or password", not "expired", so the suspected wrong message does not occur on this system. The message for an expired password stays **Not verified** with real SAP.
- **CLOSED WITHOUT CODE, missed daily password expiry check:** the Docker machine on the Mac had run 3.6 hours while the containers existed for 38.8 hours, and the Mac's power log shows sleep phases this morning. The daily timer stands still during sleep. A server that does not sleep is not affected.
- **TEST DECISION:** TEST UPDATED — `test/unit/admin/SecurityAuditLogAdapter.test.js` now fails when any parameter unknown to SAP is sent.
- **VALIDATION:** `npx jest --coverage` → 437/437 suites, 5,304 passed, 13 skipped; lines 98.47%, statements 96.95%, branches 85.17%, functions 97.49%. Unit-only → 387/387 suites; lines 98.1%, statements 96.3%, branches 84.06%, functions 95.36% (gate: lines above 98%). `npm run lint`, UI5 lint, `npm run scan:secrets`, `git diff --check` → PASS. `npm run test:e2e:sap-free` → 11/11 suites.
- **NOT VERIFIED:** the filter on the admin SAP Logs screen with real SAP; the local Docker image does not contain this fix.
- **RISK / ROLLBACK:** low; code revert.
- **NEXT:** owner approved the push ("Push and run CI"). Read the CI result of the PR into `development`, merge it, then open the PR `development` into `main`.

### 2026-12-21 11:06 IST — Branch checked in local Docker and running there — PASS (local Docker only; not deployed)

- **REQUEST / SCOPE:** Owner: "Check First in my local Docker First." No code change, no commit, no push, no server deployment.
- **THROWAWAY CHECK:** image built from the working tree of `fix/login-remaining-issues`, run in temporary containers with a mock SAP (removed afterwards). PASS: login; container restart kept the session, asked for the SAP password and accepted it; database stopped → login refused with 0 SAP calls, logout 503, signed-out cookie stayed signed out; database frozen → login refused after 5 s, logout 503 after 10 s, user info after 30 s; everything worked again afterwards.
- **LOCAL STACK (environment change on the owner's Mac):** `saps4hana-backend` recreated from the new image; `saps4hana-postgres` not restarted. The start added the tables `AppSession` and `AppLoginThrottle`. `/health/ready` UP; `/health/dependencies`: database UP, rfcSdk UP, sapSync FRESH. Values of the compose settings unchanged. Row counts after the start: password snapshots 273 (unchanged), audit log 972 (971 before).
- **BACKUP / ROLLBACK:** `backups/local-before-login-check-20261221-1105.dump` (git-ignored, not encrypted; table list read back, restore not tried). Old image kept as `saps4hana-fullstack:before-login-check`: tag it `latest` and run `docker compose -f docker-compose.yml up -d --no-build --no-deps backend`. The two extra tables can stay.
- **FINDING (explained in the entry above):** the local daily password expiry check last ran on 2026-12-19 10:00 IST although the container was up since then.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — no code change.
- **REAL SIGN-IN, FAILED (typed by the owner, 11:06 IST):** SAP answered HTTP 401 three times ("SAP did not accept the user name and password"); the app then blocked that user until 11:21 IST, as designed. `AuthAdapter.js`, which sends the password to SAP, is identical in the old and new image. Stored SAP data: password valid (daily check of 2026-12-19) and no lock found before these attempts. A wrong password is INFERRED, not proven; the SAP lock state after the three attempts is **Not verified**.
- **DIAGNOSIS (11:10 IST):** the owner reports that the password works in SAP GUI, so the wrong-password inference above is open again. Checked without a new SAP sign-in: the deployed image sends the password to a mock SAP exactly as typed (plain, symbols, leading and trailing spaces, umlauts, 40 characters) and asks for client 220; the SAP address uses the host name, and its certificate is accepted (one READ-ONLY GET without credentials, HTTP 401); the user's lock flag was 0 at the lock check of 11:07:10 IST, after the three refusals. So no fault was found in the app. Cause UNKNOWN; candidates: a different password reached the login page (autofill), or SAP GUI uses another system or client, or signs in without a typed password. The same symptom on 2026-11-02 was never explained.
- **DIRECT SAP CHECK (typed by the owner in the terminal, READ-ONLY):** `curl` on the same catalog address, client 220, outside the app: **HTTP 401**. SAP refuses the typed user and password without the app too, so the refusal is not caused by this branch or by Docker. Fourth refusal seen today; whether the SAP GUI logon in between reset SAP's counter is **Not verified**.
- **SAP GUI CLIENT:** the owner reports client 220, the same as the app. Still open: whether the GUI system is the app's system, whether the password was typed there (no SSO), and whether it has non-ASCII characters.
- **SAP AUDIT LOG (READ-ONLY, owner's go; user KHUSHAL, 11:00 to 11:15 IST, one successful read as the SAP connection user, DS4/220):** password check failed at 11:06:37, 11:06:49, 11:06:50 (app) and 11:08:54 (the direct `curl` check); SAP **locked the user at 11:08:54**; three more HTTP logons were refused at 11:09 (reason 53, while locked); SAP GUI logon with a password **successful at 11:11:36**; HTTP logon with a password **successful at 11:12:03** on the Gateway catalog, the service the app uses for its password check. So SAP saw a wrong password in the first four attempts, and HTTP sign-in works now. Who unlocked the user, and whether the password was changed, was not read.
- **SAP LOCK LIMIT:** the user was locked at the fourth failure seen in this window. Whether SAP's limit is below 5 or an earlier failure counted is UNKNOWN. The app stops at 3.
- **FINDING (fixed in the entry above):** `SecurityAuditLogAdapter.js` sends `IT_USER`, which this SAP system does not know (`field 'IT_USER' not found`), so reading the security audit log with a user filter fails. `IT_TCODE` and `IT_EVENT` are not in the discovered parameter list either (`docs/abap/SAP_SYSLOG_DISCOVERY.md`: `IT_R_USER`, `IT_R_TCD`, `IT_R_MSG`). For the read above, a temporary script left out `IT_USER`.
- **REAL SAP SIGN-IN AND RESTART (local Docker, browser, 11:16 to 11:18 IST) — PASS:** the owner signed in with a second SAP user (client 220); app roles were derived from SAP and the dashboard showed live figures. After a restart of `saps4hana-backend` (ready in 5 s) the saved session was kept, the page stayed signed in and asked "Enter your SAP password again".
- **AFTER THE RESTART (READ-ONLY, real SAP, browser, 11:18 to 11:20 IST) — PASS:** the owner entered the SAP password in the prompt (`reauthenticate` HTTP 200) and the dashboard figures loaded; the purchase order list, the company code value help and one purchase order's Object Page (OData V4) loaded SAP data. The browser's only failed calls were expected: one 401 that opened the prompt, and one 403 on the first `$batch`, repeated successfully with a CSRF token.
- **NOT VERIFIED:** a sign-in as KHUSHAL in the app (block until 11:21 IST; SAP accepts the password), the other modules' pages after a restart, a real SAP write, and the production server.
- **NEXT:** push `fix/login-remaining-issues` and open the PR into `development` when approved.

### 2026-12-21 11:03 IST — Time limit for all PostgreSQL queries — PARTIAL (not committed, not deployed)

- **REQUEST / SCOPE:** Owner answered "Add time limit" to the frozen-database finding of the entry below. No SAP call, no schema change, no new dependency or setting.
- **CHANGE:** `srv/common/PostgresService.js`, which every PostgreSQL connection of the app passes: a query without an answer after 30 s ends its connection, so the request fails, PostgreSQL rolls the transaction back and the pool replaces the connection. Connecting is given up after 10 s. Not limited: advisory lock waits (`srv/authorization/assignmentLock.js` waits for a running SAP sync), streamed results, and the schema deployment at start (`srv/common/databaseDeploy.js`). Documented in `docs/deployment/postgresql.md`.
- **TEST DECISION:** TEST ADDED — `test/unit/common/postgresServiceConnection.test.js` (limit, per-query reset, no timer left, exceptions, connect limit).
- **VALIDATION:** full self-hosted server, temporary `postgres:18` container frozen, mock SAP: `getUserInfo` answered after 30 s and `logout` answered 503 after 35 s (before: no answer within 25 s, when the check stopped); login refused after 5 s with 0 SAP calls; after the thaw the signed-out cookie stayed signed out, the other session and a new login worked, the server process never stopped. `test/postgres` 38/38. `npx jest --coverage` → 437/437 suites, 5,304 passed, 13 skipped; lines 98.47%, statements 96.94%, branches 85.17%, functions 97.49%. Unit-only → 387/387 suites; lines 98.1%, statements 96.29%, branches 84.05%, functions 95.36% (gate: lines above 98%). `npm run test:e2e:sap-free` → 11/11. `npm run lint`, `npm run scan:secrets`, `git diff --check` → PASS. UI5 lint not run: `app/` not touched.
- **ASSUMPTION (INFERRED):** no normal query of the app needs more than 30 s. Not measured on the production database.
- **RISK / ROLLBACK:** a valid query slower than 30 s, or one waiting that long for a row lock, now fails. A request that makes several queries in a row can take longer than 30 s to fail. If the limit hits during COMMIT, whether the write was saved is unknown. Rollback is a code revert.
- **NOT VERIFIED:** production database, real SAP sign-in in a browser.
- **NEXT:** commit, push `fix/login-remaining-issues`, PR into `development`.

### 2026-12-21 10:58 IST — Database outage through the full server; SAP 401 page read — PARTIAL (verification only, no code change)

- **REQUEST / SCOPE:** Owner said "Next" after declining the push. Closed the open check that needed no push: a database outage through the running self-hosted server.
- **METHOD:** `NODE_ENV=production CDS_ENV=selfhosted` server process, temporary `postgres:18` container (removed afterwards), mock HTTPS SAP. Temporary script, not in the repository.
- **PASS, PostgreSQL stopped:** login with a right and a wrong password refused in 5 ms and 2 ms with 0 SAP calls; a signed-in user stays signed in; sign-out answers 503. After the restart: the signed-out cookie stays signed out, the other session still works, login works, the server process never stopped.
- **FAIL, PostgreSQL frozen:** login is refused after 5.0 s with 0 SAP calls, but `getUserInfo` and `logout` with a session cookie got no answer within 25 s, and after the thaw that cookie was still signed in because the sign-out was never processed. INFERRED cause: the role reads that `srv/auth/authorization/capEnforcer.js` makes on every request have no time limit. The same would apply to every page, so a fix is an app-wide database time limit, not a login change. Not changed.
- **SAP READ-ONLY:** one GET of the Gateway catalog on the configured system without credentials (it cannot count as a wrong password): HTTP 401, HTML page titled "Anmeldung fehlgeschlagen", no `sap-message` header, no match for the "locked" or "expired" patterns of `AuthAdapter.js`. So the German "expired" finding is not reproduced for a request without credentials; the page for a real wrong password stays **Not verified** (that test counts toward the SAP lock and needs the owner's go).
- **TEST DECISION:** EXISTING TEST SUFFICIENT — no code change; `test/unit/auth/signInFailClosed.test.js` and `test/unit/auth/sessionRestart.test.js` cover the refused paths.
- **NEXT:** owner decides on an app-wide database time limit (decided: add it, see the 11:03 IST entry); push `fix/login-remaining-issues` when approved (the three login fixes were committed as `c5c3496a` at 10:56 IST, not by the agent).

### 2026-12-21 10:55 IST — Fix three remaining login defects — PARTIAL (not committed, not deployed)

- **REQUEST / SCOPE:** Owner asked to fix all necessary login issues first, without waiting for CI. Reviewed the login page, route guard, password dialog, `auth-service.js`, session store, cookie, CSRF, throttle and `AuthAdapter.js`. No SAP call, no schema change. PR #44 was merged into `development` at 2026-12-21 10:49 IST (`0fb70f54`).
- **ROOT CAUSES AND CHANGES:**
  1. `Login.controller.js`: `onLogin` had no guard while a sign-in was running and the fields stay enabled, so a second Enter sent a second password check that counts toward the SAP lock. It now returns while busy.
  2. `sapSessionStore.js`: after a failed delete, `restore()` loaded the row again, so the old cookie signed back in (reproduced). Ended sessions with an undeleted row are now never restored, and the minute sweep deletes them again.
  3. `srv/auth/authDatabase.js` (new; replaces the same helper in `sessionPersistence.js` and `loginThrottlePersistence.js`): a query without an answer is given up after 5 s. Before, sign-in was still waiting after 20 s with a frozen PostgreSQL.
- **TEST DECISION:** TEST ADDED — cases in `test/unit/controller/loginController.test.js`, `test/unit/auth/sessionRestart.test.js`, `test/unit/auth/sessionPersistence.test.js`.
- **VALIDATION:** real temporary `postgres:18` container, throttle and session persistence called directly: stopped → refused in 2 ms; restarted → works at once; frozen → refused in 5.0 s; unfrozen → works. `npx jest --coverage` → 437/437 suites, 5,297 passed, 13 skipped; lines 98.47%, statements 96.94%, branches 85.16%, functions 97.48%. Unit-only → 387/387 suites; lines 98.09%, statements 96.29%, branches 84.04%, functions 95.35% (gate: lines above 98%). `npm run test:e2e:sap-free` → 11/11. `npm run lint`, UI5 lint, `npm run scan:secrets` → PASS.
- **NOT VERIFIED:** a database outage through the full running self-hosted stack; a real browser and SAP sign-in.
- **RISK / ROLLBACK:** the list of undeleted sessions is in memory: if the server restarts before the retry succeeds, the row stays until the idle or absolute limit. A write given up after 5 s may still be carried out. Rollback is a code revert.
- **FINDING (closed, see the audit log filter entry above):** `AuthAdapter.js` treats any 401 text containing `kennwort` as an expired password, so a German SAP message for a wrong password might show "expired". The SAP text is **Not verified**.
- **NEXT:** commit, PR into `development`, then `development` into `main`.

### 2026-12-21 10:45 IST — Commit and push the sign-in and sign-out changes for `development` — In Progress

- **REQUEST / SCOPE:** Owner asked to push this branch to `development`, merge there, and then be able to merge to `main`. No code change in this entry and no SAP call.
- **CHANGE:** Committed the entries of 2026-12-21 below on `fix/login-throttle-persistence-race`. Path: PR into `development`, merge commit after the required checks, then a PR from `development` into `main` that the owner merges. Before this, `origin/development` was 21 commits behind `origin/main` and 0 ahead; a trial merge had no conflicts.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — the suites recorded in the 10:43 entry; CI runs them again on both PRs.
- **VALIDATION:** pre-commit `git diff --check`, `npm run lint`, `npm run scan:secrets` and `repoHygiene.test.js` run before the commit. CI results are on the PRs, not recorded here.
- **NOT VERIFIED:** deployment; real browser and SAP sign-in; real PostgreSQL outage.
- **NEXT:** run `/opt/sap/backup.sh`, then the owner merges `development` into `main` and approves the deployment.

### 2026-12-21 10:44 IST — Decision: `/health/ready` stays as it is — PASS (documentation only)

- **DECISION:** Owner answered "Leave as is" to: "Should the health check also cover the sign-in tables?". `/health/ready` keeps checking `saps4hana.admin.UserLockMonitor` only, so it can report `UP` when only the sign-in tables fail; sign-in then refuses by itself. No code change.
- **CHANGE:** Current Status and Next Steps here, and the session-loss audit.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/repoHygiene.test.js`.
- **VALIDATION:** `repoHygiene.test.js` → 3/3 tests PASS; `npm run scan:secrets` → 0 findings; `git diff --check` → PASS.
- **NEXT:** review, commit and open a PR for the sign-in and sign-out changes.

### 2026-12-21 10:43 IST — Show an error when sign-out cannot delete the saved session — PARTIAL (not committed, not deployed)

- **REQUEST / SCOPE:** Owner answered "Show an error" to: "Should sign-out show an error when the saved session cannot be deleted?". No SAP call, no schema change.
- **CHANGE:** `srv/auth/sapSessionStore.js`: `destroySession(sid, { mustDelete: true })` rejects after the cleanup when the saved row could not be deleted; every other caller still only logs. `srv/auth-service.js` / `.cds`: `logout` clears the cookie first, then answers 503 on that failure. UI: `AuthService.logout()` resolves to whether the server confirmed; `BaseController.onLogout` shows the success toast only then; `Login.view.xml` shows an error strip otherwise (`logoutFailedMsg` in both i18n bundles). The error also appears when the sign-out request fails for any other reason, such as a lost connection. Docs: `docs/deployment/docker.md`, session-loss audit, `docs/e2e-coverage-matrix.md`.
- **ERROR / RESOLUTION:** The first version used a `MessageBox`; the browser test failed because the message was not visible after the move to the login page (INFERRED: UI5 routing closes open dialogs on navigation). Replaced by the strip on the login page; the same test then passed.
- **TEST DECISION:** TEST ADDED — `test/unit/frontend/signOutFailed.test.js`, cases in `test/unit/auth/frontendAuthStorage.test.js`, `test/integration/sessionRestart.test.js` (503 over HTTP, cookie cleared, then 200) and `test/e2e/shell/verifySapPasswordPrompt.e2e.js`. TEST UPDATED — `test/unit/auth/authService.test.js`.
- **VALIDATION:** `npx jest --coverage` → 437/437 suites, 5,294 passed, 13 skipped; lines 98.47%, statements 96.94%, branches 85.16%, functions 97.48%. Unit-only → 387/387 suites; lines 98.08%, statements 96.26%, branches 84.03%, functions 95.23% (gate: lines above 98%). `npm run test:e2e:sap-free` → 11/11. `npm run lint`, `npm --prefix app/fiori-app run lint`, `npm run scan:secrets`, `git diff --check` → PASS.
- **NOT VERIFIED:** a real PostgreSQL outage on a running self-hosted stack; a real browser and SAP sign-in. The browser test mocks the 503.
- **RISK / ROLLBACK:** after a failed delete the saved row stays until the idle limit (1 h default) or absolute limit (8 h default) ends it. Rollback is a code revert.
- **ASSUMPTIONS:** none.
- **NEXT:** review, commit and open a PR.

### 2026-12-21 10:37 IST — Refuse sign-in when the counters or the session cannot be saved — PARTIAL (not committed, not deployed)

- **REQUEST / SCOPE:** Owner answered "Refuse sign-in" to: "If the database is down, should sign-in be refused or still allowed?". Scope is sign-in and the SAP password dialog only. No SAP call, no schema change.
- **CHANGE:** `srv/auth/loginThrottle.js`: new `ready()` restores the counters if that failed at startup, pings the table, and saves again every counter whose last write failed; failed writes are now logged instead of swallowed. `srv/auth/loginThrottlePersistence.js`: `ping()`. `srv/auth/sapSessionStore.js`: `persist()` rejects on failure. `srv/auth-service.js`: login and `reauthenticate` stop before SAP when `ready()` is false; login ends the new session and sets no cookie when it cannot be saved. The user sees "Sign-in is temporarily unavailable. Please try again in a few minutes." `server.js`: startup log text. Docs: `docs/deployment/docker.md`, session-loss audit.
- **TEST DECISION:** TEST ADDED — `test/unit/auth/signInFailClosed.test.js` and one case in `test/postgres/loginThrottlePersistence.test.js`. TEST UPDATED — `test/unit/auth/sessionRestart.test.js`: the case asserting that a failed save does not fail the sign-in failed after the change, as expected, and now asserts the new rule.
- **VALIDATION:** Full Jest with coverage thresholds, without `test/performance` → 435/435 suites, 5,287 passed, 13 skipped; lines 98.47%, statements 96.94%, branches 85.16%, functions 97.48%. `test/performance` → 3/3 tests; `test/unit/tools` after this documentation edit → 373/373 tests. Unit-only coverage → 386/386 suites; lines 98.09%, statements 96.28%, branches 84.03%, functions 95.26% (gate: lines above 98%). `npm run test:e2e:sap-free` → 11/11. `npm run lint`, `npm run scan:secrets` (0 findings), `git diff --check` → PASS.
- **NOT VERIFIED:** a real PostgreSQL outage on a running self-hosted stack; a real browser and SAP sign-in; UI5 lint not run (`app/` untouched).
- **RISK / ROLLBACK:** nobody can sign in while PostgreSQL is down; users already signed in are not affected by this change. Rollback is a code revert; no data or schema is involved.
- **ASSUMPTION:** `reauthenticate` follows the same rule because its password check also counts toward the SAP lock.
- **NEXT:** review, commit and open a PR; decide the logout and `/health/ready` questions in Next Steps.

### 2026-12-21 10:29 IST — Push throttle fix through PR #43 — PARTIAL (merged; deployment result not verified)

- **REQUEST / SCOPE:** Owner asked to check and push `main`, then to open a pull request, then to turn on Auto-fix. No code change and no SAP call in this entry.
- **CHANGE:** Pushed four local commits (`088de853`, `15bb502a`, `68f53bfd`, `0dafe819`) to the new branch `fix/login-throttle-persistence-race` and opened PR #43 into `main`. `khushalDhanani` merged it at 2026-12-21 10:25 IST as `101a2857`. Updated Current Status and Next Steps here.
- **ERROR / RESOLUTION:** The first `git push origin main` was rejected with `GH013`: changes to `main` must be made through a pull request, and 2 required status checks are expected. The rule was not bypassed; the branch and PR replaced the direct push.
- **TEST DECISION:** EXISTING TEST SUFFICIENT — `test/unit/tools/repoHygiene.test.js` for this documentation change; the merged commits carry their own tests.
- **VALIDATION:** Before the push: `npm run lint` PASS; `npm run scan:secrets` → 1,476 tracked files, 0 findings; `npx jest test/unit/auth test/unit/serverLifecycle.test.js test/unit/tools/repoHygiene.test.js --coverage=false` → 80/80 suites, 850/850 tests PASS, with a non-fatal `MaxListenersExceededWarning`. On PR #43 the three Jest shards, `Build, Test & Validate`, UI5 lint/build and MTA, image smoke test, and SAP-free browser E2E succeeded; the same jobs succeeded on `main` in run `50731455361`. For this documentation edit: `repoHygiene.test.js` → 1/1 suite, 3/3 tests PASS; `npm run scan:secrets` → 0 findings; `git diff --check` → PASS.
- **NOT VERIFIED:** The result of the `Auto-Deploy to sapserver` job in run `50731455361` (in progress when read), `/health/ready` after it, and whether `/opt/sap/backup.sh` was run before it. Also still open: real browser session across a restart, SAP step-up, and OData V4 behavior.
- **NEXT:** Confirm the deploy result and backup, then choose the throttle and session persistence failure behavior.
