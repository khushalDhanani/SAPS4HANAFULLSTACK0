'use strict';
/* global window, document */

/**
 * Tier A read-only E2E: orders due for delivery screen. The server fails closed without a plant, so a user without a
 * Plant attribute must choose one before anything loads, and a plant-scoped user starts with theirs pre-selected.
 */

const { runScreens, openSession, openHash } = require('../support/screenCheck');

const NO_PLANT_USER = [
    { name: 'Orders due, no Plant attribute: nothing requested until a plant is set', hash: 'le/orders-due', route: 'ordersDueForDelivery', needsList: true },
    { name: 'Orders due, no Plant attribute: entered plant 1120 loads the worklist', hash: 'le/orders-due', route: 'ordersDueForDelivery', fill: { id: 'inputPlant', value: '1120' }, expectRows: true }
];
const PLANT_USER = [
    { name: 'Orders due, Plant attribute 1120: pre-selected and loaded', hash: 'le/orders-due', route: 'ordersDueForDelivery', expectRows: true }
];

const TABLE_ROWS = () => window.sap.ui.require('sap/ui/core/Element').registry
    .filter((e) => e.getId().endsWith('--ordersDueTable'))[0].getItems().length;

async function scrollToEnd(page) {
    await page.mouse.move(640, 300);
    for (let i = 0; i < 4; i++) {
        await page.mouse.wheel(0, 600);
        await page.waitForTimeout(250);
    }
    await page.evaluate(() => document.querySelectorAll('section').forEach((e) => { e.scrollTop = e.scrollHeight; }));
    await page.waitForTimeout(800);
}

/** Scrolling before a plant is set must not ask the suspended table for a page; once loaded, scrolling loads more. */
async function verifyScrollBeforePlant(baseUrl) {
    const name = 'Orders due, no Plant attribute: scrolling before a plant is set raises no error';
    const session = await openSession({ baseUrl });
    const errors = [];
    const loadMore = { step: 'Orders due: scrolling loads more rows', status: 'PASS' };
    try {
        const { page } = session;
        await page.setViewportSize({ width: 1280, height: 420 });
        await openHash(session, 'le/orders-due');
        await page.waitForTimeout(2500);
        await scrollToEnd(page);
        const pageErrors = () => session.consoleErrors.filter((e) => e.includes('PAGEERROR'));
        if (pageErrors().length) errors.push(`${name}: ${pageErrors()[0]}`);

        await page.fill('[id$="--inputPlant-inner"]', '1120');
        await page.press('[id$="--inputPlant-inner"]', 'Enter');
        await page.waitForFunction(TABLE_ROWS, null, { timeout: 60000 });
        const firstPage = await page.evaluate(TABLE_ROWS);
        await scrollToEnd(page);
        // Fewer rows than one page: nothing more to load, so report it as SKIPPED instead of passing silently
        if (firstPage < 25) loadMore.status = 'SKIPPED';
        else await page.waitForFunction((n) => (window.sap.ui.require('sap/ui/core/Element').registry
            .filter((e) => e.getId().endsWith('--ordersDueTable'))[0].getItems().length) > n, firstPage, { timeout: 30000 })
            .catch(() => { loadMore.status = 'FAIL'; errors.push(`${loadMore.step}: stayed at the first ${firstPage} rows`); });
        if (pageErrors().length && !errors.length) errors.push(`${name}: ${pageErrors()[0]}`);
    } finally {
        await session.close();
    }
    console.log(`  [${errors.length ? 'FAIL' : 'PASS'}] ${name}`);
    console.log(`  [${loadMore.status}] ${loadMore.step}`);
    errors.forEach((e) => console.log(`      - ${e}`));
    return { errors, details: [{ step: name, status: errors.length ? 'FAIL' : 'PASS' }, loadMore] };
}

/** Before a plant is set the table asks for one; after it the ship-to party has a name and the action button is not cut off. */
async function verifyDisplay(baseUrl) {
    const name = 'Orders due: asks for a plant, shows ship-to names, action button not cut off';
    const session = await openSession({ baseUrl });
    const errors = [];
    try {
        const { page } = session;
        await openHash(session, 'le/orders-due');
        const emptyText = page.locator('[id$="--ordersDueTable-nodata-text"]');
        await emptyText.waitFor({ timeout: 30000 });
        const text = (await emptyText.innerText()).trim();
        if (text !== 'Enter a plant to load the orders due for delivery.') errors.push(`no plant yet, but the empty table says "${text}"`);
        await page.fill('[id$="--inputPlant-inner"]', '1120');
        await page.press('[id$="--inputPlant-inner"]', 'Enter');
        await page.waitForFunction(TABLE_ROWS, null, { timeout: 60000 });
        for (const width of [1440, 1200, 1190, 1024, 990, 768]) {
            await page.setViewportSize({ width, height: 900 });
            await page.waitForTimeout(800);
            const seen = await page.evaluate(() => {
                const table = window.sap.ui.require('sap/ui/core/Element').registry.filter((e) => e.getId().endsWith('--ordersDueTable'))[0];
                const edge = table.getDomRef().getBoundingClientRect().right;
                return table.getItems().map((item) => {
                    const cells = item.getCells();
                    const button = cells[cells.length - 1].getDomRef().getBoundingClientRect();
                    const cell = cells[cells.length - 1].getDomRef().parentElement.getBoundingClientRect();
                    return { named: Boolean(cells[2].getText()) && cells[2].getTitle() !== cells[2].getText(), nameWidth: cells[2].getDomRef().parentElement.clientWidth, cut: Math.round(Math.max(button.right - Math.min(edge, cell.right), cell.left - button.left)) };
                });
            });
            if (!seen.some((r) => r.named)) errors.push(`${width} px: no ship-to party has a name`);
            const nameWidth = Math.min(...seen.map((r) => r.nameWidth));
            if (nameWidth < 100) errors.push(`${width} px: only ${nameWidth} px for the ship-to name`);
            const cut = Math.max(...seen.map((r) => r.cut));
            if (cut > 0) errors.push(`${width} px: the action button is cut off by ${cut} px`);
        }
    } catch (e) {
        errors.push(e.message);
    } finally {
        await session.close();
    }
    console.log(`  [${errors.length ? 'FAIL' : 'PASS'}] ${name}`);
    errors.forEach((e) => console.log(`      - ${e}`));
    return { errors: errors.map((e) => `${name}: ${e}`), details: [{ step: name, status: errors.length ? 'FAIL' : 'PASS' }] };
}

async function verifyLeScreens(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const a = await runScreens({ baseUrl, title: 'LE screens (Admin without plant)', steps: NO_PLANT_USER });
    const b = await runScreens({ baseUrl, user: 'test-viewer-1120', title: 'LE screens (plant-scoped user)', steps: PLANT_USER });
    const c = await verifyScrollBeforePlant(baseUrl);
    const d = await verifyDisplay(baseUrl);
    const errors = a.errors.concat(b.errors, c.errors, d.errors);
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details: a.details.concat(b.details, c.details, d.details) };
}

if (require.main === module) {
    verifyLeScreens().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyLeScreens };
