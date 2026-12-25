# EGM Lite checklist: open scan findings, 2026-12-25

> **BLUF:** Seven small fixes in a fixed order, each with its own tests and work status entry. The first two matter most: they stop a repeated or failed request from booking something in SAP twice. No live SAP write is part of this list.

---

**Source:** [full skill scan](../docs/audits/full-skill-scan-2026-12-25.md) and [alternatives](egm_lite_alternatives.md). Line numbers are those of commit `f8a99cd2`. Fourth version: the findings of three independent reviews (13, 11 and 6) are included.

**Execution baseline:** commit `f8a99cd2` on `stable`; the only other changes in the working tree were this file and `egm_lite_alternatives.md`.

## Tasks

### 1. Component, operation, pack and unpack cannot be booked twice (S2)

**Main rule:** the screen keeps a key until one of the four "new key" rows below applies. Every other answer, also an unknown one, keeps the key. Key and block are stored per object and action (order + action, handling unit + action, for unpack also the item). They survive closing the dialog and opening another order. A late answer changes only the entry it was sent with.

| Answer | Recognised by | Key | What the user sees |
| --- | --- | --- | --- |
| Saved | HTTP success | New | Dialog closes, page reloads |
| An earlier request with this key was already saved, same or changed input | `REQUEST_ALREADY_SAVED` | New | Dialog closes, page reloads: "An earlier request was already saved. Nothing was booked now." |
| Settled by an operator | `REQUEST_SETTLED` | New | Dialog closes, page reloads, the server's text |
| NOT confirmed | `SAP_WRITE_NOT_CONFIRMED`, `SAP_READBACK_UNCONFIRMED` | Blocked | Dialog closes, page reloads. Opening the action again reloads once more and asks whether the user has checked SAP. Only a yes after a successful reload gives a new key |
| Still running | `REQUEST_IN_PROGRESS` | Kept, also after a reload | The server's text. If it stays, an operator settles it (runbook 6.7) |
| Refused by SAP or by the app | Any other error | Kept, corrected input may be sent | The reason |
| No answer in the browser | No HTTP status | Kept | Try again |

Server:

- [x] [transactionAttempt.js:87-126](../srv/common/transactionAttempt.js#L87-L126): same user, flow and key with other input after a saved request gets the new code `REQUEST_ALREADY_SAVED` with the document number. Another user or flow keeps the neutral text and code of today. This applies to all protected flows.
- [x] [maintenance-order/service.js:72-83](../srv/pm/maintenance-order/service.js#L72-L83): wrap `addOperation` and `addComponent` in `withOptionalIdempotency` (flows `PM_ORD_ADD_OPERATION`, `PM_ORD_ADD_COMPONENT`). The plant checks stay in front of the claim.
- [x] [handling-unit/service.js:48-49](../srv/wm/handling-unit/service.js#L48-L49): the same for `pack` and `unpack` (flows `WM_HU_PACK`, `WM_HU_UNPACK`).
- [x] For these four flows a repeat with the same input is answered with `REQUEST_ALREADY_SAVED` (HTTP 409) instead of a normal success. SAP is not called and nothing is read again, so a repeat cannot fail on a read and cannot look like a new booking. The page reloads with the user's own plant limit.
- [x] [sapRequestError.js](../srv/common/sapRequestError.js): `rejectWithSapError` also passes on the codes of `AttemptConflict`. Today they are dropped.

Screen:

- [x] New module `app/fiori-app/webapp/service/WriteKeys.js`: holds key and block per object and action and applies the table. Both controllers use it; keys come from `newIdempotencyKey` in [BaseController.js:87](../app/fiori-app/webapp/controller/BaseController.js#L87). It decides by code, not by text.
- [x] [MaintenanceOrderDetail.controller.js:89-400](../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js#L89-L400): use it for operation and component. The present block ends as soon as any dialog is opened, so these two actions stop using it. Cost center and drawing keep it. An automatic reload never lifts the block.
- [x] [HandlingUnitDetail.controller.js:66-200](../app/fiori-app/webapp/modules/wm/handling-unit/controller/HandlingUnitDetail.controller.js#L66-L200) and [PackHandlingUnitItemDialog.fragment.xml](../app/fiori-app/webapp/modules/wm/handling-unit/view/PackHandlingUnitItemDialog.fragment.xml): use it for pack and unpack. No reload button is needed, because opening a blocked action reloads the page.
- [x] New texts go into both i18n files.

Documents and tests:

- [x] [Runbook, section 6.7](../docs/runbooks/rollback-and-reconciliation.md): add the four flows. The operator checks the operation, component or packed item, not whether the order or handling unit exists. For these flows the screen makes a new key as soon as it has shown the settled answer.
- [x] Server tests in [duplicateProtectionWmPm.test.js](../test/integration/duplicateProtectionWmPm.test.js): same key twice and in parallel reaches SAP once; lost answer, then a retry while the first is still running, then the same key again; refused input frees the key; changed input after a saved request; the codes of the table arrive over HTTP. The plant limit case needs a second test user with one plant. **Not done:** a repeat no longer reads or returns SAP data, so existing handler tests cover it.
- [x] Rule tests in a new `test/unit/frontend/writeKeys.test.js`: every table row; an unknown code; a failed reload; an automatic reload followed by the same input (no request is sent); lost answer on order A, success on order B, back to A sends A's old key.
- [x] Screen tests in [maintenanceOrderDetailController.test.js](../test/unit/pm/maintenanceOrderDetailController.test.js) and a new `test/unit/wm/handlingUnitDetailController.test.js`: the key is sent, and closing, reopening or opening another dialog does not lift the block.

### 2. An unexplained HTTP 500 from SAP counts as "result open" (open question of the scan)

Only a 500 answer to a write is affected. Rule, first match wins:

| SAP's answer | Result |
| --- | --- |
| Code `/IWFND/CM_COS/...` (service not set up) | Refused |
| Runtime error `ASSERTION_FAILED` when releasing an invoice | Refused, with today's hint about the posting block |
| `TECH_EXCEPTION` or a runtime error, at the top or in any detail | Open, also when a detail has a class/number code |
| `BUSI_EXCEPTION`, or a class/number code such as `MM/001`: at the top, or in a detail with severity `error` | Refused |
| Everything else: empty, HTML, XML, text without a code, `SY/...`, `/IWBEP/...` | Open `[⚠️ UNVERIFIED]` |

The class/number pattern must match the whole code, and class `SY` does not count. Warnings in the details never count. The code is read from JSON and from the XML `<code>` element; the last row means answers without a code named above. The test table contains `/IWFND/CM_COS/064` as XML.

- [x] [S4HttpErrors.js:49-59](../srv/integration/s4hana/S4HttpErrors.js#L49-L59): the rule lives here, next to `unansweredWrite`. [S4ErrorMapper.js](../srv/integration/s4hana/S4ErrorMapper.js) already imports this file, so nothing is imported back. The text for a 500 says that SAP reported an internal error; it keeps the words "NOT confirmed", because the screens block on them.
- [x] [CustomerInvoiceAdapter.js:233](../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter.js#L233): the posting block case keeps its 400 answer; it also looks at the original error.
- [x] [OutboundDeliveryBilling.js:60-73](../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryBilling.js#L60-L73): reading the billing types is a read sent as POST. It is exempt and never says "may have been saved".
- [x] Affected callers, each checked for its new answer: `S4HttpClient.post` (customer return, delivery, delivery without reference, billing, packing instruction, invoice release and cancel, order release, schedule and technical completion, notification status), `PurchaseOrderAdapter.activateDraft`, `SalesOrderDocumentCreator`.
- [x] Not affected: RFC writes (drawing upload, handling units, order create, inquiry create), reads, and errors inside the app.
- [x] Tests: the rule table in a new `test/unit/common/unexplainedServerError.test.js`; [s4HttpClient.test.js:416](../test/unit/s4HttpClient.test.js#L416) expects the opposite today and is changed on purpose (that file has 490 lines, so nothing is added there); 500 cases per write in [unansweredSapWrite.test.js](../test/integration/unansweredSapWrite.test.js), including the posting block and the billing types through the real client; [unconfirmedSapResult.test.js:236](../test/integration/unconfirmedSapResult.test.js#L236) proves that production hides 5xx texts with exactly such a 500 on a write, so it is switched to a failed read; one case where a 500 leaves the attempt `UNCERTAIN` and the same key gets 409.

### 3. Drawing lists without an order read plants in groups (P2)

- [x] [MaintenanceOrderAdapter.js:486-516](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js#L486-L516): a small method on top of the existing `_readOrders` and `ORDER_KEY_CHUNK` (50). It selects only the number and the two plants, with `$top` set to the group size. The rows go through `_formatRow`, so an order with only a planning plant stays visible.
- [x] [maintenance-order/service.js:116-140](../srv/pm/maintenance-order/service.js#L116-L140): `filterRowsByOrderPlantScope` uses it, for the drawing list and the drawing audit log. The filter sends the number with 12 digits, as the existing single-order filter does ([MaintenanceOrderAdapter.js:1008](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js#L1008)); answers are compared without leading zeros on both sides.
- [x] Rules: order outside the plant limit, not returned by SAP, or returned without any plant: its rows are never shown. SAP refuses a group with 403: its orders are read one by one with the present check, so only the refused ones are hidden. 401 passes unchanged, because it opens the SAP password prompt. Any other failure: the whole list fails with 503.
- [x] `[⏳ ACK]` SAP accepts a filter with 50 order numbers joined by `or`. The status filter already sends it, but no live record was found. Scheduled test: one READ-ONLY call in development before the change, with 50 known orders in the 12-digit form; SAP must return all 50. If it refuses or returns fewer, stop and report.
- [x] Tests: all rules above including 401, leading zeros and more than 50 orders in [supplierDrawingAuth.test.js](../test/unit/pm/supplierDrawingAuth.test.js); the group size, the 12-digit filter, `$top`, the plant fallback, 401 and 403 in [maintenanceOrderAdapter.test.js](../test/unit/pm/maintenanceOrderAdapter.test.js); one refused and one permitted order in the same group; the adapter doubles in the first suite and in [maintenanceOrderServiceHandlers.test.js](../test/unit/pm/maintenanceOrderServiceHandlers.test.js) get the new method.

### 4. Apostrophes in code fields (U1)

- [x] New module `app/fiori-app/webapp/service/ODataText.js` without dependencies: one function that trims nothing, doubles apostrophes, encodes, and returns the value with its outer quotes. A module of its own keeps the existing test doubles of `ODataClient` working. The copies in [PmListState.js:13](../app/fiori-app/webapp/modules/pm/PmListState.js#L13) and [CustomerReturnService.js:13](../app/fiori-app/webapp/modules/sd/customer-return/service/CustomerReturnService.js#L13) stay as they are.
- [x] Use it for the values in: [SalesOrderService.js](../app/fiori-app/webapp/modules/sd/sales-order/service/SalesOrderService.js), [SalesInquiryService.js](../app/fiori-app/webapp/modules/sd/sales-inquiry/service/SalesInquiryService.js), [OutboundDeliveryService.js](../app/fiori-app/webapp/modules/le/outbound-delivery/service/OutboundDeliveryService.js), [PurchaseOrderService.js](../app/fiori-app/webapp/modules/mm/purchase-order/service/PurchaseOrderService.js), [PurchaseOrderAiIntent.js](../app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrderAiIntent.js), [PurchaseOrderAiDataFetcher.js](../app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrderAiDataFetcher.js), [PurchaseOrderDetail.controller.js](../app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrderDetail.controller.js), [RoleRightsService.js](../app/fiori-app/webapp/modules/admin/role-rights/service/RoleRightsService.js), [SapLogsLogic.js](../app/fiori-app/webapp/modules/admin/sap-logs/util/SapLogsLogic.js), [AdminUserBulkSection.js](../app/fiori-app/webapp/modules/admin/dashboard/AdminUserBulkSection.js), [AdminLockMonitorSection.js](../app/fiori-app/webapp/modules/admin/dashboard/AdminLockMonitorSection.js), [AdminUserDetailSection.js](../app/fiori-app/webapp/modules/admin/dashboard/AdminUserDetailSection.js). Values that are already doubled must not be doubled again. Suites that load these files with a fake `sap.ui.define` get the new module as a dependency.
- [x] Tests: extend [apostropheInSearch.test.js](../test/unit/frontend/apostropheInSearch.test.js) with these calls and a check that finds a new unescaped value.

### 5. One main action where two are visible together (U8)

- [x] [CreateCustomerReturn.view.xml:259](../app/fiori-app/webapp/modules/sd/customer-return/view/CreateCustomerReturn.view.xml#L259): the same button stands at the top (line 37) and here; the lower one loses the emphasis.
- [x] [HandlingUnits.view.xml:60-83](../app/fiori-app/webapp/modules/wm/handling-unit/view/HandlingUnits.view.xml#L60-L83) and [PackingInstructions.view.xml:19-37](../app/fiori-app/webapp/modules/wm/packing-instruction/view/PackingInstructions.view.xml#L19-L37): Go keeps the emphasis; Create and Print All lose it.
- [x] Look on screen first, then change only if two are visible together: [MibLabel.view.xml](../app/fiori-app/webapp/modules/wm/mib-label/view/MibLabel.view.xml), [QuarantineLabels.view.xml](../app/fiori-app/webapp/modules/wm/quarantine-label/view/QuarantineLabels.view.xml), [OrdersDueForDelivery.view.xml](../app/fiori-app/webapp/modules/le/outbound-delivery/view/OrdersDueForDelivery.view.xml), [MaintenanceOrderDetail.view.xml](../app/fiori-app/webapp/modules/pm/maintenance-order/view/MaintenanceOrderDetail.view.xml), [Dashboard.view.xml](../app/fiori-app/webapp/view/Dashboard.view.xml).
- [x] Tests: UI5 lint and a browser look at each changed page with simulated answers.

### 6. Page areas have names for screen readers (U4)

- [x] `landmarkInfo` on the pages of the 27 views under [webapp/modules](../app/fiori-app/webapp/modules) and [webapp/view](../app/fiori-app/webapp/view): `sap.m.PageAccessibleLandmarkInfo`, and `sap.uxap.ObjectPageAccessibleLandmarkInfo` on the three object pages. The name is the page title that already exists, so few new texts are needed.
- [x] The app frame [App.view.xml](../app/fiori-app/webapp/view/App.view.xml) must not give a page two main areas; check this in the browser first and adjust the roles. The same holds for the page inside the page in [Dashboard.view.xml:376](../app/fiori-app/webapp/view/Dashboard.view.xml#L376): it gets a role other than main.
- [x] `[⏳ ACK]` The UI5 API reference was not reachable today. Scheduled test: read the areas from the running app with UI5 1.136 before all views are changed. A real screen reader test stays with the owner.
- [x] Tests: extend [namesForScreenReaders.test.js](../test/unit/frontend/namesForScreenReaders.test.js): every page has a named area, and no view has two main areas.

### 7. Unused texts removed

- [x] [i18n.properties](../app/fiori-app/webapp/i18n/i18n.properties) and [i18n_en.properties](../app/fiori-app/webapp/i18n/i18n_en.properties): remove at most 66 keys, mainly `maintOrders*`, `maintNotifs*`, `maintOrderUi*` and `maintNotifUi*`. Check each key for use at run time first; the 31 keys built at run time stay.
- [x] Tests: both files hold the same keys (existing check), [maintenanceTexts.test.js](../test/unit/frontend/maintenanceTexts.test.js), and a browser look at the maintenance pages for raw key names.

### After each task

- [x] A separate entry in [WORKSTATUS.md](../WORKSTATUS.md) and an update line in the scan report.
- [x] At the end: full Jest run with coverage, ESLint, UI5 lint, CDS compile, secret scan and browser E2E without SAP.

## Left out (agreed before the review)

- **U7, old form layout:** 28 forms, no user problem found.
- **Release, schedule, technical completion:** they set a status; a repeat adds nothing. Cost center assignment sets a value.
- **A second browser tab or a reload:** it gets a new key and is not covered.
- **Customer returns:** freight, returns without a reference, and the switch to the BAPI route wait for the owner.
- **Commit, push, deployment and live SAP writes:** each needs its own approval.

## Risks

- `[⚠️ UNVERIFIED]` Whether SAP refuses a second operation with the same number. Task 1 protects it either way.
- `[⚠️ UNVERIFIED]` Whether SAP answers 500 after it has saved a document. Task 2 is the safe choice without this proof. Its price: after a real failure without a clear reason the user must check SAP and open the form again.
- `[⚠️ UNVERIFIED]` Whether SAP always sends a class/number code with a 500 business error. If not, a refused request is shown as open: an extra check for the user, no second booking.
- `[⏳ ACK]` Tasks 1 and 2 are tested with simulated SAP answers only. Scheduled test: one live run per flow after a written "go".

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
