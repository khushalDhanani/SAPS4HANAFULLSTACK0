'use strict';

const crypto = require('crypto');
const LOG = require('../../../../common/logger')('dms-document-adapter');
const { RfcClient } = require('../../RfcClient');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');

const DEFAULT_DOC_TYPE = 'DRW';
const DEFAULT_DOC_PART = '000';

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

    async _safeRollback(call) {
        try {
            await call('BAPI_TRANSACTION_ROLLBACK', {});
        } catch (err) {
            LOG.warn('BAPI_TRANSACTION_ROLLBACK failed:', err?.message || err);
        }
    }

    _generateCollisionFreeDocNumber() {
        const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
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
                OBJECTKEY: eq.padStart(18, '0')
            });
        }

        const rfc = this._getRfc();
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
            await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
            return {
                documentType: String(res?.DOCUMENTTYPE || docType).trim(),
                documentNumber: _normalizeDocNumberDisplay(res?.DOCUMENTNUMBER || candidateDocNum),
                documentPart: String(res?.DOCUMENTPART || docPart).trim(),
                documentVersion: String(res?.DOCUMENTVERSION || docVer).trim()
            };
        });

        try {
            return await attemptCreate(docNum);
        } catch (err) {
            if (!docNum) {
                const fallbackNum = this._generateCollisionFreeDocNumber();
                LOG.warn(`SAP internal numbering failed for ${docType}; retrying with unique number ${fallbackNum}: ${err?.message || err}`);
                return await attemptCreate(fallbackNum);
            }
            throw err;
        }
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
            const res = await call('BAPI_DOCUMENT_SETSTATUS', {
                DOCUMENTTYPE: String(documentType || DEFAULT_DOC_TYPE).trim().toUpperCase(),
                DOCUMENTNUMBER: _toSapDocNumber(documentNumber),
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
            await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
            return { ok: true };
        });
    }
}

module.exports = DmsDocumentAdapter;
