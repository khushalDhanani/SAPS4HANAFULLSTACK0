# Stage 8: Intermediate Zoom Out Review

**Target:** `docs/label/zquar-4x6-design.md` (lines 1..113; not edited since Stage 5)
**Date:** 2026-12-10
**Reviewer:** `egm-zoom-out`, using the standard `zoom-out-standard`, in a fresh context.
- **It read:** the reports from Stages 5–7, `zquar-4x6-same-label.md`, `zmm_af_017_4x6-spec.md`, `QuarantineLabelDataReader.js`, `QuarantineLabelAdapter.js`, `srv/wm/quarantine-label/service.js`, `ZquarLabelRows.js`, both label controllers, and the report source `docs/evidence/2026-10-26/zquaran/ZMM_R_062_F01.abap`.
- **Main session check:** the report lines F01:57, 61–62, 75–79, 92–96, 263–264 and 308–314 confirm P1, P2, P4 and the "DateKind is not a defect" finding below.

## Verdict: the fix plan from Stages 5–7 is too big

Archiving this file is still the right call. But the 10-table table, the Authorization subsection, the Alternatives & Risks section, the failure-mode table and the H3 restructure would turn a superseded note into a large spec. That spec would describe a route that may not survive.

## Root decision comes first: which route makes the 4 x 6 label

- **Browser route (`labelRows`).** This is the one that ships. It is called from `QuarantineLabelPreviewManager.js:150` and `QuarantineLabelActionCoordinator.js:103`, and the renderer is `ZquarLabelLayout.js`.
- **Adobe route (`generate` + `IV_FORM`).** It exists only on paper.
  - `service.js:14-17` never passes `resolveOutput`, so `QuarantineLabelAdapter.js:108-113` always sends `formName: null`.
  - The ABAP work is PENDING (`zmm_af_017_4x6-spec.md:24-28,107`).
- **If the Adobe copy wins,** the reader, `labelRows` and the browser renderer are deleted. Every code and doc fix below is then wasted.
- **If the browser route wins,** the dead `IV_FORM` branch and most of the ABAP spec are what get removed.

**This is the user's decision.** It is the same open question as in the doc 1 review.

## Minimal doc plan

1. Move `zquar-4x6-design.md` to `docs/archive/`. This is safe whichever route wins.
2. Replace the bullet at `zquar-4x6-same-label.md:78` with one paragraph saying:
   - the reader is `QuarantineLabelDataReader.readLabelRows`, ported from ZMM_R_062_F01 (with the evidence path);
   - one row = one LTAP transfer-order item in 920/902 = one container;
   - it reads 10 tables (MATDOC for the plant check, MSEG, MKPF, QALS, LTAP, MCH1, MARA, MAKT, BUT000, AUSP); DD03L evidence covers 6 of them.

   Follow it with "Differences from the report", at most 8 bullets.
3. Fix the drift in the `same-label.md` mapping table that no stage flagged:
   - `:88` says INW. No is the text "as typed", but the code falls back to MKPF and then MSEG (`QuarantineLabelDataReader.js:49,56`).
   - `:50` says "Prepared by" is a blank area, but the label prints MKPF USNAM or the logged-in user (`ZquarLabelRows.js:73-80`).
   - `:90` says "9 OF 99" was MEASURED, but the UI lowercases it on purpose (`ZquarLabelRows.js:52-56`).
   - Item Code is printed (`ZquarLabelLayout.js:57`) but has no mapping row.
4. Add one "Data source" row to the User decisions table: the rejected ABAP-note option now, the route decision later.

Skip everything else from Stages 5–7.

## Code defects: each would be a separate change that needs approval (none fixed)

| ID | Finding | Real? | Priority |
|---|---|---|---|
| **P1** | The first MSEG item's `VBELN_IM` is used for every pair (`QuarantineLabelDataReader.js:78,85`). | **Yes, and it is a regression.** The report uses the first row only to pick the branch (F01:61). It then filters by each row's own delivery (F01:94). On a goods receipt with several deliveries, labels are silently dropped, or the call returns 404. | 🔴 First |
| **P2** | MCH1 is matched by CHARG only (`:128`). | Yes, but it is copied from the report (F01:264), even though the report reads MCH1 by MATNR+CHARG (F01:57). Two materials with the same batch number get the wrong supplier batch, characteristics or dates. Fixing it makes the label differ from the SAP label, so it needs user approval. | 🟡 |
| **P3** | INW. No fallback and a filled "Prepared by". | Yes. Both contradict recorded user decisions (`same-label.md:50,88`). The swallowed MKPF errors (`:51-54`) matter only because of these. The user decides: keep and record them, or remove them. | 🟡 User decision |
| **P4** | The LTAP WENUM fallback ignores the year (`:85`). | Real, but the report does the same (F01:77). It needs the same number, material and batch in another year in 920/902. | 🟢 Document only |
| **P5** | The MARA read only feeds a 404 (`:91-98`). | Redundant and hardly ever reachable. Delete it or give it one bullet. | 🟢 |

## Earlier findings corrected

- **Stage 5 M7, "both routes wired in code": overstated.** The `IV_FORM` branch can never run.
- **Stage 7 D-B2 (year), Blocker → 🟢.** It matches the report, and the case is improbable.
- **Stage 7 D-B3 (silent blanks / DateKind), Blocker → mostly wrong.**
  - The report also sets `zdate = 'Expiry Date'` when the retest date is empty, even when the expiry is empty too (F01:310-313). So "Expiry Date: -" matches the SAP label.
  - Blank fields for missing MAKT, BUT000, MCH1 or AUSP rows are also report behaviour.
  - A Warnings channel would be a new feature, not a fix. The only real part is P3.
- **Stage 7 D-M2 (first MSEG item's quantity): not a defect.** The report does the same (F01:242).
- **Stage 5 B1 (MARA 404), Blocker → 🟢.** The case is hardly ever reachable (see P5).
- **Stage 7 D-M4 and the Stage 5 advisory on RFC call count: premature.** No measured problem.
- **Stage 6 blockers on lines 3, 15 and 67–71.** These are undefined terms in a file that is being archived. Only the gap in field sources remains, and plan step 3 covers it.
- **Confirmed:** D-M3 (= P1), D-B1 (= P2), Stage 5 M4 (= P3).

## Recommended order

1. The user decides the route: browser `labelRows`, or the Adobe copy via `IV_FORM`.
2. Archive `zquar-4x6-design.md` and fix the link at `same-label.md:78`. Do this whichever route wins.
3. If the browser route stays:
   - fix P1, then P2, each with its own approval;
   - decide P3;
   - then do doc plan steps 2–4.
4. If the Adobe route wins: remove `labelRows`, the reader and the browser renderer. No doc rewrite is needed.

## Not checked

- Whether `labelRows` has run against live SAP. `same-label.md:3` says no; the archived WORKSTATUS at :5675 hints it may have.
- How often goods receipts have several deliveries, and how often materials share a batch number (whether batches are unique per material or per client).
- S_TABU_NAM for the RFC user.
- Whether `inspectionLot` is printed. It appears only in `EXTRA_KEYS`, `ZquarLabelLayout.js:65`.
- Why `labelRows` is missing from `srv/auth/permissions.json:33` and the Resource seed. That seed file is currently modified in the working tree by other, uncommitted work.

## Note on the working tree

The working tree has uncommitted changes that are not from this review:
- `capEnforcer.js`
- the authorization Resource seed
- `customerInvoice.handler.js`
- related tests
- `WORKSTATUS.md`

The review did not touch them.
