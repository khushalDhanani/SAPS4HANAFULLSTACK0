'use strict';

// CAP refuses to drop a table. An entity that leaves the model therefore blocks every later schema change on an
// existing database, so an unused entity stays in the model until the owner approves dropping its table.
const path = require('path');
const cds = require('@sap/cds');

const { axios } = cds.test(path.resolve(__dirname, '../..'));
const ADMIN = { auth: { username: 'test-admin', password: '' }, validateStatus: () => true };

test('the unused tables stay in the schema', async () => {
  const sql = cds.compile(await cds.load('*')).to.sql({ dialect: 'postgres' }).join('\n');
  for (const table of ['saps4hana_ai_AgentSession', 'saps4hana_ai_AgentMessage', 'saps4hana_ai_AgentProposal',
    'saps4hana_le_OutboundDeliveryService_DeliveryWithoutRefTypes']) {
    expect(sql).toContain(`CREATE TABLE ${table} `);
  }
});

test('the unused entity is not served', async () => {
  const served = await axios.get('/odata/v4/outbound-delivery/', ADMIN);
  expect(served.status).toBe(200);
  expect(served.data.value.map((e) => e.name)).toContain('DeliveryWithoutRefShipToParties');
  expect(served.data.value.map((e) => e.name)).not.toContain('DeliveryWithoutRefTypes');
  expect((await axios.get('/odata/v4/outbound-delivery/DeliveryWithoutRefTypes', ADMIN)).status).toBe(404);
});
