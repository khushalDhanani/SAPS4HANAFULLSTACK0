'use strict';

// Sales inquiry / sales order reads must carry the signed-in user's SAP credentials
// (runRemoteService), not the bare service.run() that SAP answers with 401.
const cds = require('@sap/cds');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const worklistReader = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryWorklistReader');
const salesOrderReader = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesOrderReader');

function sessionService(rows) {
  return {
    run: jest.fn().mockRejectedValue(new Error('run() has no user credentials')),
    send: jest.fn().mockResolvedValue(rows)
  };
}

describe('Unit: sales reads use the SAP session credentials', () => {
  // cds.context is async-local: set it inside each test, not in beforeEach.
  function signIn() {
    const sess = sapSessionStore.createSession({ username: 'usera', password: 'pwA', sapClient: '220' });
    cds.context = { http: { req: { sapSessionId: sess.sessionId } }, user: { id: 'USERA', sapSessionId: sess.sessionId } };
  }

  afterEach(async () => {
    cds.context = undefined;
    await sapSessionStore.clearAll();
  });

  const expectedHeaders = () => ({
    Authorization: 'Basic ' + Buffer.from('USERA:pwA').toString('base64'),
    'sap-client': '220'
  });

  test('getInquiries sends the worklist read with the user Basic auth and sap-client', async () => {
    signIn();
    const wl = sessionService([{ SalesInquiry: '100010' }]);
    const list = await worklistReader.getInquiries({ init: jest.fn().mockResolvedValue(), s4hanaWL: wl }, {});

    expect(list[0].SalesInquiry).toBe('100010');
    expect(wl.run).not.toHaveBeenCalled();
    expect(wl.send).toHaveBeenCalledWith(expect.objectContaining({ headers: expectedHeaders() }));
  });

  test('getSalesOrders sends the sales order read with the user Basic auth and sap-client', async () => {
    signIn();
    const so = sessionService([{ SalesOrder: '200010' }]);
    await salesOrderReader.getSalesOrders({ init: jest.fn().mockResolvedValue(), s4hanaSO: so }, {});

    expect(so.run).not.toHaveBeenCalled();
    expect(so.send).toHaveBeenCalledWith(expect.objectContaining({ headers: expectedHeaders() }));
  });
});
