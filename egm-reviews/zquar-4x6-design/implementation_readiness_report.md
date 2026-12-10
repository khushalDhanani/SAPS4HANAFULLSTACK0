# Stage 9: Implementation Readiness Test

**Document:** `docs/label/zquar-4x6-design.md`
**Range reviewed:** lines 63–82 ("How CAP rebuilds the rows", the only live section). Lines 1–62 and 84–113 were read as context only.
**Round:** 1
**Reviewers:**
- egm-implementation-readiness and egm-codebase-details, both checking against `implementation-readiness-standard`. Both read the code, the report source and the tests.
- egm-style, which did not read the code.

**Main-session check:** `ZMM_R_062_F01.abap` lines 30–32 (MAKT `spras = @sy-langu`), 282–304 (`wa_amchl` and `lv_name` are reused without a CLEAR) and line 68 of the DD03L evidence (`AUSP.DATE_FROM` = `AUSPEXT_DATE_FROM`) confirm M2, M3 and M5 below.

## Verdict: not ready

A new developer could not rebuild or maintain `readLabelRows` from lines 63–82 without guessing:
- there is no output contract, no error contract and no test reference;
- one claim is false (line 75);
- one citation is to a file that does not exist (line 81);
- several report differences that change the printed label are not recorded.

**Stage 8 still governs.** The route decision (browser `labelRows` vs the Adobe form via `IV_FORM`) comes first. If `labelRows` is removed, everything below is moot. If it stays, Stage 8's minimal plan applies: archive this file and move one paragraph plus a differences list into `zquar-4x6-same-label.md`. The findings below give that differences list its content.

## 🔴 Blocker

**B1. Line 75, "none changes which labels exist for a correct document", is false.**
- CAP applies the first MSEG item's `VBELN_IM` to every material/batch pair (`QuarantineLabelDataReader.js:78,85`). The report filters each item by its own delivery (F01:92-94).
- On a valid goods receipt with several deliveries, CAP drops labels, or returns 404 (`QuarantineLabelAdapter.js:87`).
- The branch choice also differs. The report uses the database's first row, across all years (F01:22,61). CAP uses the lowest ZEILE within the year (`:38`).
- **Fix:** remove the parenthesis, or add a differences bullet until code defect P1 is fixed.

## 🟡 Major

- **M1. No output contract (lines 63–71).** None of the 20 output fields is mapped to its source (`QuarantineLabelDataReader.js:131-152`). The traps:
  - `Batch` comes from MCH1-CHARG (`:136`, F01:266-267), but superseded line 55 still says ZZCUST_BATCH.
  - `ContainerQuantity` is not rounded (`:144`), while `PostedQuantity` is (`:143`).
  - `Text` and `InwardNo` hold the same value (`:148-149`).
  - `MaterialDocument` is always the input value (`:134`), not the matched MSEG row (F01:244).
  - Fix: a table with columns field | source | code line.
- **M2. MAKT language is not recorded as a difference (line 67).** The report reads MAKT in the logon language, `sy-langu` (F01:32). CAP hardcodes `'E'` (`QuarantineLabelUtils.js:14`, `:102`). The description differs for any logon language other than English.
- **M3. Line 80 leaves out the report's other stale-value cases.**
  - When there is no MCH1 row, `wa_amchl` keeps the previous batch object (F01:284). The report then prints the previous batch's characteristics and retest/expiry date (F01:295-313).
  - `lv_name` is never cleared (F01:293), so Batch Characteristics pile up from row to row when 818 is missing.
  - CAP prints these fields empty in both cases.
  - The implementation-readiness reviewer also argues that the supplier case on line 80 cannot occur, because LTAP is selected from the MSEG items. The codebase reviewer traced it as real (F01:242,276). Either way, the `wa_amchl` case is the one that matters.
- **M4. No error or empty-result contract.** Neither is written down. What the code does:
  - no MSEG rows: returns `[]` (`:39`);
  - no LTAP rows: returns `[]`, which the adapter turns into a 404 (`:89`, `QuarantineLabelAdapter.js:87`);
  - MKPF and QALS failures are swallowed (`:51-54,73-75`);
  - MARA failures give a 404 (`:94-95`);
  - LTAP, MCH1, MAKT, BUT000 and AUSP errors propagate.
- **M5. Retest/expiry probably read from the wrong field (line 82).**
  - `AUSP.DATE_FROM` has the data element `AUSPEXT_DATE_FROM` (DD03L evidence :68), which is the validity start, not the value of the characteristic.
  - Date values of characteristics are normally held in `ATFLV`. This is **INFERRED** and has not been checked in SAP.
  - CAP copies the report faithfully, so this may be a defect on the SAP side that both share. **Confirm with the business before trusting the printed date.**
- **M6. No test reference.** Tests exist in `test/unit/wm/quarantineLabelAdapter.test.js:86-259`. They cover:
  - the year filter;
  - the WENUM/VBELN branch with one delivery;
  - 920/902;
  - padding;
  - retest/expiry;
  - rounding;
  - sort;
  - MARA 404;
  - the MKPF fallbacks;
  - QALS;
  - MAKT E;
  - WHERE length;
  - the 10-table set (`:193`), which contradicts the section's 6-table list.

  **Not covered:**
  - several deliveries (P1);
  - the same CHARG on two materials (P2);
  - negative rounding.

  The test fake ignores brackets and treats repeated fields as OR (`:115-128`), so a WHERE clause built with the wrong logic would still pass.
- **M7. The constants sentence is false (line 73).** The constants are in `QuarantineLabelUtils.js:12-14`, not the adapter, and none of them cites an F01 line.

## 🟢 Nits

- **Line 66:** name the column: `LTAP-VLTYP IN ('920','902')` (`:79`, F01:78,95). The style reviewer's NLTYP-or-VLTYP doubt is answered: it is VLTYP.
- **Line 67:** the label shows `BUT000-NAME_ORG1` (`:105-109`), not an LFA1 NAME1.
- **Line 68:** state that the value is left-padded with zeros to 18 characters, the same as ALPHA IN (F01:135; `:110`).
- **Line 69:** the value is 818 then 828, joined by one space, with whitespace condensed (F01:297-306; `:139`). Cite F01:295-306 here and F01:309-314 on line 70.
- **Line 70:** "otherwise" means: when the 820 DATE_FROM is empty (F01:310-313).
- **Line 71:**
  - The counter is "n of total" in lowercase (`:146`), while the report uses OF (F01:204).
  - The counter follows the sort order. Total = the number of LTAP items for that material/batch.
  - Rounding is half away from zero, which matters only for negative quantities.
- **Line 78:** the order is ascending, compared with `localeCompare` (`:119-120`). That is not SAP binary order, but for uppercase material numbers the two orders agree.
- **Line 79:** also list AUSP 846/854 (F01:146) as read by the report but never printed.
- **Line 81:** `ReservationProcessAdapter.js:1151` does not exist. Cite `:37` instead, or drop the claim.
- **Lines 69–70:** ATINN values are internal numbers. Verify them per system (DEV/QAS/PRD).
- **Note:** the RFC_READ_TABLE WHERE limit of 72 characters (`RfcClient.js:476`). Labels are keyed by LGNUM|TANUM|TAPOS (`:86`).

## Checked and correct

- MSEG by number and year, with the lowest ZEILE first.
- 920/902 and the F01:78/95 citations.
- BUT000 NAME_ORG1 and MCH1 LICHA.
- OBJEK padding.
- Characteristic numbers 818/828/820/9999999400.
- The retest-else-expiry rule.
- The counter grouping.
- Rounding (F01:177,251-252).
- The i18n captions (`i18n.properties:1106,1109`).
- The year restriction (`z_mm_quar_label.fugr.abap:47,87`).
- Sort and stability (F01:117,179).
- LFA1, VEPO and VEKP are not read.

## Not checked

- Live SAP behaviour, including whether ATFLV holds the real dates.
- S_TABU_NAM for the RFC user.
- DD03L fields for MKPF and QALS.
- Whether `padStart` on an empty CUOBJ_BM (18 zeros) still triggers an AUSP read in SAP.
- QALS key semantics.

## Summary

| Item | State |
|---|---|
| Doc work | Only after the route decision. Then Stage 8's minimal plan, with differences bullets B1, M2 and M3 and a test reference. |
| Code defects for separate approval | P1 (several deliveries), then P2 (CHARG only). Missing tests for both. |
| New business question | M5: is `AUSP.DATE_FROM` the real retest/expiry date? |
