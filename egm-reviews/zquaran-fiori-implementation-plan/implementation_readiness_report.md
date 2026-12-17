# Stage 9: Implementation Readiness Test

**Document:** `docs/zquaran-fiori-implementation-plan.md`
**Range reviewed:** lines 22–93 (phases 1–4, affected files, validation, delivery gates)
**Round:** 1
**Reviewers:**
- egm-implementation-readiness and egm-codebase-details, both checked against `implementation-readiness-standard`. Both read the code, the tools, the tests and `docs/zquaran-pdf-wrapper.md`.
- egm-style, which read only the plan.

## Verdict: not ready. The plan should still be archived.

The plan proposes work that is already built, under `wm/` and not `mm/`. Many of its "proposed" paths and its "open" contract items contradict the code. What it leaves genuinely open is the **Adobe-route proof render and business acceptance**. Nobody can run that safely from lines 22–93 plus the wrapper doc without guessing.

Stage 8's outcome stands:
1. The D-R2 switch now.
2. Your route decision.
3. Archive the plan.

The one new deliverable Stage 9 adds: **if the Adobe route stays, add a short runbook (about 12 lines) for the §6 step 4 proof render to `docs/zquaran-pdf-wrapper.md`.** It is a doc change only, with no code.

## 🔴 Blockers (the proof render cannot be run safely)

- **R1. No reference output exists, and getting one is itself an output write** (plan :24, :80; wrapper :79-80).
  - `docs/evidence/2026-10-26/zquaran/` holds source code and contracts only.
  - The PDF capture in ZMM_R_062 is commented out (plan :16). So the only reference is a ZQUARAN run, which creates a spool request or a print. There is no go and no cleanup defined for that run.
  - `tools/check-label-pdf.py:12` forbids committing a real PDF, so there is no defined place to store one.
  - **Fix:** name the source of the reference. Either use an existing business print, scanned and stored outside git, or run ZQUARAN with its own written go and record the spool number. Then name the storage place (commit only the masked `--json`) and the approver.
- **R2. No named test document and no expected label count** (plan :28; wrapper :78-79). The document must meet every one of these conditions:
  - its number exists in **one year only**, because the report reads MSEG without a year;
  - all its batches carry characteristic 0818 or 0828;
  - there is no older LTAP `WENUM` match;
  - its plant is in the tester's scope;
  - the same `P_TEXT` and `IV_TEXT` value is used in both runs.

  `EV_LABEL_COUNT` is the wrapper's own claim, so it cannot serve as the check. **Fix:** record MBLNR, MJAHR, the text and the expected count from the reference *before* asking for the go.
- **R3. No method for running the proof call.** The doc does not say whether to use the SE37 test frame, a script or the Fiori action. SE37 runs as the dialog user, not the RFC user, so authorization behaves differently. No proof script exists in `tools/`. **Fix:** name the caller, the user, the exact parameters and where `EV_PDF` is saved.
- **R4. The spool before/after check is not defined** (wrapper :55, :80).
  - The query is missing: which `RQOWNER`, which `RQCRETIME` window, and whether to use SP01 or a TSP01 read.
  - "Output records" is unnamed: NAST, ADS/FP logs, or nothing.
  - There is no pass rule.
  - **Fix:** give the exact READ-ONLY reads and the pass rule "zero new rows". State that the same go covers them.
- **R5. No stop or rollback rule.** **Fix:** "On any failure: stop; record the spool number and the difference; do not delete the spool without a separate go; the screen stays closed (D-R2)."
- **R6. The only comparison tool does not fit the form being proven.**
  - `tools/check-label-pdf.py` measures the **4×6 copy**: `page_pt (288, 432)`, fixed mm positions, one page at a time (`:3,25,845`).
  - The active wrapper has no `IV_FORM` (wrapper :88). The proof therefore renders the original `ZMM_AF_017`, and the checker would mark a correct render as FAIL.
  - **Fix:** use these comparison rules for the original form: same page count, same text per label after masking, page size equal to the reference within ±1 pt, and a visual check plus scan of the barcode. Mark the 4×6 checker as applying only after the form copy and `IV_FORM` are in place.

## 🔴 Blockers (the plan contradicts the code)

- **Lines 52, 65, 67, 68.** The `mm/` paths do not exist. The feature lives at:
  - `app/fiori-app/webapp/modules/wm/quarantine-label/`;
  - `srv/wm/quarantine-label/{service.cds,service.js,labelOutput.js}`;
  - `srv/integration/s4hana/wm/QuarantineLabel{Adapter,DataReader,Utils}.js`;
  - `test/e2e/wm/verifyQuarantineLabels.e2e.js`.

  An implementer who follows the plan would build a second, parallel module.
- **Line 48, "endpoint names and payloads remain unassigned".** They are assigned: `generateLabels(MaterialDocument String(10), MaterialDocumentYear String(4), Text String(50)) returns LabelPdf { PdfBase64: LargeString }` (`service.cds:21-22,84`). The actions `labelRows`, `listDocuments` and `getPlantContext` also exist (`:89,94,101`).
- **Lines 42 and 53, year "only if Phase 1 establishes".** The year is already a required input, both in the UI (`qlYear`) and on the server (`QuarantineLabelAdapter.js:74`).
- **Lines 44 and 71, "binary/media response … beta streaming".** What was built is base64 inside JSON, returned by a POST action (`service.cds:21-22,81-84`).

## 🟡 Major

- **Approvers are not named** (lines 26, 28, 90; wrapper :75). The doc does not say who gives the proof-render go or who signs off business acceptance, and does not define what counts as a "written" go. **Fix:** name the role for each go and record every go in WORKSTATUS.
- **The gates cannot be measured.**
  - Gate 1 should be a checklist that points to the rows of wrapper §4. Year and roles are decided; text meaning and reprint audit are still open.
  - Gate 4 needs listed acceptance rules (R6), a mandatory print at 100% plus a scan, and named regression suites.
  - Gates 2 and 3 should name their files and the command. Gate 3 must say "E2E is mocked; not SAP proof".
  - The gates and the phase exit lines (:30, :48, :59) are two separate sets of criteria. Make each gate read "Phase N exit evidence met and recorded".
- **Line 28, "only after side effects are understood".** "Understood" has no pass condition. Replace it with the R4 record plus the go.
- **Lines 30 and 48, sequencing.** It is unclear whether Phase 2 may start before Phase 1 exits.
- **Line 43, mixed-plant documents.** The code rejects the whole request with 403 (`QuarantineLabelAdapter.js:75-77`). Say so.
- **Line 44.** "Safe filename", "prevent caching" and "sensitive" name no header. Specify the headers explicitly, or note that base64-in-JSON makes the header question moot.
- **Line 45 and line 78, timeout.** Timeout is listed as a failure case, but the adapter has no timeout handling (nothing matches "timeout") and no test covers it. Specify the timeout or drop it from scope. RFC timeouts arise in `RfcClient.js`.
- **Line 46 vs line 54.** "Retry where safe" contradicts "no retry with unknown side effects". A render timeout is exactly that case. **Fix:** retry only after validation, no-data and authorization errors.
- **Line 66.** The shell title is set in `controller/AppShellRouteTitleManager.js`, not in `App.controller.js`.
- **Line 68.** The runner is `test/e2e/runSapRoundTrips.js` (`npm run test:e2e:sap`), and it has no quarantine entry. The doc does not say whether a render counts as a "write".
- **Line 71, versions.** CAP 10.1.1, UI5 CLI 4.0.71 and minUI5 1.136.0 are correct. The UI5 runtime is **1.136.22** (`ui5.yaml:19`), not 1.136.5. PDFViewer already runs on it (`QuarantineLabels.view.xml:126`, `MibLabel.view.xml:135`).
- **Line 83, nothing named.** Name these:
  - the suites: `npx jest test/unit/wm/quarantineLabel* test/unit/wm/zquarLabel* test/integration/wm/quarantineLabelDocuments.test.js`;
  - the guards: `test/e2e/support/writeGuard.js`, `test/liveSapGate.js`;
  - the commands: `npm run validate:mta`, `npm run test:e2e:sap-free`.

## 🟢 Nits

- Line 93: the PARTIAL/BLOCKED rule is good. Keep it.
- Gate 5: replace "truthful" with "WORKSTATUS lists the proof call, the go reference, the spool before/after result and the acceptance sign-off".
- Lines 52/53, 55, 57, 65, 78: "who decides", "rapid duplicate", "all locales" (only `i18n.properties` and `i18n_en.properties` exist), "focused", and "SAP 4xx/5xx" (the adapter uses RFC).
- Stale text outside the target, to fix along with matrix row 58: `test/e2e/runAllE2E.js:149` and `test/e2e/wm/verifyQuarantineLabels.e2e.js:6,9,242` still say "not yet activated".

## Test coverage today, against plan validation (lines 77–81)

| Plan item | Covered | Missing |
|---|---|---|
| L77 unit | Input normalization, 503 TFDIR fail-closed, 400 before any SAP read, 404, plant 403, mapping, IV_FORM, non-PDF answer rejected, stale preview, single-flight (`quarantineLabelAdapter.test.js`, `quarantineLabelOutput.test.js`, `quarantineLabelsController.test.js`, `zquarLabel*.test.js`) | A test that rejects a 51-character text; a cited year contract |
| L78 integration | `listDocuments` and `getPlantContext` through CAP (`quarantineLabelDocuments.test.js`, `capEnforcementLive.test.js`, `userWiseDbEnforcement.test.js`) | **No CAP-level test for `generateLabels` or `labelRows`**; SAP errors, timeout and session error through CAP |
| L79 Playwright | Route, invalid input, preview, download, print dialog, changed input, 503, denied role (`verifyQuarantineLabels.e2e.js`, `verifyRoleMatrix.e2e.js`, `verifyActionFailures.e2e.js`). All mocked | 404 in the browser, missing SAP data, a browser-level double-click test, input change *during* loading, reload/back, session expiry |
| L80 business | None | No proof render and no acceptance record |
| L81 HU regression | HU suites exist | None named |

## Not checked

- The page size and layout of the original `ZMM_AF_017`. It is inferred not to be 4×6.
- The contents of the tests beyond their names and the lines cited.
- Live SAP state: FMODE, TSP01 behaviour, the users on <SELF_HOSTED_SERVER>.
- No tests were run.

## Summary

| Item | State |
|---|---|
| This plan | Archive it (Stage 8). Needs your approval. |
| D-R2 Preview switch | Code, one line plus one test. Needs your approval. |
| Route decision | Yours: is the 10:55 decision (Adobe authoritative) still true? |
| If Adobe stays | Add the 12-line §6 step 4 runbook to `zquaran-pdf-wrapper.md` (R1–R6, approvers), then the proof render with your written go |
| Test gap | No CAP-level integration test for `generateLabels` or `labelRows` |
