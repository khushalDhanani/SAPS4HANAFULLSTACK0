# Stage 8: Intermediate Zoom Out Review

**Target:** `docs/sap-inquiry-service-extension-spec.md` (lines 1..110; unchanged since Stage 5; last commit `3ca635ef`)
**Date:** 2026-12-11

**Reviewer:** `egm-zoom-out`, using the `zoom-out-standard`, in a fresh context.
- It read the reports from Stages 5–7.
- It checked them against the Fiori create screen, the sales-inquiry handler and creators, `salesDocBapi.js`, `RfcClient.js`, every `rfc.session` caller that commits, and the 2026-10-31 archive.

**Main-session check:** I read `MaintenanceNotificationAdapter.js:100-155` and `HandlingUnitBapiWriter.js:15-42`. They confirm the wider D2 scope described below.

## Verdict

**Archive this doc. Fix D2 now. Everything else waits on your decision.**

The plan from Stages 5–7 is bigger than it needs to be. Do not write the 10-section replacement CR, the per-owner tickets, the D1 item workstream or D3–D8 now. Nobody has confirmed that the business needs complete ZIN inquiries.

Once the doc is archived, the Stage 6 and Stage 7 structure and style findings no longer matter. Do not fix them in place.

## Does anything still need complete ZIN?

The code needs it, but there is no recorded business requirement.
- The create screen picks ZIN by default (`SalesInquiryPayloadBuilder.js:17-23`).
- The port and contact fields depend on capabilities (`SalesInquiryValidator.js:40-66`).
- The BAPI route refuses those fields (`SalesInquiryRfcCreator.js:22,52-55`). So a ZIN create from the app cannot succeed today.
- `e2e-coverage-matrix.md:74` still names this doc as the blocker.
- `WORKSTATUS.md` has no request for ZIN creation.
- Option (b) from the archive (`:2110`), "prove live writes on other flows", is in effect what happened: the sales order passed live (`e2e-coverage-matrix.md:75`).

## D1 and D2 re-checked

**D1: confirmed, with one inferred part.**
- Confirmed: the attempts used ZLIS; item 000010 was incomplete; item category ZAFN has incompletion group Z2 (KWMENG, WERKS); ZLIS has no header procedure (`archive :2106,:2115,:2127,:2152,:2161`).
- Inferred, not confirmed: that a port/ZP extension alone would not clear 009. ZIN's item category was never read.
- Cheap next step: a READ-ONLY read of TVAP/TVUVF for ZIN, before any item work.

**D2: real, and wider than Stage 7 found.**
- `RfcClient.js:427-430` starts the session timer before the first call, with the same `timeoutMs` as each call. The commit's own timer (`:422`) starts later. So **the session timer always fires first**, and any commit-specific catch inside the callback never reaches the caller.

| Caller | State |
|---|---|
| `salesDocBapi.js:51-80` (sales inquiry, customer return `CustomerReturnRfcCreator.js:112`) | 🔴 Generic 504 with no document number, so a retry creates a duplicate |
| `MaintenanceNotificationAdapter.js:102-155` (**missed by Stage 7**) | 🔴 `uncertainCommit` and `candidateNumber` are set only in the inner catch (`:149-153`). `srv/pm/maintenance-notification/service.js:148-156` then records `FAILED` with an empty number instead of `UNCERTAIN_TIMEOUT`, and the reconciliation data is lost. Its test mocks `session` (`adapterAndService.test.js:102-121`), so it cannot see this. |
| `HandlingUnitBapiWriter.js:15-42` | 🟢 Safe: keeps `key` and `commitSent` outside the callback. Copy this pattern. |
| `UserLockCoordinator.js:15-22` | 🟢 Low risk: lock and unlock are idempotent |

- Smallest fix:
  - Apply the HandlingUnitBapiWriter pattern in `runCreateBapi` and in `MaintenanceNotificationAdapter.createNotification`.
  - Add one test per site. Each test uses the real `RfcClient` and a fake node-rfc whose COMMIT never resolves (pattern: `test/unit/rfcClientTimeout.test.js:33-44`).
  - Keep the session-level timeout. `rfcClientTimeout.test.js:46-56` pins it as a deliberate total budget.

## Earlier findings corrected

- **Stage 7 D2 scope** left out the PM notification. It is added above.
- **Stage 7 D8: overstated.**
  - Capabilities already come from the `UNSUPPORTED_HEADER_FIELDS` guard, and the UI already enables fields from them. After a transport, the app change is small: remove the guard entries, map the fields, and add a ZP row.
  - "Validate Z1 up front, return 400" is not needed: SAP errors already come back as 400 (`salesDocBapi.js:62-66`).
- **Stage 7 D7 (read-back compare):** speculative while no create works. Deferred.
- **Stage 7 D10 (rollback after a failed commit):** harmless, and it matches the house pattern (`UserLockCoordinator.js:21`). Leave it.
- **Stage 5 A1 / Stage 7 D3, "append + BAdI":** this may overstate the SAP work. For classic SD BAPIs, appends to `BAPE_VBAK`, `BAPE_VBAKX`, `VBAKKOM` and `VBAKKOMX` usually need no BAdI. **Not verified** on <SAP_DEV_SYSTEM>, where the BAPI runs through Lean Order.
- **Stage 7 D5** is right. The archive contradicts itself (`:2189` vs `:2161`). ZP is a partner incompletion (procedure TA), not a TVUVF field.

## Other findings

- **🟡 Z1. The UI notice is probably wrong.** `SalesInquiryValidator.js:47-48,61` says "Maintain these directly in SAP after creation". But an incomplete real save fails with `SLS_LORD 009`, and VA22 is blocked for developers. This is INFERRED for ZIN. Fix it only if ZIN stays on the screen.
- **🟡 Z2. The UI defaults to a document type the app cannot create.** This is part of the ZIN decision.
- **🟡 Z3. If a CR is wanted, keep it to one page.** It should contain:
  - the 4 DDIC appends, plus confirmation that ZP is accepted in `INQUIRY_PARTNERS`;
  - one line on item incompletion;
  - evidence: archive `:2106,:2161,:2189`;
  - acceptance: one real create in DEV with your written go, an empty VBUV, and a VBAK read-back.

  Drop the value helps, the C_Inquiryfs read-back, the alias, VA22 and VTAA.

## Recommended order

1. **D2 fix** in `salesDocBapi.js` and `MaintenanceNotificationAdapter.js`, with two tests that use the real `RfcClient`. This is independent of everything else. **Needs your approval.**
2. **Archive the doc** with the Stage 7 banner. Repoint `e2e-coverage-matrix.md:74` and `salesInquiryODataHelper.js:3-7`. After the move, the VTAA ticket link (`:67`) resolves on its own. **Needs your approval.** The username on line 81 stays in git history.
3. **Your decision: is a complete ZIN create a business requirement?**
   - No: stop. Optionally stop defaulting to ZIN and correct the notice (Z1, Z2).
   - Yes: a READ-ONLY TVAP/TVUVF read and a Z1 message-type read, then the one-page CR (Z3). After the transport: a TESTRUN with ZP, one live create with your written go, and finally the small guard change.

## Not checked

- No SAP access. Not verified:
  - whether a BAdI is needed for the `BAPE_VBAK` route on <SAP_DEV_SYSTEM>;
  - ZIN's item category;
  - the Z1 message type;
  - whether the BAPI accepts ZP.
- Whether the CR was sent outside the repo.
- Tests were not run.
