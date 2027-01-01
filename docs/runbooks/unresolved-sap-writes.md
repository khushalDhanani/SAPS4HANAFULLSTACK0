# Unresolved SAP write attempts (`UNCERTAIN` / `PENDING`)

Applies to the production server. Decision of the repository owner (2026-12-18): these rows are resolved **by hand only**. Nothing in the app resolves or resubmits them automatically, and an automatic search in SAP is deferred.

**What the rows are.** Every create of a purchase order (`MM_PO_CREATE`), sales order (`SD_SO_CREATE`), outbound delivery (`LE_DLV_CREATE`), delivery without reference (`LE_DLV_NOREF_CREATE`), customer return (`SD_RET_CREATE`), billing document (`SD_BIL_CREATE`), sales inquiry (`SD_INQ_CREATE`), handling unit (`WM_HU_CREATE`), packing instruction (`WM_PI_CREATE`) or maintenance order (`PM_ORD_CREATE`), every gate pass request of a maintenance order (`PM_ORD_GATE_PASS`), every approval of a purchase requisition (`PM_ORD_APPROVE_REQUISITION`, check it in `ME54N`), every drawing upload (`PM_DRW_UPLOAD`), and every operation or component added to a maintenance order (`PM_ORD_ADD_OPERATION`, `PM_ORD_ADD_COMPONENT`) and every pack or unpack of a handling unit (`WM_HU_PACK`, `WM_HU_UNPACK`), that carries an `Idempotency-Key` gets one `TransactionAttempt` row (`db/tx/transaction-attempt.cds`).
- `UNCERTAIN`: the request reached SAP, but the app does not know whether SAP saved the document (lost answer, timeout, or failed read-back). Usually `documentNumber` is empty.
- `PENDING`: the app died during the write. The row blocks its key.
- Both stay until a person resolves them. Retention never deletes them.

**Who may run it.** Only someone with shell access to the server, and only with the owner's written approval for each `--resolve` (a database write). Listing is read-only and needs no approval.

## Step 1 — List (READ-ONLY)

```bash
# All unresolved rows, oldest first (default limit 100)
docker exec "$(/opt/sap/tools/docker/stack.sh container)" node tools/reconcile-tx-attempts.js
# Only UNCERTAIN purchase orders, at most 20
docker exec "$(/opt/sap/tools/docker/stack.sh container)" node tools/reconcile-tx-attempts.js --flow MM_PO_CREATE --status UNCERTAIN --limit 20
```

Filters: `--flow` (one of the flows above), `--status` (`UNCERTAIN` or `PENDING` only), `--limit` (whole number of 1 or more). An unknown or incomplete argument stops the tool with exit code 1 and changes nothing. Each row shows `idempotencyKey`, `flow`, `userId`, `status`, `documentNumber`, `errorCode`, `createdAt` and `updatedAt`.

## Step 2 — Check the document in SAP (by hand)

For the four flows that add to an existing object (`PM_ORD_ADD_OPERATION`, `PM_ORD_ADD_COMPONENT`, `WM_HU_PACK`, `WM_HU_UNPACK`), `documentNumber` is the order or handling unit. It exists in any case, so it proves nothing: check whether the operation, the component or the packed item is there.

For each row, decide from SAP itself whether the document exists:
- `documentNumber` set: display that document in SAP.
- `PM_ORD_GATE_PASS`: `documentNumber` is the reservation. When it is empty, look for a reservation with movement type 301 to plant `1520` whose item text is `PM order <order number>`.
- `documentNumber` empty: search SAP for a document of that type created by `userId` around `createdAt`, and compare it with what the user entered.

Display transactions: maintenance order `IW33` (`srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter.js`), sales order `VA03` (`docs/incoterms-create-post-alias-runbook.md`), outbound delivery `VL03N` (**Not verified**), drawing document `CV03N` (same file as `IW33`; check that the document has its original file), purchase order, customer return, billing document, sales inquiry, handling unit and packing instruction **Not verified**. Ask the SAP team when unsure.

Record the evidence in the incident ticket before Step 3: row key, flow, what was searched, the result, the SAP document number if found, who checked, and when.

## Step 3 — Resolve (MANUAL PRODUCTION DATABASE WRITE)

Run only after Step 2 and the owner's written approval for this key.

```bash
# Found in SAP: --doc is required
docker exec "$(/opt/sap/tools/docker/stack.sh container)" node tools/reconcile-tx-attempts.js --resolve <KEY> --status RECONCILED_FOUND --doc <SAP_DOC_NO>
# Not in SAP: records errorCode NOT_FOUND_IN_SAP
docker exec "$(/opt/sap/tools/docker/stack.sh container)" node tools/reconcile-tx-attempts.js --resolve <KEY> --status RECONCILED_NOT_FOUND
```

- `CONFIRMED` (needs `--doc`) and `REJECTED` are also accepted.
- The tool changes only the row with that key, and only while it is `UNCERTAIN` or `PENDING`. A final row or an unknown key prints `"updated": false`, exits with code 1 and changes nothing.
- The tool never calls SAP, never creates or repeats a document, and never deletes a row.

**What the write does.** It sets `status`, `errorCode`, `updatedAt` and, when given, `documentNumber`. Effect on a later request with the same key (`claim()` in `srv/common/transactionAttempt.js`):

| Status set | Same key sent again |
|---|---|
| `RECONCILED_FOUND` | Refused (`REQUEST_SETTLED`): the message names the SAP document and says not to send it again. |
| `RECONCILED_NOT_FOUND` | Refused (`REQUEST_SETTLED`): the message says it was not saved in SAP. The user reopens the create form or dialog, which makes a new key (`_newIdempotencyKey` in the PM and SD controllers; `CreatePurchaseOrder.controller.js:68`; `OrdersDueDeliveryCreator.js:50`; `newIdempotencyKey` in `BaseController.js` for the other flows; for billing, loading the delivery status again). For the four flows that add to an existing object, the page makes a new key as soon as it has shown this message (`WriteKeys.js`). |
| `CONFIRMED` | Same body: the stored document number is returned and SAP is not called. The four flows that add to an existing object, and any other body, are refused with `REQUEST_ALREADY_SAVED`. |
| `REJECTED` | The user may send the form again; SAP is called again. Use only when SAP holds **no** document. |

Prefer the two `RECONCILED_*` statuses: they show the row was settled by an operator.

**Audit.** The row keeps no record of who resolved it. The incident ticket from Step 2 is the audit record: add the command, its output and the approval to it.

**Undo.** There is no undo command. If a row was resolved wrongly, take a backup first ("Backups and restore drill" in `docs/deployment/docker.md`), then ask the owner; never edit the database by hand.
