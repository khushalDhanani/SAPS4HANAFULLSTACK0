# Checklist: maintenance order, release lock, Plant Materials, Partners (2026-12-29)

**Goal:** three changes on the maintenance order page: components only after release, "Plant Materials" as the default material source, no
Partners section.

**Planned on:** commit `e1eb74ac` on `stable`, clean working tree. The finished checklist of BC-37 to BC-42 was in this file; it is in Git
history (`e1eb74ac`).

**Baseline of the work:** commit `e1eb74ac`; the only change in the working tree was this file.

**Order:** item 5, then 3, then 1. Each is a separate change with its own `WORKSTATUS.md` entry, so each can be committed alone.

**Spec review:** 10 findings of a fresh reviewer on 2026-12-29; 9 are worked in below, 1 is contested (see "Contested finding"). 8 findings of a
second fresh reviewer on the same day; all are worked in below.

## Decisions used (proposed on 2026-12-29, not objected to)

- Lock only "Add Component". The component list stays visible, and "Add Operation" stays open before release.
- "Plant Materials" keeps only material type `ZCON`.
- The supplier of a drawing upload starts empty. It stays mandatory, so the user types it.
- Accepted effect: nobody can plan parts in this app before the release.

## Item 5: remove Partners

- [x] **P1 View.** Remove the section `pmOrderPartnersSection` in
  [MaintenanceOrderDetail.view.xml:393](../app/fiori-app/webapp/modules/pm/maintenance-order/view/MaintenanceOrderDetail.view.xml).
- [x] **P2 Controller.** In
  [MaintenanceOrderDetail.controller.js](../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js):
  remove `partners` from the three empty orders (`onInit`, `_onRouteMatched`, `_loadDetail`). In `onOpenUploadDrawing` remove the partner
  lookup and start `supplier` empty; the order creator is not a supplier.
- [x] **P3 Server.** In
  [MaintenanceOrderAdapter.js:607](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js) remove
  `to_MaintenanceOrderPartner` from the `$expand`, and the mapping at line 656. In
  [service.cds:100](../srv/pm/maintenance-order/service.cds) remove `MaintenanceOrderPartnerItem` and `partners`. Correct both comments.
- [x] **P4 Texts.** Remove the five keys `maintOrderUiPartner`, `maintOrderUiPartners`, `maintOrderUiPartnerFunction`,
  `maintOrderUiNoPartnersAssignedToThisOrder` and `maintOrderUiName` from both i18n files, after a search shows no other use.
- [x] **P5 Standard.** [STANDARD.md:22](../docs/architecture/STANDARD.md) requires a separate Partners section on this page. Take Partners out of
  that rule in the same change; Operations and Components stay separate sections.
- [x] **P6 Tests (TEST UPDATED).** `test/unit/pm/maintenanceOrderActions.test.js`: no partner in the request URL or the answer.
  `test/unit/pm/maintenanceOrderDetailController.test.js`: the supplier starts empty. Remove `partners` from the simulated orders in
  `test/e2e/pm/verifyMaintenanceActions.e2e.js` and `test/e2e/pm/roundTripMaintenanceOrder.e2e.js`; the first also checks that the section is
  gone.

## Item 3: Plant Materials by default (M1 passed on 2026-12-29: at most 0.4 s per search)

The new default and the search fix go out together. With the default alone, users would first see a list that can be empty.

- [x] **M1 Measure in SAP, READ-ONLY, before any code of item 3.** A temporary script outside the repository, built on the existing
  `RfcClient.readTable`. The owner starts it; it prints only counts and times, no credentials and no SAP data.
  - Sign-in: it asks for the owner's SAP user and hidden password and passes both as `options` to every read. Without them it stops: outside a web
    request `RfcClient` would silently use the connection user (`SapRequestContext.js:120`), and times and rights would be the wrong ones. It
    stops after the first refused sign-in, so that the SAP user is not locked.
  - Counts: `MARA` rows with `MTART = 'ZCON'`; `MARC` rows of plant `1110` and of each other plant the owner names.
  - Times: each read alone, and one whole search as in M2 for three cases: no text, one letter, a typical word. The unlimited `MAKT` read is
    part of it.
  - Order status, for the open checks below: how many orders have `PREL` without `REL`, and the length of the longest status line.
    This text is not in a table: read `MaintenanceOrder,SystemStatusText` page by page with `S4HttpClient`, GET only, with the same sign-in.
  - Without the sign-in item 3 stops here as BLOCKED; items 5 and 1 go on.
- [x] **M2 Search.** In `_searchPlantMaterials` and `_filterAllowedPlantTypes`
  ([MaintenanceOrderAdapter.js:1006](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js)) apply plant, deletion flag and
  `ZCON` before the list is cut to 25. `RFC_READ_TABLE` reads one table at a time, so the candidate is: read the `ZCON` numbers and the
  plant's numbers without the limits of 200 and 300, and keep the numbers found in both. A search text is compared with the numbers of that
  list itself; `MAKT` only adds the matches by text. So a material without an English text is still found by its number.
  - **Rule:** use the candidate if each whole search of M1 takes at most 3 seconds. If not, stop and show the owner the numbers.
  - **Typing:** in "Plant Materials" suggestions start at 3 characters, because every pause in typing starts a whole search and all SAP function
    calls of the app share 10 slots by default (`RfcClient.js:48`). "Order & BOM" keeps 1, and the search window has no minimum.
    [STANDARD.md:12](../docs/architecture/STANDARD.md) asks for 1 on live SAP searches; add this exception there in the same change.
  - **Late answers:** changing the source, opening the dialog, an empty plant and a too short text cancel the waiting suggestion search and make a
    running one invalid, so that its answer cannot fill the wrong list.
  - No cache shared between users: SAP decides per user what may be read.
  - A failed `MARA` or `MARC` read stays an error. It must not look like "no materials".
- [x] **M3 Empty plant.** "Plant Materials" without a plant now searches all plants and all material types
  ([line 1103](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js)). Server: scope `PLANT` without a plant is refused
  with 400 and a clear text. Screen: `onSuggestMaterial` and `onValueHelpMaterial` ask for the plant and send no request. Calls without a scope
  stay as they are.
- [x] **M4 Failed search.** The search window (`_loadMaterialVh`) and the suggestions (`_debouncedSuggest`) hide every error behind an empty list.
  Show the message in the window, and for suggestions at the material field, where the next good answer clears it. Opening the dialog
  (`_openAddComponent`), changing the source and choosing a material (`onSelectMaterial`, `onMaterialVhConfirm`) clear it too. The other fields
  that use `_debouncedSuggest` stay as they are.
- [x] **M5 Default.** `materialVhScope` is `PLANT` in `onInit` and `_openAddComponent`, and in the three fallbacks `|| "ORDER"`. In
  [AddComponentDialog.fragment.xml](../app/fiori-app/webapp/modules/pm/maintenance-order/fragment/AddComponentDialog.fragment.xml)
  "Plant Materials" comes first, "Order & BOM" second.
- [x] **M6 Cut list.** When 25 materials are shown, the title of
  [MaterialValueHelpDialog.fragment.xml](../app/fiori-app/webapp/modules/pm/maintenance-order/fragment/MaterialValueHelpDialog.fragment.xml)
  says that these are the first 25 and that the search should be narrowed. Text in both i18n files.
- [x] **M7 Tests (TEST ADDED and TEST UPDATED).**
  - `test/unit/pm/maintenanceOrderMaterialSearch.test.js`, with a simulated `readTable` that applies the `rowCount` it receives. These must fail
    before the fix: without a search text, 300 plant rows of other types stand before the `ZCON` material; by number and by text, 200 other
    `MAKT` matches stand before it; found by number without a `MAKT` row. Also: deletion flag, other type, failed read, scope `PLANT` without
    a plant.
  - `maintenanceOrderDetailController.test.js`: default; for the window and while typing, an empty plant and a failed search; no request below 3
    characters in "Plant Materials", but from 1 in "Order & BOM"; a late answer after a change of the source is dropped; a reopened dialog
    shows no old error.
  - Browser: the dialog opens with "Plant Materials" and sends `scope='PLANT'`.

## Item 1: components only after release

L1 to L5 are one change. With the lock alone, an order with `PREL` but without `REL` would get neither a Release button nor components.

- [x] **L1 One rule on the server.** `getDetail` returns two new fields, built with the existing `_splitStatusCodes`
  ([line 202](../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js)), which compares whole codes:
  - `isReleased`: the status has `REL`;
  - `componentsAllowed`: `isReleased`, and none of `TECO`, `CLSD`, `LKD`, `DLFL`, `DLT`.
  - Both go into `MaintenanceOrderDetail` in [service.cds:106](../srv/pm/maintenance-order/service.cds).
- [x] **L2 Server check.** In `addComponent` of [service.js:88](../srv/pm/maintenance-order/service.js), inside the function given to `addOnce`, so
  that a repeated request is still answered as "already saved". Read the order from SAP, for every user, administrators too. In this order:
  - the read fails with 4xx: the error passes unchanged, as in `orderPlantScope.js:54`, so 401 still opens the SAP password prompt;
  - any other failure, or an empty status: 503 with the wording of `orderPlantScope.js`, "nothing was posted (NOT posted)";
  - completed, closed, locked or flagged for deletion: 409 with that reason;
  - no `REL`: 409, "Release the order first", nothing was posted.
  - The app's own refusals carry no `maintenanceOrder` property and no status 504. `transactionAttempt.js` would record either as "maybe saved"
    and lock the key.
- [x] **L3 Screen.** In the detail view:
  - the Release button uses `isReleased` instead of the text search for `REL`; the conditions for `TECO` and `CLSD` stay;
  - "Add Component" is enabled only if `componentsAllowed === true`, so it stays off until the order is loaded;
  - a visible text in the Components toolbar gives the reason, because a tooltip on a disabled button does not reach keyboard and touch users:
    "Release the order first" if the order is loaded, not released and has no blocking code; "The order status could not be read"
    if the status is empty; for a locked or flagged order, the existing `statusLabel`, which the server builds from whole codes. No text before the
    order is loaded, or for a completed or closed order, whose button is hidden;
  - the header status colour uses the existing `statusState`.
- [x] **L4 List colour.** `formatOrderStatusState` in
  [MaintenanceOrders.controller.js:488](../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrders.controller.js) compares
  `REL` as a whole word.
- [x] **L5 Tests (TEST ADDED and TEST UPDATED).**
  - Adapter: `REL`, `CRTD MANC PREL`, `CRTD`, `TECO` alone, `CLSD` alone, `REL` with `TECO`, `CLSD`, `LKD` or `DLFL`, empty status.
  - `maintenanceOrderServiceHandlers.test.js`: each refusal sends nothing to SAP, also for an administrator; 401 as administrator and 404 pass
    unchanged; a failed read and an order with an empty status give 503; a completed order is not told to release.
    The simulated order that all cases share (line 18) gets a released status and the new fields; without them the existing valid component
    would get 503.
  - `test/integration/duplicateProtectionWmPm.test.js`: a `getDetail` stub that returns a released order in the `beforeEach`, because the file has no
    simulated order and the check would otherwise call SAP. New: after a refusal the same key works once the order is released; a repeat after
    a success is still "already saved". The simulated order in `maintenanceOrderService.test.js` needs the new fields.
  - `test/unit/frontend/detailPageNotLoaded.test.js`: still passes, and shows no release text for an order that is not loaded.
  - `maintenanceOrdersController.test.js`: `CRTD MANC PREL` is not shown as released.
  - Browser: a created order has "Add Component" off with the text; after Release it works without a reload; an order with `PREL` shows the
    Release button; a completed order shows no release text; an
    order with an empty status says that the status could not be read. The existing component cases, which use a `CRTD` order, start from a released one.

## Fixes from the diff review (2026-12-29, 3 findings, all accepted)

- [x] **F1 Language.** The status codes are texts in the SAP logon language, and only the RFC reads asked for English. Every read of
  `SystemStatusText` in `MaintenanceOrderAdapter.js` (list, status scan, detail, read-back after create) sends `sap-language=EN`, each with a test.
  The measurement script sends it too.
- [x] **F2 Reason text.** It uses the button's own conditions for `TECO` and `CLSD`, so an order with `TECO DLFL` shows no reason. Browser case added.
- [x] **F3 Header colour.** The browser cases for `PREL`, a locked order and an empty status check the colour.

## Fixes from the second diff review (2026-12-29, 6 findings, all accepted)

- [x] **G1 SAP reads.** `_searchPlantMaterials` reads one table after the other inside `RfcClient.withSharedConnection`; the first failure stops it.
- [x] **G2 Chosen material.** `onSelectMaterial` drops the running search.
- [x] **G3 Plant.** Every change of the plant, typed ones too, drops the running search.
- [x] **G4 Empty field.** Emptying the material field drops the running search and the message (seen in the browser before the fix).
- [x] **G5 Tests** for the branches that had none, with a browser case for a failing search.
- [x] **G6 Coverage matrix:** only the cases of the order page are counted.

## Records and full run

- [x] **R1** `WORKSTATUS.md`: one entry per item, plus one for this plan. Correct the line that says BC-41 and BC-42 are not committed: they are in
  `e1eb74ac`, which is in `main` (PR #150). Whether that release runs on the server is not checked.
- [x] **R2** `docs/e2e-coverage-matrix.md`: the row that names Partners, and the new browser cases.
- [x] **R3** Full run: `npm run test:coverage`, `npm run test:e2e:sap-free`, `npm run test:a11y`, `npm run lint`, `npm --prefix app/fiori-app run lint`,
  `npm run scan:secrets`, `git diff --check`. Unit-only line coverage stays above 98%.

Before the code: read `skills/sap-ui5`, `skills/sap-cap`, `skills/sap-s4hana-integration`, `skills/sap-s4hana-api-discovery`,
`skills/sap-test-validation` and `docs/architecture/STANDARD.md`, as `AGENTS.md` demands.

## Assumptions and open checks

- Verified by M1 on 2026-12-29 for plant 1110: size and read time of the lists; no live order has `PREL` without `REL`; the longest status line has
  39 characters, below the 40 of the field.
- `[⚠️ UNVERIFIED]` Whether normal maintenance users may read `MARC` and `MARA` in SAP (open since 2026-12-25). Without the right the new default
  shows an error for them. Check with M1, with such a user if one is available.
- `[⚠️ UNVERIFIED]` That SAP translates `SystemStatusText` per user and follows `sap-language=EN`. M1 sends the parameter; the full check is
  READ-ONLY, with an SAP user whose logon language is not English.
- `[⏳ ACK]` No component is added in real SAP. The proof is a live test on one released order, after the deployment, with the owner's written
  "go" that names environment and order. Until then item 1 is at most PARTIAL.
- The order could change in SAP between the status check and the save. SAP then decides, and its refusal is shown as today.

## Contested finding

- **"The status colours of L3 and L4 are outside the request."** Kept: the owner's plan of 2026-12-29 names the header and the list colour. Known: L4
  has no visible effect today, because the server always sends `statusState` and the formatter is only the fallback.

## Not in this checklist

- **External service operation:** waits for the exact error text, control key, order number and plant.
- **Gate pass (301):** a new SAP write with open questions, among them how a reservation is linked to the order. It gets its own design.
- **Fixed lists** of control keys, units and item categories: known, `WORKSTATUS.md`, Next Steps, group 6.
- **Database:** no change. **Rollback:** revert the commit of the item.
- **Commit, push, pull request, deployment:** each needs its own approval.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
