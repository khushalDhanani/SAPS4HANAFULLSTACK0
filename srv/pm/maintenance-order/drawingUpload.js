'use strict';

const cds = require('@sap/cds');
const { withOptionalIdempotency, resolveIdempotencyKey, runInOwnTx, isNotConfirmed, hashPayload } = require('../../common/transactionAttempt');

const DRAWING = 'saps4hana.pm.SupplierDrawing';
const AUDIT = 'saps4hana.pm.SupplierDrawingAudit';
/** The SAP document exists but its file is not confirmed. Such a row only lets the same form continue; no list shows it. */
const UPLOADING = 'UPLOADING';
const NOT_ATTACHED = 'Not attached to the order in SAP. ';

const summary = ({ contentBase64: _omit, ...row }) => row;

/** The same user and request key always lead to the same row, so a repeat finds what the first try left. */
function drawingIdFor(user, key) {
    return key
        ? hashPayload([user, key]).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-5$3-a$4-$5')
        : cds.utils.uuid();
}

const plainNumber = (value) => String(value || '').replace(/^0+(?=\d+$)/, '');

/** The SAP document fits the corrected form only when everything stored in it is unchanged. */
function sameDocument(row, valid) {
    return row.maintenanceOrder === valid.maintenanceOrder && row.equipment === valid.equipment && row.revision === valid.revision
        && (!valid.documentNumber || plainNumber(row.documentNumber) === plainNumber(valid.documentNumber.slice(0, 25)));
}

async function storedDrawing(id) {
    const row = await runInOwnTx(cds.ql.SELECT.one.from(DRAWING).where({ ID: id }));
    if (!row || row.status === UPLOADING) return { unfinished: row };
    const uploaded = await runInOwnTx(cds.ql.SELECT.one.from(AUDIT).where({ drawingId: id, action: 'UPLOADED' }));
    return { finished: { ...summary(row), orderAttached: !String(uploaded?.comment || '').startsWith(NOT_ATTACHED) } };
}

function notRecorded(documentNumber, what, cause) {
    return Object.assign(
        new Error(`${what} ${documentNumber}, but the app could not record it, so the upload is NOT confirmed. Check it in SAP before uploading the document again.`),
        { status: 502, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber, cause });
}

async function attachToOrder(dms, valid, row, log) {
    const documentNumber = row.documentNumber;
    try {
        if (await dms.isLinkedToOrder({
            documentType: row.dmsDocumentType,
            documentNumber,
            documentPart: row.dmsDocumentPart,
            documentVersion: row.dmsDocumentVersion,
            maintenanceOrder: valid.maintenanceOrder
        })) return true;
    } catch (err) {
        log.warn(`[maintenance-order] The link of SAP document ${documentNumber} to the order was not read back:`, err?.message || err);
    }
    if (String(process.env.PM_DMS_GOS_ATTACH_ENABLED || '').trim().toLowerCase() !== 'true') return false;
    try {
        await dms.attachToMaintenanceOrderGos({
            maintenanceOrder: valid.maintenanceOrder,
            fileName: valid.fileName,
            description: valid.description || `${valid.tagNumber} (${documentNumber})`,
            contentBase64: valid.contentBase64
        });
        return true;
    } catch (gosErr) {
        log.warn('[maintenance-order] SAP GOS attachment skipped:', gosErr?.message || gosErr);
        return false;
    }
}

async function upload({ id, canRepeat, valid, linkEquipment, actor, dms, log }) {
    const { finished, unfinished } = await storedDrawing(id);
    if (finished) return finished;

    const description = valid.description || `${valid.tagNumber} ${valid.fileName}`;
    let row = unfinished;
    if (!row || !sameDocument(row, valid)) {
        if (row) log.warn(`[maintenance-order] SAP document ${row.dmsDocumentType} ${row.documentNumber} stays without a file: the upload was changed`);
        const dir = await dms.createDocumentInfoRecord({
            documentNumber: valid.documentNumber,
            documentVersion: valid.revision,
            description,
            equipment: valid.equipment,
            maintenanceOrder: valid.maintenanceOrder,
            linkEquipment
        });
        row = {
            ID: id,
            ...valid,
            contentBase64: '',
            documentNumber: dir.documentNumber || valid.documentNumber,
            dmsDocumentType: dir.documentType,
            dmsDocumentPart: dir.documentPart,
            dmsDocumentVersion: dir.documentVersion,
            dmsSynced: false,
            status: UPLOADING,
            uploadedBy: actor,
            uploadedAt: new Date().toISOString()
        };
        await runInOwnTx(cds.ql.UPSERT.into(DRAWING).entries(row))
            .catch((err) => { throw notRecorded(row.documentNumber, 'SAP created document', err); });
    }

    try {
        await dms.checkInOriginalFile({
            documentType: row.dmsDocumentType,
            documentNumber: row.documentNumber,
            documentPart: row.dmsDocumentPart,
            documentVersion: row.dmsDocumentVersion,
            fileName: valid.fileName,
            fileExtension: valid.fileExtension,
            description,
            contentBase64: valid.contentBase64
        });
    } catch (err) {
        if (canRepeat && !isNotConfirmed(err)) {
            err.message = `${err.message.replace(/\.?$/, '.')} SAP document ${row.documentNumber} exists without a file: upload again from this dialog to add the file to it.`;
        }
        throw err;
    }

    const orderAttached = await attachToOrder(dms, valid, row, log);
    const done = {
        ...row,
        ...valid,
        documentNumber: row.documentNumber,
        dmsSynced: true,
        status: 'PENDING',
        reviewComment: '',
        reviewedBy: null,
        reviewedAt: null,
        uploadedBy: actor,
        uploadedAt: new Date().toISOString()
    };
    // Not in the request's transaction: a failure after this must not undo the record of a file SAP holds.
    await cds.db.tx({ user: cds.User.privileged }, async (tx) => {
        await tx.run(cds.ql.UPSERT.into(DRAWING).entries(done));
        await tx.run(cds.ql.INSERT.into(AUDIT).entries({
            ID: cds.utils.uuid(),
            drawingId: id,
            maintenanceOrder: done.maintenanceOrder,
            tagNumber: done.tagNumber,
            documentNumber: done.documentNumber,
            revision: done.revision,
            action: 'UPLOADED',
            actor,
            comment: `${orderAttached ? '' : NOT_ATTACHED}Uploaded ${done.fileName} (${done.fileExtension})`.slice(0, 255),
            createdAt: done.uploadedAt
        }));
    }).catch((err) => { throw notRecorded(done.documentNumber, 'The file was saved in SAP document', err); });
    return { ...summary(done), orderAttached };
}

/** Creates the SAP document, checks in the file and records the drawing. A repeat with the same key continues where it stopped. */
function uploadDrawing(req, { valid: input, dms, log }) {
    const { linkEquipment, ...valid } = input;
    const actor = req.user?.id || 'anonymous';
    const flow = 'PM_DRW_UPLOAD';
    const key = req.headers?.['idempotency-key'] === undefined ? null : resolveIdempotencyKey(req, { flow, log });
    // The links are set when SAP creates the document, so a repeat with another choice needs a document of its own.
    const id = drawingIdFor(actor, key && linkEquipment ? `${key}|EQUI` : key);
    return withOptionalIdempotency(req, {
        flow,
        userId: actor,
        payload: input,
        log,
        extractDocumentNumber: (drawing) => drawing?.documentNumber,
        formatReplay: async (documentNumber) => (await storedDrawing(id)).finished || { documentNumber },
        run: () => upload({ id, canRepeat: key !== null, valid, linkEquipment, actor, dms, log })
    });
}

module.exports = { uploadDrawing, drawingIdFor, UPLOADING };
