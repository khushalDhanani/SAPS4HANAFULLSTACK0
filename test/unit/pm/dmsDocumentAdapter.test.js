'use strict';

const DmsDocumentAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');

describe('DmsDocumentAdapter (SAP DMS RFC BAPIs)', () => {
    test('createDocumentInfoRecord calls BAPI_DOCUMENT_CREATE2 + BAPI_TRANSACTION_COMMIT with EQUI link', async () => {
        const calls = [];
        const mockRfc = {
            session: async (fn) => fn(async (name, params) => {
                calls.push({ name, params });
                if (name === 'BAPI_DOCUMENT_CREATE2') {
                    return {
                        DOCUMENTTYPE: 'ZPM',
                        DOCUMENTNUMBER: 'DWG-2026-001',
                        DOCUMENTPART: '000',
                        DOCUMENTVERSION: 'A',
                        RETURN: { TYPE: 'S', MESSAGE: 'Document created' }
                    };
                }
                return {};
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const res = await adapter.createDocumentInfoRecord({
            documentNumber: 'dwg-2026-001',
            documentVersion: 'a',
            description: 'Pump GA',
            equipment: '10000001'
        });
        expect(res).toEqual({
            documentType: 'ZPM',
            documentNumber: 'DWG-2026-001',
            documentPart: '000',
            documentVersion: 'A'
        });
        expect(calls[0].name).toBe('BAPI_DOCUMENT_CREATE2');
        expect(calls[0].params.OBJECTLINKS).toEqual([{ OBJECTTYPE: 'EQUI', OBJECTKEY: '000000000010000001' }]);
        expect(calls[1].name).toBe('BAPI_TRANSACTION_COMMIT');
    });

    test('createDocumentInfoRecord rolls back on BAPI error', async () => {
        const calls = [];
        const mockRfc = {
            session: async (fn) => fn(async (name) => {
                calls.push(name);
                if (name === 'BAPI_DOCUMENT_CREATE2') {
                    return { RETURN: { TYPE: 'E', MESSAGE: 'Document already exists' } };
                }
                return {};
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        await expect(adapter.createDocumentInfoRecord({ documentNumber: 'DWG-1' })).rejects.toThrow('Document already exists');
        expect(calls).toEqual(['BAPI_DOCUMENT_CREATE2', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('createDocumentInfoRecord retries with collision-free number when internal numbering is rejected', async () => {
        const calls = [];
        let attempt = 0;
        const mockRfc = {
            session: async (fn) => fn(async (name, params) => {
                calls.push({ name, docNum: params?.DOCUMENTDATA?.DOCUMENTNUMBER });
                if (name === 'BAPI_DOCUMENT_CREATE2') {
                    attempt += 1;
                    if (attempt === 1) {
                        return { RETURN: { TYPE: 'E', MESSAGE: 'External number assignment required' } };
                    }
                    return {
                        DOCUMENTTYPE: 'ZPM',
                        DOCUMENTNUMBER: params.DOCUMENTDATA.DOCUMENTNUMBER,
                        DOCUMENTPART: '000',
                        DOCUMENTVERSION: '00',
                        RETURN: { TYPE: 'S' }
                    };
                }
                return {};
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const res = await adapter.createDocumentInfoRecord({ documentNumber: '' });
        expect(res.documentNumber).toMatch(/^DRW-\d{8}-[0-9A-F]{8}$/);
        expect(calls[0].docNum).toBe('');
        expect(calls[1].name).toBe('BAPI_TRANSACTION_ROLLBACK');
        expect(calls[2].docNum).toBe(res.documentNumber);
        expect(calls[3].name).toBe('BAPI_TRANSACTION_COMMIT');
    });

    test('getDocumentDetail calls BAPI_DOCUMENT_GETDETAIL2 and returns data/files/links', async () => {
        const mockRfc = {
            call: jest.fn(async () => ({
                DOCUMENTDATA: { DOCUMENTNUMBER: 'DWG-1', DESCRIPTION: 'Pump' },
                DOCUMENTFILES: [{ DOCFILE: 'pump.pdf' }],
                OBJECTLINKS: [{ OBJECTTYPE: 'EQUI', OBJECTKEY: '000000000010000001' }],
                RETURN: { TYPE: 'S' }
            }))
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const res = await adapter.getDocumentDetail({ documentNumber: 'DWG-1' });
        expect(res.documentData.DOCUMENTNUMBER).toBe('DWG-1');
        expect(res.files).toHaveLength(1);
        expect(res.objectLinks).toHaveLength(1);
    });

    test('setDocumentStatus calls BAPI_DOCUMENT_SETSTATUS + BAPI_TRANSACTION_COMMIT', async () => {
        const calls = [];
        const mockRfc = {
            session: async (fn) => fn(async (name, params) => {
                calls.push({ name, params });
                return { RETURN: { TYPE: 'S' } };
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const res = await adapter.setDocumentStatus({ documentNumber: 'DWG-1', statusExtern: 'RE' });
        expect(res).toEqual({ ok: true });
        expect(calls[0].name).toBe('BAPI_DOCUMENT_SETSTATUS');
        expect(calls[1].name).toBe('BAPI_TRANSACTION_COMMIT');
    });

    describe('createDocumentInfoRecord and a second attempt', () => {
        const run = async ({ create = [], commit = () => ({}) }) => {
            const creates = [];
            const adapter = new DmsDocumentAdapter({ rfc: { session: async (fn) => fn(async (name, params) => {
                if (name === 'BAPI_DOCUMENT_CREATE2') {
                    creates.push(params.DOCUMENTDATA.DOCUMENTNUMBER);
                    return create[creates.length - 1] || { DOCUMENTNUMBER: '0000000000000010000000007', RETURN: { TYPE: 'S' } };
                }
                return name === 'BAPI_TRANSACTION_COMMIT' ? commit(creates.length) : {};
            }) } });
            const result = await adapter.createDocumentInfoRecord({ documentNumber: '' }).catch((e) => e);
            return { creates, result };
        };
        const numberingRefused = { RETURN: { TYPE: 'E', MESSAGE: 'Only external numbering' } };
        const dropped = () => { throw Object.assign(new Error('connection closed'), { code: 'RFC_COMMUNICATION_FAILURE' }); };
        const notConfirmed = { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, message: expect.stringMatching(/NOT confirmed. Check it in SAP before/) };

        test('SAP refused its own numbering: one more create with a generated number', async () => {
            const { creates, result } = await run({ create: [numberingRefused] });
            expect(creates).toEqual(['', expect.stringMatching(/^DRW-/)]);
            expect(result.documentNumber).toBe('10000000007');
        });

        test.each([
            ['connection dropped during COMMIT', dropped],
            ['COMMIT refused', () => ({ RETURN: { TYPE: 'A', MESSAGE: 'Update terminated' } })]
        ])('%s: no second create, and the error names the document', async (_case, commit) => {
            const { creates, result } = await run({ commit });
            expect(creates).toHaveLength(1);
            expect(result).toMatchObject({ ...notConfirmed, documentNumber: '10000000007' });
        });

        test('COMMIT lost on the second create is not confirmed either', async () => {
            const { creates, result } = await run({ create: [numberingRefused], commit: dropped });
            expect(creates).toHaveLength(2);
            expect(result).toMatchObject(notConfirmed);
        });
    });

    test('createDocumentInfoRecord strips leading zeros from SAP numeric documentNumber', async () => {
        const mockRfc = {
            session: async (fn) => fn(async (name) => {
                if (name === 'BAPI_DOCUMENT_CREATE2') {
                    return {
                        DOCUMENTTYPE: 'ZPM',
                        DOCUMENTNUMBER: '0000000000000010000000007',
                        DOCUMENTPART: '000',
                        DOCUMENTVERSION: '00',
                        RETURN: { TYPE: 'S' }
                    };
                }
                return {};
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const res = await adapter.createDocumentInfoRecord({ documentNumber: '' });
        expect(res.documentNumber).toBe('10000000007');
    });

    test('checkInOriginalFile splits content into DRAO chunks and calls CVAPI_DOC_CHECKIN', async () => {
        const calls = [];
        const mockRfc = {
            session: async (fn) => fn(async (name, params) => {
                calls.push({ name, params });
                return { PSX_MESSAGE: { MSG_TYPE: '', MSG_NO: '000' } };
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const b64 = Buffer.from('hello sap dms').toString('base64');
        const res = await adapter.checkInOriginalFile({
            documentNumber: '10000000008',
            fileName: 'photo.jpg',
            fileExtension: 'JPG',
            contentBase64: b64
        });
        expect(res).toEqual({ ok: true, dappl: 'LIM', fileSize: 13 });
        expect(calls[0].name).toBe('CVAPI_DOC_CHECKIN');
        expect(calls[0].params.PF_DOKNR).toBe('0000000000000010000000008');
        expect(calls[0].params.PF_CONTENT_PROVIDE).toBe('TBL');
        expect(calls[0].params.PT_FILES_X[0].DAPPL).toBe('LIM');
        expect(calls[0].params.PT_CONTENT).toHaveLength(1);
        expect(calls[1].name).toBe('BAPI_TRANSACTION_COMMIT');
    });

    test('attachToMaintenanceOrderGos attaches file to BUS2007 order via GOS RFCs', async () => {
        const calls = [];
        const mockRfc = {
            session: async (fn) => fn(async (name, params) => {
                calls.push({ name, params });
                if (name === 'SO_FOLDER_ROOT_ID_GET') {
                    return { FOLDER_ID: { OBJTP: 'FOL', OBJYR: '40', OBJNO: '000000000004' } };
                }
                if (name === 'SO_DOCUMENT_INSERT_API1') {
                    return { DOCUMENT_INFO: { DOC_ID: 'FOL40000000000004EXT49000000000001' } };
                }
                return {};
            })
        };
        const adapter = new DmsDocumentAdapter({ rfc: mockRfc });
        const b64 = Buffer.from('gos attachment').toString('base64');
        const res = await adapter.attachToMaintenanceOrderGos({
            maintenanceOrder: '4000056007',
            fileName: 'drawing.pdf',
            description: 'TAG-1',
            contentBase64: b64
        });
        expect(res.ok).toBe(true);
        expect(calls.map((c) => c.name)).toEqual([
            'SO_FOLDER_ROOT_ID_GET',
            'SO_DOCUMENT_INSERT_API1',
            'BINARY_RELATION_CREATE_COMMIT'
        ]);
        expect(calls[2].params.OBJ_ROLEA).toEqual({ OBJKEY: '004000056007', OBJTYPE: 'BUS2007' });
        expect(calls[2].params.RELATIONTYPE).toBe('ATTA');
    });
});
