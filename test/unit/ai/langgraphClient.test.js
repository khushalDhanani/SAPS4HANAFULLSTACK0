'use strict';

const cds = require('@sap/cds');
const langgraphClient = require('../../../srv/ai/langgraphClient');
const mmTools = require('../../../srv/ai/mmTools');

function makeUser(id = 'KHUSHAL', roles = ['PurchasingManager']) {
  const roleSet = new Set(['authenticated-user', ...roles]);
  return { id, is: (r) => roleSet.has(r) };
}

describe('LangGraph Sidecar Client & Tool Bridge', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.AGENT_INTERNAL_TOKEN = 'placeholder-internal-token-for-test';
    process.env.AI_AGENT_RUNTIME = 'langgraph';
  });

  afterEach(() => {
    process.env = { ...origEnv };
    jest.restoreAllMocks();
  });

  test('getAgentRuntime and turn token signing/verification enforce expiry and signatures', () => {
    expect(langgraphClient.getAgentRuntime()).toBe('langgraph');
    process.env.AI_AGENT_RUNTIME = 'node';
    expect(langgraphClient.getAgentRuntime()).toBe('node');

    const token = langgraphClient.createTurnToken({ user: makeUser('ALICE', ['Viewer']) });
    const verified = langgraphClient.verifyTurnToken(token);
    expect(verified.id).toBe('ALICE');
    expect(verified.is('Viewer')).toBe(true);
    expect(verified.is('PurchasingManager')).toBe(false);

    expect(() => langgraphClient.verifyTurnToken(`${token}tampered`)).toThrow(/signature/);
    expect(() => langgraphClient.verifyTurnToken('bad')).toThrow(/Invalid turn token/);

    delete process.env.AGENT_INTERNAL_TOKEN;
    expect(() => langgraphClient.getInternalToken()).toThrow(/AGENT_INTERNAL_TOKEN/);
  });

  test('runSidecarTurn calls sidecar, persists session/messages, and validates proposals', async () => {
    const inserted = [];
    const mockDb = {
      async run(q) {
        if (q.INSERT) { inserted.push(q.INSERT.into?.ref?.[0] || q.INSERT.into); return 1; }
        if (q.SELECT) return [];
        if (q.UPDATE) return 1;
        return null;
      }
    };
    jest.spyOn(cds.connect, 'to').mockResolvedValue(mockDb);
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      async json() {
        return {
          answer: 'Created PO proposal',
          toolCalls: [{ tool: 'list_purchase_orders', args: '{}' }],
          proposal: {
            action: 'MM_PO_CREATE',
            summary: 'Create PO for MAT-1',
            payload: {
              header: {
                PurchaseOrderType: 'ZCAP',
                CompanyCode: '1000',
                PurchasingOrganization: 'AE01',
                PurchasingGroup: '001',
                Supplier: '0000100000',
                Currency: 'INR',
                DocumentDate: '2026-12-26'
              },
              items: [{
                PurchaseOrderItem: '00010',
                Material: 'MAT-1',
                Plant: '1000',
                StorageLocation: '0001',
                OrderQuantity: 5,
                UnitOfMeasure: 'EA',
                NetPriceAmount: 100
              }]
            }
          },
          model: 'gpt-4o',
          promptTokens: 12,
          completionTokens: 8
        };
      }
    });

    const out = await langgraphClient.runSidecarTurn({
      req: { user: makeUser() },
      message: 'Create PO for MAT-1',
      scrub: (s) => s
    });

    expect(out.proposalStatus).toBe('PENDING');
    expect(out.proposalId).toBeTruthy();
    expect(out.toolCalls).toHaveLength(1);
    expect(inserted).toEqual([
      'saps4hana.ai.AgentSession',
      'saps4hana.ai.AgentMessage',
      'saps4hana.ai.AgentProposal',
      'saps4hana.ai.AgentMessage'
    ]);
  });

  test('runSidecarTurn maps sidecar HTTP errors cleanly', async () => {
    const mockDb = {
      async run(q) {
        if (q.SELECT) return [];
        return 1;
      }
    };
    jest.spyOn(cds.connect, 'to').mockResolvedValue(mockDb);
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 500,
      async json() { return { detail: 'sidecar crash' }; }
    });

    await expect(langgraphClient.runSidecarTurn({
      req: { user: makeUser() },
      message: 'hello',
      scrub: (s) => s
    })).rejects.toThrow(/sidecar crash/);
  });

  test('agentInternalToolHandler enforces internal token, turnToken, and executes allowed tools', async () => {
    const { agentInternalToolHandler } = require('../../../srv/ai/service');
    const makeRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

    const unauth = makeRes();
    await agentInternalToolHandler({ headers: { 'x-agent-internal-token': 'wrong' }, body: {} }, unauth);
    expect(unauth.statusCode).toBe(401);

    const turnToken = langgraphClient.createTurnToken({ user: makeUser('KHUSHAL', ['Viewer']) });
    jest.spyOn(mmTools, 'executeMmTool').mockResolvedValue({ count: 1, items: [] });

    const okRes = makeRes();
    await agentInternalToolHandler({
      headers: { 'x-agent-internal-token': 'placeholder-internal-token-for-test' },
      body: { turnToken, tool: 'list_purchase_orders', args: { top: 2 } }
    }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({ count: 1, items: [] });

    const badTool = makeRes();
    await agentInternalToolHandler({
      headers: { 'x-agent-internal-token': 'placeholder-internal-token-for-test' },
      body: { turnToken }
    }, badTool);
    expect(badTool.statusCode).toBe(400);

    jest.spyOn(mmTools, 'executeMmTool').mockRejectedValueOnce(new Error('Invalid filter'));
    const toolErr = makeRes();
    await agentInternalToolHandler({
      headers: { 'x-agent-internal-token': 'placeholder-internal-token-for-test' },
      body: { turnToken, tool: 'list_purchase_orders', args: {} }
    }, toolErr);
    expect(toolErr.statusCode).toBe(400);

    const badToken = makeRes();
    await agentInternalToolHandler({
      headers: { 'x-agent-internal-token': 'placeholder-internal-token-for-test' },
      body: { turnToken: 'bad.token', tool: 'list_purchase_orders' }
    }, badToken);
    expect(badToken.statusCode).toBe(401);

    delete process.env.AGENT_INTERNAL_TOKEN;
    const noSecret = makeRes();
    await agentInternalToolHandler({ headers: {}, body: {} }, noSecret);
    expect(noSecret.statusCode).toBe(503);
  });

  test('runSidecarTurn handles existing session, missing session 404, and invalid proposal draft', async () => {
    const dbMissing = { async run(q) { return q.SELECT ? null : 1; } };
    jest.spyOn(cds.connect, 'to').mockResolvedValueOnce(dbMissing);
    await expect(langgraphClient.runSidecarTurn({
      req: { user: makeUser() },
      sessionId: 'missing-id',
      message: 'hi',
      scrub: (s) => s
    })).rejects.toThrow(/Agent session not found/);

    const dbFound = {
      async run(q) {
        if (q.SELECT) return q.SELECT.columns ? [{ seq: 2 }] : { id: 'sess-1', userId: 'KHUSHAL' };
        return 1;
      }
    };
    jest.spyOn(cds.connect, 'to').mockResolvedValueOnce(dbFound);
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      async json() {
        return {
          answer: 'Draft ready',
          proposal: { action: 'MM_PO_CREATE', summary: 'Bad draft', payload: { header: {}, items: [] } }
        };
      }
    });

    const out = await langgraphClient.runSidecarTurn({
      req: { user: makeUser() },
      sessionId: 'sess-1',
      message: 'create po',
      scrub: (s) => s
    });
    expect(out.proposalId).toBeNull();
    expect(out.answer).toMatch(/Draft Purchase Order needs more details/);
  });
});
