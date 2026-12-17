# Stage 5: Initial Zoom Out Review

Target: `docs/abap/zmm_af_017_4x6-spec.md` (lines 1..136, full file)
Date: 2026-12-10
GoldfishContext: none. The target has no Markdown links.
Reviewers: `egm-zoom-out` (standard `zoom-out-standard`) and `egm-inventive-catalyst` (Mode: REVIEW). Each ran in its own fresh context and read the repository read-only.

**Verdict (zoom-out): Needs revision.** The plan for copying the form is small and keeps old callers working. The gaps are in how the copy gets used and in how it handles long values.

## Part A: Zoom-out reviewer (simplicity and scope)

### A1. 🟡 Major: a second 4 x 6 renderer already exists, and the spec never mentions it
- **Citation:** Decisions: "get the same as from the programme: the label comes from the SAP Adobe form, not from a browser rebuild."
- **Problem:** The app already prints a 4 x 6 label from the browser:
  - `app/fiori-app/webapp/modules/wm/quarantine-label/util/ZquarLabelPdf.js` and `ZquarLabelLayout.js` draw it;
  - `QuarantineLabelPreviewManager.js:166` and `QuarantineLabelActionCoordinator.js:72-74` call it;
  - the CAP `labelRows` action feeds it.

  `tools/check-label-pdf.py` checks both outputs against the same layout. The spec does not say whether the browser path will be removed, kept as a fallback, or run alongside the SAP copy. Two copies of the same label drift apart, and A3 shows they already have.
- **Recommendation:** Add one paragraph saying what happens to the browser renderer once the SAP copy is live: remove it (and `labelRows`, if nothing else uses it), or keep it and say why.

### A2. 🟡 Major: nothing in the app can select the new form
- **Citation:** §5 option 1: "only the Fiori app uses the copy (through the wrapper, sections 6 and 7)". §7: "Per-plant settings (no source since 2026-11-03; where they live is undecided)".
- **Problem:** `QuarantineLabelAdapter.generate()` sends `IV_FORM` only when it is given a `resolveOutput` callback. `srv/wm/quarantine-label/service.js:14` never passes one, so the form name is always null. With §5 option 1 the report keeps the original form, so neither the report nor the app would ever print the 4 x 6 copy. Test 6 cannot run either.
- **Recommendation:**
  - Add the settings source to the Decisions table as a blocking PENDING item.
  - Ask whether the setting needs to be per plant. One global setting, or making the copy the default, may be enough.
  - Record whatever the user chooses as a decision.

### A3. 🟡 Major: the label texts the spec keeps conflict with the user's later changes
- **Citation:** §2.2: "all fields, bindings, captions/static texts and their wording and order". §3, Strip row: "F-06-00-SOP-WH-002-01/09/2016".
- **Problem:** On 2026-10-31 the user asked for four changes (`docs/archive/WORKSTATUS-archive-2026-10-31.md:6338`):
  - form number "F-06-01-SOP-WH-002-04/04/2026";
  - "Item code" instead of "Material code";
  - no inspection lot on the label;
  - lowercase "of" in the container number.

  The browser renderer, `check-label-pdf.py` (`strip_texts`, `alt_captions`) and the demo PDFs in `docs/label/samples/` all follow these changes. The spec tells the developer to keep the original texts, so either the user's changes are dropped or the checker accepts text the spec forbids.
- **Recommendation:** Ask the user whether the 2026-10-31 changes apply to the SAP copy, and record the answer in Decisions. Then make §2, §3 and the checker's expected strings agree.

### A4. 🟡 Major: the spec says the mm values can be adjusted, but test 2 fixes them
- **Citation:** Decisions: "The mm values in section 3 are a design proposal ... Adjust them in the Designer preview". §8 test 2.
- **Problem:** Lines 24–60 of `tools/check-label-pdf.py` hold every position from §3, with tolerances of 0.5 to 1 mm. Any adjustment the spec invites makes test 2 fail, and the layout is kept in two places: the spec table and the `SPEC` dict.
- **Recommendation:** Do one of these:
  - (a) make the §3 numbers the acceptance spec and remove "adjust them";
  - (b) say that any Designer change must also update `SPEC` in `tools/check-label-pdf.py`, and name that file as the source of truth.

  (b) is the smaller change.

### A5. 🟢 Nit: two settings that must always agree
- **Citation:** §7, `QuarantineLabelForm` and `QuarantineLabelSize`.
- **Problem:** The size setting exists only to warn when it disagrees with the form.
- **Recommendation:** Keep the size check that is already built (`srv/wm/quarantine-label/labelOutput.js`). When the settings source is decided (A2), consider working out the size from the form.

### A6. 🟢 Nit: detail level in §3
- **Citation:** §3, "Why 10 pt, not 11".
- **Problem:** The coordinates are the deliverable, but the font-width arithmetic is a rationale, not an instruction.
- **Recommendation:** Optional: shorten it into a note.

### Areas with no findings
- **Rebuilding something SAP already provides:** none. The copy keeps the interface and every binding. Adding `IV_FORM` with a default is the smallest change that keeps old callers working. The wrapper guard matches `docs/abap/z_mm_quar_label.fugr.abap:313-325`. The CAP interface check (`QuarantineLabelAdapter.js:53-70`) and `qlPageSizeMismatch` already exist.
- **Premature optimization:** none.
- **File references:** all the files the spec names exist.
- **Not checked by this reviewer:** the evidence JSON files, the ABAP draft beyond `IV_FORM`, and the barcode module arithmetic.

## Part B: Inventive catalyst reviewer (false compromises)

### B1. 🟡 Major: "then are cut" goes against a recorded user decision
- **Citation:** §3 "Long values": "wrap to 2 lines, then shrink to 9 pt, then are cut."
- **Problem:** On 2026-10-27, the same day as this draft, the user ruled cutting out: "We Don't want to Long Vale Turncat in lable or print all the Detailed are necessary to show" (`docs/archive/WORKSTATUS-archive-2026-10-31.md:5624-5629`). The app's 4 x 6 path never cuts text; it refuses an overfull label with `labelTooFull` (`ZquarLabelLayout.js:197-245`). Real data already overflowed on labels 282–322 of 528. The Adobe copy would cut those values silently, on a regulated quarantine label.
- **Proposed fix:**
  - Put the data rows in a flowed subform, so a long value pushes the rows below it down.
  - Keep the barcode in a fixed area at the bottom.
  - Let real overflow run onto an extra page, and have CAP refuse the job when the PDF has more pages than `GT_FINAL` has rows.
  - Cheaper alternative: the wrapper checks value lengths against a capacity table measured in the Designer and returns `INVALID_INPUT`.
- **Trade-offs:**
  - A flowed layout is harder to keep to the fixed mm row tops in §3, and needs its own SFP preview test.
  - Counting pages assumes one page per row.
  - A capacity table goes out of date when someone changes the form.

### B2. 🟡 Major: the whole-dot barcode depends on the browser print dialog
- **Citation:** §4: "Never set a module that isn't a whole number of printer dots". §8 test 3: "at 100 % (no fit-to-page)".
- **Problem:** In daily use the PDF is printed from a hidden iframe through the browser print dialog (`QuarantineLabelActionCoordinator.js:166-171`). Browser PDF viewers often default to "fit to printable area", which shrinks the bars to fractions of a dot. The only safeguard is the operator remembering to print at 100%.
- **Proposed fix:**
  - Cheapest: set the form's print scaling to None in Designer, which writes `/PrintScaling /None` into the PDF.
  - Stronger: print through the SAP output device that §8 test 5 already plans (SPAD, 203 dpi), so the browser is not in the print path.
- **Trade-offs:**
  - Browsers handle `/PrintScaling` unevenly, so it reduces the risk without removing it.
  - Printing through the spool needs Basis to set up the device, adds a second print path, and loses the in-app preview-then-print flow.

### B3. 🟢 Nit: a wrong page size only produces a warning
- **Citation:** §7: "a PDF that isn't 288 x 432 pt (± 1 pt) shows a warning on screen (`qlPageSizeMismatch`)".
- **Problem:** A PDF of the wrong size can still be printed (`QuarantineLabelPreviewManager.js:195-203`).
- **Proposed fix:** When a size is configured and `PageSizeOk === false`, turn off Print and keep the preview, the same fail-closed approach as `labelTooFull`.
- **Trade-off:** A wrong setting for one plant blocks printing until someone fixes it.

### B4. 🟢 Nit: no rule for a barcode value longer than 10 characters
- **Citation:** §3 Barcode: "A longer value must not get a module below 0.375 mm"; §4: "82.5 mm. That fits the 83.0 mm content width."
- **Problem:** The spec states the limit but not who enforces it. There is 0.5 mm to spare, and one extra character adds 5.5 mm. The bound field is "not verified" (§1). The app refuses this case (`barcodeTooLong`); the Adobe copy has no matching check.
- **Proposed fix:** The wrapper, or CAP before rendering, checks the length of the barcode value and returns `INVALID_INPUT`.
- **Trade-off:** This is one more rule that must change whenever the barcode area changes, and it is another change to the draft wrapper.

**Not checked by this reviewer:** how the installed ADS version handles flowed subforms or print scaling, and the contents of `tools/check-label-pdf.py`.

## Highest risks
1. **B1:** the SAP copy, as written, brings back the silent cutting of values that the user ruled out.
2. **A2:** as the code stands, nothing selects the new form, so the SAP work would produce a form nobody can print.
