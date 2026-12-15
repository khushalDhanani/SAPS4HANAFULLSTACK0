# Stage 5: Initial Zoom Out Review

**Target:** `docs/zquaran-fiori-implementation-plan.md` (lines 1..93, the whole file)
**Date:** 2026-12-11
**GoldfishContext:** none. The target has no Markdown links.

**Reviewers:** both ran in parallel, each in a fresh context, and read the repository only.
- `egm-zoom-out`, against the `zoom-out-standard`
- `egm-inventive-catalyst`, in REVIEW mode

**Main-session check:**
- Line 3 still says "proposed implementation".
- The feature exists at `app/fiori-app/webapp/modules/wm/quarantine-label/` and `srv/wm/quarantine-label/`.
- The plan's paths (lines 52 and 65) say `mm/`.
- Row 58 of `e2e-coverage-matrix.md` exists and is 🟢 browser / 🔴 SAP.

## Verdict: stale and already built, though on a different route from the plan. Archive it.

The plan did its job on 2026-10-26: `docs/archive/WORKSTATUS-archive-2026-10-31.md:158` records "PASS for planning only". Everything it proposed has since been built under `wm`.

The only part still open is the Adobe-form proof render. That is already tracked in `docs/zquaran-pdf-wrapper.md` §6 and in the open route decision (`egm-reviews/zquar-4x6-design/intermediate_zoom_out_report.md`).

A status-record rewrite would only repeat what the archived WORKSTATUS entries already say. A merge has nowhere natural to go, because `zquaran-pdf-wrapper.md` already owns the SAP contract.

**Gate status (zoom-out reviewer):**

| Gate | Status | Evidence |
|---|---|---|
| 1. SAP contract | Partly done | Wrapper `Z_MM_QUAR_LABEL_PDF` designed (`zquaran-pdf-wrapper.md`) and activated in DEV as `$TMP` (archive:150). The proof render and reference comparison were never done (archive:5242, `zquar-current-layout.md:15`). |
| 2. Backend and controlled tests | Done | `srv/wm/quarantine-label/service.js:11-39`. Tests: `quarantineLabelAdapter.test.js`, `quarantineLabelOutput.test.js`, `quarantineLabelsController.test.js`, `quarantineLabelDocuments.test.js`. |
| 3. Fiori screen, matrix and E2E | Done, with mocks only | Route `wm/quarantine-labels` (`manifest.json:300-302,414-417`), tile (`Dashboard.view.xml:253`), suite registered (`runAllE2E.js:149-150`), matrix row `:58`. 7/7 passed (archive:57). |
| 4. Real SAP output and business acceptance | Adobe route: not done. Browser route: largely done | The browser route was checked live in <SAP_DEV_CLIENT> (archive:64-72). The user reported a physical reprint with a successful barcode scan, and a 528-label document (archive:136). |
| 5. Focused diff and truthful WORKSTATUS | Not checked | |

## 🔴 Blockers

**B1. The status on line 3 is false.**
- It reads: "Status: proposed implementation; no application or SAP changes authorized".
- The feature ships at `wm/quarantine-labels`, and the wrapper is active in DEV (archive:150). A reader would plan the work again.
- **Fix:** move the file to `docs/archive/` with the banner shown below, and repoint `docs/zquaran-pdf-wrapper.md:5`.

**B2. The plan's core rules (lines 27 and 30) forbid the route that actually ships.** The two rules are "Do not … duplicate its business queries in JavaScript" and "No … locally fabricated PDF substitutes for the verified SAP form".
- `labelRows` ports ZMM_R_062_F01 into JavaScript through RFC_READ_TABLE. The browser then draws the PDF (`ZquarLabelLayout.js`, `ZquarLabelPdf.js`).
- Both routes are wired as buttons side by side (`QuarantineLabels.view.xml:39,42`).
- The Adobe branch can never use a configured form: `service.js:14-17` never passes `resolveOutput`.
- The user chose option 2 (archive:142,5340). But `zmm_af_017_4x6-spec.md:10` quotes the user, on the same date, as "the same as from the programme … not from a browser rebuild". **The two quotes conflict.**
- Archiving settles the doc. The route decision itself stays with you. It is the same open question raised in the doc 1 and doc 5 reviews.
- **Catalyst option (Extraction).** The wrapper draft already has `Z_MM_QUAR_LABEL_DATA`, a 1:1 port of F01 (`zquaran-pdf-wrapper.md:33-38`). If it were remote-enabled, `labelRows` could call it, and both routes would share one data source owned by SAP. Only the renderer would differ.
  - Cost: an SAP activation and transport.
  - **Not verified** whether that function module is active.
- **Catalyst interim option.** Make the browser route a fallback that applies only while the plant has no `QuarantineLabelForm` configured (`zmm_af_017_4x6-spec.md:111-116`).
  - Cost: two label looks for the same document, and two code paths to maintain.

**B3. "One material document per request" (line 7) no longer holds.**
- The browser route prints up to 20 documents in a single PDF (`QuarantineLabelActionCoordinator.js:4,39-45,51-122`). The Adobe action takes exactly one (`service.cds:84`).
- There is also a document list, `qlDocTable`, served by `listDocuments` (`service.cds:88-90`), which the plan never mentions.
- Batch printing exists only on the browser route, so the code is quietly tilting the route decision.
- **Fix:** say explicitly whether batch printing is in scope. If the Adobe route wins, the catalyst suggests calling `generateLabels` once per document in a loop. The cost is either one print dialog per document or a new PDF-merge dependency, because jsPDF cannot merge PDFs.

## 🟡 Major

- **Lines 52 and 65–68 give the wrong paths.** They say `mm/`. The real paths are `modules/wm/`, `srv/wm/`, `srv/integration/s4hana/wm/` and `test/e2e/wm/`; the user chose WM (archive:2488). The shell title is set in `AppShellRouteTitleManager.js:39-40,133-134`, not in `App.controller.js` (line 66).
- **Lines 9, 17, 42, 43 and 53 still list decided items as open.** All were decided on 2026-10-26 (archive:2488, `zquaran-pdf-wrapper.md:14-19`):
  - the year is required;
  - roles are WarehouseClerk, WarehouseManager and Admin;
  - non-admin users see only their own plants;
  - preview, then browser print or download.
- **Printing policy (line 9).** Browser printing is already built for both routes (`QuarantineLabelActionCoordinator.js:149-175`). SPAD (`zmm_af_017_4x6-spec.md:25-26,126`) only matters if SAP prints directly, and the plan excludes that.
  - The catalyst recommends recording the policy as "browser print at 100%, no SAP spool" and making the physical print test (spec test 3) the acceptance gate.
  - Known limit: `labelOutput.js:15-16,35-43` reads only the first MediaBox, so a PDF that uses object streams returns "could not be checked".
- **Line 44, response type.** What was built returns `PdfBase64` in JSON from an action (`service.cds:22,81-84`, archive:2490). That was the right minimal choice, and the media and beta-streaming question (line 71) was never needed.
- **Line 18, evidence location.** The evidence is now in `docs/evidence/2026-10-26/zquaran/` (archive:2515), not in `/private/tmp`.

## 🟢 Nits and confirmations

- **Lines 13–16, the confirmed evidence, are accurate:**
  - `ZMM_R_062_S01.abap:6` uses `p_mblnr OBLIGATORY`;
  - F01:22 has `WHERE mblnr = @p_mblnr` with no year;
  - F01:332, :347 and :369 have `FP_JOB_OPEN`, `'ZMM_AF_017'` and `FP_JOB_CLOSE`.
  - Line 19 (the catalog search) matches archive:162.
- **Lines 71 and 83:** the version and MCP notes are outdated implementation detail.
- **Already done well:**
  - Plant authorization happens on the server for every route (`QuarantineLabelAdapter.js:72-80`).
  - The function-module and `IV_FORM` checks run before the call and fail closed (`:29-70`).

## Stale text next to the target (out of scope, not edited)

- **`docs/e2e-coverage-matrix.md:58`** still says "`Z_MM_QUAR_LABEL_PDF` not yet activated" and "fails closed with 503". The function has been active since 2026-10-26 (archive:150). The 🔴 in the SAP column is still right, because nothing has proven the render.
- **`docs/zquaran-pdf-wrapper.md:3-4,77`** says "Nothing is created, activated" and lists gate 3 as pending. Its own line 88 and archive:150 contradict this.

## Proposed archive banner

```markdown
> **Superseded 2026-10-26/27:** implemented as WM Quarantine Labels (`modules/wm/quarantine-label/`, `srv/wm/quarantine-label/`, `srv/integration/s4hana/wm/`).
> Decided: year required; roles WarehouseClerk/WarehouseManager/Admin, own plants; preview + browser print/download; PDF as base64 in a CAP action.
> SAP contract: `docs/zquaran-pdf-wrapper.md`; browser 4x6 route: `docs/label/zquar-4x6-same-label.md`; evidence: `docs/evidence/2026-10-26/zquaran/`.
> Open: which label route is authoritative (SAP Adobe form vs browser `labelRows`), user decision.
```

## Smallest action (needs your approval)

1. `git mv` the file to `docs/archive/` and add the banner above.
2. Repoint `docs/zquaran-pdf-wrapper.md:5`.
3. Optionally, correct the stale text at `e2e-coverage-matrix.md:58` and `zquaran-pdf-wrapper.md:3-4,77`.

The route decision comes first. If the Adobe route wins, the browser path and its live-verified fixes are deleted.

## Not checked

- Live SAP state: whether `Z_MM_QUAR_LABEL_PDF` and `Z_MM_QUAR_LABEL_DATA` are active, whether `IV_FORM` exists, and whether the form copy exists.
- Gate 5, the commit state of the quarantine files.
- Current CAP and UI5 versions.
- Locales other than `i18n.properties`.
- Cleanup of the preview on session expiry, and the PDFViewer setting `isTrustedSource="true"` (`view.xml:126`).
