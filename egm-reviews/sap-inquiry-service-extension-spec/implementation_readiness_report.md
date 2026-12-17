# Stage 9: Implementation Readiness Test

**Document:** `docs/sap-inquiry-service-extension-spec.md`

**Range reviewed:** lines 33–77, covering "Requested change" and "How the application uses it". The other lines were read as context only.

**Round:** 1

**Reviewers:**
- `egm-implementation-readiness` and `egm-codebase-details`, both checked against `implementation-readiness-standard`. Both read the code, the metadata and the archive.
- `egm-style`, which read only the document.

## Verdict: not ready, and the decision to archive stands

**Building the change:** an SD developer could not build lines 33–62 without making their own decisions. These cover:
- default handling;
- conflicts when partner determination also sets ZP;
- the Plant conditional;
- invalid values;
- transport and back-out.

**Verifying the change:** nobody could check it against lines 64–77. The only acceptance check depends on hard-coded app values. It is already partly met today, and parts of it can never be met. **The result would be "verified" with or without the SAP transport.**

The section reads as present-day fact, and that has become wrong:
- Inquiries do not use `LORD_ODATA_ORDER_SRV`.
- Two of the five fields are already sent.
- ZP and Plant were stored live on the order route.
- `C_Inquiryfs` already exposes two of the "mandatory readable" fields.

Stage 8's outcome stands:
1. Archive the document.
2. Fix D2 separately.
3. You decide whether creating complete ZIN inquiries is a requirement.

The findings below are facts to put in the archive banner, or into a one-page change request (CR) if you want one.

## 🔴 Blockers

**R1. The acceptance check does not depend on the SAP change (lines 66–69, 77).**
- `getInquiryCreationCapabilities()` returns a fixed value built from `UNSUPPORTED_HEADER_FIELDS` (`salesInquiryDocumentCreator.js:61-65`, `SalesInquiryRfcCreator.js:22`).
- Two tests pin that it makes no SAP call: `test/unit/sales-order/salesOrderAdapterMetadata.test.js:24-37` and `test/integration/salesInquiryIncompletionFields.test.js:34-42`.
- Its return shape is `{CustomerGroup2, PortOfLoading, PortOfDischarge, ContactPerson, Plant, service}` (`srv/sd/sales-inquiry/service.cds:188-195`). It has no `BindingPeriodValidityEndDate`, so "all five true" can never happen.
- `CustomerGroup2` and `Plant` are already `true`.
- The `$metadata` reader `_getLeanOrderFields` (`:34-59`) is used only by the sales-order route (`SalesOrderDocumentCreator.js:119,148`). It also caches only a successful read, not "once per process".
- **Fix:** replace this with an SAP-side check: one create using named test data, then a read-only VBAK/VBPA/VBUV read-back, with each assertion written as field = value.

**R2. The request targets a service that refuses inquiries (lines 35–37, 49–51).**
- SAP's answer is "does not belong to group 'Sales Order'" (`SalesInquiryRfcCreator.js:9-10`; archive `:2107,2213,2222`).
- Adding header properties does not lift that check.
- "What the application already sends" is true only for **sales orders** (`salesInquiryODataHelper.js:9`, `SalesOrderDocumentCreator.js:143-152`).
- **Fix:** retarget the request to the BAPI route. Otherwise, also ask SAP to allow document type ZIN on Lean Order.

**R3. The field scope exceeds what the configuration requires (lines 41–45, 51).**
- ZIN header group Z1 contains only KVGR2, ZZPORTOFD and ZZPORTOFL (archive `:2161`, confirmed through TVUVF). BNDDT is not in it.
- KVGR2 (`CUST_GRP2`) and BNDDT (`QT_VALID_T`) are already sent by the BAPI (`SalesInquiryRfcCreator.js:40,44`; tested at `salesInquiryIncompletionFields.test.js:44-51`).
- Only the two port fields need DDIC work. ZP needs only confirmation that `INQUIRY_PARTNERS` accepts it.
- **Fix:** limit the request to ZZPORTOFL, ZZPORTOFD and ZP. Then name those three fields everywhere: the document says "four" at lines 66, 68 and 76 and "five" at lines 36, 51, 57 and 77.

## 🟡 Major

- **R4. "No defaults" (line 53) clashes with standard SD.**
  - Standard SD copies KVGR2 from KNVV, and partner procedure TA can determine ZP. Reference inquiry 1500124 has ZP 25641 at header level (archive `:2189`). This is standard behaviour, **Not verified** on <SAP_DEV_SYSTEM>.
  - **Fix:** write one rule per field, for example: "if not sent, keep SAP's own determination; a sent ZP replaces a determined one".
- **R5. ZP handling (line 44) has three problems.**
  - ZP already works live on the order route. Sample order `<SAMPLE_ORDER>` has `VBPA ZP = <PARTNER_ZP>` (archive `:2085-2087`), sent as a deep-inserted `HeaderPartnerSet` (`SalesOrderDocumentCreator.js:122-130`), even though that set is marked `sap:creatable="false"`. So a new `ContactPerson` header property is probably unnecessary.
  - "ALPHA-padded" is the wrong term. PARNR is NUMC 10, which is zero-padded without the ALPHA conversion exit. The BAPI route pads it (`salesDocBapi.js:22`); the order route sends the number unpadded.
  - **Not verified:** whether ZP is the internal PARVW key (the TPAR read failed, archive `:2188-2190`), and whether BAPIPARNR accepts a contact number.
  - **Fix:** replace the row with "confirm ZP accepted in `INQUIRY_PARTNERS`". Also add a check that the contact belongs to the sold-to party, and state which error is returned when it does not.
- **R6. No test data and no regression check (lines 64–77).**
  - Confirmed test data exists: sold-to `<SOLD_TO>`, sales area `1000/11/52`, material `<MATERIAL>`, plant `1120`, ZP `<PARTNER_ZP>`, and ZIN source `<ZIN_DOC>` (archive `:2106,:2153,:2189`).
  - An append to VBAK/`BAPE_VBAK*` affects every sales document type. Re-run the sales-order create that already passed live after the transport.
  - **Fix:** add a test-data table, a negative case (a ZP that does not belong to the sold-to) and a sales-order regression run.
- **R7. No transport or back-out plan.**
  - Line 35 ("or a Z redefinition") leaves the choice of approach to the developer.
  - **Fix:** choose one approach. List the DDIC objects, the transport path DEV→QA→PRD, and a back-out step.
- **R8. Invalid input has no defined behaviour (lines 39–45).**
  - The document does not say what happens for a KVGR2 value that is not in TVV2, a ZP that is not linked to the sold-to, or a value longer than MaxLength.
  - **Fix:** "invalid → error with SAP message, no document created".
- **R9. Item 2 (line 52) names an endpoint that does not exist, and Plant is already handled.**
  - `ItemSet` and `Item.Plant` are both `sap:creatable="false"`. The app never posts to `HeaderSet('…')/ItemSet`.
  - Plant was stored live (`VBAP WERKS 1110`, archive `:2085`), and the BAPI sends `PLANT` (`SalesInquiryRfcCreator.js:81`).
  - **Fix:** delete item 2.
- **R10. Item 5 (lines 56–62) asks for fields that already exist.**
  - `C_InquiryfsType` already exposes `BindingPeriodValidityEndDate` and `ContactPerson` (`srv/external/SD_F2369_INQY_FS_SRV.csn:154,645`).
  - The "incompletion pre-flight" and `SD_F2430_INCOMP_SRV` exist only in an archived tool (`tools/archive/sap-investigations/test-sales-order-phase0.js:26`).
  - **Fix:** cut item 5, or narrow it to the port fields.
- **R11. "Once per process" vs "automatically" vs "no redeployment" (lines 64–69) contradict each other.** Once R1 is fixed this is moot: enabling the fields needs an app code change.

## 🟢 Nits

- **Line 45:** specify `Edm.DateTime Precision="0" sap:display-format="Date"` and say the time part is ignored. This follows the house convention (`C_InquiryfsType.BindingPeriodValidityEndDate`). Moot if BNDDT is dropped.
- **Lines 41–43:** state case handling for each field. The app upper-cases KVGR2 (`salesInquiry.mapper.js:93`). The ZPOL/ZPDI domains are **Not verified**.
- **Lines 49–50:** `LORD_SET_..` is truncated and cannot be checked. Name the object or drop it.
- **Line 37:** this is a present-tense claim about code that has been removed.
- **Lines 36, 56:** say whether updates (MERGE) are in or out of scope.
- **Line 54:** the value-help request names no entity sets or keys, and no KNVK filter by sold-to.
- **Line 69:** "requires" conflicts with the optional model on line 53.

## Verified correct

- The entity sets `HeaderSet`, `ItemSet`, `PriceCondSet` and `HeaderPartnerSet` exist in `docs/sap-metadata-reference/LORD_ODATA_ORDER_SRV.edmx`.
- None of the five requested properties is on `Header` today (`salesOrderAdapterMetadata.test.js:46-53`).
- The endpoint path `/odata/v4/sales-inquiry/getInquiryCreationCapabilities()` is correct (`service.cds:6`).
- The property names match `InquiryHeader` (`service.cds:141-150`).
- The app's length checks match the requested types (`salesInquiry.validation.js:92-101`).
- The VBAK field names match the archive (`:2106,:2189`).

## Test coverage (for any later change)

**Inquiry create:**
- `salesInquiryRfcCreator.test.js`: mapping at `:31-86`, the LUW at `:88-157`, and read-back at `:160-185`.
- `salesInquiryIncompletionFields.test.js:44-61`, which runs through CAP over HTTP.
- `unconfirmedSapResult.test.js`.
- The handler, save, payload and controller tests.
- `roundTripSalesInquiry.e2e.js`, which runs dry-run by default.

**Capabilities:**
- `salesOrderAdapterMetadata.test.js:24-44`.
- `salesInquiryIncompletionFields.test.js:34-42`.
- The e2e guard at `roundTripSalesInquiry.e2e.js:18-20`.

**Missing:** a D2 timeout test using the real `RfcClient` (see Stage 8).

## Not checked

- No SAP access. These are **Not verified**:
  - whether a BAdI is needed for the `BAPE_VBAK*` route on <SAP_DEV_SYSTEM>;
  - the internal PARVW key for ZP;
  - whether BAPIPARNR accepts a contact number;
  - KVGR2 and ZP defaulting on <SAP_DEV_SYSTEM>;
  - the ZPOL/ZPDI domains;
  - the `WERKS_EXT` data element.
- No tests were run.
- M2/R5 and R9 rely on one live ZDOM order. ZP and Plant were never confirmed live on ZIN.

## Summary

| Item | State |
|---|---|
| This doc | Archive it, with a banner that cites R1–R3. Needs your approval. |
| One-page change request, if you want ZIN | ZZPORTOFL and ZZPORTOFD appends, plus confirmation of ZP in `INQUIRY_PARTNERS`. Include the item-incompletion question (Stage 8 D1), the test data from R6, an SAP-side acceptance check, a regression run and a back-out step. |
| Code defect | D2, duplicate create on commit timeout, in `salesDocBapi.js` and `MaintenanceNotificationAdapter.js`. Needs your approval. |
