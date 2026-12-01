'use strict';

/**
 * Shared test helper for ZQUAR 4 x 6 label unit test suites.
 */
const R = '../../../app/fiori-app/webapp/modules/';
let Barcode, Hu, HuPdf, Layout, Pdf, Printer, AetherLogo, Rows;
global.sap = { ui: { define: (d, f) => { Barcode = f(); }, require: { toUrl: () => '' } } };
require(R + 'wm/handling-unit/util/Barcode.js');
global.sap.ui.define = (d, f) => { Hu = f(Barcode); };
require(R + 'wm/handling-unit/util/HuLabelLayout.js');
global.sap.ui.define = (d, f) => { HuPdf = f(Barcode, Hu); };
require(R + 'wm/handling-unit/util/HuLabelPdf.js');
global.sap.ui.define = (d, f) => { Printer = f(Barcode, Hu); };
require(R + 'wm/handling-unit/util/HuLabelPrinter.js');
global.sap.ui.define = (d, f) => { AetherLogo = f(); };
require(R + 'wm/quarantine-label/util/AetherLogo.js');
global.sap.ui.define = (d, f) => { Layout = f(Barcode, Hu, AetherLogo); };
require(R + 'wm/quarantine-label/util/ZquarLabelLayout.js');
global.sap.ui.define = (d, f) => { Pdf = f(Layout, HuPdf, Printer); };
require(R + 'wm/quarantine-label/util/ZquarLabelPdf.js');
global.sap.ui.define = (d, f) => { Rows = f(); };
require(R + 'wm/quarantine-label/util/ZquarLabelRows.js');

const { jsPDF } = require('../../../app/fiori-app/node_modules/jspdf');
const fs = require('fs');
const path = require('path');

const EPS = 1e-6;
const MM = 72 / 25.4;
const i18n = Object.fromEntries(fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/i18n/i18n_en.properties'), 'utf8')
    .split('\n').filter((l) => /^[\w.]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const TEXTS = Object.fromEntries(Object.entries({ ...Layout.STATIC_KEYS, ...Layout.CAPTION_KEYS, ...Layout.EXTRA_KEYS }).map(([k, key]) => [k, i18n[key]]));
const DEMO = {
    materialName: 'DEMO MATERIAL 01', itemCode: '8000009753', grnNo: '9900000001', grnDate: '27.10.2026', inwNo: 'DEMO-INW-01',
    qtyReceived: '140.000 KG',
    containerNo: '1 of 14', manufacturer: 'DEMO MFR', supplier: 'DEMO SUPPLIER', batchNo: 'DEMO-BATCH-01',
    mfgDate: '01.10.2026', expiryDate: '01.04.2027', netWeight: '10.000 KG', barcode: '9900000001', preparedBy: 'SAP_USER_12'
};
const L4x6 = () => Layout.layout('4x6');
const LVert = () => Layout.layout('4x6', { variant: 'vertical' });
const textItems = (r) => r.items.filter((i) => i.kind === 'text');
const find = (r, s) => textItems(r).find((i) => i.text === s);
const top = (it) => it.y - it.pt * Layout.ASCENT;

function box(it) {
    if (it.kind === 'bar' || it.kind === 'sep') return { x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h };
    const w = Layout.widthPt(it.text, it.pt, it.bold);
    const x0 = it.align === 'center' ? it.x - w / 2 : it.x;
    return { x0, x1: x0 + w, y0: top(it), y1: top(it) + it.pt };
}

const pdf = (rows, opts = {}) => Buffer.from(Pdf.generate(jsPDF, rows, TEXTS, opts).doc.output('arraybuffer')).toString('latin1');

module.exports = {
    Barcode, Hu, HuPdf, Layout, Pdf, Printer, AetherLogo, Rows, jsPDF,
    EPS, MM, i18n, TEXTS, DEMO, L4x6, LVert, textItems, find, top, box, pdf
};
