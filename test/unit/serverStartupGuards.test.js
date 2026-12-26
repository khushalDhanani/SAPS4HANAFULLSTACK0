'use strict';

// Loads the real server.js. Every case throws on the guard lines at its top, before any server is created.
jest.mock('dotenv', () => ({ config: jest.fn() }));

const KEYS = ['NODE_ENV', 'CDS_ENV', 'SAP_SYSTEM_TYPE', 'ENABLE_DEV_TOKEN_ISSUER', 'LOCAL_AUTH_SECRET', 'S4_DESTINATION_URL', 'S4_CLIENT'];

const SELF_HOSTED = { NODE_ENV: 'production', CDS_ENV: 'selfhosted' };

/** Loads server.js in a fresh module registry with the given auth kind in the CAP environment. */
function loadServer(authKind) {
    jest.isolateModules(() => {
        const cds = require('@sap/cds');
        const saved = cds.env.requires.auth;
        cds.env.requires.auth = { ...saved, kind: authKind };
        try {
            require('../../server');
        } finally {
            cds.env.requires.auth = saved;
        }
    });
}

describe('server.js startup guards', () => {
    const saved = {};
    beforeEach(() => {
        KEYS.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
    });
    afterEach(() => {
        KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    });

    it('refuses to load in production with mocked authentication', () => {
        Object.assign(process.env, SELF_HOSTED);
        expect(() => loadServer('mocked')).toThrow("Authentication kind 'mocked' is not allowed in production");
    });

    it('refuses to load in production with the dev token issuer on', () => {
        Object.assign(process.env, { ...SELF_HOSTED, ENABLE_DEV_TOKEN_ISSUER: 'true' });
        expect(() => loadServer('selfhosted')).toThrow('ENABLE_DEV_TOKEN_ISSUER=true is not allowed in production');
    });

    it('refuses to load outside the test profile with the signing secret of the example files', () => {
        const example = (/^LOCAL_AUTH_SECRET=(.*)$/m.exec(require('fs').readFileSync(require('path').resolve(__dirname, '../../.env.example'), 'utf8')) || [])[1].trim();
        Object.assign(process.env, { NODE_ENV: 'development', ENABLE_DEV_TOKEN_ISSUER: 'true', LOCAL_AUTH_SECRET: example });
        expect(() => loadServer('mocked')).toThrow('LOCAL_AUTH_SECRET is a value from .env.example');
    });

    it('refuses to load outside the test profile with a signing secret under 32 bytes', () => {
        Object.assign(process.env, { NODE_ENV: 'development', ENABLE_DEV_TOKEN_ISSUER: 'true', LOCAL_AUTH_SECRET: 'x'.repeat(31) });
        expect(() => loadServer('mocked')).toThrow('LOCAL_AUTH_SECRET must be at least 32 bytes');
    });

    it('does not add the Basic sign-in limiter outside a development server', () => {
        process.env.NODE_ENV = 'test';
        jest.isolateModules(() => {
            const cds = require('@sap/cds');
            require('../../server');
            const names = cds.middlewares.before.map((m) => m.name);
            expect(names).toContain('applyBearerToken');
            expect(names).not.toContain('basicAuthThrottle');
        });
    });

    it('refuses to load in production without the SAP connection settings, or without the selfhosted profile', () => {
        Object.assign(process.env, SELF_HOSTED);
        expect(() => loadServer('selfhosted')).toThrow('missing: S4_DESTINATION_URL, S4_CLIENT');
        delete process.env.CDS_ENV;
        expect(() => loadServer('selfhosted')).toThrow('NODE_ENV=production needs CDS_ENV=selfhosted');
    });
});
