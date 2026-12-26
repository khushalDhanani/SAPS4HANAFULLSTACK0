'use strict';

const crypto = require('node:crypto');
const cds = require('@sap/cds');
const { MM_TOOLS, executeMmTool, validatePoProposal } = require('./mmTools');

const MAX_AGENT_STEPS = 5;
const MAX_HISTORY_ROWS = 16;
const WRITE_ROLES = new Set(['PurchasingManager', 'Admin']);

function buildAgentSystemPrompt() {
  const toolList = Object.entries(MM_TOOLS)
    .map(([name, def]) => `- ${name}: ${def.description}`)
    .join('\n');

  return [
    'You are the SAP S/4HANA MM Procurement Agent inside SAPS4HANAFULLSTACK0.',
    'Rules:',
    '1. Never invent SAP document numbers, prices, suppliers, or statuses. Use tools to verify.',
    '2. Never execute writes directly. To create a Purchase Order, first gather verified supplier/material data, then return a proposal JSON for Human-in-the-Loop approval.',
    '3. Respond ONLY with a single valid JSON object matching one of these three shapes:',
    '   - Tool call: {"type":"tool_call","tool":"<tool_name>","args":{...}}',
    '   - Write proposal: {"type":"proposal","action":"MM_PO_CREATE","summary":"<short human summary>","payload":{"header":{...},"items":[...]}}',
    '   - Final answer: {"type":"answer","content":"<clear markdown answer>"}',
    'Available read-only tools:',
    toolList
  ].join('\n');
}

function parseAgentOutput(rawText) {
  const text = String(rawText || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
      return parsed;
    }
  } catch {
    // Plain-text fallback when model answers directly without JSON wrapper.
  }
  return { type: 'answer', content: text };
}

function getUserId(req) {
  return String(req?.user?.id || '').trim();
}

function hasWriteRole(user) {
  if (!user || typeof user.is !== 'function') return false;
  for (const role of WRITE_ROLES) {
    if (user.is(role)) return true;
  }
  return false;
}

async function getOrCreateSession(db, { sessionId, userId, title }) {
  const now = new Date().toISOString();
  if (sessionId) {
    const existing = await db.run(
      SELECT.one.from('saps4hana.ai.AgentSession').where({ id: sessionId, userId })
    );
    if (!existing) {
      throw Object.assign(new Error('Agent session not found'), { status: 404 });
    }
    return existing;
  }
  const newSession = {
    id: crypto.randomUUID(),
    userId,
    module: 'MM',
    title: String(title || 'MM Agent Session').slice(0, 120),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now
  };
  await db.run(INSERT.into('saps4hana.ai.AgentSession').entries(newSession));
  return newSession;
}

async function nextSeq(db, sessionId) {
  const rows = await db.run(
    SELECT.from('saps4hana.ai.AgentMessage').columns('seq').where({ session_id: sessionId }).orderBy('seq desc').limit(1)
  );
  return rows && rows.length ? Number(rows[0].seq) + 1 : 1;
}

async function saveMessage(db, entry) {
  await db.run(INSERT.into('saps4hana.ai.AgentMessage').entries({
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    ...entry
  }));
}

async function runAgentTurn({ req, sessionId, message, model, aiClient, scrub }) {
  const userId = getUserId(req);
  if (!userId) throw Object.assign(new Error('Unauthorized'), { status: 401 });

  const cleanMsg = scrub(String(message || '').trim());
  if (!cleanMsg) throw Object.assign(new Error('message is required'), { status: 400 });

  const db = await cds.connect.to('db');
  const session = await getOrCreateSession(db, { sessionId, userId, title: cleanMsg });

  let seq = await nextSeq(db, session.id);
  await saveMessage(db, { session_id: session.id, seq: seq++, role: 'user', content: cleanMsg });

  const historyRows = await db.run(
    SELECT.from('saps4hana.ai.AgentMessage')
      .where({ session_id: session.id })
      .orderBy('seq desc')
      .limit(MAX_HISTORY_ROWS)
  );
  const history = (historyRows || []).reverse().map((r) => ({
    role: r.role === 'tool' ? 'assistant' : r.role,
    content: r.role === 'tool'
      ? `Tool ${r.toolName} result: ${r.toolResult}`
      : String(r.content || '')
  }));

  const loopMessages = [{ role: 'system', content: buildAgentSystemPrompt() }, ...history];
  const toolCalls = [];
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let usedModel = model || aiClient.getDefaultModel();

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    const res = await aiClient.chat(loopMessages, { model });
    usedModel = res.model || usedModel;
    totalPromptTokens += Number(res.usage?.prompt_tokens || 0);
    totalCompletionTokens += Number(res.usage?.completion_tokens || 0);

    const parsed = parseAgentOutput(res.content);

    if (parsed.type === 'tool_call' && parsed.tool) {
      let toolResult;
      try {
        toolResult = await executeMmTool(parsed.tool, parsed.args, req);
      } catch (toolErr) {
        toolResult = { error: scrub(toolErr.message || 'Tool execution failed') };
      }
      const argsJson = JSON.stringify(parsed.args || {});
      const resultJson = scrub(JSON.stringify(toolResult));
      toolCalls.push({ tool: parsed.tool, args: argsJson });

      await saveMessage(db, {
        session_id: session.id,
        seq: seq++,
        role: 'tool',
        content: `Called ${parsed.tool}`,
        toolName: String(parsed.tool).slice(0, 60),
        toolArgs: argsJson,
        toolResult: resultJson,
        model: usedModel
      });

      loopMessages.push({ role: 'assistant', content: JSON.stringify(parsed) });
      loopMessages.push({ role: 'user', content: `Tool "${parsed.tool}" returned:\n${resultJson}\nContinue.` });
      continue;
    }

    if (parsed.type === 'proposal' && parsed.action === 'MM_PO_CREATE') {
      const validation = validatePoProposal(parsed.payload);
      if (!validation.isValid) {
        loopMessages.push({ role: 'assistant', content: JSON.stringify(parsed) });
        loopMessages.push({
          role: 'user',
          content: `Draft PO validation failed: ${validation.message}. Ask the user for missing fields or fix the draft.`
        });
        continue;
      }
      const proposalId = crypto.randomUUID();
      const summary = scrub(String(parsed.summary || 'Create Purchase Order').slice(0, 500));
      const payloadJson = scrub(JSON.stringify(parsed.payload));
      await db.run(INSERT.into('saps4hana.ai.AgentProposal').entries({
        id: proposalId,
        session_id: session.id,
        userId,
        actionName: 'MM_PO_CREATE',
        status: 'PENDING',
        summary,
        payloadJson,
        createdAt: new Date().toISOString()
      }));

      const answer = `Created Purchase Order proposal for your approval:\n\n**${summary}**\n\nReview and click **Approve** to submit to SAP S/4HANA, or **Reject** to cancel.`;
      await saveMessage(db, {
        session_id: session.id,
        seq: seq++,
        role: 'assistant',
        content: answer,
        promptTokens: totalPromptTokens || null,
        completionTokens: totalCompletionTokens || null,
        model: usedModel
      });
      await db.run(UPDATE('saps4hana.ai.AgentSession').set({ updatedAt: new Date().toISOString() }).where({ id: session.id }));
      return {
        sessionId: session.id,
        answer,
        proposalId,
        proposalStatus: 'PENDING',
        proposalSummary: summary,
        toolCalls,
        model: usedModel,
        promptTokens: totalPromptTokens || null,
        completionTokens: totalCompletionTokens || null
      };
    }

    const answer = scrub(String(parsed.content || res.content || ''));
    await saveMessage(db, {
      session_id: session.id,
      seq: seq++,
      role: 'assistant',
      content: answer,
      promptTokens: totalPromptTokens || null,
      completionTokens: totalCompletionTokens || null,
      model: usedModel
    });
    await db.run(UPDATE('saps4hana.ai.AgentSession').set({ updatedAt: new Date().toISOString() }).where({ id: session.id }));
    return {
      sessionId: session.id,
      answer,
      proposalId: null,
      proposalStatus: null,
      proposalSummary: null,
      toolCalls,
      model: usedModel,
      promptTokens: totalPromptTokens || null,
      completionTokens: totalCompletionTokens || null
    };
  }

  const fallback = 'Reached maximum reasoning steps without a final answer. Please narrow your request.';
  await saveMessage(db, {
    session_id: session.id,
    seq: seq++,
    role: 'assistant',
    content: fallback,
    promptTokens: totalPromptTokens || null,
    completionTokens: totalCompletionTokens || null,
    model: usedModel
  });
  return {
    sessionId: session.id,
    answer: fallback,
    proposalId: null,
    proposalStatus: null,
    proposalSummary: null,
    toolCalls,
    model: usedModel,
    promptTokens: totalPromptTokens || null,
    completionTokens: totalCompletionTokens || null
  };
}

async function approveProposal({ req, proposalId, scrub }) {
  const userId = getUserId(req);
  if (!userId) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!hasWriteRole(req.user)) throw Object.assign(new Error('Forbidden: PurchasingManager or Admin role required'), { status: 403 });

  const db = await cds.connect.to('db');
  const proposal = await db.run(SELECT.one.from('saps4hana.ai.AgentProposal').where({ id: proposalId, userId }));
  if (!proposal) throw Object.assign(new Error('Proposal not found'), { status: 404 });
  if (proposal.status !== 'PENDING') {
    throw Object.assign(new Error(`Proposal is already ${proposal.status}`), { status: 409 });
  }

  const claimed = await db.run(
    UPDATE('saps4hana.ai.AgentProposal')
      .set({ status: 'APPROVED', decidedAt: new Date().toISOString() })
      .where({ id: proposalId, userId, status: 'PENDING' })
  );
  if (!claimed) {
    throw Object.assign(new Error('Proposal could not be claimed for execution'), { status: 409 });
  }

  let payload;
  try {
    payload = JSON.parse(proposal.payloadJson);
  } catch {
    await db.run(
      UPDATE('saps4hana.ai.AgentProposal')
        .set({ status: 'FAILED', errorMessage: 'Invalid stored proposal JSON' })
        .where({ id: proposalId })
    );
    throw Object.assign(new Error('Invalid stored proposal JSON'), { status: 500 });
  }

  const poSrv = await cds.connect.to('PurchaseOrderService');
  try {
    const docNum = await poSrv.tx({
      user: req.user,
      headers: { ...(req.headers || {}), 'x-idempotency-key': `agent-proposal-${proposalId}` }
    }, (tx) => tx.send({ event: 'createPurchaseOrder', data: payload }));

    const documentNumber = String(docNum || '').trim();
    await db.run(
      UPDATE('saps4hana.ai.AgentProposal')
        .set({ status: 'EXECUTED', documentNumber })
        .where({ id: proposalId })
    );
    return { proposalId, status: 'EXECUTED', documentNumber, message: `Purchase Order ${documentNumber} created.` };
  } catch (err) {
    const safeMsg = scrub(err.message || 'Execution failed').slice(0, 500);
    await db.run(
      UPDATE('saps4hana.ai.AgentProposal')
        .set({ status: 'FAILED', errorMessage: safeMsg })
        .where({ id: proposalId })
    );
    throw Object.assign(new Error(safeMsg), { status: err.status || 502 });
  }
}

async function rejectProposal({ req, proposalId, reason, scrub }) {
  const userId = getUserId(req);
  if (!userId) throw Object.assign(new Error('Unauthorized'), { status: 401 });

  const db = await cds.connect.to('db');
  const proposal = await db.run(SELECT.one.from('saps4hana.ai.AgentProposal').where({ id: proposalId, userId }));
  if (!proposal) throw Object.assign(new Error('Proposal not found'), { status: 404 });
  if (proposal.status !== 'PENDING') {
    throw Object.assign(new Error(`Proposal is already ${proposal.status}`), { status: 409 });
  }

  const safeReason = scrub(String(reason || 'Rejected by user').slice(0, 500));
  await db.run(
    UPDATE('saps4hana.ai.AgentProposal')
      .set({ status: 'REJECTED', errorMessage: safeReason, decidedAt: new Date().toISOString() })
      .where({ id: proposalId, userId, status: 'PENDING' })
  );
  return { proposalId, status: 'REJECTED', documentNumber: null, message: safeReason };
}

module.exports = {
  runAgentTurn,
  approveProposal,
  rejectProposal,
  parseAgentOutput,
  buildAgentSystemPrompt
};
