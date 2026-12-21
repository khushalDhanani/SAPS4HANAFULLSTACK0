'use strict';

/**
 * After a server restart the session survives but SAP needs the password again
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1). Mocked in the browser: getUserInfo
 * reports sapPasswordRequired and the reauthenticate action is answered by the test (first a refusal, then an
 * acceptance), so nothing reaches SAP or changes server state. Checks that the dialog opens on load, shows a
 * refusal, sends the typed password, and closes once it is accepted.
 */

const { openSession, openHash } = require('../support/screenCheck');

async function verifySapPasswordPrompt(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const errors = [];
    const session = await openSession({ baseUrl });
    const sent = [];

    try {
        const page = session.page;
        await page.route(/\/odata\/v4\/auth\/getUserInfo\(\)/, async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            await route.fulfill({ response: res, json: { ...body, sapPasswordRequired: true } });
        });
        await page.route(/\/odata\/v4\/auth\/reauthenticate$/, async (route) => {
            const body = JSON.parse(route.request().postData() || '{}');
            sent.push(body.password);
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                json: sent.length === 1
                    ? { authenticated: false, message: 'Invalid password.' }
                    : { authenticated: true, message: 'SAP password accepted.' }
            });
        });

        await openHash(session, '');
        const dialog = page.locator('[id$="sapPasswordDialog"]');
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        if (!(await dialog.getByText('Enter your SAP password again').isVisible())) errors.push('dialog title is not shown');

        const input = page.locator('[id$="sapPasswordInput-inner"]');
        if ((await input.getAttribute('type')) !== 'password') errors.push('password input is not masked');
        await input.fill('made-up-wrong');
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
        await dialog.getByText('Invalid password.').waitFor({ state: 'visible', timeout: 10000 });
        if (!(await dialog.isVisible())) errors.push('dialog closed after a refused password');

        await input.fill('made-up-right');
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
        await dialog.waitFor({ state: 'hidden', timeout: 10000 });

        if (sent.join(',') !== 'made-up-wrong,made-up-right') errors.push(`reauthenticate got ${JSON.stringify(sent)}`);
        if (session.blocked.length) errors.push(`write guard blocked request(s): ${session.blocked.map((r) => r.reason).join(', ')}`);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`uncaught page error: ${e}`));
    } catch (err) {
        errors.push(`${err.name}: ${err.message.split('\n')[0]}`);
    } finally {
        await session.close();
    }

    errors.push(...(await verifyV4ListPrompt(baseUrl)));
    errors.push(...(await verifyFailedSignOut(baseUrl)));

    const status = errors.length ? 'FAIL' : 'PASS';
    console.log(`  [${status}] SAP password prompt after a server restart (mocked)`);
    errors.forEach((error) => console.log(`      - ${error}`));
    return { status, errors, details: [{ step: 'SAP password prompt open/refuse/accept', status, errors }] };
}

/**
 * An OData V4 list (Customer Returns) answered 401: the shell asks getUserInfo, which now says the SAP password is
 * needed; the dialog opens and, once the password is accepted, the list is read again. All mocked in the browser.
 */
async function verifyV4ListPrompt(baseUrl) {
    const errors = [];
    const session = await openSession({ baseUrl });
    let listReads = 0;
    let afterRestart = false;
    try {
        const page = session.page;
        await page.route(/\/odata\/v4\/auth\/getUserInfo\(\)/, async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            await route.fulfill({ response: res, json: { ...body, sapPasswordRequired: afterRestart } });
        });
        await page.route(/\/odata\/v4\/customer-return\/(\$batch|CustomerReturns)/, async (route) => {
            listReads += 1;
            if (listReads === 1) {
                afterRestart = true;
                await route.fulfill({
                    status: 401,
                    contentType: 'application/json',
                    headers: { 'X-SAP-Password': 'Required' },
                    json: { error: { code: '401', message: 'The server was updated: enter your SAP password again to continue.' } }
                });
                return;
            }
            await route.continue();
        });
        await page.route(/\/odata\/v4\/auth\/reauthenticate$/, (route) => route.fulfill({
            status: 200, contentType: 'application/json', json: { authenticated: true, message: 'SAP password accepted.' }
        }));

        await openHash(session, 'sd/returns').catch(() => {});
        const dialog = page.locator('[id$="sapPasswordDialog"]');
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        const readsBefore = listReads;
        await page.locator('[id$="sapPasswordInput-inner"]').fill('made-up-right');
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
        await dialog.waitFor({ state: 'hidden', timeout: 10000 });
        await page.waitForTimeout(1500);
        if (listReads <= readsBefore) errors.push('V4 list: the list was not read again after the password was accepted');
        if (session.blocked.length) errors.push(`V4 list: write guard blocked request(s): ${session.blocked.map((r) => r.reason).join(', ')}`);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`V4 list: uncaught page error: ${e}`));
    } catch (err) {
        errors.push(`V4 list: ${err.name}: ${err.message.split('\n')[0]} (list reads: ${listReads})`);
    } finally {
        await session.close();
    }
    return errors;
}

/** The server cannot delete the saved session (logout answers 503): the login page opens and shows the error. */
async function verifyFailedSignOut(baseUrl) {
    const errors = [];
    const session = await openSession({ baseUrl });
    try {
        const page = session.page;
        await page.route(/\/odata\/v4\/auth\/logout$/, (route) => route.fulfill({
            status: 503, contentType: 'application/json', json: { error: { code: '503', message: 'Service Unavailable' } }
        }));
        await openHash(session, '');
        await page.locator('[id$="shellUserAvatar"]:visible').first().click();
        await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Yes', exact: true }).click();
        const error = page.getByText('the server could not end your session');
        await error.waitFor({ state: 'visible', timeout: 10000 });
        await page.waitForURL(/#\/?login/, { timeout: 10000 });
        if (await page.getByText('You have been signed out successfully.').isVisible()) errors.push('sign-out: success was shown for a failed sign-out');
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`sign-out: uncaught page error: ${e}`));
    } catch (err) {
        errors.push(`sign-out: ${err.name}: ${err.message.split('\n')[0]}`);
    } finally {
        await session.close();
    }
    return errors;
}

if (require.main === module) {
    verifySapPasswordPrompt().then((result) => process.exit(result.status === 'PASS' ? 0 : 1));
}

module.exports = { verifySapPasswordPrompt };
