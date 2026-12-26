'use strict';

const crypto = require('node:crypto');
const cds = require('@sap/cds');
const { validatePoProposal } = require('./mmTools');

const TURN_TTL_MS = 2 * 60 * 1000;
const ACTIVE_TURN_CONTEXTS = new Map();

function getAgentRuntime() {
  return (process.env.AI_AGENT_RUNTIME || 'node').trim().toLowerCase() === 'langgraph'
    ? 'langgraph'
    : 'node';
}

function getInternalToken() {
  const token = (process.env.AGENT_INTERNAL_TOKEN || '').trim();
  if (!token) {
    throw Object.assign(new Error('AGENT_INTERNAL_TOKEN is not configured'), { status: 503 });
  }
  return token;
}

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signPayload(b64, secret) {
  return crypto.createHmac('sha256', secret).update(b64).digest('base64url');
}

function createTurnToken(req) {
  const secret = getInternalToken();
  const userId = String(req?.user?.id || '').trim();
  if (!userId) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  const jti = crypto.randomUUID();
  const exp = Date.now() + TURN_TTL_MS;
  const roles = ['Viewer', 'PurchasingManager', 'Admin'].filter((r) => typeof req.user.is === 'function' && req.user.is(r));
  ACTIVE_TURN_CONTEXTS.set(jti, {
    user: req.user,
    headers: req.headers || {},
    http: req.http || (req.sapSessionId || req.headers ? { req } : undefined),
    exp
  });
  const payload = { jti, userId, roles, exp };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${b64}.${signPayload(b64, secret)}`;
}

function revokeTurnToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (parsed && parsed.jti) ACTIVE_TURN_CONTEXTS.delete(parsed.jti);
  } catch {
    // ignore malformed token during cleanup
  }
}

function verifyTurnContext(token) {
  const secret = getInternalToken();
  const parts = String(token || '').split('.');
  if (parts.length !== 2) throw Object.assign(new Error('Invalid turn token'), { status: 401 });
  const [b64, sig] = parts;
  if (!timingSafeMatch(sig, signPayload(b64, secret))) {
    throw Object.assign(new Error('Invalid turn token signature'), { status: 401 });
  }
  const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
  if (!parsed || !parsed.userId || !parsed.exp || Date.now() > Number(parsed.exp)) {
    if (parsed && parsed.jti) ACTIVE_TURN_CONTEXTS.delete(parsed.jti);
    throw Object.assign(new Error('Expired turn token'), { status: 401 });
  }
  const active = parsed.jti ? ACTIVE_TURN_CONTEXTS.get(parsed.jti) : null;
  if (active && Date.now() <= active.exp) {
    return { user: active.user, headers: active.headers || {}, http: active.http };
  }
  throw Object.assign(new Error('Expired or unknown turn context'), { status: 401 });
}

function verifyTurnToken(token) {
  return verifyTurnContext(token).user;
}

async function runSidecarTurn({ req, sessionId, message, model, scrub }) {
  const userId = String(req?.user?.id || '').trim();
  if (!userId) throw Object.assign(new Error('Unauthorized'), { status: 401 });

  const cleanMsg = scrub(String(message || '').trim());
  if (!cleanMsg) throw Object.assign(new Error('message is required'), { status: 400 });

  const token = getInternalToken();
  const sidecarUrl = (process.env.AGENT_SIDECAR_URL || 'http://agent:8001').replace(/\/+$/, '');
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS) || 60000;

  const db = await cds.connect.to('db');
  const now = new Date().toISOString();
  let activeSessionId = sessionId;
  if (activeSessionId) {
    const existing = await db.run(
      SELECT.one.from('saps4hana.ai.AgentSession').where({ id: activeSessionId, userId })
    );
    if (!existing) throw Object.assign(new Error('Agent session not found'), { status: 404 });
  } else {
    activeSessionId = crypto.randomUUID();
    await db.run(INSERT.into('saps4hana.ai.AgentSession').entries({
      id: activeSessionId,
      userId,
      module: 'MM',
      title: cleanMsg.slice(0, 120),
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now
    }));
  }

  const seqRows = await db.run(
    SELECT.from('saps4hana.ai.AgentMessage').columns('seq').where({ session_id: activeSessionId }).orderBy('seq desc').limit(1)
  );
  let seq = seqRows && seqRows.length ? Number(seqRows[0].seq) + 1 : 1;
  await db.run(INSERT.into('saps4hana.ai.AgentMessage').entries({
    id: crypto.randomUUID(),
    session_id: activeSessionId,
    seq: seq++,
    role: 'user',
    content: cleanMsg,
    createdAt: now
  }));

  const turnToken = createTurnToken(req);
  let res;
  let data;
  try {
    res = await fetch(`${sidecarUrl}/v1/turns`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Internal-Token': token
      },
      body: JSON.stringify({ sessionId: activeSessionId, message: cleanMsg, model: model || null, turnToken }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    data = await res.json().catch(() => ({}));
  } finally {
    revokeTurnToken(turnToken);
  }
  if (!res.ok) {
    throw Object.assign(new Error(scrub(data.detail || `LangGraph sidecar HTTP ${res.status}`)), { status: res.status >= 500 ? 502 : res.status });
  }

  let proposalId = null;
  let proposalStatus = null;
  let proposalSummary = null;
  let answer = scrub(String(data.answer || ''));

  if (data.proposal && data.proposal.action === 'MM_PO_CREATE') {
    const validation = validatePoProposal(data.proposal.payload);
    if (!validation.isValid) {
      answer = `Draft Purchase Order needs more details: ${validation.message}`;
    } else {
      proposalId = crypto.randomUUID();
      proposalStatus = 'PENDING';
      proposalSummary = scrub(String(data.proposal.summary || 'Create Purchase Order')).slice(0, 500);
      await db.run(INSERT.into('saps4hana.ai.AgentProposal').entries({
        id: proposalId,
        session_id: activeSessionId,
        userId,
        actionName: 'MM_PO_CREATE',
        status: 'PENDING',
        summary: proposalSummary,
        payloadJson: scrub(JSON.stringify(data.proposal.payload)),
        createdAt: new Date().toISOString()
      }));
    }
  }

  await db.run(INSERT.into('saps4hana.ai.AgentMessage').entries({
    id: crypto.randomUUID(),
    session_id: activeSessionId,
    seq: seq++,
    role: 'assistant',
    content: answer,
    promptTokens: data.promptTokens ?? null,
    completionTokens: data.completionTokens ?? null,
    model: data.model || null,
    createdAt: new Date().toISOString()
  }));
  await db.run(UPDATE('saps4hana.ai.AgentSession').set({ updatedAt: new Date().toISOString() }).where({ id: activeSessionId }));

  return {
    sessionId: activeSessionId,
    answer,
    proposalId,
    proposalStatus,
    proposalSummary,
    toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
    model: data.model || model || '',
    promptTokens: data.promptTokens ?? null,
    completionTokens: data.completionTokens ?? null
  };
}

module.exports = {
  getAgentRuntime,
  getInternalToken,
  timingSafeMatch,
  createTurnToken,
  revokeTurnToken,
  verifyTurnContext,
  verifyTurnToken,
  runSidecarTurn
};
