'use strict';
/* global window */

/**
 * Changes on the maintenance notification screens (pm/maintenance-notifications and .../create), write guard on. Every answer
 * of /odata/v4/notification is MOCKED, so this proves the screens only, never SAP: set in process, complete and create,
 * each with a result, a refusal, "NOT confirmed" and a lost connection, and that a created notification is never ready to be sent again.
 */

const { openHash } = require('../support/screenCheck');
const { pressBoxButton } = require('../support/actionRoundTrip');
const { ui, input, shown, click, same, errorBox, runMockedCases } = require('../support/mockedActions');

const LIST = 'pm/maintenance-notifications';
const CREATE = 'pm/maintenance-notifications/create';
const NUMBER = '10000001';
const REFUSED = { status: 400, code: 'SAP_BAPI_ERROR', message: 'E2E simulated SAP error: notification is locked' };
// The texts of the server: S4HttpErrors.unansweredWrite and the create handler of the notification service.
const NOT_CONFIRMED = {
    status: 504, code: 'SAP_WRITE_NOT_CONFIRMED',
    message: 'SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again.'
};
const CREATE_NOT_CONFIRMED = {
    ...NOT_CONFIRMED, message: `SAP may have saved notification ${NUMBER}, but it is NOT confirmed. Check it in SAP before creating it again.`
};
const CREATED = { success: true, notificationNumber: NUMBER, notificationType: 'M1', status: 'CREATED', message: `Notification ${NUMBER} created` };

/** Opens the notification from the list and presses a button of its dialog up to and including OK. */
async function change(s, button) {
    await s.page.locator('[id*="--pmMaintNotifs"]').getByText(NUMBER, { exact: true }).first().click();
    await s.settle();
    await click(s, button);
    await pressBoxButton(s, 'OK');
}

const listCases = [['Set in process', 'pmNotifDetailSetInProcessBtn', 'setInProcess', '3'], ['Complete', 'pmNotifDetailCompleteBtn', 'completeNotification', '4']]
    .flatMap(([name, button, action, after]) => [
        {
            name: `${name}: one request, and the list is read again`,
            answers: { [action]: { notificationNumber: NUMBER, status: after } },
            run: async (s, net) => {
                const errs = [];
                const reads = net.reads.list;
                await change(s, button);
                same(errs, 'requests', net.writes.map((w) => [w.action, w.body]), [[action, { notificationNumber: NUMBER }]]);
                same(errs, 'reads of the list after it', net.reads.list - reads, 1);
                return errs;
            }
        },
        {
            name: `${name} refused by SAP: the reason stays on the page`,
            answers: { [action]: REFUSED },
            run: async (s, net) => {
                const errs = [];
                await change(s, button);
                same(errs, 'requests', net.writes.length, 1);
                if (!/notification is locked/.test(await ui(s, 'pmMaintNotifsPage').innerText())) errs.push('the reason is not on the page');
                return errs;
            }
        },
        ...[['NOT confirmed', NOT_CONFIRMED, /NOT confirmed/], ['connection lost', 'lost', /\S/]].map(([result, answer, text]) => ({
            name: `${name}, ${result}: a message box says so and the list is read again`,
            answers: { [action]: answer },
            run: async (s, net) => {
                const errs = [];
                const reads = net.reads.list;
                await change(s, button);
                await errorBox(s, errs, text);
                same(errs, 'requests', net.writes.length, 1);
                same(errs, 'reads of the list after it', net.reads.list - reads, 1);
                return errs;
            }
        }))
    ]);

async function fillIn(s) {
    await input(s, 'inpMaintNotifDesc').fill('E2E pump');
    await input(s, 'inpMaintNotifPlant').fill('1120');
    await input(s, 'inpMaintNotifEquip').fill('E2E-EQ');
    await input(s, 'inpMaintNotifReportedBy').fill('E2E');
    await input(s, 'inpMaintNotifReportedBy').press('Tab');
    await s.settle();
}

const send = (s) => click(s, 'btnMaintNotifSubmit');
const canSend = (s) => ui(s, 'btnMaintNotifSubmit').isEnabled();
const values = async (s) => [await input(s, 'inpMaintNotifDesc').inputValue(), await input(s, 'inpMaintNotifEquip').inputValue()];
const reopen = async (s) => { await openHash(s, LIST); await openHash(s, CREATE); };

const createCases = [
    {
        name: 'Create: one request with a key, and the page opens empty the next time',
        answers: { createNotification: CREATED },
        run: async (s, net) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            same(errs, 'requests', net.writes.map((w) => [w.body.description, w.body.plant, w.body.equipment, !!w.body.requestKey]), [['E2E pump', '1120', 'E2E-EQ', true]]);
            await openHash(s, CREATE);
            same(errs, 'text and equipment after opening again', await values(s), ['', '']);
            await send(s);
            same(errs, 'requests after pressing Create again', net.writes.length, 1);
            return errs;
        }
    },
    {
        name: 'Create, then start from an equipment: only the new equipment is filled in',
        answers: { createNotification: CREATED },
        run: async (s) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await s.page.evaluate(() => window.sessionStorage.setItem('pmPrefillNotifEquip', JSON.stringify({ plant: '1130', equipment: 'E2E-NEW' })));
            await openHash(s, CREATE);
            same(errs, 'text and equipment', await values(s), ['', 'E2E-NEW']);
            same(errs, 'plant', await input(s, 'inpMaintNotifPlant').inputValue(), '1130');
            if (!(await canSend(s))) errs.push('Create is off for the new notification');
            return errs;
        }
    },
    {
        name: 'Create refused by SAP: the input stays, and sending again uses the same key',
        answers: { createNotification: REFUSED },
        run: async (s, net) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await errorBox(s, errs, /notification is locked/);
            await pressBoxButton(s, 'Close');
            same(errs, 'text and equipment', await values(s), ['E2E pump', 'E2E-EQ']);
            await send(s);
            same(errs, 'requests', net.writes.length, 2);
            same(errs, 'different keys', new Set(net.writes.map((w) => w.body.requestKey)).size, 1);
            return errs;
        }
    },
    {
        name: 'Create, NOT confirmed: Create is off, and Reset or opening the page again gives an empty form',
        answers: { createNotification: CREATE_NOT_CONFIRMED },
        run: async (s, net) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await errorBox(s, errs, /NOT confirmed/);
            await pressBoxButton(s, 'Close');
            if (await canSend(s)) errs.push('Create is still on');
            await reopen(s);
            same(errs, 'text and equipment after opening again', await values(s), ['', '']);
            if (!(await canSend(s))) errs.push('Create stays off for a new notification');
            await fillIn(s);
            await send(s);
            await pressBoxButton(s, 'Close');
            await click(s, 'btnMaintNotifReset');
            same(errs, 'text and equipment after Reset', await values(s), ['', '']);
            if (!(await canSend(s))) errs.push('Create stays off after Reset');
            same(errs, 'requests', net.writes.length, 2);
            return errs;
        }
    },
    {
        name: 'Create, connection lost: the input stays, and sending again uses the same key',
        answers: { createNotification: 'lost' },
        run: async (s, net) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await errorBox(s, errs, /\S/);
            await pressBoxButton(s, 'Close');
            await send(s);
            same(errs, 'requests', net.writes.length, 2);
            same(errs, 'different keys', new Set(net.writes.map((w) => w.body.requestKey)).size, 1);
            return errs;
        }
    },
    {
        name: 'Reset also clears the names of plant and equipment',
        run: async (s) => {
            const errs = [];
            await s.page.evaluate(() => window.sessionStorage.setItem('pmPrefillNotifEquip', JSON.stringify({ equipment: 'E2E-NEW', equipmentName: 'E2E motor' })));
            await reopen(s);
            if (!/E2E motor/.test(await ui(s, 'pmNotifEquipInfo').innerText())) errs.push('the name of the equipment was not shown first');
            await click(s, 'btnMaintNotifReset');
            if (await shown(s, 'pmNotifEquipInfo')) errs.push('the name of the equipment is still shown');
            return errs;
        }
    }
].map((c) => ({ ...c, hash: CREATE }));

const ROW = { notificationNumber: NUMBER, notificationType: 'M1', description: 'E2E pump', status: '1', plant: '1120' };
const VALUE_HELPS = { notificationTypes: [{ code: 'M1', name: 'E2E type' }], priorities: [], notificationTypesCheck: 'OK' };
const READS = { list: { items: [ROW], totalCount: 1 }, getValueHelps: VALUE_HELPS };

const verifyNotificationActions = (options) => runMockedCases({
    title: 'Changes on the maintenance notification screens', service: '/odata/v4/notification/', cases: [...listCases, ...createCases],
    read: (name) => READS[name] || { value: [] },
    open: (s, c) => openHash(s, c.hash || LIST)
}, options);

if (require.main === module) {
    verifyNotificationActions().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyNotificationActions };
