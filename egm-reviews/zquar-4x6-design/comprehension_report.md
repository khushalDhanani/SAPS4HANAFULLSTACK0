# Stage 6: Comprehension Test

Target: `docs/label/zquar-4x6-design.md`
FeatureRange: lines 1..113. DetailedRange: N/A.
Date: 2026-12-10
Reviewer: `egm-comprehension`, run in a fresh context. No document standard or context files were given. The reviewer read only the target.

## What the reader understood

The doc describes a 4 x 6 inch quarantine label that the app draws itself as a PDF:
- The Fiori button `ql4x6` calls the CAP action `labelRows`.
- CAP rebuilds the label data with read-only RFC_READ_TABLE reads that copy report ZMM_R_062_F01. No ABAP change is needed.
- jsPDF then lays out one label per page.

The doc also lists where CAP differs from the report, and compares the new label with the SAP label ZMM_AF_017 field by field. The banner says this renderer has been removed and replaced by the "same-label" renderer.

## Current vs obsolete, as the reader judged it

| Lines | Reader's judgement | Confidence |
|---|---|---|
| 63–83 (data path) | Current, per the banner, but unsure it is true today. Line 5 says no live SAP read was ever run. | High that it is claimed as current, low that it is true |
| 5 (status) | Unclear: has the same date as the banner and describes the removed renderer | Medium |
| 7–23 (decisions) | Mostly obsolete. Cannot tell which decisions survive. | Low |
| 25–35 (files) | Obsolete except line 32 | Medium–high |
| 37–61, 84–88 (layout, long values) | Obsolete as a description of what ships | Medium |
| 90–113 (comparison) | Column "Current SAP label" valid, column "New 4 x 6" obsolete | Medium |

## Comprehension failures

### 🔴 Blockers
- **L3, "same-label 4 x 6 renderer".** The doc never says what replaced this design or why. The successor doc is linked but not summarized.
- **L3 / L15, "option 2 data path".** Options appear only inside user quotes. "Option 1: ABAP note" is never explained.
- **L67–71, fields with no source.** HSDAT, ZZCUST_BATCH, BUDAT_MKPF, VSOLM/MEINS, QTY_R and TEXT (the user text: entered where?) are never mapped to a table or an input. The reader could not reproduce the data path. Stage 5 B2 found the same gap from the code side.
- **L5 / L81, never run against SAP.** Line 5 says no live run, and line 81 marks MSEG as "INFERRED, not run". The reader treats acting on the "current" section as unsafe.

### 🟡 Major
- **L63 etc.** The notation "F01:78" and where to read the report source are not defined.
- **L32 / L67.** "TO", "TO item", "WENUM" and "inbound delivery" are not defined.
- **L66.** Storage types 920/902: their meaning, and why both are needed, are not stated.
- **L69–70.** Characteristics 818, 828, 820 and 9999999400 are opaque, and L82 admits their meaning is unverified.
- **L68.** `CUOBJ_BM` padded to 18: the source table and the reason for 18 are not stated.
- **L76.** `Z_MM_QUAR_LABEL_DATA` "accepted earlier as a documented deviation": what it is, whether it still exists, and who accepted the deviation are not stated. No link.
- **L90 / L94.** ZMM_AF_017 and ZMM_S_013 are not defined (presumably a form and a structure).
- **L58 vs L105.** The caption comes "from i18n via DateKind" in one place and "ZDATE as caption" in the other. The reader sees a conflict.
- **L75.** "For a correct document" is undefined. The year restriction at L76 can change results when the same number exists in two years.
- **L71 vs L67.** The "n OF total" counter is per material/batch, but labels are made one per TO item. What does "total" count?

### 🟢 Nits
- L11: the quote "Size will be my" is garbled.
- L35: "HU label" is undefined.
- L77: it is unclear which reads "first row reads" refers to.
- L81: this bullet is not a difference, yet it sits in the differences list.
- L82: the sentence is garbled.
- L110–111: "LV_TEXT" is undefined, and so is who leaves it "never filled".
- L67: "language E" and the standard SAP tables have no glossary.
- L88: "3-dot bars" only makes sense after reading L41.

## Questions the reader would need answered
1. Does the same-label renderer still use this data path (`labelRows`)?
2. Has a live SAP read been run since 2026-10-27?
3. Where do HSDAT, ZZCUST_BATCH, BUDAT_MKPF, VSOLM/MEINS, QTY_R and TEXT come from?
4. What do storage types 920/902 and characteristics 818/828/820/9999999400 mean, and who confirms them?
5. Who approved the MSEG year restriction?
6. Should the obsolete sections be removed or moved?
7. How do ZDATE and DateKind relate?

## Cross-check with Stage 5

The reader, working from the doc alone, reached the Stage 5 conclusion: as a current reference the doc fails, because only one section is live and that section is incomplete. Questions 1, 3 and 6 are answered by the Stage 5 code check:
- The data path is `QuarantineLabelDataReader.readLabelRows`.
- The doc leaves out the MATDOC, MKPF, QALS and MARA reads.
- Recommendation: merge the live section into `zquar-4x6-same-label.md` and archive this file.

Questions 2, 4, 5 and 7 remain **UNKNOWN**.

Not checked: by instruction the reviewer read no other file, so it verified no line references.
