'use strict';

const { sapKey } = require('../../sapKey');
const { failure, clean, partnerNumber, materialNumber, documentNumber } = require('../salesDocBapi');

/**
 * The sales price of a return, read from the document it refers to. BAPI_CUSTOMERRETURN_CREATE does not copy it, and SAP
 * cannot determine it: ZPR1 is entered by hand and has no condition record (READ-ONLY check, WORKSTATUS.md 2026-12-25).
 */
const PRICE_CONDITION = 'ZPR1';
const FREIGHT_CONDITION = 'ZFRT';

const SOURCES = Object.freeze({
    M: { header: 'VBRK', item: 'VBRP', customer: 'KUNAG', quantity: 'FKIMG' },
    C: { header: 'VBAK', item: 'VBAP', customer: 'KUNNR', quantity: 'KWMENG' }
});

/** The document as an invoice or a sales order, the stated kind first; null when SAP has neither. */
async function findReference(rfc, number, category) {
    const vbeln = sapKey(documentNumber(number), 'vbeln', 'Reference document');
    for (const key of category === 'C' ? ['C', 'M'] : ['M', 'C']) {
        const source = SOURCES[key];
        const [head] = await rfc.readTable(source.header, ['VBELN', source.customer, 'VBTYP', 'KNUMV'], [`VBELN = '${vbeln}'`], 1) || [];
        if (head && head.VBTYP === key) return { key, source, head, vbeln };
    }
    return null;
}

async function readReference(rfc, number, category, soldTo) {
    const found = await findReference(rfc, number, category);
    if (!found) throw failure(`Reference document ${number} was not found in SAP as an invoice or a sales order; nothing was created`, 400);
    const { key, source, head, vbeln } = found;
    if (head[source.customer] !== partnerNumber(soldTo)) {
        throw failure(`Reference document ${number} belongs to another customer in SAP; nothing was created`, 400);
    }
    const items = await rfc.readTable(source.item, ['POSNR', 'MATNR'], [`VBELN = '${vbeln}'`]) || [];
    const conditions = await rfc.readTable('PRCD_ELEMENTS', ['KPOSN', 'KSCHL', 'KBETR', 'WAERS', 'KPEIN', 'KMEIN', 'KHERK', 'KSTAT', 'KINAK'],
        [`KNUMV = '${sapKey(head.KNUMV, 'vbeln', 'Condition number')}' AND KAPPL = 'V'`]) || [];
    return { category: key, items, conditions: conditions.filter((c) => !c.KSTAT && !c.KINAK && Number(c.KBETR)) };
}

/**
 * The lines of an invoice or sales order that can become items of a return: those with a material and a quantity.
 * The storage location is left out: where returned goods go is the user's decision.
 * shortcut: the unit is SAP's internal code, the same as the displayed one for the units in use (KG, NOS); convert it
 * with T006A when documents use a unit whose two codes differ.
 */
async function readReferenceItems(rfc, number, category) {
    if (!clean(number)) return [];
    const found = await findReference(rfc, clean(number), clean(category));
    if (!found) return [];
    const { source, vbeln } = found;
    const rows = await rfc.readTable(source.item, ['POSNR', 'MATNR', source.quantity, 'VRKME', 'WERKS'], [`VBELN = '${vbeln}'`]) || [];
    return rows.filter((r) => clean(r.MATNR) && Number(r[source.quantity]) > 0).map((r) => ({
        ReferenceSDDocumentItem: r.POSNR,
        Material: clean(r.MATNR).replace(/^0+(?=\d+$)/, ''),
        OrderQuantity: Number(r[source.quantity]),
        OrderQuantityUnit: clean(r.VRKME),
        ProductionPlant: clean(r.WERKS)
    }));
}

/**
 * Finds the referenced line by material: the form only numbers its rows (10, 20, ...), so its item number is not evidence.
 * @returns {Promise<{ payload: object, prices: (object|null)[], otherPriceParts: boolean }>} payload with SAP's document category and
 *   item number; one price per item (null = no reference); otherPriceParts = the referenced lines hold prices that are not copied (freight)
 */
async function priceFromReference(rfc, payload) {
    const read = new Map();
    const referenceOf = async (number) => {
        const key = documentNumber(number);
        if (!read.has(key)) read.set(key, await readReference(rfc, number, clean(payload.ReferenceSDDocumentCategory), payload.SoldToParty));
        return read.get(key);
    };
    const headerRef = clean(payload.ReferenceSDDocument);
    const header = headerRef ? await referenceOf(headerRef) : null;

    const items = [];
    const prices = [];
    let otherPriceParts = false;
    for (const it of payload.Items) {
        const number = clean(it.ReferenceSDDocument) || headerRef;
        if (!number) { items.push(it); prices.push(null); continue; }
        const ref = await referenceOf(number);
        const material = materialNumber(it.Material).toUpperCase();
        const lines = ref.items.filter((line) => line.MATNR === material);
        if (!lines.length) throw failure(`Material ${it.Material} is not in reference document ${number}; nothing was created`, 400);
        const priced = lines.map((line) => ({ posnr: line.POSNR, price: ref.conditions.find((c) => c.KPOSN === line.POSNR && c.KSCHL === PRICE_CONDITION) }))
            .filter((line) => line.price);
        if (!priced.length) throw failure(`Material ${it.Material} has no sales price in reference document ${number}; nothing was created`, 400);
        const same = (c) => [Number(c.KBETR), c.WAERS, Number(c.KPEIN), c.KMEIN].join('|');
        if (new Set(priced.map((line) => same(line.price))).size > 1) {
            throw failure(`Material ${it.Material} is in reference document ${number} with different prices, so its price is not clear. Create this return in SAP; nothing was created`, 400);
        }
        const wanted = clean(it.ReferenceSDDocumentItem).padStart(6, '0');
        const { posnr, price } = priced.find((line) => line.posnr === wanted) || priced[0];
        items.push({ ...it, ReferenceSDDocument: number, ReferenceSDDocumentItem: posnr, ReferenceSDDocumentCategory: ref.category });
        prices.push({ COND_TYPE: PRICE_CONDITION, COND_VALUE: price.KBETR, CURRENCY: price.WAERS, COND_UNIT: price.KMEIN, COND_P_UNT: price.KPEIN });
        otherPriceParts = otherPriceParts || ref.conditions.some((c) => c.KPOSN === posnr && c.KSCHL !== PRICE_CONDITION && (c.KSCHL === FREIGHT_CONDITION || c.KHERK !== 'A'));
    }
    return { payload: { ...payload, ...(header ? { ReferenceSDDocumentCategory: header.category } : {}), Items: items }, prices, otherPriceParts };
}

/** True when SAP holds the price that was sent as an active condition of the item. */
const priceStored = (rows, posnr, price) => (rows || []).some((c) => c.KPOSN === posnr && c.KSCHL === price.COND_TYPE && !c.KINAK
    && Number(c.KBETR) === Number(price.COND_VALUE) && c.WAERS === price.CURRENCY && Number(c.KPEIN) === Number(price.COND_P_UNT) && c.KMEIN === price.COND_UNIT);

module.exports = { readReferenceItems, priceFromReference, priceStored, PRICE_CONDITION };
