'use strict';

/**
 * SAP-free browser E2E for Roles & Rights workspace (#/admin/role-rights).
 * Verifies SecurityAdmin full access, SecurityAuditor read-only inspection + 403 write block,
 * Admin (business Admin) UI refusal + 403 API separation, Viewer refusal, 7 tab panels,
 * read-only OData loads, and client-side form validation without triggering any SAP or DB writes.
 */

const { basicAuth } = require('../support/basicAuth');
const { openSession, openHash, inspectScreen } = require('../support/screenCheck');

async function callAuthApi(baseUrl, user, method, path, body) {
    const headers = { Authorization: basicAuth(user) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    return { status: res.status };
}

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
        if (viewerAuthRequests.length) probs.push(`Viewer sent ${viewerAuthRequests.length} request(s) to /odata/v4/authorization`);
        record('Viewer is refused from #/admin/role-rights without querying AuthorizationService', probs);
    } catch (err) {
        record('Viewer guard on #/admin/role-rights', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await viewerSession.close();
    }

    // Separation of duties: business Admin cannot see, open, read, or mutate AuthorizationService
    const bizAdminSession = await openSession({ baseUrl, user: 'test-admin' });
    const bizAdminAuthRequests = [];
    bizAdminSession.page.on('request', (req) => {
        if (req.url().includes('/odata/v4/authorization')) bizAdminAuthRequests.push(req.url());
    });
    try {
        await openHash(bizAdminSession, 'dashboard');
        const adminProblems = [];
        await bizAdminSession.page.click('[id$="--sideNavAdministration"]');
        await bizAdminSession.page.locator('.sapMPopover').getByText('User Master', { exact: true }).waitFor({ timeout: 10000 });
        const roleRightsInPopover = await bizAdminSession.page.locator('.sapMPopover').getByText('Roles & Rights', { exact: true }).count();
        if (roleRightsInPopover) adminProblems.push('business Admin sees Roles & Rights in Administration menu');

        await openHash(bizAdminSession, 'admin/role-rights');
        const screen = await inspectScreen(bizAdminSession.page);
        if (screen.route !== 'dashboard') adminProblems.push(`expected business Admin redirect to dashboard, got ${screen.route}`);
        if (bizAdminAuthRequests.length) adminProblems.push(`business Admin sent ${bizAdminAuthRequests.length} UI request(s) to /odata/v4/authorization`);

        const apiGet = await callAuthApi(baseUrl, 'test-admin', 'GET', '/odata/v4/authorization/Roles');
        const apiPost = await callAuthApi(baseUrl, 'test-admin', 'POST', '/odata/v4/authorization/upsertRole', {});
        if (apiGet.status !== 403) adminProblems.push(`expected GET Roles 403 for business Admin, got HTTP ${apiGet.status}`);
        if (apiPost.status !== 403) adminProblems.push(`expected POST upsertRole 403 for business Admin, got HTTP ${apiPost.status}`);
        record('Business Admin is excluded from #/admin/role-rights UI and receives 403 on AuthorizationService API', adminProblems);
    } catch (err) {
        record('Business Admin separation check', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await bizAdminSession.close();
    }

    // SecurityAuditor: read-only access to UI & reads, write buttons disabled, POST API refused with 403
    const auditorSession = await openSession({ baseUrl, user: 'test-security-auditor' });
    try {
        await openHash(auditorSession, 'dashboard');
        const audProblems = [];
        await auditorSession.page.click('[id$="--sideNavAdministration"]');
        const audNavItem = auditorSession.page.locator('.sapMPopover').getByText('Roles & Rights', { exact: true });
        await audNavItem.waitFor({ timeout: 10000 });
        if (await auditorSession.page.locator('.sapMPopover').getByText('User Master', { exact: true }).count()) {
            audProblems.push('SecurityAuditor sees User Master in Administration menu');
        }
        await audNavItem.click();
        await auditorSession.settle();

        const screen = await inspectScreen(auditorSession.page);
        if (screen.route !== 'roleRights') audProblems.push(`expected route roleRights, got ${screen.route}`);
        const noticeVisible = await auditorSession.page.locator('[id$="--roleRightsNoticeStrip"]')
            .waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false);
        if (!noticeVisible) audProblems.push('expected read-only SecurityAuditor notice strip');

        await auditorSession.page.click('[id$="--tabRoleRightsRoles"]');
        await auditorSession.page.locator('[id$="--btnSaveRole"]').waitFor({ timeout: 10000 });
        const saveDisabled = await auditorSession.page.locator('[id$="--btnSaveRole"]').isDisabled();
        if (!saveDisabled) audProblems.push('expected btnSaveRole disabled for SecurityAuditor');

        const apiPost = await callAuthApi(baseUrl, 'test-security-auditor', 'POST', '/odata/v4/authorization/upsertRole', {});
        if (apiPost.status !== 403) audProblems.push(`expected POST upsertRole 403 for SecurityAuditor, got HTTP ${apiPost.status}`);
        record('SecurityAuditor sees read-only Roles & Rights workspace and receives 403 on writes', audProblems);
    } catch (err) {
        record('SecurityAuditor read-only check', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await auditorSession.close();
    }

    const secAdminSession = await openSession({ baseUrl, user: 'test-security-admin' });
    try {
        await openHash(secAdminSession, 'dashboard');
        const menuProblems = [];
        await secAdminSession.page.click('[id$="--sideNavAdministration"]');
        const navItem = secAdminSession.page.locator('.sapMPopover').getByText('Roles & Rights', { exact: true });
        await navItem.waitFor({ timeout: 10000 });
        if (await secAdminSession.page.locator('.sapMPopover').getByText('User Master', { exact: true }).count()) {
            menuProblems.push('SecurityAdmin sees User Master in Administration menu');
        }
        if (await secAdminSession.page.locator('.sapMPopover').getByText('SAP Logs', { exact: true }).count()) {
            menuProblems.push('SecurityAdmin sees SAP Logs in Administration menu');
        }
        await navItem.click();
        await secAdminSession.settle();

        const screen = await inspectScreen(secAdminSession.page);
        if (screen.route !== 'roleRights') menuProblems.push(`expected route roleRights, got ${screen.route}`);
        record('SecurityAdmin opens Roles & Rights from Administration sidebar', menuProblems);

        const matrixProblems = [];
        const rowCount = await secAdminSession.page.locator('[id$="--tblRoleMatrix"] tbody tr.sapMListTblRow').count();
        if (rowCount < 10) matrixProblems.push(`expected >=10 roles in matrix, found ${rowCount}`);
        record('Role & Right Matrix loads seeded catalogue', matrixProblems);

    const tabs = [
            { id: 'tabRoleRightsUsers', checkSelector: '[id$="--btnLookupPrincipal"]' },
            { id: 'tabRoleRightsRoles', checkSelector: '[id$="--btnSaveRole"]' },
            { id: 'tabRoleRightsRights', checkSelector: '[id$="--btnSaveRight"]' },
            { id: 'tabRoleRightsScopes', checkSelector: '[id$="--btnSetRoleScope"]' },
            { id: 'tabRoleRightsAudit', checkSelector: '[id$="--tblAuthorizationAudit"]' },
            { id: 'tabRoleRightsPolicies', checkSelector: '[id$="--btnSavePolicyMode"]' },
            { id: 'tabRoleRightsApprovals', checkSelector: '[id$="--tblChangeRequests"]' },
            { id: 'tabRoleRightsMatrix', checkSelector: '[id$="--tblRoleMatrix"]' }
        ];
        const tabProblems = [];
        for (const t of tabs) {
            await secAdminSession.page.click(`[id$="--${t.id}"]`);
            await secAdminSession.page.locator(t.checkSelector).waitFor({ timeout: 10000 });
        }
        record('All 8 Roles & Rights tabs (including Approvals) render cleanly for SecurityAdmin', tabProblems);

        const validationProblems = [];
        await secAdminSession.page.click('[id$="--tabRoleRightsUsers"]');
        await secAdminSession.page.locator('[id$="--tblAllUserRoles"]').waitFor({ timeout: 10000 });
        await secAdminSession.page.click('[id$="--btnLookupPrincipal"]');
        await secAdminSession.settle();
        const noticeVisible = await secAdminSession.page.locator('[id$="--roleRightsNoticeStrip"]').isVisible();
        if (!noticeVisible) validationProblems.push('expected validation notice for empty principal lookup');

        await secAdminSession.page.fill('[id$="--inputPrincipalId"] input', 'uuid-e2e-readonly');
        await secAdminSession.page.click('[id$="--btnLookupPrincipal"]');
        await secAdminSession.settle();
        const noticeAfterValid = await secAdminSession.page.locator('[id$="--roleRightsNoticeStrip"]').isVisible();
        if (noticeAfterValid) validationProblems.push('validation notice stayed visible after valid principal lookup');

        if (secAdminSession.blocked.length) validationProblems.push(`write guard blocked ${secAdminSession.blocked.length} request(s)`);
        if (secAdminSession.consoleErrors.length) validationProblems.push(`console errors: ${secAdminSession.consoleErrors.join('; ')}`);
        if (secAdminSession.networkErrors.length) validationProblems.push(`network errors: ${secAdminSession.networkErrors.join('; ')}`);
        record('Empty lookup fails closed and valid principal lookup succeeds cleanly', validationProblems);
    } catch (err) {
        record('SecurityAdmin Roles & Rights workspace', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await secAdminSession.close();
    }

    // Delegated BusinessAdmin: opens #/admin/role-rights with User/Scope assign enabled, Roles/Policies/Approve disabled, and 403 on governance/privileged APIs
    const delegatedSession = await openSession({ baseUrl, user: 'test-business-admin' });
    try {
        await openHash(delegatedSession, 'dashboard');
        const delProblems = [];
        await delegatedSession.page.click('[id$="--sideNavAdministration"]');
        const delNavItem = delegatedSession.page.locator('.sapMPopover').getByText('Roles & Rights', { exact: true });
        await delNavItem.waitFor({ timeout: 10000 });
        if (await delegatedSession.page.locator('.sapMPopover').getByText('User Master', { exact: true }).count()) {
            delProblems.push('BusinessAdmin sees User Master in Administration menu');
        }
        await delNavItem.click();
        await delegatedSession.settle();

        const screen = await inspectScreen(delegatedSession.page);
        if (screen.route !== 'roleRights') delProblems.push(`expected route roleRights for BusinessAdmin, got ${screen.route}`);
        const noticeText = await delegatedSession.page.locator('[id$="--roleRightsNoticeStrip"]').innerText().catch(() => '');
        if (!/BusinessAdmin/i.test(noticeText)) delProblems.push(`expected BusinessAdmin delegated notice strip, got '${noticeText}'`);

        await delegatedSession.page.click('[id$="--tabRoleRightsRoles"]');
        await delegatedSession.page.locator('[id$="--btnSaveRole"]').waitFor({ timeout: 10000 });
        if (!(await delegatedSession.page.locator('[id$="--btnSaveRole"]').isDisabled())) {
            delProblems.push('expected btnSaveRole disabled for BusinessAdmin');
        }

        await delegatedSession.page.click('[id$="--tabRoleRightsUsers"]');
        await delegatedSession.page.locator('[id$="--btnAssignUserRole"]').waitFor({ timeout: 10000 });
        if (await delegatedSession.page.locator('[id$="--btnAssignUserRole"]').isDisabled()) {
            delProblems.push('expected btnAssignUserRole enabled for BusinessAdmin');
        }

        const upsertForbidden = await callAuthApi(baseUrl, 'test-business-admin', 'POST', '/odata/v4/authorization/upsertRole', { code: 'X' });
        const approveForbidden = await callAuthApi(baseUrl, 'test-business-admin', 'POST', '/odata/v4/authorization/approveChangeRequest', { requestId: '00000000-0000-0000-0000-000000000000' });
        const assignPrivForbidden = await callAuthApi(baseUrl, 'test-business-admin', 'POST', '/odata/v4/authorization/assignUserRole', { principalId: 'uuid-other', roleCode: 'SecurityAdmin' });
        if (upsertForbidden.status !== 403) delProblems.push(`expected POST upsertRole 403 for BusinessAdmin, got HTTP ${upsertForbidden.status}`);
        if (approveForbidden.status !== 403) delProblems.push(`expected POST approveChangeRequest 403 for BusinessAdmin, got HTTP ${approveForbidden.status}`);
        if (assignPrivForbidden.status !== 403) delProblems.push(`expected POST assignUserRole(SecurityAdmin) 403 for BusinessAdmin, got HTTP ${assignPrivForbidden.status}`);
        record('BusinessAdmin gets delegated user/scope UI only and receives 403 on security governance & privileged targets', delProblems);
    } catch (err) {
        record('BusinessAdmin delegated UI and API boundary check', [`${err.name}: ${err.message.split('\n')[0]}`]);
    } finally {
        await delegatedSession.close();
    }

    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

if (require.main === module) {
    verifyRoleRightsScreens().then((result) => process.exit(result.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyRoleRightsScreens };
