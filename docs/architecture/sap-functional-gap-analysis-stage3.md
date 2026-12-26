# SAP S/4HANA 2024 functional gap analysis (Stage 3)

Prepared 2026-12-10 13:17 IST on branch `v1-RoleRightFix`, HEAD `49d304cf`. Documentation only: no code changed, nothing implemented, no SAP call.

**Inputs:**
- Stage 1: repository discovery (chat report; summary in `WORKSTATUS.md`).
- Stage 2: [sap-s4hana-2024-standard-baseline.md](sap-s4hana-2024-standard-baseline.md). Its labels are reused here: **V / V-s / K / NV** for evidence strength, **M / R / O / I / C** for standard class, and sources **S1–S18, C1–C3**.

**Rules applied:**
- The project is never treated as the standard.
- Every gap was checked in the repository (file and function are named).
- A module the project never set out to cover is reported as a **scope decision**, not as a violation.
- A rule SAP does not mandate (class R/O) is never raised above P1.
- Each finding says whether SAP itself still enforces the rule in the back end. If it does, the business risk is lower.

**Priorities:** P0 critical business/security · P1 major functional/compliance · P2 missing important functionality · P3 improvement.

**Confidence:** **CONFIRMED** (code read) · **INFERRED** (depends on SAP customizing or runtime not checked) · **UNKNOWN**.

---

## 1. Module-wise compliance matrix

| Module | Standard processes in baseline | In project | Coverage | Highest open priority |
| --- | --- | --- | --- | --- |
| Enterprise / cross-application | BP, product, org structure, output, workflow, change docs, security, logging | Security/RBAC (extensive), SAP user lock/unlock, SM21/SM20 log reading, dashboard, AI (removed 2026-12-26) | Security strong; BP/product/output/workflow not in app (read through value helps only) | P1 (G-X1, G-X2) |
| PM / EAM | Notification → order → release → execution → TECO → settlement; preventive maintenance | Notification create + list + detail; order list + metrics | Partial: entry point only | P1 (G-PM1; raised by user answer A1) |
| MM | PR → PO → release → GR → invoice → payment; PO change/delete | PO create, list, detail | Partial: one document, create only | P1 (G-MM1) |
| FI | Billing → accounting transfer; reversal by billing cancellation; AR | Release billing to accounting; cancel billing | Touch point only | P1 (G-FI1) |
| CO | Account assignment objects valid, settlement | CO objects only as PO value helps | Touch point only | P3 |
| SD (incl. LE-SHP, billing, returns) | Inquiry/quotation → order → credit → ATP → delivery → pick/pack → PGI → billing → FI; returns; reversals | Inquiry (blocked in SAP), order create, ATP, delivery create (with/without ref), billing create, invoice release/cancel, return create | Partial: creates exist; change, reject, PGI and reversals missing | **P1** (G-SD1, G-SD2, G-SD3) |
| PP | Planned → production order → confirmation → GR | None | Not implemented: **scope decision** | — |
| QM | Inspection lot → usage decision | Inspection lot read for labels only | Not implemented: **scope decision** | — |
| WM / EWM | EWM or Stock Room Mgmt (S/4 successors); LE-WM compatibility only | Classic LE-WM data (LTAK/LTAP), HU create/pack/unpack/delete, packing instruction create, custom label PDFs | Partial; built on LE-WM | **P1** (G-WM1, subject to U1) |
| PS | Projects, WBS | WBS as PO value help only | Not implemented: **scope decision** | — |
| HCM | Not S/4 core | None | Not applicable | — |

---

## 2. Detailed functional gap register

The columns follow the requested format (Module · Business process · SAP standard · Current project · Gap · Business risk · Priority · Recommendation). The evidence fields follow under each row.

### Cross-application

**G-X1 · Integration contract · P1 · CONFIRMED**
- **SAP standard:** integrate through released A2X APIs; app-internal UI services (`C_*`, `*_FS_SRV`, `*_WL_SRV`, Fiori app services) are not a stable contract (R, [S12], baseline A2). Released equivalents exist for PO (`API_PURCHASEORDER_2`), sales order (`API_SALES_ORDER_SRV`), delivery (`API_OUTBOUND_DELIVERY_SRV`), billing (`API_BILLING_DOCUMENT_SRV`), return (`API_CUSTOMER_RETURN_SRV`) and notification (`API_MAINTNOTIFICATION`) ([S1]–[S4], [S8]).
- **Current project:** all of these writes go through UI or Fiori-app services: `MM_PUR_PO_MAINT_V2_SRV` (PO draft and activate), `LORD_ODATA_ORDER_SRV` (sales order, inquiry), `SD_F2651_CRT_CREATE_SRV` (return), `LE_SHP_QC_DLVREF_SRV` / `LE_SHP_QC_DLVNOREF_SRV` (delivery), `SD_CUSTOMER_INVOICES_CREATE/MANAGE` (billing, release, cancel), `SD_SOFM_CREDIT_BLOCK_SRV`. Reads use `C_PURCHASEORDER_FS_SRV`, `SD_F1873_SO_WL_SRV`, `SD_F2370/F2369_INQY_*`, `C_HANDLINGUNITMONITOR_CDS`, `EAM_*`.
- **Files:** `srv/integration/s4hana/sapServiceRegistry.js:16-19` and the rest of the registry; `PurchaseOrderAdapter.createDraft/activateDraft` (`mm/purchase-order/PurchaseOrderAdapter.js:146-230`); `SalesOrderDocumentCreator.js:30`; `CustomerReturnWriter.createCustomerReturn` (`:45-142`); `OutboundDeliveryCreator.createDeliveryFromOrder` (`:30-88`); `DeliveryNoRefAdapter.createDeliveryWithoutRef` (`:80-176`); `OutboundDeliveryBilling.createBillingDocument` (`:108-168`); `CustomerInvoiceAdapter.postBillingDocumentToAccounting/cancelBillingDocument` (`:190-322`).
- **Technical difference:** UI services are bound to a Fiori app's field set, draft handling and SAP-side app authorization. SAP may change them in any FPS without notice. Several cannot carry required fields: the return route cannot carry the order reason or reference (G-SD4); the Lean Order route cannot carry a contact person (`SalesOrderDocumentCreator.js:163`).
- **Business impact:** after an SAP upgrade, PO, order, delivery and billing creation may break or post incomplete data.
- **Technical impact:** a separate metadata snapshot has to be maintained for each UI service; upgrade regression testing is required at every FPS.
- **Risk:** High (upgrade stability).
- **Recommendation:** per flow, plan the move to the released A2X API. Prove each one READ-ONLY (`$metadata`) and then with an authorized test POST, per AGENTS.md. Keep the UI service only where no released API covers the step (e.g. credit-block release) and record why.
- **Ref:** [S1], [S2], [S3], [S4], [S8], [S12].

**G-X2 · Direct table reads of business data · P1 · CONFIRMED (code), INFERRED (exposure)**
- **SAP standard:** read business data through APIs or released CDS views, which apply the business authorization objects (`V_VBAK_VKO`, `M_BEST_WRK`, …). `RFC_READ_TABLE` is a generic reader governed only by table authorization (K, baseline §6, U13).
- **Current project:** `RFC_READ_TABLE` reads business tables VBAK, VBAP, LIPS, KNVV, VEKP, VEPO, MATDOC, MSEG, LTAK, LTAP, QALS, AFPO and others.
- **Files:** `sapServiceRegistry.js:215-272`; `customerSalesArea.resolveCustomerSalesArea` (`sd/customerSalesArea.js:21`); `CustomerReturnRfcCreator.readBack` (`:121-123`); `OutboundDeliveryShippingPoints.js:158`; `HandlingUnitBapiWriter._readBack` (`wm/HandlingUnitBapiWriter.js:47-49`); `MibLabelDataReader.js:17-27`.
- **Technical difference:** org-level authorization objects are not evaluated by `RFC_READ_TABLE`. The app's own scope filter (`capEnforcer.js:997-1066`) is the only org control on these reads. (Key values are sanitized by `sapKey`, `sapKey.js:49-53`, so this is not an injection finding.)
- **Business impact:** a user with table-display authorization (`S_TABU_*`) can read data from other sales areas or plants through these paths, unless the app's scope check catches it.
- **Technical impact:** no field-level semantics; reads are coupled to physical tables.
- **Risk:** Medium–High.
- **Recommendation:** replace business-data reads with released APIs or CDS views where they exist. Where none exists, keep the read on a narrow technical role with `S_TABU_NAM` per table and document it.
- **Ref:** baseline §6 note, §7 (`V_*`, `M_*` objects), U13.

**G-X3 · Business transaction audit trail · P2 · CONFIRMED**
- **SAP standard:** SAP writes change documents for the document itself (M, K). An extension that acts on behalf of users is recommended to record who did what through the extension (R, [C2] audit-logging plugin, baseline A7).
- **Current project:** a persistent audit exists only for PM notification creation (`NotificationAudit`, `db/pm/maintenance-notification.cds`) and for authorization changes. User lock/unlock is log-only (`srv/admin/audit.js:6`). PO, sales order, delivery, billing, cancellation, return and HU writes are only logged.
- **Business impact:** limited, because SAP's change documents name the user when credentials are per user (`SapRequestContext.resolveSapAuth`, `:50-75`). The app's own actions are lost when logs rotate.
- **Risk:** Medium.
- **Recommendation:** adopt `@cap-js/audit-logging` for security-relevant actions (lock/unlock, billing cancellation, release to accounting). Do not duplicate SAP change documents.
- **Ref:** [C2].

**G-X4 · Idempotency of postings · P2 · CONFIRMED**
- **SAP standard:** clients must avoid double postings: no blind retries; read back after a timeout (R, K, baseline A8).
- **Current project:** only PM notification creation has a request key with PENDING / UNCERTAIN_TIMEOUT states (`pm/maintenance-notification/service.js:39-82`). Other creates rely on UI double-click guards. `S4HttpUtils.js:95` states that no retry happens because POSTs are not idempotent.
- **Gap:** after a timeout and a reload, the user can submit the same PO, order, delivery or billing again.
- **Business impact:** duplicate documents.
- **Risk:** Medium.
- **Recommendation:** extend the notification pattern (request key plus read-back) to the other creates, or use `PurchaseOrderByCustomer` / reference-based duplicate checks where SAP offers them.
- **Ref:** baseline A8.

**G-X5 · Business separation of duties · P2 · CONFIRMED (app rules), INFERRED (SAP rules)**
- **SAP standard:** SoD is a recommended control, typically enforced with SAP Access Control (GRC) rule sets (R/O, baseline §7). It is not a mandatory system check.
- **Current project:** the app's SoD covers governance roles only (`separationOfDuties.js:18-63`). The seed grants `SalesManager` both `sdCreateBillingDocument` and `sdCancelInvoice` / `sdReleaseInvoice` (`seed/saps4hana.authorization-RoleRight.csv`).
- **Gap:** the same person can create, release and cancel billing.
- **Business impact:** depends on the company's SoD policy (**C**, not an SAP violation).
- **Recommendation:** decide the policy with the business; if wanted, add the rule set.
- **Ref:** baseline §7 principles.

### SD (including LE shipping, billing, returns)

**G-SD1 · Pricing in sales order create · P1 · CONFIRMED defect (code + user answer A3: prices must come from SAP only)**
- **SAP standard:** prices come from condition records through pricing-procedure determination. A manual price is allowed only if the condition type permits manual entry, and that is controlled in customizing (M, K).
- **Current project:** the create screen has a free numeric `NetPriceAmount` input (`CreateSalesOrder.view.xml:324`; `SalesOrderPayloadBuilder.js:200-212`). The backend posts it as a manual condition on every item. The condition type is hard-coded to `ZPR1`, and **any error** while reading the configured type silently falls back to `ZPR1`.
- **Files:** `SalesOrderDocumentCreator.js:73-99`.
- **Technical difference:** a user-typed price overrides determination. The fallback hides configuration errors.
- **Business impact:** revenue leakage or wrong prices. SAP refuses the condition only if its customizing forbids manual entry, and whether it does is UNKNOWN.
- **Risk:** High.
- **Recommendation:** default to no manual condition, so SAP determines the price. Allow a manual price only for an authorized role and a configured condition type. Fail instead of falling back.
- **Ref:** baseline §3.6 rules; [S1].

**G-SD2 · Order-to-cash lifecycle: missing PGI, change, reject and reversal steps · P1 · CONFIRMED**
- **SAP standard:** delivery → picking → **post goods issue** → billing; reversals are reject items, reverse goods issue and cancel billing (M, baseline §3.6 and §4 O2C). `API_OUTBOUND_DELIVERY_SRV` offers goods issue and picking actions ([S3]).
- **Current project:**
  - Delivery creation exists (`OutboundDeliveryCreator.createDeliveryFromOrder`), and billing from a delivery exists (`OutboundDeliveryBilling.createBillingDocument`, `:108`; handler `outboundDelivery.handler.js:154`).
  - **No picking, no PGI, no reverse-PGI, no order change or reject, no delivery change or delete.** A grep found no goods-issue post; the only CDS write actions in SD are create, release and cancel (`grep action srv/**/service.cds`).
- **Gap:** the chain breaks between delivery and billing.
- **Business impact:** users must finish in SAP GUI or Fiori. Billing a delivery without PGI is refused by SAP under the standard copy control (INFERRED, K).
- **Risk:** High for process completeness. Data integrity is protected, because SAP enforces the order of steps.
- **Recommendation:** decide the scope with the business. If the app is meant to run O2C end to end, add PGI and reverse PGI through `API_OUTBOUND_DELIVERY_SRV`, and order change and reject through `API_SALES_ORDER_SRV`.
- **Ref:** [S1], [S3].

**G-SD3 · Org scope on invoice release and cancel · P1 · CONFIRMED (app), INFERRED (SAP side)**
- **SAP standard:** billing actions are authorized per sales org and billing type (`V_VBRK_VKO`, `V_VBRK_FKA`) (M, [S7b]).
- **Current project:** `releaseInvoiceToAccounting` / `cancelBillingDocument` take only `BillingDocument` (`customerInvoice.handler.js:128-188`). The app's scope check compares only org values named in the payload (`capEnforcer.extractScopeRequests`, `:309-330`), so no sales-org check runs.
- **Gap:** the app-level control is missing. SAP's `V_VBRK_VKO` check still applies, because calls run under the user's own SAP credentials.
- **Business impact:** depends on PFCG quality; there is no defence in depth.
- **Risk:** Medium–High.
- **Recommendation:** read the billing document's sales org first (the handler already reads it, `getBillingDocument`) and check it against the user's scope before posting.
- **Ref:** [S7b].

**G-SD4 · Returns: reason, reference and storage location · P1 · CONFIRMED**
- **SAP standard:** a return order normally references the original billing document or order, so pricing and quantity are copied and the credit memo is correct. The order reason is commonly required by the return type's incompletion procedure (M for document flow; order reason depends on customizing, K).
- **Current project:** the default route (Lean Order, `CustomerReturnWriter.createCustomerReturn`) cannot carry the order reason, reference or storage location. The BAPI route, which can, is opt-in through `CUSTOMER_RETURN_ROUTE=rfc` (`customerReturn.handler.js:239-243`). Its own persistence check refuses success when these are missing (`CustomerReturnWriter.js:233-246`). The live run on 2026-10-29 created return 4500184 without them [doc].
- **Gap:** by default, returns are created without document flow to the original sale.
- **Business impact:** credit memos priced without reference; returns analysis broken.
- **Risk:** High.
- **Recommendation:** make a route that carries reference and reason the only route, preferably the released `API_CUSTOMER_RETURN_SRV` ([S8]), after the user's written go for a live proof.
- **Ref:** [S8].

**G-SD5 · Sales inquiry creation blocked · P2 · CONFIRMED [doc]**
- **SAP standard:** inquiries are optional pre-sales documents (O).
- **Current project:** the screen exists, but SAP refuses the create (`SLS_LORD 009 Document is incomplete`; Lean Order refuses ZIN/ZLIS) [doc, `docs/e2e-coverage-matrix.md`]. No released inquiry API was found (U3).
- **Gap:** the feature is offered but cannot complete.
- **Business impact:** user frustration.
- **Risk:** Low.
- **Recommendation:** fix the incompletion data or hide the create action until it works.
- **Ref:** baseline U3.

**G-SD6 · Hard-coded org and document defaults · P2 · CONFIRMED**
- **SAP standard:** org data comes from the user's assignment and customer master (sales area in KNVV); document types come from customizing (M, K).
- **Current project:** fallbacks to plant `1120`, sales org `1000`, distribution channel `10`, division `52`, currency `INR`, type `ZIN` when configuration resolution fails (`salesInquiryMasterData.getSalesInquiryDefaults`, `:16-36`; `salesOrderReader.js:191-211`).
- **Gap:** silent defaults when configuration is missing.
- **Business impact:** documents prefilled with another org's values.
- **Risk:** Medium.
- **Recommendation:** fail visibly instead of defaulting (as `customerSalesArea.js` already does, `:10-12`).

**G-SD7 · Credit management · P3 · CONFIRMED**
- **SAP standard:** credit blocks are released by credit controllers (FIN-FSCM-CR) (O/M per configuration).
- **Current project:** `OutboundDeliveryBilling.releaseCreditDelivery` (`:60-77`) exists, but **no handler calls it** (grep: only `OutboundDeliveryAdapter.js:90` delegates to it).
- **Gap:** dead code. Correctly not exposed, because sales roles should not release credit blocks.
- **Recommendation:** remove, or keep and document as deliberately unused (see D6).

### MM

**G-MM1 · Procure-to-pay lifecycle · P1 · CONFIRMED**
- **SAP standard:** PR → PO → (release) → GR → invoice; PO change and deletion flag; GR cancellation (M, baseline §3.3 and §4 P2P).
- **Current project:** PO create, list and detail only (`PurchaseOrderService`, `srv/mm/purchase-order/service.cds:134-138`). Goods receipt was removed on 2026-11-21 [doc]. There is no PR, PO change or deletion, GR, invoice, or display of release status (grep of the PO list view and `service.cds` for "release": no release-status field).
- **Gap:** only document creation is covered.
- **Business impact:** procurement must be finished in SAP; the app shows no approval state.
- **Risk:** Medium (process completeness; SAP enforces release strategies in the back end).
- **Recommendation:** decide the scope. At minimum show PO release / approval status; add change and deletion through `API_PURCHASEORDER_2` if in scope.
- **Ref:** [S2].

**G-MM2 · PO rules copied from SAP customizing · P2 · CONFIRMED**
- **SAP standard:** document type, item category and account assignment rules live in SAP customizing and are enforced by SAP (M, K). The standard PO type `NB` exists in the SAP reference configuration (K).
- **Current project:** a static rule file repeats the customizing: allowed company codes and account assignment categories per document type, plus a rule that the document type must start with `Z` (`config/schema/purchaseOrderRules.json`, header `PurchaseOrderType.prefix: "Z"`). It is enforced in `purchaseOrder.validation.validateCreatePurchaseOrderPayload` (`:101-107`, `:217-221`) and generated into the UI (`tools/generate-po-rules.js`).
- **Gap:** a second, manually kept copy of SAP customizing. The `Z` prefix rule is a **custom requirement (C)**, not SAP standard: it blocks standard types.
- **Business impact:** the copy drifts from SAP. Valid POs are refused, or invalid ones only fail at SAP.
- **Risk:** Medium.
- **Recommendation:** derive the allowed values from SAP value helps or customizing reads at runtime, or label the file explicitly as a business restriction owned by the customer.

### FI

**G-FI1 · Billing → accounting control · P1 · CONFIRMED (app), INFERRED (SAP)**
- **SAP standard:** transfer to accounting happens automatically or by release. FI documents from billing are reversed only by cancelling the billing document (M, baseline §3.4). Authorization: `F_BKPF_BUK` plus `V_VBRK_*` ([S10b], [S7b]).
- **Current project:** release to accounting and cancellation exist, with status pre-checks (`customerInvoice.handler.js:139-160`), a read-back of the accounting document (`CustomerInvoiceAdapter.js:182-241`) and correct reversal through cancellation.
- **Gap:** the app-level org scope is missing (same as G-SD3), and there is no persistent audit of who released or cancelled (G-X3). The status logic itself is sound.
- **Risk:** Medium–High.
- **Recommendation:** see G-SD3 and G-X3.
- **Ref:** [S6], [S10b].

**G-FI2 · AR, AP, GL processes · scope decision**
- Not implemented. The project is not an FI application, so this is not a violation.

### CO

**G-CO1 · Account assignment validity · P3 · INFERRED**
- **SAP standard:** CO objects must be valid and not locked on the posting date (M, K).
- **Current project:** PO value helps for cost center, profit center, WBS, internal order and asset (`srv/mm/purchase-order/service.cds:94-98`). Validity is left to SAP at activation.
- **Gap:** none functionally; SAP enforces it.
- **Recommendation:** filter value helps by validity date (improvement).

### PM / EAM

**G-PM1 · Maintenance lifecycle · P1 (raised from P2 by user answer A1) · CONFIRMED**
- **SAP standard:** notification → order → release → confirmation → TECO → settlement; notification completion (M, baseline §3.2 and §4 PM-CM).
- **Current project:**
  - Notifications: create, list and detail (`MaintenanceNotificationAdapter.createNotification/listNotifications/getNotificationDetail`, `:97`, `:202`, `:475`).
  - Orders: list and metrics only (`MaintenanceOrderAdapter.list/getMetrics`, `:298`, `:340`).
  - No notification change, completion or conversion to an order; no order create, release, confirm or TECO.
- **Gap:** only the entry step is covered.
- **Business impact:** technicians must switch to SAP to process a notification.
- **Risk:** Medium.
- **Recommendation:** if in scope, use `API_MAINTNOTIFICATION` (update, extended in 2025 FPS01) and `API_MAINTENANCEORDER;v=2` ([S4]).

**G-PM2 · Notification create through a classic BAPI · P3 · CONFIRMED**
- **SAP standard:** released `API_MAINTNOTIFICATION` supports create (R, [S4]). Classic BAPIs are clean-core level B (allowed on Private Cloud and on-premise).
- **Current project:** `BAPI_ALM_NOTIF_CREATE → SAVE → COMMIT → GET_DETAIL` (`MaintenanceNotificationAdapter.js:89-180`). It is well built: rollback, read-back and idempotency are present.
- **Gap:** an interface choice, not a functional gap.
- **Recommendation:** move to the released API at the next PM change.
- **Ref:** [S4], [S12].

### WM / EWM

**G-WM1 · Product strategy: LE-WM · P1 (pending U1) · CONFIRMED (usage), NV (licence date)**
- **SAP standard:** EWM, or Stock Room Management for small warehouses, is the S/4 successor. LE-WM is compatibility scope only, reported as ending 31-12-2025 ([S16], NV).
- **Current project:** reads LE-WM transfer orders (LTAK/LTAP) for MIB stickers (`MibLabelDataReader.js:17-27`). Uses warehouse numbers as scope (`scope.js:33-35`, a hard-coded plant→warehouse map). Exposes HU flows.
- **Gap:** built on a component whose use right may have ended.
- **Business impact:** licence and compliance exposure, and future migration cost.
- **Risk:** High if U1 is confirmed.
- **Recommendation:** confirm SAP Note 2577428 and the customer's contract (U1). Plan the target design (EWM or Stock Room Management) before extending WM features.
- **Ref:** [S16].

**G-WM2 · HU and packing instruction interface · P3 · CONFIRMED**
- **SAP standard:** prefer released APIs; `API_HANDLING_UNIT` / `API_PACKINGINSTRUCTION` released status is NV (U2).
- **Current project:** HU writes use classic `BAPI_HU_*` plus commit (`HandlingUnitBapiWriter.js:14-134`). Packing instructions use `API_PACKINGINSTRUCTION` (`PackingInstructionAdapter.js:127-143`).
- **Gap:** none confirmed.
- **Recommendation:** verify U2; keep as is.

**G-WM3 · Hard-coded warehouse for unrestricted users · P2 · CONFIRMED**
- **SAP standard:** the warehouse comes from the org assignment (M, K).
- **Current project:** `mib-label/service.js:58` gives unrestricted users `['W01']`; `scope.js:33-35` maps plants 1120 and 1600 to `W01`.
- **Gap:** data hard-coded instead of read from customizing (plant/storage location → warehouse assignment).
- **Business impact:** wrong warehouse for other plants.
- **Recommendation:** read the assignment from SAP (T320 is already read by `OutboundDeliveryShippingPoints`, see `sapServiceRegistry.js:244`).

### PP, QM, PS, HCM

Scope decisions, not violations:
- **PP:** none.
- **QM:** inspection lot read only (`QuarantineLabelDataReader`).
- **PS:** WBS value help only.
- **HCM:** not S/4 core.

If the business needs any of these, the released APIs are in baseline §6 ([S5], [S18]).

---

## 3. Missing business process catalogue

"In scope?" is **UNKNOWN** for every row until the business confirms. Nothing here is a violation unless confirmed as in scope.

| Module | Missing standard process / step | Standard class | Released API available |
| --- | --- | --- | --- |
| MM | Purchase requisition | M (P2P) | PR API (name NV, U8) |
| MM | PO change, deletion flag, release display | M | `API_PURCHASEORDER_2` |
| MM | Goods receipt and its cancellation (removed 2026-11-21) | M | `API_MATERIAL_DOCUMENT_SRV` (Cancel) |
| MM | Supplier invoice | M | Not checked |
| SD | Quotation | O | Not checked |
| SD | Sales order change, reject items | M | `API_SALES_ORDER_SRV` |
| SD | Picking, PGI, reverse PGI | M | `API_OUTBOUND_DELIVERY_SRV` |
| SD | Delivery change, delete | M | `API_OUTBOUND_DELIVERY_SRV` |
| SD | Credit-memo request, credit memo for returns | M (returns) | Not checked |
| SD | Returns delivery and GR (651) | M (returns) | `API_OUTBOUND_DELIVERY_SRV` (returns type, K) |
| PM | Notification update, complete, create order from notification | M | `API_MAINTNOTIFICATION` |
| PM | Order create, release, confirm, TECO | M | `API_MAINTENANCEORDER;v=2` |
| WM/EWM | Warehouse task create/confirm (EWM) | M (if EWM) | `api_warehouse_order_task_2` |
| FI | AR follow-up (open items, payment) | M (O2C) | Not checked |
| Cross | Output (PO, billing print) | O | — |
| Cross | Approval workflow inside the app | O (SAP back end enforces) | — |

---

## 4. Incorrect implementation register

Each entry is behavior that contradicts the SAP standard or the app's own declared intent.

| # | Finding | Evidence | Priority |
| --- | --- | --- | --- |
| I1 | User-typed price posted as a manual condition; silent fallback to `ZPR1` | `SalesOrderDocumentCreator.js:73-99` | P1 (G-SD1) |
| I2 | Returns created by default without reference or reason | `customerReturn.handler.js:239-243` | P1 (G-SD4) |
| I3 | `getSalesOrderMetrics` on the inquiry service returns **inquiry** metrics | `salesInquiry.handler.js:132-133` | P2 |
| I4 | Invoice release/cancel skip the app's org-scope check | `customerInvoice.handler.js:128-188`; `capEnforcer.js:309-330` | P1 (G-SD3) |
| I5 | Org and document defaults hard-coded as silent fallbacks | `salesInquiryMasterData.js:16-36`; `salesOrderReader.js:191-211`; `mib-label/service.js:58`; `scope.js:33-35` | P2 |
| I6 | Static copy of PO customizing with a custom `Z`-prefix rule | `purchaseOrderRules.json`; `purchaseOrder.validation.js:101-107` | P2 (G-MM2) |
| I7 | Authorization catalogue test fails at HEAD (billing resource module `sd` vs `le`) | `test/integration/authorizationCatalogue.test.js:129`; seed `Resource.csv:41` | P2 (quality gate) |
| I8 | Row-scope enforced after the SAP read: short pages, `$count` passed through | `capEnforcer.js:997-1066` | P2 |

---

## 5. Duplicate functionality register

| # | Duplicate | Evidence | Recommendation |
| --- | --- | --- | --- |
| D1 | (`MaintenanceService` is removed since; the shared handler remains.) `MaintenanceService.createPMNotification` (`/odata/v4/maintenance`) only forwards to `MaintenanceNotificationService`; the UI does not use it. `createNotification` and `createPMNotification` share one handler | `maintenance-service.js:10-13`; `pm/maintenance-notification/service.js:171-172` | Confirm no external caller, then remove one |
| D2 | Two `getSalesOrderMetrics` (sales order service and inquiry service; the latter is wrong, I3) | `salesInquiry.handler.js:133`; `salesOrder.handler.js:109` | Remove from the inquiry service |
| D3 | Two customer-return create routes (Lean Order and BAPI), switched by an environment variable | `customerReturn.handler.js:239-243` | One route (G-SD4) |
| D4 | Two inquiry create routes (Lean Order and BAPI) | `SalesInquiryAdapter.js:136-150` | One route after G-SD5 is resolved |
| D5 | PO rules held three times: SAP customizing, JSON, generated UI file | `config/schema/purchaseOrderRules.json`; `tools/generate-po-rules.js` | See G-MM2 |
| D6 | `releaseCreditDelivery` has no caller | `OutboundDeliveryBilling.js:60-77` | Remove or document |
| D7 | Re-export shims; `orLines` copied; MIB and quarantine label stacks near-identical | `integration/s4hana/s4Config.js`, `logger.js`; `MibLabelUtils.js:94`; `QuarantineLabelUtils.js:91` | Merge (P3) |
| D8 | Sales order creation lives under `sd/sales-inquiry/` | `sd/sales-inquiry/SalesOrderDocumentCreator.js` | Move with the next SD change (P3) |

---

## 6. Module-wise recommendations

| Module | First | Then |
| --- | --- | --- |
| Cross | Business decision on the target scope per module (which lifecycles the app must cover) | Released-API migration plan (G-X1); audit logging (G-X3); idempotency (G-X4) |
| SD | G-SD1 pricing, G-SD4 returns reference, G-SD3 scope on billing actions | PGI and reversals (G-SD2) if in scope; hard-coded defaults (G-SD6) |
| FI | Covered by G-SD3 and G-X3 | — |
| MM | Show release status; decide on PO change and GR | Replace the static rule copy (G-MM2) |
| PM | Decide on notification processing and order steps | Released API at the next change (G-PM2) |
| WM | Verify the LE-WM licence end (U1) before any new WM feature | Org data from SAP (G-WM3) |
| Quality | Fix the failing authorization catalogue test (I7) | Integration tests for SD, LE and PM (Stage 1 T17) |

---

## 7. Evidence and reference register

| Gap | Repository evidence | SAP reference (baseline) |
| --- | --- | --- |
| G-X1 | `sapServiceRegistry.js`; adapters listed in G-X1 | [S1] [S2] [S3] [S4] [S8] [S12] |
| G-X2 | `sapServiceRegistry.js:215-272`; readers listed | §6 note, §7, U13 |
| G-X3 | `srv/admin/audit.js:6`; `db/pm/maintenance-notification.cds` | [C2] |
| G-X4 | `pm/maintenance-notification/service.js:39-82`; `S4HttpUtils.js:95` | A8 |
| G-X5 | `separationOfDuties.js:18-63`; `RoleRight.csv` | §7 principles |
| G-SD1 | `SalesOrderDocumentCreator.js:73-99`; `CreateSalesOrder.view.xml:324` | §3.6; [S1] |
| G-SD2 | `OutboundDeliveryCreator.js:30-88`; `OutboundDeliveryBilling.js:108`; CDS action grep | §3.6, §4; [S3] |
| G-SD3 | `customerInvoice.handler.js:128-188`; `capEnforcer.js:309-330` | [S7b] |
| G-SD4 | `customerReturn.handler.js:239-243`; `CustomerReturnWriter.js:233-246` | [S8] |
| G-SD5 | `docs/e2e-coverage-matrix.md` Tier C table | U3 |
| G-SD6 | `salesInquiryMasterData.js:16-36`; `salesOrderReader.js:191-211` | §3.6 org dependencies |
| G-SD7 | `OutboundDeliveryBilling.js:60-77`; `OutboundDeliveryAdapter.js:90` | §3.6 |
| G-MM1 | `srv/mm/purchase-order/service.cds:134-138` | §3.3, §4; [S2] [S14] |
| G-MM2 | `purchaseOrderRules.json`; `purchaseOrder.validation.js:101-221` | §3.3 rules |
| G-FI1 | `customerInvoice.handler.js:128-188`; `CustomerInvoiceAdapter.js:182-322` | §3.4; [S6] [S10b] |
| G-PM1 | `MaintenanceNotificationAdapter.js:97-475`; `MaintenanceOrderAdapter.js:298-340` | §3.2; [S4] |
| G-PM2 | `MaintenanceNotificationAdapter.js:89-180` | [S4] [S12] |
| G-WM1 | `MibLabelDataReader.js:17-27`; `scope.js:33-35` | [S16], U1 |
| G-WM2 | `HandlingUnitBapiWriter.js:14-134`; `PackingInstructionAdapter.js:127-143` | U2 |
| G-WM3 | `mib-label/service.js:58`; `scope.js:33-35` | §3.9 |

## 8. User answers (2026-12-10) and resulting priorities

| # | Question | Answer (user, in chat) | Effect |
| --- | --- | --- | --- |
| A1 | Which processes must the app cover end to end? | **Full lifecycles are the target**: SD order-to-cash, MM procure-to-pay, PM maintenance. Create-only is acceptable for now, delivered in phases. | G-SD2, G-MM1 stay **P1** as real gaps; G-PM1 raised **P2 → P1**. The missing-process catalogue (section 3) is now in scope. |
| A2 | Is the LE-WM licence still valid (U1)? | **Don't know yet** | G-WM1 stays **P1, pending**. It becomes P0 if the licence has ended, and closes if it is valid. Check with Basis/licensing (SAP Note 2577428). |
| A3 | May users type their own sales order net price? | **No, SAP prices only** | G-SD1 is a **confirmed defect (P1)**: the typed price must not be posted as a manual condition. |
| A4 | Are SAP billing roles restricted by `V_VBRK_VKO` / `V_VBRK_FKA`? | Answered by a **READ-ONLY SAP check** (user's go, 2026-12-10; `RFC_READ_TABLE` on `AGR_1251` + `AGR_1252`, system credentials): 73 custom (Z/Y) roles carry the billing objects. **29 have sales org `*`** (org level `$VKORG`), 44 are restricted to specific sales orgs. Billing type `*` appears in only 4 roles (`ZSAP_ALL`, `ZSAP_ALL_DISPLAY`, `ZWM_WM_ALL`, `ZMM_PUR_STR_ENG_8202`). 18 roles hold `V_VBRK_FKA` activity 01; 6 of these also have sales org `*` (`ZVF01_FIORI`, `Z_F0859`, `ZSD_F2187A`, `Z_LO_OIF_MAIN_APP_FIORI`, `ZMM_POWL_EASY`, `Z_F0850A`), plus `ZSAP_ALL` with all activities. Activity 85 is held only through `ZSAP_ALL` (`*`). | SAP-side sales-org restriction is **not reliable**: G-SD3 / G-FI1 stay **P1**, and the app-level org check is a needed control, not only defence in depth. Not raised to P0: billing types are restricted in most roles. **Not checked:** which users hold these roles (`AGR_USERS` not read: personal data); the exact activity SAP checks for billing cancellation (85 assumed, K). |

Remaining unknown before Stage 4: A2 (LE-WM licence).
