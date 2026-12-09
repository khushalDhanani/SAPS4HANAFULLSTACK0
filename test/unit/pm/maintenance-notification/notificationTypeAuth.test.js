'use strict';

/**
 * PM notification types limited by the user's SAP authorization (2026-12-04): the SAP check
 * (MaintenanceNotificationAdapter.getAuthorizedNotificationTypes), its result stored with the session and carried as
 * user attributes (sapSessionStore, sessionCookie.sessionAttr), and the scope the PM service applies
 * (notificationTypeScope). The service itself is covered in test/integration/maintenanceNotification.test.js.
 */

const MaintenanceNotificationAdapter = require('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
const { notificationTypeScope, allowsType } = require('../../../../srv/pm/maintenance-notification/notificationTypeScope');
const sapSessionStore = require('../../../../srv/auth/sapSessionStore');
const { sessionAttr } = require('../../../../srv/auth/sessionCookie');

const abapError = (key) => Object.assign(new Error(key), { name: 'ABAPError', key });

function fakeRfc(answers, types = ['M1', 'BD', 'OS']) {
    const calls = [];
    const rfc = {
        session: jest.fn(async (fn, options) => {
            rfc.lastOptions = options;
            return fn(async (fm, params) => {
                calls.push({ fm, params });
                if (fm === 'RFC_READ_TABLE') return { DATA: types.map((t) => ({ WA: t })) };
                if (fm === 'AUTHORITY_CHECK') {
                    const answer = answers[params.VALUE1];
                    if (answer === 'RETURN') return {};
                    throw answer instanceof Error ? answer : abapError(answer);
                }
                throw new Error(`unexpected ${fm}`);
            });
        })
    };
    return { rfc, calls };
}

describe('MaintenanceNotificationAdapter.getAuthorizedNotificationTypes (READ-ONLY SAP check)', () => {
    test('asks AUTHORITY_CHECK per TQ80 type for the user (I_QMEL, QMART, TCD IW21) with the connection user', async () => {
        const { rfc, calls } = fakeRfc({ M1: 'USER_IS_AUTHORIZED', BD: 'USER_IS_AUTHORIZED', OS: 'USER_NOT_AUTHORIZED' });
        const types = await new MaintenanceNotificationAdapter({ rfcClient: rfc }).getAuthorizedNotificationTypes('jsmith');

        expect(types).toEqual(['BD', 'M1']);
        expect(rfc.lastOptions).toEqual({ allowSystemCredentials: true });
        expect(calls[0]).toEqual({ fm: 'RFC_READ_TABLE', params: expect.objectContaining({ QUERY_TABLE: 'TQ80', OPTIONS: [{ TEXT: "QMTYP = '01'" }] }) });
        const checks = calls.filter((c) => c.fm === 'AUTHORITY_CHECK').map((c) => c.params);
        expect(checks).toHaveLength(3);
        for (const p of checks) {
            expect(p).toEqual(expect.objectContaining({ USER: 'JSMITH', OBJECT: 'I_QMEL', FIELD1: 'QMART', FIELD2: 'TCD', VALUE2: 'IW21' }));
        }
    });

    test.each([
        ['a locked user', 'USER_IS_LOCKED'],
        ['an unknown user', 'USER_DONT_EXIST'],
        ['an RFC failure', new Error('RFC_COMMUNICATION_FAILURE')]
    ])('throws for %s, so the caller fails closed', async (_case, answer) => {
        const { rfc } = fakeRfc({ M1: 'USER_IS_AUTHORIZED', BD: answer, OS: 'USER_NOT_AUTHORIZED' });
        await expect(new MaintenanceNotificationAdapter({ rfcClient: rfc }).getAuthorizedNotificationTypes('JSMITH')).rejects.toThrow();
    });

    test('a normal return (no exception) is no answer: 502', async () => {
        const { rfc } = fakeRfc({ M1: 'RETURN' }, ['M1']);
        await expect(new MaintenanceNotificationAdapter({ rfcClient: rfc }).getAuthorizedNotificationTypes('JSMITH'))
            .rejects.toMatchObject({ status: 502 });
    });

    test('refuses an invalid user name without calling SAP', async () => {
        const { rfc } = fakeRfc({});
        await expect(new MaintenanceNotificationAdapter({ rfcClient: rfc }).getAuthorizedNotificationTypes("X' OR '1"))
            .rejects.toMatchObject({ status: 400 });
        expect(rfc.session).not.toHaveBeenCalled();
    });
});

describe('notificationTypeScope', () => {
    const user = (attr, admin = false) => ({ attr, is: (r) => admin && r === 'Admin' });

    test('Admin is unrestricted and a missing check requires an SAP lookup', () => {
        expect(notificationTypeScope(user({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: ['BD'] }, true))).toBeNull();
        expect(notificationTypeScope(user({}))).toEqual({ status: 'CHECK_REQUIRED', types: [] });
        expect(allowsType(null, 'M1')).toBe(true);
        expect(allowsType(notificationTypeScope(user({})), 'M1')).toBe(false);
    });

    test('allowed types, none allowed, and a failed check (fail closed)', () => {
        const ok = notificationTypeScope(user({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: ['bd', 'PD'] }));
        expect(ok).toEqual({ status: 'OK', types: ['BD', 'PD'] });
        expect(allowsType(ok, 'pd')).toBe(true);
        expect(allowsType(ok, 'M1')).toBe(false);
        expect(notificationTypeScope(user({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: [] }))).toEqual({ status: 'NONE_ALLOWED', types: [] });
        const failed = notificationTypeScope(user({ PmNotificationTypesCheck: 'FAILED', PmNotificationTypes: ['BD'] }));
        expect(failed).toEqual({ status: 'CHECK_FAILED', types: [] });
        expect(allowsType(failed, 'BD')).toBe(false);
    });
});

describe('session: the sign-in result reaches the request user', () => {
    afterEach(async () => { await sapSessionStore.clearAll(); });

    test('a checked session carries the types, a failed check carries none, no check carries nothing', () => {
        const make = (pmNotificationTypes) => sapSessionStore.getSession(sapSessionStore.createSession({
            username: 'PMUSER', password: 'made-up-pw', roles: ['Viewer', 'MaintenanceUser'], pmNotificationTypes
        }).sessionId);

        expect(sessionAttr(make({ ok: true, types: ['BD', 'PD'] }))).toEqual({
            logon_name: 'PMUSER',
            local_principal_id: 'PMUSER',
            PmNotificationTypes: ['BD', 'PD'],
            PmNotificationTypesCheck: 'OK'
        });
        expect(sessionAttr(make({ ok: false, types: ['BD'] }))).toEqual({
            logon_name: 'PMUSER',
            local_principal_id: 'PMUSER',
            PmNotificationTypes: [],
            PmNotificationTypesCheck: 'FAILED'
        });
        expect(sessionAttr(make(null))).toEqual({
            logon_name: 'PMUSER',
            local_principal_id: 'PMUSER'
        });
    });
});
