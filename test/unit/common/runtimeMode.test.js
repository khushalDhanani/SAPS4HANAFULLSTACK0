'use strict';

const cds = require('@sap/cds');
const { runtimeMode, isBtp, assertRuntimeMode } = require('../../../srv/common/runtimeMode');
const { assertDevFlagsOff, assertS4ConnectionConfig, assertLocalAuthSecret } = require('../../../srv/common/productionGuard');
const { effectiveRoleSource } = require('../../../srv/auth/authorization/capEnforcer');
const { resolveDestination } = require('../../../srv/integration/s4hana/S4DestinationResolver');
const selfHostedAuth = require('../../../srv/auth/selfHostedAuth');

const SELF = { NODE_ENV: 'production', CDS_ENV: 'selfhosted' };
const GOOD = 'a-signing-secret-made-up-for-this-test-0123456789'; // not a real secret
const noFiles = { readFileSync: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } };

describe('Unit: runtimeMode (ADR-0005, gap G-01)', () => {
  test.each([
    [{ NODE_ENV: 'test', CDS_ENV: 'selfhosted' }, 'test'],
    [{ NODE_ENV: 'production' }, 'btp'],
    [SELF, 'selfhosted'],
    [{ NODE_ENV: 'Production', CDS_ENV: 'hybrid, SelfHosted' }, 'selfhosted'],
    [{ NODE_ENV: 'development' }, 'development'],
    [{}, 'development'],
  ])('%j → %s', (env, mode) => {
    expect(runtimeMode(env)).toBe(mode);
    expect(isBtp(env)).toBe(mode === 'btp');
  });

  test('refuses the selfhosted profile outside production', () => {
    expect(() => assertRuntimeMode({ CDS_ENV: 'selfhosted' })).toThrow(/needs NODE_ENV=production/);
    expect(() => assertRuntimeMode({ NODE_ENV: 'development', CDS_ENV: 'selfhosted' })).toThrow(/needs NODE_ENV=production/);
    expect(() => assertRuntimeMode(SELF)).not.toThrow();
    expect(() => assertRuntimeMode({ NODE_ENV: 'development' })).not.toThrow();
  });
});

describe('Unit: productionGuard in self-hosted production', () => {
  test('keeps the dev flags off but allows LOCAL_AUTH_SECRET, which BTP refuses', () => {
    expect(() => assertDevFlagsOff({ ...SELF, LOCAL_AUTH_SECRET: GOOD })).not.toThrow();
    expect(() => assertDevFlagsOff({ ...SELF, ENABLE_DEV_TOKEN_ISSUER: 'true' })).toThrow(/ENABLE_DEV_TOKEN_ISSUER/);
    expect(() => assertDevFlagsOff({ NODE_ENV: 'production', LOCAL_AUTH_SECRET: GOOD })).toThrow(/LOCAL_AUTH_SECRET must not be set in production/);
  });

  test('does not require LOCAL_AUTH_SECRET, but refuses a weak one', () => {
    expect(() => assertLocalAuthSecret(SELF, { fsImpl: noFiles })).not.toThrow();
    expect(() => assertLocalAuthSecret({ ...SELF, LOCAL_AUTH_SECRET: 'short' }, { fsImpl: noFiles })).toThrow(/at least 32 bytes/);
    expect(() => assertLocalAuthSecret({ ...SELF, LOCAL_AUTH_SECRET: GOOD }, { fsImpl: noFiles })).not.toThrow();
  });

  test('takes the S/4 connection from local settings, not a BTP destination', () => {
    expect(() => assertS4ConnectionConfig({ ...SELF, S4_DESTINATION_URL: 'https://h:443', S4_CLIENT: '100' })).not.toThrow();
    expect(() => assertS4ConnectionConfig(SELF)).toThrow(/missing: S4_DESTINATION_URL, S4_CLIENT/);
  });
});

describe('Unit: role source and S/4 destination in self-hosted production', () => {
  test('roles come from the app database; BTP keeps mapped; an explicit override still wins', () => {
    expect(effectiveRoleSource(SELF)).toBe('database');
    expect(effectiveRoleSource({ NODE_ENV: 'production' })).toBe('mapped');
    expect(effectiveRoleSource({ ...SELF, APP_USER_ROLE_SOURCE: 'mapped' })).toBe('mapped');
  });

  test('a failed destination lookup falls back to S4_DESTINATION_URL only off BTP', async () => {
    const client = (env) => ({
      _env: env,
      destinationName: 'S4',
      _getDestination: async () => { throw new Error('no destination service'); },
    });
    const env = { S4_DESTINATION_URL: 'https://s4.example.invalid:443/', S4_CLIENT: '100' };
    await expect(resolveDestination(client({ ...SELF, ...env }), { allowSystemCredentials: true }))
      .resolves.toMatchObject({ url: 'https://s4.example.invalid:443' });
    await expect(resolveDestination(client({ NODE_ENV: 'production', ...env }), { allowSystemCredentials: true }))
      .rejects.toMatchObject({ status: 503 });
  });
});

describe('Unit: selfHostedAuth', () => {
  const run = (req) => { cds.context = {}; const next = jest.fn(); selfHostedAuth(req, {}, next); return next; };

  test('keeps the user of a valid SAP session cookie', () => {
    const user = new cds.User({ id: 'JDOE', roles: ['PMUser'] });
    const req = { sapSessionId: 's1', user };
    expect(run(req)).toHaveBeenCalled();
    expect(req.user).toBe(user);
  });

  test('makes every request without a session anonymous, whatever user it carries', () => {
    const req = { user: new cds.User({ id: 'forged' }) };
    expect(run(req)).toHaveBeenCalled();
    expect(req.user._is_anonymous).toBe(true);
  });
});
