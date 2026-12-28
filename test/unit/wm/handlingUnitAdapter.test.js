'use strict';

const { HandlingUnitAdapter, listRow, detailHeader, detailItem, hierRows, adapter } = require('./handlingUnitAdapterHelper');

describe('HandlingUnitAdapter.list', () => {
  it('maps a monitor row and reports counts', async () => {
    const { a, calls } = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '1', results: [listRow] }]]);
    const r = await a.list({ plant: '1010' });
    expect(r).toMatchObject({ TotalCount: 1, SapCount: 1, Truncated: false });
    expect(r.Items[0]).toMatchObject({
      HandlingUnitExternalID: '1000000000', HandlingUnitIDChar32: '005056B40AF61FE08DD83C72B2D7F7F0',
      PackagingMaterial: '2000000042', GrossWeight: 209.2, NetWeight: 200, WeightUnit: 'KG', CreatedByUser: 'SAP_USER_01'
    });
    expect(calls[0].query).toContain('$inlinecount=allpages');
  });

  it('reads only `limit` rows and reports Truncated; the default stays the 1000 cap', async () => {
    const { a, calls } = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '500', results: [listRow] }]]);
    const r = await a.list({ limit: 1 });
    expect(r).toMatchObject({ TotalCount: 1, SapCount: 500, Truncated: true });
    expect(calls[0].query).toContain('$top=1&');
    const d = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '1', results: [listRow] }]]);
    await d.a.list({});
    expect(d.calls[0].query).toContain('$top=1000');
    const big = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '1', results: [listRow] }]]);
    await big.a.list({ limit: 99999 });
    expect(big.calls[0].query).toContain('$top=1000');
  });

  it('fills a blank header Plant/StorageLocation from the first HU item (lowest HandlingUnitItem)', async () => {
    const blankHeader = { ...listRow, HandlingUnitExternalID: '2000020330', Plant: '', StorageLocation: '' };
    const { a, calls } = adapter([
      ['I_HandlingUnitItemCombined', { results: [
        { HandlingUnitExternalID: '2000020330', HandlingUnitItem: '000002', Plant: '1120', StorageLocation: 'CS99' },
        { HandlingUnitExternalID: '2000020330', HandlingUnitItem: '000001', Plant: '1120', StorageLocation: 'CS02' }
      ] }],
      ['C_HANDLINGUNITMONITOR_CDS', { __count: '1', results: [blankHeader] }]
    ]);
    const r = await a.list({});
    expect(r.Items[0]).toMatchObject({ HandlingUnitExternalID: '2000020330', Plant: '1120', StorageLocation: 'CS02' });
    expect(calls.some((c) => c.path.includes('I_HandlingUnitItemCombined'))).toBe(true);
  });

  it('does not read HU items when the header already carries Plant and StorageLocation', async () => {
    const full = { ...listRow, Plant: '1010', StorageLocation: 'ST01' };
    const { a, calls } = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '1', results: [full] }]]);
    const r = await a.list({});
    expect(r.Items[0]).toMatchObject({ Plant: '1010', StorageLocation: 'ST01' });
    expect(calls.some((c) => c.path.includes('I_HandlingUnitItemCombined'))).toBe(false);
  });

  it('builds every filter and rejects an unsafe value with 400 before any SAP call', async () => {
    const { a, calls } = adapter([['C_HANDLINGUNITMONITOR_CDS', { __count: '0', results: [] }]]);
    await a.list({ plant: '1010', storageLocation: 'ST01', warehouse: 'W1', packagingMaterial: '2000000042', handlingUnitExternalID: '1000000000' });
    expect(calls[0].query).toContain("$filter=Warehouse eq 'W1' and PackagingMaterial eq '2000000042' and HandlingUnitExternalID eq '1000000000'");
    expect(calls[1].query).toContain("$filter=((Plant eq '1010') or StorageLocation eq 'ST01') and HandlingUnitExternalID eq '1000000000'");
    await a.list({ handlingUnitExternalID: '1000000000' });
    expect(calls[2].query).toContain("$filter=HandlingUnitExternalID eq '1000000000'");
    await expect(a.list({ plant: "1010' or '1'='1" })).rejects.toMatchObject({ status: 400 });
  });
});

describe('HandlingUnitAdapter.detail', () => {
  // detail() reads items (nav), header (API), then resolves Char32/Origin from the monitor. Order: most specific first.
  const detailRoutes = [
    ['to_HandlingUnitItem', { results: [detailItem] }],
    ['C_HANDLINGUNITMONITOR_CDS', { results: [{
      HandlingUnitIDChar32: '005056B40AF61FE08DD83C72B2D7F7F0',
      HandlingUnitOrigin: 'ERP',
      PackagingMaterialName: 'Pallet',
      HandlingUnitProcessStatusText: 'Active',
      HandlingUnitReferenceDocName: 'Inbound Delivery'
    }] }],
    ['API_HANDLING_UNIT', detailHeader]
  ];

  it('reads header plus items and maps weights, item material and enriched fields', async () => {
    const { a } = adapter(detailRoutes);
    const r = await a.detail({ handlingUnitExternalID: '1000000000' });
    expect(r).toMatchObject({
      HandlingUnitExternalID: '1000000000',
      GrossWeight: 209.2,
      TareWeight: 9.2,
      PackingObjectKey: '000002000000',
      PackagingMaterialName: 'Pallet',
      StatusText: 'Active',
      ReferenceDocumentType: 'Inbound Delivery'
    });
    expect(r.Items).toHaveLength(1);
    expect(r.Items[0]).toMatchObject({
      HandlingUnitItem: '1',
      Material: '4000000002',
      MaterialName: 'HEEP',
      Plant: '1130',
      StorageLocation: 'FG01',
      Batch: 'HE1P250001',
      Quantity: 200,
      Unit: 'KG'
    });
  });

  it('resolves HandlingUnitIDChar32 / Origin from the monitor so the tree loads on a deep link', async () => {
    const { a, calls } = adapter(detailRoutes);
    const r = await a.detail({ handlingUnitExternalID: '1000000000' });
    expect(r).toMatchObject({ HandlingUnitIDChar32: '005056B40AF61FE08DD83C72B2D7F7F0', HandlingUnitOrigin: 'ERP' });
    expect(calls.some((c) => c.path.includes('C_HANDLINGUNITMONITOR_CDS') && c.query.includes("HandlingUnitExternalID eq '1000000000'"))).toBe(true);
  });

  it('starts the three SAP reads together', async () => {
    let running = 0;
    let most = 0;
    const client = { get: async (path) => {
      most = Math.max(most, running += 1);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      return { data: { d: detailRoutes.find(([match]) => path.includes(match))[1] } };
    } };
    await new HandlingUnitAdapter({ client }).detail({ handlingUnitExternalID: '1000000000' });
    expect(most).toBe(3);
  });

  it('404 when the handling unit is not found', async () => {
    const { a } = adapter([['API_HANDLING_UNIT', {}]]);
    await expect(a.detail({ handlingUnitExternalID: '9999999999' })).rejects.toMatchObject({ status: 404 });
  });

  it('turns SAP\'s technical 404 (deleted HU) into a clear 404 message', async () => {
    // Live shape after a delete (HU 2000020251, 2026-10-06): S4HttpClient rejects with status 404 and SAP's segment text.
    const client = { get: async () => { throw Object.assign(new Error("S/4HANA GET … failed: HTTP 404 - Resource not found for segment 'HandlingUnitType'"), { status: 404 }); } };
    const a = new HandlingUnitAdapter({ client });
    await expect(a.detail({ handlingUnitExternalID: '2000020251' })).rejects.toMatchObject({
      status: 404, message: 'Handling unit 2000020251 was not found in SAP (it may have been deleted)'
    });
  });

  it('400 when the handling unit id is missing', async () => {
    const { a } = adapter([]);
    await expect(a.detail({})).rejects.toMatchObject({ status: 400 });
  });
});

describe('HandlingUnitAdapter.hierarchy', () => {
  it('maps the packing tree with node / parent / level', async () => {
    const { a, calls } = adapter([['UI_HANDLINGUNITHIERNODE', { results: hierRows }]]);
    const r = await a.hierarchy({ handlingUnitIDChar32: '005056B40AF61FE08DD83C72B2D7F7F0' });
    expect(r.TotalCount).toBe(2);
    expect(r.Nodes[0]).toMatchObject({ Node: '0000000007', ParentNode: '', HierarchyLevel: 0, PackagingMaterial: '2000000042' });
    expect(r.Nodes[1]).toMatchObject({ Node: '0000000007000001', ParentNode: '0000000007', HierarchyLevel: 1, Product: '4000000002', Quantity: 200, Unit: 'KG' });
    expect(calls[0].path).toContain("P_HandlingUnitOrigin='ERP',P_HandlingUnitIDChar32='005056B40AF61FE08DD83C72B2D7F7F0'");
  });

  it('400 on a malformed char32 id', async () => {
    const { a } = adapter([]);
    await expect(a.hierarchy({ handlingUnitIDChar32: 'nothex' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('HandlingUnitAdapter.valueHelp', () => {
  it('maps the plant value-help set to key/text (plant codes kept unstripped)', async () => {
    const { a, calls } = adapter([['C_PlantVH', { results: [{ Plant: '0001', PlantName: 'Werk 0001' }, { Plant: '1120', PlantName: 'Plant 1120' }] }]]);
    const r = await a.valueHelp({ kind: 'plant' });
    expect(r.Items).toEqual([{ key: '0001', text: 'Werk 0001' }, { key: '1120', text: 'Plant 1120' }]);
    expect(calls[0].path).toContain('C_PlantVH');
  });

  it('maps the status value-help set with its own field names', async () => {
    const { a } = adapter([['C_HandlingUnitStatusVH', { results: [{ HandlingUnitStat: 'A', HandlingUnitStatusName: 'Planned' }] }]]);
    const r = await a.valueHelp({ kind: 'status' });
    expect(r.Items).toEqual([{ key: 'A', text: 'Planned' }]);
  });

  it('accepts a mixed-case kind (shippingPoint) — case is normalized', async () => {
    const { a } = adapter([['C_ShippingPointVH', { results: [{ ShippingPoint: '0001', ShippingPointName: 'SP 0001' }] }]]);
    const r = await a.valueHelp({ kind: 'shippingPoint' });
    expect(r.Items).toEqual([{ key: '0001', text: 'SP 0001' }]);
  });

  it('400 on an unknown value-help kind, before any SAP call', async () => {
    const { a, calls } = adapter([]);
    await expect(a.valueHelp({ kind: 'bogus' })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });
});

describe('HandlingUnitAdapter.statusKpis', () => {
  it('returns the total and one count per status code', async () => {
    const client = {
      get: async () => ({ data: { d: { results: [{ HandlingUnitStat: 'A', HandlingUnitStatusName: 'Planned' }, { HandlingUnitStat: 'B', HandlingUnitStatusName: 'Active' }] } } }),
      getText: async (path, { query } = {}) => (!query ? '17462' : /'A'/.test(decodeURIComponent(query)) ? '1124' : '7588')
    };
    const r = await new HandlingUnitAdapter({ client }).statusKpis();
    expect(r.Total).toBe(17462);
    expect(r.Items).toEqual([{ code: 'A', name: 'Planned', count: 1124 }, { code: 'B', name: 'Active', count: 7588 }]);
  });
});

describe('HandlingUnitAdapter.serials', () => {
  // SER06 (VENUM) -> OBKNR -> OBJK (SERNR, MATNR, EQUNR). VENUM is left-padded to 10 before the read.
  function rfc(ser06, objk) {
    const calls = [];
    return {
      calls,
      readTable: async (table, fields, where) => {
        calls.push({ table, where: where.join(' ') });
        return table === 'SER06' ? ser06 : objk;
      }
    };
  }

  it('maps serials for a handling unit (SER06 -> OBJK)', async () => {
    const r = rfc([{ OBKNR: '48066', VENUM: '0000021192' }], [{ OBKNR: '48066', SERNR: 'SR-01', MATNR: '000000008000007113', EQUNR: '000000000010015824' }]);
    const out = await new HandlingUnitAdapter({ rfc: r }).serials({ handlingUnitInternalNumber: '21192' });
    expect(out.Items).toEqual([{ SerialNumber: 'SR-01', Material: '8000007113', Equipment: '10015824' }]);
    expect(r.calls[0]).toMatchObject({ table: 'SER06', where: "VENUM = '0000021192'" });
  });

  it('returns no serials (and skips OBJK) when SER06 is empty', async () => {
    const r = rfc([], [{ OBKNR: 'x', SERNR: 'NOPE' }]);
    const out = await new HandlingUnitAdapter({ rfc: r }).serials({ handlingUnitInternalNumber: '21184' });
    expect(out.Items).toEqual([]);
    expect(r.calls).toHaveLength(1); // only SER06 was read
  });

  it('400 on a non-numeric internal number, before any RFC', async () => {
    const r = rfc([], []);
    await expect(new HandlingUnitAdapter({ rfc: r }).serials({ handlingUnitInternalNumber: 'abc' })).rejects.toMatchObject({ status: 400 });
    expect(r.calls).toHaveLength(0);
  });
});

describe('HandlingUnitAdapter.labels (batched material + first serial join)', () => {
  // Combined-item rows (I_HandlingUnitItemCombined) + SER06/OBJK, as the live join returns them.
  const items = [
    { HandlingUnitExternalID: 'A', HandlingUnitItem: '000002', Material: 'M2', MaterialName: 'Valve', HandlingUnitNumberOfSerialNumb: '0', HandlingUnitInternalID: '0000000001' },
    { HandlingUnitExternalID: 'A', HandlingUnitItem: '000001', Material: 'M1', MaterialName: 'Pump', HandlingUnitNumberOfSerialNumb: '0', HandlingUnitInternalID: '0000000001' },
    { HandlingUnitExternalID: 'B', HandlingUnitItem: '000001', Material: 'M3', MaterialName: 'Motor', HandlingUnitNumberOfSerialNumb: '1', HandlingUnitInternalID: '0000021496' }
  ];
  function build() {
    const calls = { client: [], rfc: [] };
    const client = {
      get: async (path, { query } = {}) => {
        calls.client.push({ path, query: query ? decodeURIComponent(query) : '' });
        return { data: { d: { results: items } } };
      }
    };
    const rfc = {
      readTable: async (table, fields, where) => {
        calls.rfc.push({ table, where: where.join(' ') });
        if (table === 'SER06') return [{ OBKNR: 'OB1', VENUM: '0000021496' }];
        return [{ OBKNR: 'OB1', SERNR: 'SR-B' }]; // OBJK
      }
    };
    return { a: new HandlingUnitAdapter({ client, rfc }), calls };
  }

  it('returns first-item material (+N more) and first serial, reading serials only for HUs that have them', async () => {
    const { a, calls } = build();
    const out = await a.labels({ handlingUnitExternalIDs: ['A', 'B', 'C'] });
    expect(out.Items).toEqual([
      { HandlingUnitExternalID: 'A', MaterialName: 'Pump +1 more', SerialNumber: '' }, // first by item no., 2 items
      { HandlingUnitExternalID: 'B', MaterialName: 'Motor', SerialNumber: 'SR-B' },     // serial from SER06->OBJK
      { HandlingUnitExternalID: 'C', MaterialName: '', SerialNumber: '' }               // no items
    ]);
    // one batched combined-item query (<=50 ids), filtered by the HU ids
    expect(calls.client).toHaveLength(1);
    expect(calls.client[0].path).toContain('I_HandlingUnitItemCombined');
    expect(calls.client[0].query).toContain("HandlingUnitExternalID eq 'A'");
    // serials read only for the one HU with a serial count > 0 (VENUM 0000021496), via SER06 then OBJK
    expect(calls.rfc.map((c) => c.table)).toEqual(['SER06', 'OBJK']);
    expect(calls.rfc[0].where).toContain("VENUM = '0000021496'");
  });

  it('rejects more than 2000 ids per call (enumeration/DoS guard), before any SAP call', async () => {
    const { a, calls } = build();
    const tooMany = Array.from({ length: 2001 }, (_, i) => String(i));
    await expect(a.labels({ handlingUnitExternalIDs: tooMany })).rejects.toMatchObject({ status: 400 });
    expect(calls.client).toHaveLength(0);
    expect(calls.rfc).toHaveLength(0);
  });

  it('returns no items and makes no SAP calls for an empty / invalid id list', async () => {
    const { a, calls } = build();
    expect(await a.labels({ handlingUnitExternalIDs: [] })).toEqual({ Items: [] });
    expect(await a.labels({})).toEqual({ Items: [] });
    expect(calls.client).toHaveLength(0);
    expect(calls.rfc).toHaveLength(0);
  });
});

