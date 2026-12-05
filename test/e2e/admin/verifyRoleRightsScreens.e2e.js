'use strict';

/**
 * SAP-free browser E2E for Admin Roles & Rights workspace (#/admin/role-rights).
 * Verifies Admin access, 7 tab panels, read-only OData loads, client-side form validation,
 * and route-guard refusal for non-Admin users without triggering any SAP or DB writes.
 */

const { openSession, openHash, inspectScreen } = require('../support/screenCheck');

async function verifyRoleRightsScreens(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    const errors = [];
    const details = [];
    const record = (name, problems) => {
        details.push({ step: name, status: problems.length ? 'FAIL' : 'PASS', errors: problems });
        problems.forEach((p) => errors.push(`${name}: ${p}`));
        console.log(`  [${problems.length ? 'FAIL' : 'PASS'}] ${name}`);
        problems.forEach((p) => console.log(`      - ${p}`));
    };

    const viewerSession = await openSession({ baseUrl, user: 'test-viewer-1120' });
    const viewerAuthRequests = [];
    viewerSession.page.on('request', (req) => {
        if (req.url().includes('/odata/v4/authorization')) viewerAuthRequests.push(req.url());
    });
    try {
        await openHash(viewerSession, 'admin/role-rights');
        const screen = await inspectScreen(viewerSession.page);
        const probs = [];
        if (screen.route !== 'dashboard') probs.push(`expected viewer redirect to dashboard, got ${screen.route}`);
        if (viewerAuthRequests.length) probs.push(`non-Admin sent ${viewerAuthRequests.length} request(s) to /odata/v4/authorization`);
        record('Non-Admin is refused from #/admin/role-rights without querying AuthorizationService', probs);
    } catch (err) {
        record('Non-Admin guard on #/admin/role-rights', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await viewerSession.close();
    }

    const adminSession = await openSession({ baseUrl, user: 'khushal' });
    try {
        await openHash(adminSession, 'dashboard');
        const menuProblems = [];
        await adminSession.page.click('[id$="--sideNavAdministration"]');
        const navItem = adminSession.page.locator('.sapMPopover').getByText('Roles & Rights', { exact: true });
        await navItem.waitFor({ timeout: 10000 });
        await navItem.click();
        await adminSession.settle();

        const screen = await inspectScreen(adminSession.page);
        if (screen.route !== 'roleRights') menuProblems.push(`expected route roleRights, got ${screen.route}`);
        record('Admin opens Roles & Rights from Administration sidebar', menuProblems);

        const matrixProblems = [];
        const rowCount = await adminSession.page.locator('[id$="--tblRoleMatrix"] tbody tr.sapMListTblRow').count();
        if (rowCount < 10) matrixProblems.push(`expected >=10 roles in matrix, found ${rowCount}`);
        record('Role & Right Matrix loads seeded catalogue', matrixProblems);

        const tabs = [
            { id: 'tabRoleRightsUsers', checkSelector: '[id$="--btnLookupPrincipal"]' },
            { id: 'tabRoleRightsRoles', checkSelector: '[id$="--btnSaveRole"]' },
            { id: 'tabRoleRightsRights', checkSelector: '[id$="--btnSaveRight"]' },
            { id: 'tabRoleRightsScopes', checkSelector: '[id$="--btnSetRoleScope"]' },
            { id: 'tabRoleRightsAudit', checkSelector: '[id$="--tblAuthorizationAudit"]' },
            { id: 'tabRoleRightsPolicies', checkSelector: '[id$="--btnSavePolicyMode"]' },
            { id: 'tabRoleRightsMatrix', checkSelector: '[id$="--tblRoleMatrix"]' }
        ];
        const tabProblems = [];
        for (const t of tabs) {
            await adminSession.page.click(`[id$="--${t.id}"]`);
            await adminSession.page.locator(t.checkSelector).waitFor({ timeout: 10000 });
        }
        record('All 7 Roles & Rights tabs render cleanly', tabProblems);

        const validationProblems = [];
        await adminSession.page.click('[id$="--tabRoleRightsUsers"]');
        await adminSession.page.locator('[id$="--tblAllUserRoles"]').waitFor({ timeout: 10000 });
        await adminSession.page.click('[id$="--btnLookupPrincipal"]');
        await adminSession.settle();
        const noticeVisible = await adminSession.page.locator('[id$="--roleRightsNoticeStrip"]').isVisible();
        if (!noticeVisible) validationProblems.push('expected validation notice for empty principal lookup');

        await adminSession.page.fill('[id$="--inputPrincipalId"] input', 'uuid-e2e-readonly');
        await adminSession.page.click('[id$="--btnLookupPrincipal"]');
        await adminSession.settle();
        const noticeAfterValid = await adminSession.page.locator('[id$="--roleRightsNoticeStrip"]').isVisible();
        if (noticeAfterValid) validationProblems.push('validation notice stayed visible after valid principal lookup');

        if (adminSession.blocked.length) validationProblems.push(`write guard blocked ${adminSession.blocked.length} request(s)`);
        if (adminSession.consoleErrors.length) validationProblems.push(`console errors: ${adminSession.consoleErrors.join('; ')}`);
        if (adminSession.networkErrors.length) validationProblems.push(`network errors: ${adminSession.networkErrors.join('; ')}`);
        record('Empty lookup fails closed and valid principal lookup succeeds cleanly', validationProblems);
    } catch (err) {
        record('Admin Roles & Rights workspace', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await adminSession.close();
    }

    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

if (require.main === module) {
    verifyRoleRightsScreens().then((result) => process.exit(result.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyRoleRightsScreens };
