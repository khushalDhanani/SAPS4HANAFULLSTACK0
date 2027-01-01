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
// transactionAttempt.js: the key was used before, for a request that is still running or for another content.
const IN_PROGRESS = { status: 409, code: 'REQUEST_IN_PROGRESS', message: 'This request is still being processed. Check it in SAP before trying again.' };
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

/** What "Create notification" on the installed equipment page hands over. */
const takeOver = (s, data) => s.page.evaluate((d) => window.sessionStorage.setItem('pmPrefillNotifEquip', JSON.stringify(d)), data);
/** Changes the page without waiting for open requests, as a user does while SAP is slow. */
async function goTo(s, hash) {
    await s.page.evaluate((h) => { window.location.hash = `#/${h}`; }, hash);
    await ui(s, hash === CREATE ? 'btnMaintNotifSubmit' : 'pmMaintNotifsPage').waitFor({ state: 'visible', timeout: 15000 });
}
/** Holds the answers that wait for net.gate; the result lets them go. */
function holdAnswers(net) {
    let release;
    net.gate = new Promise((resolve) => { release = resolve; });
    return release;
}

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
            await takeOver(s, { plant: '1130', equipment: 'E2E-NEW' });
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
        name: 'Create, connection lost, then start from another equipment: empty form and a new key',
        answers: { createNotification: 'lost' },
        run: async (s, net) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await pressBoxButton(s, 'Close');
            await openHash(s, LIST);
            await takeOver(s, { plant: '1130', equipment: 'E2E-NEW' });
            await openHash(s, CREATE);
            same(errs, 'text and equipment', await values(s), ['', 'E2E-NEW']);
            await input(s, 'inpMaintNotifDesc').fill('E2E second');
            await input(s, 'inpMaintNotifReportedBy').fill('E2E');
            await input(s, 'inpMaintNotifReportedBy').press('Tab');
            await send(s);
            same(errs, 'equipment sent', net.writes.map((w) => w.body.equipment), ['E2E-EQ', 'E2E-NEW']);
            same(errs, 'different keys', new Set(net.writes.map((w) => w.body.requestKey)).size, 2);
            return errs;
        }
    },
    {
        name: 'Create, the same key is still being processed: Create is off',
        answers: { createNotification: IN_PROGRESS },
        run: async (s) => {
            const errs = [];
            await fillIn(s);
            await send(s);
            await errorBox(s, errs, /still being processed/);
            await pressBoxButton(s, 'Close');
            if (await canSend(s)) errs.push('Create is still on');
            return errs;
        }
    },
    {
        name: 'Create, SAP answers after the next notification was started: the new input stays',
        answers: { createNotification: (net) => net.gate.then(() => CREATED) },
        run: async (s, net) => {
            const errs = [];
            const answer = holdAnswers(net);
            await fillIn(s);
            await ui(s, 'btnMaintNotifSubmit').click();
            await goTo(s, LIST);
            await takeOver(s, { plant: '1130', equipment: 'E2E-NEW' });
            await goTo(s, CREATE);
            await input(s, 'inpMaintNotifDesc').fill('E2E second');
            await input(s, 'inpMaintNotifDesc').press('Tab');
            answer();
            await s.page.getByText(CREATED.message).first().waitFor({ timeout: 5000 });
            await s.settle();
            same(errs, 'text and equipment after the late answer', await values(s), ['E2E second', 'E2E-NEW']);
            if (!s.page.url().endsWith(CREATE)) errs.push('the late answer left the page');
            if (!(await canSend(s))) errs.push('Create is off for the new notification');
            return errs;
        }
    },
    {
        name: 'Reset while the plant name is still being read: the name does not come back',
        latePlant: true,
        run: async (s, net) => {
            const errs = [];
            const answer = holdAnswers(net);
            await goTo(s, LIST);
            await takeOver(s, { plant: '1130', equipment: 'E2E-NEW' });
            await goTo(s, CREATE);
            await ui(s, 'btnMaintNotifReset').click();
            const read = s.page.waitForResponse((r) => decodeURIComponent(r.url()).includes('/searchPlants('));
            answer();
            await read;
            await s.settle();
            if (await shown(s, 'pmNotifPlantInfo')) errs.push('the name of the plant is shown again');
            return errs;
        }
    },
    {
        name: 'Reset also clears the names of plant and equipment',
        run: async (s) => {
            const errs = [];
            await takeOver(s, { equipment: 'E2E-NEW', equipmentName: 'E2E motor' });
            await reopen(s);
            if (!/E2E motor/.test(await ui(s, 'pmNotifEquipInfo').innerText())) errs.push('the name of the equipment was not shown first');
            await click(s, 'btnMaintNotifReset');
            if (await shown(s, 'pmNotifEquipInfo')) errs.push('the name of the equipment is still shown');
            return errs;
        }
    },
    {
        name: 'Create: type BD is proposed, and equipment (before the plant) fills the plant',
        proposals: true,
        answers: { createNotification: CREATED },
        run: async (s, net) => {
            const errs = [];
            same(errs, 'proposed type', await input(s, 'selMaintNotifType').inputValue(), 'BD');
            const top = async (id) => (await ui(s, id).boundingBox());
            const [equipment, plant] = [await top('inpMaintNotifEquip'), await top('inpMaintNotifPlant')];
            if (equipment.x === plant.x && equipment.y > plant.y) errs.push('the equipment is below the plant');
            await input(s, 'inpMaintNotifDesc').fill('E2E pump');
            await input(s, 'inpMaintNotifReportedBy').fill('E2E');
            await input(s, 'inpMaintNotifEquip').fill('20000001');
            await input(s, 'inpMaintNotifEquip').press('Tab');
            await s.settle();
            if (!/E2E Works/.test(await ui(s, 'pmNotifPlantInfo').innerText())) errs.push('the name of the plant is not shown');
            await send(s);
            same(errs, 'requests', net.writes.map((w) => [w.body.notificationType, w.body.plant, w.body.equipment]), [['BD', '1120', '20000001']]);
            return errs;
        }
    }
].map((c) => ({ ...c, hash: CREATE }));

const ROW = { notificationNumber: NUMBER, notificationType: 'M1', description: 'E2E pump', status: '1', plant: '1120' };
const VALUE_HELPS = { notificationTypes: [{ code: 'M1', name: 'E2E type' }], priorities: [], notificationTypesCheck: 'OK' };
const READS = { list: { items: [ROW], totalCount: 1 }, getValueHelps: VALUE_HELPS };

const PROPOSALS = {
    getValueHelps: { notificationTypes: [{ code: 'M1', name: 'E2E type' }, { code: 'BD', name: 'Breakdown' }], priorities: [], notificationTypesCheck: 'OK' },
    searchEquipment: { value: [{ code: '20000001', name: 'E2E pump', plant: '1120', functionalLocation: 'E2E-FL1', functionalLocationName: 'E2E hall' }] },
    searchPlants: { value: [{ code: '1120', name: 'E2E Works' }] }
};

const verifyNotificationActions = (options) => runMockedCases({
    title: 'Changes on the maintenance notification screens', service: '/odata/v4/notification/', cases: [...listCases, ...createCases],
    read: (name, c, net) => (c.proposals ? PROPOSALS[name] || { value: [] } : name === 'searchPlants' && c.latePlant && net.gate
        ? net.gate.then(() => ({ value: [{ code: '1130', name: 'E2E plant' }] })) : READS[name] || { value: [] }),
    open: (s, c) => openHash(s, c.hash || LIST)
}, options);

if (require.main === module) {
    verifyNotificationActions().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyNotificationActions };
