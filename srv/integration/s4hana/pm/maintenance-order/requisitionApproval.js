'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-approval');
const { odataString } = require('../../../../common/filterUtils');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');
const { parseODataV2Date } = require('../../odataDateUtils');
const { resolveSapAuth } = require('../../SapRequestContext');
const { safeRollback } = require('../bapiRollback');

/**
 * Approval of external work (PM02, PM03) with the standard of SAP: SAP makes a purchase requisition for the operation and
 * blocks it by release strategy until it is released. This file reads that state and posts the release; it keeps none itself.
 */
const REQUISITION_ITEMS = '/sap/opu/odata/sap/C_PURREQUISITION_FS_SRV/C_PurRequisitionItemFs';
const ORDER_OPERATIONS = '/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2/MaintenanceOrderOperation';
// SAP calculates PurReqnItemTotalAmount from the four fields after the currency and answers 0 when they are not asked for (live 2026-12-31).
const REQUISITION_FIELDS = 'PurchaseRequisition,PurchaseRequisitionItem,PurchaseRequisitionType,PurReqnReleaseStatus,IsDeleted,PurchasingGroup,CreatedByUser,CreatedByUserFullName,PurReqCreationDate,PurReqnItemTotalAmount,PurReqnItemCurrency,PurchaseRequisitionPrice,PurReqnPriceQuantity,RequestedQuantity,BaseUnit';
const EXTERNAL_KEYS = Object.freeze(['PM02', 'PM03']);
// SAP gives this document type to requisitions of maintenance orders (TCOKT), and their release strategies need it (read READ-ONLY on 2026-12-31).
const APPROVAL_TYPE = 'ZNB';
// Release status of a requisition (domain BANPR, read READ-ONLY on 2026-12-31). 02: active without a release strategy.
const APPROVAL = Object.freeze({ '02': 'NONE', '03': 'PENDING', '04': 'PENDING', '05': 'APPROVED', '08': 'REJECTED' });
const PAGE = 2000;
const CHUNK = 40;
const DAY_MS = 24 * 60 * 60 * 1000;

const text = (value) => String(value ?? '').trim();
const plain = (value) => text(value).replace(/^0+/, '');
const itemKey = (requisition, item) => `${plain(requisition)}|${Number(item)}`;
const refuse = (status, message, more = {}) => Object.assign(new Error(message), { status, $sanitize: false, ...more });

function requisitionNumber(value) {
    const number = plain(value).toUpperCase();
    if (!/^[A-Z0-9]{1,10}$/.test(number)) throw refuse(400, 'Purchase requisition number is required.');
    return number;
}

const approvalOf = (row) => (row.IsDeleted ? 'DELETED' : APPROVAL[text(row.PurReqnReleaseStatus)] || 'UNKNOWN');

/** All rows of an entity set, page by page. `orderBy` must be unique, or a row could be missed between two pages. */
async function readAll(client, url, orderBy) {
    const rows = [];
    for (;;) {
        const res = await client.get(`${url}&$orderby=${orderBy}&$skip=${rows.length}&$top=${PAGE}&$format=json`);
        const page = res?.data?.d?.results || [];
        rows.push(...page);
        if (page.length < PAGE) return rows;
    }
}

async function readItems(client, requisitions) {
    const numbers = [...new Set(requisitions.map(plain).filter(Boolean))];
    const chunks = [];
    for (let i = 0; i < numbers.length; i += CHUNK) chunks.push(numbers.slice(i, i + CHUNK));
    const pages = await Promise.all(chunks.map((chunk) => {
        const filter = chunk.map((no) => `PurchaseRequisition eq ${odataString(no)}`).join(' or ');
        return readAll(client, `${REQUISITION_ITEMS}?$select=${REQUISITION_FIELDS}&$filter=${encodeURIComponent(filter)}`, 'PurchaseRequisition,PurchaseRequisitionItem');
    }));
    return pages.flat();
}

/** Value of all items, per currency, for example "30,000.00 INR", or '' when SAP gives no readable one. The release covers the whole requisition, never one item. */
function totalValue(rows) {
    const sums = new Map();
    for (const row of rows) {
        const amount = Number(row.PurReqnItemTotalAmount);
        // An approver must never decide on a wrong value: without one the requisition cannot be approved here.
        if (!Number.isFinite(amount) || (amount === 0 && Number(row.PurchaseRequisitionPrice) * Number(row.RequestedQuantity) > 0)) {
            LOG.warn(`Value of purchase requisition ${plain(row.PurchaseRequisition)} is not readable.`);
            return '';
        }
        const currency = text(row.PurReqnItemCurrency);
        sums.set(currency, (sums.get(currency) || 0) + Math.round(amount * 1000));
    }
    return [...sums].sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, sum]) => `${(sum / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} ${currency}`.trim())
        .join(' + ');
}

/** What an approver decides on: one requisition with all items that are not deleted. */
function toRequisition(rows) {
    const open = rows.filter((row) => !row.IsDeleted);
    const [first] = open.length ? open : rows;
    const statuses = [...new Set(open.map(approvalOf))];
    const createdOn = parseODataV2Date(first.PurReqCreationDate) || '';
    return {
        purchaseRequisition: plain(first.PurchaseRequisition),
        approvalStatus: open.length ? (statuses.length === 1 ? statuses[0] : 'UNKNOWN') : 'DELETED',
        itemCount: open.length,
        totalValue: totalValue(open),
        purchasingGroup: text(first.PurchasingGroup),
        // One creator per item is possible: every one of them counts for "not your own requisition".
        creators: [...new Set(open.map((row) => text(row.CreatedByUser)))],
        createdByName: text(first.CreatedByUserFullName) || text(first.CreatedByUser),
        createdOn,
        waitingDays: createdOn ? Math.max(0, Math.floor((Date.now() - Date.parse(createdOn)) / DAY_MS)) : null
    };
}

/** READ-ONLY: sets approvalStatus on operations and components with a requisition, and its document type on external operations. The order opens also when this read fails. */
async function addApprovalStatus(client, order) {
    const lines = [...order.operations, ...order.components].filter((line) => line.purchaseRequisition);
    if (!lines.length) return order;
    let items = new Map();
    try {
        const rows = await readItems(client, lines.map((line) => line.purchaseRequisition));
        items = new Map(rows.map((row) => [itemKey(row.PurchaseRequisition, row.PurchaseRequisitionItem), row]));
    } catch (err) {
        LOG.warn(`Approval status of order ${order.maintenanceOrder} not read: ${err?.message || err}`);
    }
    lines.forEach((line) => {
        const row = items.get(itemKey(line.purchaseRequisition, line.purchaseRequisitionItem));
        line.approvalStatus = row ? approvalOf(row) : 'UNKNOWN';
        if (!EXTERNAL_KEYS.includes(line.controlKey)) return;
        line.requisitionType = text(row?.PurchaseRequisitionType);
        line.requisitionTypeWrong = Boolean(line.requisitionType) && line.requisitionType !== APPROVAL_TYPE && !row.IsDeleted;
    });
    return order;
}

/** READ-ONLY: external operations whose requisition waits for a release, the longest waiting first. */
async function listPending(client) {
    const waiting = Object.keys(APPROVAL).filter((code) => APPROVAL[code] === 'PENDING').map((code) => `PurReqnReleaseStatus eq '${code}'`).join(' or ');
    const [operations, open] = await Promise.all([
        readAll(client, `${ORDER_OPERATIONS}?$select=MaintenanceOrder,MaintenanceOrderOperation,MaintenanceOrderSubOperation,OperationControlKey,OperationDescription,Plant,PurchaseRequisition&$filter=${encodeURIComponent("PurchaseRequisition ne ''")}`,
            'MaintenanceOrder,MaintenanceOrderOperation,MaintenanceOrderSubOperation'),
        // All of purchasing, so only the numbers: the value of every one takes SAP 13 s (live 2026-12-31).
        readAll(client, `${REQUISITION_ITEMS}?$select=PurchaseRequisition,PurchaseRequisitionItem&$filter=${encodeURIComponent(`(${waiting}) and IsDeleted eq false`)}`, 'PurchaseRequisition,PurchaseRequisitionItem')
    ]);
    const waitingNumbers = new Set(open.map((row) => plain(row.PurchaseRequisition)));
    const external = operations.filter((op) => EXTERNAL_KEYS.includes(text(op.OperationControlKey)) && waitingNumbers.has(plain(op.PurchaseRequisition)));
    const byRequisition = new Map();
    (await readItems(client, external.map((op) => op.PurchaseRequisition))).forEach((row) => {
        const number = plain(row.PurchaseRequisition);
        byRequisition.set(number, [...(byRequisition.get(number) || []), row]);
    });
    return external
        .filter((op) => byRequisition.has(plain(op.PurchaseRequisition)))
        .map((op) => ({
            maintenanceOrder: plain(op.MaintenanceOrder),
            operation: text(op.MaintenanceOrderOperation),
            description: text(op.OperationDescription),
            plant: text(op.Plant),
            ...toRequisition(byRequisition.get(plain(op.PurchaseRequisition)))
        }))
        .filter((row) => row.approvalStatus === 'PENDING')
        .sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.purchaseRequisition.localeCompare(b.purchaseRequisition));
}

/** READ-ONLY: one requisition as it is in SAP now. */
async function readRequisition(client, purchaseRequisition) {
    const number = requisitionNumber(purchaseRequisition);
    const rows = await readItems(client, [number]);
    if (!rows.length) throw refuse(404, `Purchase requisition ${number} was not found in SAP, or you may not display it.`);
    return toRequisition(rows);
}

const releaseCodes = (rows) => new Set((rows || []).flatMap((row) => Object.keys(row).filter((key) => /^REL_CODE\d$/.test(key)).map((key) => text(row[key]))).filter(Boolean));

/**
 * Releases the whole requisition as the signed-in user, so SAP checks that user's release right (M_EINK_FRG).
 * BAPI_REQUISITION_RELEASE_GEN without its own commit, commit, read-back. Success only when SAP shows it as released.
 */
async function approve(client, rfc, purchaseRequisition) {
    const number = requisitionNumber(purchaseRequisition);
    const NUMBER = /^\d+$/.test(number) ? number.padStart(10, '0') : number;
    const messages = (ret) => ret.errors.map((e) => e.message).filter(Boolean).join('; ');
    let released = false;
    await rfc.session(async (call) => {
        const info = await call('BAPI_REQUISITION_GETRELINFO', { NUMBER });
        const read = classifyBapiReturn(info?.RETURN);
        if (read.hasFailure) throw refuse(400, messages(read) || `SAP did not return the release data of requisition ${number}.`, { code: 'SAP_BAPI_ERROR' });
        const posted = releaseCodes(info?.RELEASE_ALREADY_POSTED);
        const open = [...releaseCodes(info?.RELEASE_FINAL)].filter((code) => !posted.has(code));
        // Every strategy for maintenance has one step today. With more, the app cannot know which one is the user's.
        if (open.length !== 1) {
            throw refuse(409, `Requisition ${number} has ${open.length} open release steps in SAP, and this app can post exactly one. Nothing was posted. Use transaction ME54N.`);
        }
        const res = await call('BAPI_REQUISITION_RELEASE_GEN', { NUMBER, REL_CODE: open[0], NO_COMMIT_WORK: 'X' });
        const ret = classifyBapiReturn(res?.RETURN);
        if (ret.hasFailure) {
            await safeRollback(call, LOG);
            throw refuse(400, messages(ret) || `SAP refused the approval of requisition ${number}.`, { code: 'SAP_BAPI_ERROR', sapMessages: ret.all });
        }
        released = true;
        const commit = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
        if (classifyBapiReturn(commit?.RETURN).hasFailure) throw new Error('BAPI_TRANSACTION_COMMIT failed.');
    }).catch((cause) => {
        if (!released) throw cause;
        throw refuse(504, `SAP did not confirm the approval of requisition ${number}, so it is NOT confirmed. Check it in SAP before trying again.`,
            { code: 'SAP_WRITE_NOT_CONFIRMED', documentNumber: number, cause });
    });

    let cause;
    const now = await readRequisition(client, number).catch((err) => { cause = err; return null; });
    if (now?.approvalStatus !== 'APPROVED') {
        throw refuse(502, `SAP accepted the approval of requisition ${number}, but does not show it as approved. Check it in SAP before trying again.`,
            { code: 'SAP_READBACK_UNCONFIRMED', documentNumber: number, cause });
    }
    return { purchaseRequisition: number, approvalStatus: now.approvalStatus };
}

/** SAP user whose rights the calls of this request use, or '' outside a signed-in request. */
const currentSapUser = () => text(resolveSapAuth().username);

module.exports = { EXTERNAL_KEYS, addApprovalStatus, listPending, readRequisition, approve, currentSapUser };
