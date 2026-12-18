'use strict';

const store = require('../../../srv/auth/sapSessionStore');

const { SapSessionStore, normalizeSapUsername } = store;

describe('srv/auth/sapSessionStore (edge cases & lifecycle)', () => {
  test('normalizeSapUsername rejects empty, >12 char, and invalid-character usernames', () => {
    expect(() => normalizeSapUsername('')).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => normalizeSapUsername('TOOLONGUSER123')).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => normalizeSapUsername('BAD USER!')).toThrow(expect.objectContaining({ status: 400 }));
    expect(normalizeSapUsername(' sap_user.1 ')).toBe('SAP_USER.1');
  });

  test('createSession, getSession, and getCredentials handle secret key, byRole scope, pmNotificationTypes, and expiry', async () => {
    const s = new SapSessionStore();
    try {
      expect(() => s.createSession({ username: 'U1', password: '' })).toThrow(expect.objectContaining({ status: 400 }));

      const created = s.createSession({
        username: 'u1',
        password: 'secret-pass',
        sapClient: '220',
        roles: ['Viewer'],
        scope: { plants: ['1120'], warehouses: [], byRole: { Viewer: { plants: ['1120'], warehouses: [] } } },
        pmNotificationTypes: { ok: true, types: ['M1'] },
        env: { LOCAL_AUTH_SECRET: 'a'.repeat(32) }
      });

      expect(s.getSession(null)).toBeNull();
      expect(s.getCredentials(123)).toBeNull();
      expect(s.getSession('missing')).toBeNull();
      expect(s.getCredentials('missing')).toBeNull();

      const meta = s.getSession(created.sessionId);
      expect(meta.scope.byRole.Viewer.plants).toEqual(['1120']);
      expect(meta.pmNotificationTypes).toEqual({ ok: true, types: ['M1'] });
      expect(s.getCredentials(created.sessionId).password).toBe('secret-pass');

      // Force expiry and verify getSession + getCredentials destroy it
      s._sessions.get(created.sessionId).expiresAt = Date.now() - 1;
      expect(s.getSession(created.sessionId)).toBeNull();

      const idle = s.createSession({ username: 'u2', password: 'p2', pmNotificationTypes: { ok: false, types: ['X'] } });
      expect(s.getSession(idle.sessionId).pmNotificationTypes).toEqual({ ok: false, types: [] });
      s._sessions.get(idle.sessionId).lastAccessAt = Date.now() - 10 * 60 * 60 * 1000;
      expect(s.getCredentials(idle.sessionId)).toBeNull();
    } finally {
      await s.clearAll();
      clearInterval(s._sweepTimer);
    }
  });

  test('without LOCAL_AUTH_SECRET, destroying one session keeps the shared key and other sessions working', async () => {
    const s = new SapSessionStore();
    try {
      const a = s.createSession({ username: 'u_a', password: 'pa', env: {} });
      const b = s.createSession({ username: 'u_b', password: 'pb', env: {} });
      expect(await s.destroySession(a.sessionId)).toBe(true);
      expect(s.getCredentials(b.sessionId).password).toBe('pb');
      const c = s.createSession({ username: 'u_c', password: 'pc', env: {} });
      expect(s._sessions.get(c.sessionId).enc).toBeTruthy();
      expect(s.getCredentials(c.sessionId).password).toBe('pc');
    } finally {
      await s.clearAll();
      clearInterval(s._sweepTimer);
    }
  });

  test('registerRfcCleanup, destroySessionsForUser, sweepExpired, and clearAll work cleanly', async () => {
    const s = new SapSessionStore();
    try {
      expect(typeof s.registerRfcCleanup('missing', 'not-a-fn')).toBe('function');
      const orphanCleanup = jest.fn();
      s.registerRfcCleanup('missing', orphanCleanup);
      await Promise.resolve();
      expect(orphanCleanup).toHaveBeenCalledTimes(1);

      const s1 = s.createSession({ username: 'u_dup', password: 'p1' });
      const s2 = s.createSession({ username: 'U_DUP', password: 'p2' });
      const activeCleanup = jest.fn();
      const unreg = s.registerRfcCleanup(s1.sessionId, activeCleanup);
      unreg();
      const keptCleanup = jest.fn();
      s.registerRfcCleanup(s1.sessionId, keptCleanup);

      expect(await s.destroySessionsForUser('')).toBe(0);
      expect(await s.destroySessionsForUser('u_dup')).toBe(2);
      expect(activeCleanup).not.toHaveBeenCalled();
      expect(keptCleanup).toHaveBeenCalledTimes(1);
      expect(await s.destroySession(s2.sessionId)).toBe(false);

      const exp = s.createSession({ username: 'u_exp', password: 'p3' });
      s._sessions.get(exp.sessionId).expiresAt = Date.now() - 10;
      s.sweepExpired();
      await Promise.resolve();
      expect(s._sessions.has(exp.sessionId)).toBe(false);
    } finally {
      await s.clearAll();
      clearInterval(s._sweepTimer);
    }
  });
});
