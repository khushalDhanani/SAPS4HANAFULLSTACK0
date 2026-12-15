'use strict';

const cds = require('@sap/cds');

const CREDENTIAL_REGEX = /(?:Bearer\s+[A-Za-z0-9\-._~+/]+=*)|(?:Basic\s+[A-Za-z0-9+/]+=*)|(?:nvapi-[A-Za-z0-9\-_]{20,})|(?:sk-[A-Za-z0-9\-_]{20,})/gi;
const SENSITIVE_KEY_REGEX = /^(?:password|secret|client_secret|authorization)$/i;

function _scrubString(str) {
  return CREDENTIAL_REGEX.test(str) ? str.replace(CREDENTIAL_REGEX, '[REDACTED_CREDENTIAL]') : str;
}

function scrubArg(arg, seen = new WeakSet()) {
  if (typeof arg === 'string') {
    return _scrubString(arg);
  }
  if (!arg || typeof arg !== 'object') return arg;
  if (seen.has(arg)) return arg;
  seen.add(arg);

  if (arg instanceof Error) {
    const cleanMsg = typeof arg.message === 'string' ? _scrubString(arg.message) : arg.message;
    const cleanConfig = arg.config && typeof arg.config === 'object' ? scrubArg(arg.config, seen) : arg.config;
    if (cleanMsg === arg.message && cleanConfig === arg.config) return arg;
    const clone = new Error(cleanMsg);
    clone.name = arg.name;
    if (arg.code !== undefined) clone.code = arg.code;
    if (arg.status !== undefined) clone.status = arg.status;
    if (arg.statusCode !== undefined) clone.statusCode = arg.statusCode;
    if (cleanConfig !== undefined) clone.config = cleanConfig;
    if (typeof arg.stack === 'string') clone.stack = _scrubString(arg.stack);
    return clone;
  }

  let modified = false;
  const sanitized = Array.isArray(arg) ? [] : {};
  for (const [k, v] of Object.entries(arg)) {
    if (typeof k === 'string' && SENSITIVE_KEY_REGEX.test(k) && typeof v === 'string') {
      sanitized[k] = '[REDACTED_CREDENTIAL]';
      modified = true;
    } else {
      const next = scrubArg(v, seen);
      sanitized[k] = next;
      if (next !== v) modified = true;
    }
  }
  return modified ? sanitized : arg;
}

/**
 * Formatter that injects the CAP context correlation ID (cds.context.id)
 * into plain text log outputs, while maintaining full argument compatibility
 * with Jest spy assertions (e.g. expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(...))).
 */
function correlationPlainFormat(label, level, ...args) {
  const corrId = cds.context?.id || cds.context?.correlation_id;
  const prefix = corrId ? `[${label}] [${corrId}] - ` : `[${label}] - `;

  const cleanArgs = args.map((arg) => scrubArg(arg));

  if (cleanArgs.length === 1 && typeof cleanArgs[0] === 'string') {
    return [`${prefix}${cleanArgs[0]}`];
  }
  if (typeof cleanArgs[0] === 'string') {
    return [`${prefix}${cleanArgs[0]}`, ...cleanArgs.slice(1)];
  }
  return [prefix.trimEnd(), ...cleanArgs];
}

function correlationJsonFormat(label, level, ...args) {
  const cleanArgs = args.map((arg) => scrubArg(arg));
  return cds.log.formatters.json(label, level, ...cleanArgs);
}

/**
 * Configure CAP logging formatters based on cds.env.log.format.
 * In JSON mode ('json'), wraps CAP's built-in JSON formatter with scrubArg.
 * In plain mode (default), uses correlationPlainFormat.
 */
function configureLogger() {
  const isJson = cds.env?.log?.format === 'json';
  const formatter = isJson ? correlationJsonFormat : correlationPlainFormat;

  if (!cds.log.formatters.plain || cds.log.formatters.plain !== correlationPlainFormat) {
    cds.log.formatters.plain = correlationPlainFormat;
  }
  cds.log.format = formatter;

  // Propagate updated formatter to any already-created loggers
  if (cds.log.loggers) {
    for (const id in cds.log.loggers) {
      const logger = cds.log.loggers[id];
      if (typeof logger?.setFormat === 'function') {
        logger.setFormat(formatter);
      }
    }
  }
}

// Initial configuration
configureLogger();

// If cds.env updates later, re-apply
if (cds.once) {
  cds.once('env', configureLogger);
}

/**
 * Retrieve a CAP logger instance for the specified module/label.
 *
 * @param {string} label - Logger identifier (e.g. 'purchase-order', 'sales-inquiry', 'auth')
 * @param {string|number|Object} [options] - Optional log level or logger options
 * @returns {Object} CAP logger with .error(), .warn(), .info(), .debug(), .trace(), and level gates
 */
function getLogger(label, options) {
  return cds.log(label, options);
}

module.exports = getLogger;
module.exports.getLogger = getLogger;
module.exports.configureLogger = configureLogger;
module.exports.correlationPlainFormat = correlationPlainFormat;
module.exports.log = cds.log;
