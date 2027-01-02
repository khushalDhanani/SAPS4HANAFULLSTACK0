'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');
let cached;

/**
 * The password a development server gives its mocked users (srv/auth/mockUserPasswords.js): LOCAL_DEV_PASSWORD from
 * the environment, else from .env.local, else from .env — the order server.js loads them in. Empty when none is set.
 * A test-profile server has passwordless mocked users and takes any password, so sending this one is harmless.
 */
function localDevPassword() {
    if (cached !== undefined) return cached;
    let value = process.env.LOCAL_DEV_PASSWORD;
    for (const file of ['.env.local', '.env']) {
        if (value !== undefined) break;
        try {
            value = require('dotenv').parse(fs.readFileSync(path.join(ROOT, file))).LOCAL_DEV_PASSWORD;
        } catch (_) { /* file not present */ }
    }
    cached = String(value || '').trim();
    return cached;
}

/** Authorization header value for a CAP mocked user. */
function basicAuth(user) {
    return 'Basic ' + Buffer.from(`${user}:${localDevPassword()}`).toString('base64');
}

/**
 * Verifies Basic authentication with the target server before launching Playwright suites.
 * Prevents running into HTTP 401 and triggering basicAuthThrottle (HTTP 429 lockout for 15 minutes).
 */
async function checkAuthPreflight(baseUrl) {
    const target = String(baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const res = await fetch(`${target}/odata/v4/purchase-order/$metadata`, {
        headers: { Authorization: basicAuth('khushal') }
    }).catch((e) => ({ ok: false, status: 0, statusText: e.message }));
    if (res.status === 401 || res.status === 429) {
        return {
            ok: false,
            status: res.status,
            message: res.status === 429
                ? 'Auth preflight failed with HTTP 429 (Basic auth throttled). Restart the dev server or wait 15 minutes, and ensure LOCAL_DEV_PASSWORD matches between server and E2E.'
                : 'Auth preflight failed with HTTP 401. Start the target dev server with npm start (not npm run watch), NODE_ENV=development, matching LOCAL_DEV_PASSWORD (in .env or env), and CDS_CONFIG="$(node -p "require(\'./test/testUsers\').cdsConfig")".'
        };
    }
    return { ok: true, status: res.status };
}

module.exports = { basicAuth, localDevPassword, checkAuthPreflight };
