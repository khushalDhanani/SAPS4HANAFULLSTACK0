'use strict';
/* global window, document */

/**
 * A tab stays open while a new version is deployed (docs/deployment/docker.md). Mocked in the browser: the commit in
 * the UI files and the answer of /version. Checks that the notice appears only after the switch, that text being typed
 * into an open form stays, that the page is not built again (scroll position, focus), that Reload asks before unsaved
 * input is lost on every create screen, and that the reloaded tab has no notice.
 * That the sign-in survives a real deployment is proven by tools/docker/deploy-test.js.
 */

const { openSession, openHash } = require('../support/screenCheck');

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const CREATE_SCREENS = ['mm/purchase-orders/create', 'sd/sales-inquiries/create', 'sd/sales-orders/create', 'sd/returns/create',
    'pm/maintenance-orders/create', 'pm/maintenance-notifications/create'];

const LAST_INPUT = '.sapUiView:visible input.sapMInputBaseInner:visible:not([readonly]):not([disabled]):not([type=number])';

/** Clicks Reload (or reloads) and reports whether the browser asked. */
async function reloadAsks(page, reload, accept) {
    let asked = false;
    const answer = async (dialog) => { asked = dialog.type() === 'beforeunload'; await (accept ? dialog.accept() : dialog.dismiss()); };
    page.on('dialog', answer);
    await reload();
    await page.waitForTimeout(500);
    page.off('dialog', answer);
    return asked;
}

/** Input on a create screen: the browser asks before a reload; an untouched form is reloaded without a question. */
async function reloadKeepsInput(baseUrl, hash) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        await openHash(session, hash);
        const reload = () => page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
        await page.keyboard.press('Shift'); // the browser asks only after a user action
        if (await reloadAsks(page, () => Promise.all([page.waitForEvent('load', { timeout: 10000 }), reload()]), true)) errors.push(`${hash}: asked about an untouched form`);
        await session.settle();
        const input = page.locator(LAST_INPUT).last();
        await input.fill('E2E1');
        await input.press('Tab');
        if (!(await reloadAsks(page, reload, false))) errors.push(`${hash}: Reload does not ask before input is lost`);
        return errors;
    } catch (err) {
        return [`${hash}: ${err.name}: ${err.message.split('\n')[0]}`];
    } finally {
        await session.close();
    }
}

/** The notice must not build the page again: a scrolled form jumped to the top and the focus moved to the menu. */
async function noticeLeavesPageAlone(baseUrl) {
    const session = await openSession({ baseUrl, contextOptions: { viewport: { width: 1100, height: 420 } } });
    try {
        const { page } = session;
        const errors = [];
        await openHash(session, 'mm/purchase-orders/create');
        const state = () => page.evaluate(() => {
            window.e2ePage = window.e2ePage || document.querySelector('[id$="createPOPage-cont"]');
            return { kept: window.e2ePage.isConnected, scroll: window.e2ePage.scrollTop, focus: document.activeElement.id };
        });
        await page.locator('[id$="createPOPage-cont"]').evaluate((node) => { node.scrollTop = 200; });
        await page.waitForTimeout(400);
        const before = await state();
        for (const visible of [true, false]) {
            await page.evaluate((show) => {
                const Element = window.sap.ui.require('sap/ui/core/Element');
                Element.closestTo(document.querySelector('.sapTntToolPage')).getModel('shellModel').setProperty('/newVersion', show);
            }, visible);
            await page.locator('[id$="newVersionStrip"]').waitFor({ state: visible ? 'visible' : 'hidden', timeout: 5000 });
            await page.waitForTimeout(400);
            const after = await state();
            if (before.scroll !== 200 || JSON.stringify(after) !== JSON.stringify(before)) errors.push(`notice ${visible ? 'shown' : 'hidden'}: ${JSON.stringify(before)} became ${JSON.stringify(after)}`);
        }
        return errors;
    } finally {
        await session.close();
    }
}

async function verifyVersionNotice(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const errors = [];
    const session = await openSession({ baseUrl });
    let server = OLD;

    try {
        const { page } = session;
        const cookies = [];
        await page.route('**/service/VersionService.js', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace('@@APP_COMMIT@@', server) });
        });
        await page.route('**/version', async (route) => {
            cookies.push((await route.request().allHeaders()).cookie);
            await route.fulfill({ json: { version: server, release: 'mocked' } });
        });
        await openHash(session, 'sd/sales-orders/create');
        const notice = page.locator('[id$="newVersionStrip"]');
        if (!cookies.length) errors.push('the tab did not ask for the version of the server');
        if (await notice.isVisible()) errors.push('notice shown although the server runs the version of the tab');

        const input = page.locator(LAST_INPUT).last();
        await input.pressSequentially('E2E1');
        const typed = await input.inputValue();
        const id = await input.getAttribute('id');
        server = NEW;
        await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await notice.waitFor({ state: 'visible', timeout: 10000 });
        if (options.screenshot) await page.screenshot({ path: options.screenshot });
        if ((await input.inputValue()) !== typed || !typed) errors.push(`typed text changed from "${typed}" to "${await input.inputValue()}"`);
        if ((await page.evaluate(() => document.activeElement.id)) !== id) errors.push('the field lost the focus');
        await page.keyboard.press('Tab'); // now the form has the input
        if (cookies.some(Boolean)) errors.push('/version was asked with a cookie');

        const reload = notice.getByRole('link', { name: 'Reload' });
        if (!(await reloadAsks(page, () => reload.click(), false))) errors.push('Reload with unsaved input: the browser did not ask');
        if (!(await notice.isVisible())) errors.push('the page was left although the user stayed');
        await reloadAsks(page, () => Promise.all([page.waitForEvent('load', { timeout: 10000 }), reload.click()]), true);
        await page.locator('[id$="appShellBar"]').waitFor({ state: 'visible', timeout: 20000 });
        await page.waitForTimeout(500);
        if (await notice.isVisible()) errors.push('notice still shown after the reload');
        if (/login/.test(page.url())) errors.push('the reload led to the login page');
        if (session.blocked.length) errors.push(`write guard blocked request(s): ${session.blocked.map((r) => r.reason).join(', ')}`);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`uncaught page error: ${e}`));
    } catch (err) {
        errors.push(`${err.name}: ${err.message.split('\n')[0]}`);
    } finally {
        await session.close();
    }
    errors.push(...await noticeLeavesPageAlone(baseUrl));
    errors.push(...(await Promise.all(CREATE_SCREENS.map((hash) => reloadKeepsInput(baseUrl, hash)))).flat());

    const status = errors.length ? 'FAIL' : 'PASS';
    console.log(`  [${status}] New version notice in an open tab (mocked)`);
    errors.forEach((error) => console.log(`      - ${error}`));
    return { status, errors, details: [{ step: 'New version: notice, typed text stays, reload', status, errors }] };
}

if (require.main === module) {
    verifyVersionNotice({ screenshot: process.argv[2] }).then((result) => process.exit(result.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyVersionNotice };
