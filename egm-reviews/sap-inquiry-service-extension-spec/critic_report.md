# Stage 7: Critic Review

**Target:** `docs/sap-inquiry-service-extension-spec.md` (lines 1..110)
**Date:** 2026-12-10

**Reviewers.** They ran in parallel, each in a fresh context, read-only:
- `egm-design`, checked against `feature-spec-standard`. It read the code and the archived evidence.
- `egm-structural`, checked against `feature-spec-standard`. It also read the archived VTAA ticket.
- `egm-style`, with no standard.

**Main-session check:**
- `srv/integration/s4hana/sd/salesDocBapi.js:51-80` together with `srv/integration/s4hana/RfcClient.js:414-431` confirms D2 below. One `withTimeout` covers the whole session. It uses the same `timeoutMs` as each single call, and its clock starts before the BAPI call. So a slow COMMIT trips the session timer first, and the session rejects with a generic 504 that carries no document number.
- `docs/e2e-coverage-matrix.md:74` still names this doc as the blocker for ZIN.

## Verdict

All three reviewers agree with Stage 5: archive this doc. If a new change request is wanted, write it for the BAPI route, with one owner per request.

The design critic also found **one live code defect (D2)** in the shared create path. It affects inquiries and customer returns, whatever happens to this doc. It is reported here and **not fixed**. Fixing it needs your approval as a separate change.

## Part A: Design

### 🔴 Blockers

**D1. The recorded `SLS_LORD 009` comes from item incompletion on ZLIS, not from the fields this doc lists.**
- Every live attempt used type **ZLIS** (`docs/archive/WORKSTATUS-archive-2026-10-31.md:2115,2126,2169`).
- SAP flagged **item 000010** (`V1 555 … VBAPKOM, 000010`, then E `SLS_LORD 009`, `:2105,:2127,:2152`).
- ZLIS has no header incompletion procedure (`:2161,:2189`). Item group Z2 requires KWMENG and WERKS. Which field failed is UNKNOWN.
- Consequence: a port/ZP extension delivered alone would very likely not clear 009.
- Fixes:
  - Any new change request needs an item workstream first: which item category ZIN uses, which incompletion group it has, and why `REQ_QTY` does not fill KWMENG.
  - Correct `e2e-coverage-matrix.md:74`.
  - Label the unit fixture `salesInquiryRfcCreator.test.js:105` (`FIELD: 'KWMENG'`) as illustrative.

**D2. A commit timeout loses the document number, so a retry can create a duplicate. This is a code defect.**
- `runCreateBapi` raises `PartialSalesInquiryError` with `docNo` (`salesDocBapi.js:69-72`) only when the COMMIT call itself throws.
- The session-level `withTimeout` (`RfcClient.js:430`) runs on the same 30 s budget and started earlier, so it fires first. The result is a generic 504 with no number.
- The handler (`salesInquiry.handler.js:83-87`) then shows "Failed to create" and the user retries, even though SAP may already have committed.
- The same path serves `CustomerReturnRfcCreator.js:112`.
- The existing test (`test/integration/unconfirmedSapResult.test.js:183-193`) only simulates a thrown commit.
- Smallest fix:
  1. Keep `docNo` outside the session callback.
  2. If the session times out after a number was returned, throw the existing partial error with that number.
  3. Add one test.
- Optional extra: a read-only VBAK lookup for possible duplicates.

### 🟡 Major

- **D3. Port fields through `EXTENSIONIN` + `BAPE_VBAK`/`BAPE_VBAKX`.**
  - The route is sound, but the mechanism is **Not verified**.
  - The repo names no BAdI. The `SLS_LORD` messages suggest the BAPI goes through the Lean Order layer.
  - EXTENSIONIN rows are fixed-width strings. Pin the field offsets and unit-test the exact padded string.
  - On this route, DDIC appends and enhancements are customer enhancements, not modifications. That removes the open "standard modification or Z redefinition" question on line 35.
  - Alternatives, all Not verified:
    - downgrade the port checks in Z1 to warnings;
    - `SD_SALESDOCUMENT_CREATE`;
    - create the inquiry incomplete and finish it in VA22 (ruled out: the real save makes incompletion an error, and VA22 is blocked).
- **D4. ZP through `INQUIRY_PARTNERS` probably needs no SAP development.**
  - Evidence: the BAPIPARNR layout `:2197`, and inquiry 1500124 carries ZP (`:2189`).
  - Not verified: the ZP partner type (TPAR) and whether procedure TA makes it mandatory.
  - Plan: one gated TESTRUN, then remove only `ContactPerson` from the guard. This can ship before the ports.
- **D5. The required-fields table claims more than the repo read.**
  - ZIN header group Z1 = KVGR2, ZZPORTOFD, ZZPORTOFL only (`:2161`). BNDDT is not in it.
  - "Z2" means two different things: an item group, and the ZQT header procedure.
- **D6. A TESTRUN cannot be the acceptance gate.** In a TESTRUN, incompletion is only a warning (`:2116`). Acceptance needs a real create in DEV, gated by your written go, plus a read-back and an empty VBUV.
- **D7. The read-back only proves the document exists** (`SalesInquiryRfcCreator.js:126-129` reads VBELN/AUART/VBTYP/KUNNR). Read KVGR2, BNDDT, ZZPORT*, and VBPA ZP, then compare. There is a precedent for silent loss: customer return 4500184 (`e2e-coverage-matrix.md:76`).
- **D8. App guard and tests to change after the SAP transport is proven.**
  - Code: `SalesInquiryRfcCreator.js:22`.
  - Tests: `salesInquiryRfcCreator.test.js:70`, `salesInquiryIncompletionFields.test.js:40,53`, `createSalesInquiryHelper.js:85,149`, `roundTripSalesInquiry.e2e.js:19`.
  - Validate the Z1 fields up front and return 400.

### 🟢 Nits

- **D9.** VTAA ZIN→ZQT is out of scope, and its evidence contradicts itself: target line 20 vs `ticket-vtaa-copy-control-zin-zqt.md:10`. Run the 2-minute VA21 check first. Prefer VOFM over `MV45AFZZ`, which probably needs a modification key (Not verified).
- **D10.** `BAPI_TRANSACTION_ROLLBACK` after a failed COMMIT (`salesDocBapi.js:75`) does nothing. Drop it or comment it.

## Part B: Structure

- **🔴 S1. Line 5 names one owner, but the doc holds four requests for three owners:**
  - the OData/BAPI extension (SD dev);
  - VA22 / infotype 0105 (HR/authorizations);
  - the system alias (Basis);
  - VTAA (SD dev + customizing).

  Fix: one change request per owner. Drop the alias, because it has no consumer.
- **🔴 S2.** There is no acceptance-test section. The only test (lines 71–77) runs through an app endpoint and can never pass.
- **🔴 S3.** The status banner (line 3) contradicts the body. Archive the file rather than fix it in place.
- **🔴 S4.** Lines 89–110 repeat the archived VTAA ticket, and the ticket is the better version. Delete them here. Change the ticket's banner to "Parked: no consumer since 2026-09-22".
- **🟡** Lines 64–77 describe app internals in an SAP change request. Replace them with one "Consumer" field.
- **🟡** Lines 47–62 mix optional and mandatory items, and the optional ones come before the mandatory ones.
- **🟡** The Alternatives section and the Risks section are missing.
- **🟡** The heading on line 22 carries data instead of a title.
- **🟡** Line 81 contains a username.
- **🟡** Broken link: `ticket-vtaa-copy-control-zin-zqt.md:67`.
- **🟢** In the ticket, headings jump from H1 to H3.
- **🟢** `LORD_SET_..` is truncated.
- **🟢** The header fields are missing: CR ID, approver, transport, priority.

**Proposed archive header** (after `git mv` to `docs/archive/`):

```markdown
# [ARCHIVED] SAP CR: extend LORD_ODATA_ORDER_SRV for quotation-ready inquiries
> **Archived 2026-12-10. Not sent / superseded.**
> - Superseded by: <new BAPI CR> or "none: parked".
> - Why: the app creates ZIN through BAPI_INQUIRY_CREATEFROMDATA2, not LORD; quotation feature removed 2026-09-22.
> - Split out: VTAA → ticket-vtaa-copy-control-zin-zqt.md (parked); system alias → dropped; VA22 ZSDM001/019 → separate HR/auth ticket.
> - Do not action. Kept for the 2026-09-14 incompletion evidence only.
```

**Replacement CR skeleton (BAPI route).** It has these sections:
- a header table (CR ID, status, system label, owner, approver, consumer, transport, priority);
- Problem;
- Evidence;
- Required fields, with columns SAP field | data element | procedure/doc type | BAPI carrier | app sends today?;
- Requested change (Must);
- Out of scope;
- Acceptance test (SAP-side, pass/fail);
- Dependencies & order;
- Alternatives;
- Risks.

The full skeleton is in the structural reviewer's output. It must also carry the D1 item workstream, which the structural reviewer did not have. Writing it is your decision.

## Part C: Style

- **🔴** Line 9 states a creation route that no longer exists, in the present tense. Rewrite it as "Until 2026-09-22 the application created …".
- **🔴** Lines 56–62 have "MANDATORY REQUIREMENT" in capitals. Obligation is worded five different ways: "must", "please", "Confirm", "Optional but valuable" and "Required". Use only "must" and "optional".
- **🟡** Line 11 generalizes from 4 samples.
- **🟡** Line 20, "without any problem", cannot be checked.
- **🟡** Lines 49–51 promise complete documents, which this change alone cannot deliver.
- **🟡** "SAP" means the system in some places and the team in others (line 58).
- **🟡** Lines 60–62 use jargon and hyperbole ("never", "blind", "pre-flight").
- **🟡** Line 92 states the cause as fact, with a capitalized "NOT". Mark it "Suspected cause (not verified)".
- **🟡** Lines 94–95 and 110 make absolute claims that the doc's own ABAP contradicts.
- **🟡** A full defect spec is packed into a single bullet.
- **🟢** Line 53: a parenthetical refers to the removed app.
- **🟢** Line 57 repeats names already given.
- **🟢** Line 88 is vague.
- **🟢** Line 82 has "does not belongs"; add [sic].
- **🟢** Line 83 says "never" where "is not" is meant.
- **🟢** Line 9: "Sales Inquiries" is capitalized inconsistently.

## Not checked

- No live SAP access. All of these are Not verified:
  - the BAPE_VBAK mechanism and any BAdI;
  - TPAR/TVPA for ZP;
  - ZIN's item category and incompletion group;
  - a VBAK incompletion-status field;
  - whether `MV45AFZZ` needs a modification key;
  - `SD_SALESDOCUMENT_CREATE`.
- Whether closing the RFC connection always discards an uncommitted LUW. This is standard behaviour, but nobody observed it here.
