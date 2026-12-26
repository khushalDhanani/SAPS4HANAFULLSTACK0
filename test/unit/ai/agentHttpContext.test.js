'use strict';

const cds = require('@sap/cds');
const mmTools = require('../../../srv/ai/mmTools');

afterEach(() => jest.restoreAllMocks());

test('an agent tool keeps the full HTTP context, so the "enter your SAP password again" header can still be set', async () => {
  const service = new cds.ApplicationService('AgentHttpContextTest');
  let seen;
  service.on('READ', '*', () => { seen = cds.context; return []; });
  jest.spyOn(cds.connect, 'to').mockResolvedValue(service);
  const user = new cds.User({ id: 'BOB' });
  const res = { setHeader: jest.fn() };
  const req = { user, headers: {}, sapSessionId: 'session-1' };

  await cds._with({ user, http: { req, res } }, () => mmTools.executeMmTool('list_purchase_orders', {}, req));

  expect(seen.http.res).toBe(res);
  expect(seen.user.id).toBe('BOB');
});
