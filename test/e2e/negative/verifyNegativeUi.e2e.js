'use strict';
/* global document, window */

/**
 * Tier B negative-path E2E, all behind the write guard (no SAP write possible):
 * B1 signed-out deep link → login; B2 empty-form double submit on every create screen → validation feedback and
 * no write request attempted; B3 simulated list read failure (mocked HTTP 500, not SAP) → load-error text, no crash;
 * B4 PM notification create when the user's SAP check at sign-in allowed no type or failed (value help mocked) →
 * warning strip and Create disabled; with allowed types → no strip, Create enabled; B5 login sends the typed
 * password unchanged to a mocked auth endpoint; B6 no invoice column is cut off at any window width (the page does not
 * scroll sideways, so a cut-off column cannot be reached); B7 the handling unit status is picked by name and sent as SAP's
 * code, and the reference search of a return asks for the chosen kind of document (answers mocked); B8 a cancelled invoice
 * is shown as cancelled and the title of the returns list follows the tab, and its tile shows a long amount in full (answers mocked); B9 Cancel on a create screen
 * asks before the input is thrown away; B10 a sent purchase order is shown as released and complete, and dates, amounts
 * and numbers have one format on every screen (answers mocked); B11 purchase order, inquiry and notification show the SAP
 * name beside each code (answers mocked); B12 the three create screens read and show the name of a code, and the inquiry
 * hides the fields this app cannot send (answers mocked); B13 a return takes over the lines of its reference document and
 * shows names beside its codes, and a handling unit filter has a selection dialog (answers mocked); B14 typing in a list search
 * sends nothing, Enter and the clear button send one request each, and the total tile keeps its number (answers mocked);
 * B15 after a section change of the dashboard the focus stays in the page, so no menu label covers the title; B16 a
 * prefilled type field does not open its list by itself, but does when the user types (answers mocked); B17 browser Back and the menu ask before unsaved input
 * of a create screen is lost, and an untouched form is left without a question;
 * B18 dashboard tiles show all digits of a count, a hidden tile leaves no empty cell (answers mocked),
 *     and no tile subtitle is cut off on the dashboard and the six list screens, at desktop and phone width;
 * B19 a purchase order or inquiry that does not exist gives one clear message, never a status or a text about the
 *     items service (404 answers mocked);
 * B20 the logo has black letters, so its field stays light in every theme.
 */

const { openSession, openHash, inspectScreen } = require('../support/screenCheck');
const { formUi } = require('../support/roundTrip');

const CREATE_SCREENS = [
    { name: 'Purchase order create', hash: 'mm/purchase-orders/create', route: 'createPurchaseOrder', button: 'btnSave' },
    { name: 'Sales inquiry create', hash: 'sd/sales-inquiries/create', route: 'createSalesInquiry', button: 'btnSaveInquiry' },
    { name: 'Sales order create', hash: 'sd/sales-orders/create', route: 'createSalesOrder', button: 'btnSaveOrder' },
    { name: 'Customer return create', hash: 'sd/returns/create', route: 'createCustomerReturn', button: 'btnFooterCreateInSAP' },
];

const OPEN_ONLY = ['sd/sales-inquiries/1000001', 'sd/sales-inquiries/create', 'le/orders-due', 'wm/handling-unit', 'wm/handling-unit/1000001', 'wm/packing-instruction', 'wm/packing-instruction/00000000-0000-0000-0000-000000000001', 'wm/quarantine-labels', 'wm/mib-label', 'pm/maintenance-orders/4000001'];

const FAILING_LISTS = [
    { name: 'Purchase order list read fails', hash: 'mm/purchase-orders', route: 'purchaseOrders', service: '/odata/v4/purchase-order/' },
    { name: 'Sales order list read fails', hash: 'sd/sales-orders', route: 'salesOrders', service: '/odata/v4/sales-order/' }
];

/** Visible validation feedback: inputs in error state or a message box/strip/toast/popover. */
function feedback(page) {
    return page.evaluate(() => {
        const visible = (e) => e.getClientRects().length > 0;
        const count = (sel) => [...document.querySelectorAll(sel)].filter(visible).length;
        return {
            invalidFields: count('[aria-invalid="true"]'),
            messages: count('.sapMMessageBox, .sapMMsgStripError, .sapMMessageToast, .sapMMsgPopover')
        };
    });
}

async function b1SignedOut(baseUrl) {
    const session = await openSession({ baseUrl, user: null });
    try {
        await openHash(session, 'mm/purchase-orders');
        const screen = await inspectScreen(session.page);
        return screen.route === 'login' ? [] : [`expected redirect to login, got ${screen.route || '(none)'} (hash "${screen.hash}")`];
    } finally {
        await session.close();
    }
}

async function b2EmptySubmit(baseUrl, screen) {
    const session = await openSession({ baseUrl });
    try {
        await openHash(session, screen.hash);
        const errors = [];
        const shown = await inspectScreen(session.page);
        if (shown.route !== screen.route) return [`expected route ${screen.route}, got ${shown.route}`];
        const btn = session.page.locator(`[id$="--${screen.button}"]`).first();
        if (!(await btn.isVisible())) return [`submit button ${screen.button} not visible`];
        const blockedBefore = session.blocked.length;
        await btn.click({ clickCount: 2 });
        await session.settle();
        const fb = await feedback(session.page);
        session.blocked.slice(blockedBefore).forEach((b) => errors.push(`empty form attempted a write (blocked by guard): ${b.reason}`));
        if (fb.invalidFields === 0 && fb.messages === 0) errors.push('no validation feedback after submitting an empty form');
        console.log(`      feedback: ${fb.invalidFields} invalid field(s), ${fb.messages} message(s)`);
        return errors;
    } finally {
        await session.close();
    }
}

async function b3ListFailure(baseUrl, list) {
    const session = await openSession({ baseUrl });
    try {
        // Simulated backend failure for this service's reads only (registered after the guard, so it takes precedence)
        await session.page.route(`**${list.service}$batch`, (route) => route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: '500', message: 'E2E simulated backend failure' } })
        }));
        await openHash(session, list.hash);
        const screen = await inspectScreen(session.page);
        const errors = [];
        if (screen.route !== list.route) errors.push(`expected route ${list.route}, got ${screen.route}`);
        if (!screen.lists.some((l) => /could not be loaded/i.test(l.noDataText))) {
            errors.push(`no load-error text on the list (noDataText: ${screen.lists.map((l) => l.noDataText).join(' | ') || 'no visible list'})`);
        }
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`uncaught page error: ${e}`));
        return errors;
    } finally {
        await session.close();
    }
}

const PM_TYPE_CASES = [
    { name: 'check failed at sign-in', check: 'CHECK_FAILED', types: [], strip: /couldn't be checked/i, enabled: false },
    { name: 'no type allowed', check: 'NONE_ALLOWED', types: [], strip: /don't allow creating any PM notification type/i, enabled: false },
    { name: 'types allowed', check: 'OK', types: [{ code: 'BD', name: 'Breakdown', priorityType: 'PM' }], strip: null, enabled: true }
];

async function b4PmNotificationTypes(baseUrl, c) {
    const session = await openSession({ baseUrl });
    try {
        await session.page.route('**/odata/v4/notification/getValueHelps*', (route) => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ notificationTypes: c.types, priorities: [], notificationTypesCheck: c.check })
        }));
        await openHash(session, 'pm/maintenance-notifications/create');
        const errors = [];
        const shown = await inspectScreen(session.page);
        if (shown.route !== 'createMaintenanceNotification') return [`expected route createMaintenanceNotification, got ${shown.route}`];
        const strip = session.page.locator('[id$="--pmCreateNotifTypesStrip"]');
        const stripVisible = await strip.isVisible().catch(() => false);
        const stripText = stripVisible ? await strip.innerText() : '';
        if (c.strip && !(stripVisible && c.strip.test(stripText))) errors.push(`expected the types warning strip, got ${stripVisible ? `"${stripText}"` : 'none'}`);
        if (!c.strip && stripVisible) errors.push(`unexpected types warning strip "${stripText}"`);
        const enabled = await session.page.locator('[id$="--btnMaintNotifSubmit"]').first().isEnabled();
        if (enabled !== c.enabled) errors.push(`Create button ${enabled ? 'enabled' : 'disabled'}, expected ${c.enabled ? 'enabled' : 'disabled'}`);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`uncaught page error: ${e}`));
        return errors;
    } finally {
        await session.close();
    }
}

async function b5PasswordWhitespace(baseUrl) {
    const session = await openSession({ baseUrl, user: null });
    try {
        await openHash(session, 'login');
        const password = '  e2e password  ';
        let submitted;
        await session.page.route('**/odata/v4/auth/login', async (route) => {
            submitted = route.request().postDataJSON();
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ authenticated: false, message: 'E2E intercepted sign-in' })
            });
        });

        await session.page.locator('[id$="--inputUsername-inner"]').first().fill('E2E_USER');
        await session.page.locator('[id$="--inputPassword-inner"]').first().fill(password);
        const response = session.page.waitForResponse((res) => res.url().endsWith('/odata/v4/auth/login'));
        await session.page.locator('[id$="--btnLogin"]').first().click();
        await response;

        const errors = [];
        if (!submitted) errors.push('the mocked sign-in request was not intercepted');
        else if (submitted.username !== 'E2E_USER' || submitted.password !== password) {
            errors.push('sign-in payload did not preserve the entered credentials');
        }
        return errors;
    } finally {
        await session.close();
    }
}

async function b6InvoiceColumns(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const errors = [];
        await openHash(session, 'sd/invoices');
        // Each width where a column moves under the row, just below it, and usual window sizes.
        for (const width of [1920, 1440, 1400, 1399, 1200, 1199, 1024, 1023, 850, 849, 768, 700, 699, 600, 599, 360]) {
            await session.page.setViewportSize({ width, height: 900 });
            await session.page.waitForTimeout(400);
            const seen = await session.page.evaluate(() => {
                const table = window.sap.ui.require('sap/ui/core/Element').registry.filter((e) => e.getId().endsWith('--tblCustomerInvoices'))[0].getDomRef();
                const name = table.querySelector('th[id$="--colCustomer"]');
                return {
                    cut: Math.round(table.querySelector('table').getBoundingClientRect().right - Math.min(table.getBoundingClientRect().right, window.innerWidth)),
                    name: name ? name.offsetWidth : null
                };
            });
            if (seen.cut > 0) errors.push(`${width} px: columns are cut off by ${seen.cut} px`);
            if (seen.name !== null && seen.name < 100) errors.push(`${width} px: only ${seen.name} px for the customer name`);
        }
        return errors;
    } finally {
        await session.close();
    }
}

async function b7ChosenFilters(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const sent = [];
        page.on('request', (r) => sent.push(decodeURIComponent(`${r.url()} ${r.postData() || ''}`)));
        const pick = async (select, index) => {
            await page.click(`[id$="--${select}"]`);
            await page.locator('.sapMSelectListItem:visible').nth(index).click();
        };
        const expectSent = async (text) => {
            for (let i = 0; i < 20 && !sent.some((s) => s.includes(text)); i++) await page.waitForTimeout(200);
            if (!sent.some((s) => s.includes(text))) errors.push(`no request with ${text}`);
        };

        await page.route(/handling-unit\/valueHelp\(kind='status'\)/, (route) => route.fulfill({
            status: 200, contentType: 'application/json', body: JSON.stringify({ Items: [{ key: 'A', text: 'Planned' }, { key: 'B', text: 'Active' }] })
        }));
        await openHash(session, 'wm/handling-unit');
        await pick('huStatus', 2);
        await page.click('[id$="--huGo"]');
        await expectSent("status='B'");

        await openHash(session, 'sd/returns/create');
        for (const [index, category] of [[0, 'M'], [1, 'C']]) {
            await pick('selRefDocCategory', index);
            await page.click('[id$="--inputRefSDDoc-vhi"]');
            await expectSent(`category='${category}'`);
            await page.waitForTimeout(500);
            await page.evaluate(() => {
                const { registry } = window.sap.ui.require('sap/ui/core/Element');
                registry.filter((e) => e.isA('sap.m.Dialog') && e.isOpen()).forEach((d) => d.close());
            });
            await page.waitForTimeout(500);
        }
        return errors;
    } finally {
        await session.close();
    }
}

/** Answers every GET inside an OData $batch with answer(url), as the server would. */
async function mockBatch(page, service, answer) {
    await page.route(`**/odata/v4/${service}/$batch*`, (route) => {
        const parts = [...route.request().postData().matchAll(/^GET (\S+) HTTP/gm)].map(([, url]) =>
            `--mock\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\nOData-Version: 4.0\r\n\r\n${JSON.stringify(answer(decodeURIComponent(url)))}\r\n`);
        return route.fulfill({ status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=mock', 'OData-Version': '4.0' }, body: `${parts.join('')}--mock--\r\n` });
    });
}

async function b8InvoiceStatusAndReturnsTitle(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const expectText = async (selector, text) => {
            const target = page.locator(selector).first();
            for (let i = 0; i < 25 && !((await target.count()) && (await target.innerText()).includes(text)); i++) await page.waitForTimeout(200);
            const shown = (await target.count()) ? await target.innerText() : '(missing)';
            if (!shown.includes(text)) errors.push(`${selector}: expected "${text}", got "${shown}"`);
        };
        await mockBatch(page, 'customer-invoice', (url) => (url.startsWith('CustomerInvoices') ? {
            '@odata.count': 1,
            value: [{ BillingDocument: '90000001', BillingDocumentIsCancelled: true, AccountingTransferStatus: 'C', SDDocumentCategory: 'M', FiscalYear: '', BillingDocumentDate: '2026-12-01' }]
        } : {}));
        await openHash(session, 'sd/invoices');
        await expectText('[id*="--statusAccounting-"]', 'Cancelled');

        await mockBatch(page, 'customer-return', (url) => {
            if (!url.startsWith('CustomerReturns')) return {};
            const count = url.includes("'101'") ? 1 : 2;
            return { '@odata.count': count, value: Array.from({ length: count }, (_, i) => ({ CustomerReturn: `6000000${i}` })) };
        });
        await page.route('**/customer-return/getReturnMetrics*', (route) => route.fulfill({ json: { totalReturns: 2, netValueByCurrency: [{ currency: 'INR', amount: 114343901.19 }] } }));
        await openHash(session, 'sd/returns');
        await expectText('[id$="--tableTitle"]:visible', '(2)');
        await expectText('[id*="--kpiNetValueTiles"]', '114,343,901.19');
        await page.click('[id$="--itfQuality"]');
        await expectText('[id$="--tableTitle"]:visible', '(1)');
        return errors;
    } finally {
        await session.close();
    }
}

async function b9CancelAsks(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        for (const [hash, route, button] of [
            ['mm/purchase-orders/create', 'createPurchaseOrder', 'btnCancel'],
            ['sd/returns/create', 'createCustomerReturn', 'btnFooterCancel']
        ]) {
            await openHash(session, hash);
            const press = async (index) => {
                await page.click(`[id$="--${button}"]`);
                await page.locator('.sapMMessageBox button:visible').nth(index).click();
                await session.settle();
            };
            await press(1);
            let shown = (await inspectScreen(page)).route;
            if (shown !== route) errors.push(`${hash}: "Cancel" in the question left the screen (${shown})`);
            await press(0);
            shown = (await inspectScreen(page)).route;
            if (shown === route) errors.push(`${hash}: "OK" in the question did not leave the screen`);
        }
        return errors;
    } finally {
        await session.close();
    }
}

/** Opens a page and waits up to five seconds until all texts are on it. */
async function shownErrors(session, hash, texts) {
    if (hash) await openHash(session, hash);
    let shown = '';
    for (let i = 0; i < 25; i++) {
        shown = await session.page.evaluate(() => document.body.innerText);
        if (texts.every((t) => shown.includes(t))) return [];
        await session.page.waitForTimeout(200);
    }
    return [`${hash || 'dialog'}: not shown: ${texts.filter((t) => !shown.includes(t)).join(', ')}`];
}

async function b10OneFormat(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const expectShown = (hash, texts) => shownErrors(session, hash, texts).then((e) => errors.push(...e));
        await mockBatch(page, 'purchase-order', (url) => (url.startsWith('PurchaseOrders(') ? {
            PurchaseOrder: '4500000001', PurchaseOrderType: 'ZDOM', PurchasingDocumentStatus: '04', PurchasingDocumentStatusName: 'Sent',
            ReleaseIsNotCompleted: false, PurchasingCompletenessStatus: false, PurgHasFlxblWorkflowApproval: false,
            PurchaseOrderNetAmount: '1234567.500', DocumentCurrency: 'INR', CreationDate: '2026-12-11', PurchaseOrderDate: '2026-12-11'
        } : { '@odata.count': 0, value: [] }));
        await expectShown('mm/purchase-orders/4500000001', ['Release Completed (Approved)', 'Classic Release Strategy', '1,234,567.50', '11-12-2026']);
        await mockBatch(page, 'sales-order', (url) => (url.startsWith('SalesOrders') ? { '@odata.count': 1, value: [{ SalesOrder: '5000001', CreationDate: '2026-12-11', TotalNetAmount: '1234567.500', TransactionCurrency: 'USD' }] } : {}));
        await expectShown('sd/sales-orders', ['11-12-2026', '1,234,567.50']);
        await mockBatch(page, 'sales-inquiry', (url) => (url.startsWith('SalesInquiries') ? { '@odata.count': 1, value: [{ SalesInquiry: '1000001', SalesInquiryDate: '2026-12-11', TotalNetAmount: '1234567.500', TransactionCurrency: 'USD' }] } : {}));
        await expectShown('sd/sales-inquiries', ['11-12-2026', '1,234,567.50']);
        await mockBatch(page, 'customer-return', (url) => (url.startsWith('CustomerReturns') ? { '@odata.count': 1, value: [{ CustomerReturn: '60000001', CustomerReturnDate: '2026-12-11', TotalNetAmount: '1234567.500', TransactionCurrency: 'INR' }] } : {}));
        await expectShown('sd/returns', ['11-12-2026', '1,234,567.50']);
        await mockBatch(page, 'customer-invoice', (url) => (url.startsWith('CustomerInvoices') ? { '@odata.count': 1, value: [{ BillingDocument: '90000001', BillingDocumentDate: '2026-12-11', TotalNetAmount: '1234567.500', TransactionCurrency: 'INR' }] } : {}));
        await expectShown('sd/invoices', ['11-12-2026', '1,234,567.50']);
        // The other screens with these formats are opened only: UI5 logs a formatter it cannot find.
        for (const hash of OPEN_ONLY) await openHash(session, hash);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR') || /formatter function/.test(e)).forEach((e) => errors.push(`page error or missing formatter: ${e}`));
        return errors;
    } finally {
        await session.close();
    }
}

async function b11NamesBesideCodes(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        await mockBatch(page, 'purchase-order', (url) => {
            const order = { PurchaseOrder: '4500000001', PurchaseOrderType: 'ZDOM', PurchaseOrderType_Text: 'Domestic', PaymentTerms: 'AT01', PaymentTerms_Text: '' };
            if (url.startsWith('PurchaseOrders(')) return order;
            return url.startsWith('PurchaseOrders') ? { '@odata.count': 1, value: [order] } : { '@odata.count': 0, value: [] };
        });
        errors.push(...await shownErrors(session, 'mm/purchase-orders', ['ZDOM - Domestic']));
        errors.push(...await shownErrors(session, 'mm/purchase-orders/4500000001', ['ZDOM - Domestic', 'AT01']));
        const inquiry = {
            SalesInquiry: '1000001', SalesInquiryType: 'ZIN', SalesInquiryTypeName: 'Inquiry', SalesOrganization: '1000', SalesOrganizationName: 'AIL',
            DistributionChannel: '10', DistributionChannelName: 'Domestic', OrganizationDivision: '52', OrganizationDivisionName: '', to_Items: []
        };
        await mockBatch(page, 'sales-inquiry', (url) => (url.startsWith('SalesInquiries(') ? inquiry : { '@odata.count': 0, value: [] }));
        await page.route('**/odata/v4/sales-inquiry/SalesInquiries(*', (route) => route.fulfill({ json: inquiry }));
        errors.push(...await shownErrors(session, 'sd/sales-inquiries/1000001', ['ZIN - Inquiry', '1000 - AIL', '10 - Domestic', '52']));
        if (await page.evaluate(() => document.body.innerText.includes('52 -'))) errors.push('a division without a name is shown with a dash');
        await page.route('**/odata/v4/notification/list(*', (route) => route.fulfill({ json: { totalCount: 1, items: [{
            notificationNumber: '10000001', notificationType: 'CN', notificationTypeName: 'Calibration', plant: '1110', plantName: 'Catalyst', status: '1'
        }] } }));
        errors.push(...await shownErrors(session, 'pm/maintenance-notifications', ['10000001']));
        await page.locator('.pmTableRow:visible').first().click();
        errors.push(...await shownErrors(session, '', ['CN — Calibration', '1110 — Catalyst']));
        await page.route('**/odata/v4/user-management/listUsers*', (route) => route.fulfill({ json: { value: [
            { username: 'USER1', fullName: 'Test User', detailsAvailable: true, isLocked: false, userType: 'A' }
        ] } }));
        await page.keyboard.press('Escape');
        errors.push(...await shownErrors(session, 'dashboard/user-master', ['USER1', 'Dialog']));
        return errors;
    } finally {
        await session.close();
    }
}

const CODE_NAME_FORMS = [
    { hash: 'mm/purchase-orders/create', service: 'purchase-order', table: 'poItemsTable', field: 'inCompanyCode', code: '1000', name: 'Company 1000' },
    { hash: 'sd/sales-orders/create', service: 'sales-order', table: 'orderItemsTable', field: 'inSalesOrg', code: '1000', name: 'Company 1000' },
    { hash: 'sd/sales-inquiries/create', service: 'sales-inquiry', table: 'inquiryItemsTable', field: 'inCustomerGroup2', code: 'ROD', name: 'By Road' }
];

async function b12NamesOnCreateForms(baseUrl, form) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        await mockBatch(page, form.service, (url) => ({ value: url.includes("Plant eq '1110'") ? [{ Plant: '1110', PlantName: 'Catalyst' }] : url.includes(` eq '${form.code}'`)
            ? [{ CompanyCode: '1000', CompanyCodeName: form.name, SalesOrganization: '1000', SalesOrganization_Text: form.name, CustomerGroup2: 'ROD', CustomerGroup2Name: form.name }] : [] }));
        await openHash(session, form.hash);
        const field = page.locator(`[id$="--${form.field}-inner"]`).first();
        await field.fill(form.code);
        await field.press('Tab');
        await formUi(session).enterItem(form.table, 0, 'Plant', '1110');
        const errors = await shownErrors(session, '', [form.name, 'Catalyst']);
        const nameless = await page.evaluate(() => [...document.querySelectorAll('.sapMListTbl input')].filter((e) => e.getClientRects().length > 0
            && !(e.getAttribute('aria-labelledby') || '').split(' ').some((id) => (document.getElementById(id) || {}).textContent)).length);
        if (nameless) errors.push(`${nameless} item field(s) without a name for screen readers`);
        if (await page.locator('[id$="--inPortOfLoading"]:visible').count()) errors.push('a field this app cannot send is shown');
        return errors;
    } finally {
        await session.close();
    }
}

async function b13TakeOverAndFilterDialog(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const answer = (path, rows) => page.route(path, (route) => route.fulfill({ json: rows }));
        await answer('**/customer-return/getReferenceItems*', { value: [
            { ReferenceSDDocumentItem: '000010', Material: 'MAT-A', OrderQuantity: 150, OrderQuantityUnit: 'KG', ProductionPlant: '1130' },
            { ReferenceSDDocumentItem: '000020', Material: 'MAT-B', OrderQuantity: 20, OrderQuantityUnit: 'KG', ProductionPlant: '1130' }] });
        await answer('**/customer-return/getPlants*', { value: [{ Plant: '1130', PlantName: 'Plant 1130' }] });
        await answer('**/handling-unit/valueHelp*', { Items: [{ key: 'ZZ01', text: 'Mocked entry' }] });
        await mockBatch(page, 'sales-order', (url) => ({ value: url.includes("Plant eq '1130'") ? [{ Plant: '1130', StorageLocation: 'FG01', StorageLocationName: 'Finished Storage' }]
            : url.includes(" eq '1000'") ? [{ SalesOrganization: '1000', SalesOrganization_Text: 'Company 1000' }]
                : url.includes(" eq 'KG'") ? [{ UnitOfMeasure: 'KG', UnitOfMeasure_Text: 'Kilogram' }] : [] }));
        await openHash(session, 'sd/returns/create');
        const type = async (id, value) => {
            await page.fill(`[id$="--${id}-inner"]`, value);
            await page.press(`[id$="--${id}-inner"]`, 'Tab');
            await session.settle();
        };
        await type('inputSalesOrg', '1000');
        await type('inputRefSDDoc', '31000118');
        await formUi(session).enterItem('tblCreateReturnItems', 1, 'StorageLocation', 'FG01');
        const errors = await shownErrors(session, '', ['Company 1000', 'Kilogram', 'Finished Storage']);
        const materials = () => page.locator('[id$="--tblCreateReturnItems"] input').evaluateAll((all) => all.map((e) => e.value).filter((v) => v.startsWith('MAT-')).join());
        if (await materials() !== 'MAT-A,MAT-B') errors.push(`items taken over: "${await materials()}"`);
        await page.locator('[id$="--tblCreateReturnItems"] .sapMLIBIconDel').first().click();
        await session.settle();
        if (await materials() !== 'MAT-B') errors.push(`after deleting the first row: "${await materials()}"`);

        await page.goto('about:blank'); // leaves the filled form; a change of the address alone would ask first
        await openHash(session, 'wm/handling-unit');
        await page.click('[id$="--huSloc-vhi"]');
        await page.locator('.sapMDialog .sapMLIB', { hasText: 'Mocked entry' }).first().click();
        await session.settle();
        const chosen = await page.inputValue('[id$="--huSloc-inner"]');
        if (chosen !== 'ZZ01') errors.push(`storage location filter holds "${chosen}" after the choice in the dialog`);
        const sent = page.waitForRequest((r) => r.url().includes("storageLocation='ZZ01'"), { timeout: 10000 }).then(() => true, () => false);
        await page.click('[id$="--huGo"]');
        if (!await sent) errors.push('the chosen storage location is not sent with the search');
        return errors;
    } finally {
        await session.close();
    }
}

const SEARCH_LISTS = [
    { hash: 'mm/purchase-orders', service: 'purchase-order', set: 'PurchaseOrders', field: 'searchField', total: 'kpiTotalOrders' },
    { hash: 'sd/sales-orders', service: 'sales-order', set: 'SalesOrders', field: 'searchOrders', total: 'kpiTotalOrders' },
    { hash: 'sd/sales-inquiries', service: 'sales-inquiry', set: 'SalesInquiries', field: 'searchInquiries', total: 'kpiTotalInquiries' },
    { hash: 'sd/invoices', service: 'customer-invoice', set: 'CustomerInvoices', field: 'searchInvoices' },
    { hash: 'sd/returns', service: 'customer-return', set: 'CustomerReturns', field: 'searchCustomerReturns' },
    { hash: 'le/orders-due', service: 'outbound-delivery', set: 'OrdersDueForDelivery', field: 'searchOrdersDue', plant: 'inputPlant' }
];

async function b14OneRequestPerSearch(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const totals = { totalCount: 777, totalOrdersCount: 777, totalInquiriesCount: 777, openOrdersCount: 5, openInquiriesCount: 5 };
        await page.route('**/dashboard/getDashboardMetrics*', (route) => route.fulfill({ json: { value: JSON.stringify(totals) } }));
        await page.route(/getSales(Order|Inquiry)Metrics/, (route) => route.fulfill({ json: totals }));
        for (const list of SEARCH_LISTS) {
            let sent = [];
            await mockBatch(page, list.service, (url) => {
                if (url.startsWith(list.set)) sent.push(url);
                return { '@odata.count': 0, value: [] };
            });
            await openHash(session, list.hash);
            if (list.plant) {
                await page.fill(`[id$="--${list.plant}-inner"]`, '1130');
                await page.press(`[id$="--${list.plant}-inner"]`, 'Enter');
                await session.settle();
            }
            const input = page.locator(`[id$="--${list.field}-I"]:visible`);
            const expectSent = async (step, count, withText) => {
                await session.settle();
                if (sent.length !== count || sent.some((u) => u.includes('Pharma') !== withText)) errors.push(`${list.hash}, ${step}: ${sent.length} request(s), expected ${count}`);
                sent = [];
            };
            sent = [];
            await input.pressSequentially('Pharma', { delay: 30 });
            await expectSent('typing', 0, false);
            await input.press('Enter');
            await expectSent('Enter', 1, true);
            if (list.total && !(await page.locator(`[id$="--${list.total}"]:visible`).innerText()).includes('777')) errors.push(`${list.hash}: the total tile follows the search`);
            await page.locator(`[id$="--${list.field}-reset"]:visible`).click();
            await expectSent('clear button', 1, false);
        }
        return errors;
    } finally {
        await session.close();
    }
}

async function b15FocusStaysInDashboard(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        for (const hash of ['dashboard', 'dashboard/user-master', 'dashboard/sap-logs', 'dashboard']) {
            await openHash(session, hash);
            const focused = await page.evaluate(() => document.activeElement.id);
            if (focused.includes('--sideNav')) errors.push(`#/${hash}: the focus is on the menu entry ${focused}`);
        }
        return errors;
    } finally {
        await session.close();
    }
}

const TYPE_FORMS = [
    { hash: 'mm/purchase-orders/create', service: 'purchase-order', set: 'DocumentTypeVH', field: 'inDocType', keys: ['PurchasingDocumentType', 'PurchasingDocumentType_Text'] },
    { hash: 'sd/sales-orders/create', service: 'sales-order', set: 'SalesOrderTypeVH', field: 'inOrderType', keys: ['SalesOrderType', 'SalesOrderTypeName'] }
];

async function b16TypeListStaysClosed(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        for (const form of TYPE_FORMS) {
            await mockBatch(page, form.service, (url) => ({ value: url.startsWith(form.set) ? [{ [form.keys[0]]: 'ZDOM', [form.keys[1]]: 'Domestic' }] : [] }));
            // The answer comes after the field has the focus, as on a slow line.
            await page.route(`**/odata/v4/${form.service}/$batch*`, async (route) => {
                await new Promise((resolve) => setTimeout(resolve, 1000));
                return route.fallback();
            });
            await openHash(session, form.hash);
            await page.waitForTimeout(1500);
            const input = page.locator(`[id$="--${form.field}-inner"]`);
            const list = page.locator('.sapMSuggestionsPopover:visible');
            await input.focus();
            if (await input.inputValue() !== 'ZDOM') errors.push(`${form.hash}: the type is not prefilled, so this case proves nothing`);
            if (await list.count()) errors.push(`${form.hash}: the list opened by itself`);
            await input.press('End');
            await input.press('Backspace');
            await page.waitForTimeout(2500);
            if (!await list.count()) errors.push(`${form.hash}: no list after typing`);
            await page.goto('about:blank'); // leaves the filled form; a change of the address alone would ask first
        }
        return errors;
    } finally {
        await session.close();
    }
}

const LEAVE_FORMS = [
    { list: 'mm/purchase-orders', hash: 'mm/purchase-orders/create', button: 'btnSave' },
    { list: 'sd/sales-inquiries', hash: 'sd/sales-inquiries/create', button: 'btnSaveInquiry' },
    { list: 'sd/sales-orders', hash: 'sd/sales-orders/create', button: 'btnSaveOrder' },
    { list: 'sd/returns', hash: 'sd/returns/create', button: 'btnFooterCreateInSAP' }
];

async function b17BackAsksBeforeInputIsLost(baseUrl, form) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const question = page.locator('.sapMMessageBox:visible', { hasText: 'discard your changes' });
        const at = async (step, hash, asked) => {
            await session.settle();
            await page.waitForTimeout(500);
            const now = new URL(page.url()).hash.replace(/^#\/?/, '');
            if (now !== hash) errors.push(`${step}: the address is ${now}, not ${hash}`);
            if ((await question.count() > 0) !== asked) errors.push(`${step}: ${asked ? 'no question' : 'an unexpected question'}`);
        };
        const answer = (text) => question.locator('button', { hasText: text }).click({ timeout: 5000 })
            .then(() => question.waitFor({ state: 'hidden' }))
            .catch(() => errors.push(`the question has no button "${text}"`));

        await openHash(session, form.list);
        await openHash(session, form.hash);
        await page.goBack();
        await at('Back from the untouched form', form.list, false);

        // Messages about missing entries are not the user's input.
        await openHash(session, form.hash);
        await page.locator(`[id$="--${form.button}"]`).first().click();
        await session.settle();
        await page.keyboard.press('Escape');
        await page.goBack();
        await at('Back after an empty submit', form.list, false);

        await openHash(session, form.hash);
        const input = page.locator('.sapUiView:visible input.sapMInputBaseInner:visible:not([readonly]):not([disabled]):not([type=number])').last();
        await input.fill('E2E1');
        await input.press('Tab');
        const typed = await input.inputValue();
        await page.goBack();
        await at('Back after typing', form.hash, true);
        await answer('Cancel');
        if (!typed || await input.inputValue() !== typed) errors.push('the input is lost after "Cancel"');
        await page.locator('[id$="--sideNavOverview-a"]').click();
        const marked = () => page.locator('.sapTntSideNavigation').first().evaluate((node) => window.sap.ui.require('sap/ui/core/Element').closestTo(node).getSelectedKey());
        await at('Menu after typing', form.hash, true);
        await answer('Cancel');
        const entry = await marked();
        if (entry !== form.hash.split('/')[0]) errors.push(`after "Cancel" the menu marks "${entry}"`);
        await page.goBack();
        await at('Back once more', form.hash, true);
        await answer('OK');
        await at('Back after "OK"', form.list, false);
        session.consoleErrors.filter((e) => e.startsWith('PAGEERROR')).forEach((e) => errors.push(`uncaught page error: ${e}`));
        return errors;
    } finally {
        await session.close();
    }
}

async function b18DashboardTiles(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const counts = { totalCount: 24810, supplierCount: 24810, openSalesOrderCount: 24810, totalSalesOrderCount: 24810, customerCount: 24810, salesInquiryCount: 24810,
            warehouseCount: 24810, ordersDueCount: 24810, customerInvoiceCount: 24810, customerReturnCount: 24810 };
        await page.route('**/dashboard/getDashboardMetrics*', (route) => route.fulfill({ json: { value: JSON.stringify(counts) } }));
        for (const [hash, expected] of [['dashboard', 7], ['dashboard/sd', 6], ['dashboard/le', 1]]) {
            await openHash(session, hash);
            const shown = await page.locator('.dashboardTileContainer:visible .sapMNC:visible').allInnerTexts();
            const full = shown.filter((text) => text.replace(/\D/g, '') === '24810').length;
            if (full !== expected) errors.push(`#/${hash}: ${full} of ${expected} tiles show 24810: ${JSON.stringify(shown)}`);
            const empty = await page.locator('.dashboardTileContainer:visible > .sapMFlexItem:visible').evaluateAll((cells) => cells.filter((cell) => !cell.querySelector('.sapMGT')).length);
            if (empty) errors.push(`#/${hash}: ${empty} empty cell(s) between the tiles`);
        }
        for (const hash of ['dashboard', 'dashboard/mm', 'dashboard/sd', 'dashboard/le', 'dashboard/ewm', 'dashboard/pm', 'mm/purchase-orders', 'sd/sales-orders', 'sd/sales-inquiries', 'sd/invoices', 'sd/returns', 'le/orders-due']) {
            for (const width of [1280, 375]) {
                await page.setViewportSize({ width, height: 900 });
                await openHash(session, hash);
                await page.locator('.sapMGTSubHdrTxt:visible').first().waitFor();
                const faults = await page.locator('.sapMGT:visible').evaluateAll((tiles) => tiles.flatMap((tile) => {
                    const subtitle = tile.querySelector('.sapMGTSubHdrTxt');
                    if (!subtitle) return [];
                    const cut = [subtitle, ...subtitle.querySelectorAll('*')].some((node) => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 2);
                    const figure = tile.querySelector('.sapMNCInner, .sapMNCIconImage');
                    const covers = figure && subtitle.getBoundingClientRect().bottom > figure.getBoundingClientRect().top + 1;
                    return [cut && `cut off: ${subtitle.textContent}`, covers && `covers the figure: ${subtitle.textContent}`].filter(Boolean);
                }));
                if (faults.length) errors.push(`#/${hash} at ${width} px: ${faults.join('; ')}`);
            }
        }
        return errors;
    } finally {
        await session.close();
    }
}

async function b19MissingDocument(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        const box = page.locator('.sapMMessageBox:visible');
        for (const [service, message] of [['purchase-order', 'This Purchase Order was not found in SAP.'], ['sales-inquiry', 'Sales Inquiry 9999999 not found']]) {
            const part = `--b\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nHTTP/1.1 404 Not Found\r\n`
                + `Content-Type: application/json\r\nOData-Version: 4.0\r\n\r\n${JSON.stringify({ error: { code: '404', message } })}\r\n--b--\r\n`;
            await page.route(`**/odata/v4/${service}/$batch`, (route) => route.fulfill({
                status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=b', 'OData-Version': '4.0' }, body: part
            }));
        }
        const check = async (hash, expected) => {
            await openHash(session, hash);
            await box.first().waitFor({ timeout: 15000 });
            const text = (await box.allInnerTexts()).join(' | ');
            if (await box.count() !== 1 || !expected.test(text)) errors.push(`#/${hash}: message is "${text.replace(/\s+/g, ' ')}"`);
            const wrong = await page.getByText(/Release Completed \(Approved\)|^Complete$|^Open$|items service|service is currently/i).filter({ visible: true }).allInnerTexts();
            if (wrong.length) errors.push(`#/${hash}: the page also says ${JSON.stringify(wrong)}`);
        };
        await check('sd/sales-inquiries/9999999', /9999999 not found/);
        await box.locator('button:visible').first().click({ timeout: 5000 });
        await check('mm/purchase-orders/9999999999', /Purchase Order not found/);
        await box.locator('button:visible').first().click({ timeout: 5000 });
        await page.waitForFunction(() => !/9999999999/.test(window.location.hash), null, { timeout: 5000 })
            .catch(() => errors.push('the empty purchase order page stays open after the message'));
        return errors;
    } finally {
        await session.close();
    }
}

async function b20LogoReadable(baseUrl) {
    const session = await openSession({ baseUrl });
    try {
        const { page } = session;
        const errors = [];
        await openHash(session, 'dashboard');
        for (const theme of ['sap_horizon', 'sap_horizon_dark', 'sap_fiori_3', 'sap_fiori_3_dark']) {
            const field = await page.evaluate(async (name) => {
                const Theming = window.sap.ui.require('sap/ui/core/Theming');
                await new Promise((resolve) => {
                    const applied = () => { Theming.detachApplied(applied); resolve(); };
                    Theming.setTheme(name);
                    Theming.attachApplied(applied);
                });
                await new Promise((resolve) => setTimeout(resolve, 600)); // the field fades to its colour in 0.2 s
                return window.getComputedStyle(document.querySelector('.sapFShellBarHomeIcon')).backgroundColor;
            }, theme);
            if (field !== 'rgb(255, 255, 255)') errors.push(`${theme}: the field behind the black logo is ${field}`);
        }
        return errors;
    } finally {
        await session.close();
    }
}

// Parallel parts for the runner. The cases are dealt out in turn, so a new case needs no assignment.
const PARTS = 4;
const SHARDS = Array.from({ length: PARTS }, (_, part) => ({ name: `Negative UI paths, part ${part + 1}`, part }));

/** The cases of one part (0 to PARTS - 1); without a part, all cases. */
function negativeUiCases(baseUrl, part) {
    const cases = [{ name: 'B1 signed-out deep link redirects to login', run: () => b1SignedOut(baseUrl) }]
        .concat(CREATE_SCREENS.map((s) => ({ name: `B2 ${s.name}: empty double submit`, run: () => b2EmptySubmit(baseUrl, s) })))
        .concat(FAILING_LISTS.map((l) => ({ name: `B3 ${l.name}`, run: () => b3ListFailure(baseUrl, l) })))
        .concat(PM_TYPE_CASES.map((c) => ({ name: `B4 PM notification create, ${c.name}`, run: () => b4PmNotificationTypes(baseUrl, c) })))
        .concat([{ name: 'B5 Login preserves password whitespace', run: () => b5PasswordWhitespace(baseUrl) }])
        .concat([{ name: 'B6 Invoice columns at every window width', run: () => b6InvoiceColumns(baseUrl) }])
        .concat([{ name: 'B7 Chosen status and document kind reach the server', run: () => b7ChosenFilters(baseUrl) }])
        .concat([{ name: 'B8 Cancelled invoice and returns title', run: () => b8InvoiceStatusAndReturnsTitle(baseUrl) }])
        .concat([{ name: 'B9 Cancel on a create screen asks first', run: () => b9CancelAsks(baseUrl) }])
        .concat([{ name: 'B10 Purchase order release status, one format for dates and amounts', run: () => b10OneFormat(baseUrl) }])
        .concat([{ name: 'B11 Names beside the codes on display pages', run: () => b11NamesBesideCodes(baseUrl) }])
        .concat(CODE_NAME_FORMS.map((f) => ({ name: `B12 Names beside the codes: ${f.hash}`, run: () => b12NamesOnCreateForms(baseUrl, f) })))
        .concat([{ name: 'B13 Return takes over its reference; filter dialog of handling units', run: () => b13TakeOverAndFilterDialog(baseUrl) }])
        .concat([{ name: 'B14 A list search sends one request, not one per letter', run: () => b14OneRequestPerSearch(baseUrl) }])
        .concat([{ name: 'B15 The focus stays in the dashboard after a section change', run: () => b15FocusStaysInDashboard(baseUrl) }])
        .concat([{ name: 'B16 A prefilled type field does not open its list by itself', run: () => b16TypeListStaysClosed(baseUrl) }])
        .concat(LEAVE_FORMS.map((form) => ({ name: `B17 Back asks before input is lost: ${form.hash}`, run: () => b17BackAsksBeforeInputIsLost(baseUrl, form) })))
        .concat([{ name: 'B18 Tiles: all digits, no empty cell, whole subtitles', run: () => b18DashboardTiles(baseUrl) }])
        .concat([{ name: 'B19 A document that does not exist gives one clear message', run: () => b19MissingDocument(baseUrl) }])
        .concat([{ name: 'B20 The logo is readable in every theme', run: () => b20LogoReadable(baseUrl) }]);
    return part === undefined ? cases : cases.filter((_, i) => i % PARTS === part);
}

async function verifyNegativeUi(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const { part } = options;
    // Parts run at the same time: the label keeps their lines apart in the log.
    const label = part === undefined ? '' : `part ${part + 1}: `;
    console.log(`\n=== Negative UI paths ${label}(READ-ONLY, write guard on; B3 uses a mocked 500, not SAP) ===`);
    const cases = negativeUiCases(baseUrl, part);
    const errors = [];
    const details = [];
    for (const c of cases) {
        let errs;
        try {
            errs = await c.run();
        } catch (err) {
            errs = [`${err.name}: ${err.message.split('\n')[0]}`];
        }
        console.log(`  [${errs.length ? 'FAIL' : 'PASS'}] ${label}${c.name}`);
        errs.forEach((e) => console.log(`      - ${e}`));
        details.push({ case: c.name, status: errs.length ? 'FAIL' : 'PASS', errors: errs });
        errs.forEach((e) => errors.push(`${c.name}: ${e}`));
    }
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

if (require.main === module) {
    verifyNegativeUi().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyNegativeUi, negativeUiCases, SHARDS };
