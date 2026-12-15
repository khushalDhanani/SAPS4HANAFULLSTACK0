# Stage 7: Critic Review

**Target:** `docs/zquaran-fiori-implementation-plan.md` (lines 1..93)
**Date:** 2026-12-11

**Reviewers:** three, run in parallel, each in a fresh context, read-only.
- `egm-design`, using `feature-spec-standard`. It read both label routes end to end.
- `egm-structural`, using `feature-spec-standard`. It read the four sibling quarantine docs.
- `egm-style`, with no standard.

**Main-session check:**
- `QuarantineLabelAdapter.js:29-48` gates `generateLabels` only on TFDIR `FMODE = 'R'`.
- `docs/archive/WORKSTATUS-archive-2026-10-31.md:150` records `Z_MM_QUAR_LABEL_PDF` as **active in <SAP_DEV_CLIENT> since 2026-10-26, with FMODE R and the render NOT PROVEN**.
- The Preview button (`QuarantineLabels.view.xml:38-39`) is enabled for anyone with `wmLabels`.

Together these confirm D-R2 below for DEV.

## Verdict

All three reviewers agree with Stage 5: archive the plan. The structural reviewer adds that `docs/zquaran-pdf-wrapper.md` should become the single current reference.

The design reviewer finds that the two built routes produce **two different labels**, not one label drawn by two renderers. One of them may already be running SAP renders in DEV that nobody has proven.

Nothing has been fixed. Each item below needs your approval as a separate change.

## Part A: Design (what was built)

### Route comparison

| | A: `generateLabels` (SAP Adobe via `Z_MM_QUAR_LABEL_PDF`) | B: `labelRows` + browser jsPDF/SVG |
|---|---|---|
| Plant authorization | Server check (`Adapter.js:106,72-80`) | Same server check (`Adapter.js:84`, `DataReader.js:176`) |
| SAP authorization surface | TFDIR/MATDOC reads, S_RFC on the Z group, M_MSEG_WMB | RFC_READ_TABLE on ~11 tables |
| Label content | 1:1 with ZMM_R_062_F01 | **Different label**: Text fallback chain, PreparedBy, InspectionLot, MARA 404, MAKT fixed to `E` |
| Proven against SAP | **No.** Proof render and TSP01 check never run | **Yes.** Live in <SAP_DEV_CLIENT>, physical print and scan, 528 labels |
| Side effects | **Unknown** (spool or output records possible) | None (reads only) |
| Prints at exact size | No. iframe fit-to-page (`ZquarLabelPdf.js:110-111`, `ActionCoordinator.js:166-174`) | Yes. `@page` at label size |
| Batch | One document per call | Up to 20 documents in one PDF |
| Failure | Fails closed (503 / 409 / 502) | Fails open on part of the data |
| SAP load | 1 call + 2–3 checks | N+1 calls per document, ×20 per batch |
| Tests | Mocks only. Output check reads only the first MediaBox | Strong: mapping, layout, barcode, Playwright |
| Logic copies | Lives in SAP | A third copy of F01, in JS, and it diverges |

### 🔴 Blockers

**D-R1. Route B is a different label, not the SAP label.**
- Where it diverges (`QuarantineLabelDataReader.js:41-56,58-75,91-98,102,148-151` against `ZMM_R_062_F01`):
  - Text falls back through MKPF and MSEG fields;
  - it adds PreparedBy and InspectionLot;
  - it returns a hard 404 on MARA;
  - it reads MAKT in `E`, not `sy-langu`.
- The tests call this "mapping decided with the user" (`zquarLabelDataMapping.test.js:10`).
- So the route decision is really **"SAP form label" vs "app-defined label"**.
- If quarantine labels are controlled (GMP) documents, route B needs a written business sign-off on the field differences. Whether a GMP rule applies is **UNKNOWN**.

**D-R2. Preview may already run unproven SAP renders without a per-call go. Confirmed for DEV.**
- The only gate is TFDIR FMODE (`Adapter.js:41-46`), and the wrapper is active with FMODE R (archive:150).
- Any user with `wmLabels` who clicks **Preview** in an environment pointing at <SAP_DEV_CLIENT> calls an SAP render whose side effects are unproven. The wrapper sets no DEST or device (`z_mm_quar_label.fugr.abap:375-378`), and the RFC commits implicitly, so any spool or output record would persist.
- This contradicts:
  - plan line 28;
  - wrapper §6 step 4;
  - `AGENTS.md` (a live write needs a written go per call).
- `service.cds:4-5` and `e2e-coverage-matrix.md:58` still claim the action answers 503.
- The wrapper is `$TMP`, not transported, so other clients are **not affected**.
- Whether `FP_JOB_CLOSE` actually writes TSP01 or output records is **Not verified**.
- **Suggested fix:** put `generateLabels` behind a disabled-by-default switch, or hide `qlPreview`, until the proof render gets its written go. **Needs your approval.**

### 🟡 Major

- **D-R3.** Route B swallows every MKPF and QALS error, including NOT_AUTHORIZED and timeouts (`DataReader.js:43-54,59-75`). The label prints with fields silently changed. Fix: catch only "no row", and surface anything else. The warning channel exists at `ActionCoordinator.js:83`.
- **D-Y1.** N+1 RFC_READ_TABLE calls (`DataReader.js:82-116`). Each call has a 30 s timeout and the pool allows 10 connections (`RfcClient.js:45-46`). A batch of 20 documents runs sequentially. Fix: reuse the existing `lookup()` (`:159-169`).
- **D-Y2.** LTAP is matched on `WENUM = MBLNR`, with no year and no plant or LGNUM, on both routes (`DataReader.js:83-85`, `.abap:136-155`). Old or foreign transfer-order items can become labels, and their plants were never checked.
- **D-Y3.** The batch cap counts documents, not labels (`ActionCoordinator.js:4,56`): 20 × 528 is about 10,000 pages in one tab.
- **D-Y4.** As wired, route A cannot print 4×6 correctly:
  - the iframe prints fit-to-page;
  - `resolveOutput` is never passed, so `LabelSize` and `PageSizeOk` are always null.
- **D-Y5.** A double render is possible. `onInputChange` clears `busy` while a request is still in flight (`PreviewManager.js:65-70`). The RFC timeout does not cancel the function module in SAP.
- **D-Y6.** A large route A PDF is copied about 4× in memory (`Adapter.js:116,126`, `labelOutput.js:19,36`).
- **D-Y7.** Three copies of the F01 logic exist. The Stage 5 extraction option, where route B calls `Z_MM_QUAR_LABEL_DATA`, would remove the JS copy. It requires that function module to be remote-enabled, which is **Not verified**.

### 🟢 Confirmations and nits

- `isTrustedSource="true"` (`view.xml:126`) is acceptable: the source is a same-origin blob created by app code. The comment on line 125 is wrong for route B. The only remaining risk is a PDF with embedded scripting, because the server checks only the `%PDF-` header.
- SVG print escapes all label text (`ZquarLabelPdf.js:83,103`), so there is no XSS path.
- `maxRetries: 0` on every POST is correct.
- The TFDIR check is cached for the life of the process, so a later deactivation goes unnoticed until restart. Minor.

### Options (the decision is yours)

1. **SAP programme label → route A.**
   - It needs: the proof render with TSP01 checks, the 4×6 form copy, IV_FORM, `resolveOutput`, a 100% print path, and one call per document.
   - Apply D-R2 now.
   - You lose batch printing. This is the most SAP work.
2. **App-defined label → route B.**
   - It is the only route verified end to end.
   - It needs: written sign-off on the D-R1 differences; D-R3, D-Y1, D-Y2 and D-Y3 fixed; and `generateLabels`, its tests and the wrapper dependency deleted.
3. **Middle path.** Route B calls `Z_MM_QUAR_LABEL_DATA` over RFC: SAP supplies the data, the browser draws the label.
   - Fixes D-R1 on the data side, plus D-R3, D-Y1 and D-Y7.
   - Costs an SAP activation and transport.
   - The agreed extra fields must move into the ABAP.

## Part B: Structure (the doc set)

| Doc | Role | Action |
|---|---|---|
| `docs/zquaran-fiori-implementation-plan.md` | Planning artefact, done 2026-10-26 | **Archive** |
| `docs/zquaran-pdf-wrapper.md` | SAP contract, decisions, gates. Code points to it (`service.cds:4`, `tools/adt-create-quar-label.js:4`, `.fugr.abap:13`) | **Make it the single reference.** Fix its status lines. |
| `docs/label/zquar-4x6-same-label.md` | Browser renderer | Keep. Flag the route as undecided. |
| `docs/abap/zmm_af_017_4x6-spec.md` | Adobe form copy | Keep. Flag the route as undecided. |
| `docs/label/zquar-4x6-design.md` | Superseded except the data-path section | Archive (doc 5 review) |

- **🔴 S-R1.** The docs disagree on the route the user chose:
  - `zmm_af_017_4x6-spec.md:10,13` says option 1 (SAP form);
  - `zquar-4x6-same-label.md:77` says option 2;
  - plan lines 27 and 30 forbid option 2.

  Fix: add an "Open decision: label route" section to the wrapper doc that quotes both sides, and a one-line "Route not decided" banner to each 4×6 doc.
- **🔴 S-R2.** The wrapper doc contradicts itself. Lines 3–4 say "Nothing is created, activated"; line 88 says "active in <SAP_DEV_CLIENT>". Fix the status line and mark gate 3 as done for `$TMP` only.
- **🟡** The two 4×6 docs give different layout rules for the "same label":
  - same-label: 9 pt captions / 11 pt values;
  - Adobe spec: 10 pt everywhere.
- **🟡** `zquar-4x6-same-label.md` says the barcode field is UNKNOWN (L72) but confirms it as NLENR (L97).
- **🟡** `zquar-4x6-same-label.md:3`, "No SAP calls; live SAP data not yet read", may be stale. Archive:64-72 and :136 were not re-read.
- **🟡** `zquaran-pdf-wrapper.md:27` says the text meaning is still to be confirmed, but `same-label.md:88` already has the answer ("INW. No").
- **🟡** There is no entry point. Add a 4–5 line "Related docs" table to the wrapper doc.
- **🟡** Carry five things from the plan into wrapper §6 before archiving:
  - the PARTIAL/BLOCKED definitions (L93);
  - the acceptance rule "Fiori PDF matches approved report output, physical print at 100% and scan" (L80, L90);
  - "the print dialog and mocks are not proof" (L56, L79);
  - "no stored PDFs or tables without a verified audit requirement" (L44);
  - the open questions: reprint audit, partial plant access, label-count rule (L26, L43).
- **🟢** `docs/mib-pdf-wrapper.md:4` has an absolute `file:///` link with the wrong path. Use a relative link.

**Links to the plan.** The only live link is `docs/zquaran-pdf-wrapper.md:5`. Change it to point at `docs/archive/zquaran-fiori-implementation-plan.md`. The WORKSTATUS archive mentions at lines 158, 2511, 5215 and 6529 are history; leave them.

**Archive banner** (repo style, under the H1):

```markdown
> **Archived 2026-12-11. Superseded:** implemented as WM Quarantine Labels (`modules/wm/quarantine-label/`, `srv/wm/quarantine-label/`, `srv/integration/s4hana/wm/`), not the `mm/` paths below. Planning record only; do not use as a work plan.
> Decided 2026-10-26: document year required; roles WarehouseClerk/WarehouseManager/Admin, non-admins limited to their own plants (checked in CAP); preview, then browser print or download; PDF returned as base64 from a CAP action.
> Current reference: `docs/zquaran-pdf-wrapper.md` (SAP contract, gates, open decisions). Evidence: `docs/evidence/2026-10-26/zquaran/`.
> Conflict: the rules on lines 27 and 30 (no JS copy of the report's queries, no locally built PDF) are broken by the shipped browser route (`labelRows` + jsPDF). Which route is authoritative is an open user decision.
```

The style reviewer would also replace line 3 and drop line 93 rather than leave them under the banner. The structural reviewer would keep them as the historical original. Either is acceptable.

## Part C: Style

- **🔴** Line 3: the status is false, mixes doc type with work, and refers to a conversation that is not available. Line 93 now misleads the other way ("does not establish a working Fiori feature").
- **🟡** Line 7 vs line 30: "where … proven" implies an alternative renderer that line 30 forbids.
- **🟡** Line 7 vs line 9: browser printing is stated as the outcome, then withdrawn.
- **🟡** Lines 87–91: the gates cannot be measured ("executed" is not "passed", "resolved", "existing flows"). Gate 5 uses "focused" and "truthful".
- **🟡** Line 75: "TEST DECISION: TEST ADDED" reads as a claim, not a plan.
- **🟢** "blindly" (lines 27, 43); line 56 is worded at an agent; line 71 has versions without a date; slashes leave and/or unclear throughout.

## Not checked

- Live state: FMODE, IV_FORM, whether `Z_MM_QUAR_LABEL_DATA` is remote-enabled.
- Whether `FP_JOB_OPEN`/`FP_JOB_CLOSE` with GETPDF and no device writes TSP01 or output records.
- The technical user's S_TABU and S_RFC roles.
- Approuter response limits.
- Real Adobe PDF sizes.
- Whether a GMP rule applies to quarantine labels.
