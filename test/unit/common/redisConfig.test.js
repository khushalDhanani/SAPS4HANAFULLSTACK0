'use strict';

const { validateRedisUrl, redisCacheSettings } = require('../../../srv/common/redisConfig');

describe('redisConfig', () => {
  describe('validateRedisUrl', () => {
    test('accepts valid redis:// and rediss:// URLs', () => {
      expect(validateRedisUrl('redis://localhost:6379')).toBe('redis://localhost:6379');
      expect(validateRedisUrl('rediss://cache.example.invalid:6380/0')).toBe('rediss://cache.example.invalid:6380/0');
      expect(validateRedisUrl('  redis://127.0.0.1:6379  ')).toBe('redis://127.0.0.1:6379');
    });

    test.each([
      ['not a url', 'not-a-url', 'valid redis:// or rediss:// URL'],
      ['http scheme', 'http://cache.example.invalid:6379', 'must use redis:// or rediss://'],
      ['https scheme', 'https://cache.example.invalid:6379', 'must use redis:// or rediss://'],
      ['missing host', 'redis://:6379', 'valid redis:// or rediss:// URL'],
      ['empty', '', 'valid redis:// or rediss:// URL']
    ])('rejects %s without leaking credentials', (_label, input, expectedText) => {
      const secretUrl = input.includes('://') ? input.replace('://', '://user:supersecret@') : input;
      let errMsg = '';
      try {
        validateRedisUrl(secretUrl, 'REDIS_URL');
      } catch (err) {
        errMsg = err.message;
      }
      expect(errMsg).toContain(expectedText);
      expect(errMsg).not.toContain('supersecret');
      if (input) expect(errMsg).not.toContain(secretUrl);
    });

    test('rejects redis URL with empty hostname', () => {
      expect(() => validateRedisUrl('redis:///socket', 'REDIS_URL'))
        .toThrow('REDIS_URL must include a hostname');
    });

    test('uses custom env variable name in error messages', () => {
      expect(() => validateRedisUrl('ftp://example.invalid', 'SESSION_STORE_URL'))
        .toThrow('SESSION_STORE_URL must use redis:// or rediss://');
    });
  });

  describe('redisCacheSettings', () => {
    test('returns null when REDIS_URL is absent or blank', () => {
      expect(redisCacheSettings({})).toBeNull();
      expect(redisCacheSettings({ REDIS_URL: '   ' })).toBeNull();
      expect(redisCacheSettings({ REDIS_URL: '', REDIS_PASSWORD: 'ignored' })).toBeNull();
    });

    test('returns defaults when only REDIS_URL is set', () => {
      expect(redisCacheSettings({ REDIS_URL: 'redis://redis.example.invalid:6379' })).toEqual({
        url: 'redis://redis.example.invalid:6379',
        password: undefined,
        keyPrefix: 'saps4hana:cache:',
        connectTimeoutMs: 2000,
        commandTimeoutMs: 500,
        defaultTtlMs: 60000,
        maxPayloadBytes: 1048576,
        failureThreshold: 3,
        circuitResetMs: 15000
      });
    });

    test('clamps numeric bounds and normalizes key prefix', () => {
      const cfg = redisCacheSettings({
        REDIS_URL: 'rediss://cache.example.invalid:6380',
        REDIS_PASSWORD: 'placeholder-not-a-secret',
        REDIS_KEY_PREFIX: ' my app :: ',
        REDIS_CONNECT_TIMEOUT_MS: '5',
        REDIS_COMMAND_TIMEOUT_MS: '999999',
        REDIS_DEFAULT_TTL_MS: 'invalid',
        REDIS_MAX_PAYLOAD_BYTES: '10',
        REDIS_FAILURE_THRESHOLD: '0',
        REDIS_CIRCUIT_RESET_MS: '99999999'
      });
      expect(cfg).toEqual({
        url: 'rediss://cache.example.invalid:6380',
        password: 'placeholder-not-a-secret',
        keyPrefix: 'myapp:',
        connectTimeoutMs: 100,
        commandTimeoutMs: 10000,
        defaultTtlMs: 60000,
        maxPayloadBytes: 1024,
        failureThreshold: 1,
        circuitResetMs: 300000
      });
    });

    test('rejects REDIS_PASSWORD with control characters without leaking value', () => {
      const bad = 'placeholder\r\nFLUSHALL';
      let msg = '';
      try {
        redisCacheSettings({ REDIS_URL: 'redis://127.0.0.1:6379', REDIS_PASSWORD: bad });
      } catch (err) {
        msg = err.message;
      }
      expect(msg).toContain('invalid control characters');
      expect(msg).not.toContain('FLUSHALL');
    });

    test('rejects whitespace/colon-only REDIS_KEY_PREFIX', () => {
      expect(() => redisCacheSettings({ REDIS_URL: 'redis://127.0.0.1:6379', REDIS_KEY_PREFIX: ':::' }))
        .toThrow('REDIS_KEY_PREFIX must contain valid');
    });
  });
});
