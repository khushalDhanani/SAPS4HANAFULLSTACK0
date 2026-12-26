'use strict';

/** The AI agent is off unless AI_AGENT_ENABLED=true. The server decides, whatever the browser shows. */

const cds = require('@sap/cds');
const mmAgent = require('../../srv/ai/mmAgent');

const { axios } = cds.test(__dirname + '/../../');

const auth = { username: 'khushal', password: '' };
const options = { auth, validateStatus: () => true };
const ACTIONS = [['turn', { message: 'hi' }], ['approve', { proposalId: 'p1' }], ['reject', { proposalId: 'p1' }]];
const previous = process.env.AI_AGENT_ENABLED;
let agent;

beforeEach(() => {
  agent = {
    turn: jest.spyOn(mmAgent, 'runAgentTurn').mockImplementation(async () => ({ answer: 'ok', hasResponse: Boolean(cds.context.http?.res) })),
    approve: jest.spyOn(mmAgent, 'approveProposal').mockResolvedValue({ status: 'EXECUTED' }),
    reject: jest.spyOn(mmAgent, 'rejectProposal').mockResolvedValue({ status: 'REJECTED' })
  };
});
afterEach(() => {
  jest.restoreAllMocks();
  if (previous === undefined) delete process.env.AI_AGENT_ENABLED; else process.env.AI_AGENT_ENABLED = previous;
});

test.each(ACTIONS)('off by default: %s answers 503 and the agent does nothing', async (action, body) => {
  delete process.env.AI_AGENT_ENABLED;
  const res = await axios.post(`/ai/agent/${action}`, body, options);
  expect([res.status, res.data]).toEqual([503, { error: 'AI agent is disabled' }]);
  expect(agent[action]).not.toHaveBeenCalled();
});

test('switched on, a turn runs and the agent sees the HTTP response object', async () => {
  process.env.AI_AGENT_ENABLED = 'true';
  const res = await axios.post('/ai/agent/turn', { message: 'hi' }, options);
  expect([res.status, res.data]).toEqual([200, { answer: 'ok', hasResponse: true }]);
});

test('the status follows the switch and needs a sign-in', async () => {
  delete process.env.AI_AGENT_ENABLED;
  expect((await axios.get('/ai/agent/status', options)).data).toEqual({ enabled: false });
  process.env.AI_AGENT_ENABLED = 'true';
  expect((await axios.get('/ai/agent/status', options)).data).toEqual({ enabled: true });
  expect((await axios.get('/ai/agent/status', { validateStatus: () => true })).status).toBe(401);
});

test('the internal route of the removed Python sidecar is gone', async () => {
  const res = await axios.post('/ai/agent/internal/tool', { tool: 'list_purchase_orders' }, options);
  expect(res.status).toBe(404);
});
