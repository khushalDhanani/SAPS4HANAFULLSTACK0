'use strict';
/* global window */

/**
 * Tier C E2E: Create PM Maintenance Notification (#/dashboard/pm -> #/pm/maintenance-notifications/create).
 * Runs in write-guarded dry-run by default (action POST stubbed; never writes to SAP).
 */

const { openSession, openHash, closeBrowser, inspectScreen } = require('../support/screenCheck');
const { installWriteGuard } = require('../support/writeGuard');

async function roundTripMaintenanceNotification(baseUrl) {
    const session = await openSession({ baseUrl, user: 'khushal' });
    const errors = [];
    try {
        await installWriteGuard(session.page, [/\/odata\/v4\/notification\/createNotification$/]);

        // Stub only the createNotification POST in dry-run (registered after writeGuard so Playwright matches it first)
        await session.page.route('**/odata/v4/notification/createNotification', async (route) => {
            if (route.request().method() === 'POST') {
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

        // 1. Open #/dashboard/pm and navigate via #tileCreateMaintNotif
        await openHash(session, 'dashboard/pm');
        await session.page.click('[id$="--tileCreateMaintNotif"]');
        await session.settle();

        const hash = await session.page.evaluate(() => window.location.hash);
        if (!hash.includes('pm/maintenance-notifications/create')) {
            errors.push(`Expected navigation to #/pm/maintenance-notifications/create, got "${hash}"`);
        }

        // 2. Empty submit shows client validation error without calling backend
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

        // 3. Fill form (including mandatory Plant + Equipment; press Tab to commit UI5 two-way bindings) and submit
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

        const successOkBtn = session.page.locator('.sapMMessageBox .sapMBtn:has-text("OK"), .sapMDialog .sapMBtn:has-text("Close")').first();
        if (await successOkBtn.isVisible().catch(() => false)) {
            await successOkBtn.click();
            await session.settle();
        }

        const successText = await session.page.locator('[id$="--pmCreateNotifSuccessStrip"]').innerText().catch(() => '');
        const postErrText = await session.page.locator('[id$="--pmCreateNotifErrorStrip"]').innerText().catch(() => '');
        if (!successText.includes('DRYRUN-NOTIF-1')) {
            errors.push(`Expected confirmation "DRYRUN-NOTIF-1" on screen, got success="${successText}", error="${postErrText}"`);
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
