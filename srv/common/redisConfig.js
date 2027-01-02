'use strict';

/**
 * Parses and validates Redis cache configuration from environment variables.
 *
 * When REDIS_URL is unset or blank, returns null so the application runs with
 * local in-memory caching only (graceful zero-dependency fallback).
 *
 * Error messages never include raw URLs, credentials, or passwords.
 */

const ALLOWED_PROTOCOLS = new Set(['redis:', 'rediss:']);

function _boundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Validates a Redis connection URL without exposing credentials in errors.
 *
 * @param {string} rawUrl
 * @param {string} envName
 * @returns {string} normalized URL string
 */
function validateRedisUrl(rawUrl, envName = 'REDIS_URL') {
  const trimmed = String(rawUrl || '').trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Startup check failed: ${envName} must be a valid redis:// or rediss:// URL.`);
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Startup check failed: ${envName} must use redis:// or rediss:// protocol.`);
  }
  if (!parsed.hostname) {
    throw new Error(`Startup check failed: ${envName} must include a hostname.`);
  }
  return trimmed;
}

/**
 * Reads Redis cache settings from env, or null when REDIS_URL is not configured.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {object|null}
 */
function redisCacheSettings(env = process.env) {
  const rawUrl = String(env.REDIS_URL || '').trim();
  if (!rawUrl) return null;

  const url = validateRedisUrl(rawUrl, 'REDIS_URL');
  const rawPassword = env.REDIS_PASSWORD === undefined || env.REDIS_PASSWORD === null
    ? ''
    : String(env.REDIS_PASSWORD).trim();
  if (rawPassword && /[\r\n\0]/.test(rawPassword)) {
    throw new Error('Startup check failed: REDIS_PASSWORD contains invalid control characters.');
  }

  const rawPrefix = String(env.REDIS_KEY_PREFIX || '').trim();
  const keyPrefix = rawPrefix
    ? rawPrefix.replace(/[\r\n\0\s]/g, '').replace(/:*$/, ':')
    : 'saps4hana:cache:';

  if (!keyPrefix || keyPrefix === ':') {
    throw new Error('Startup check failed: REDIS_KEY_PREFIX must contain valid non-whitespace characters.');
  }

  return {
    url,
    password: rawPassword || undefined,
    keyPrefix,
    connectTimeoutMs: _boundedInt(env.REDIS_CONNECT_TIMEOUT_MS, 2000, 100, 30000),
    commandTimeoutMs: _boundedInt(env.REDIS_COMMAND_TIMEOUT_MS, 500, 50, 10000),
    defaultTtlMs: _boundedInt(env.REDIS_DEFAULT_TTL_MS, 60000, 1000, 86400000),
    maxPayloadBytes: _boundedInt(env.REDIS_MAX_PAYLOAD_BYTES, 1048576, 1024, 16777216),
    failureThreshold: _boundedInt(env.REDIS_FAILURE_THRESHOLD, 3, 1, 50),
    circuitResetMs: _boundedInt(env.REDIS_CIRCUIT_RESET_MS, 15000, 500, 300000)
  };
}

module.exports = {
  ALLOWED_PROTOCOLS,
  validateRedisUrl,
  redisCacheSettings
};
