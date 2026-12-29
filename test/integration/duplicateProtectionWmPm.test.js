'use strict';

/**
 * Integration over real HTTP: duplicate protection of handling unit, packing instruction and drawing upload, and
 * resuming a failed upload (scan findings S2, P1 and P2, 2026-12-25). Only SAP is doubled.
 */

const cds = require('@sap/cds');
const HandlingUnitAdapter = require('../../srv/integration/s4hana/wm/HandlingUnitAdapter');
const HandlingUnitBapiWriter = require('../../srv/integration/s4hana/wm/HandlingUnitBapiWriter');
const PackingInstructionAdapter = require('../../srv/integration/s4hana/wm/PackingInstructionAdapter');
const MaintenanceOrderAdapter = require('../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const DmsAdapter = require('../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');

const cdsTest = cds.test(__dirname + '/../../');
cdsTest.defaults.auth = { username: 'khushal', password: '' };

const ATTEMPT = 'saps4hana.tx.TransactionAttempt';
const DRAWING = 'saps4hana.pm.SupplierDrawing';
const AUDIT = 'saps4hana.pm.SupplierDrawingAudit';
const PM = '/odata/v4/maintenance-order';
const CONTENT = Buffer.from('%PDF-1.4 drawing').toString('base64');
const UUID = '6805ca5f-6d9e-1fe1-a08b-000000000001';
const DOC = 'DRW-20261225-0A1B2C3D'; // the app's own numbers have 21 characters

const HU = { packagingMaterial: '2000000041', plant: '1120', storageLocation: 'FG01', content: '' };
const PI = { externalName: 'BOX1', weightUnit: 'KG', components: [{ item: '10', category: 'P', material: '2000000041', targetQty: 1, unit: 'NOS' }], texts: [] };
const DRW = { input: { maintenanceOrder: '4000001', equipment: '', tagNumber: 'TAG-1', documentNumber: '', revision: 'A', supplier: 'Acme', fileName: 'pump.pdf', contentBase64: CONTENT } };

const GATE = { input: { maintenanceOrder: '4000001', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01', items: ['0001'] } };
const FLOWS = [
  { name: 'hu', flow: 'WM_HU_CREATE', url: '/odata/v4/handling-unit/create', body: HU, proto: HandlingUnitAdapter.prototype, method: 'create', result: { HandlingUnitExternalID: '2000020166', Items: [] }, field: 'HandlingUnitExternalID', number: '2000020166', corrected: { ...HU, storageLocation: 'FG02' } },
  { name: 'pi', flow: 'WM_PI_CREATE', url: '/odata/v4/packing-instruction/create', body: PI, proto: PackingInstructionAdapter.prototype, method: 'create', result: { PackingInstructionNumber: '55', PackingInstructionSystemUUID: UUID }, field: 'PackingInstructionNumber', number: '55', corrected: { ...PI, externalName: 'BOX2' } },
  { name: 'drawing', flow: 'PM_DRW_UPLOAD', url: `${PM}/uploadDrawing`, body: DRW, proto: DmsAdapter.prototype, method: 'createDocumentInfoRecord', result: { documentType: 'ZPM', documentNumber: DOC, documentPart: '000', documentVersion: 'A' }, field: 'documentNumber', number: DOC, corrected: { input: { ...DRW.input, documentNumber: 'DOC-2' } } },
  { name: 'gatepass', flow: 'PM_ORD_GATE_PASS', url: `${PM}/requestGatePass`, body: GATE, proto: MaintenanceOrderAdapter.prototype, method: 'createGatePass', result: { reservation: '536300' }, field: 'reservation', number: '536300', corrected: { input: { ...GATE.input, storageLocation: 'MT01' } } }
].map((f) => [f.name, f]);

const attempt = (idempotencyKey) => cds.db.run(cds.ql.SELECT.one.from(ATTEMPT).where({ idempotencyKey }));
const post = (url, body, key) => cdsTest.POST(url, body, key ? { headers: { 'Idempotency-Key': key } } : {})
  .then((r) => ({ status: r.status, data: r.data }), (e) => ({ status: e.response.status, message: e.response.data.error.message, code: e.response.data.error.code }));
const list = async (args = "maintenanceOrder='4000001',tagNumber='',status='',searchQuery=''") => (await cdsTest.GET(`${PM}/listDrawings(${args})`)).data.value;

let checkIn;
let piList;
let piGet;
beforeEach(async () => {
  checkIn = jest.spyOn(DmsAdapter.prototype, 'checkInOriginalFile').mockResolvedValue({ ok: true });
  jest.spyOn(DmsAdapter.prototype, 'isLinkedToOrder').mockResolvedValue(false);
  piList = jest.spyOn(PackingInstructionAdapter.prototype, 'list').mockResolvedValue({ Items: [{ PackingInstructionNumber: '55', PackingInstructionSystemUUID: UUID }] });
  piGet = jest.spyOn(PackingInstructionAdapter.prototype, 'get').mockResolvedValue({ PackingInstructionNumber: '55', PackingInstructionSystemUUID: UUID });
  await cds.db.run(cds.ql.DELETE.from(DRAWING));
  await cds.db.run(cds.ql.DELETE.from(AUDIT));
});
afterEach(() => jest.restoreAllMocks());

describe.each(FLOWS)('%s', (name, { flow, url, body, proto, method, result, field, number, corrected }) => {
  const key = (suffix) => `test-dup-${name}-${suffix}`;
  if (name === 'gatepass') {
    beforeEach(() => {
      jest.spyOn(MaintenanceOrderAdapter.prototype, 'getDetail').mockResolvedValue({ systemStatusText: 'REL', componentsAllowed: true });
      jest.spyOn(MaintenanceOrderAdapter.prototype, 'readGatePass').mockResolvedValue({ reservation: '', items: [] });
    });
  }

  test('created: the same key answers with the same number and does not reach SAP again', async () => {
    const create = jest.spyOn(proto, method).mockResolvedValue(result);
    for (let i = 0; i < 2; i += 1) {
      expect(await post(url, body, key('again'))).toMatchObject({ status: 200, data: { [field]: number } });
    }
    expect(await attempt(key('again'))).toMatchObject({ flow, status: 'CONFIRMED', documentNumber: number });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('no answer from SAP: stays UNCERTAIN with the document number, the same key is refused', async () => {
    const create = jest.spyOn(proto, method).mockImplementation(async () => {
      throw Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: number });
    });
    expect((await post(url, body, key('lost'))).status).toBe(504);
    expect(await attempt(key('lost'))).toMatchObject({ status: 'UNCERTAIN', documentNumber: number });
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 409, message: expect.stringContaining('NOT confirmed') });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('refused by SAP: the corrected form may be sent with the same key', async () => {
    const create = jest.spyOn(proto, method).mockImplementation(async () => { throw Object.assign(new Error('Input is wrong'), { status: 400 }); });
    expect((await post(url, body, key('refused'))).status).toBe(400);
    expect(await attempt(key('refused'))).toMatchObject({ status: 'REJECTED' });
    expect((await post(url, corrected, key('refused'))).status).toBe(400);
    expect(create).toHaveBeenCalledTimes(2);
  });

  test('two parallel requests with one key: SAP is called once', async () => {
    const create = jest.spyOn(proto, method).mockImplementation(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // long enough for the other request to arrive
      return result;
    });
    const statuses = (await Promise.all([post(url, body, key('twice')), post(url, body, key('twice'))])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

const PACK = { handlingUnitExternalID: '2000020166', material: '4000000181', quantity: 1, unit: 'KG', batch: '', plant: '1120', storageLocation: 'FG01' };
const OPERATION = { maintenanceOrder: '4000001', operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'x' };
const COMPONENT = { maintenanceOrder: '4000001', operation: '0010', product: 'A', requiredQuantity: 1, unit: 'KG', plant: '1120', storageLocation: '', itemCategory: 'L' };

describe.each([
  ['WM_HU_PACK', '/odata/v4/handling-unit/pack', PACK, { ...PACK, quantity: 2 }, HandlingUnitAdapter.prototype, 'pack', '2000020166'],
  ['WM_HU_UNPACK', '/odata/v4/handling-unit/unpack', { ...PACK, item: '1' }, { ...PACK, item: '2' }, HandlingUnitAdapter.prototype, 'unpack', '2000020166'],
  ['PM_ORD_ADD_OPERATION', `${PM}/addOperation`, { input: OPERATION }, { input: { ...OPERATION, operation: '0030' } }, MaintenanceOrderAdapter.prototype, 'addOperation', '4000001'],
  ['PM_ORD_ADD_COMPONENT', `${PM}/addComponent`, { input: COMPONENT }, { input: { ...COMPONENT, requiredQuantity: 2 } }, MaintenanceOrderAdapter.prototype, 'addComponent', '4000001']
])('%s', (flow, url, body, changed, proto, method, number) => {
  const key = (suffix) => `test-add-${flow}-${suffix}`;
  let sap;
  beforeEach(() => {
    sap = jest.spyOn(proto, method).mockResolvedValue({});
    jest.spyOn(MaintenanceOrderAdapter.prototype, 'getDetail').mockResolvedValue({ systemStatusText: 'REL', componentsAllowed: true });
  });

  test('saved: a repeat and a changed repeat are told so and do not reach SAP', async () => {
    expect((await post(url, body, key('again'))).status).toBe(200);
    for (const input of [body, changed]) {
      expect(await post(url, input, key('again'))).toMatchObject({ status: 409, code: 'REQUEST_ALREADY_SAVED', message: expect.stringContaining(number) });
    }
    expect(await attempt(key('again'))).toMatchObject({ flow, status: 'CONFIRMED', documentNumber: number });
    expect(sap).toHaveBeenCalledTimes(1);
  });

  test('a retry while the first is still running is refused, and later told that the first was saved', async () => {
    let finish;
    sap.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({}); }));
    const first = post(url, body, key('running'));
    while (!finish) await new Promise((resolve) => { setTimeout(resolve, 10); });
    expect(await post(url, body, key('running'))).toMatchObject({ status: 409, code: 'REQUEST_IN_PROGRESS' });
    finish();
    expect((await first).status).toBe(200);
    expect(await post(url, body, key('running'))).toMatchObject({ code: 'REQUEST_ALREADY_SAVED' });
    expect(sap).toHaveBeenCalledTimes(1);
  });

  test('not confirmed: the code reaches the page and the same key stays refused; an operator can settle it', async () => {
    sap.mockImplementation(async () => { throw Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false }); });
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' });
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 409, code: 'SAP_WRITE_NOT_CONFIRMED' });
    await cds.db.run(cds.ql.UPDATE(ATTEMPT).set({ status: 'RECONCILED_NOT_FOUND' }).where({ idempotencyKey: key('lost') }));
    expect(await post(url, body, key('lost'))).toMatchObject({ status: 409, code: 'REQUEST_SETTLED' });
    expect(sap).toHaveBeenCalledTimes(1);
  });

  test('refused by SAP: the corrected input may be sent with the same key', async () => {
    sap.mockImplementationOnce(async () => { throw Object.assign(new Error('Input is wrong'), { status: 422 }); });
    expect((await post(url, body, key('refused'))).status).toBe(422);
    expect((await post(url, changed, key('refused'))).status).toBe(200);
    expect(sap).toHaveBeenCalledTimes(2);
  });
});

test('a component refused because of the order status may be sent with the same key once the order is released', async () => {
  const sap = jest.spyOn(MaintenanceOrderAdapter.prototype, 'addComponent').mockResolvedValue({});
  const detail = jest.spyOn(MaintenanceOrderAdapter.prototype, 'getDetail');
  const send = () => post(`${PM}/addComponent`, { input: COMPONENT }, 'test-add-component-release');
  detail.mockResolvedValue({ systemStatusText: 'CRTD', statusState: 'Warning', statusLabel: 'Created', componentsAllowed: false });
  expect(await send()).toMatchObject({ status: 409, message: expect.stringContaining('Release the order first') });
  detail.mockRejectedValue(Object.assign(new Error('gateway timeout'), { status: 504 }));
  expect(await send()).toMatchObject({ status: 503, message: expect.stringContaining('NOT posted') });
  expect(await attempt('test-add-component-release')).toMatchObject({ status: 'REJECTED', documentNumber: '' });
  expect(sap).not.toHaveBeenCalled();
  detail.mockResolvedValue({ systemStatusText: 'REL', componentsAllowed: true });
  expect((await send()).status).toBe(200);
  // Saved already, so the order status no longer matters.
  detail.mockResolvedValue({ systemStatusText: 'TECO', statusState: 'Success', statusLabel: 'Technically completed', componentsAllowed: false });
  expect(await send()).toMatchObject({ status: 409, code: 'REQUEST_ALREADY_SAVED' });
  expect(sap).toHaveBeenCalledTimes(1);
});

test('a repeated packing instruction answers with its id for navigation, or only the number when SAP cannot be read', async () => {
  jest.spyOn(PackingInstructionAdapter.prototype, 'create').mockResolvedValue({ PackingInstructionNumber: '55', PackingInstructionSystemUUID: UUID });
  const url = '/odata/v4/packing-instruction/create';
  await post(url, PI, 'test-dup-pi-replay');
  expect((await post(url, PI, 'test-dup-pi-replay')).data).toMatchObject({ PackingInstructionSystemUUID: UUID });
  expect(piGet).toHaveBeenCalledWith({ systemUUID: UUID });
  piList.mockRejectedValue(new Error('SAP is down'));
  expect(await post(url, PI, 'test-dup-pi-replay')).toMatchObject({ status: 200, data: { PackingInstructionNumber: '55' } });
});

describe('SAP saved it but it could not be read back: the result is open, not refused', () => {
  const unconfirmed = { code: 'SAP_WRITE_NOT_CONFIRMED', message: expect.stringContaining('NOT confirmed') };

  test('handling unit, with and without a failing read-back', async () => {
    const answers = { BAPI_HU_CREATE: { HUKEY: '00000000002000020166', RETURN: [] }, BAPI_TRANSACTION_COMMIT: {} };
    const create = (readTable) => new HandlingUnitBapiWriter({ rfc: { session: (fn) => fn(async (fm) => answers[fm]), readTable } }).create(HU);
    await expect(create(async () => { throw new Error('gone'); })).rejects.toMatchObject({ ...unconfirmed, documentNumber: '2000020166' });
    await expect(create(async () => [])).rejects.toMatchObject({ ...unconfirmed, documentNumber: '2000020166' });
  });

  test('packing instruction', async () => {
    piGet.mockRejectedValue(new Error('gone'));
    const adapter = new PackingInstructionAdapter({ client: { post: async () => ({ data: { d: { PackingInstructionSystemUUID: UUID, PackingInstructionNumber: '55' } } }) } });
    await expect(adapter.create(PI)).rejects.toMatchObject({ ...unconfirmed, documentNumber: '55' });
  });
});

describe('drawing upload', () => {
  const url = `${PM}/uploadDrawing`;
  let create;
  beforeEach(() => { create = jest.spyOn(DmsAdapter.prototype, 'createDocumentInfoRecord').mockResolvedValue(FLOWS[2][1].result); });
  const refuseOnce = () => checkIn.mockImplementationOnce(async () => { throw Object.assign(new Error('Storage category not allowed'), { status: 422, $sanitize: false }); });

  test('SAP refused the file: the next try from the same form puts the file into the same document', async () => {
    refuseOnce();
    const refused = await post(url, DRW, 'test-dup-drw-resume');
    expect(refused).toMatchObject({ status: 422, message: expect.stringMatching(new RegExp(`Storage category not allowed.*${DOC}`)) });
    expect(await list()).toEqual([]);

    const again = await post(url, { input: { ...DRW.input, fileName: 'pump2.pdf' } }, 'test-dup-drw-resume');
    expect(again).toMatchObject({ status: 200, data: { documentNumber: DOC, fileName: 'pump2.pdf', status: 'PENDING', dmsSynced: true } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(checkIn).toHaveBeenLastCalledWith(expect.objectContaining({ documentNumber: DOC, documentType: 'ZPM', documentVersion: 'A', fileName: 'pump2.pdf' }));
    expect(await list()).toHaveLength(1);
    expect((await cdsTest.GET(`${PM}/getDrawingContent(drawingId=${again.data.ID},mode='')`)).data.contentBase64).toBe(CONTENT);
  });

  test.each([['another revision', { revision: 'B' }], ['another order', { maintenanceOrder: '4000002' }], ['a number of its own', { documentNumber: 'DOC-2' }], ['another choice of links', { equipment: '10000001', linkEquipment: true }]])('after a refused file, %s needs a document of its own', async (label, change) => {
    refuseOnce();
    const key = `test-dup-drw-${label.replace(/ /g, '-')}`;
    await post(url, DRW, key);
    expect((await post(url, { input: { ...DRW.input, ...change } }, key)).status).toBe(200);
    expect(create).toHaveBeenCalledTimes(2);
  });

  test('an upload without its file is hidden from content and review too', async () => {
    refuseOnce();
    await post(url, DRW, 'test-dup-drw-hidden');
    const { ID } = await cds.db.run(cds.ql.SELECT.one.from(DRAWING).columns('ID'));
    await expect(cdsTest.GET(`${PM}/getDrawingContent(drawingId=${ID},mode='')`)).rejects.toMatchObject({ response: { status: 404 } });
    expect((await post(`${PM}/reviewDrawing`, { drawingId: ID, decision: 'APPROVED', comment: '' })).status).toBe(404);
  });

  test('an unanswered check-in blocks the key and names the document', async () => {
    checkIn.mockImplementation(async () => { throw Object.assign(new Error('the commit is NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: DOC }); });
    expect((await post(url, DRW, 'test-dup-drw-checkin')).status).toBe(504);
    expect(await post(url, DRW, 'test-dup-drw-checkin')).toMatchObject({ status: 409, message: expect.stringContaining(DOC) });
    expect(checkIn).toHaveBeenCalledTimes(1);
  });

  test('a repeat still says that the drawing is not attached to the order', async () => {
    await post(url, DRW, 'test-dup-drw-attach');
    expect((await post(url, DRW, 'test-dup-drw-attach')).data).toMatchObject({ orderAttached: false, status: 'PENDING' });
  });

  test.each([
    ['the file', 1, () => checkIn, 'norow'],
    ['the document', 0, () => create, 'nodoc']
  ])('%s is in SAP but the app cannot record it: not confirmed, and never sent again', async (_label, checkIns, step, suffix) => {
    const tx = cds.db.tx;
    step().mockImplementation(async () => {
      cds.db.tx = () => { cds.db.tx = tx; return Promise.reject(new Error('database gone')); }; // only the next write fails
      return FLOWS[2][1].result;
    });
    const key = `test-dup-drw-${suffix}`;
    expect(await post(url, DRW, key).finally(() => { cds.db.tx = tx; })).toMatchObject({ status: 502, message: expect.stringMatching(new RegExp(`${DOC}.*NOT confirmed`)) });
    expect(await attempt(key)).toMatchObject({ status: 'UNCERTAIN', documentNumber: DOC });
    expect((await post(url, DRW, key)).status).toBe(409);
    expect(create).toHaveBeenCalledTimes(1);
    expect(checkIn).toHaveBeenCalledTimes(checkIns);
  });
});

describe('drawing lists are filtered by the database', () => {
  const row = (n, more = {}) => ({
    ID: cds.utils.uuid(), maintenanceOrder: '4000001', tagNumber: `TAG-${n}`, documentNumber: `DOC-${n}`, revision: 'A', supplier: 'Acme', fileName: `f${n}.pdf`,
    mimeType: 'application/pdf', fileExtension: 'PDF', fileSize: 1, contentBase64: 'QQ==', status: 'PENDING', uploadedAt: new Date(1700000000000 + n * 1000).toISOString(), ...more
  });

  test('order with leading zeros, part of the tag, status and any text field; a percent sign is plain text', async () => {
    await cds.db.run(cds.ql.INSERT.into(DRAWING).entries([row(1), row(2, { supplier: "O'Neil 50% GmbH", status: 'APPROVED' }), row(3, { maintenanceOrder: '4000002' })]));
    const tags = async (order, tag, status, search) => (await list(`maintenanceOrder='${order}',tagNumber='${tag}',status='${status}',searchQuery='${search}'`)).map((r) => r.tagNumber);
    expect(await tags('004000001', '', '', '')).toEqual(['TAG-2', 'TAG-1']);
    expect(await tags('', 'ag-3', '', '')).toEqual(['TAG-3']);
    expect(await tags('4000001', '', 'approved', '')).toEqual(['TAG-2']);
    expect(await tags('4000001', '', '', '50%25')).toEqual(['TAG-2']);
    expect(await tags('4000001', '', 'pending', '%25')).toEqual([]);
    expect(await tags('4000002', '', '', 'doc-1')).toEqual([]);
  });

  test('at most the newest 500 rows come back', async () => {
    await cds.db.run(cds.ql.INSERT.into(DRAWING).entries(Array.from({ length: 501 }, (_, n) => row(n))));
    const rows = await list();
    expect(rows).toHaveLength(500);
    expect(rows[0].tagNumber).toBe('TAG-500');
  });
});
