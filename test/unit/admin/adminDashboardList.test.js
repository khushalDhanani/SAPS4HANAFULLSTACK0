'use strict';

const fs = require('fs');
const path = require('path');
const {
    mockODataClient,
    mockMessageToast,
    mockMessageBox,
    mockFile,
    Logic,
    makeController,
} = require('./adminDashboardListHelper');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('Admin dashboard user list - Table Management & Row Actions', () => {
    test('shows the approved SAP fields and row actions in the responsive table', () => {
        const sView = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/view/Dashboard.view.xml'), 'utf8');
        [
            'adminColFullName', 'adminColLockStatus', 'adminColPwdStatus', 'adminColUserType',
            'adminColLastChanged', 'adminDetailLastChangedBy', 'adminDetailsUnavailable',
            'adminKpiExpiringSoon', 'adminKpiExpired', 'adminPwdStatusFilter',
            'press=".onLockUser"', 'press=".onUnlockUser"',
        ].forEach((sBinding) => expect(sView).toContain(sBinding));
        expect(sView).toContain("'adminView>fullName', 'adminView>/filters/search'");
        expect(sView).not.toContain('text="{i18n>adminDetailValidFrom}"');
        expect(sView).not.toContain('text="{i18n>adminDetailValidTo}"');
        expect(sView).not.toContain('adminView>validFrom');
        expect(sView).not.toContain('adminView>validTo');
        expect(sView).toContain('detailsAvailable} &amp;&amp; !${adminView>isLocked} &amp;&amp; !${adminView>protectedReason}');
        expect(sView).toContain('detailsAvailable} &amp;&amp; ${adminView>isLocked} === true');
    });

    test('sorts ascending first, toggles on the same column, and restarts ascending on another', () => {
        const { controller } = makeController([]);
        const oBinding = { sort: jest.fn() };
        const fnColumn = (sProperty) => ({ getHeader: () => ({ data: () => sProperty }), setSortIndicator: jest.fn() });
        const oUsername = fnColumn('username');
        const oActions = fnColumn(null);
        controller.byId = () => ({ getColumns: () => [oUsername, oActions], getBinding: () => oBinding });
        const fnPress = (sProperty) => controller.onSortUsers({ getSource: () => ({ data: () => sProperty }) });

        fnPress('username');
        expect(oBinding.sort).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'username', descending: false }));
        expect(oUsername.setSortIndicator).toHaveBeenLastCalledWith('Ascending');
        expect(oActions.setSortIndicator).toHaveBeenLastCalledWith('None');

        fnPress('username');
        expect(oBinding.sort).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'username', descending: true }));
        expect(oUsername.setSortIndicator).toHaveBeenLastCalledWith('Descending');

        fnPress('userType');
        expect(oBinding.sort).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'userType', descending: false }));
        expect(oUsername.setSortIndicator).toHaveBeenLastCalledWith('None');
    });

    test('uses the row username for a Lock/Unlock action', () => {
        const { controller } = makeController([{ username: 'ALICE' }]);
        const oEvent = { getSource: () => ({ getBindingContext: () => ({ getProperty: () => 'ALICE' }) }) };
        expect(controller._getAdminActionUsername(oEvent)).toBe('ALICE');
    });

    test.each([
        ['Lock', 'onLockUser', '/odata/v4/user-management/lockUser', true],
        ['Unlock', 'onUnlockUser', '/odata/v4/user-management/unlockUser', false]
    ])('asks for confirmation before the row %s action', (_label, sHandler, sUrl, bExpectedLocked) => {
        const { controller } = makeController([{ username: 'ALICE' }]);
        const oEvent = { getSource: () => ({ getBindingContext: () => ({ getProperty: () => 'ALICE' }) }) };
        controller._executeUserAction = jest.fn();
        mockMessageBox.confirm.mockImplementationOnce((_message, options) => options.onClose('OK'));

        controller[sHandler](oEvent);

        expect(mockMessageBox.confirm).toHaveBeenCalled();
        expect(controller._executeUserAction).toHaveBeenCalledWith(sUrl, 'ALICE', bExpectedLocked);
    });

    test('formats SAP date fields for display and treats 00000000 as unrestricted', () => {
        const { controller } = makeController([]);
        expect(controller.formatAdminDate('20261104')).toBe('04-11-2026');
        expect(controller.formatAdminDate('00000000')).toBe('-');
        expect(controller.formatAdminDate(null)).toBe('-');
    });

    test('updates the displayed row and reports success only after SAP confirms the lock state', async () => {
        const oUser = { username: 'ALICE', detailsAvailable: true, isLocked: false };
        const { controller, model } = makeController([oUser]);
        const oDetail = {
            username: 'ALICE', isLocked: true, userType: 'A', validFrom: '00000000', validTo: '00000000', lastChanged: '20261104', lastChangedBy: 'ADMIN'
        };
        mockODataClient.post.mockResolvedValue({ message: 'User locked' });
        mockODataClient.get.mockResolvedValue({ value: oDetail });

        await controller._executeUserAction('/odata/v4/user-management/lockUser', 'ALICE', true);

        expect(mockODataClient.post).toHaveBeenCalledWith('/odata/v4/user-management/lockUser', { username: 'ALICE' });
        expect(model.getProperty('/users/0')).toMatchObject({ username: 'ALICE', detailsAvailable: true, isLocked: true, lastChangedBy: 'ADMIN' });
        expect(mockMessageToast.show).toHaveBeenCalledWith('User locked');
        expect(mockMessageBox.error).not.toHaveBeenCalled();
    });

    test('marks row status unavailable when SAP accepted an action but its detail read-back fails', async () => {
        const { controller, model } = makeController([{ username: 'ALICE', detailsAvailable: true, isLocked: false }]);
        mockODataClient.post.mockResolvedValue({ message: 'User locked' });
        mockODataClient.get.mockRejectedValue(new Error('Read failed'));

        await controller._executeUserAction('/odata/v4/user-management/lockUser', 'ALICE', true);

        expect(model.getProperty('/users/0')).toMatchObject({ detailsAvailable: false, isLocked: null });
        expect(mockMessageBox.error).toHaveBeenCalledWith('Read failed');
        expect(mockMessageToast.show).not.toHaveBeenCalled();
    });

    test('shows the actual SAP lock state instead of claiming the requested action succeeded', async () => {
        const { controller, model } = makeController([{ username: 'ALICE', detailsAvailable: true, isLocked: false }]);
        mockODataClient.post.mockResolvedValue({ message: 'User locked' });
        mockODataClient.get.mockResolvedValue({ value: { username: 'ALICE', isLocked: false } });

        await controller._executeUserAction('/odata/v4/user-management/lockUser', 'ALICE', true);

        expect(model.getProperty('/users/0')).toMatchObject({ detailsAvailable: true, isLocked: false });
        expect(mockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining('SAP did not confirm'));
        expect(mockMessageToast.show).not.toHaveBeenCalled();
    });

    describe('list view', () => {
        const row = (username, extra = {}) => ({
            username, fullName: username, detailsAvailable: true, isLocked: false, userType: 'A', lastChanged: '20260101', lastChangedBy: 'ADMIN', protectedReason: '', selected: false, ...extra
        });

        test('a load asks for up to the service limit, and counts follow the filters', async () => {
            const { controller, model } = makeController([], { filters: { ...Logic.emptyFilters(), lockStatus: 'locked' } });
            mockODataClient.get.mockResolvedValue({ value: [row('A'), row('B', { isLocked: true })] });

            await controller._loadAdminUsers();

            expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/user-management/listUsers(search='',maxRows=1000)");
            expect(model.getProperty('/userCount')).toBe(1);
            expect(model.getProperty('/kpis')).toMatchObject({ total: 2, active: 1, locked: 1 });
            expect(model.getProperty('/listLimitText')).toBe('');
        });

        test('a full page warns that the list may be cut off', async () => {
            const { controller, model } = makeController([]);
            mockODataClient.get.mockResolvedValue({ value: Array.from({ length: 1000 }, (_, i) => row(`U${i}`)) });

            await controller._loadAdminUsers();

            expect(model.getProperty('/listLimitText')).toContain('1000');
        });

        test('a failed load shows the Failed card state and the error text', async () => {
            const { controller, model } = makeController([row('A')]);
            mockODataClient.get.mockRejectedValue(new Error('SAP down'));

            await controller._loadAdminUsers();

            expect(model.getProperty('/kpis').total).toBeNull();
            expect(model.getProperty('/users')).toEqual([]);
            expect(mockMessageToast.show).toHaveBeenCalledWith('SAP down');
        });

        test('a reload keeps the selection, except users that became unselectable', async () => {
            const { controller, model } = makeController([row('A', { selected: true }), row('B', { selected: true })]);
            mockODataClient.get.mockResolvedValue({ value: [row('A'), row('B', { protectedReason: 'type' })] });

            await controller._loadAdminUsers();

            expect(model.getProperty('/users').map((user) => user.selected)).toEqual([true, false]);
        });

        test('loads cached users immediately when available in session cache', async () => {
            const { controller, model } = makeController([]);
            const cachedUsers = [row('CACHED_USER', { isLocked: false })];
            sessionStorage.setItem('admin.userList.cache', JSON.stringify({ users: cachedUsers, timestamp: Date.now() }));
            mockODataClient.get.mockResolvedValue({ value: [row('LIVE_USER')] });

            await controller._loadAdminUsers();

            expect(model.getProperty('/users').map((u) => u.username)).toEqual(['LIVE_USER']);
            expect(JSON.parse(sessionStorage.getItem('admin.userList.cache')).users[0].username).toBe('LIVE_USER');
        });

        test('a filter deselects rows it hides, so a bulk action only reaches rows on screen', () => {
            const { controller, model } = makeController([row('A', { selected: true }), row('B', { selected: true, isLocked: true })]);

            controller._mergeAdminFilters({ lockStatus: 'locked' });

            expect(model.getProperty('/users').map((user) => user.selected)).toEqual([false, true]);
            expect(model.getProperty('/selection').count).toBe(1);
            expect(model.getProperty('/chips').map((chip) => chip.key)).toEqual(['lockStatus:']);
        });

        test('select all takes filtered selectable rows only', () => {
            const users = [row('A'), row('P', { protectedReason: 'self' }), row('L', { isLocked: true })];
            const { controller, model } = makeController(users, { filters: { ...Logic.emptyFilters(), lockStatus: 'active' } });

            controller.onSelectAllUsers({ getParameter: () => true });

            expect(users.map((user) => user.selected)).toEqual([true, false, false]);
            expect(model.getProperty('/selection')).toMatchObject({ count: 1, canLock: true, canUnlock: false });
        });

        test('search waits for the debounce before filtering', () => {
            jest.useFakeTimers();
            const { controller, model } = makeController([row('A')]);

            controller.onSearchUsersLive({ getParameter: () => 'x' });
            expect(model.getProperty('/filters/search')).toBe('');
            jest.advanceTimersByTime(300);
            expect(model.getProperty('/filters/search')).toBe('x');
            jest.useRealTimers();
        });

        test('export writes the filtered rows in sort order', () => {
            const { controller } = makeController([row('A', { isLocked: true }), row('C'), row('B')], { filters: { ...Logic.emptyFilters(), lockStatus: 'active' } });
            controller._oAdminSort = { property: 'username', descending: true };

            controller.onExportUsers();

            const sCsv = mockFile.save.mock.calls[0][0];
            expect(sCsv.split('\r\n').slice(1).map((line) => line.split(',')[0])).toEqual(['C', 'B']);
        });

        test('the tooltip says why a user cannot be selected', () => {
            const { controller } = makeController([]);
            expect(controller.formatAdminSelectTooltip('A', 'type', true)).toContain('System and Service');
            expect(controller.formatAdminSelectTooltip('A', 'self', true)).toContain('your own user');
            expect(controller.formatAdminSelectTooltip('A', 'connection', true)).toContain('connects to SAP');
            expect(controller.formatAdminSelectTooltip('A', '', false)).toContain('could not be read');
            expect(controller.formatAdminSelectTooltip('A', '', true)).toBe('Select user A');
        });
    });
});
