'use strict';
/* global window */

/** Tier A read-only E2E: PM Maintenance Orders and Notifications lists (initial load, enrichment, search, paging, creator at three widths). */

const { runScreens, openSession, openHash, closeBrowser } = require('../support/screenCheck');

const STEPS = [
    { name: 'Maintenance Orders list', hash: 'pm/maintenance-orders', route: 'maintenanceOrders', needsList: true, expectRows: true },
    { name: 'Maintenance Notifications list', hash: 'pm/maintenance-notifications', route: 'maintenanceNotifications', needsList: true, expectRows: true }
];

async function verifyPmFlow(baseUrl) {
    const session = await openSession({ baseUrl, user: 'khushal' });
    const errors = [];
    const details = [];
    try {
        await openHash(session, 'pm/maintenance-orders');
        const { page } = session;

        // 1. Verify initial table rows, readable plant & functional location enrichment
        const initial = await page.evaluate(() => {
            const Element = window.sap.ui.require('sap/ui/core/Element');
            const table = Element.registry.filter((c) => c.getId().endsWith('--pmMaintOrdersTable'))[0];
            const items = table ? table.getItems() : [];
            const firstCells = items[0] ? items[0].getCells().map((cell) => (
                typeof cell.getTitle === 'function'
                    ? `${cell.getTitle()}${cell.getText && cell.getText() ? ' | ' + cell.getText() : ''}`
                    : (cell.getText ? cell.getText() : '')
            )) : [];
            const firstOrder = items[0] && items[0].getCells()[0].getTitle ? items[0].getCells()[0].getTitle() : '';
            return { count: items.length, firstOrder, firstCells };
        });

        const rowProblems = [];
        if (initial.count !== 25) rowProblems.push(`expected 25 initial rows, got ${initial.count}`);
        if (initial.firstCells.length !== 7) rowProblems.push(`expected 7 key columns, got ${initial.firstCells.length}`);
        const equipCell = initial.firstCells[2] || '';
        const statusCell = initial.firstCells[4] || '';
        if (equipCell.startsWith('?0')) rowProblems.push(`equipment cell remained raw key: "${equipCell}"`);
        if (!statusCell) rowProblems.push('status cell is empty');
        console.log(`  [${rowProblems.length ? 'FAIL' : 'PASS'}] Initial 7-column rows (${initial.count}; order="${initial.firstOrder}", equipment="${equipCell}", status="${statusCell}")`);
        rowProblems.forEach((p) => errors.push(`Initial 7-column rows: ${p}`));
        details.push({ step: 'Initial 7-column rows', status: rowProblems.length ? 'FAIL' : 'PASS', errors: rowProblems });

        // 2. Search for the first order ID and confirm SAP server-side filter returns it
        const searchInput = page.locator('[id$="--pmMaintOrdersSearch"] input');
        await searchInput.fill(initial.firstOrder);
        await searchInput.press('Enter');
        await session.settle();

        const searchResult = await page.evaluate(() => {
            const Element = window.sap.ui.require('sap/ui/core/Element');
            const table = Element.registry.filter((c) => c.getId().endsWith('--pmMaintOrdersTable'))[0];
            const items = table ? table.getItems() : [];
            const firstId = items[0] && items[0].getCells()[0].getTitle ? items[0].getCells()[0].getTitle() : '';
            return { count: items.length, firstId };
        });
        const searchProblems = [];
        if (searchResult.count < 1 || searchResult.firstId !== initial.firstOrder) {
            searchProblems.push(`expected order ${initial.firstOrder}, got count=${searchResult.count}, firstId="${searchResult.firstId}"`);
        }
        console.log(`  [${searchProblems.length ? 'FAIL' : 'PASS'}] Search filters SAP Maintenance Orders (${initial.firstOrder})`);
        searchProblems.forEach((p) => errors.push(`Search filter: ${p}`));
        details.push({ step: 'Search filter', status: searchProblems.length ? 'FAIL' : 'PASS', errors: searchProblems });

        // 3. Clear search and verify Load More appends next page (25 -> 50)
        await searchInput.fill('');
        await searchInput.press('Enter');
        await session.settle();
        await page.click('[id$="--pmMaintOrdersLoadMore"]');
        await session.settle();

        const pagedCount = await page.evaluate(() => {
            const Element = window.sap.ui.require('sap/ui/core/Element');
            const table = Element.registry.filter((c) => c.getId().endsWith('--pmMaintOrdersTable'))[0];
            return table ? table.getItems().length : 0;
        });
        const pageProblems = pagedCount === 50 ? [] : [`expected 50 rows after Load More, got ${pagedCount}`];
        console.log(`  [${pageProblems.length ? 'FAIL' : 'PASS'}] Load More appends page 2 (${pagedCount} rows)`);
        pageProblems.forEach((p) => errors.push(`Load More: ${p}`));
        details.push({ step: 'Load More', status: pageProblems.length ? 'FAIL' : 'PASS', errors: pageProblems });

        const sideProblems = []
            .concat(session.consoleErrors)
            .concat(session.networkErrors.map((e) => `HTTP ${e.status} ${e.url}`))
            .concat(session.blocked.map((b) => `write guard blocked ${b.reason}`));
        console.log(`  [${sideProblems.length ? 'FAIL' : 'PASS'}] PM flow: no console error, failed request or blocked write`);
        sideProblems.forEach((p) => errors.push(`PM flow side-effect: ${p}`));
        details.push({ step: 'PM flow side-effects', status: sideProblems.length ? 'FAIL' : 'PASS', errors: sideProblems });
    } catch (err) {
        errors.push(`PM flow: ${err.name}: ${err.message.split('\n')[0]}`);
        console.log(`  [FAIL] PM flow: ${err.message.split('\n')[0]}`);
    } finally {
        await session.close();
    }
    return { errors, details };
}

const CREATOR_LISTS = [
    { name: 'Maintenance Orders', hash: 'pm/maintenance-orders', table: 'pmMaintOrdersTable', model: 'pmMaintOrdersView', field: 'createdByUser', automatic: true },
    { name: 'Maintenance Notifications', hash: 'pm/maintenance-notifications', table: 'pmMaintNotifsTable', model: 'pmMaintNotifsView', field: 'createdBy' }
];

/** What the "Created By" cell of every row shows on the page, next to the creator (user ID and name) in the row's data. */
function readCreators(session, list) {
    return session.page.evaluate(({ table: tableId, model, field }) => {
        const Element = window.sap.ui.require('sap/ui/core/Element');
        const table = Element.registry.filter((c) => c.getId().endsWith(`--${tableId}`))[0];
        const visible = (dom) => !!dom && dom.getClientRects().length > 0;
        return {
            headerVisible: visible(table.getColumns()[5].getDomRef()),
            rows: table.getItems().map((item) => {
                const dom = item.getCells()[5].getDomRef();
                const popin = dom && dom.closest('.sapMListTblSubCntRow');
                const label = popin && popin.querySelector('.sapMListTblSubCntHdr');
                return {
                    creator: item.getBindingContext(model).getProperty(field),
                    name: item.getBindingContext(model).getProperty('createdByName'),
                    shown: visible(dom) ? dom.innerText.trim() : '(not visible)',
                    inMainRow: !!dom && dom.closest('tr') === item.getDomRef(),
                    popinLabel: visible(label) ? label.innerText.trim().replace(/\s*:$/, '') : ''
                };
            })
        };
    }, list);
}

/** "Created By" shows the name of the row's SAP creator, never the IP10<date> mark of maintenance plan scheduling: a normal column on desktop, in the pop-in with its label on tablet and phone. */
async function verifyCreatedBy(baseUrl) {
    const errors = [];
    const details = [];
    for (const width of [1440, 768, 375]) {
        const session = await openSession({ baseUrl, user: 'khushal', contextOptions: { viewport: { width, height: 900 } } });
        try {
            for (const list of CREATOR_LISTS) {
                const step = `Created By ${list.name} ${width}px`;
                const problems = [];
                let seen = { rows: [], headerVisible: false };
                try {
                    await openHash(session, list.hash);
                    seen = await readCreators(session, list);
                    const desktop = width >= 1024;
                    if (!seen.rows.some((r) => r.creator)) problems.push('no row has a creator');
                    if (seen.headerVisible !== desktop) problems.push(`column header visible: ${seen.headerVisible}, expected ${desktop}`);
                    if (!seen.rows.some((r) => r.name)) problems.push('no row has the name of its creator');
                    const wrong = seen.rows.filter((r) => r.shown !== (r.name || (r.creator && list.automatic ? 'Automatic (maintenance plan)' : '—'))).length;
                    if (wrong) problems.push(`${wrong} row(s) do not show the name of their creator`);
                    const marks = seen.rows.filter((r) => /^IP\d{10}$/.test(r.shown)).length;
                    if (marks) problems.push(`${marks} row(s) show the mark of the scheduling job instead of a name`);
                    const misplaced = seen.rows.filter((r) => (desktop ? !r.inMainRow : r.popinLabel !== 'Created By')).length;
                    if (misplaced) problems.push(`${misplaced} row(s) do not show the creator in the ${desktop ? 'main row' : 'pop-in with its label'}`);
                } catch (err) {
                    problems.push(`${err.name}: ${err.message.split('\n')[0]}`);
                }
                // The count only: user IDs stay out of the log
                const creators = new Set(seen.rows.map((r) => r.name).filter(Boolean)).size;
                console.log(`  [${problems.length ? 'FAIL' : 'PASS'}] ${step} (${seen.rows.length} rows, ${creators} different creators)`);
                problems.forEach((p) => errors.push(`${step}: ${p}`));
                details.push({ step, status: problems.length ? 'FAIL' : 'PASS', errors: problems });
            }
        } finally {
            await session.close();
        }
    }
    return { errors, details };
}

async function verifyPmScreens(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const screen = await runScreens({ baseUrl, title: 'PM screens', steps: STEPS });
    const flow = await verifyPmFlow(baseUrl);
    const creators = await verifyCreatedBy(baseUrl);
    const errors = screen.errors.concat(flow.errors, creators.errors);
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details: screen.details.concat(flow.details, creators.details) };
}

if (require.main === module) {
    verifyPmScreens().then((r) => process.exit(r.status === 'PASS' ? 0 : 1)).finally(() => closeBrowser());
}

module.exports = { verifyPmScreens, STEPS };
