# Stage 6: Comprehension Test

Target: `docs/abap/zmm_af_017_4x6-spec.md`
FeatureRange: lines 1..136. DetailedRange: N/A (the document has no implementation plan section).
Date: 2026-12-10
Reviewer: `egm-comprehension`, run directly in a fresh context, with no document standard and no context files. It read only the target.

## What this proposes

The document proposes a new Adobe form: a copy of `ZMM_AF_017` (the quarantine label form) laid out for a 4 x 6 in portrait page (101.6 x 152.4 mm, 288 x 432 pt) on a 203 dpi printer. The copy keeps the original interface (`ZMM_FI_017`), field bindings, texts and barcode content. Only the geometry changes: 10 pt text throughout, a rotated "QUARANTINE" strip down the left edge, a larger Code 128 B barcode with a 0.5 mm module, and specific mm coordinates for each element.

It also proposes adding an optional `IV_FORM` parameter to the wrapper function `Z_MM_QUAR_LABEL_PDF` (default `ZMM_AF_017`, restricted to forms on interface `ZMM_FI_017`). Per-plant settings in the CAP/Fiori app would choose the new form and turn on a check that the returned PDF is 4x6.

The document ends with a test plan (SFP preview, a PDF checker script, print and scan tests, SPAD setup, an app test) and transport steps. Many items are still PENDING: the form name, printer model, output device, package and transport request.

## How the existing system works, per this document

Quarantine labels are printed by `ZMM_R_062` / `ZQUARAN`, using Adobe form `ZMM_AF_017`. The form takes one table, `GT_FINAL` (type `ZMM_TT_026`, rows `ZMM_S_013`). It prints captions and values (Material Name, GRN No./Date, INW. No, Qty/Container, Manufacturer, Supplier, Batch, Mfg/Expiry date, Net Weight, Prepared by), plus a 10-character Code 128 subset B barcode whose printed number equals its encoded value. The document only implies that `ZMM_R_062` is a report and `ZQUARAN` its transaction.

A Fiori app ("Quarantine Labels") gets the label PDF through CAP, which calls the RFC wrapper `Z_MM_QUAR_LABEL_PDF`. The active wrapper (<SAP_DEV_CLIENT>) always renders `ZMM_AF_017` and sits in package `$TMP`.

The document does not give the current page size or barcode dimensions; it only links to `docs/label/zquar-current-layout.md` for them.

## Findings

### C1. 🟡 Major: the document never states the original label's size or barcode size, so its main goals cannot be checked
- **Citation:** "Decisions and limits" ("Increase size of barcode"); §1, the "Current layout" row; §3; §4.
- **Problem:** The user asked to "Increase size of barcode", but the document never gives today's page size, barcode module or barcode width. It only points to an external file. A reader cannot confirm that 0.5 mm / 72.5 mm is an increase, or how big the jump to 4 x 6 is.
- **Also missing:** why a 4 x 6 label is needed (a new printer? a warehouse request?).

### C2. 🟡 Major: SAP objects and how they relate are never introduced
- **Citation:** "Decisions and limits" ("ZQUAR label from ZQUARAN, option 1"); the Limits list; §2 step 1; §5.
- **Problem:**
  - `ZMM_R_062`, `ZQUARAN`, `ZQUAR` and `Z_MM_QUAR_LABEL_PDF` appear with no one-line definition. Only §5 ("new report and transaction") hints at what they are.
  - `ZQUAR` is never explained.
  - "option 1" refers to options that are never listed.
  - §2 relies on the wrapper before §6 defines it.
- **Missing overview:** there is no short description of either chain: report/transaction → form, and Fiori → CAP → RFC wrapper → form. That chain is the existing system the whole document changes.

### C3. 🟡 Major: the user-decision quotes cannot be understood without the conversation they came from
- **Citation:** "Decisions and limits" ("Size will be my", "get the same as from the programme", "option 1").
- **Problem:**
  - The quotes are fragments of answers to questions the reader never sees. "Size will be my" is not a sentence.
  - "the programme" is presumably `ZMM_R_062`, but this is not stated.
  - "The user" is never identified, so the reader cannot tell whose authority each decision carries.

### C4. 🟡 Major: §7 does not say what is already built
- **Citation:** §7 ("no source since 2026-11-03; where they live is undecided") and the date line ("Draft, 2026-10-27").
- **Problem:**
  - It is unclear whether the `IV_FORM` sending, the interface check and `qlPageSizeMismatch` are already built or only proposed. The header covers only SAP, not the repo.
  - "No source since 2026-11-03" is unexplained, and it is later than the document's own date.
  - "Where they live is undecided" is an open decision with no owner and no PENDING marker.

### C5. 🟡 Major: the status labels and evidence annotations are not defined
- **Citation:** §1 (READ-ONLY, MEASURED, INFERRED, "Not verified"); the package row ("TDEVC READ-ONLY 2026-10-26, DLVUNIT HOME, parent <SAP_DEV_PKG_PARENT>").
- **Problem:**
  - The document has no legend for its status words.
  - "READ-ONLY" next to an evidence file could mean a read-only SAP query or a file permission.
  - The document does not say why `DLVUNIT HOME` and parent `<SAP_DEV_PKG_PARENT>` make ZAMM a suitable package.
  - "Decoding was done without printing the value" only makes sense once the reader reaches the no-real-data rule in §8, and the two are not linked.

### C6. 🟢 Nit: some numbers in §3 are not explained
- **Citation:** §3, "a value column at x 36.3"; the "Left captions / values" row.
- **Problem:** x 36.3 is never derived. The stated formula gives 13.7 + 23.9 + 1.41 = 39.01, but the table says 39.1.

### C7. 🟢 Nit: "date columns" includes Net Weight
- **Citation:** §3, "the three date columns" and the "Date columns" row.

### C8. 🟢 Nit: 0.5 mm is not exactly 4 dots
- **Citation:** §4, "Never set a module that isn't a whole number of printer dots" against "narrow bar 0.5 mm".
- **Problem:** 4 dots at 203 dpi is 0.5005 mm. The document should say which value to enter in Designer, or that the driver rounds it.

### C9. 🟢 Nit: label abbreviations are not expanded
- **Citation:** §3 row tops ("INW. No", "GRN").

### C10. 🟢 Nit: the wrapper's error behaviour is vague
- **Citation:** §6 ("Messages name the form used", `EV_RESULT = INVALID_INPUT`); §7 ("fails with a clear error").
- **Problem:** The document does not say which messages these are, what `EV_RESULT` is, or what text the user sees.

### C11. 🟢 Nit: the stated audience does not match the content
- **Citation:** the header ("For the ABAP developer"); §7; §8.
- **Problem:** §7 and several tests are for the app team, Basis or the user. The header should name all of them, or say which sections each group owns.

### C12. 🟢 Nit: the check script's prerequisites are not given
- **Citation:** §8 test 2 (`python3 tools/check-label-pdf.py`).
- **Problem:** No Python version, dependencies, or description of what passing output looks like.

## Verdict

Both paraphrases could be written, so there are no Blockers. The layout and barcode sections are clear, and their numbers are internally consistent. The main gaps are:
- missing context: the original label's size and purpose, and the chain from report/transaction and app to the form;
- decision quotes that cannot be understood on their own;
- an unclear build status in §7.

The reviewer read only the target document and did not check the linked evidence files.
