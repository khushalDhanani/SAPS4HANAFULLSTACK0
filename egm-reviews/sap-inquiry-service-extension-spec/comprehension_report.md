# Stage 6: Comprehension Test

**Target:** `docs/sap-inquiry-service-extension-spec.md`
**FeatureRange:** lines 1..110
**DetailedRange:** N/A
**Date:** 2026-12-10

**Reviewer:** `egm-comprehension`, run in a fresh context. It read only the target, as the SAP SD developer who would receive this change request. It was given no standard and no context files.

## What the reader would build

**Core request:** add five creatable and readable properties to `Header` in `LORD_ODATA_ORDER_SRV`:

| Property | SAP field |
|---|---|
| `CustomerGroup2` | VBAK-KVGR2 |
| `PortOfLoading` | VBAK-ZZPORTOFL |
| `PortOfDischarge` | VBAK-ZZPORTOFD |
| `ContactPerson` | partner ZP |
| `BindingPeriodValidityEndDate` | VBAK-BNDDT |

The aim is that ZIN inquiries are saved complete, so that ZQT can reference them.

**Smaller items:**
- confirm that `ItemSet.Plant` is accepted;
- no defaults;
- optional value helps;
- optional `C_Inquiryfs` exposure.

**Possibly in scope:** a ZIN→ZQT copy-control fix, with VOFM or a user exit (lines 89–110).

## Current vs obsolete, as the reader judged it

| Part | Reader's judgement | Confidence |
|---|---|---|
| SAP-side problem and evidence (lines 7–31) | Current | High |
| Lines 36–37, 64–77 (what the app sends and how it uses it) | Obsolete per line 3, but written in the present tense and not marked as obsolete | Medium |
| Quotation alias and VTAA items (lines 85–110) | Unclear whether these still matter | Low |

## Comprehension failures

### 🔴 Blockers

1. **Who is this for?**
   - Line 3 says "nothing in the app depends on it".
   - Lines 36–37 and 64–77 describe a live caller.
   - Without a consumer, the reader cannot justify modifying a standard SAP service.
2. **Four or five properties?**
   - Lines 67, 68 and 76 say "four"; lines 36, 57 and 77 say "five".
   - So the acceptance criterion contradicts itself.
3. **No SAP-side acceptance test.**
   - Line 77 tests through an app endpoint that may no longer exist.
   - Suggested instead: an empty incompletion log for a test inquiry, and VA21 able to reference it.
4. **Standard modification or Z redefinition? (line 35)**
   - This is left open, yet lines 9, 35, 58 and 74 hard-code the standard service name.
   - It needs a decision, a modification key and an approver.
5. **Is the VTAA fix in scope? (lines 79–110)**
   - It sits under "not application defects", but line 110 says no referenced quotation can be complete without it.
   - The dependency between the two fixes and their delivery order are not stated.

### 🟡 Major

- **Line 22, Z1/Z2/TA:** the doc does not say which procedure belongs to which document type, or which fields each one requires. It does not say whether BNDDT and WERKS are relevant to incompletion.
- **Lines 49–50:** "`LORD_SET_..`" is truncated.
- **Line 31:** "please confirm it is honoured" has no evidence and no pass/fail test. The data element `WERKS_EXT` is likely wrong; the reader expects `WERKS_D`. **Not verified.**
- **Line 53 vs partner determination TA:** if `ContactPerson` is not sent, should TA still determine ZP?
- **Lines 58–62:** it is unclear whether `C_Inquiryfs` is an alternative or an addition. "Field-level incompletion pre-flight" is not defined.
- **Line 66 vs line 69:** metadata is cached per process, so a restart would be needed. That contradicts "no redeployment".
- **Line 92, "routine 001":** in VTAA, 001 is usually a copy *requirement*; header data transfer is normally 051. No evidence is given. This is general SAP knowledge, **Not verified** in <SAP_DEV_SYSTEM>.
- **Line 98:** the doc leaves open whether to use a user exit or a VOFM routine. It does not confirm that `CVBAK` is filled on the RAP/draft path (`CreateWithRefFromSlsInquiry`).
- **Lines 85–88:** the alias request is a Basis/Gateway task, and its justification is the removed quotation feature.
- **Line 3:** the name `SalesInquiryToCreateSalesInquiry` is confusing for a "quotation feature".

### 🟢 Nits

- **Line 44:** ALPHA padding is described only for writing. Read behaviour, and which partner to return when there are several ZP partners, are missing.
- **Line 45:** `Edm.DateTime` is used for a DATS field. Handling of time zone and the time part is not stated.
- **Line 54:** "optional but valuable" gives no priority and no entity-set names.
- **Lines 81–84:** VA22 / infotype 0105 is a question for HR or authorizations, and it has no owner.
- **Line 5:** no transport target, deadline or approver.

## Questions the reader would send back

1. Does this change request still have a consumer? If not, park it.
2. Should it be a standard modification or a Z redefinition? Who approves it?
3. Four properties or five? Please give one acceptance test on the SAP side.
4. Is VTAA in scope? If so, VOFM or MV45AFZZ? What is the evidence for routine 001/051?
5. Which fields do Z1 (ZIN) and Z2 (ZQT) each require?
6. If no contact person is sent, should TA still determine ZP?
7. Is `C_Inquiryfs` required? What should a read of `HeaderSet('…')` return?
8. What is the evidence that `ItemSet.Plant` is ignored?
9. Can the alias item (Basis) and the VA22 item (HR) be split out?

## Cross-check with Stage 5

Reading only the doc, the reviewer reached the Stage 5 conclusion: the doc cannot be taken to "done", and its consumer is unclear. Stage 5 answers questions 1 and 3 from the code:
- the app uses `BAPI_INQUIRY_CREATEFROMDATA2`, not LORD (`SalesInquiryRfcCreator.js:8-10`);
- `getInquiryCreationCapabilities()` is a fixed constant (`salesInquiryDocumentCreator.js:61-65`).

As written, the request has no consumer.

The reader's new points (questions 2, 4 and 5, routine 001 vs 051, and `WERKS_EXT`) would carry over to any rewritten change request for the BAPI route. They stay **UNKNOWN** until SD functional answers them.

**Not checked:** the reader read no other file and had no SAP access.
