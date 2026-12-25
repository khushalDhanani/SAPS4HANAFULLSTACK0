'use strict';

/**
 * srv/integration/s4hana/sd/sales-inquiry/salesInquiryCatalogReader.js (readiness M-E): material scope and query
 * mapping, inquiry-type fallback from the factsheet to the worklist service and its error status, the standard-list
 * cache, material description resolution and units of measure. Remote services are fakes; nothing reaches SAP.
 */

jest.mock('../../../srv/integration/s4hana/SapRequestContext', () => ({
  runRemoteService: jest.fn((service, query) => service.run(query)),
  currentCacheScope: jest.fn(() => 'sid:test')
}));
jest.mock('../../../srv/integration/s4hana/s4Config', () => ({ getSalesMaterialTypes: jest.fn(() => ['ZFRT']) }));

const s4Config = require('../../../srv/integration/s4hana/s4Config');
const reader = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryCatalogReader');

const svc = (answer) => ({ run: jest.fn(async () => (typeof answer === 'function' ? answer() : answer)) });
const fail = (props) => () => { throw Object.assign(new Error(props.message || 'SAP failed'), props); };
const adapter = (services = {}) => Object.assign({
  init: jest.fn(async () => {}),
  inquiryTypesCache: new Map(),
  materialResolutionCache: new Map(),
  masterDataCache: new Map()
}, services, reader);
const where = (q) => JSON.stringify(q.SELECT.where);
const sentQuery = (service) => service.run.mock.calls[0][0];
const capQuery = (select) => ({ SELECT: select });

describe('getMaterials', () => {
  test('503 when the factsheet service is not connected', async () => {
    await expect(adapter().getMaterials()).rejects.toMatchObject({ status: 503 });
  });

  test('without a query: scoped to the configured material types, MaterialName filled from the text', async () => {
    const fs = svc([{ Material: 'FG1', Material_Text: 'Bike' }, { Material: 'FG2', MaterialName: 'Own name' }, { Material: 'FG3' }]);
    const res = await adapter({ s4hanaFS: fs }).getMaterials();
    expect(res.map((m) => m.MaterialName)).toEqual(['Bike', 'Own name', '']);
    expect(where(sentQuery(fs))).toBe(JSON.stringify(['(', { ref: ['MaterialType'] }, '=', { val: 'ZFRT' }, ')']));
  });

  test('falls back to ZFRT/FERT when the configuration throws', async () => {
    s4Config.getSalesMaterialTypes.mockImplementationOnce(() => { throw new Error('no config'); });
    const fs = svc([]);
    await adapter({ s4hanaFS: fs }).getMaterials();
    expect(where(sentQuery(fs))).toContain('"FERT"');
    expect(where(sentQuery(fs))).toContain('"or"');
  });

  test('user filter on MaterialName is mapped to Material_Text and combined with the scope; paging and count kept', async () => {
    const fs = svc([]);
    fs.run.mockResolvedValueOnce({ value: [{ Material: 'FG1' }], $count: 7 });
    const userWhere = [{ func: 'contains', args: [{ ref: ['MaterialName'] }, { val: 'bi' }] }, 'and', { xpr: [{ ref: ['MaterialName'] }, '!=', { val: 'x' }] }];
    const res = await adapter({ s4hanaFS: fs }).getMaterials(capQuery({ where: userWhere, limit: { rows: { val: 20 }, offset: { val: 40 } }, count: true }));
    const q = sentQuery(fs);
    expect(where(q)).toContain('Material_Text');
    expect(where(q)).not.toContain('MaterialName');
    expect(where(q)).toContain('ZFRT');
    expect(q.SELECT.limit).toMatchObject({ rows: { val: 20 }, offset: { val: 40 } });
    expect(q.SELECT.count).toBe(true);
    expect(res.$count).toBe(7);
  });

  test('a query without filter keeps the scope; plain-number limit; a negative limit is ignored', async () => {
    const fs = svc({ d: { results: [] } });
    await adapter({ s4hanaFS: fs }).getMaterials(capQuery({ limit: { rows: 5 } }));
    expect(sentQuery(fs).SELECT.limit).toMatchObject({ rows: { val: 5 } });
    expect(where(sentQuery(fs))).toContain('ZFRT');
    const fs2 = svc([]);
    await adapter({ s4hanaFS: fs2 }).getMaterials(capQuery({ where: [], limit: { rows: -1 } }));
    expect(sentQuery(fs2).SELECT.limit).toBeUndefined();
  });

  test.each([
    [{ status: 403 }, 403],
    [{ code: 'ECONNRESET' }, 502]
  ])('SAP error %j becomes status %s with a clear message', async (props, status) => {
    await expect(adapter({ s4hanaFS: svc(fail(props)) }).getMaterials())
      .rejects.toMatchObject({ status, message: expect.stringMatching(/^Finished Goods materials could not be read from SAP S\/4HANA/) });
  });
});

describe('getInquiryTypes', () => {
  const FS_ROW = { SalesDocumentType: 'IN', SalesDocumentType_Text: 'Inquiry', SDDocumentCategory: 'A', IsLocked: '', ScreenSequenceGroup: 'AN' };

  test('503 when neither SD service is connected', async () => {
    await expect(adapter().getInquiryTypes()).rejects.toMatchObject({ status: 503 });
  });

  test('maps factsheet rows as SAP returns them, derives status, and caches the standard list', async () => {
    const fs = svc([FS_ROW, { SalesDocumentType: 'ZIN', SalesDocumentType_Text: 'Locked', IsLocked: true }]);
    const a = adapter({ s4hanaFS: fs });
    const res = await a.getInquiryTypes();
    expect(res[0]).toMatchObject({ SalesDocumentType: 'IN', SalesDocumentTypeName: 'Inquiry', SDDocumentCategoryName: 'Inquiry', IsActive: true, StatusText: 'Active', StatusState: 'Success', ScreenSequenceGroup: 'AN', NumberRangeForIntIDAssignment: null });
    expect(res[1]).toMatchObject({ SDDocumentCategory: 'A', IsActive: false, StatusText: 'Inactive', StatusState: 'Warning' });
    await a.getInquiryTypes();
    expect(fs.run).toHaveBeenCalledTimes(1);
  });

  test('a paged query is not cached and passes the limit to both services', async () => {
    const fs = svc([]);
    const wl = svc([{ SalesInquiryType: 'IN', SalesInquiryType_Text: 'Inquiry WL', IsLocked: 'X' }]);
    const a = adapter({ s4hanaFS: fs, s4hanaWL: wl });
    const q = capQuery({ limit: { rows: { val: 10 }, offset: 5 }, count: true });
    const res = await a.getInquiryTypes(q);
    expect(res).toEqual([expect.objectContaining({ SalesDocumentType: 'IN', SalesDocumentType_Text: 'Inquiry WL', IsLocked: 'X', IsActive: false })]);
    expect(sentQuery(fs).SELECT.limit).toMatchObject({ rows: { val: 10 }, offset: { val: 5 } });
    expect(sentQuery(wl).SELECT).toMatchObject({ limit: { rows: { val: 10 } }, count: true });
    expect(a.inquiryTypesCache.size).toBe(0);
  });

  test('a factsheet error falls back to the worklist; worklist text name field used', async () => {
    const wl = svc({ value: [{ SalesInquiryType: 'AF', SalesDocumentTypeName: 'Inquiry AF' }] });
    const res = await adapter({ s4hanaFS: svc(fail({ message: 'FS down' })), s4hanaWL: wl }).getInquiryTypes();
    expect(res).toEqual([expect.objectContaining({ SalesDocumentType: 'AF', SalesDocumentType_Text: 'Inquiry AF' })]);
  });

  test('both services failing: 502 naming both; an authorization failure keeps its 403', async () => {
    await expect(adapter({ s4hanaFS: svc(fail({ message: 'FS down' })), s4hanaWL: svc(fail({ message: 'WL down' })) }).getInquiryTypes())
      .rejects.toMatchObject({ status: 502, message: 'Sales inquiry types could not be read from SAP S/4HANA (SD_F2369_INQY_FS_SRV: FS down; SD_F2370_INQY_WL_SRV: WL down).' });
    await expect(adapter({ s4hanaFS: svc(fail({ message: 'FS down' })), s4hanaWL: svc(fail({ status: 403, message: 'Forbidden' })) }).getInquiryTypes())
      .rejects.toMatchObject({ status: 403 });
  });

  test('no rows and no error returns [] and caches nothing', async () => {
    const a = adapter({ s4hanaWL: svc({ d: { results: [] } }) });
    await expect(a.getInquiryTypes()).resolves.toEqual([]);
    expect(a.inquiryTypesCache.size).toBe(0);
  });
});

describe('resolveMaterial', () => {
  test.each([[''], ['  '], [null]])('%j resolves to empty without SAP', async (input) => {
    const a = adapter({ s4hanaFS: svc([]) });
    await expect(a.resolveMaterial(input)).resolves.toBe('');
    expect(a.init).not.toHaveBeenCalled();
  });

  test('a material number is returned as given', async () => {
    await expect(adapter().resolveMaterial(' 000000000000000012 ')).resolves.toBe('000000000000000012');
  });

  test('a description resolves through SAP once, then from the cache', async () => {
    const fs = svc([{ Material: 'FG1' }]);
    const a = adapter({ s4hanaFS: fs });
    await expect(a.resolveMaterial('Bike')).resolves.toBe('FG1');
    await expect(a.resolveMaterial('Bike')).resolves.toBe('FG1');
    expect(fs.run).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['no match', svc([])],
    ['a SAP error', svc(fail({ message: 'down' }))],
    ['no service', undefined]
  ])('%s keeps the input as typed', async (_case, fs) => {
    await expect(adapter({ s4hanaFS: fs }).resolveMaterial('Bike')).resolves.toBe('Bike');
  });
});

describe('getUnitsOfMeasure', () => {
  const UOM = [{ UnitCode: 'ST', ExternalCode: 'PC', ISOCode: 'PCE', Text: 'Piece' }, { UnitCode: 'KG' }, { UnitCode: '' }];

  test('503 when no SD service is connected', async () => {
    await expect(adapter().getUnitsOfMeasure()).rejects.toMatchObject({ status: 503 });
  });

  test('maps codes, drops empty ones, caches per scope and entity', async () => {
    const wl = svc(UOM);
    const a = adapter({ s4hanaWL: wl, s4hanaSO: svc([]) });
    const res = await a.getUnitsOfMeasure();
    expect(res).toEqual([
      { UnitOfMeasure: 'PC', UnitOfMeasure_Text: 'Piece', ISOCode: 'PCE' },
      { UnitOfMeasure: 'KG', UnitOfMeasure_Text: 'KG', ISOCode: '' }
    ]);
    expect(sentQuery(wl).SELECT.from.ref[0]).toBe('SD_F2370_INQY_WL_SRV.SAP__UnitsOfMeasure');
    expect(a.masterDataCache.has('uom:sid:test:SD_F2370_INQY_WL_SRV.SAP__UnitsOfMeasure')).toBe(true);
    await a.getUnitsOfMeasure();
    expect(wl.run).toHaveBeenCalledTimes(1);
  });

  test.each([
    [{ preferSo: true }, { s4hanaSO: true, s4hanaWL: true }, 'SD_F1873_SO_WL_SRV.SAP__UnitsOfMeasure', 's4hanaSO'],
    [{ preferSo: true }, { s4hanaWL: true }, 'SD_F2370_INQY_WL_SRV.SAP__UnitsOfMeasure', 's4hanaWL'],
    [{}, { s4hanaSO: true }, 'SD_F1873_SO_WL_SRV.SAP__UnitsOfMeasure', 's4hanaSO']
  ])('options %j with %j read %s', async (options, present, entity, used) => {
    const services = Object.fromEntries(Object.keys(present).map((k) => [k, svc({ value: [] })]));
    await adapter(services).getUnitsOfMeasure(null, options);
    expect(sentQuery(services[used]).SELECT.from.ref[0]).toBe(entity);
  });

  test('an empty answer is not cached; an error without status becomes 502, with status kept', async () => {
    const a = adapter({ s4hanaWL: svc({ d: { results: [] } }) });
    await expect(a.getUnitsOfMeasure()).resolves.toEqual([]);
    expect(a.masterDataCache.size).toBe(0);
    await expect(adapter({ s4hanaWL: svc(fail({ message: 'down' })) }).getUnitsOfMeasure()).rejects.toMatchObject({ status: 502 });
    await expect(adapter({ s4hanaWL: svc(fail({ status: 403 })) }).getUnitsOfMeasure()).rejects.toMatchObject({ status: 403 });
  });

  test('works without a master-data cache', async () => {
    const a = adapter({ s4hanaWL: svc(UOM) });
    a.masterDataCache = null;
    await expect(a.getUnitsOfMeasure()).resolves.toHaveLength(2);
  });
});
