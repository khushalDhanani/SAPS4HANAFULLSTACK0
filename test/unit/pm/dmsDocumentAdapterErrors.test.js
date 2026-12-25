'use strict';

/**
 * DmsDocumentAdapter error paths (readiness M-E): no second create after a lost answer, rollback without commit on
 * SAP errors, and input checks before any RFC call. SAP is a scripted fake; no RFC connection is made.
 */

const DmsDocumentAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');

/** Fake RFC: `answers[name]` is a value or a function(params, count) returning the answer or throwing. */
function fakeRfc(answers = {}) {
    const calls = [];
    const counts = {};
    const call = async (name, params) => {
        calls.push({ name, params });
        counts[name] = (counts[name] || 0) + 1;
        const a = answers[name];
        return typeof a === 'function' ? a(params, counts[name]) : (a || {});
    };
    return { calls, names: () => calls.map((c) => c.name), rfc: { session: async (fn) => fn(call), call } };
}
const sapError = (message) => ({ RETURN: { TYPE: 'E', MESSAGE: message } });
const CONTENT = Buffer.from('%PDF-1.4 drawing').toString('base64');

describe('DmsDocumentAdapter — error paths', () => {
    describe('createDocumentInfoRecord', () => {
        test.each([
            ['RFC timeout', { code: 'RFC_TIMEOUT' }],
            ['ETIMEDOUT', { code: 'ETIMEDOUT' }],
            ['ECONNRESET', { code: 'ECONNRESET' }],
            ['HTTP 503', { status: 503 }],
            ['HTTP 504', { status: 504 }]
        ])('%s before COMMIT: the error is passed on and no second create is sent', async (_case, props) => {
            const f = fakeRfc({ BAPI_DOCUMENT_CREATE2: () => { throw Object.assign(new Error('no answer'), props); } });
            const err = await new DmsDocumentAdapter({ rfc: f.rfc }).createDocumentInfoRecord({}).catch((e) => e);
            expect(err).toMatchObject({ message: 'no answer', ...props });
            expect(f.names()).toEqual(['BAPI_DOCUMENT_CREATE2']);
        });

        test('a given document number that SAP refuses is not replaced by a generated one', async () => {
            const f = fakeRfc({ BAPI_DOCUMENT_CREATE2: sapError('Document DWG-1 already exists') });
            const err = await new DmsDocumentAdapter({ rfc: f.rfc }).createDocumentInfoRecord({ documentNumber: 'DWG-1' }).catch((e) => e);
            expect(err).toMatchObject({ status: 422, message: 'Document DWG-1 already exists' });
            expect(f.names()).toEqual(['BAPI_DOCUMENT_CREATE2', 'BAPI_TRANSACTION_ROLLBACK']);
        });

        test('when the generated-number retry is refused too, that SAP error is returned, not "not confirmed"', async () => {
            const f = fakeRfc({ BAPI_DOCUMENT_CREATE2: (_p, n) => sapError(n === 1 ? 'Only external numbering' : 'Number range exhausted') });
            const err = await new DmsDocumentAdapter({ rfc: f.rfc }).createDocumentInfoRecord({}).catch((e) => e);
            expect(err).toMatchObject({ status: 422, message: 'Number range exhausted' });
            expect(err.code).not.toBe('SAP_WRITE_NOT_CONFIRMED');
            expect(f.names().filter((n) => n === 'BAPI_TRANSACTION_COMMIT')).toHaveLength(0);
        });

        test('a rollback failure does not hide the SAP error', async () => {
            const f = fakeRfc({
                BAPI_DOCUMENT_CREATE2: sapError('Document type ZPM locked'),
                BAPI_TRANSACTION_ROLLBACK: () => { throw new Error('connection closed'); }
            });
            const err = await new DmsDocumentAdapter({ rfc: f.rfc }).createDocumentInfoRecord({ documentNumber: 'DWG-2' }).catch((e) => e);
            expect(err).toMatchObject({ status: 422, message: 'Document type ZPM locked' });
        });

        test('keeps a non-numeric equipment key as given and falls back to the default description', async () => {
            const f = fakeRfc({ BAPI_DOCUMENT_CREATE2: { RETURN: { TYPE: 'S' } } });
            const res = await new DmsDocumentAdapter({ rfc: f.rfc }).createDocumentInfoRecord({ documentNumber: 'DWG-3', equipment: 'PUMP-A' });
            expect(f.calls[0].params.OBJECTLINKS).toEqual([{ OBJECTTYPE: 'EQUI', OBJECTKEY: 'PUMP-A' }]);
            expect(f.calls[0].params.DOCUMENTDATA.DESCRIPTION).toBe('DWG-3');
            expect(res).toEqual({ documentType: 'ZPM', documentNumber: 'DWG-3', documentPart: '000', documentVersion: '00' });
        });
    });

    describe('checkInOriginalFile', () => {
        test.each([[''], ['data:application/pdf;base64,']])('refuses empty content %j before calling SAP', async (content) => {
            const f = fakeRfc();
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).checkInOriginalFile({ documentNumber: '7', fileName: 'a.pdf', contentBase64: content }))
                .rejects.toMatchObject({ status: 400 });
            expect(f.calls).toHaveLength(0);
        });

        test.each(['E', 'A', 'X'])('SAP message type %s: rollback, no commit, 422', async (type) => {
            const f = fakeRfc({ CVAPI_DOC_CHECKIN: { PSX_MESSAGE: { MSG_TYPE: type, MSG_TXT: 'Storage category not allowed' } } });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).checkInOriginalFile({ documentNumber: '7', fileName: 'a.pdf', contentBase64: CONTENT }))
                .rejects.toMatchObject({ status: 422, message: 'Storage category not allowed' });
            expect(f.names()).toEqual(['CVAPI_DOC_CHECKIN', 'BAPI_TRANSACTION_ROLLBACK']);
        });

        test.each([
            ['an error in the commit RETURN', { BAPI_TRANSACTION_COMMIT: { RETURN: [{ TYPE: 'E', MESSAGE: 'Update terminated' }] } }, 'Update terminated'],
            ['a lost commit answer', { BAPI_TRANSACTION_COMMIT: () => { throw Object.assign(new Error('no answer'), { code: 'RFC_TIMEOUT' }); } }, 'no answer']
        ])('SAP accepted the file but %s: 504 not confirmed, no rollback, no second check-in', async (_case, answers, cause) => {
            const f = fakeRfc(answers);
            const err = await new DmsDocumentAdapter({ rfc: f.rfc }).checkInOriginalFile({ documentType: 'zpm', documentNumber: '7', fileName: 'a.pdf', contentBase64: CONTENT }).catch((e) => e);
            expect(err).toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: '7' });
            expect(err.message).toBe("SAP accepted the file for document ZPM 7, but the commit is NOT confirmed. Check the document's originals in SAP (CV03N) before uploading the drawing again.");
            expect(err.cause.message).toBe(cause);
            expect(f.names()).toEqual(['CVAPI_DOC_CHECKIN', 'BAPI_TRANSACTION_COMMIT']);
        });

        test.each([
            ['a lost connection', Object.assign(new Error('connection closed'), { name: 'RfcLibError' }), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', documentNumber: '7', message: expect.stringContaining('NOT confirmed') }],
            ['an ABAP exception', Object.assign(new Error('refused'), { name: 'ABAPError' }), { message: 'refused' }]
        ])('%s during the check-in: open only when SAP did not answer, no commit', async (_case, error, expected) => {
            const f = fakeRfc({ CVAPI_DOC_CHECKIN: () => { throw error; } });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).checkInOriginalFile({ documentNumber: '7', fileName: 'a.pdf', contentBase64: CONTENT })).rejects.toMatchObject(expected);
            expect(f.names()).toEqual(['CVAPI_DOC_CHECKIN']);
        });

        test('a success or warning in the commit RETURN is a confirmed check-in', async () => {
            const f = fakeRfc({ BAPI_TRANSACTION_COMMIT: { RETURN: [{ TYPE: 'S', MESSAGE: 'ok' }, { TYPE: 'W', MESSAGE: 'note' }] } });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).checkInOriginalFile({ documentNumber: '7', fileName: 'a.pdf', contentBase64: CONTENT }))
                .resolves.toMatchObject({ ok: true, dappl: 'PDF' });
        });

        test('strips a data-URL prefix, takes the extension from the file name and maps unknown types to DAT', async () => {
            const f = fakeRfc();
            const adapter = new DmsDocumentAdapter({ rfc: f.rfc });
            const pdf = await adapter.checkInOriginalFile({ documentNumber: '7', fileName: 'ga.pdf', contentBase64: `data:application/pdf;base64,${CONTENT}` });
            expect(pdf).toEqual({ ok: true, dappl: 'PDF', fileSize: Buffer.from(CONTENT, 'base64').length });
            expect(f.calls[0].params.PF_DOKNR).toBe('0000000000000000000000007');
            const other = await adapter.checkInOriginalFile({ documentNumber: 'DWG-1', fileName: 'notes.xyz', contentBase64: CONTENT });
            expect(other.dappl).toBe('DAT');
        });
    });

    describe('attachToMaintenanceOrderGos', () => {
        test.each([
            [{ maintenanceOrder: '', contentBase64: CONTENT }, /Maintenance Order is required/],
            [{ maintenanceOrder: '4000001', contentBase64: '' }, /content is empty/]
        ])('refuses %j before calling SAP', async (input, message) => {
            const f = fakeRfc();
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).attachToMaintenanceOrderGos({ fileName: 'a.pdf', ...input }))
                .rejects.toMatchObject({ status: 400, message: expect.stringMatching(message) });
            expect(f.calls).toHaveLength(0);
        });

        test('an empty root folder stops before any document is stored', async () => {
            const f = fakeRfc({ SO_FOLDER_ROOT_ID_GET: { FOLDER_ID: {} } });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).attachToMaintenanceOrderGos({ maintenanceOrder: '4000001', fileName: 'a.pdf', contentBase64: CONTENT }))
                .rejects.toMatchObject({ status: 502 });
            expect(f.names()).toEqual(['SO_FOLDER_ROOT_ID_GET']);
        });

        test('no document id from SAP: no relation to the order is created', async () => {
            const f = fakeRfc({ SO_FOLDER_ROOT_ID_GET: { FOLDER_ID: { OBJTP: 'FOL', OBJYR: '26', OBJNO: '1' } }, SO_DOCUMENT_INSERT_API1: {} });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).attachToMaintenanceOrderGos({ maintenanceOrder: '4000001', fileName: 'a.pdf', contentBase64: CONTENT }))
                .rejects.toMatchObject({ status: 502, message: expect.stringMatching(/empty DOC_ID/) });
            expect(f.names()).not.toContain('BINARY_RELATION_CREATE_COMMIT');
        });

        test('a non-numeric order key is sent unpadded', async () => {
            const f = fakeRfc({
                SO_FOLDER_ROOT_ID_GET: { FOLDER_ID: { OBJTP: 'FOL', OBJYR: '26', OBJNO: '1' } },
                SO_DOCUMENT_INSERT_API1: { DOCUMENT_INFO: { DOC_ID: 'DOC1' } }
            });
            const res = await new DmsDocumentAdapter({ rfc: f.rfc }).attachToMaintenanceOrderGos({ maintenanceOrder: 'ORD-A', fileName: 'a.pdf', contentBase64: CONTENT });
            expect(res).toEqual({ ok: true, docId: 'DOC1', orderKey: 'ORD-A' });
        });
    });

    describe('getDocumentDetail and setDocumentStatus', () => {
        test('getDocumentDetail answers 404 on a SAP error and defaults missing lists', async () => {
            const missing = fakeRfc({ BAPI_DOCUMENT_GETDETAIL2: sapError('Document not found') });
            await expect(new DmsDocumentAdapter({ rfc: missing.rfc }).getDocumentDetail({ documentNumber: 'X' }))
                .rejects.toMatchObject({ status: 404, message: 'Document not found' });
            const bare = fakeRfc({ BAPI_DOCUMENT_GETDETAIL2: {} });
            await expect(new DmsDocumentAdapter({ rfc: bare.rfc }).getDocumentDetail({ documentNumber: 'X' }))
                .resolves.toEqual({ documentData: {}, files: [], objectLinks: [] });
        });

        test('setDocumentStatus rolls back and does not commit when SAP refuses the status', async () => {
            const f = fakeRfc({ BAPI_DOCUMENT_SETSTATUS: sapError('Status RE not allowed') });
            await expect(new DmsDocumentAdapter({ rfc: f.rfc }).setDocumentStatus({ documentNumber: 'DWG-1', statusExtern: 're' }))
                .rejects.toMatchObject({ status: 422, message: 'Status RE not allowed' });
            expect(f.names()).toEqual(['BAPI_DOCUMENT_SETSTATUS', 'BAPI_TRANSACTION_ROLLBACK']);
            expect(f.calls[0].params.STATUSEXTERN).toBe('RE');
        });

        test('setDocumentStatus reports SAP_WRITE_NOT_CONFIRMED when BAPI_TRANSACTION_COMMIT throws or returns an error', async () => {
            for (const commit of [() => Promise.reject(new Error('no answer')), sapError('Update terminated')]) {
                const f = fakeRfc({ BAPI_DOCUMENT_SETSTATUS: {}, BAPI_TRANSACTION_COMMIT: commit });
                await expect(new DmsDocumentAdapter({ rfc: f.rfc }).setDocumentStatus({ documentNumber: 'DWG-1', statusExtern: 'RE' }))
                    .rejects.toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', documentNumber: 'DWG-1' });
                expect(f.names()).toEqual(['BAPI_DOCUMENT_SETSTATUS', 'BAPI_TRANSACTION_COMMIT']);
            }
        });
    });
});
