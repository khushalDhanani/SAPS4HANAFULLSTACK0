'use strict';

/** Quarantine label service over real CAP HTTP (handlers, adapter, reader); only the SAP table read is doubled. DEMO data. */
const cds = require('@sap/cds');
const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');

const { axios } = cds.test(__dirname + '/../../');
const admin = { username: 'khushal', password: '' };
const body = { MaterialDocument: '4900050304', MaterialDocumentYear: '2026', Text: '' };
const post = (action, auth) => axios.post(`/odata/v4/quarantine-label/${action}`, body, { auth, validateStatus: () => true });

const ROWS = {
  MATDOC: [{ WERKS: 'DM01' }],
  MSEG: [{ ZEILE: '0001', MATNR: 'DEMO-MAT-1', CHARG: 'DEMOB1', MENGE: '40', MEINS: 'KG', BUDAT_MKPF: '20261027', VBELN_IM: '', LIFNR: '', HSDAT: '' }],
  MKPF: [{ USNAM: 'DEMO-USER', XBLNR: 'DEMO-INW', LE_VBELN: '', FRBNR: '', BKTXT: '' }],
  LTAP: [{ LGNUM: '001', TANUM: '1', TAPOS: '0001', MATNR: 'DEMO-MAT-1', CHARG: 'DEMOB1', VSOLM: '40', MEINS: 'KG', NLENR: 'DEMO-SU-1' }],
  MARA: [{ MATNR: 'DEMO-MAT-1' }]
};

describe('Integration: quarantine label service', () => {
  let failing;
  let read;
  beforeEach(() => {
    failing = [];
    read = jest.spyOn(RfcClient.prototype, 'readTable').mockImplementation(async (table) => {
      if (failing.includes(table)) throw new Error(`${table} read refused`);
      return ROWS[table] || [];
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('labelRows returns the label data without warnings when SAP answers every read', async () => {
    const res = await post('labelRows', admin);
    expect(res.status).toBe(200);
    expect(res.data.Rows).toHaveLength(1);
    expect(res.data.Rows[0]).toMatchObject({ Material: 'DEMO-MAT-1', PreparedBy: 'DEMO-USER', InwardNo: 'DEMO-INW' });
    expect(res.data.Warnings).toEqual([]);
  });

  it('labelRows still returns the labels and names the data SAP refused, without SAP error text', async () => {
    failing = ['MKPF', 'QALS'];
    const res = await post('labelRows', admin);
    expect(res.status).toBe(200);
    expect(res.data.Rows).toHaveLength(1);
    expect(res.data.Warnings).toEqual(['HEADER_NOT_READ', 'INSPECTION_LOT_NOT_READ']);
    expect(JSON.stringify(res.data)).not.toContain('read refused');
  });

  it('labelRows fails when required data cannot be read', async () => {
    failing = ['LTAP'];
    expect((await post('labelRows', admin)).status).toBeGreaterThanOrEqual(400);
  });

  it('generateLabels answers 503 before any SAP read while the SAP PDF is switched off', async () => {
    const res = await post('generateLabels', admin);
    expect(res.status).toBe(503);
    expect(read.mock.calls.filter(([table]) => table === 'TFDIR' || table === 'MATDOC')).toEqual([]);
  });

  it('refuses an unauthenticated caller', async () => {
    expect((await post('labelRows', undefined)).status).toBe(401);
    expect(read.mock.calls.filter(([table]) => table === 'MATDOC')).toEqual([]);
  });
});
