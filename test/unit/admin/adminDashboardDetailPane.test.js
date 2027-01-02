'use strict';

const fs = require('fs');
const path = require('path');
const {
    mockODataClient,
    MockJSONModel,
    Logic,
    makeController,
} = require('./adminDashboardListHelper');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('Admin dashboard user detail side pane', () => {
    const rowEvent = (sUsername) => ({
        getSource: () => ({ getBindingContext: () => ({ getProperty: () => sUsername }) })
    });

    test('opens from a row in a standard column layout, and the old dialog is gone', () => {
        const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
        const sView = fs.readFileSync(path.join(webapp, 'view/Dashboard.view.xml'), 'utf8');
        expect(sView).toContain('<f:FlexibleColumnLayout');
        expect(sView).toContain("layout=\"{= ${adminView>/selectedUser} ? 'TwoColumnsBeginExpanded' : 'OneColumn' }\"");
        expect(sView).toContain('fragmentName="saps4hana.fiori.fragment.UserDetailPane"');
        expect(fs.existsSync(path.join(webapp, 'fragment/UserDetailDialog.fragment.xml'))).toBe(false);
    });

    test('row actions drop below the row on a narrow screen instead of being cut off', () => {
        const sView = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/view/Dashboard.view.xml'), 'utf8');
        expect(sView).toContain('<Column hAlign="End" width="16rem" minScreenWidth="Tablet" demandPopin="true">');
    });

    test('a link with ?search= fills the search for an admin, and is ignored otherwise', () => {
        const { controller, model } = makeController([]);
        const dashboardModel = new MockJSONModel({ selectedTab: '' });
        const authModel = new MockJSONModel({ section: { 'user-master': true } });
        controller.getView = () => ({ getModel: (name) => (name === 'dashboardView' ? dashboardModel : model) });
        controller.getOwnerComponent = () => ({ getModel: (name) => (name === 'auth' ? authModel : null) });
        controller._bFiguresLoaded = true;
        controller._bAdminUsersLoaded = true;
        controller._watchLockMonitor = jest.fn();
        const matched = (section, query) => ({ getParameter: () => ({ section, '?query': query }) });

        authModel.setProperty('/section/user-master', true);
        controller._onDashboardMatched(matched('user-master', { search: 'ALICE' }));
        expect(model.getProperty('/filters/search')).toBe('ALICE');
        expect(model.getProperty('/searchInput')).toBe('ALICE');
        expect(controller._watchLockMonitor).toHaveBeenCalled();

        controller._setAdminFilters(Logic.emptyFilters());
        controller._onDashboardMatched(matched('user-master'));
        expect(model.getProperty('/filters/search')).toBe('');

        authModel.setProperty('/section/user-master', false);
        controller._onDashboardMatched(matched('user-master', { search: 'ALICE' }));
        expect(model.getProperty('/filters/search')).toBe('');
    });

    test('a link with ?search=ALICE&action=unlock prompts for unlock confirmation', () => {
        const { controller, model } = makeController([]);
        const dashboardModel = new MockJSONModel({ selectedTab: '' });
        const authModel = new MockJSONModel({ section: { 'user-master': true } });
        controller.getView = () => ({ getModel: (name) => (name === 'dashboardView' ? dashboardModel : model) });
        controller.getOwnerComponent = () => ({ getModel: (name) => (name === 'auth' ? authModel : null) });
        controller._bFiguresLoaded = true;
        controller._bAdminUsersLoaded = true;
        controller._watchLockMonitor = jest.fn();
        controller._confirmUnlockUser = jest.fn();
        const matched = (section, query) => ({ getParameter: () => ({ section, '?query': query }) });

        authModel.setProperty('/section/user-master', true);
        controller._onDashboardMatched(matched('user-master', { search: 'ALICE', action: 'unlock' }));

        expect(model.getProperty('/filters/search')).toBe('ALICE');
        expect(controller._confirmUnlockUser).toHaveBeenCalledWith('ALICE');
    });

    test('a link with ?filter=expiring or ?filter=expired sets pwdStatus filter', () => {
        const { controller, model } = makeController([]);
        const dashboardModel = new MockJSONModel({ selectedTab: '' });
        const authModel = new MockJSONModel({ section: { 'user-master': true } });
        controller.getView = () => ({ getModel: (name) => (name === 'dashboardView' ? dashboardModel : model) });
        controller.getOwnerComponent = () => ({ getModel: (name) => (name === 'auth' ? authModel : null) });
        controller._bFiguresLoaded = true;
        controller._bAdminUsersLoaded = true;
        controller._watchLockMonitor = jest.fn();
        const matched = (section, query) => ({ getParameter: () => ({ section, '?query': query }) });

        authModel.setProperty('/section/user-master', true);
        controller._onDashboardMatched(matched('user-master', { filter: 'expiring' }));
        expect(model.getProperty('/filters/pwdStatus')).toBe('expiring_soon');

        controller._onDashboardMatched(matched('user-master', { filter: 'expired' }));
        expect(model.getProperty('/filters/pwdStatus')).toBe('expired');
    });

    test.each([
        [{ state: 'ok', lastCheckedAt: '2026-11-05T10:15:00.000Z' }, /^Lock monitor: Active · Last checked \d{2}:\d{2}$/, 'Success'],
        [{ state: 'starting' }, /^Lock monitor: Active · First check pending$/, 'Success'],
        [{ state: 'failed', lastCheckedAt: '2026-11-05T10:15:00.000Z' }, /^Lock monitor: Last check failed · .+/, 'Error'],
        [{ state: 'failed', lastCheckedAt: '2026-11-05T10:15:00.000Z', errorMessage: 'USH02 cursor did not advance' }, /^Lock monitor: Last check failed · .+ · USH02 cursor did not advance$/, 'Error'],
        [{ state: 'stale', lastCheckedAt: '2026-11-05T10:15:00.000Z' }, /^Lock monitor: Not checking · Last checked .+/, 'Error'],
        [{ state: 'ok', lastCheckedAt: '2026-11-05T10:15:00.000Z', emailEnabled: false }, /^Lock monitor: Active · Last checked \d{2}:\d{2} · Email off \(not configured\)$/, 'Success'],
        [{ state: 'ok', lastCheckedAt: '2026-11-05T10:15:00.000Z', emailEnabled: true }, /^Lock monitor: Active · Last checked \d{2}:\d{2}$/, 'Success'],
        [{ state: 'off', emailEnabled: false }, /^Lock monitor: Off$/, 'None'],
        [{}, /^Lock monitor: Status not available$/, 'Error']
    ])('the monitor status %j shows the right text and dot', (status, text, state) => {
        const { controller } = makeController([]);
        const view = controller._lockMonitorView(status);
        expect(view.text).toMatch(text);
        expect(view.state).toBe(state);
    });

    test('the settings show what the server reports, and a failed status read shows as unknown', async () => {
        const { controller, model } = makeController([]);
        mockODataClient.get.mockResolvedValue({ state: 'ok', recipient: 'a@example.test', pollIntervalSec: 60, maxPerEmail: 50, pendingEmails: 2 });
        await controller._refreshLockMonitor();
        expect(mockODataClient.get).toHaveBeenCalledWith('/odata/v4/user-management/getLockMonitor()');
        expect(model.getProperty('/lockMonitor')).toMatchObject({ recipient: 'a@example.test', intervalText: '60 seconds', maxPerEmail: 50, pendingEmails: 2 });

        mockODataClient.get.mockRejectedValue(new Error('down'));
        await controller._refreshLockMonitor();
        expect(model.getProperty('/lockMonitor')).toMatchObject({ text: 'Lock monitor: Status not available', state: 'Error' });
    });

    test('every pane text exists in both bundles', () => {
        const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
        const sFragment = fs.readFileSync(path.join(webapp, 'fragment/UserDetailPane.fragment.xml'), 'utf8');
        const aKeys = [...new Set([...sFragment.matchAll(/i18n>(\w+)/g)].map((m) => m[1]))];
        expect(aKeys.length).toBeGreaterThan(20);
        ['i18n.properties', 'i18n_en.properties'].forEach((sFile) => {
            const sBundle = fs.readFileSync(path.join(webapp, 'i18n', sFile), 'utf8');
            expect(aKeys.filter((sKey) => !new RegExp(`^${sKey}=`, 'm').test(sBundle))).toEqual([]);
        });
    });

    test('a press shows the row user at once, then the SAP detail, and updates the row', async () => {
        const { controller, model } = makeController([{ username: 'ALICE', isLocked: false }]);
        let fnAnswer;
        mockODataClient.get.mockReturnValue(new Promise((resolve) => { fnAnswer = resolve; }));
        model.setProperty('/selectedUser', { username: 'BOB', fullName: 'Bob Old', roles: [] });

        const pLoad = controller.onSelectUser(rowEvent('ALICE'));

        expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/user-management/getUserDetail(username='ALICE')");
        expect(model.getProperty('/selectedUser')).toEqual({ username: 'ALICE' });
        expect(model.getProperty('/detailBusy')).toBe(true);

        fnAnswer({ username: 'ALICE', isLocked: true, roles: [{ name: 'Z' }] });
        await pLoad;

        expect(model.getProperty('/selectedUser/roles')).toEqual([{ name: 'Z' }]);
        expect(model.getProperty('/users/0/isLocked')).toBe(true);
        expect(model.getProperty('/detailBusy')).toBe(false);
    });

    test('a failed read shows the error in the pane, and no details or lock state', async () => {
        const { controller, model } = makeController([{ username: 'ALICE', detailsAvailable: true, isLocked: false }]);
        mockODataClient.get.mockRejectedValue(new Error('Read failed'));

        await controller.onSelectUser(rowEvent('ALICE'));

        expect(model.getProperty('/selectedUser')).toEqual({ username: 'ALICE' });
        expect(model.getProperty('/detailError')).toBe('Read failed');
        expect(model.getProperty('/detailBusy')).toBe(false);
        expect(model.getProperty('/users/0/detailsAvailable')).toBe(false);
    });

    test('a slow answer for an earlier user does not replace the current pane', async () => {
        const { controller, model } = makeController([{ username: 'ALICE' }, { username: 'BOB' }]);
        const fnAnswers = {};
        mockODataClient.get.mockImplementation((sUrl) => new Promise((resolve) => {
            fnAnswers[sUrl.includes('ALICE') ? 'ALICE' : 'BOB'] = resolve;
        }));

        const pAlice = controller.onSelectUser(rowEvent('ALICE'));
        const pBob = controller.onSelectUser(rowEvent('BOB'));
        fnAnswers.BOB({ username: 'BOB', fullName: 'Bob', isLocked: false });
        await pBob;
        fnAnswers.ALICE({ username: 'ALICE', fullName: 'Alice', isLocked: false });
        await pAlice;

        expect(model.getProperty('/selectedUser/username')).toBe('BOB');
    });

    test('closing clears the pane, so the table returns to one column', () => {
        const { controller, model } = makeController([]);
        model.setProperty('/selectedUser', { username: 'ALICE' });
        model.setProperty('/detailError', 'Read failed');

        controller.onCloseUserDetail();

        expect(model.getProperty('/selectedUser')).toBeNull();
        expect(model.getProperty('/detailError')).toBe('');
    });

    test('a lock on another row leaves the open pane on its own user', async () => {
        const { controller, model } = makeController([{ username: 'ALICE' }, { username: 'BOB' }]);
        model.setProperty('/selectedUser', { username: 'ALICE', fullName: 'Alice' });
        mockODataClient.post.mockResolvedValue({ message: 'ok' });
        mockODataClient.get.mockResolvedValue({ username: 'BOB', isLocked: true });

        await controller._executeUserAction('/odata/v4/user-management/lockUser', 'BOB', true);

        expect(model.getProperty('/selectedUser/username')).toBe('ALICE');
        expect(model.getProperty('/users/1/isLocked')).toBe(true);
    });

    test('an unconfirmed lock on the open user clears its details and action buttons', async () => {
        const { controller, model } = makeController([{ username: 'ALICE' }]);
        model.setProperty('/selectedUser', { username: 'ALICE', isLocked: false, roles: [] });
        mockODataClient.post.mockResolvedValue({ message: 'ok' });
        mockODataClient.get.mockRejectedValue(new Error('Read failed'));

        await controller._executeUserAction('/odata/v4/user-management/lockUser', 'ALICE', true);

        expect(model.getProperty('/selectedUser')).toEqual({ username: 'ALICE' });
        expect(model.getProperty('/detailError')).toBe('Read failed');
        expect(model.getProperty('/detailBusy')).toBe(false);
    });

    test('the lock button needs a known lock state and an unprotected user; unlock is hidden only for self (audit F6)', () => {
        const sFragment = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/fragment/UserDetailPane.fragment.xml'), 'utf8');
        expect(sFragment).toContain('visible="{= ${adminView>/selectedUser/isLocked} === false &amp;&amp; !${adminView>/selectedUser/protectedReason} }"');
        expect(sFragment).toContain('visible="{= ${adminView>/selectedUser/isLocked} === true &amp;&amp; ${adminView>/selectedUser/protectedReason} !== \'self\' }"');
        expect(sFragment).toContain('adminDetailSectionPassword');
        expect(sFragment).toContain('adminDetailPwdStatus');
        expect(sFragment).toContain('adminDetailPwdLastChanged');
        expect(sFragment).toContain('adminDetailPwdExpiresAt');
        expect(sFragment).toContain('adminDetailPwdDaysRemaining');
    });

    test('formats SAP codes and date-times with the dictionary texts', () => {
        const { controller } = makeController([]);

        expect(controller.formatAdminDateTime('20261102', '101500')).toBe('02-11-2026 10:15:00');
        expect(controller.formatAdminDateTime('00000000', '000000')).toBe('-');
        expect(controller.formatAdminValidity('20250101', '99991231')).toBe('01-01-2025 - 31-12-9999');
        expect(controller.formatAdminLockFlag('U')).toBe('Not Locked');
        expect(controller.formatAdminLockFlag('L')).toBe('Locked');
        expect(controller.formatAdminUserType('')).toBe('-');
        expect(controller.formatAdminUserType('Q')).toBe('Q');
    });

    test('formats password status codes, states, and icons', () => {
        const { controller } = makeController([]);

        expect(controller.formatAdminPwdStatusText('expired')).toBe('Expired');
        expect(controller.formatAdminPwdStatusText('expiring_soon', 5)).toBe('Expires in 5 days');
        expect(controller.formatAdminPwdStatusText('expiring_soon')).toBe('Expiring Soon');
        expect(controller.formatAdminPwdStatusText('initial')).toBe('Initial Password');
        expect(controller.formatAdminPwdStatusText('exempt')).toBe('Exempt (System)');
        expect(controller.formatAdminPwdStatusText('valid')).toBe('Active');
        expect(controller.formatAdminPwdStatusText(null)).toBe('-');

        expect(controller.formatAdminPwdStatusState('expired')).toBe('Error');
        expect(controller.formatAdminPwdStatusState('expiring_soon')).toBe('Warning');
        expect(controller.formatAdminPwdStatusState('initial')).toBe('Information');
        expect(controller.formatAdminPwdStatusState('valid')).toBe('Success');
        expect(controller.formatAdminPwdStatusState('exempt')).toBe('None');

        expect(controller.formatAdminPwdStatusIcon('expired')).toBe('sap-icon://error');
        expect(controller.formatAdminPwdStatusIcon('expiring_soon')).toBe('sap-icon://alert');
        expect(controller.formatAdminPwdStatusIcon('initial')).toBe('sap-icon://user-edit');
        expect(controller.formatAdminPwdStatusIcon('valid')).toBe('sap-icon://sys-enter-2');
        expect(controller.formatAdminPwdStatusIcon('exempt')).toBe('sap-icon://inspect');
    });

    test('onPwdStatusFilterChange sets pwdStatus filter', () => {
        const { controller, model } = makeController([]);
        const event = { getSource: () => ({ getSelectedKey: () => 'expiring_soon' }) };
        controller.onPwdStatusFilterChange(event);
        expect(model.getProperty('/filters/pwdStatus')).toBe('expiring_soon');
    });
});
