'use strict';

const cds = require('@sap/cds');
const mmTools = require('../../../srv/ai/mmTools');
const mmAgent = require('../../../srv/ai/mmAgent');

function parseWhere(conds) {
  if (!Array.isArray(conds)) return conds || {};
  const where = {};
  for (let i = 0; i < conds.length; i += 4) {
    if (conds[i]?.ref && conds[i + 1] === '=' && conds[i + 2]?.val !== undefined) {
      where[conds[i].ref[0]] = conds[i + 2].val;
    }
  }
  return where;
}

function createMockDb(initial = {}) {
  const sessions = new Map((initial.sessions || []).map((s) => [s.id, { ...s }]));
  const messages = [...(initial.messages || [])];
  const proposals = new Map((initial.proposals || []).map((p) => [p.id, { ...p }]));

  return {
    sessions,
    messages,
    proposals,
    async run(q) {
      if (q.INSERT) {
        const target = q.INSERT.into?.ref?.[0] || q.INSERT.into;
        const entries = Array.isArray(q.INSERT.entries) ? q.INSERT.entries : [q.INSERT.entries];
        for (const e of entries) {
          if (target === 'saps4hana.ai.AgentSession') sessions.set(e.id, { ...e });
          else if (target === 'saps4hana.ai.AgentMessage') messages.push({ ...e });
          else if (target === 'saps4hana.ai.AgentProposal') proposals.set(e.id, { ...e });
        }
        return entries.length;
      }
      if (q.UPDATE) {
        const target = q.UPDATE.entity?.ref?.[0] || q.UPDATE.entity;
        const set = q.UPDATE.data || {};
        const where = parseWhere(q.UPDATE.where);
        if (target === 'saps4hana.ai.AgentSession') {
          const s = sessions.get(where.id);
          if (!s) return 0;
          Object.assign(s, set);
          return 1;
        }
        if (target === 'saps4hana.ai.AgentProposal') {
          const p = proposals.get(where.id);
          if (!p) return 0;
          if (where.userId && p.userId !== where.userId) return 0;
          if (where.status && p.status !== where.status) return 0;
          Object.assign(p, set);
          return 1;
        }
      }
      if (q.SELECT) {
        const from = q.SELECT.from?.ref?.[0] || q.SELECT.from;
        const where = parseWhere(q.SELECT.where);
        if (from === 'saps4hana.ai.AgentSession') {
          return [...sessions.values()].find((s) => (!where.id || s.id === where.id) && (!where.userId || s.userId === where.userId)) || null;
        }
        if (from === 'saps4hana.ai.AgentMessage') {
          const filtered = messages.filter((m) => !where.session_id || m.session_id === where.session_id);
          return q.SELECT.orderBy?.some((o) => o.sort === 'desc') ? [...filtered].reverse() : filtered;
        }
        if (from === 'saps4hana.ai.AgentProposal') {
          return [...proposals.values()].find((p) => (!where.id || p.id === where.id) && (!where.userId || p.userId === where.userId)) || null;
        }
      }
      return null;
    }
  };
}

function makeUser(id = 'KHUSHAL', roles = ['PurchasingManager']) {
  const roleSet = new Set(['authenticated-user', ...roles]);
  return { id, is: (r) => roleSet.has(r) };
}

describe('MM Agent Tools & Orchestrator', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('parseAgentOutput handles raw JSON, fenced JSON, and plain text fallback', () => {
    expect(mmAgent.parseAgentOutput('{"type":"answer","content":"ok"}')).toEqual({ type: 'answer', content: 'ok' });
    expect(mmAgent.parseAgentOutput('```json\n{"type":"tool_call","tool":"list_purchase_orders","args":{}}\n```'))
      .toEqual({ type: 'tool_call', tool: 'list_purchase_orders', args: {} });
    expect(mmAgent.parseAgentOutput('Plain text answer')).toEqual({ type: 'answer', content: 'Plain text answer' });
  });

  test('executeMmTool rejects unknown tools and invalid codes', async () => {
    const req = { user: makeUser() };
    await expect(mmTools.executeMmTool('drop_database', {}, req)).rejects.toThrow(/Unknown or disallowed tool/);
    await expect(mmTools.executeMmTool('list_purchase_orders', { supplier: 'BAD;SQL' }, req)).rejects.toThrow(/Invalid supplier format/);
    await expect(mmTools.executeMmTool('get_purchase_order', {}, req)).rejects.toThrow(/purchaseOrder is required/);
  });

  test('executeMmTool runs all 5 read-only MM tools via PurchaseOrderService user context', async () => {
    const txRun = jest.fn(async () => [{ PurchaseOrder: '4500000001' }]);
    const txSend = jest.fn(async () => ({ Supplier: '0000100000', Currency: 'INR' }));
    const mockPoSrv = {
      tx: jest.fn((_ctx, fn) => fn({ run: txRun, send: txSend }))
    };
    jest.spyOn(cds.connect, 'to').mockResolvedValue(mockPoSrv);
    const req = { user: makeUser(), headers: { authorization: 'Bearer test' } };

    const listRes = await mmTools.executeMmTool('list_purchase_orders', { supplier: '0000100000', top: 5 }, req);
    expect(listRes.count).toBe(1);

    const getRes = await mmTools.executeMmTool('get_purchase_order', { purchaseOrder: '4500000001' }, req);
    expect(getRes.found).toBe(true);

    const defRes = await mmTools.executeMmTool('get_supplier_defaults', { supplier: '0000100000' }, req);
    expect(defRes.Currency).toBe('INR');

    const matRes = await mmTools.executeMmTool('search_materials', { query: 'PUMP', plant: '1000' }, req);
    expect(matRes.count).toBe(1);
    const matNoPlant = await mmTools.executeMmTool('search_materials', { query: 'PUMP' }, req);
    expect(matNoPlant.count).toBe(1);

    const supRes = await mmTools.executeMmTool('search_suppliers', { query: 'ACME' }, req);
    expect(supRes.count).toBe(1);
    expect(mockPoSrv.tx).toHaveBeenCalledTimes(6);
  });

  test('runAgentTurn executes tool call then returns final answer and persists session', async () => {
    const db = createMockDb();
    const txRun = jest.fn(async () => [{ PurchaseOrder: '4500000099', Supplier: '100001' }]);
    const poSrv = { tx: jest.fn((_c, fn) => fn({ run: txRun })) };
    jest.spyOn(cds.connect, 'to').mockImplementation(async (name) => (name === 'db' ? db : poSrv));

    const aiClient = {
      getDefaultModel: () => 'gpt-4o',
      chat: jest.fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({ type: 'tool_call', tool: 'list_purchase_orders', args: { top: 2 } }),
          model: 'gpt-4o',
          usage: { prompt_tokens: 10, completion_tokens: 5 }
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({ type: 'answer', content: 'Found PO 4500000099.' }),
          model: 'gpt-4o',
          usage: { prompt_tokens: 20, completion_tokens: 8 }
        })
    };

    const res = await mmAgent.runAgentTurn({
      req: { user: makeUser('ALICE', ['Viewer']) },
      message: 'Show latest POs',
      aiClient,
      scrub: (s) => s
    });

    expect(res.answer).toBe('Found PO 4500000099.');
    expect(res.toolCalls).toHaveLength(1);
    expect(res.promptTokens).toBe(30);
    expect(db.sessions.size).toBe(1);
    expect(db.messages.map((m) => m.role)).toEqual(['user', 'tool', 'assistant']);
  });

  test('runAgentTurn creates PENDING proposal for MM_PO_CREATE without calling SAP write', async () => {
    const db = createMockDb();
    jest.spyOn(cds.connect, 'to').mockResolvedValue(db);

    const validPayload = {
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
    };

    const aiClient = {
      getDefaultModel: () => 'gpt-4o',
      chat: jest.fn().mockResolvedValueOnce({
        content: JSON.stringify({
          type: 'proposal',
          action: 'MM_PO_CREATE',
          summary: 'Create PO for MAT-1 qty 5',
          payload: validPayload
        }),
        model: 'gpt-4o',
        usage: { prompt_tokens: 15, completion_tokens: 12 }
      })
    };

    const res = await mmAgent.runAgentTurn({
      req: { user: makeUser() },
      message: 'Create a PO for MAT-1 qty 5',
      aiClient,
      scrub: (s) => s
    });

    expect(res.proposalId).toBeTruthy();
    expect(res.proposalStatus).toBe('PENDING');
    expect(db.proposals.get(res.proposalId).status).toBe('PENDING');
  });

  test('approveProposal enforces role, idempotency key, and updates status to EXECUTED', async () => {
    const db = createMockDb({
      proposals: [{
        id: 'prop-1',
        session_id: 'sess-1',
        userId: 'KHUSHAL',
        actionName: 'MM_PO_CREATE',
        status: 'PENDING',
        summary: 'Create PO',
        payloadJson: JSON.stringify({ header: { Supplier: '1000' }, items: [] })
      }]
    });
    const txSend = jest.fn(async () => '4500000777');
    const poSrv = {
      tx: jest.fn((ctx, fn) => {
        expect(ctx.headers['x-idempotency-key']).toBe('agent-proposal-prop-1');
        return fn({ send: txSend });
      })
    };
    jest.spyOn(cds.connect, 'to').mockImplementation(async (name) => (name === 'db' ? db : poSrv));

    await expect(mmAgent.approveProposal({
      req: { user: makeUser('KHUSHAL', ['Viewer']) },
      proposalId: 'prop-1',
      scrub: (s) => s
    })).rejects.toThrow(/Forbidden/);

    const out = await mmAgent.approveProposal({
      req: { user: makeUser('KHUSHAL', ['PurchasingManager']) },
      proposalId: 'prop-1',
      scrub: (s) => s
    });
    expect(out.status).toBe('EXECUTED');
    expect(out.documentNumber).toBe('4500000777');
    expect(db.proposals.get('prop-1').status).toBe('EXECUTED');
  });

  test('rejectProposal marks PENDING proposal as REJECTED and blocks repeat rejection', async () => {
    const db = createMockDb({
      proposals: [{
        id: 'prop-2',
        session_id: 'sess-1',
        userId: 'KHUSHAL',
        actionName: 'MM_PO_CREATE',
        status: 'PENDING',
        summary: 'Create PO',
        payloadJson: '{}'
      }]
    });
    jest.spyOn(cds.connect, 'to').mockResolvedValue(db);

    const out = await mmAgent.rejectProposal({
      req: { user: makeUser() },
      proposalId: 'prop-2',
      reason: 'Wrong supplier',
      scrub: (s) => s
    });
    expect(out.status).toBe('REJECTED');
    expect(db.proposals.get('prop-2').errorMessage).toBe('Wrong supplier');

    await expect(mmAgent.rejectProposal({
      req: { user: makeUser() },
      proposalId: 'prop-2',
      scrub: (s) => s
    })).rejects.toThrow(/already REJECTED/);
  });

  test('runAgentTurn handles unknown sessionId, invalid proposal retry, and max steps fallback', async () => {
    const db = createMockDb();
    jest.spyOn(cds.connect, 'to').mockResolvedValue(db);
    const aiClient = {
      getDefaultModel: () => 'gpt-4o',
      chat: jest.fn().mockResolvedValue({
        content: JSON.stringify({ type: 'proposal', action: 'MM_PO_CREATE', payload: { header: {}, items: [] } }),
        model: 'gpt-4o',
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      })
    };

    await expect(mmAgent.runAgentTurn({
      req: { user: makeUser() },
      sessionId: 'missing-sess',
      message: 'hi',
      aiClient,
      scrub: (s) => s
    })).rejects.toThrow(/Agent session not found/);

    const maxRes = await mmAgent.runAgentTurn({
      req: { user: makeUser() },
      message: 'create invalid PO',
      aiClient,
      scrub: (s) => s
    });
    expect(maxRes.answer).toMatch(/maximum reasoning steps/);
    expect(aiClient.chat).toHaveBeenCalledTimes(5);
  });

  test('approveProposal marks FAILED on corrupt JSON or SAP error', async () => {
    const db = createMockDb({
      proposals: [
        { id: 'bad-json', session_id: 's1', userId: 'KHUSHAL', actionName: 'MM_PO_CREATE', status: 'PENDING', payloadJson: '{bad' },
        { id: 'sap-fail', session_id: 's1', userId: 'KHUSHAL', actionName: 'MM_PO_CREATE', status: 'PENDING', payloadJson: '{"header":{},"items":[]}' }
      ]
    });
    const poSrv = { tx: jest.fn(async () => { throw Object.assign(new Error('SAP 500'), { status: 502 }); }) };
    jest.spyOn(cds.connect, 'to').mockImplementation(async (name) => (name === 'db' ? db : poSrv));

    await expect(mmAgent.approveProposal({ req: { user: makeUser() }, proposalId: 'bad-json', scrub: (s) => s })).rejects.toThrow(/Invalid stored proposal JSON/);
    expect(db.proposals.get('bad-json').status).toBe('FAILED');

    await expect(mmAgent.approveProposal({ req: { user: makeUser() }, proposalId: 'sap-fail', scrub: (s) => s })).rejects.toThrow(/SAP 500/);
    expect(db.proposals.get('sap-fail').status).toBe('FAILED');
  });
});

describe('AI Agent Express Handlers', () => {
  const authEnforcer = require('../../../srv/auth/authorization/capEnforcer');
  const guard = require('../../../srv/common/productionGuard');
  const spyAuth = jest.spyOn(authEnforcer, 'authorizeExpressRequest');
  const spyAgentEnabled = jest.spyOn(guard, 'isAIAgentEnabled');
  const { agentTurnHandler, agentApproveHandler, agentRejectHandler } = require('../../../srv/ai/service');

  function makeRes() {
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; }
    };
    return res;
  }

  afterEach(() => {
    spyAuth.mockReset();
    spyAgentEnabled.mockReset();
    jest.restoreAllMocks();
  });

  test('agentTurnHandler rejects unauthenticated callers with 401', async () => {
    const res = makeRes();
    await agentTurnHandler({ user: null, body: { message: 'hi' } }, res);
    expect(res.statusCode).toBe(401);
  });

  test('agentTurnHandler runs agent turn when authorized and enabled', async () => {
    spyAuth.mockResolvedValue({ allowed: true });
    spyAgentEnabled.mockReturnValue(true);
    jest.spyOn(mmAgent, 'runAgentTurn').mockResolvedValue({ sessionId: 's1', answer: 'ok', toolCalls: [] });

    const res = makeRes();
    await agentTurnHandler({ user: makeUser('BOB'), body: { message: 'list POs' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.answer).toBe('ok');
  });

  test('agentApproveHandler and agentRejectHandler validate proposalId and delegate', async () => {
    spyAuth.mockResolvedValue({ allowed: true });
    spyAgentEnabled.mockReturnValue(true);
    jest.spyOn(mmAgent, 'approveProposal').mockResolvedValue({ proposalId: 'p1', status: 'EXECUTED', documentNumber: '450001' });
    jest.spyOn(mmAgent, 'rejectProposal').mockResolvedValue({ proposalId: 'p2', status: 'REJECTED' });

    const missing = makeRes();
    await agentApproveHandler({ user: makeUser('BOB'), body: {} }, missing);
    expect(missing.statusCode).toBe(400);

    const okApprove = makeRes();
    await agentApproveHandler({ user: makeUser('BOB'), body: { proposalId: 'p1' } }, okApprove);
    expect(okApprove.statusCode).toBe(200);
    expect(okApprove.body.documentNumber).toBe('450001');

    const okReject = makeRes();
    await agentRejectHandler({ user: makeUser('BOB'), body: { proposalId: 'p2', reason: 'no' } }, okReject);
    expect(okReject.statusCode).toBe(200);
    expect(okReject.body.status).toBe('REJECTED');

    const badTurn = makeRes();
    await agentTurnHandler({ user: makeUser('BOB'), body: { message: '' } }, badTurn);
    expect(badTurn.statusCode).toBe(400);

    jest.spyOn(mmAgent, 'runAgentTurn').mockRejectedValueOnce(Object.assign(new Error('rate'), { status: 429 }));
    const errTurn = makeRes();
    await agentTurnHandler({ user: makeUser('BOB'), body: { message: 'hi' } }, errTurn);
    expect(errTurn.statusCode).toBe(429);

    jest.spyOn(mmAgent, 'approveProposal').mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    const errApprove = makeRes();
    await agentApproveHandler({ user: makeUser('BOB'), body: { proposalId: 'p1' } }, errApprove);
    expect(errApprove.statusCode).toBe(403);
  });

  test('covers tool error recovery, existing session lookup, and approve conflict paths', async () => {
    const db = createMockDb({
      sessions: [{ id: 'sess-existing', userId: 'KHUSHAL', module: 'MM', status: 'ACTIVE' }],
      proposals: [{ id: 'prop-done', session_id: 'sess-existing', userId: 'KHUSHAL', status: 'EXECUTED', payloadJson: '{}' }]
    });
    const noTxPoSrv = { run: jest.fn(async () => []) };
    jest.spyOn(cds.connect, 'to').mockImplementation(async (name) => (name === 'db' ? db : noTxPoSrv));

    const noTxRes = await mmTools.executeMmTool('list_purchase_orders', {}, { user: makeUser() });
    expect(noTxRes.count).toBe(0);

    const aiClient = {
      getDefaultModel: () => 'gpt-4o',
      chat: jest.fn()
        .mockResolvedValueOnce({ content: JSON.stringify({ type: 'tool_call', tool: 'bad_tool', args: {} }), model: 'gpt-4o' })
        .mockResolvedValueOnce({ content: JSON.stringify({ type: 'answer', content: 'Handled error.' }), model: 'gpt-4o' })
    };
    const turn = await mmAgent.runAgentTurn({ req: { user: makeUser() }, sessionId: 'sess-existing', message: 'test', aiClient, scrub: (s) => s });
    expect(turn.answer).toBe('Handled error.');

    await expect(mmAgent.approveProposal({ req: { user: makeUser() }, proposalId: 'prop-done', scrub: (s) => s }))
      .rejects.toThrow(/already EXECUTED/);

    const raceDb = {
      async run(q) {
        if (q.SELECT) return { id: 'prop-race', userId: 'KHUSHAL', status: 'PENDING', payloadJson: '{}' };
        if (q.UPDATE) return 0;
        return null;
      }
    };
    jest.spyOn(cds.connect, 'to').mockResolvedValue(raceDb);
    await expect(mmAgent.approveProposal({ req: { user: makeUser() }, proposalId: 'prop-race', scrub: (s) => s }))
      .rejects.toThrow(/could not be claimed/);

    spyAuth.mockResolvedValue({ allowed: true });
    spyAgentEnabled.mockReturnValue(false);
    const { agentTurnHandler } = require('../../../srv/ai/service');
    const disabledRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await agentTurnHandler({ user: makeUser(), body: { message: 'hi' } }, disabledRes);
    expect(disabledRes.statusCode).toBe(503);
  });
});
