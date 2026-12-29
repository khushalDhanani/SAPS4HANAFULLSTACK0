'use strict';

const LOG = require('../../../../common/logger')('order-documents');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');

/** SAP document type of maintenance drawings: TDWAT names it "Plant Maintenance". */
const DOCUMENT_TYPE = 'ZPM';
const MAX_DOCUMENTS = 50;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // as for an upload

const plain = (value) => String(value || '').trim().replace(/^0+(?=\d+$)/, '');
const padded = (value, length) => (/^\d+$/.test(value) ? value.padStart(length, '0') : value);
const quoted = (value) => String(value).replace(/'/g, "''");

/** Object links as SAP stores them (DRAD). */
const equipmentLink = (equipment) => ({ OBJECTTYPE: 'EQUI', OBJECTKEY: padded(String(equipment).trim(), 18) });
const orderLink = (order) => ({ OBJECTTYPE: 'PMAUFK', OBJECTKEY: padded(String(order).trim(), 12) });

/** SAP refuses a link to an object that TDWO does not list for the document type. */
async function orderLinkAllowed(rfc, documentType) {
    const rows = await rfc.readTable('TDWO', ['DOKOB'], [`DOKAR = '${quoted(documentType)}' AND DOKOB = 'PMAUFK'`], 1);
    return rows.length > 0;
}

const readLinks = (rfc, documentType, link) => rfc.readTable('DRAD', ['DOKNR', 'DOKVR', 'DOKTL'],
    [`DOKAR = '${quoted(documentType)}' AND DOKOB = '${link.OBJECTTYPE}'`, `AND OBJKY = '${quoted(link.OBJECTKEY)}'`]);

async function isLinkedToOrder(rfc, { documentType, documentNumber, documentPart, documentVersion, maintenanceOrder }) {
    const links = await readLinks(rfc, documentType, orderLink(maintenanceOrder));
    return links.some((l) => plain(l.DOKNR) === plain(documentNumber) && l.DOKTL === documentPart && l.DOKVR === documentVersion);
}

/** One row per original file; a document without a file has one row too. */
function toRows(link, detail) {
    const failed = classifyBapiReturn(detail?.RETURN ? [detail.RETURN] : []);
    if (failed.hasErrors || failed.hasSystemAbort) {
        LOG.warn(`Document ${DOCUMENT_TYPE} ${plain(link.DOKNR)} is linked but its details were refused: ${failed.primaryMessage}`);
    }
    const head = detail?.DOCUMENTDATA || {};
    const text = (value) => String(value || '').trim();
    const document = {
        documentType: DOCUMENT_TYPE,
        documentNumber: plain(link.DOKNR),
        documentPart: link.DOKTL,
        revision: link.DOKVR,
        linkedTo: link.linkedTo,
        description: text(head.DESCRIPTION),
        status: text(head.STATUSEXTERN)
    };
    const files = (detail?.DOCUMENTFILES || []).map((file) => ({
        ...document,
        fileName: text(file.DOCFILE).split(/[\\/]/).pop(),
        fileId: text(file.CHECKEDIN) ? text(file.FILE_ID) : '', // without check-in SAP holds no content
        uploadedBy: text(file.CREATED_BY)
    }));
    return files.length ? files : [{ ...document, fileName: '', fileId: '', uploadedBy: '' }];
}

const keyOf = (row) => `${row.DOKNR}|${row.DOKTL}|${row.DOKVR}`;

/** Links of the ZPM documents of the order itself or of its equipment, newest number first, without deleted ones. */
async function readOrderLinks(rfc, { maintenanceOrder, equipment }) {
    const objects = [['ORDER', orderLink(maintenanceOrder)], ...(equipment ? [['EQUIPMENT', equipmentLink(equipment)]] : [])];
    const found = await Promise.all(objects.map(async ([linkedTo, link]) =>
        (await readLinks(rfc, DOCUMENT_TYPE, link)).map((row) => ({ ...row, linkedTo }))));
    const byKey = new Map();
    found.flat().forEach((row) => { if (!byKey.has(keyOf(row))) byKey.set(keyOf(row), row); });
    const links = [...byKey.values()].sort((a, b) => b.DOKNR.localeCompare(a.DOKNR) || b.DOKVR.localeCompare(a.DOKVR));
    if (links.length > MAX_DOCUMENTS) LOG.warn(`Order ${maintenanceOrder}: only the newest ${MAX_DOCUMENTS} of ${links.length} linked documents are shown`);
    const shown = links.slice(0, MAX_DOCUMENTS);
    if (!shown.length) return [];

    const numbers = [...new Set(shown.map((l) => l.DOKNR))];
    const states = await rfc.readTable('DRAW', ['DOKNR', 'DOKVR', 'DOKTL', 'LOEDK'],
        [`DOKAR = '${DOCUMENT_TYPE}' AND (`, ...numbers.map((n, i) => `${i ? 'OR ' : ''}DOKNR = '${quoted(n)}'`), ')']);
    const deleted = new Set(states.filter((s) => s.LOEDK).map(keyOf));
    return shown.filter((l) => !deleted.has(keyOf(l)));
}

const readDetail = (call, link) => call('BAPI_DOCUMENT_GETDETAIL2', {
    DOCUMENTTYPE: DOCUMENT_TYPE,
    DOCUMENTNUMBER: link.DOKNR,
    DOCUMENTPART: link.DOKTL,
    DOCUMENTVERSION: link.DOKVR,
    GETDOCFILES: 'X'
});

async function listOrderDocuments(rfc, order) {
    const links = await readOrderLinks(rfc, order);
    if (!links.length) return [];
    return rfc.session(async (call) => {
        const rows = [];
        for (const link of links) rows.push(...toRows(link, await readDetail(call, link)));
        return rows;
    });
}

/** The content of one file. Only a document linked to the order or its equipment is opened, whatever number was asked for. */
async function readOrderDocumentFile(rfc, order, { documentNumber, documentPart, revision, fileId }) {
    const refuse = (status, message) => Object.assign(new Error(message), { status, statusCode: status, $sanitize: false });
    const notFound = () => refuse(404, `The file is no longer in SAP document ${documentNumber} of this order. Load the page again.`);
    const link = (await readOrderLinks(rfc, order))
        .find((l) => plain(l.DOKNR) === plain(documentNumber) && l.DOKTL === documentPart && l.DOKVR === revision);
    if (!link || !fileId) throw notFound();
    return rfc.session(async (call) => {
        const file = ((await readDetail(call, link))?.DOCUMENTFILES || []).find((f) => String(f.FILE_ID || '').trim() === fileId && f.CHECKEDIN);
        if (!file) throw notFound();
        const answer = await call('CVAPI_DOC_CHECKOUTVIEW', {
            PF_DOKAR: DOCUMENT_TYPE,
            PF_DOKNR: link.DOKNR,
            PF_DOKVR: link.DOKVR,
            PF_DOKTL: link.DOKTL,
            PF_CONTENT_PROVIDE: 'TBL',
            // Without the ids of the file SAP answers without an error and without content.
            PT_FILES: [{
                APPNR: String(file.ORIGINALTYPE || '1').trim(),
                DAPPL: file.WSAPPLICATION,
                FILENAME: file.DOCFILE,
                STORAGE_CAT: file.STORAGECATEGORY,
                CHECKED_IN: 'X',
                ACTIVE_VERSION: 'X',
                LO_OBJID: file.APPLICATION_ID,
                PH_OBJID: file.FILE_ID,
                FILE_ID: file.FILE_ID
            }]
        });
        const message = answer?.PSX_MESSAGE || {};
        if (['E', 'A', 'X'].includes(String(message.MSG_TYPE || '').trim())) {
            throw refuse(422, String(message.MSG_TXT || '').trim() || `SAP refused to open the file of document ${documentNumber}.`);
        }
        const rows = answer?.PTX_CONTENT || [];
        const size = Number(rows[0]?.ORLN); // the last row is filled up beyond the end of the file
        const content = Buffer.concat(rows.map((r) => Buffer.from(r.ORBLK || '').subarray(0, Number(r.ORBKL))));
        if (!(size > 0) || content.length < size) throw refuse(502, `SAP did not return the complete file of document ${documentNumber}. Open it in SAP (CV03N).`);
        if (size > MAX_FILE_BYTES) throw refuse(413, 'The file is larger than 10 MB. Open it in SAP (CV03N).');
        return { fileName: toRows(link, { DOCUMENTFILES: [file] })[0].fileName, content: content.subarray(0, size) };
    });
}

module.exports = { DOCUMENT_TYPE, equipmentLink, orderLink, orderLinkAllowed, isLinkedToOrder, listOrderDocuments, readOrderDocumentFile };
