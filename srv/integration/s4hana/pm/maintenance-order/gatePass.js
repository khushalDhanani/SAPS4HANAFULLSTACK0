'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-gate-pass');
const { todayYMD } = require('../../../../common/dateUtils');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');
const { translateBapiErrors } = require('../bapiErrorTranslator');
const { safeRollback } = require('../bapiRollback');

// Owner's decisions (2026-12-29): parts go to the fabrication plant 1520. The order names only the plant that uses a part,
// so the user names one sending plant for the request; the other values are proposals too.
const RECEIVING_PLANT = '1520';
const PROPOSAL = { sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01' };
const MOVEMENT_TYPE = '301';

const text = (value) => String(value ?? '').trim();
const withoutZeros = (value) => (/^\d+$/.test(text(value)) ? text(value).replace(/^0+/, '') : text(value));
const refuse = (status, message, more = {}) => Object.assign(new Error(message), { status, $sanitize: false, ...more });
/** The only link between the order and its reservation: 301 reservations in SAP carry no order number. */
const itemText = (orderNo) => `PM order ${orderNo}`;

function orderNumber(value) {
    const orderNo = withoutZeros(value).toUpperCase();
    if (!/^[A-Z0-9]{1,12}$/.test(orderNo)) throw refuse(400, 'Maintenance Order number is required.');
    return orderNo;
}

/** Number of the reservation this order already has and that is neither deleted nor finished, or ''. */
async function openReservation(rfc, orderNo) {
    const rows = await rfc.readTable('RESB', ['RSNUM'], [
        `BWART = '${MOVEMENT_TYPE}' AND UMWRK = '${RECEIVING_PLANT}'`,
        `AND SGTXT = '${itemText(orderNo)}'`,
        "AND XLOEK = ' ' AND KZEAR = ' '"
    ]);
    return withoutZeros(rows.map((r) => text(r.RSNUM)).sort().at(-1));
}

function toItem(row, names) {
    const quantity = Number((Number(row.BDMNG) - Number(row.ENMNG)).toFixed(3));
    if (!Number.isFinite(quantity)) throw refuse(502, `SAP returned an unreadable quantity for component ${text(row.RSPOS)}.`);
    const plant = text(row.WERKS);
    const material = withoutZeros(row.MATNR);
    let reason = '';
    // SHKZG 'H' = goods issue; a by-product comes back into stock and is not sent.
    if (!material || text(row.POSTP) !== 'L' || text(row.SHKZG) !== 'H') reason = 'CATEGORY';
    else if (plant !== RECEIVING_PLANT) reason = 'PLANT';
    else if (text(row.KZEAR) || quantity <= 0) reason = 'DONE';
    return {
        item: text(row.RSPOS), material, description: names.get(material) || '', quantity: Math.max(quantity, 0), unit: text(row.MEINS),
        plant, storageLocation: text(row.LGORT), reason
    };
}

/**
 * READ-ONLY: all components of the order with their open quantity, and why one cannot be sent (reason PLANT, CATEGORY, DONE).
 * Quantity and unit come from RESB, because OData shows some units under another code (LE as AU).
 * @param {object} order - from getDetail
 */
async function readGatePass(rfc, order) {
    const orderNo = orderNumber(order.maintenanceOrder);
    const names = new Map((order.components || []).map((c) => [withoutZeros(c.product), c.description]));
    const rows = await rfc.readTable('RESB',
        ['RSPOS', 'MATNR', 'WERKS', 'LGORT', 'BDMNG', 'ENMNG', 'MEINS', 'POSTP', 'SHKZG', 'KZEAR', 'XLOEK'],
        [`AUFNR = '${/^\d+$/.test(orderNo) ? orderNo.padStart(12, '0') : orderNo}'`]);
    return {
        reservation: await openReservation(rfc, orderNo),
        receivingPlant: RECEIVING_PLANT,
        ...PROPOSAL,
        items: rows
            .filter((r) => !text(r.XLOEK))
            .map((r) => toItem(r, names))
            .sort((a, b) => (parseInt(a.item, 10) || 0) - (parseInt(b.item, 10) || 0) || a.item.localeCompare(b.item))
    };
}

/**
 * Creates one 301 reservation for the chosen components: BAPI_RESERVATION_CREATE1, commit, read-back.
 * shortcut: two users who send in the same second can both pass the check for an open request; add a lock if that happens.
 * @param {object} request - from readGatePass, read in the same request
 * @param {{sendingPlant: string, sendingStorageLocation?: string, storageLocation: string, items: string[]}} input - items = item numbers
 */
async function createGatePass(rfc, maintenanceOrder, request, input) {
    const orderNo = orderNumber(maintenanceOrder);
    const [sendingPlant, sendingLocation, location] = [input.sendingPlant, input.sendingStorageLocation, input.storageLocation].map((v) => text(v).toUpperCase());
    const code = /^[A-Z0-9_-]{1,4}$/;
    if (!code.test(sendingPlant) || sendingPlant === RECEIVING_PLANT) throw refuse(400, `A sending plant other than ${RECEIVING_PLANT} is required.`);
    if (sendingLocation && !code.test(sendingLocation)) throw refuse(400, 'The sending storage location is not valid.');
    if (!code.test(location)) throw refuse(400, `A receiving storage location in plant ${RECEIVING_PLANT} is required.`);
    if (request.reservation) {
        throw refuse(409, `Maintenance order ${orderNo} already has the open gate pass reservation ${request.reservation}. Nothing was posted.`);
    }
    const chosen = new Set((Array.isArray(input.items) ? input.items : []).map(text).filter(Boolean));
    if (!chosen.size) throw refuse(400, 'Choose at least one component. Nothing was posted.');
    const items = request.items.filter((i) => !i.reason && chosen.has(i.item));
    if (items.length !== chosen.size) {
        throw refuse(409, `The components of maintenance order ${orderNo} have changed in SAP. Open the request again. Nothing was posted.`);
    }

    const today = todayYMD().replace(/-/g, '');
    const payload = {
        RESERVATIONHEADER: { RES_DATE: today, MOVE_TYPE: MOVEMENT_TYPE, MOVE_PLANT: RECEIVING_PLANT, MOVE_STLOC: location },
        RESERVATIONITEMS: items.map((i) => {
            const material = /^\d+$/.test(i.material) ? i.material.padStart(18, '0') : i.material;
            return {
                [material.length > 18 ? 'MATERIAL_LONG' : 'MATERIAL']: material,
                PLANT: sendingPlant,
                ...(sendingLocation ? { STGE_LOC: sendingLocation } : {}),
                ENTRY_QNT: i.quantity,
                ENTRY_UOM: i.unit,
                REQ_DATE: today,
                ITEM_TEXT: itemText(orderNo),
                MOVEMENT: 'X'
            };
        }),
        PROFITABILITYSEGMENT: []
    };

    // Kept outside the session: a timeout during the commit must still name the reservation SAP may have saved.
    let reservation = '';
    let missingNumber = false;
    await rfc.session(async (call) => {
        const res = await call('BAPI_RESERVATION_CREATE1', payload);
        const ret = classifyBapiReturn(res?.RETURN);
        const number = withoutZeros(res?.RESERVATION);
        if (ret.hasFailure || !number) {
            await safeRollback(call, LOG);
            if (!ret.hasFailure) {
                missingNumber = true;
                throw refuse(502, 'BAPI_RESERVATION_CREATE1 returned no reservation number; nothing was saved.');
            }
            const userMessage = translateBapiErrors(ret, {
                fallback: 'SAP rejected the reservation (BAPI_RESERVATION_CREATE1).',
                log: LOG,
                context: `requestGatePass (${orderNo})`
            });
            throw refuse(400, userMessage, { code: 'SAP_BAPI_ERROR', sapMessages: ret.all });
        }
        reservation = number;
        const commit = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
        if (classifyBapiReturn(commit?.RETURN).hasFailure) throw new Error('BAPI_TRANSACTION_COMMIT failed.');
    }, { timeoutMs: Math.max(rfc.timeoutMs || 0, 90000) }).catch(async (cause) => {
        if (missingNumber) {
            const existing = await openReservation(rfc, orderNo).catch(() => '');
            if (existing) {
                throw refuse(502, `SAP did not return a reservation number, but open reservation ${existing} exists for order ${orderNo}. Check it in SAP before trying again.`,
                    { code: 'SAP_READBACK_UNCONFIRMED', documentNumber: existing, cause });
            }
            throw cause;
        }
        if (!reservation) throw cause;
        throw refuse(504, `SAP created reservation ${reservation}, but the commit got no answer, so it is NOT confirmed. Check it in SAP before trying again.`,
            { code: 'SAP_WRITE_NOT_CONFIRMED', documentNumber: reservation, cause });
    });

    let cause;
    const found = await openReservation(rfc, orderNo).catch((err) => { cause = err; return ''; });
    if (found !== reservation) {
        throw refuse(502, `SAP saved reservation ${reservation}, but it could not be read back. Check it in SAP before trying again.`,
            { code: 'SAP_READBACK_UNCONFIRMED', documentNumber: reservation, cause });
    }
    return { reservation };
}

module.exports = { readGatePass, createGatePass };
