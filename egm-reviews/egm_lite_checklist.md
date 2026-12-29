# Checklist: fix what the audit of 2026-12-29 found

**Goal:** close the audit's findings that code can close, with a run as proof. Audited commit: `27d9ba9b`. The other open points are in
`WORKSTATUS.md`, Next Steps, groups 2, 3 and 6.

**Baseline of the work:** commit `27d9ba9b`; the only change in the working tree was this file.

**Spec review:** 8 findings of a fresh reviewer, all accepted and worked in below.

**Result:** all points done on 2026-12-29, live on the server since then (release `d85c7b6a`). The review of the finished diff
found six more points, see "Second round". After the fixes: 5,904 unit and integration tests passed, 13 skipped; 15 of 15 browser
suites without SAP passed; the server check S1 passed. F2b: no other create form has the fault. Proof: `WORKSTATUS.md`, Changes Log.

**Audit result:** 5,893 unit and integration tests passed, 13 skipped (live SAP tests and one local certificate check); 14 of 14
browser suites without SAP passed; lint, UI5 lint, secret scan, accessibility and performance passed.

## Fixes

- [x] **F1 (Medium) Notification list, unclear result.** In
  [MaintenanceNotifications.controller.js:425](../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/MaintenanceNotifications.controller.js),
  `_runNotifLifecycleByNumber`: only a 4xx answer is a refusal and stays as it is. After any other failure show a message box and read
  the list again. Same rule as BC-37 on the maintenance order page. Reproduced: 0 list reads, 0 error boxes.
- [x] **F2 (High) Create notification can create a second one.** Reproduced with simulated answers: after a successful create the form
  stays filled, gets a new `requestKey` and an active button; opening "Create" again and one press sent a second request with another
  key, which the server cannot recognise. After "NOT confirmed" the button stays on too. In
  [CreateMaintenanceNotification.controller.js](../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js)
  and its view, as on the maintenance order form:
  - `submitBlocked` after a success and after "NOT confirmed" (`blockSubmitIfNotConfirmed`); checked by the button and by `onSubmit`;
  - `onResetForm` clears `submitBlocked`, `selectedPlantName` and `selectedEquipName`;
  - `_onRouteMatched` resets a blocked form before it takes over the equipment of Installed Equipment.
  - Deliberate choice: after "NOT confirmed" the server could look the notification up on a second press. The screen gives that up, so
    that all create forms behave the same. After a lost connection the button stays on and sends the same key; the server decides.
- [x] **F2b Siblings.** Check every other create form for a second send after a successful create; fix the same fault.
- [x] **F3 (Low) Debug output.** Remove the two `console.log` lines and the two timers that only feed them in
  [HandlingUnitLabelActions.js:59-76](../app/fiori-app/webapp/modules/wm/handling-unit/controller/HandlingUnitLabelActions.js).
- [x] **F4 (Low) Setting.** Document `SMOKE_AUTH_USER` where the smoke test is described: form `user:password`, a secret, exported in the
  shell, without a value. `S4_SYSTEM_LABEL` stays out on purpose (`WORKSTATUS.md`, "LEFT OUT ON PURPOSE").
- [x] **F5 (Low) Texts.** Two English messages in `MaintenanceOrderDetail.controller.js` (required fields of operation and component) move
  into both text files.

## Tests (TEST ADDED and TEST UPDATED)

- [x] **T1** Unit tests. F1 in `test/unit/pm/maintenanceNotificationsController.test.js`: 504 "NOT confirmed", connection lost, refused.
  F2 in a test of the create controller: success and "NOT confirmed" turn sending off, reopening gives an empty form and keeps the
  equipment taken over, reset clears the names, refusal and lost connection keep the key. One text row and one view row in
  `test/unit/controller/blockSubmitIfNotConfirmed.test.js`.
- [x] **T2** New browser suite `test/e2e/pm/verifyNotificationActions.e2e.js` with simulated answers: in process, complete and create, each
  as success, refusal, "NOT confirmed" (504) and lost connection; create, then open the page again. Registered like
  `verifyMaintenanceActions`. The cases for F1 and F2 must fail before the fix and pass after it.
- [x] **T3** Full run: `npm run test:coverage`, all browser suites without SAP, ESLint, UI5 lint, secret scan, `git diff --check`.

## Records

- [x] **R1** `WORKSTATUS.md`: new entry; correct the line that says the field lengths still need a pull request into `main` (PR #146 is
  merged, `5d1514a7` runs on the server); add the blockers below that are missing there.
- [x] **R2** `egm-reviews/BROWSER_CHECK_2026-12-28.md`: F1 as BC-39, F2 as BC-40.

## Check on the server, READ-ONLY

- [x] **S1** Field lengths on the create screens of release `5d1514a7`, in the owner's Chrome. Nothing is saved. If
  Chrome is not available: NOT VERIFIED. That release did not hold F1 to F5, BC-37 and BC-38; they were
  checked on `d85c7b6a` (`BROWSER_CHECK_2026-12-28.md`, seventh check).

## Second round: findings of the diff review

Baseline: commit `536c45e8`, clean working tree. A fresh reviewer gave 6 findings, all accepted.

**Result:** all points done on 2026-12-29, not committed. 5,921 unit and integration tests passed, 13 skipped; 15 of 15 browser suites
without SAP passed. G7: operation, component and drawing send one key per dialog; a repeated cost center sets the same value; the role
screens write only the app's own database. No fault found there by reading the code.

- [x] **G1 (High) A notification can get lost.** After a lost connection the form keeps its key. An equipment taken over then goes out with
  the old key, and the server answers with the first notification as if it were the new one. Server: a known key with other content is
  refused (409, "Nothing was saved this time"). Screen: a takeover starts an empty form with a new key; that refusal turns Create off.
- [x] **G2 (Low) Unclear 409 answers.** `srv/pm/maintenance-notification/service.js` uses the wording of `transactionAttempt.js`, so the form
  turns Create off.
- [x] **G3 (Low) Late answer.** An answer changes the form only if the form still has the key that was sent.
- [x] **G4 (Low) Plant name after Reset.** A late plant lookup writes the name only if the plant is still in the form.
- [x] **G5 (Low) Maintenance order form.** Reset clears the names of equipment, functional location and work center. The rules of G1 (screen)
  and G3 apply there too; its server already refuses a reused key.
- [x] **G6 (Low) Records.** This file, the BC table and the branch text in `docs/deployment/docker.md`.
- [x] **G7 Check.** Dialogs for operation, component, cost center and drawing, and the role screens: second send after a success.
- [x] **G8 Tests.** Unit, integration and browser cases that fail before the fix; then the full run.

## Not in this checklist, with the reason

- **CAP warnings for `create()` and `get()`** (three names in two services). They only say that CAP offers no typed method inside the
  server; the screens call these actions over HTTP, which works. A new name also needs new rows for the stored rights
  `HandlingUnitService.create` and `PackingInstructionService.create`. `srv/authorization/catalogueSeed.js` fills them only once, so the
  warehouse roles would lose "create" on the server until a database write. Recommendation: leave the names.
- **11 audit entries "high"** in development packages (`tar`, `pacote`, `parse5` and what uses them). Production has 0. `npm audit fix`
  offers no fix for `tar` and `pacote`; a trial update stopped at an npm rule that forbids remote packages.
- **Browser suites that read from SAP.** SAP is read only with a personal sign-in, and the test users have none. They need an SAP test
  user (owner decision). Until then the owner's Chrome is the only way.
- **Kept on purpose by the owner:** five server APIs without a screen, `runIntegrationDiagnostics`, the empty AI tables.

## Blockers that code cannot close

| Who | What |
| --- | --- |
| Owner | Private repository; sample plants 0001 and 0003; `CSP_ENFORCE`; `IDEMPOTENCY_KEY_MODE`; SAP test user; a written "go" for each save test |
| SAP Basis, ABAP | `SAP_ALL`; missing read rights; `S_SERVICE` entries; MIB label function; alias for Incoterms |
| IT | Daily copy of the backups to another machine; the packet loss of 2026-12-26 |

## Assumptions

- `[⚠️ UNVERIFIED]` Which errors SAP really sends when a notification change is unclear. The simulated answers use the texts and codes of
  the server code.
- `[⏳ ACK]` Real saves in SAP are not tested. Each needs a written "go".

The fixes end as PARTIAL until they are deployed and checked. Commit, push, pull request and deployment are not part of this checklist; each needs its own approval.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
