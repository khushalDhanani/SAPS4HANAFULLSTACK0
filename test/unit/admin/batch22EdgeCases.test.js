'use strict';

const cds = require('@sap/cds');
const {
  handleGetPasswordExpirySummary,
  handleGetPasswordExpiryList,
  handleGetPasswordExpiryMonitor
} = require('../../../srv/admin/AdminPasswordExpiryHandler');
const { PurchaseOrderAdapter } = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');

describe('Batch 22: AdminPasswordExpiryHandler & PurchaseOrderAdapter edge cases', () => {
  test('AdminPasswordExpiryHandler covers error paths, invalid maxRows, and missing db', async () => {
    const makeReq = (data = {}) => ({
      data,
      reject: jest.fn((code, msg) => ({ code, msg })),
      error: jest.fn((code, msg) => ({ code, msg }))
    });

    const errAdapter = { readPasswordExpiryData: jest.fn().mockRejectedValue(new Error('RFC fail')) };
    expect(await handleGetPasswordExpirySummary(errAdapter, makeReq())).toMatchObject({ code: 502 });

    const reqBadMax = makeReq({ maxRows: 5000 });
    await handleGetPasswordExpiryList(errAdapter, reqBadMax);
    expect(reqBadMax.reject).toHaveBeenCalledWith(400, expect.stringContaining('maxRows'));

    expect(await handleGetPasswordExpiryList(errAdapter, makeReq({ maxRows: 10 }))).toMatchObject({ code: 502 });

    const origDb = cds.db;
    cds.db = null;
    try {
      const empty = await handleGetPasswordExpiryMonitor(makeReq());
      expect(empty.state).toBe('off');

      cds.db = { run: jest.fn().mockRejectedValue(new Error('pg down')) };
      const reqMonErr = makeReq();
      await handleGetPasswordExpiryMonitor(reqMonErr);
      expect(reqMonErr.reject).toHaveBeenCalledWith(502, 'pg down');
    } finally {
      cds.db = origDb;
    }
  });

  test('PurchaseOrderAdapter covers missing destination, missing DraftUUID, and 401 short-circuit in getDashboardMetrics', async () => {
    const adapter = new PurchaseOrderAdapter();
    adapter.client = {
      resolveDestination: jest.fn().mockResolvedValue(null),
      destinationName: 'S4_DEST'
    };

    await expect(adapter._getDestination()).rejects.toThrow(/S4_DEST/);

    await expect(adapter.createDraft({}, {
      destination: { url: 'http://sap' },
      executeHttpRequest: jest.fn().mockResolvedValue({ data: { d: {} } })
    })).rejects.toThrow(/DraftUUID not returned/);

    await expect(adapter.activateDraft({}, {}, {
      destination: { url: 'http://sap' }
    })).rejects.toThrow(/DraftUUID is required/);

    const exec401 = jest.fn().mockRejectedValue(Object.assign(new Error('Unauthorized'), { response: { status: 401 } }));
    const metrics = await adapter.getDashboardMetrics({
      destination: { url: 'http://sap' },
      executeHttpRequest: exec401,
      forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    expect(metrics.status.totalCount).toBe('sap_unauthorized');
    expect(metrics.status.supplierCount).toBe('skipped');
  });
});
