'use strict';

const crypto = require('crypto');
const LOG = require('../../../../common/logger')('dms-document-adapter');
const { todayYMD } = require('../../../../common/dateUtils');
const { RfcClient } = require('../../RfcClient');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');

const DEFAULT_DOC_TYPE = 'ZPM'; // Verified in SAP TDWAT: ZPM = Plant Maintenance
const DEFAULT_DOC_PART = '000';
const DEFAULT_STORAGE_CAT = 'DMS_C1_ST';
const DRAO_CHUNK_SIZE = 2550;

// Verified against SAP TDWP (RFC_READ_TABLE, 2026-12-11)
const DAPPL_BY_EXT = Object.freeze({
    PDF: 'PDF',
    PNG: 'PNG',
    JPG: 'LIM',
    JPEG: 'LIM',
    GIF: 'GIF',
    TIF: 'TIF',
    TIFF: 'TIF',
    DWG: 'ACD',
    DXF: 'ACD'
});

function _normalizeDocNumberDisplay(val) {
    const s = String(val || '').trim();
    if (/^\d+$/.test(s)) return s.replace(/^0+/, '') || '0';
    return s;
}

function _toSapDocNumber(val) {
    const s = String(val || '').trim().toUpperCase();
    if (/^\d+$/.test(s)) return s.padStart(25, '0');
    return s.slice(0, 25);
}

/**
 * SAP S/4HANA DMS Adapter using standard RFC BAPIs:
 * - BAPI_DOCUMENT_CREATE2
 * - BAPI_DOCUMENT_GETDETAIL2
 * - BAPI_DOCUMENT_SETSTATUS
 */
class DmsDocumentAdapter {
    constructor(options = {}) {
        this.rfc = options.rfc || null;
    }

    _getRfc() {
        if (!this.rfc) this.rfc = new RfcClient();
        return this.rfc;
    }

    _safeRollback(call) {
        return require('../bapiRollback').safeRollback(call, LOG);
    }

    async _commitOrUnconfirmed(call, { docType, sapDocNum, actionLabel, checkLabel, followUp }) {
        const displayNum = _normalizeDocNumberDisplay(sapDocNum);
        const unconfirmed = (cause) => {
            LOG.error(`${actionLabel} for document ${docType} ${sapDocNum} not confirmed: ${cause?.message || cause}`);
            return Object.assign(
                new Error(`SAP accepted ${checkLabel} for document ${docType} ${displayNum}, but the commit is NOT confirmed. ${followUp}`),
                { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: displayNum, cause }
            );
        };
        let commitRes;
        try {
            commitRes = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
        } catch (commitErr) {
            throw unconfirmed(commitErr);
        }
        const commitReturn = classifyBapiReturn(commitRes?.RETURN);
        if (commitReturn.hasFailure) throw unconfirmed(new Error(commitReturn.errors[0].message || 'BAPI_TRANSACTION_COMMIT failed'));
    }

    _generateCollisionFreeDocNumber() {
        const d = todayYMD().replace(/-/g, '');
        const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
        return `DRW-${d}-${rand}`;
    }

    /**
     * Creates a Document Info Record (DIR) in SAP DMS via BAPI_DOCUMENT_CREATE2.
     * Links Equipment (EQUI) when provided (verified in TDWO for DRW).
     * When documentNumber is omitted, attempts SAP internal numbering first and
     * falls back to a collision-free DRW-YYYYMMDD-<8HEX> number if external-only.
     */
    async createDocumentInfoRecord({
        documentType = DEFAULT_DOC_TYPE,
        documentNumber = '',
        documentPart = DEFAULT_DOC_PART,
        documentVersion = '00',
        description = '',
        equipment = ''
    }) {
        const docType = String(documentType || DEFAULT_DOC_TYPE).trim().toUpperCase().slice(0, 3);
        const docNum = String(documentNumber || '').trim().toUpperCase().slice(0, 25);
        const docPart = String(documentPart || DEFAULT_DOC_PART).trim().slice(0, 3);
        const docVer = String(documentVersion || '00').trim().toUpperCase().slice(0, 2);
        const desc = String(description || docNum || 'Supplier Drawing').trim().slice(0, 40);
        const eq = String(equipment || '').trim();

        const objectLinks = [];
        if (eq) {
            objectLinks.push({
                OBJECTTYPE: 'EQUI',
                OBJECTKEY: /^\d+$/.test(eq) ? eq.padStart(18, '0') : eq
            });
        }

        const rfc = this._getRfc();
        // Kept outside the session: once COMMIT was sent, SAP may hold the document, so no second create may follow.
        let committing = '';
        const attemptCreate = (candidateDocNum) => rfc.session(async (call) => {
            const res = await call('BAPI_DOCUMENT_CREATE2', {
                DOCUMENTDATA: {
                    DOCUMENTTYPE: docType,
                    DOCUMENTNUMBER: candidateDocNum,
                    DOCUMENTVERSION: docVer,
                    DOCUMENTPART: docPart,
                    DESCRIPTION: desc
                },
                OBJECTLINKS: objectLinks
            });
            const classified = classifyBapiReturn(res?.RETURN ? [res.RETURN] : []);
            if (classified.hasErrors || (classified.errors && classified.errors.length > 0) || classified.hasSystemAbort) {
                await this._safeRollback(call);
                throw Object.assign(
                    new Error(classified.primaryMessage || (classified.errors && classified.errors[0] && classified.errors[0].message) || 'BAPI_DOCUMENT_CREATE2 failed'),
                    { status: 422, $sanitize: false }
                );
            }
            const documentNumber = _normalizeDocNumberDisplay(res?.DOCUMENTNUMBER || candidateDocNum);
            committing = documentNumber || '(number unknown)';
            const commitRes = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
            const commitReturn = classifyBapiReturn(commitRes?.RETURN);
            if (commitReturn.hasFailure) throw new Error(commitReturn.errors[0].message || 'BAPI_TRANSACTION_COMMIT failed');
            return {
                documentType: String(res?.DOCUMENTTYPE || docType).trim(),
                documentNumber,
                documentPart: String(res?.DOCUMENTPART || docPart).trim(),
                documentVersion: String(res?.DOCUMENTVERSION || docVer).trim()
            };
        });

        const unconfirmed = (cause) => {
            LOG.error(`Commit of document ${docType} ${committing} not confirmed: ${cause?.message || cause}`);
            return Object.assign(
                new Error(`SAP created document ${docType} ${committing}, but the commit is NOT confirmed. Check it in SAP before uploading the drawing again.`),
                { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: committing, cause }
            );
        };

        try {
            return await attemptCreate(docNum);
        } catch (err) {
            if (committing) throw unconfirmed(err);
            const isTransientOrTimeout = err?.status === 503 || err?.status === 504 || err?.code === 'RFC_TIMEOUT' || err?.code === 'ETIMEDOUT' || err?.code === 'ECONNRESET';
            if (!docNum && !isTransientOrTimeout) {
                const fallbackNum = this._generateCollisionFreeDocNumber();
                LOG.warn(`SAP internal numbering failed for ${docType}; retrying with unique number ${fallbackNum}: ${err?.message || err}`);
                return await attemptCreate(fallbackNum).catch((retryErr) => { throw committing ? unconfirmed(retryErr) : retryErr; });
            }
            throw err;
        }
    }

    /**
     * Checks in an original binary file into SAP DMS via CVAPI_DOC_CHECKIN (PF_CONTENT_PROVIDE='TBL')
     * so it is directly viewable inside SAP GUI (CV03N Originals).
     */
    async checkInOriginalFile({
        documentType = DEFAULT_DOC_TYPE,
        documentNumber,
        documentPart = DEFAULT_DOC_PART,
        documentVersion = '00',
        fileName,
        fileExtension = '',
        description = '',
        contentBase64,
        storageCategory = DEFAULT_STORAGE_CAT
    }) {
        const docType = String(documentType || DEFAULT_DOC_TYPE).trim().toUpperCase().slice(0, 3);
        const sapDocNum = _toSapDocNumber(documentNumber);
        const docPart = String(documentPart || DEFAULT_DOC_PART).trim().slice(0, 3);
        const docVer = String(documentVersion || '00').trim().toUpperCase().slice(0, 2);
        const cleanBase64 = String(contentBase64 || '').replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanBase64, 'base64');
        if (!buf || buf.length === 0) {
            throw Object.assign(new Error('Original file content is empty.'), { status: 400, $sanitize: false });
        }

        const ext = String(fileExtension || (String(fileName || '').split('.').pop() || '')).trim().toUpperCase();
        const dappl = DAPPL_BY_EXT[ext] || 'DAT';
        const chunks = [];
        for (let i = 0, idx = 1; i < buf.length; i += DRAO_CHUNK_SIZE, idx++) {
            const slice = buf.subarray(i, i + DRAO_CHUNK_SIZE);
            chunks.push({
                DOKAR: docType,
                DOKNR: sapDocNum,
                DOKVR: docVer,
                DOKTL: docPart,
                APPNR: '1',
                ZAEHL: String(idx).padStart(4, '0'),
                ORLN: String(buf.length).padStart(12, '0'),
                ORBKL: slice.length,
                ORBLK: slice
            });
        }

        const rfc = this._getRfc();
        return rfc.session(async (call) => {
            const checkIn = {
                PF_DOKAR: docType,
                PF_DOKNR: sapDocNum,
                PF_DOKVR: docVer,
                PF_DOKTL: docPart,
                PF_CONTENT_PROVIDE: 'TBL',
                PS_API_CONTROL: { COMMIT_FLAG: 'X' },
                PT_FILES_X: [{
                    APPNR: '00001',
                    FILENAME: String(fileName || 'drawing').slice(0, 255),
                    DAPPL: dappl,
                    STORAGE_CAT: storageCategory,
                    CHECKED_IN: 'X',
                    ACTIVE_VERSION: 'X',
                    DESCRIPTION: String(description || fileName || 'Drawing').slice(0, 40),
                    UPDATEFLAG: 'I'
                }],
                PT_CONTENT: chunks
            };
            const res = await call('CVAPI_DOC_CHECKIN', checkIn).catch((err) => {
                if (/^ABAP/.test(err?.name)) throw err; // SAP answered: refused
                // COMMIT_FLAG 'X' saves inside the call, so a lost answer may hide a saved file.
                const displayNum = _normalizeDocNumberDisplay(sapDocNum);
                LOG.error(`File check-in for document ${docType} ${displayNum} got no answer: ${err?.message || err}`);
                throw Object.assign(
                    new Error(`SAP did not answer the file check-in for document ${docType} ${displayNum}, so it is NOT confirmed. Check the document's originals in SAP (CV03N) before uploading the drawing again.`),
                    { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: displayNum, cause: err }
                );
            });
            const msg = res && res.PSX_MESSAGE ? res.PSX_MESSAGE : null;
            if (msg && ['E', 'A', 'X'].includes(String(msg.MSG_TYPE || '').toUpperCase())) {
                await this._safeRollback(call);
                throw Object.assign(
                    new Error(msg.MSG_TXT || 'CVAPI_DOC_CHECKIN failed'),
                    { status: 422, $sanitize: false }
                );
            }
            // SAP accepted the file. COMMIT_FLAG 'X' may already have saved it, so a failed or lost commit is reported
            // as not confirmed, never as success and never as a plain failure that invites a second upload.
            await this._commitOrUnconfirmed(call, {
                docType,
                sapDocNum,
                actionLabel: 'Commit of the original file',
                checkLabel: 'the file',
                followUp: "Check the document's originals in SAP (CV03N) before uploading the drawing again."
            });
            return { ok: true, dappl, fileSize: buf.length };
        });
    }

    /**
     * Attaches the original binary file to the Maintenance Order via SAP GOS
     * (SO_FOLDER_ROOT_ID_GET -> SO_DOCUMENT_INSERT_API1 -> BINARY_RELATION_CREATE_COMMIT)
     * so it appears directly in IW32/IW33 -> Services for Object -> Attachment list.
     */
    async attachToMaintenanceOrderGos({
        maintenanceOrder,
        fileName,
        description = '',
        contentBase64
    }) {
        const orderKey = String(maintenanceOrder || '').trim();
        const sapOrderKey = /^\d+$/.test(orderKey) ? orderKey.padStart(12, '0') : orderKey;
        if (!sapOrderKey) {
            throw Object.assign(new Error('Maintenance Order is required for GOS attachment.'), { status: 400, $sanitize: false });
        }
        const cleanBase64 = String(contentBase64 || '').replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanBase64, 'base64');
        if (!buf || buf.length === 0) {
            throw Object.assign(new Error('Attachment content is empty.'), { status: 400, $sanitize: false });
        }

        const solixRows = [];
        for (let i = 0; i < buf.length; i += 255) {
            solixRows.push({ LINE: buf.subarray(i, i + 255) });
        }

        const rfc = this._getRfc();
        return rfc.session(async (call) => {
            const folderRes = await call('SO_FOLDER_ROOT_ID_GET', { REGION: 'B' });
            const f = folderRes?.FOLDER_ID || {};
            const folderId = `${String(f.OBJTP || '').padEnd(3, ' ')}${String(f.OBJYR || '').padEnd(2, ' ')}${String(f.OBJNO || '').padEnd(12, ' ')}`;
            if (!folderId.trim()) {
                throw Object.assign(new Error('SO_FOLDER_ROOT_ID_GET returned empty FOLDER_ID'), { status: 502, $sanitize: false });
            }

            const safeName = String(fileName || 'drawing').trim();
            const docRes = await call('SO_DOCUMENT_INSERT_API1', {
                FOLDER_ID: folderId,
                DOCUMENT_TYPE: 'EXT',
                DOCUMENT_DATA: {
                    OBJ_NAME: safeName.slice(0, 12),
                    OBJ_DESCR: String(description || safeName).slice(0, 50),
                    OBJ_LANGU: 'E',
                    DOC_SIZE: String(buf.length)
                },
                OBJECT_HEADER: [
                    { LINE: `&SO_FILENAME=${safeName}` },
                    { LINE: '&SO_FORMAT=BIN' }
                ],
                CONTENTS_HEX: solixRows
            });

            const docId = String(docRes?.DOCUMENT_INFO?.DOC_ID || '').trim();
            if (!docId) {
                throw Object.assign(new Error('SO_DOCUMENT_INSERT_API1 returned empty DOC_ID'), { status: 502, $sanitize: false });
            }

            await call('BINARY_RELATION_CREATE_COMMIT', {
                OBJ_ROLEA: { OBJKEY: sapOrderKey, OBJTYPE: 'BUS2007' },
                OBJ_ROLEB: { OBJKEY: docId, OBJTYPE: 'MESSAGE' },
                RELATIONTYPE: 'ATTA'
            });

            return { ok: true, docId, orderKey: sapOrderKey };
        });
    }

    /**
     * Reads Document Info Record details from SAP DMS via BAPI_DOCUMENT_GETDETAIL2 (READ-ONLY).
     */
    async getDocumentDetail({
        documentType = DEFAULT_DOC_TYPE,
        documentNumber,
        documentPart = DEFAULT_DOC_PART,
        documentVersion = '00'
    }) {
        const rfc = this._getRfc();
        const res = await rfc.call('BAPI_DOCUMENT_GETDETAIL2', {
            DOCUMENTTYPE: String(documentType || DEFAULT_DOC_TYPE).trim().toUpperCase(),
            DOCUMENTNUMBER: _toSapDocNumber(documentNumber),
            DOCUMENTPART: String(documentPart || DEFAULT_DOC_PART).trim(),
            DOCUMENTVERSION: String(documentVersion || '00').trim().toUpperCase(),
            GETDOCFILES: 'X',
            GETOBJECTLINKS: 'X'
        });
        const classified = classifyBapiReturn(res?.RETURN ? [res.RETURN] : []);
        if (classified.hasErrors || (classified.errors && classified.errors.length > 0) || classified.hasSystemAbort) {
            throw Object.assign(
                new Error(classified.primaryMessage || (classified.errors && classified.errors[0] && classified.errors[0].message) || 'BAPI_DOCUMENT_GETDETAIL2 failed'),
                { status: 404, $sanitize: false }
            );
        }
        return {
            documentData: res?.DOCUMENTDATA || {},
            files: Array.isArray(res?.DOCUMENTFILES) ? res.DOCUMENTFILES : [],
            objectLinks: Array.isArray(res?.OBJECTLINKS) ? res.OBJECTLINKS : []
        };
    }

    /**
     * Updates Document Info Record status in SAP DMS via BAPI_DOCUMENT_SETSTATUS.
     */
    async setDocumentStatus({
        documentType = DEFAULT_DOC_TYPE,
        documentNumber,
        documentPart = DEFAULT_DOC_PART,
        documentVersion = '00',
        statusExtern
    }) {
        const rfc = this._getRfc();
        return rfc.session(async (call) => {
            const docType = String(documentType || DEFAULT_DOC_TYPE).trim().toUpperCase();
            const sapDocNum = _toSapDocNumber(documentNumber);
            const res = await call('BAPI_DOCUMENT_SETSTATUS', {
                DOCUMENTTYPE: docType,
                DOCUMENTNUMBER: sapDocNum,
                DOCUMENTPART: String(documentPart || DEFAULT_DOC_PART).trim(),
                DOCUMENTVERSION: String(documentVersion || '00').trim().toUpperCase(),
                STATUSEXTERN: String(statusExtern || '').trim().toUpperCase()
            });
            const classified = classifyBapiReturn(res?.RETURN ? [res.RETURN] : []);
            if (classified.hasErrors || (classified.errors && classified.errors.length > 0) || classified.hasSystemAbort) {
                await this._safeRollback(call);
                throw Object.assign(
                    new Error(classified.primaryMessage || (classified.errors && classified.errors[0] && classified.errors[0].message) || 'BAPI_DOCUMENT_SETSTATUS failed'),
                    { status: 422, $sanitize: false }
                );
            }
            await this._commitOrUnconfirmed(call, {
                docType,
                sapDocNum,
                actionLabel: 'Commit of status change',
                checkLabel: 'the status change',
                followUp: 'Check the document status in SAP (CV03N) before trying again.'
            });
            return { ok: true };
        });
    }
}

module.exports = DmsDocumentAdapter;
