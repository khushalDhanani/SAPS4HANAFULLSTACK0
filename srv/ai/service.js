'use strict';

const cds = require('@sap/cds');
const { MemoryStore } = require('express-rate-limit');
const aiClient = require('../common/aiClient');
const getLogger = require('../common/logger');
const { readRoles } = require('../auth/permissions');
const { authorizeExpressRequest } = require('../auth/authorization/capEnforcer');
const { isAIChatEnabled } = require('../common/productionGuard');
const mmAgent = require('./mmAgent');
const mmTools = require('./mmTools');
const langgraphClient = require('./langgraphClient');

const logger = getLogger('ai-service');
const MAX_QUESTION_LENGTH = aiClient.num('AI_MAX_QUESTION_LENGTH', 8000);
const MAX_SYSTEM_LENGTH = aiClient.num('AI_MAX_SYSTEM_LENGTH', 96000);
const MAX_HISTORY = aiClient.num('AI_MAX_HISTORY', 20);
const DEFAULT_REQUESTS_PER_HOUR = 60;
const HOUR_MS = 60 * 60 * 1000;
const configuredLimit = Math.floor(aiClient.num('AI_MAX_REQUESTS_PER_HOUR', DEFAULT_REQUESTS_PER_HOUR));
const MAX_REQUESTS_PER_HOUR = configuredLimit >= 1 ? configuredLimit : DEFAULT_REQUESTS_PER_HOUR;
// shortcut: counted in this process, move to a shared store once more than one app instance runs.
const requestCounts = new MemoryStore();
requestCounts.init({ windowMs: HOUR_MS });
const CREDENTIAL_REGEX = /(?:Bearer\s+[A-Za-z0-9\-._~+/]+=*)|(?:Basic\s+[A-Za-z0-9+/]+=*)|(?:nvapi-[A-Za-z0-9\-_]{20,})|(?:sk-[A-Za-z0-9\-_]{20,})/gi;
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_\-.:]*(?:\/[a-zA-Z0-9_\-.:]+)*$/;

function scrub(str) {
  return String(str || '').replace(CREDENTIAL_REGEX, '[REDACTED_CREDENTIAL]');
}

/**
 * Validates chat input ({messages, system?, model?}) and returns the full message list for the provider.
 * Throws {status, message} on invalid input. Enforces untrusted input defense:
 * - Drops unauthorized roles (e.g. injected 'system' in messages history).
 * - Enforces character length limits on user messages and system prompt.
 * - Scrubs sensitive tokens/credentials.
 * - Validates model identifier against safe alphanumeric pattern.
 */
function prepareChat(data) {
  if (!data || typeof data !== 'object') {
    throw Object.assign(new Error('chat request body must be an object'), { status: 400 });
  }

  // Model validation
  let model;
  if (data.model !== undefined && data.model !== null && data.model !== '') {
    if (typeof data.model !== 'string' || !SAFE_MODEL_REGEX.test(data.model) || data.model.includes('..')) {
      throw Object.assign(new Error('invalid model name format'), { status: 400 });
    }
    // A user may not choose where the data goes or what it costs: only the configured or listed models.
    const allowed = [aiClient.getDefaultModel(), ...(process.env.AI_ALLOWED_MODELS || '').split(',').map((m) => m.trim())];
    if (!allowed.includes(data.model)) {
      throw Object.assign(new Error('this model is not allowed'), { status: 400 });
    }
    model = data.model;
  }

  // System prompt validation and redaction
  let system = typeof data.system === 'string' && data.system.trim() ? data.system.trim() : null;
  if (system) {
    if (system.length > MAX_SYSTEM_LENGTH) {
      throw Object.assign(new Error(`system prompt exceeds ${MAX_SYSTEM_LENGTH} characters`), { status: 400 });
    }
    system = scrub(system);
  }

  // User and Assistant messages validation
  const msgs = (data.messages || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: scrub(m.content.trim()) }))
    .slice(-MAX_HISTORY);

  const last = msgs[msgs.length - 1];
  if (!last || last.role !== 'user' || !last.content) {
    throw Object.assign(new Error('a user message is required'), { status: 400 });
  }

  if (last.content.length > MAX_QUESTION_LENGTH) {
    throw Object.assign(new Error(`question exceeds ${MAX_QUESTION_LENGTH} characters`), { status: 400 });
  }

  for (const m of msgs.slice(0, -1)) {
    if (m.content.length > MAX_QUESTION_LENGTH) {
      throw Object.assign(new Error(`message exceeds ${MAX_QUESTION_LENGTH} characters`), { status: 400 });
    }
  }

  return { messages: system ? [{ role: 'system', content: system }, ...msgs] : msgs, model };
}

/**
 * Counts one request to the provider for this user, and throws 429 above the hourly limit. Called right before the
 * provider and not on the URL, because one OData $batch can hold many questions.
 */
async function countRequest(user) {
  const { totalHits, resetTime } = await requestCounts.increment(String(user.id).toUpperCase());
  if (totalHits <= MAX_REQUESTS_PER_HOUR) return;
  const seconds = Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  if (totalHits === MAX_REQUESTS_PER_HOUR + 1) logger.warn(`AI request limit of ${MAX_REQUESTS_PER_HOUR} per hour reached by one user`);
  throw Object.assign(
    new Error(`You have reached the limit of ${MAX_REQUESTS_PER_HOUR} AI requests per hour. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`),
    { status: 429, retryAfter: seconds }
  );
}

/** Maps provider errors to HTTP status + message, ensuring credentials are never reflected. */
function mapError(err) {
  const safeMsg = scrub(err.message || 'unknown error');
  if (err.code === 'AI_NOT_CONFIGURED') return { status: 503, message: safeMsg };
  return { status: err.status === 429 ? 429 : 502, message: `AI provider error: ${safeMsg}` };
}

// The roles of AIService in srv/auth/permissions.json, the one permission source (the CDS @requires match it).
const ALLOWED_AI_ROLES = Object.freeze(readRoles('AIService'));

function isAuthenticated(user) {
  return Boolean(
    user &&
    user.id &&
    user.id !== 'anonymous' &&
    !user._is_anonymous &&
    typeof user.is === 'function' &&
    user.is('authenticated-user')
  );
}

function isAuthorized(user) {
  if (!isAuthenticated(user)) return false;
  return ALLOWED_AI_ROLES.some((role) => user.is(role));
}

/**
 * Express handler for POST /ai/chat/stream — Server-Sent Events with {delta} chunks, then {done, model}.
 * Mounted from server.js behind the CAP auth middlewares; strictly requires an authenticated user with an operational role.
 */
async function streamHandler(req, res) {
  const user = (req && req.user) || (cds.context && cds.context.user);
  if (!isAuthenticated(user)) {
    logger.warn('streamHandler: rejected unauthenticated request');
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const authResult = await authorizeExpressRequest({
    req: { ...req, user },
    res,
    resource: 'AIService',
    operation: 'read'
  });
  if (!authResult.allowed) {
    return;
  }

  if (!isAIChatEnabled()) return res.status(503).json({ error: 'AI chat is disabled' });

  let input;
  try {
    input = prepareChat(req.body || {});
    await countRequest(user);
  } catch (e) {
    if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
    return res.status(e.status || 400).json({ error: e.message });
  }
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  // The browser closed the tab or stopped the answer: cancel the provider request instead of generating into nothing.
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  const gen = aiClient.chatStream(input.messages, { model: input.model, signal: abort.signal });
  try {
    let r;
    while (!(r = await gen.next()).done) {
      if (abort.signal.aborted) break;
      send(typeof r.value === 'string' ? { delta: r.value } : r.value);
    }
    if (!abort.signal.aborted) send({ done: true, model: r.value?.model || aiClient.getDefaultModel(), finishReason: r.value?.finishReason || null });
  } catch (err) {
    if (!abort.signal.aborted) {
      const m = mapError(err);
      logger.error(`chat/stream failed: ${err.status || ''} ${m.message}`);
      send({ error: m.message, status: m.status });
    }
  } finally {
    if (abort.signal.aborted) {
      logger.info('chat/stream stopped: the browser disconnected');
      await gen.return?.().catch(() => {});
    }
  }
  res.end();
}

module.exports = class AIService extends cds.ApplicationService {
  async init() {
    this.on('askAI', (req) => this._run(req, { messages: [{ role: 'user', content: req.data.question || '' }], system: req.data.system, model: req.data.model }));
    this.on('chat', (req) => this._run(req, req.data));
    return super.init();
  }

  async _run(req, data) {
    if (!isAuthenticated(req && req.user)) {
      return req.reject(401, 'Unauthorized');
    }
    if (!isAuthorized(req && req.user)) {
      return req.reject(403, 'Forbidden');
    }
    if (!isAIChatEnabled()) return req.reject(503, 'AI chat is disabled');
    let input;
    try {
      input = prepareChat(data);
      await countRequest(req.user);
    } catch (e) {
      return req.reject(e.status || 400, e.message);
    }
    try {
      const result = await aiClient.chat(input.messages, { model: input.model });
      return {
        answer: result.content,
        model: result.model,
        promptTokens: result.usage?.prompt_tokens ?? null,
        completionTokens: result.usage?.completion_tokens ?? null
      };
    } catch (err) {
      const m = mapError(err);
      logger.error(`${req.event} failed: ${err.status || ''} ${m.message}`);
      return req.reject(m.status, m.message);
    }
  }
};
async function authorizeAgentExpress(req, res) {
  const user = (req && req.user) || (cds.context && cds.context.user);
  if (!isAuthenticated(user)) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  const authResult = await authorizeExpressRequest({
    req: { ...req, user },
    res,
    resource: 'AIService',
    operation: 'read'
  });
  if (!authResult.allowed) return null;
  if (!isAIChatEnabled()) {
    res.status(503).json({ error: 'AI chat is disabled' });
    return null;
  }
  return user;
}

async function agentTurnHandler(req, res) {
  const user = await authorizeAgentExpress(req, res);
  if (!user) return;
  let input;
  try {
    input = prepareChat({ messages: [{ role: 'user', content: req.body?.message || '' }], model: req.body?.model });
    await countRequest(user);
  } catch (e) {
    if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
    return res.status(e.status || 400).json({ error: e.message });
  }
  req.user = user;
  try {
    const turnParams = {
      req,
      sessionId: req.body?.sessionId || null,
      message: req.body.message,
      model: input.model,
      aiClient,
      scrub
    };
    const out = langgraphClient.getAgentRuntime() === 'langgraph'
      ? await langgraphClient.runSidecarTurn(turnParams)
      : await mmAgent.runAgentTurn(turnParams);
    return res.json(out);
  } catch (err) {
    const status = err.status || mapError(err).status;
    const msg = err.status ? scrub(err.message) : mapError(err).message;
    logger.error(`agent/turn failed: ${status} ${msg}`);
    return res.status(status).json({ error: msg });
  }
}

async function agentProposalHandler(req, res, mode) {
  const user = await authorizeAgentExpress(req, res);
  if (!user) return;
  const proposalId = req.body?.proposalId;
  if (!proposalId) return res.status(400).json({ error: 'proposalId is required' });
  req.user = user;
  try {
    const out = mode === 'approve'
      ? await mmAgent.approveProposal({ req, proposalId, scrub })
      : await mmAgent.rejectProposal({ req, proposalId, reason: req.body?.reason, scrub });
    return res.json(out);
  } catch (err) {
    const status = err.status || 502;
    const msg = scrub(err.message || 'Proposal action failed');
    logger.error(`agent/${mode} failed: ${status} ${msg}`);
    return res.status(status).json({ error: msg });
  }
}

async function agentInternalToolHandler(req, res) {
  let expectedToken;
  try {
    expectedToken = langgraphClient.getInternalToken();
  } catch (err) {
    return res.status(err.status || 503).json({ error: err.message });
  }
  const provided = req.get?.('x-agent-internal-token') || req.headers?.['x-agent-internal-token'];
  if (!langgraphClient.timingSafeMatch(provided, expectedToken)) {
    return res.status(401).json({ error: 'Unauthorized internal agent request' });
  }
  let turnContext;
  try {
    turnContext = langgraphClient.verifyTurnContext(req.body?.turnToken);
  } catch (err) {
    return res.status(err.status || 401).json({ error: scrub(err.message) });
  }
  const tool = req.body?.tool;
  if (!tool) return res.status(400).json({ error: 'tool is required' });
  try {
    const result = await mmTools.executeMmTool(tool, req.body?.args || {}, turnContext);
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: scrub(err.message || 'Tool execution failed') });
  }
}

module.exports.prepareChat = prepareChat;
module.exports.streamHandler = streamHandler;
module.exports.agentTurnHandler = agentTurnHandler;
module.exports.agentApproveHandler = (req, res) => agentProposalHandler(req, res, 'approve');
module.exports.agentRejectHandler = (req, res) => agentProposalHandler(req, res, 'reject');
module.exports.agentInternalToolHandler = agentInternalToolHandler;
