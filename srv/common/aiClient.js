'use strict';

const getLogger = require('./logger');

const logger = getLogger('ai-client');

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const NVIDIA_MODEL = 'meta/llama-3.2-11b-vision-instruct';
const SAP_MODEL = 'gpt-4o';
const DEPRECATED_NVIDIA_MODELS = new Set([
  'nvidia/nemotron-3-super-120b-a12b',
  'meta/llama-3.1-70b-instruct',
  'meta/llama-3.1-8b-instruct',
  'meta/llama-3.3-70b-instruct'
]);

let _nvidia = null;

/** Numeric env var with default; ignores blank/NaN. */
function num(name, fallback) {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== '' && !Number.isNaN(v) ? v : fallback;
}

function flag(name, defaultValue = false) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return defaultValue;
  return /^(1|true|yes)$/i.test(String(raw).trim());
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4})|(?:\(\d{3}\)\s*\d{3}[\s.-]?\d{4})/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const CREDENTIAL_RE = /(?:Bearer\s+[A-Za-z0-9\-._~+/]+=*)|(?:Basic\s+[A-Za-z0-9+/]+=*)|(?:nvapi-[A-Za-z0-9\-_]{20,})|(?:sk-[A-Za-z0-9\-_]{20,})/gi;

function redactExternalText(text) {
  return String(text ?? '')
    .replace(CREDENTIAL_RE, '[REDACTED_CREDENTIAL]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(PHONE_RE, '[REDACTED_PHONE]')
    .replace(IBAN_RE, '[REDACTED_IBAN]');
}

function redactExternalMessages(messages) {
  if (!flag('AI_EXTERNAL_MASK_PII', true) || !Array.isArray(messages)) return messages;
  return messages.map((m) => (m && typeof m.content === 'string'
    ? { ...m, content: redactExternalText(m.content) }
    : m));
}

/**
 * Provider selection (all from env, see .env.example):
 *   AI_PROVIDER = sap | nvidia   (required: business data never leaves on a default)
 * SAP AI Core (SAP Cloud SDK for AI, orchestration service):
 *   AICORE_SERVICE_KEY, AI_SAP_MODEL, AI_SAP_RESOURCE_GROUP, AI_SAP_MASK_PII
 * NVIDIA NIM (OpenAI-compatible):
 *   NVIDIA_API_KEY, NVIDIA_BASE_URL, NVIDIA_MODEL
 * Common: AI_TIMEOUT_MS, AI_MAX_RETRIES, AI_TEMPERATURE, AI_MAX_TOKENS
 */
/** True when AICORE_SERVICE_KEY is a real service key (valid JSON with https URLs), not a placeholder. */
function hasSapKey() {
  try {
    const k = JSON.parse(process.env.AICORE_SERVICE_KEY || '');
    return /^https:\/\//.test(k.url) && /^https:\/\//.test(k.serviceurls?.AI_API_URL) && !!k.clientid && !!k.clientsecret;
  } catch {
    return false;
  }
}

function getProvider() {
  return (process.env.AI_PROVIDER || '').trim().toLowerCase();
}

function notConfigured(msg) {
  const err = new Error(`AI provider not configured: ${msg}`);
  err.code = 'AI_NOT_CONFIGURED';
  return err;
}

function requireProvider() {
  const provider = getProvider();
  if (provider !== 'sap' && provider !== 'nvidia') throw notConfigured('AI_PROVIDER must be set to sap or nvidia');
  return provider;
}

function getDefaultModel() {
  if (getProvider() === 'sap') {
    return (process.env.AI_SAP_MODEL || SAP_MODEL).trim();
  }
  const configured = (process.env.NVIDIA_MODEL || '').trim();
  if (configured && DEPRECATED_NVIDIA_MODELS.has(configured)) {
    logger.warn(`Configured NVIDIA_MODEL "${configured}" is inactive/deprecated on NVIDIA NIM; falling back to "${NVIDIA_MODEL}"`);
    return NVIDIA_MODEL;
  }
  return configured || NVIDIA_MODEL;
}

// ---------------- SAP AI Core via @sap-ai-sdk/orchestration ----------------
/** One client for chat and streaming, so masking and the resource group apply to both. */
function sapClient(model, options) {
  if (!hasSapKey()) throw notConfigured('AICORE_SERVICE_KEY is missing or not a valid service key JSON');
  const { OrchestrationClient, buildDpiMaskingProvider } = require('@sap-ai-sdk/orchestration');
  const config = {
    promptTemplating: {
      model: {
        name: model,
        params: {
          temperature: options.temperature ?? num('AI_TEMPERATURE', 0.2),
          max_tokens: options.maxTokens ?? num('AI_MAX_TOKENS', 4096)
        }
      }
    }
  };
  if (flag('AI_SAP_MASK_PII', true)) {
    // SAP Data Privacy Integration: pseudonymize personal data before it reaches the LLM, restored in the answer.
    config.masking = {
      providers: [buildDpiMaskingProvider({
        method: 'pseudonymization',
        entities: ['profile-person', 'profile-email', 'profile-phone', 'profile-address']
      })]
    };
  }
  const deployment = {};
  if ((process.env.AI_SAP_RESOURCE_GROUP || '').trim()) deployment.resourceGroup = process.env.AI_SAP_RESOURCE_GROUP.trim();
  return new OrchestrationClient(config, deployment);
}

async function chatSap(messages, options) {
  const model = options.model || getDefaultModel();
  const client = sapClient(model, options);
  const last = messages[messages.length - 1];
  const res = await client.chatCompletion(
    { messages: [last], messagesHistory: messages.slice(0, -1) },
    { timeout: num('AI_TIMEOUT_MS', 60000) }
  );
  const u = res.getTokenUsage?.() || {};
  return {
    content: res.getContent() ?? '',
    model,
    usage: { prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens },
    finishReason: res.getFinishReason?.()
  };
}

// ---------------- NVIDIA NIM via openai ----------------
function getNvidia() {
  if (_nvidia) return _nvidia;
  const apiKey = (process.env.NVIDIA_API_KEY || '').trim();
  if (!apiKey) throw notConfigured('NVIDIA_API_KEY is missing');
  const OpenAI = require('openai');
  _nvidia = new OpenAI({
    apiKey,
    baseURL: (process.env.NVIDIA_BASE_URL || NVIDIA_BASE_URL).trim(),
    timeout: num('AI_TIMEOUT_MS', 60000),
    maxRetries: num('AI_MAX_RETRIES', 1)
  });
  return _nvidia;
}

function resolveNvidiaModel(requestedModel) {
  const model = requestedModel || getDefaultModel();
  if (DEPRECATED_NVIDIA_MODELS.has(model)) {
    logger.warn(`Requested NVIDIA model "${model}" is inactive/deprecated on NVIDIA NIM; falling back to "${NVIDIA_MODEL}"`);
    return NVIDIA_MODEL;
  }
  return model;
}

async function chatNvidia(messages, options) {
  const model = resolveNvidiaModel(options.model);
  const safeMessages = redactExternalMessages(messages);
  const res = await getNvidia().chat.completions.create({
    model,
    messages: safeMessages,
    temperature: options.temperature ?? num('AI_TEMPERATURE', 0.2),
    max_tokens: options.maxTokens ?? num('AI_MAX_TOKENS', 4096)
  });
  return {
    content: res?.choices?.[0]?.message?.content ?? '',
    model: res?.model || model,
    usage: res?.usage || null,
    finishReason: res?.choices?.[0]?.finish_reason
  };
}

/**
 * Sends a chat completion request to the configured provider.
 * @param {Array<{role:'system'|'user'|'assistant', content:string}>} messages
 * @param {{model?:string, temperature?:number, maxTokens?:number}} [options]
 * @returns {Promise<{content:string, model:string, usage:object|null, finishReason?:string}>}
 */
async function chat(messages, options = {}) {
  const provider = requireProvider();
  const started = Date.now();
  const out = provider === 'sap' ? await chatSap(messages, options) : await chatNvidia(messages, options);
  logger.info(`chat ok provider=${provider} model=${out.model} ms=${Date.now() - started} tokens=${out.usage?.total_tokens ?? 'n/a'}`);
  return out;
}

/**
 * Streams the answer as text deltas from the configured provider.
 * @param {Array<{role:string, content:string}>} messages
 * @param {{model?:string, signal?:AbortSignal}} [options] signal: aborting it cancels the provider request
 * @returns {AsyncGenerator<string|{thinking:true}>} yields text chunks (or a thinking heartbeat); returns {model, finishReason}
 */
async function* chatStream(messages, options = {}) {
  const provider = requireProvider();
  if (provider === 'sap') {
    const model = options.model || getDefaultModel();
    const client = sapClient(model, options);
    const res = await client.stream({ messages: [messages[messages.length - 1]], messagesHistory: messages.slice(0, -1) }, options.signal);
    for await (const chunk of res.stream.toContentStream()) yield chunk;
    return { model };
  }
  const model = resolveNvidiaModel(options.model);
  const safeMessages = redactExternalMessages(messages);
  const stream = await getNvidia().chat.completions.create({
    model, messages: safeMessages, stream: true,
    temperature: options.temperature ?? num('AI_TEMPERATURE', 0.2),
    max_tokens: options.maxTokens ?? num('AI_MAX_TOKENS', 4096)
  }, { signal: options.signal });
  let usedModel = model, finish = null;
  for await (const part of stream) {
    usedModel = part.model || usedModel;
    const choice = part.choices?.[0];
    if (choice?.finish_reason) finish = choice.finish_reason;
    const delta = choice?.delta?.content;
    if (delta) yield delta;
    // Reasoning models think first; surface that as a heartbeat so the client can show progress without exposing it.
    else if (choice?.delta?.reasoning_content) yield { thinking: true };
  }
  return { model: usedModel, finishReason: finish };
}

/** Convenience wrapper: single question in, answer out. */
async function askAI(question, options = {}) {
  const messages = [];
  if (options.system) messages.push({ role: 'system', content: options.system });
  messages.push({ role: 'user', content: question });
  return chat(messages, options);
}

/** Test hook: reset cached clients (e.g. after changing env vars). */
function _reset() {
  _nvidia = null;
}

module.exports = { chat, chatStream, askAI, getDefaultModel, getProvider, num, redactExternalText, _reset };
