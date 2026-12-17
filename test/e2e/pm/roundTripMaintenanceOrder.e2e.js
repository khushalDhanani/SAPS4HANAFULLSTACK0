'use strict';

/**
 * Tier C E2E: PM Maintenance Orders List + Create + Detail Object Page
 * (#/pm/maintenance-orders -> #/pm/maintenance-orders/create -> #/pm/maintenance-orders/4000000000).
 * Runs in write-guarded dry-run by default (never writes to SAP).
 */

const { openSession, openHash, closeBrowser, inspectScreen } = require('../support/screenCheck');
const { installWriteGuard } = require('../support/writeGuard');

async function roundTripMaintenanceOrder({ baseUrl }) {
    const session = await openSession({ baseUrl, user: 'khushal' });
    const errors = [];
    try {
        await installWriteGuard(session.page, [
            /\/odata\/v4\/maintenance-order\/createOrder$/,
            /\/odata\/v4\/maintenance-order\/addOperation$/,
            /\/odata\/v4\/maintenance-order\/addComponent$/
        ]);

        await session.page.route('**/odata/v4/maintenance-order/list*', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    totalCount: 1,
                    items: [{
                        maintenanceOrder: '4000000000',
                        maintenanceOrderType: 'ZBDN',
                        maintenanceOrderDesc: 'Test Break down process 220 server',
                        maintenancePlanningPlant: '1120',
                        maintenancePlant: '1120',
                        plantName: 'Genesis',
                        mainWorkCenter: 'MECH',
                        maintPriority: '2',
                        systemStatusText: 'TECO'
                    }]
                })
            });
        });

        await session.page.route('**/odata/v4/maintenance-order/getMetrics*', async (route) => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ totalCount: 1 }) });
        });

        await session.page.route('**/odata/v4/maintenance-order/getValueHelps*', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    orderTypes: [{ code: 'ZBDN', name: 'Breakdown' }, { code: 'ZCAL', name: 'Calibration' }],
                    priorities: [{ code: '2', name: 'High' }]
                })
            });
        });

        await session.page.route('**/odata/v4/maintenance-order/createOrder', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    maintenanceOrder: 'DRYRUN-MO-1',
                    maintenanceOrderType: 'ZBDN',
                    maintenanceOrderDesc: 'Dry-run test order'
                })
            });
        });

        await session.page.route('**/odata/v4/maintenance-order/getDetail*', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    maintenanceOrder: '4000000000',
                    maintenanceOrderType: 'ZBDN',
                    maintenanceOrderTypeName: 'Breakdown',
                    maintenanceOrderDesc: 'Test Break down process 220 server',
                    maintenancePlanningPlant: '1120',
                    maintenancePlant: '1120',
                    plantName: 'Genesis',
                    mainWorkCenter: 'MECH',
                    maintPriority: '2',
                    systemStatusText: 'TECO',
                    operations: [{ operation: '0010', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'Inspect pump' }],
                    components: [{ operation: '0010', component: '0010', product: '7000000001', description: 'Bearing', requiredQuantity: '1 NOS', plant: '1120', storageLocation: 'HS01' }],
                    partners: []
                })
            });
        });

        await openHash(session, 'pm/maintenance-orders/create');
        await session.page.waitForSelector('[id$="--inpMaintOrderType"] input', { timeout: 15000 });
        await session.page.locator('[id$="--inpMaintOrderType"] input').fill('ZBDN');
        await session.page.locator('[id$="--inpMaintOrderDesc"] input').fill('Dry-run test order');
        await session.page.locator('[id$="--inpMaintOrderPlanPlant"] input').fill('1120');
        await session.page.locator('[id$="--inpMaintOrderWorkCenter"] input').fill('MECH');
        await session.page.click('[id$="--btnMaintOrderSubmit"]');
        await session.page.waitForSelector('[id$="--pmCreateOrderSuccessStrip"]', { timeout: 10000 });

        await openHash(session, 'pm/maintenance-orders/4000000000');
        await session.page.waitForSelector('[id$="--pmOrderOperationsSection"]', { timeout: 15000 });
        await session.page.waitForSelector('[id$="--pmOrderComponentsSection"]', { timeout: 15000 });

        const screenIssues = await inspectScreen(session.page, {});
        if (Array.isArray(screenIssues)) errors.push(...screenIssues);
        else if (screenIssues && Array.isArray(screenIssues.errors)) errors.push(...screenIssues.errors);

        return { status: errors.length ? 'FAIL' : 'PASS', mode: 'dry-run', errors };
    } finally {
        await closeBrowser(session);
    }
}

module.exports = { roundTripMaintenanceOrder };
