# Stage 7: Critic Review (round 1)

Target: `docs/abap/zmm_af_017_4x6-spec.md`, FeatureRange lines 1..136
Date: 2026-12-10
GoldfishContext: none.
Reviewers, run directly and in parallel, each in a fresh context:

| Reviewer | Standard | Status |
| --- | --- | --- |
| `egm-design` | `feature-spec-standard` | completed |
| `egm-structural` | `feature-spec-standard` | completed |
| `egm-style` | none | completed |

Finding ids use the form `<reviewer>-1-<n>`. When two reviewers raised the same issue, it is listed once and both are named.

**Verdict:** the spec does not meet the feature-spec standard. It has 2 Blockers. The barcode and layout arithmetic checks out: 145 modules = 72.5 mm, plus 2 x 5 mm quiet zones = 82.5 mm, which is less than the 83.0 mm content width.

## 🔴 Blockers

### design-1-1 / structural-1-1: no "Alternatives Considered" section
- **Citation:** the whole document. Line 10, "not from a browser rebuild", records a user decision but gives no technical reason. §5 lists options only for `ZMM_R_062`.
- **Problem:** the standard's Alternatives Rule requires the spec to show that other viable designs were considered and rejected for documented reasons.
- **Options the reviewers say are missing:**
  - **Code 128 subset C for the all-digit 10-character value.** It needs about 90 modules instead of 145, so the module could be about 0.75 mm (6 dots). That fits "Increase size of barcode" better, and the encoded value stays the same.
  - Changing `ZMM_AF_017` in place.
  - Scaling the existing PDF to 4 x 6.
  - Keeping the browser renderer.
  - Native thermal-printer output (ZPL or a device type).
  - A separate wrapper per form, or a fixed list of allowed forms, instead of a free-text `IV_FORM`.
- **Fix:** add the section, with a concrete reason for rejecting each option.

### design-1-2: §7 depends on settings that nothing supplies
- **Citation:** lines 111–114: "no source since 2026-11-03; where they live is undecided". Also test 6 (line 127) and transport step 4 (line 136).
- **Problem:**
  - `QuarantineLabelAdapter.generate()` sends `IV_FORM` only when it is given a `resolveOutput` callback, and no code under `srv/` passes one.
  - `QuarantineLabelForm` and `QuarantineLabelSize` do not exist in `db/` or `srv/`.
  - As a result, the CAP path to the new form, test 6 and transport step 4 cannot run.
- **Same issue in Stage 5:** finding A2.
- **Fix:** decide where the settings are stored and who can change them. Until then, mark §7 and test 6 as blocked and say why.

## 🟡 Majors

### design-1-3 / structural-1-3: no Problem Statement or Goals / Non-Goals
- **Citation:** lines 1–28.
- **Problem:** the business reason for a 4 x 6 label is never stated. Goals appear only as quoted user decisions. Non-goals are spread across the text (line 98, line 116, the browser renderer).

### design-1-4 / structural-1-2: no Risks & Mitigations section
- **Citation:** the whole document.
- **Problem:** the risks are scattered:
  - the barcode binding is not verified (line 39);
  - the Designer menu path is not verified (line 49);
  - how ADS handles automatic font size is not verified (line 86);
  - the wrapper has no `IV_FORM` in SAP (line 107);
  - the function group is in `$TMP` (line 134).

  Some risks are not written down at all: the form and the wrapper being transported apart, and the cached interface check (design-1-12).

### design-1-5: the "whole printer dots" rule cannot be guaranteed on the actual print path
- **Citation:** lines 80, 91, 124 and 126.
- **Problem:**
  - The wrapper only produces a PDF (`getpdf`, with no output device), and the browser, the operating system or the driver turns it into dots at 203 dpi. A bar that does not start on a dot boundary prints 4 or 5 dots wide, whatever module Designer uses.
  - SPAD (test 5) is not on the Fiori path, and §5 option 1 keeps the report on the old form, so SPAD is never used for the new form.
- **Same issue in Stage 5:** finding B2.
- **Fix:** name which print path is authoritative, and tie scan test 4 to that path and its driver settings.

### design-1-6: the barcode's data length is assumed, not checked
- **Citation:** lines 37–39, 80 and 92.
- **Problem:** 145 modules assumes exactly 10 characters, taken from one sample label, and the bound field is not verified. Example: 18 characters need 233 modules. At 0.375 mm that is 87.4 mm plus 7.5 mm of quiet zones, against 83 mm available. The spec also does not say whether the Adobe barcode object clips the bars or scales the module.
- **Same issue in Stage 5:** finding B4.
- **Fix:** read the binding and the field's dictionary length now, then state the worst-case width and how the object behaves at that length.

### design-1-7: quantities, batch numbers and dates can be silently cut
- **Citation:** line 85: "Other values shrink to 9 pt, then are cut". Line 77: "Qty value room 17.1 mm".
- **Problem:** "12,345.000 KG" is about 24 mm at 10 pt and about 21.6 mm at 9 pt, more than 17.1 mm. On a quarantine label, a cut quantity or batch makes the label wrong.
- **Same issue in Stage 5:** finding B1. The user ruled out cutting on 2026-10-27.
- **Fix:** give each field its maximum formatted length. Numeric, date and batch fields must never be cut: widen the column or move the field to its own row.

### design-1-8: a wrong-size PDF only triggers a warning
- **Citation:** line 116, `qlPageSizeMismatch`.
- **Problem:** a mis-sized PDF can still be printed (`QuarantineLabelPreviewManager.js:197–203`). The spec gives no reason for warning instead of blocking, and no fallback.
- **Same issue in Stage 5:** finding B3.

### structural-1-4: broken cross-reference
- **Citation:** line 86: "check it in the SFP preview (section 7)".
- **Problem:** the SFP preview is §8 test 1. §7 is the CAP / Fiori configuration.

### style-1-1: CAP behaviour is stated as fact, without saying whether it is built
- **Citation:** lines 115–116: "fails with a clear error and nothing is printed".
- **Problem:** "clear error" cannot be checked, and the text does not say whether this behaviour is implemented or tested.
- **Fix:** name the error text, the file and the test, or mark the behaviour as not built.

### style-1-2: field bindings are assumed to survive the copy, with no evidence
- **Citation:** line 39: "Copying the form keeps every field binding".
- **Problem:** the same paragraph says the barcode binding is not verified.
- **Fix:** "SFP Copy is expected to keep the bindings (not verified on this system). Confirm the barcode binding after copying."

### style-1-3: the "no source" note is vague and dated after the draft
- **Citation:** line 111: "no source since 2026-11-03"; line 3: "Draft, 2026-10-27".
- **Fix:** say what happened on 2026-11-03, and update the draft date.

### style-1-4: the barcode values are written in two places
- **Citation:** line 80 against §4 (lines 90–93). The precision differs: 0.5 mm against 0.5005 mm.
- **Fix:** keep only the position in the §3 table and point to §4 for the rest.

## 🟢 Nits

| Id | Citation | Issue |
| --- | --- | --- |
| design-1-9 | line 66, "x 36.3" | The value can't be traced. It probably comes from the old label's 36.36 pt, which is in points, not mm. |
| design-1-10 | lines 60, 70–71 | The rule and the strip start at y 0, which breaks the 4 mm margin principle. |
| design-1-11 | lines 111–114 | No rule for which form to use when a material document spans plants with different settings. |
| design-1-12 | line 115 | The cached `IV_FORM` check survives a rollback of the wrapper until CAP restarts. |
| design-1-13 | line 116 | `QuarantineLabelSize` values other than `4x6` would throw, and the size check covers only page 1. |
| structural-1-5 | section 4 / §2 / §6 / §7 | There is no short overview of the data flow from the form copy through the wrapper and CAP to Fiori. |
| structural-1-6 | line 5 | "Decisions and limits" is the only unnumbered H2. |
| structural-1-7 | line 37 | The Evidence cell holds prose instead of a file. |
| structural-1-8 | lines 70, 78, 80 | Table cells are too long; move the reasoning into bullets. |
| style-1-5 | line 8, "Size will be my" | The quote is garbled. Write "Label size: 4 x 6 in (user decision)". |
| style-1-6 | line 13, "option 1" | It does not say which options. |
| style-1-7 | line 11, "(Recommended)" | Leftover option label. |
| style-1-8 | line 3 | "no SAP call was made to write it" is history of how the document was written. |
| style-1-9 | line 37 | "It was INFERRED until decoded…" is history of how the document was written. |
| style-1-10 | lines 28, 34 | Define READ-ONLY, MEASURED and INFERRED once, near the top. |
| style-1-11 | lines 39, 49, 86 | Capitalisation of "not verified" / "Not verified" is inconsistent. |
| style-1-12 | lines 70, 81 | "~14 pt" and "about 144.6" mix precision. |
| style-1-13 | line 90, "today's label" | Relative date in a dated document. |
| style-1-14 | line 95 | "Optional" and "options only" say the same thing. |
| style-1-15 | line 106, "Messages" | It does not say which messages. |
| style-1-16 | line 122, "50 x "W" in the text field" | It does not say which field. |

## Not checked by the reviewers
- The contents of the JSON evidence files.
- The output of `tools/check-label-pdf.py`.
- The field lengths of `ZMM_S_013`. The truncation and barcode-length figures in design-1-6 and design-1-7 are estimates based on typical SAP formats.

## Code issue found during the review (not a spec finding; not fixed)
`srv/wm/quarantine-label/labelOutput.js:26-31` (design-1-13): `pageSizeMatches` would throw a TypeError for any `QuarantineLabelSize` value other than `4x6`. Today nothing supplies that setting, so the code cannot reach this case.
