'use strict';
/* global window */

/**
 * Role matrix E2E against a private CAP server that cannot reach SAP (support/isolatedServer.js), so no request can
 * write to SAP. Audit 2026-12-04 (H1, H3, M-items): least privilege per module, backend always enforces, UI disables.
 *
 * API (direct calls, Basic auth mock users of test/testUsers.js):
 *   every application write action x every role user. A user without one of the action's roles must get 403 from the
 *   role check; a user with one must pass it (any answer except 401 and the role check's 403 — the call then fails at
 *   validation, plant scope or the dead S/4 endpoint). Viewer must also pass the read functions of every module.
 * UI (Playwright): for each role user, each module's blocked write button is disabled with its message and each
 * allowed one is enabled. A page the user may not open (srv/auth/permissions.json "routes", audit step 5) sends the
 * user back to the dashboard before the page sends any request to its service; the side navigation shows only the
 * sections the user may open, the dashboard hides tiles of closed pages and disables closed create entries, and
 * a user without a dashboard role gets the informational no-permission notice (the UI makes no metrics call; CAP would refuse it).
 */

const { basicAuth } = require('../support/basicAuth');
const { startIsolatedServer, assertSapUnreachable } = require('../support/isolatedServer');
const { writeActions } = require('./verifyWriteAuthorization.e2e');
const { USERS } = require('../../testUsers');
const { openSession, openHash } = require('../support/screenCheck');
const { routeAccess } = require('../../../srv/auth/permissions');
const DASHBOARD_ROLES = require('../../../srv/auth/permissions.json').services.DashboardService.read;

const ROUTE_ROLES = Object.fromEntries(routeAccess().map((r) => [r.route, r.roles]));
const mayOpen = (user, route) => ROUTE_ROLES[route].length === 0 ||
    USERS[user].roles.some((r) => ROUTE_ROLES[route].includes(r));

const ROLE_USERS = ['test-admin', 'test-security-admin', 'test-security-auditor', 'test-business-admin', 'test-viewer-1120', 'test-purchasing', 'test-sales-rep', 'test-sales-nobilling', 'test-sales-mgr', 'test-clerk-1120', 'test-wh-mgr', 'test-maint', 'test-maint-viewer', 'test-maint-approver', 'test-logs-reader'];

// Reads every module must allow for a Viewer (role check passed = not 401/403).
const VIEWER_READS = [
    '/odata/v4/dashboard/getDashboardMetrics()',
    '/odata/v4/sales-order/getSalesOrderMetrics()',
    '/odata/v4/customer-return/getReturnReasons()',
    '/odata/v4/outbound-delivery/getPlantContext()',
    '/odata/v4/handling-unit/valueHelp(kind=\'plant\')',
    '/odata/v4/packing-instruction/list(externalName=\'X\')',
    '/odata/v4/maintenance-order/getMetrics()',
    '/odata/v4/notification/getValueHelps()'
];

// UI: route, the write control (id suffix) and the UI action it is bound to.
// route: the UI5 route of the hash; service: the path its page reads, which must see no request when the page is refused.
const UI_CHECKS = [
    { hash: 'mm/purchase-orders', route: 'purchaseOrders', control: 'btnCreatePO', action: 'PurchasingManager' },
    { hash: 'sd/sales-orders', route: 'salesOrders', control: 'btnCreateOrder', action: 'Sales' },
    { hash: 'sd/sales-inquiries', route: 'salesInquiries', control: 'btnCreateInquiry', action: 'Sales' },
    { hash: 'sd/returns', route: 'customerReturns', control: 'btnCreateReturn', action: 'Sales' },
    // Enabled only once an invoice is selected, so only the blocked state is checked (audit 2026-12-04, step 1).
    { hash: 'sd/invoices', route: 'customerInvoices', control: 'btnToolbarRelease', action: 'SalesManager', blockedOnly: true },
    { hash: 'sd/invoices', route: 'customerInvoices', control: 'btnToolbarCancel', action: 'SalesManager', blockedOnly: true },
    { hash: 'le/orders-due', route: 'ordersDueForDelivery', control: 'btnCreateDeliveryNoRef', action: 'Delivery' },
    { hash: 'le/orders-due', route: 'ordersDueForDelivery', control: 'btnCreateBillingDocument', action: 'Billing', blockedOnly: true },
    { hash: 'wm/handling-unit', route: 'wmHandlingUnits', control: 'huCreateBtn', action: 'Warehouse' },
    { hash: 'wm/packing-instruction', route: 'wmPackingInstructions', control: 'piCreateBtn', action: 'Warehouse' },
    { hash: 'wm/quarantine-labels', route: 'wmQuarantineLabels', service: '/odata/v4/quarantine-label', control: 'qlPreview', action: 'Warehouse', strip: 'qlNoPermStrip' },
    { hash: 'wm/mib-label', route: 'wmMibLabel', service: '/odata/v4/mib-label' },
    { hash: 'pm/maintenance-notifications', route: 'maintenanceNotifications', control: 'btnMaintNotifsCreate', action: 'Maintenance', strip: 'pmMaintNotifsNoPermStrip' },
    { hash: 'mm/purchase-orders/create', route: 'createPurchaseOrder', service: '/odata/v4/purchase-order', control: 'btnSave', action: 'PurchasingManager', strip: 'poCreateNoPermStrip' },
    { hash: 'sd/sales-orders/create', route: 'createSalesOrder', service: '/odata/v4/sales-order' }
];
// Dashboard (audit step 5): side navigation per section, tiles of read pages, create entries.
const NAV_SECTIONS = { sideNavMM: 'mm', sideNavSD: 'sd', sideNavLE: 'le', sideNavEWM: 'ewm', sideNavPM: 'pm' };
const DASHBOARD_TILES = { tileQuarantineLabels: 'wmQuarantineLabels', tileMibLabel: 'wmMibLabel', tileMMActivePOs: 'purchaseOrders', tileMaintNotifs: 'maintenanceNotifications' };
const DASHBOARD_CREATE = { btnMMCreatePO: 'createPurchaseOrder', tileSDCreateOrder: 'createSalesOrder', tileSDCreateInquiry: 'createSalesInquiry' };
const UI_ROLES = {
    PurchasingManager: ['PurchasingManager'],
    Sales: ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager'],
    SalesManager: ['SalesManager'],
    Billing: ['SalesRepresentative', 'SalesManager'],
    Delivery: ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager'],
    Warehouse: ['WarehouseClerk', 'WarehouseManager'],
    Maintenance: ['MaintenanceUser']
};
const UI_USERS = ['test-admin', 'test-security-admin', 'test-security-auditor', 'test-business-admin', 'test-viewer-1120', 'test-purchasing', 'test-sales-rep', 'test-sales-nobilling', 'test-clerk-1120', 'test-maint', 'test-maint-viewer', 'test-maint-approver', 'test-logs-reader'];

const rolesOf = (user) => USERS[user].roles;

async function call(server, user, method, urlPath, body) {
    const headers = { Authorization: basicAuth(user) };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${server.baseUrl}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, message: (text.match(/"message":"([^"]*)"/) || [])[1] || '' };
}

// CAP's own @requires refusal; a plant or validation 403 from a handler carries its own message.
const isRoleRefusal = (r) => r.status === 403 && /^(Forbidden|)$|is lacking required roles/.test(r.message);

async function verifyRoleMatrix(options = {}) {
    console.log('\n=== Role matrix: API per role (isolated CAP server, no SAP reachable) and UI ===');
    const server = await startIsolatedServer();
    const errors = [];
    const details = [];
    const record = (name, errs, extra = {}) => {
        console.log(`  [${errs.length ? 'FAIL' : 'PASS'}] ${name}`);
        errs.slice(0, 20).forEach((e) => console.log(`      - ${e}`));
        details.push({ case: name, status: errs.length ? 'FAIL' : 'PASS', errors: errs, ...extra });
        errs.forEach((e) => errors.push(`${name}: ${e}`));
    };
    try {
        const sap = await assertSapUnreachable(server);
        console.log(`  SAP unreachable (SAP-backed read answered HTTP ${sap.status})`);

        if (options.api !== false) {
            const actions = (await writeActions()).filter((a) => a.roles.length && !a.roles.includes('Viewer') && !a.roles.includes('authenticated-user'));
            for (const user of ROLE_USERS) {
                const errs = [];
                let allowed = 0;
                let refused = 0;
                for (const a of actions) {
                    const expectAllowed = rolesOf(user).some((r) => a.roles.includes(r));
                    const r = await call(server, user, 'POST', a.path, {});
                    if (expectAllowed) {
                        allowed++;
                        if (r.status === 401 || isRoleRefusal(r)) errs.push(`${a.id}: HTTP ${r.status} ${r.message} (role ${a.roles.join('/')} should pass the role check)`);
                    } else {
                        refused++;
                        if (!isRoleRefusal(r)) errs.push(`${a.id}: HTTP ${r.status} ${r.message} (expected the role check's 403)`);
                    }
                }
                record(`API ${user} [${rolesOf(user).join(', ')}]: ${allowed} write actions pass the role check, ${refused} refused with 403`, errs, { user, allowed, refused });
            }

            const readErrs = [];
            for (const user of ['test-viewer-1120', 'test-maint']) {
                for (const url of VIEWER_READS) {
                    const r = await call(server, user, 'GET', url);
                    if (r.status === 401 || isRoleRefusal(r)) readErrs.push(`${user} GET ${url}: HTTP ${r.status} ${r.message}`);
                }
            }
            record(`API reads: Viewer passes the role check on ${VIEWER_READS.length} module reads`, readErrs);

            // MaintenanceViewer (PM display only, PM access fix 1): PM and dashboard reads pass, other modules are refused.
            const pmViewerErrs = [];
            for (const url of ['/odata/v4/maintenance-order/getMetrics()', '/odata/v4/notification/getValueHelps()', '/odata/v4/dashboard/getDashboardMetrics()']) {
                const r = await call(server, 'test-maint-viewer', 'GET', url);
                if (r.status === 401 || isRoleRefusal(r)) pmViewerErrs.push(`GET ${url}: HTTP ${r.status} ${r.message} (should pass the role check)`);
            }
            for (const url of ['/odata/v4/sales-order/getSalesOrderMetrics()', '/odata/v4/customer-return/getReturnReasons()', '/odata/v4/handling-unit/valueHelp(kind=\'plant\')']) {
                const r = await call(server, 'test-maint-viewer', 'GET', url);
                if (!isRoleRefusal(r)) pmViewerErrs.push(`GET ${url}: HTTP ${r.status} ${r.message} (expected the role check's 403)`);
            }
            record('API MaintenanceViewer reads PM and the dashboard, and no other module', pmViewerErrs);

            const logsOnly = await call(server, 'test-logs-reader', 'POST', '/odata/v4/purchase-order/createPurchaseOrder', {});
            const logsMetrics = await call(server, 'test-logs-reader', 'GET', '/odata/v4/dashboard/getDashboardMetrics()');
            const logsSalesMetrics = await call(server, 'test-logs-reader', 'GET', '/odata/v4/sales-order/getSalesOrderMetrics()');
            record('API SapLogsReader-only user cannot read or write business modules',
                isRoleRefusal(logsOnly) && isRoleRefusal(logsMetrics) && isRoleRefusal(logsSalesMetrics)
                    ? [] : [`purchase-order write HTTP ${logsOnly.status}; dashboard metrics HTTP ${logsMetrics.status}; sales metrics HTTP ${logsSalesMetrics.status}`]);
        }

        if (!options.apiOnly) {
            for (const user of options.uiUsers || UI_USERS) {
                const session = await openSession({ baseUrl: server.baseUrl, user });
                const errs = [];
                const requests = [];
                session.page.on('request', (req) => requests.push(req.url()));
                try {
                    for (const c of UI_CHECKS) {
                        if (!mayOpen(user, c.route)) {
                            requests.length = 0;
                            await openHash(session, c.hash);
                            const hash = await session.page.evaluate(() => window.location.hash);
                            if (!/^#\/?dashboard/.test(hash)) errs.push(`${c.hash}: page not refused (hash ${hash})`);
                            // The dashboard the user lands on reads its own figures from dashboard/getDashboardMetrics().
                            const sent = requests.filter((u) => c.service && u.includes(c.service) && !u.includes('/getDashboardMetrics()'));
                            const created = c.control && await session.page.evaluate((id) => {
                                const Element = window.sap.ui.require('sap/ui/core/Element');
                                return Element.registry.filter((e) => e.getId().endsWith(`--${id}`)).length > 0;
                            }, c.control);
                            if (created) errs.push(`${c.hash}: the refused page was created (control ${c.control} exists)`);
                            if (sent.length) errs.push(`${c.hash}: refused page still sent ${sent.length} request(s) to ${c.service}: ${sent.join(", ")}`);
                            continue;
                        }
                        if (!c.control) continue;
                        await openHash(session, c.hash);
                        const state = await session.page.evaluate(([control, strip]) => {
                            const Element = window.sap.ui.require('sap/ui/core/Element');
                            const find = (id) => Element.registry.filter((e) => e.getId().endsWith(`--${id}`))[0];
                            const btn = find(control);
                            const s = strip ? find(strip) : null;
                            return {
                                found: !!btn,
                                enabled: btn ? btn.getEnabled() : null,
                                tooltip: btn && btn.getTooltip ? String(btn.getTooltip() || '') : '',
                                strip: s ? s.getVisible() : null
                            };
                        }, [c.control, c.strip || '']);
                        const may = rolesOf(user).includes('Admin') || rolesOf(user).some((r) => UI_ROLES[c.action].includes(r));
                        if (!state.found) { errs.push(`${c.hash}: control ${c.control} not found`); continue; }
                        if (!may && state.enabled) errs.push(`${c.hash}: ${c.control} enabled for a user without the role`);
                        if (!may && !/ask your administrator/i.test(state.tooltip) && c.control !== 'btnMaintNotifsCreate') errs.push(`${c.hash}: ${c.control} shows no permission message ("${state.tooltip}")`);
                        if (c.strip && state.strip !== !may) errs.push(`${c.hash}: banner ${c.strip} visible=${state.strip}, expected ${!may}`);
                        // An allowed button may still be disabled by its own state (e.g. busy, form not filled): only check the role part.
                        if (may && c.strip && state.strip) errs.push(`${c.hash}: permission banner shown to a user with the role`);
                        if (may && !c.strip && !c.blockedOnly && !state.enabled) errs.push(`${c.hash}: ${c.control} disabled for a user with the role`);
                    }
                    requests.length = 0;
                    await openHash(session, 'dashboard');
                    const dash = await session.page.evaluate(([nav, tiles, create]) => {
                        const Element = window.sap.ui.require('sap/ui/core/Element');
                        const find = (id) => Element.registry.filter((e) => e.getId().endsWith(`--${id}`))[0];
                        const out = {};
                        [...Object.keys(nav), ...Object.keys(tiles)].forEach((id) => { const e = find(id); out[id] = e ? e.getVisible() : null; });
                        Object.keys(create).forEach((id) => {
                            const e = find(id);
                            out[id] = e ? (e.getEnabled ? e.getEnabled() : e.getState() !== 'Disabled') : null;
                        });
                        const logs = find('sideNavSapLogs');
                        const admin = find('sideNavAdministration');
                        const roleRights = find('sideNavRoleRights');
                        out.sapLogsNav = !!(logs && admin && admin.getVisible() && logs.getVisible());
                        out.roleRightsNav = !!(roleRights && admin && admin.getVisible() && roleRights.getVisible());
                        const metricsNotice = find('dashboardMetricsError');
                        out.metricsNotice = metricsNotice ? {
                            visible: metricsNotice.getVisible(),
                            type: metricsNotice.getType(),
                            text: metricsNotice.getText()
                        } : null;
                        return out;
                    }, [NAV_SECTIONS, DASHBOARD_TILES, DASHBOARD_CREATE]);
                    for (const [id, section] of Object.entries(NAV_SECTIONS)) {
                        const expected = Object.keys(ROUTE_ROLES).some((r) => routeAccess().find((e) => e.route === r).section === section && mayOpen(user, r));
                        if (dash[id] !== expected) errs.push(`navigation ${id}: visible=${dash[id]}, expected ${expected}`);
                    }
                    for (const [id, route] of Object.entries({ ...DASHBOARD_TILES, ...DASHBOARD_CREATE })) {
                        if (dash[id] !== mayOpen(user, route)) errs.push(`dashboard ${id}: ${id in DASHBOARD_TILES ? 'visible' : 'enabled'}=${dash[id]}, expected ${mayOpen(user, route)}`);
                    }
                    const logsExpected = rolesOf(user).some((r) => ['Admin', 'SapLogsReader'].includes(r));
                    if (dash.sapLogsNav !== logsExpected) errs.push(`navigation SAP Logs: visible=${dash.sapLogsNav}, expected ${logsExpected}`);
                    const roleRightsExpected = mayOpen(user, 'roleRights');
                    if (dash.roleRightsNav !== roleRightsExpected) errs.push(`navigation Roles & Rights: visible=${dash.roleRightsNav}, expected ${roleRightsExpected}`);
                    if (!rolesOf(user).some((r) => DASHBOARD_ROLES.includes(r))) {
                        if (!dash.metricsNotice || !dash.metricsNotice.visible || dash.metricsNotice.type !== 'Information' ||
                            !/role does not allow access/i.test(dash.metricsNotice.text)) {
                            errs.push(`dashboard metrics notice is not informational for the restricted role: ${JSON.stringify(dash.metricsNotice)}`);
                        }
                    }
                } finally {
                    await session.close();
                }
                record(`UI ${user} [${rolesOf(user).join(', ')}]: pages, write buttons on ${UI_CHECKS.length} screens, navigation and dashboard follow the role`, errs, { user });
            }
        }
    } finally {
        await server.stop();
    }
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

if (require.main === module) {
    verifyRoleMatrix({ apiOnly: process.argv.includes('--api-only') }).then((r) => {
        require('../support/screenCheck').closeBrowser().finally(() => process.exit(r.status === 'PASS' ? 0 : 1));
    });
}

// CI shards: the UI half walks every user through every screen and took 170 s alone, so it runs in parallel slices.
// The first shard also runs the API checks; together the shards cover exactly the full matrix.
const SLICE = 4;
const SHARDS = Array.from({ length: Math.ceil(UI_USERS.length / SLICE) }, (_, i) => ({
    name: `Role matrix per module role, ${i === 0 ? 'API and ' : ''}UI part ${i + 1} (isolated server)`,
    api: i === 0,
    uiUsers: UI_USERS.slice(i * SLICE, (i + 1) * SLICE)
}));

module.exports = { verifyRoleMatrix, UI_USERS, SHARDS };
