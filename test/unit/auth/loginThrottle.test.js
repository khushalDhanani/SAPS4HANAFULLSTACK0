const { LoginThrottle } = require('../../../srv/auth/loginThrottle');

describe('Unit: loginThrottle (failed sign-in limiter)', () => {
    let clock;
    const make = (env = {}) => new LoginThrottle({ env, now: () => clock });

    beforeEach(() => { clock = 1000000; });

    it('allows attempts below the per-user limit and blocks at it (default 3)', () => {
        const t = make();
        t.recordFailure('JSmith', '10.0.0.1');
        t.recordFailure('jsmith', '10.0.0.2');
        expect(t.check('JSMITH', '10.0.0.3').allowed).toBe(true);
        t.recordFailure('jsmith', '10.0.0.3');
        const blocked = t.check('JSMITH', '10.0.0.9');
        expect(blocked.allowed).toBe(false);
        expect(blocked.retryAfterSec).toBe(900);
    });

    it('blocks one address that tries many user names (default 20)', () => {
        const t = make();
        for (let i = 0; i < 20; i++) t.recordFailure(`user${i}`, '10.0.0.1');
        expect(t.check('someone-else', '10.0.0.1').allowed).toBe(false);
        expect(t.check('someone-else', '10.0.0.2').allowed).toBe(true);
    });

    it('lets the user in again when the window has passed', () => {
        const t = make({ LOGIN_FAILURE_WINDOW_SEC: '60' });
        for (let i = 0; i < 3; i++) t.recordFailure('a', '');
        expect(t.check('a', '').allowed).toBe(false);
        clock += 60 * 1000;
        expect(t.check('a', '').allowed).toBe(true);
    });

    it('a success clears the user counter but not the address counter', () => {
        const t = make({ LOGIN_MAX_FAILURES_PER_IP: '2' });
        t.recordFailure('a', '10.0.0.1');
        t.recordFailure('a', '10.0.0.1');
        t.recordSuccess('A');
        expect(t.check('a', '10.0.0.5').allowed).toBe(true);
        expect(t.check('a', '10.0.0.1').allowed).toBe(false);
    });

    it('reads its limits from the environment and ignores invalid values', () => {
        const t = make({ LOGIN_MAX_FAILURES_PER_USER: '1', LOGIN_MAX_FAILURES_PER_IP: 'abc' });
        t.recordFailure('a', '10.0.0.1');
        expect(t.check('a', '').allowed).toBe(false);
        expect(t.check('b', '10.0.0.1').allowed).toBe(true);
    });

    describe('TOTAL limit over a long window (audit S-3)', () => {
        const total = (extra = {}) => make({ LOGIN_MAX_FAILURES_PER_USER_TOTAL: '4', ...extra });

        it('is off by default: failures spread over short windows never add up', () => {
            const t = make();
            for (let i = 0; i < 6; i++) {
                t.recordFailure('a', '');
                t.recordFailure('a', '');
                clock += 900 * 1000;
            }
            expect(t.check('a', '')).toEqual({ allowed: true, retryAfterSec: 0, reason: '' });
        });

        it('adds up failures spread over several short windows and then refuses, naming the long limit', () => {
            const t = total();
            for (let i = 0; i < 3; i++) t.recordFailure('a', '');
            expect(t.check('a', '')).toMatchObject({ allowed: false, reason: 'user', retryAfterSec: 900 });
            clock += 900 * 1000; // the short window has passed: three more tries would be allowed
            expect(t.check('a', '').allowed).toBe(true);
            t.recordFailure('a', ''); // the fourth failure since the first
            const blocked = t.check('a', '');
            expect(blocked).toMatchObject({ allowed: false, reason: 'total' });
            expect(blocked.retryAfterSec).toBe(86400 - 900);
        });

        it('lets the user in again when the long window has passed, with a fresh count', () => {
            const t = total({ LOGIN_TOTAL_WINDOW_SEC: '3600' });
            for (let i = 0; i < 3; i++) t.recordFailure('a', '');
            clock += 900 * 1000;
            t.recordFailure('a', '');
            expect(t.check('a', '')).toMatchObject({ allowed: false, reason: 'total', retryAfterSec: 3600 - 900 });
            clock += (3600 - 900) * 1000;
            expect(t.check('a', '').allowed).toBe(true);
            t.recordFailure('a', '');
            expect(t.check('a', '').allowed).toBe(true);
        });

        it('a success clears it, and it belongs to one user name only', () => {
            const t = total();
            for (let i = 0; i < 3; i++) t.recordFailure('a', '10.0.0.1');
            clock += 900 * 1000;
            t.recordFailure('a', '10.0.0.1');
            expect(t.check('a', '10.0.0.2').allowed).toBe(false);
            expect(t.check('b', '10.0.0.1').allowed).toBe(true); // other user, same address
            t.recordSuccess('A');
            expect(t.check('a', '10.0.0.2').allowed).toBe(true);
        });

        it('ignores an invalid value, which leaves the limit off', () => {
            const t = make({ LOGIN_MAX_FAILURES_PER_USER_TOTAL: 'many' });
            for (let i = 0; i < 4; i++) { t.recordFailure('a', ''); clock += 900 * 1000; }
            expect(t.check('a', '').allowed).toBe(true);
        });
    });

    describe('proxyNotTrusted (reverse proxy in front, TRUST_PROXY_HOPS not set)', () => {
        const request = (forwardedFor, trustProxy) => ({
            headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
            app: { get: (name) => (name === 'trust proxy' ? trustProxy : undefined) }
        });

        it('is true once for a forwarded request the app does not trust, and again after reset', () => {
            const t = make();
            expect(t.proxyNotTrusted(request('10.1.2.3', false))).toBe(true);
            expect(t.proxyNotTrusted(request('10.1.2.4', false))).toBe(false);
            t.reset();
            expect(t.proxyNotTrusted(request('10.1.2.3', false))).toBe(true);
        });

        it('is false for a direct request, a trusted proxy and a missing request', () => {
            const t = make();
            expect(t.proxyNotTrusted(request('', false))).toBe(false);
            expect(t.proxyNotTrusted(request('10.1.2.3', 1))).toBe(false);
            expect(t.proxyNotTrusted(undefined)).toBe(false);
            expect(t.proxyNotTrusted({ headers: { 'x-forwarded-for': '10.1.2.3' } })).toBe(true);
        });
    });

    it('counts sign-ins still waiting for SAP against the user limit, not the address limit', () => {
        const t = make({ LOGIN_MAX_FAILURES_PER_IP: '1' });
        t.recordFailure('a', '');
        const r1 = t.begin('A');
        const r2 = t.begin(' a ');
        const blocked = t.check('a', '10.0.0.1');
        expect(blocked).toEqual({ allowed: false, retryAfterSec: 900, reason: 'user' });
        r1(); r1();
        expect(t.check('a', '10.0.0.1').allowed).toBe(true);
        r2();
        expect(t._pending.size).toBe(0);
        const r3 = t.begin('b'); t.begin('b'); t.begin('b');
        expect(t.check('b', '')).toEqual({ allowed: false, retryAfterSec: 1, reason: 'user' });
        r3();
        expect(t.check('b', '').allowed).toBe(true);
        expect(typeof t.begin('')).toBe('function');
        t.reset();
        expect(t._pending.size).toBe(0);
    });

    it('does not grow without bound', () => {
        const t = make();
        for (let i = 0; i < 10050; i++) t.recordFailure(`u${i}`, '');
        expect(t._failures.size).toBeLessThanOrEqual(10000);
    });

    it('persists failures, clears on success, and restores active counters on loadFromPersistence', async () => {
        const persistence = {
            loadAll: jest.fn(async () => [
                { throttleKey: 'u:alice', count: 3, firstAt: clock - 1000 },
                { throttleKey: '', count: 1, firstAt: clock },
                { throttleKey: 'u:bad', count: 0, firstAt: clock }
            ]),
            upsert: jest.fn(() => Promise.reject(new Error('db down'))),
            remove: jest.fn(() => Promise.reject(new Error('db down')))
        };
        const t = make();
        t.usePersistence(persistence);
        expect(await t.loadFromPersistence()).toBe(1);
        expect(t.check('alice', '').allowed).toBe(false);

        await t.recordFailure('bob', '10.0.0.5');
        expect(persistence.upsert).toHaveBeenCalledWith('u:bob', 1, clock, clock + 900 * 1000);
        expect(persistence.upsert).toHaveBeenCalledWith('ip:10.0.0.5', 1, clock, clock + 900 * 1000);

        await t.recordSuccess('bob');
        expect(persistence.remove).toHaveBeenCalledWith(['u:bob', 't:bob']);
        t.usePersistence(null);
        expect(await t.loadFromPersistence()).toBe(0);
    });

    it('serializes writes per throttle key and flushes them before restart', async () => {
        let active = 0;
        let maxActive = 0;
        const persistedCounts = [];
        const persistence = {
            upsert: async (_key, count) => {
                active++;
                maxActive = Math.max(maxActive, active);
                await new Promise((resolve) => setTimeout(resolve, 5));
                persistedCounts.push(count);
                active--;
            }
        };
        const t = new LoginThrottle({ env: {}, now: () => clock, persistence });

        t.recordFailure('alice', '');
        t.recordFailure('alice', '');
        t.recordFailure('alice', '');
        await t.flushPersistence();

        expect(maxActive).toBe(1);
        expect(persistedCounts).toEqual([1, 2, 3]);
    });
});
