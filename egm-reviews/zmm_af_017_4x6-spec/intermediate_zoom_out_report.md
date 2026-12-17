# Stage 8: Intermediate Zoom Out Review

Target: `docs/abap/zmm_af_017_4x6-spec.md` (lines 1..136, not edited since Stage 5)
Date: 2026-12-10
Reviewer: `egm-zoom-out` with standard `zoom-out-standard`, in a fresh context. It read the target, `zoom_out_report.md`, `comprehension_report.md` and `critic_report.md`, and searched the repo read-only.

**Verdict: needs revision, but less than the critic report suggests.** One decision blocks everything else (Z1). The rest needs one-line edits, not new sections. If every recommendation from Stages 5–7 went in as written, the spec would grow from 136 lines to about 250–300, mostly process sections that do not help a developer copy and resize the form.

## Repo facts the earlier reviews did not combine
- The browser 4 x 6 renderer (`ZquarLabelPdf.js`, `ZquarLabelLayout.js`) was built **after** this spec (2026-10-27) and works today. It already:
  - writes `/PrintScaling /None`;
  - refuses overfull labels (`labelTooFull`) and barcodes that are too long (`barcodeTooLong`);
  - has the user's 2026-10-31 text changes (`docs/archive/WORKSTATUS-archive-2026-10-31.md:5391, 5410`).
- The settings store did exist: `db/wm/business-config.cds` held `QuarantineLabelForm` and `QuarantineLabelSize` (archive line 5252). That file is gone, which is what "no source since 2026-11-03" means.
- The code that used those settings is still there but never runs:
  - `srv/wm/quarantine-label/labelOutput.js`;
  - the `resolveOutput` branches in `QuarantineLabelAdapter.js:85,108`;
  - their tests.
- `tools/check-label-pdf.py:59-60` hard-codes `module: 0.5` and `subset: 'B'`.

## Findings

### Z1. 🔴 Blocker: first decide between the SAP copy and the browser renderer
- **Citation:** Decisions: "get the same as from the programme … not from a browser rebuild". Also A1 and design-1-1.
- **Problem:** The user made that decision before the browser renderer existed. Today two 4 x 6 paths compete:
  - The browser path is built and tested, never cuts values, and has the later text changes.
  - The SAP path is a spec, a wrapper that is not activated, and a settings store that was deleted.

  Every other fix (settings, print path, cutting, texts, checker) depends on which path wins.
- **Recommendation:** Ask the user one question: "Now that the app prints 4 x 6 labels itself, should the SAP form copy still be built? If yes, is it the only 4 x 6 path, or a second one?" Record the answer in Decisions.
  - **Browser only:** shelve this spec and delete the dead settings code (Z3).
  - **SAP copy:** plan to retire the browser path. Keeping both means two renderers that already disagree (A3).

### Z2. 🟡 Major: the Alternatives section needs three lines, not six options
- **Citation:** design-1-1.
- **Problem:** Several of the six options need no discussion:
  - "Change `ZMM_AF_017` in place" is ruled out by the user's Limits.
  - "Scale the PDF" makes whole-dot bars impossible.
  - "ZPL" and "a wrapper per form" are speculative.
- **Recommendation:** list only:
  - (a) the browser renderer (Z1);
  - (b) Code 128 subset C (Z5);
  - (c) editing in place, which the user ruled out.

  Downgrade design-1-1 to Major.

### Z3. 🟡 Major: build no settings store
- **Citation:** §7; A2, A5, design-1-2, design-1-11, design-1-12 and design-1-13.
- **Problem:** The earlier findings add up to a configuration subsystem for a single form name. Nothing shows that plants need different forms, and all plants use the same 203 dpi printer.
- **Recommendation:** if the SAP path wins:
  - CAP sends one fixed `IV_FORM`, from a single `cds.env` key or a constant.
  - Drop `QuarantineLabelSize`; the form decides the size.
  - Delete `resolveOutputForPlants`, the multi-plant rule and the dead adapter branches. That also removes the latent TypeError (design-1-13).

  design-1-11, design-1-12 and design-1-13 then disappear.

### Z4. 🟡 Major: "never cut" is one sentence, not a length table
- **Citation:** design-1-7; B1.
- **Problem:** Some of the proposed fixes are over-engineering:
  - A per-field length table copies the data dictionary.
  - A flowed subform with page counting changes the layout model.
  - A capacity table in the wrapper goes stale.
- **Recommendation:**
  - Replace "then are cut" with: "Never cut. Material, Manufacturer and Supplier wrap to 2 lines and shrink to 9 pt; all other fields shrink to 9 pt."
  - Give Qty more room than 17.1 mm.
  - Use each field's data-dictionary maximum length as the synthetic data in test 1.
  - Treat any remaining overflow as a preview failure to fix in Designer.

### Z5. 🟡 Major (missed by the earlier zoom-out and comprehension reviews): Code 128 subset C gives a bigger barcode for free
- **Citation:** §3 Barcode row; §4.
- **The numbers:**
  - 10 digits in subset C = 90 modules.
  - At 6 dots (0.7507 mm) that is 67.6 mm, plus quiet zones of 2 x 7.5 mm = 82.6 mm. That fits the 83.0 mm content width.
  - The narrow bar grows by 50% (0.5 → 0.75 mm), and the encoded value stays the same.
- **Risks:**
  - Subset C needs an all-digit value of even length, and the bound field is not verified.
  - `check-label-pdf.py:60` would need `subset: 'C'` and `module: 0.75`.
- **Recommendation:** Read the field's binding and data-dictionary type (also asked for in design-1-6). If the value is always 10 digits, offer subset C to the user as a one-line option.

### Z6. 🟡 Major: the print path needs one sentence
- **Citation:** §4; §8 tests 3 and 5; design-1-5; B2.
- **Recommendation:**
  - State: "Authoritative path: Fiori → PDF → browser print at 100%. Set Designer print scaling to None."
  - Run tests 3 and 4 on that path.
  - Drop test 5 (SPAD), or mark it as needed only for §5 option 3.

### Z7. 🟡 Major: skip a separate Risks section and a status legend
- **Citation:** design-1-4; style-1-10; C5.
- **Problem:** Each unverified item is already marked where it applies. A separate Risks section would repeat them and drift out of date.
- **Recommendation:**
  - Turn the five "not verified" items into test or transport steps.
  - Add one line: "move the form and the wrapper on the same transport request".
  - Define READ-ONLY once, inline.

### Z8. 🟢 Nit: keep the problem statement short
- **Citation:** design-1-3; C1; C2.
- **Recommendation:** Add 3–4 lines:
  - why 4 x 6 is needed;
  - today's page size and barcode module, from `docs/label/zquar-current-layout.md`;
  - the two call chains: `ZQUARAN` → `ZMM_R_062` → form, and Fiori → CAP → `Z_MM_QUAR_LABEL_PDF` → form.

  Rewrite "Size will be my" and "option 1" as plain decisions.

### Z9. 🟢 Nit: cheap fixes that prevent wrong builds
- **Do:**
  - fix the §3 "(section 7)" reference (structural-1-4);
  - settle the 2026-10-31 text conflict (A3), if the SAP path wins;
  - name `tools/check-label-pdf.py` as the source of truth for coordinates (A4b).
- **Skip:** style-1-8…style-1-16 and structural-1-6…structural-1-8. They are wording polish only.

## Essential vs over-engineering

| Essential (one line or one decision each) | Over-engineering (skip or shrink) |
| --- | --- |
| Z1: SAP copy vs browser renderer | A six-option Alternatives section |
| Never cut values, as a rule | A per-field length table, a flowed subform with page counting, a capacity table |
| Read the barcode field length | A separate Risks section and a status legend |
| Name the print path | A per-plant settings store, multi-plant rule, cache rule and size setting |
| One fixed form selector | The SPAD test, unless the report path is chosen |
| Fix the text conflict and name the checker as the source of truth | A wrapper allowlist instead of the interface guard |
| A 3–4 line problem statement | Most style nits |

## Not checked
- The evidence JSON files.
- The ABAP draft beyond `IV_FORM`.
- Designer's subset C and automatic Code 128 options on the installed ADS version.
- The subset C numbers assume the value is always 10 digits. This is not verified.
