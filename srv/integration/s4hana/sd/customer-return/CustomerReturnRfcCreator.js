'use strict';

const LOG = require('../../../../common/logger')('customer-return-rfc');
const { RfcClient } = require('../../RfcClient');
const { sapKey } = require('../../sapKey');
const { failure, clean, sapDate, partnerNumber, materialNumber, documentNumber, todaySap, runCreateBapi } = require('../salesDocBapi');
const { priceFromReference, PRICE_CONDITION } = require('./customerReturnPrice');

/**
 * Creates a customer return through the remote-enabled BAPI_CUSTOMERRETURN_CREATE.
 * LORD_ODATA_ORDER_SRV (the app's current route) has no field for the order reason, the reference document or the
 * storage location, so a return created through it lacks them (SAP requires the order reason for ZRET). This BAPI
 * carries them: header ORD_REASON / REF_DOC / REFDOC_CAT, item PLANT / STORE_LOC / REF_DOC / REF_DOC_IT / REF_DOC_CA.
 *
 * Live returns 4500185 and 4500186 (2026-10-29) stored all of these, but no price. The price now goes in RETURN_CONDITIONS_IN
 * (BAPICOND, field names read from DD03L on 2026-12-25): NOT yet proven by a live create. LOGIC_SWITCH-PRICING is not sent:
 * with 'G' SAP left out most price rows (4500186), without it the rows match a complete return (4500185 against 4500179).
 */

const BAPI = 'BAPI_CUSTOMERRETURN_CREATE';
const isBlankKey = (v) => /^0*$/.test(clean(v)); // the UI sends item reference '0' / '000000' when there is none

/** Header fields -> [BAPI field, value]; blank values are not sent and get no update flag. */
function headerFields(p, salesArea, returnType) {
    return [
        ['DOC_TYPE', returnType],
        ['SALES_ORG', clean(salesArea.salesOrganization)],
        ['DISTR_CHAN', clean(salesArea.distributionChannel)],
        ['DIVISION', clean(salesArea.division)],
        ['ORD_REASON', clean(p.ReturnsOrderReason)],
        ['REF_DOC', documentNumber(p.ReferenceSDDocument)],
        ['REFDOC_CAT', clean(p.ReferenceSDDocumentCategory)],
        ['PURCH_NO_C', clean(p.PurchaseOrderByCustomer)],
        ['DOC_DATE', sapDate(p.CustomerReturnDate, 'CustomerReturnDate')]
    ].filter(([, v]) => v !== '');
}

/**
 * @param {object} payload the createCustomerReturn payload (CAP action data, with CustomerReturnType resolved)
 * @param {{ salesOrganization, distributionChannel, division }} salesArea the sales area resolved for the sold-to party
 * @param {(object|null)[]} [prices] one price per item from priceFromReference; null = no reference, so no price
 */
function buildInput(payload, salesArea, prices = []) {
    if (!payload || typeof payload !== 'object') throw failure('Customer return data is required for the return BAPI', 400);
    if (!clean(payload.SoldToParty)) throw failure('SoldToParty is required for the return BAPI (partner role AG)', 400);
    if (!clean(payload.ReturnsOrderReason)) throw failure('ReturnsOrderReason is required for the return BAPI (SAP: order reason is mandatory for ZRET)', 400);
    const returnType = clean(payload.CustomerReturnType);
    if (!returnType) throw failure('CustomerReturnType is required for the return BAPI', 400);
    const items = Array.isArray(payload.Items) ? payload.Items.filter((it) => it && clean(it.Material)) : [];
    if (items.length === 0) throw failure('At least one item with a Material is required for the return BAPI', 400);
    if (!salesArea || !clean(salesArea.salesOrganization)) throw failure('The sales area is required for the return BAPI', 400);

    const fields = headerFields(payload, salesArea, returnType);
    const docDate = sapDate(payload.CustomerReturnDate, 'CustomerReturnDate') || todaySap();
    const headerRef = documentNumber(payload.ReferenceSDDocument);
    const headerCat = clean(payload.ReferenceSDDocumentCategory);

    const itemsIn = [];
    const itemsInx = [];
    const schedules = [];
    const conditions = [];
    items.forEach((it, i) => {
        const itm = String((i + 1) * 10).padStart(6, '0');
        const qty = Number(it.OrderQuantity);
        if (!(qty > 0)) throw failure(`OrderQuantity must be greater than 0 for item ${itm}`, 400);
        const unit = clean(it.OrderQuantityUnit).toUpperCase();
        if (!unit) throw failure(`OrderQuantityUnit is required for item ${itm}`, 400);
        const plant = clean(it.ProductionPlant || it.Plant).toUpperCase();
        if (!plant) throw failure(`Plant is required for item ${itm}`, 400);
        // An item reason that differs from the header reason has no verified BAPI field: refuse instead of dropping it
        if (clean(it.ReturnReason) && clean(it.ReturnReason) !== clean(payload.ReturnsOrderReason)) {
            throw failure(`Item ${itm}: a return reason that differs from the header reason cannot be sent by the return BAPI route yet; nothing was created`, 400);
        }
        const row = { ITM_NUMBER: itm, MATERIAL_LONG: materialNumber(it.Material), PLANT: plant, SALES_UNIT: unit };
        if (clean(it.StorageLocation)) row.STORE_LOC = clean(it.StorageLocation).toUpperCase();
        const refDoc = documentNumber(it.ReferenceSDDocument) || headerRef;
        if (refDoc) {
            row.REF_DOC = refDoc;
            if (!isBlankKey(it.ReferenceSDDocumentItem)) row.REF_DOC_IT = clean(it.ReferenceSDDocumentItem).padStart(6, '0');
            const category = clean(it.ReferenceSDDocumentCategory) || headerCat;
            if (category) row.REF_DOC_CA = category;
        }
        itemsIn.push(row);
        const flags = { ITM_NUMBER: itm, UPDATEFLAG: 'I' };
        Object.keys(row).filter((k) => k !== 'ITM_NUMBER').forEach((k) => { flags[k] = 'X'; });
        itemsInx.push(flags);
        // The quantity of an SD item travels in its dated schedule line (VBEP), as on the complete reference documents
        schedules.push({ ITM_NUMBER: itm, SCHED_LINE: '0001', REQ_DATE: docDate, REQ_QTY: qty });
        if (prices[i]) conditions.push({ ITM_NUMBER: itm, ...prices[i] });
    });

    return {
        RETURN_HEADER_IN: Object.fromEntries(fields),
        RETURN_HEADER_INX: { UPDATEFLAG: 'I', ...Object.fromEntries(fields.map(([k]) => [k, 'X'])) },
        RETURN_PARTNERS: [{ PARTN_ROLE: 'AG', PARTN_NUMB: partnerNumber(payload.SoldToParty) }],
        RETURN_ITEMS_IN: itemsIn,
        RETURN_ITEMS_INX: itemsInx,
        RETURN_SCHEDULES_IN: schedules,
        RETURN_SCHEDULES_INX: schedules.map((s) => ({ ITM_NUMBER: s.ITM_NUMBER, SCHED_LINE: s.SCHED_LINE, UPDATEFLAG: 'I', REQ_DATE: 'X', REQ_QTY: 'X' })),
        ...(conditions.length ? { RETURN_CONDITIONS_IN: conditions } : {})
    };
}

class CustomerReturnRfcCreator {
    constructor(options = {}) {
        this.rfc = options.rfc || new RfcClient();
    }

    /** @returns {Promise<{ CustomerReturn?: string, testRun: boolean, messages: object[], prices?: (object|null)[], otherPriceParts?: boolean }>} testRun = BAPI simulation, never committed */
    async create(payload, salesArea, { testRun = false } = {}) {
        const { payload: priced, prices, otherPriceParts } = await priceFromReference(this.rfc, payload);
        const input = buildInput(priced, salesArea, prices);
        const out = await runCreateBapi(this.rfc, BAPI, input, {
            testRun, log: LOG, labels: { noun: 'customer return', partialName: 'PartialCustomerReturnError', keyProp: 'CustomerReturn' }
        });
        return out.testRun ? out : { CustomerReturn: out.documentNumber, testRun: false, messages: out.messages, prices, otherPriceParts };
    }

    /** What SAP stored for the document (VBAK header, VBAP items, price rows), for the caller's persistence check. */
    async readBack(docNo) {
        const raw = clean(docNo);
        const vbeln = sapKey(/^\d+$/.test(raw) ? raw.padStart(10, '0') : raw, 'vbeln', 'Document number');
        const [head] = await this.rfc.readTable('VBAK', ['VBELN', 'AUART', 'AUGRU', 'KUNNR', 'VGBEL', 'KNUMV'], [`VBELN = '${vbeln}'`], 1);
        if (!head) return null;
        const items = await this.rfc.readTable('VBAP', ['POSNR', 'MATNR', 'KWMENG', 'VRKME', 'WERKS', 'LGORT', 'VGBEL', 'VGPOS'], [`VBELN = '${vbeln}'`]);
        const prices = head.KNUMV
            ? await this.rfc.readTable('PRCD_ELEMENTS', ['KPOSN', 'KSCHL', 'KBETR', 'WAERS', 'KPEIN', 'KMEIN', 'KINAK'],
                [`KNUMV = '${sapKey(head.KNUMV, 'vbeln', 'Condition number')}' AND KSCHL = '${PRICE_CONDITION}'`])
            : [];
        return { header: head, items, prices };
    }
}

module.exports = { CustomerReturnRfcCreator, buildInput, BAPI };
