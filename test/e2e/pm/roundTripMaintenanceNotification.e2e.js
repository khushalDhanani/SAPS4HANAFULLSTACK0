'use strict';
/* global window */

/**
 * Tier C E2E: PM Maintenance Notifications List + Create flow
 * (#/dashboard/pm -> #/pm/maintenance-notifications -> #/pm/maintenance-notifications/create -> redirect back to list).
 * Runs in write-guarded dry-run by default (action POST and list GET stubbed; never writes to SAP).
 */

const { openSession, openHash, closeBrowser, inspectScreen } = require('../support/screenCheck');
const { installWriteGuard } = require('../support/writeGuard');

async function roundTripMaintenanceNotification(baseUrl) {
    const session = await openSession({ baseUrl, user: 'khushal' });
    const errors = [];
    let created = false;
    try {
        await installWriteGuard(session.page, [/\/odata\/v4\/notification\/createNotification$/]);

        // Stub list GET and createNotification POST in dry-run so we prove list -> create -> redirect -> new record at top
        await session.page.route('**/odata/v4/notification/list*', async (route) => {
            const items = [];
            if (created) {
                items.push({
                    notificationNumber: 'DRYRUN-NOTIF-1',
                    notificationType: 'M1',
                    description: 'Pump motor vibration test',
                    technicalObjectDisplay: '10000000',
                    technicalObjectDesc: 'Pump',
                    plant: '1120',
                    priority: '2',
                    priorityText: '2-High',
                    status: '1',
                    statusText: 'Outstanding',
                    createdDate: '2026-12-03',
                    createdTime: '15:20:00',
                    createdBy: 'SAPAETHER',
                    reportedBy: 'KHUSHAL'
                });
            }
            items.push({
                notificationNumber: '10049728',
                notificationType: 'M1',
                description: 'Existing notification',
                technicalObjectDisplay: '10000002',
                technicalObjectDesc: 'Reactor',
                plant: '1120',
                priority: '1',
                priorityText: '1-Very high',
                status: '1',
                statusText: 'Outstanding',
                createdDate: '2026-12-03',
                createdTime: '12:40:00',
                createdBy: 'SAPAETHER',
                reportedBy: 'KHUSHAL'
            });
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ totalCount: items.length, items })
            });
        });

        await session.page.route('**/odata/v4/notification/getValueHelps*', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    notificationTypes: [
                        { code: 'M1', name: 'Maintenance Request', priorityType: 'PM', orderType: 'PM01', catalogProfile: '000000001' },
                        { code: 'M2', name: 'Malfunction Report', priorityType: 'PM', orderType: 'PM02', catalogProfile: '000000001' }
                    ],
                    priorities: [
                        { code: '1', name: '1-Very high', priorityType: 'PM', startOffset: 0, startUnit: 'D', endOffset: 1, endUnit: 'D', responseSummary: 'Required Start: +0d, Required End: +1d' },
                        { code: '2', name: '2-High', priorityType: 'PM', startOffset: 0, startUnit: 'D', endOffset: 4, endUnit: 'D', responseSummary: 'Required Start: +0d, Required End: +4d' }
                    ]
                })
            });
        });

        await session.page.route('**/odata/v4/notification/createNotification', async (route) => {
            if (route.request().method() === 'POST') {
                created = true;
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        success: true,
                        notificationNumber: 'DRYRUN-NOTIF-1',
                        notificationType: 'M1',
                        status: 'CREATED',
                        requestId: 'dryrun-req-1',
                        message: 'Notification DRYRUN-NOTIF-1 created (dry-run stub)',
                        sapMessages: []
                    })
                });
                return;
            }
            await route.continue();
        });

        // 1. Open #/dashboard/pm and click #tileMaintNotifs -> lands on list page
        await openHash(session, 'dashboard/pm');
        await session.page.click('[id$="--tileMaintNotifs"]');
        await session.settle();

        let hash = await session.page.evaluate(() => window.location.hash);
        if (!hash.includes('pm/maintenance-notifications') || hash.includes('/create')) {
            errors.push(`Expected navigation to #/pm/maintenance-notifications, got "${hash}"`);
        }

        // 2. Click top-right Create Notification button -> lands on create page
        await session.page.click('[id$="--btnMaintNotifsCreate"]');
        await session.settle();
        hash = await session.page.evaluate(() => window.location.hash);
        if (!hash.includes('pm/maintenance-notifications/create')) {
            errors.push(`Expected navigation to #/pm/maintenance-notifications/create, got "${hash}"`);
        }

        // 3. Empty submit shows client validation error without calling backend
        await session.page.click('[id$="--btnMaintNotifSubmit"]');
        await session.settle();
        const errStripText = await session.page.locator('[id$="--pmCreateNotifErrorStrip"]').innerText().catch(() => '');
        if (!errStripText.includes('Description is required')) {
            errors.push(`Expected validation error strip "Description is required", got "${errStripText}"`);
        }
        const okBtn = session.page.locator('.sapMMessageBox .sapMBtn:has-text("OK"), .sapMDialog .sapMBtn:has-text("Close")').first();
        if (await okBtn.isVisible().catch(() => false)) {
            await okBtn.click();
            await session.settle();
        }

        // 4. Fill form and submit -> redirects to list with DRYRUN-NOTIF-1 at the top
        const descInput = session.page.locator('[id$="--inpMaintNotifDesc"] input');
        await descInput.fill('Pump motor vibration test');
        await descInput.press('Tab');
        const plantInput = session.page.locator('[id$="--inpMaintNotifPlant"] input');
        await plantInput.fill('1120');
        await plantInput.press('Tab');
        const equipInput = session.page.locator('[id$="--inpMaintNotifEquip"] input');
        await equipInput.fill('10000000');
        await equipInput.press('Tab');
        const repInput = session.page.locator('[id$="--inpMaintNotifReportedBy"] input');
        await repInput.fill('KHUSHAL');
        await repInput.press('Tab');
        await session.settle();

        await session.page.click('[id$="--btnMaintNotifSubmit"]');
        await session.settle();

        hash = await session.page.evaluate(() => window.location.hash);
        if (!hash.endsWith('pm/maintenance-notifications')) {
            errors.push(`Expected redirect to #/pm/maintenance-notifications, got "${hash}"`);
        }

        const firstRowText = await session.page.locator('[id$="--pmMaintNotifsTable"] tbody tr').first().innerText().catch(() => '');
        if (!firstRowText.includes('DRYRUN-NOTIF-1')) {
            errors.push(`Expected new record DRYRUN-NOTIF-1 at top of list, got "${firstRowText}"`);
        }

        const screenIssues = await inspectScreen(session.page, {});
        if (Array.isArray(screenIssues)) errors.push(...screenIssues);
        else if (screenIssues && Array.isArray(screenIssues.errors)) errors.push(...screenIssues.errors);

        return { status: errors.length ? 'FAIL' : 'PASS', mode: 'dry-run', errors };
    } finally {
        await closeBrowser(session);
    }
}

module.exports = { roundTripMaintenanceNotification };
