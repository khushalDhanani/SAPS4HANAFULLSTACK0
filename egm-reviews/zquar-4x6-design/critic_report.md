# Stage 7: Critic Review

Target: `docs/label/zquar-4x6-design.md` (lines 1..113). The live part is lines 63–82, "How CAP rebuilds the rows".
Date: 2026-12-10
Reviewers (parallel, fresh contexts, read-only):
- `egm-design`, against `feature-spec-standard`. It read the code.
- `egm-structural`, against `feature-spec-standard`. It read `zquar-4x6-same-label.md`.
- `egm-style`, with no standard.

The main session re-checked `srv/integration/s4hana/wm/QuarantineLabelDataReader.js:78-88,124-145`, which confirms D-B1, D-B2 and the DateKind case in D-B3. The ZMM_R_062_F01 source is in the repo (`docs/evidence/2026-10-26/zquaran/ZMM_R_062_F01.abap`), so the design critic's "not in repo" note is wrong. The report has not been checked for MENGE summing.

## Verdict

All three reviewers agree: **merge the live section into `zquar-4x6-same-label.md` and archive this file.**

The design critic also found **code defects** in the data path. These can put another material's batch data, or a wrong-year transfer order, on a quarantine label, with no warning. They are code problems, not doc problems. They are reported here and **not fixed**. A fix needs your approval as a separate change.

## Part A: Design (code-level)

### 🔴 Blockers
- **D-B1. MCH1 is matched by batch number only** (`QuarantineLabelDataReader.js:128`: `mch1.find((c) => c.CHARG === l.CHARG)`). `mch1` holds rows for every material/batch pair (:87). If two materials on one document share a CHARG, the first row wins. Its LICHA and CUOBJ_BM then drive the AUSP lookup, so Supplier Batch, Batch Characteristics and Retest/Expiry can all be wrong. Fix: match on `MATNR && CHARG`, and add a test with two materials that share a batch.
- **D-B2. The LTAP fallback ignores the year** (:85, `WENUM = mblnr`). Document numbers repeat across years, and the doc itself restricts MSEG to one year (line 76). The fallback can pull in transfer orders from another year: extra labels with wrong "n OF total" counts. LTAP is also read without an LGNUM or plant filter, so those rows bypass the MATDOC plant check (`QuarantineLabelAdapter.js:72-80`). Fix: restrict by year, for example through LTAK, or restrict LGNUM to the warehouses of the document's plants. Whether LTAK has MBLNR/MJAHR is **Not verified**.
- **D-B3. Partial data prints without warning.** A missing MAKT, BUT000, MCH1 or AUSP row becomes an empty string (:103, :108, :128-129, :117). MKPF and QALS errors, including authorization errors, are swallowed (:51, :73). If neither date characteristic exists, `DateKind` is still `'EXPIRY'` with an empty value (:141-142), so the label reads as "Expiry Date: -". The response has no warnings field (`QuarantineLabelAdapter.js:88`). Fix: add a per-row `Missing` list and top-level `Warnings` and show them in the UI. Return an empty DateKind when there is no date. Rethrow 403 and transport errors from MKPF/QALS.

### 🟡 Major
- **D-M1. The doc has no authorization design.** RFC_READ_TABLE runs as the technical user and checks only table-level authorization (S_TABU_NAM). The plant check covers MATDOC only. Neither the grant list for all 10 tables nor the RFC_READ_TABLE limits (not a released API, 512-byte row width) are documented. Fix: add an "Authorization" subsection.
- **D-M2. Posted quantity, HSDAT, LIFNR and BUDAT come from the first matching MSEG item** (:127). With split receipts, only the first item's quantity prints. Decide between sum and first item, and write it down.
- **D-M3. LTAP is matched on the first MSEG item's VBELN_IM for every pair** (:78). On a document with several inbound deliveries, the labels for the other deliveries are silently lost, or the call returns 404. Fix: use each pair's own delivery, or record this as a deliberate copy of the report.
- **D-M4. There is one sequential RFC call per key**, roughly 4 + 2P + 2M + S + B calls, about 100 for 30 pairs. The `lookup` and `orLines` helpers in the same file (:159-169) can batch these. Write down the call count.
- **D-M5. No Alternatives or Risks section** (feature-spec standard). The doc never compares the ABAP RFC, CAP table reads and the Adobe form via `IV_FORM`.

### 🟢 Nits
- Line 76: the year restriction is a correction of a report bug, not an "accepted deviation".
- Line 81: the evidence status is stale; give the status per table.
- `LabelSize` is always null on the `labelRows` route (`srv/wm/quarantine-label/service.js:25-28`, `QuarantineLabelAdapter.js:85`).

## Part B: Structure

- **🔴 S1.** `zquar-4x6-same-label.md:78` sends readers to this superseded file for the data path. Replace that bullet with the merged subsection.
- **🔴 S2.** Lines 3 and 5 contradict each other. The banner says the renderer was removed; the status line says "built and tested". Keep only the fact "no live SAP read" and move it to the same-label doc's "INFERRED / not verified" section (lines 69–73).
- **🟡** Line 75, and same-label lines 77, 81 and 99: bold text is used as headings. Make them H3.
- **🟡** Lines 81–82 are verification status, not differences. Move them to "INFERRED / not verified".
- **🟡** Line 67: step 3 covers three tables. Use one row per table.
- **🟡** "TO item" and "container" mean the same thing. State once: one row = one LTAP TO item = one container.
- **🟡** The rejected alternative (line 15, ABAP note vs CAP reads) would be lost in the archive. Add it as a "Data source" row in the same-label "User decisions" table.
- **🟢** Keep the DD03L evidence path (line 32). Name the constants file (line 73). Explain `Z_MM_QUAR_LABEL_DATA` (line 76) or drop it.

**Proposed target layout in `zquar-4x6-same-label.md`, Phase B:**

```
## Phase B — data source and screen action
### Data source
### Data path: how CAP rebuilds the rows   <- new, replaces line 78
    intro: ported from ZMM_R_062_F01, read-only, DD03L evidence path, 1 row = 1 TO item = 1 container
    table: # | SAP table | key | fields | report ref | if nothing found / on error
    derived values: counter, rounding, constants (QuarantineLabelUtils.js)
    #### Differences from ZMM_R_062_F01
### Mapping
### Screen
```

The structural reviewer's table rows must be completed from the code: 10 tables, including MATDOC, MKPF, QALS and MARA (Stage 5), and the failure behaviour of each read (D-B3). The design critic adds two subsections: "Authorization" (D-M1) and "Alternatives & Risks" (D-M5).

## Part C: Style

- **🔴** Line 5: the status contradicts the banner. Rewrite: "Status before supersession: … removed. The CAP data path has not been run against live SAP data."
- **🟡** Line 3: say that the file paths below no longer exist.
- **🟡** Line 75: "correct document" is undefined, and the claim is unsupported. See Stage 5 B1, which found the claim false.
- **🟡** Line 82: garbled; it says "not verified" twice.
- **🟡** Line 77: "first row reads" is ambiguous. RFC order is also database order.
- **🟡** Line 76: the source of the "accepted deviation" is not named.
- **🟡** Lines 29–33: the removed files and the regenerate command are listed as if they still exist.
- **🟢** Define `F01:n`, define TO, give the padding unit at line 68, state the consequence of the unstable SORT, remove the double negative at line 79, use one casing for status markers, avoid first person at line 17, and clarify the safe-area threshold at line 45.

## Not checked
- Whether LTAP or LTAK carries the GR year, and whether LTAP has an index on MATNR/CHARG.
- Whether batches are managed at material level (MCH1 vs MCHA).
- Whether the RFC user holds S_TABU_NAM for all 10 tables.
- Whether ZMM_R_062_F01 sums MENGE.
- Whether the UI prints "Expiry Date" for an empty value (`ZquarLabelRows.js` not read).
