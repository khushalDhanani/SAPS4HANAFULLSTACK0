'use strict';

// Service lines of an external services operation (PM03) for BAPI_ALM_ORDER_MAINTAIN, proven with one create on 2026-12-29.
// PRICE_UNIT is hidden in SAP (SRV 007) and must not be sent. SAP fills it, the currency and the material group itself.
const OUTLINE = '0000000001';
const MAX_LINES = 50;

const text = (value) => String(value ?? '').trim();
const code = (value) => text(value).toUpperCase();
const padded = (value, length) => (/^\d+$/.test(value) ? value.padStart(length, '0') : value);
const refuse = (message) => Object.assign(new Error(message), { status: 400, $sanitize: false });
const hasDecimals = (value, max) => value > 0 && Number(value.toFixed(max)) === value;

function toServiceLine(line, index, activity) {
    const service = code(line?.service);
    const account = code(line?.glAccount);
    const shortText = text(line?.shortText);
    const unit = code(line?.unit);
    const quantity = Number(line?.quantity);
    const price = Number(line?.price);
    if (!shortText || !unit || !hasDecimals(quantity, 3) || !hasDecimals(price, 2)) {
        throw refuse(`Service line ${index + 1}: a text, a unit, a positive quantity (at most three decimals) and a positive price (at most two decimals) are required.`);
    }
    if (!service && !account) throw refuse(`Service line ${index + 1}: a G/L account is required when no service is chosen.`);
    return {
        ACTIVITY: activity,
        OUTLINE,
        SRV_LINE: String((index + 1) * 10).padStart(10, '0'),
        ...(service ? { SERVICE: padded(service, 18) } : {}),
        SHORT_TEXT: shortText.slice(0, 40),
        QUANTITY: quantity,
        UOM: unit,
        GROSS_PRICE: price.toFixed(2),
        // Without an account SAP takes the one of the service.
        ...(account ? { GL_ACCOUNT: padded(account, 10) } : {})
    };
}

/** Methods and tables that go with the operation; refuses missing or wrong values before SAP is called. */
function serviceTables(lines, orderKey, activity) {
    if (!Array.isArray(lines) || !lines.length || lines.length > MAX_LINES) {
        throw refuse(`External services (PM03) need 1 to ${MAX_LINES} service lines.`);
    }
    const rows = lines.map((line, i) => toServiceLine(line, i, activity));
    const method = (type, i) => ({ REFNUMBER: String(i + 1).padStart(6, '0'), OBJECTTYPE: type, METHOD: 'CREATE', OBJECTKEY: `${orderKey}${activity}` });
    return {
        methods: [method('SERVICEOUTLINE', 0), ...rows.map((_row, i) => method('SERVICELINE', i))],
        tables: { IT_SERVICEOUTLINE: [{ ACTIVITY: activity, OUTLINE }], IT_SERVICELINES: rows }
    };
}

/**
 * READ-ONLY: services whose number or English text contains the query, with their unit.
 * shortcut: reads the whole service master (74 services on 2026-12-29); filter in SAP when it grows past some thousands.
 */
async function searchServices(rfc, query) {
    const services = await rfc.readTable('ASMD', ['ASNUM', 'LVORM', 'MEINS'], [], 5000);
    const names = new Map((await rfc.readTable('ASMDT', ['ASNUM', 'ASKTX'], ["SPRAS = 'E'"], 5000)).map((r) => [text(r.ASNUM), text(r.ASKTX)]));
    const needle = text(query).toLowerCase();
    return services.filter((r) => text(r.ASNUM) && !text(r.LVORM))
        .map((r) => ({ code: text(r.ASNUM).replace(/^0+(?=\d+$)/, ''), name: names.get(text(r.ASNUM)) || '', unit: text(r.MEINS) }))
        .filter((s) => `${s.code} ${s.name}`.toLowerCase().includes(needle))
        .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
}

module.exports = { serviceTables, searchServices };
