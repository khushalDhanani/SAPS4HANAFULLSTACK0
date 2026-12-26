# SAP remediation plan (Stage 4)

Prepared 2026-12-10 on branch `v1-RoleRightFix`, HEAD `49d304cf`. **Plan only. Nothing is implemented, and no SAP write was made.**

The user did not send a separate Stage 4 brief ("Next"). Stage 4 is therefore taken to be the prioritized plan that follows the gap analysis ([sap-functional-gap-analysis-stage3.md](sap-functional-gap-analysis-stage3.md)). Gap IDs (G-…, I…, D…) refer to that document. Baseline sources (S…) refer to [sap-s4hana-2024-standard-baseline.md](sap-s4hana-2024-standard-baseline.md).

**Rules for every work item (AGENTS.md):**
- Inspect → Plan → Change → Test → Validate → Review → update `WORKSTATUS.md` → Report.
- One reviewable change per log entry.
- Any SAP write, including a proof POST, needs the user's written "go" **per call**.
- Read-only `$metadata` checks need no go, but are labelled READ-ONLY.

---

## 1. New SAP evidence for this plan (READ-ONLY, 2026-12-10)

**Method:** HTTP `GET $metadata` with the local development credentials from `.env`. Only status codes and operation names were recorded. Scratch scripts are outside the repo.

| Released API | HTTP | Writable entity sets (C/U/D from `sap:` annotations) | Function imports relevant to the gaps |
| --- | --- | --- | --- |
| `API_SALES_ORDER_SRV` | 200 | `A_SalesOrder` C+U+D+, `A_SalesOrderItem` C+U+D+ | `releaseApprovalRequest`, `rejectApprovalRequest` |
| `API_OUTBOUND_DELIVERY_SRV;v=0002` | 200 | `A_OutbDeliveryHeader` C+U+D+, `A_OutbDeliveryItem` C−U+D+ | **`PostGoodsIssue`, `ReverseGoodsIssue`**, `PickAllItems`, `ConfirmPickingAllItems`, `AssignHandlingUnitToDelivery`, … |
| `API_OUTBOUND_DELIVERY_SRV` (v0001) | **500** | — | "No System Alias found for Service `ZAPI_OUTBOUND_DELIVERY_SRV_0001`": use v0002 |
| `API_BILLING_DOCUMENT_SRV` | 200 | `A_BillingDocument` **C−U−D−** | **`Cancel`**, `GetPDF`, `CompleteProFormaInvoice` (no create in this version) |
| `API_CUSTOMER_RETURN_SRV` | **403** | — | "No service found … `API_CUSTOMER_RETURN_SRV`, version `0001`": **not registered** in Gateway |
| `API_MAINTNOTIFICATION` | 200 | `MaintenanceNotification` C+U+D− | `CompleteMaintNotification`, `SetMaintNotifToInProcess`, `ApproveMaintWorkRequest`, `RejectMaintWorkRequest`, `SetMaintNotifToInfoRequired` |
| `API_MAINTENANCEORDER;v=2` | 200 | `MaintenanceOrder` C+U+D−, `MaintenanceOrderOperation` C−U+D+ | `ReleaseMaintenanceOrder`, `AssignMaintNotificationToOrder`, `ApproveMaintenanceOrder`, `ScheduleMaintenanceOrder`, reset-status functions (list cut at 400 characters: TECO/confirmation names **not read**) |
| `API_MATERIAL_DOCUMENT_SRV` | 200 | `A_MaterialDocumentHeader` C+U−D− | `Cancel`, `CancelItem` |
| `API_PURCHASEORDER_PROCESS_SRV` | 200 | (not inspected) | Deprecated per [S2], but active |
| `api_purchaseorder_2` (OData V4, path guessed from the SAP V4 naming pattern) | **404** | — | Path **NV**: find the real service group in `/IWFND/V4_ADMIN` before planning on it |

Earlier READ-ONLY check (same day): of 73 custom billing roles, 29 allow every sales org (`AGR_1251`/`AGR_1252`).

---

## 2. Decisions needed before or during the work

| # | Decision | Needed for | Options |
| --- | --- | --- | --- |
| D-1 | Module of the billing-create resource: `sd` or `le` | R0-1 | `sd` matches the 12-10 canonical right `sdCreateBillingDocument`; `le` matches the seed |
| D-2 | Who may override a sales price (A3 says SAP prices only) | R0-2 | Nobody (recommended) / a named role later |
| D-3 | Register `API_CUSTOMER_RETURN_SRV` in Gateway (Basis task) or keep the BAPI route | R1-1 | Register (released, recommended) / BAPI route as level B. **Decided 2026-12-25 by the owner: BAPI route, price from the referenced SAP document** |
| D-4 | LE-WM licence (A2) | R3-1 | Basis/licensing answer |
| D-5 | New dependency `@cap-js/audit-logging` (AGENTS.md requires proof of need) | R2-4 | Adopt / extend the existing `AuthorizationAuditLog` pattern instead |
| D-6 | Billing creation: stay on `SD_CUSTOMER_INVOICES_CREATE` (released `A_BillingDocument` is not creatable here) or look for a billing-document-request / V4 API | R2-1 | Keep (documented exception) / investigate |

---

## 3. Phased plan

Sizes: S ≤ 1 day, M ≤ 3 days, L > 3 days (agent estimate, not business-approved).

### Phase 0: code-only corrections, no SAP write needed for the change itself

| ID | Gap | Change | Files | Test decision | SAP proof | Size |
| --- | --- | --- | --- | --- | --- | --- |
| R0-1 | I7 failing test | Align the seed module and the test after D-1 | `srv/authorization/seed/saps4hana.authorization-Resource.csv:41` or `test/integration/authorizationCatalogue.test.js` | EXISTING TEST SUFFICIENT: `authorizationCatalogue.test.js` | None | S |
| R0-2 | G-SD1 / I1 typed price | Stop sending `PriceCondSet`; remove the `ZPR1` default and fallback; make the price column read-only (show SAP's price from the read-back) | `SalesOrderDocumentCreator.js:73-99`; `CreateSalesOrder.view.xml:324`; `SalesOrderPayloadBuilder.js:200-212`; `SalesOrderValidator.js` | TEST UPDATED: unit tests of the creator and payload builder; E2E `test/e2e/sd/verifySdScreens.e2e.js` plus Tier C dry-run `roundTripSalesOrder.e2e.js` | One live create plus read-back of SAP pricing (needs a go) | M |
| R0-3 | G-SD3 / G-FI1 / I4 org scope on billing actions | In `releaseInvoiceToAccounting` / `cancelBillingDocument`, compare the already-read `current.SalesOrganization` with the user's `SALES_ORG` scope (`dbScopeContext.getDbDimensionScope`) before posting; 403 when out of scope | `customerInvoice.handler.js:128-188`; reuse `srv/auth/dbScopeContext.js:72` | TEST ADDED: handler unit test (in scope / out of scope / Admin); negative E2E in `verifyWriteAuthorization.e2e.js` | None (refusal happens before SAP) | S |
| R0-4 | I3 / D2 wrong metrics | Remove `getSalesOrderMetrics` from `SalesInquiryService` (the UI uses `/odata/v4/sales-order/getSalesOrderMetrics`, `SalesOrderTableManager.js:27`) | `srv/sd/sales-inquiry/service.cds:217`; `salesInquiry.handler.js:133`; permission seed rows if any | TEST UPDATED: CDS write-action matrix; `e2eCoverageMatrix` unaffected | None | S |
| R0-5 | G-SD6 / G-WM3 / I5 hard-coded defaults | Replace the `1120`/`1000`/`10`/`52`/`INR`/`ZIN` and `W01` fallbacks with a visible error (pattern: `customerSalesArea.js:10-12`) | `salesInquiryMasterData.js:16-36`; `salesOrderReader.js:191-211`; `mib-label/service.js:58`; `scope.js:33-35` (warehouse map: read T320, already in `sapServiceRegistry.js:244`) | TEST UPDATED: defaults and scope unit tests | READ-ONLY T320 read | M |
| R0-6 | D1, D6 dead code | **Done: neither is in the code any more.** Original step: remove `MaintenanceService` and `releaseCreditDelivery` **after** a reachability check (no UI or external caller; logs of `/odata/v4/maintenance` on the self-hosted server) | `maintenance-service.cds/.js`; `srv/service.cds`; `capEnforcer.js` service maps; seeds; `OutboundDeliveryBilling.js:60-77` | TEST UPDATED: service enumeration tests | None | S |

### Phase 1: data correctness on existing SAP writes (each needs a go for its live proof)

| ID | Gap | Change | SAP basis (READ-ONLY evidence) | Test decision | Size |
| --- | --- | --- | --- | --- | --- |
| R1-1 | G-SD4 returns without reference/reason | After D-3: move return creation to `API_CUSTOMER_RETURN_SRV` (once registered), or make the BAPI route the only route; drop the Lean Order route (D3) | Return API **not registered** (403); BAPI route already verifies reason, reference and storage location (`CustomerReturnWriter.js:233-246`) | TEST UPDATED: writer and handler unit tests; Tier C `roundTripCustomerReturn.e2e.js` live run with go | M |
| R1-2 | G-X4 idempotency | Generalize the PM request-key pattern (`pm/maintenance-notification/service.js:39-82`) into a shared helper for PO, sales order, delivery, billing, return and HU creates: request key, PENDING/UNCERTAIN states, read-back before retry | Existing `NotificationAudit` model as template; new entity or a generalized one (CDS change) | TEST ADDED: helper unit tests; negative E2E "duplicate submission / reload during submit" per AGENTS.md | L |
| R1-3 | G-SD5 inquiry blocked | Decide: hide create until SAP incompletion data is fixed (functional SD task), or fix data and re-prove | `SLS_LORD 009` [doc] | TEST UPDATED: SD E2E if hidden | S (hide) |

### Phase 2: lifecycle completion on released APIs (user answer A1: full lifecycles are the target)

| ID | Gap | Scope | Released API operations available (READ-ONLY verified) | Test decision | Size |
| --- | --- | --- | --- | --- | --- |
| R2-1 | G-SD2 O2C | Picking, PGI and reverse PGI on Orders Due; order item reject and change; billing cancel via released `Cancel` | `API_OUTBOUND_DELIVERY_SRV;v=0002`: `PickAllItems`, `ConfirmPickingAllItems`, `PostGoodsIssue`, `ReverseGoodsIssue`; `API_SALES_ORDER_SRV`: items U+/D+; `API_BILLING_DOCUMENT_SRV`: `Cancel` | TEST ADDED: adapters, handlers; Tier C round trips per action (go per call) | L |
| R2-2 | G-MM1 P2P | PO release status in list and detail; PO change and deletion flag; GR and its cancellation (feature removed 2026-11-21: confirm with the business why before re-adding) | `API_PURCHASEORDER_PROCESS_SRV` active but deprecated; V4 path **NV**, so locate it first; `API_MATERIAL_DOCUMENT_SRV`: create, `Cancel`, `CancelItem` | TEST ADDED; Tier C with go | L |
| R2-3 | G-PM1 maintenance | Notification: change, in-process, complete. Order: create from notification, release, schedule; TECO/confirmation after reading the full function list | `API_MAINTNOTIFICATION`: U+, `CompleteMaintNotification`, `SetMaintNotifToInProcess`; `API_MAINTENANCEORDER;v=2`: C+, `AssignMaintNotificationToOrder`, `ReleaseMaintenanceOrder` | TEST ADDED; PM E2E and Tier C with go | L |
| R2-4 | G-X3 audit trail | Persistent audit of security-relevant writes (lock/unlock, billing release/cancel, PGI reverse), after D-5 | CAP guidance [C2] | TEST ADDED | M |
| R2-5 | G-X5 business SoD | Only if the business adopts a rule set (e.g. create vs cancel billing) | — | TEST ADDED | M |

### Phase 3: platform and contract

| ID | Gap | Change | Precondition | Size |
| --- | --- | --- | --- | --- |
| R3-1 | G-WM1 LE-WM | No new LE-WM features until D-4; if the licence has ended, write the target design (EWM / Stock Room Management) | D-4 | — |
| R3-2 | G-X1 UI services → released APIs | Per flow, in the order of R2: sales order create to `API_SALES_ORDER_SRV`; delivery to `API_OUTBOUND_DELIVERY_SRV;v=0002`; notification create to `API_MAINTNOTIFICATION`; PO once the V4 path is known. Keep a documented exception for billing creation (D-6) | Each move: `$metadata` imported with `cds import` into `srv/external/`, then one live proof with go | L |
| R3-3 | G-X2 table reads | Replace business-table reads (VBAK/VBAP/LIPS/KNVV/MATDOC/MSEG/VEKP/VEPO) with API reads where the released APIs above cover them; keep config-table reads on a narrow technical role | — | L |
| R3-4 | G-MM2 PO rule copy | Replace the static `purchaseOrderRules.json` lists with SAP value-help reads, or relabel them as an explicit customer restriction (the `Z` prefix is a business decision) | Business decision | M |
| R3-5 | I8 row-scope after read | Push scope into SAP `$filter` per service (already noted in WORKSTATUS 12:58) | — | L |
| R3-6 | D7, D8 duplicates | Merge shims and label utilities; move the sales order creator out of `sd/sales-inquiry/` | — | S |

---

## 4. Recommended order

1. **R0-1** (restores a green test suite and the CI gate)
2. **R0-3** (security, P1, small)
3. **R0-2** (confirmed P1 defect)
4. **R0-4, R0-6, R0-5** (cleanups)
5. **R1-1** (needs D-3)
6. **R1-2**
7. **R2-x** in the order the business needs them
8. **Phase 3** alongside R2 per flow

Each item is its own change, test run, `WORKSTATUS.md` entry and (on request) commit.

## 5. Not verified

- The OData V4 purchase order path (404 on the guessed path).
- Full `API_MAINTENANCEORDER;v=2` function list (cut).
- Which users hold the 29 all-sales-org billing roles.
- Whether `SAPAETHER` (the dev technical user shown in the 500 message) differs from the business users' authorizations. Business users may see different results for the same `$metadata` calls.
- The LE-WM licence (D-4).
