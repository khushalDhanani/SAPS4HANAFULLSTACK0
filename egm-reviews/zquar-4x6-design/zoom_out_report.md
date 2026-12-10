# Stage 5: Initial Zoom Out Review

**Target:** `docs/label/zquar-4x6-design.md` (lines 1..113, the whole file)
**Date:** 2026-12-10
**Doc status:** The doc's own banner (line 3) says it was superseded on 2026-10-27 by `docs/label/zquar-4x6-same-label.md`. Only the section "How CAP rebuilds the rows" (lines 63–82) is still current. That live section is the one place a document describes the data path. The successor (`zquar-4x6-same-label.md:78`) links to it instead of covering it.

**Reviewers:** Both ran in parallel, each in a fresh context, reading the repository only.
- `egm-zoom-out`, using the `zoom-out-standard`
- `egm-inventive-catalyst`, in REVIEW mode

**Checked again by the main session** (`grep` on `srv/integration/s4hana/wm/QuarantineLabelDataReader.js`):
- The reader also reads MATDOC (:27), MKPF (:44) and QALS (:60).
- A missing material master in MARA throws a 404 and fails the whole request (:93-95).
- The MKPF and QALS reads swallow every error (:51, :73).
- The counter text is lowercase: `n of total` (:146).
- No `ReservationProcessAdapter*.js` file exists under `srv/`.

## Verdict: do not keep the file in its current form

About 85% of the file describes a renderer that has been deleted. The live section has also drifted from the code, and the successor doc passes that drift on to its readers.

**Recommendation (from the zoom-out reviewer):**
1. Rewrite lines 63–82 correctly and move them into `zquar-4x6-same-label.md`, under Phase B, "Data source". Preferably make it one row per table in that doc's mapping table.
2. Update the link at `zquar-4x6-same-label.md:78`.
3. Move this file to `docs/archive/`, or `git rm` it. The history stays in git.

## 🔴 Blockers

**B1. "None changes which labels exist" is false (line 75).**
- The CAP reader checks every label material against MARA. One missing material master ends the whole request with a 404 (`QuarantineLabelDataReader.js:93-95`).
- The ABAP report has no MARA read.
- Fix: add this to the list of differences, or remove the claim.

**B2. The tables read and the fields returned are listed incompletely (lines 32, 63–71, 79).**
- The code reads MATDOC (plants), MKPF (USNAM, XBLNR, LE_VBELN, FRBNR, BKTXT), QALS and MARA. None of these is in the doc.
- None of the four is checked in `docs/evidence/2026-10-27/zquaran-4x6/label-source-tables-dd03l.json`.
- The output also includes `InwardNo`, `PreparedBy` and `InspectionLot`. The doc does not mention them.
- Line 79 ("data the report never prints is not read") is wrong for the same reason.
- Fix: list all 10 tables. Mark the four extra tables as "not DD03L-checked". List every output field.

## 🟡 Major

- **M1. Lines 1–61 and 84–113 describe deleted code.** This covers `QuarLabelLayout.js`, `QuarLabelPdf.js`, the sample, the tool, the "Fully Customised" decisions and the layout. The status on line 5 ("built and tested") contradicts the banner on line 3. → Archive.
- **M2. The comparison section (lines 92–113) conflicts with the newer docs.**
  - It calls the current layout and barcode type "NOT DETERMINED".
  - `zquar-4x6-same-label.md:27-53` records a MEASURED layout.
  - `zmm_af_017_4x6-spec.md:36-37` records the barcode as decoded Code 128 B.
  - → Delete the section.
- **M3. The long-value rule conflicts with the successor (line 86).** This doc shrinks text to 6 pt. The live rule has a 9 pt minimum (`same-label.md:63`). → Delete with M1.
- **M4. The source of the INW. No / Text field is wrong in both docs.**
  - The code uses `text`, falling back to MKPF XBLNR/LE_VBELN/FRBNR/BKTXT, then MSEG VBELN_IM (`QuarantineLabelDataReader.js:49,56`).
  - The report prints only `P_TEXT`. `same-label.md:88` says "as typed".
  - → Record this as a difference from the report and correct `same-label.md:88`. Alternatively, remove the fallback to match the report. That is a code change and needs a separate approval.
- **M5. Line 81 cites a file that does not exist** (`ReservationProcessAdapter.js:1151`).
  - The MSEG read is no longer INFERRED: `QuarantineLabelDataReader.js:37,183` reads MSEG.
  - → Cite those lines instead.
  - Optional idea from the catalyst: a single MATDOC read could replace both the MSEG and the MKPF reads. Not verified: the MATDOC field names and the record-type filter would first need a DD03L check.
- **M6. Read failures are silent (line 63 calls the reads "read-only").**
  - MKPF and QALS errors are swallowed, including NOT_AUTHORIZED (`QuarantineLabelDataReader.js:51-54,73-75`). A user without table authorization gets a different INW. No and an empty "Prepared by", with no warning.
  - → Document this, or return the failure as a row warning. The warning option is a code change and is out of scope here.
- **M7. Two routes, and no single source of truth.** This doc says "no ABAP change" (line 5). `zmm_af_017_4x6-spec.md:10` says "the label comes from the SAP Adobe form, not from a browser rebuild". Both are wired in code:
  - `generate` with `IV_FORM` (`QuarantineLabelAdapter.js:110-113`);
  - `labelRows` (`QuarantineLabelAdapter.js:82-89`).
  - → Limit line 5 to the `labelRows`/browser route. Choosing the authoritative route is **the user's decision**, and it is the same open question as in the doc 1 (ABAP spec) review.

## 🟢 Nits

- **Line 71, counter text.** The doc says "n OF total". CAP emits "n of total" (:146), while the report and the measured sample use "OF" (`same-label.md:90`). This is an unlisted difference.
- **Lines 32 and 73, wrong file names.** The logic is in `QuarantineLabelDataReader.js:35`, not in the adapter. The constants are in `QuarantineLabelUtils.js:12-14`, and they carry no report-line references.
- **Lines 67–70, batch matching.** MCH1 and AUSP are matched on CHARG only (`:128`), copied from the report (F01:264,284). This is wrong if two materials in one document share a batch number. → Document it as a known quirk, or match on MATNR+CHARG (a deliberate difference from the report).
- **Line 79, unread characteristics.** The report also reads AUSP characteristics 846/854. CAP correctly skips them, but they are missing from the list.

## Not mentioned in the doc (advisory)

`readLabelRows` makes one RFC call per key for LTAP, MCH1, MARA, MAKT, BUT000 and AUSP (`:82-116`). The chunked `lookup` helper in the same file (`:159-169`) could batch these calls. The 72-character WHERE-line limit applies (`RfcClient.js:476`).

## Checked and correct

- MSEG year filter
- lowest ZEILE
- LTAP 920/902 by VBELN or WENUM
- MAKT in language E
- BUT000 NAME_ORG1
- AUSP OBJEK padded to 18 characters
- characteristics 818/828/820/9999999400
- rounding half-up to 2 decimals
- stable sort
- empty supplier when no MSEG match
- the citations to F01 lines 78, 95, 177, 251–252 and 295–313

## Not checked

- Whether a live SAP run of `labelRows` has happened.
- What characteristics 818, 828 and 820 mean in SAP.
- Whether the unit tests cover MKPF, QALS and MARA.
- The MATDOC field names needed for the merged read.
