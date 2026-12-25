'use strict';

const { HandlingUnitAdapter, detailHeader, detailItem, adapter } = require('./handlingUnitAdapterHelper');
const HandlingUnitBapiWriter = require('../../../srv/integration/s4hana/wm/HandlingUnitBapiWriter');

const KEY = '00000000002000020166';
const HU = '2000020166';
const ITEM = { handlingUnitExternalID: HU, item: '1', material: '2000000255', quantity: 1, unit: 'NOS', plant: '1120', storageLocation: 'HU01' };
const CREATE = { packagingMaterial: '2000000043', plant: '1120', storageLocation: 'HU01' };

/** Fake RfcClient; `tables` answers readTable by table name (an Error is thrown). */
function rfc({ ret = [], tables = {} } = {}) {
  const call = jest.fn(async (fm) => (fm === 'BAPI_TRANSACTION_COMMIT' ? { RETURN: [] } : { RETURN: ret, HUKEY: KEY }));
  const readTable = jest.fn(async (table) => {
    const rows = tables[table] || [];
    if (rows instanceof Error) throw rows;
    return rows;
  });
  return { call, readTable, session: jest.fn(async (fn) => fn(call)) };
}

describe('handling unit writes: refused before SAP', () => {
  it.each(['create', 'pack', 'unpack', 'remove'])('%s without input answers 400 and opens no SAP session', async (method) => {
    const r = rfc();
    await expect(new HandlingUnitAdapter({ rfc: r })[method]()).rejects.toMatchObject({ status: 400 });
    expect(r.session).not.toHaveBeenCalled();
  });

  it.each([['create', CREATE], ['pack', ITEM], ['unpack', ITEM]])('%s: 403 for a plant outside the user\'s plants', async (method, input) => {
    const r = rfc();
    await expect(new HandlingUnitAdapter({ rfc: r })[method]({ ...input, allowedPlants: ['1130'] })).rejects.toMatchObject({ status: 403, message: 'Not authorized for plant 1120' });
    expect(r.session).not.toHaveBeenCalled();
  });

  it.each([['pack', ITEM], ['unpack', ITEM], ['remove', { handlingUnitExternalID: HU }]])('%s: nothing is sent when the plant of the handling unit cannot be read', async (method, input) => {
    const r = rfc({ tables: { VEKP: new Error('RFC_COMMUNICATION_FAILURE') } });
    await expect(new HandlingUnitAdapter({ rfc: r })[method]({ ...input, allowedPlants: ['1120'] }))
      .rejects.toMatchObject({ status: 502, message: expect.stringContaining('Nothing was changed in SAP.') });
    expect(r.session).not.toHaveBeenCalled();
  });

  it('remove: 403 when SAP does not know the handling unit, so its plant is unknown', async () => {
    const r = rfc();
    await expect(new HandlingUnitAdapter({ rfc: r }).remove({ handlingUnitExternalID: HU, allowedPlants: ['1120'] })).rejects.toMatchObject({ status: 403 });
    expect(r.session).not.toHaveBeenCalled();
  });
});

describe('handling unit writes: SAP answers', () => {
  it('a refusal without a text names the message class and number, and nothing is committed', async () => {
    const r = rfc({ ret: [{ TYPE: 'A', ID: 'HUGENERAL', NUMBER: '042', MESSAGE: '' }] });
    await expect(new HandlingUnitAdapter({ rfc: r }).pack(ITEM)).rejects.toMatchObject({ status: 422, message: 'Pack handling unit item: HUGENERAL 042' });
    expect(r.call).toHaveBeenCalledTimes(1);
  });

  it('create: committed but not found afterwards is not reported as created', async () => {
    await expect(new HandlingUnitAdapter({ rfc: rfc() }).create(CREATE)).rejects.toMatchObject({
      status: 502, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, documentNumber: HU, message: expect.stringContaining('NOT confirmed')
    });
  });

  it.each([['create', CREATE, false], ['pack', ITEM, false], ['unpack', ITEM, false], ['remove', { handlingUnitExternalID: HU }, true]])('%s works on the writer alone, without the adapter and its caches', async (method, input, gone) => {
    const vekp = { VENUM: '0000021400', EXIDV: KEY, VHILM: '', WERKS: '1120', LGORT: 'HU01', STATUS: '', INHALT: '' };
    const r = rfc({ tables: { VEKP: gone ? [] : [vekp] } });
    await expect(new HandlingUnitBapiWriter({ rfc: r })[method](input)).resolves.toMatchObject({ HandlingUnitExternalID: HU, Deleted: gone });
    expect(r.call).toHaveBeenCalledTimes(2);
  });
});

describe('handling unit reads: error paths', () => {
  it.each([['detail', 400], ['hierarchy', 400], ['serials', 400], ['valueHelp', 400]])('%s without input answers %i before any SAP call', async (method, status) => {
    const { a, calls } = adapter([]);
    a.rfc.readTable = jest.fn();
    await expect(a[method]()).rejects.toMatchObject({ status });
    expect(calls).toEqual([]);
  });

  it('labels without input reads nothing', async () => {
    const { a, calls } = adapter([]);
    await expect(a.labels()).resolves.toEqual({ Items: [] });
    expect(calls).toEqual([]);
  });

  it('an answer without a body counts as not found, not as a crash', async () => {
    const a = new HandlingUnitAdapter({ client: { get: async () => ({}) }, rfc: rfc() });
    await expect(a.detail({ handlingUnitExternalID: HU })).rejects.toMatchObject({ status: 404 });
  });

  it('detail: an SAP failure other than 404 is not shown as "not found"', async () => {
    const client = { get: async () => { throw Object.assign(new Error('Service unavailable'), { status: 503 }); } };
    await expect(new HandlingUnitAdapter({ client, rfc: rfc() }).detail({ handlingUnitExternalID: HU })).rejects.not.toMatchObject({ status: 404 });
  });

  it.each([[['1130'], 'resolves'], [['1010'], 'rejects']])('detail: without a header plant the first item\'s plant decides (%j %s)', async (allowedPlants, outcome) => {
    const { a } = adapter([['to_HandlingUnitItem', { results: [detailItem] }], ['HandlingUnitExternalID=', { ...detailHeader, Plant: '' }]]);
    const run = expect(a.detail({ handlingUnitExternalID: '1000000000', allowedPlants }))[outcome];
    await run.toMatchObject(outcome === 'resolves' ? { Plant: '1130' } : { status: 403 });
  });

  it('serials: a failed SAP read is an error, never an empty list', async () => {
    const a = new HandlingUnitAdapter({ client: {}, rfc: rfc({ tables: { SER06: new Error('no authorization') } }) });
    await expect(a.serials({ handlingUnitInternalNumber: '21400' })).rejects.toMatchObject({ status: 502, message: 'Read SER06 serials for HU 0000021400: no authorization' });
  });

  it('serials: rows without a serial number are left out', async () => {
    const r = rfc({ tables: { SER06: [{ OBKNR: '1' }, { OBKNR: '2' }], OBJK: [{ SERNR: '', MATNR: '1' }, { SERNR: 'S1', MATNR: '0007', EQUNR: '' }] } });
    await expect(new HandlingUnitAdapter({ client: {}, rfc: r }).serials({ handlingUnitInternalNumber: '21400' })).resolves.toEqual({ Items: [{ SerialNumber: 'S1', Material: '7', Equipment: '' }] });
    expect(r.readTable).toHaveBeenLastCalledWith('OBJK', expect.any(Array), ["( OBKNR = '1'", "OR OBKNR = '2'", ')']);
  });
});
