'use strict';

/**
 * Changes on the maintenance order page (pm/maintenance-orders/{orderId}), write guard on. Every answer of
 * /odata/v4/maintenance-order is MOCKED, so this proves the screen only, never SAP:
 * release, schedule and technical completion (question, one request, result, refusal, not read back), cost center,
 * operation, component, drawing upload and review, and a completed order that offers no change.
 */

const { openSession, openHash } = require('../support/screenCheck');
const { pressBoxButton, resultBox } = require('../support/actionRoundTrip');

const SERVICE = '/odata/v4/maintenance-order/';
const ORDER = '4000001';
const NOTIFICATION = '10000001';
const DRAWING_ID = '11111111-1111-4111-8111-111111111111';
const REFUSED = { status: 400, code: 'SAP_BAPI_ERROR', message: 'E2E simulated SAP error: order is locked' };
const NOT_CONFIRMED = {
    status: 504, code: 'SAP_WRITE_NOT_CONFIRMED',
    message: `SAP did not confirm saving the change to maintenance order ${ORDER}, so it is NOT confirmed. Check it in SAP before trying again.`
};
// What the server answers when SAP saved a release, schedule or completion but the order cannot be read back.
const NOT_RELOADED = {
    status: 502, code: 'SAP_READBACK_UNCONFIRMED',
    message: `SAP saved the change to maintenance order ${ORDER}, but the order could not be reloaded. Check it in SAP before making the change again.`
};

const json = (status, body) => ({
    status, contentType: 'application/json;odata.metadata=minimal', headers: { 'OData-Version': '4.0' }, body: JSON.stringify(body)
});

const order = (status = 'CRTD', more = {}) => ({
    maintenanceOrder: ORDER, maintenanceOrderType: 'PM01', maintenanceOrderDesc: 'E2E pump', maintenanceNotification: NOTIFICATION,
    maintenancePlanningPlant: '1120', maintenancePlant: '1120', mainWorkCenter: 'MECH', systemStatusText: status, statusLabel: status,
    costCenter: '', controllingArea: '1000',
    operations: [{ operation: '0010', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'Check pump', status }],
    components: [], partners: [], ...more
});

const drawing = (status) => ({
    ID: DRAWING_ID, maintenanceOrder: ORDER, tagNumber: 'TAG-1', documentNumber: 'DOC-1', revision: 'A', supplier: 'E2E', fileName: 'a.pdf', status
});

const operation20 = { operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'New seal', status: 'CRTD' };
const component10 = { operation: '0010', component: '0010', product: 'E2E-MAT', requiredQuantity: '2.5', plant: '1120', itemCategory: 'L' };

const ui = (s, id) => s.page.locator(`[id$="--${id}"]`).first();
const input = (s, id) => s.page.locator(`[id$="--${id}-inner"]`).first();
const shown = (s, id) => ui(s, id).isVisible();
/** Without the hidden words for screen readers in the lines below it. */
const status = async (s) => (await ui(s, 'pmOrderDetailStatus').innerText()).trim().split('\n')[0];
const click = async (s, id) => { await ui(s, id).click(); await s.settle(); };
const rows = (s, id) => s.page.locator(`[id$="--${id}"] tbody tr.sapMListTblRow`).count();
const same = (errs, label, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`${label}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
};
const errorBox = async (s, errs, text) => {
    const box = await resultBox(s.page, 5000);
    if (box.type !== 'error' || !text.test(box.text)) errs.push(`expected an error box ${text}, got ${box.type} "${box.text}"`);
};

/** One lifecycle button: Cancel sends nothing, OK sends one request, and the page shows the order that came back. */
const lifecycle = (name, button, action, after, question) => ({
    name,
    answers: { [action]: order(after) },
    run: async (s, net) => {
        const errs = [];
        await click(s, button);
        const text = await s.page.locator('.sapMMessageBox').last().innerText();
        question.filter((q) => !text.includes(q)).forEach((q) => errs.push(`the question does not name ${q}: "${text}"`));
        await pressBoxButton(s, 'Cancel');
        same(errs, 'requests after Cancel', net.writes.length, 0);
        await click(s, button);
        await pressBoxButton(s, 'OK');
        same(errs, 'requests', net.writes.map((w) => [w.action, w.body]), [[action, { maintenanceOrder: ORDER }]]);
        same(errs, 'status shown', await status(s), after);
        return errs;
    }
});

const CASES = [
    lifecycle('Release asks, sends once and shows the released order', 'pmOrderReleaseBtn', 'releaseOrder', 'REL', [ORDER]),
    lifecycle('Schedule asks, sends once and shows the order', 'pmOrderScheduleBtn', 'scheduleOrder', 'CRTD', [ORDER]),
    lifecycle('Completion names order and notification, sends once and shows the completed order', 'pmOrderTecoBtn', 'tecoOrder', 'TECO', [ORDER, NOTIFICATION]),
    {
        name: 'Release refused by SAP: the reason stays on the page and the status does not change',
        answers: { releaseOrder: REFUSED },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmOrderReleaseBtn');
            await pressBoxButton(s, 'OK');
            same(errs, 'requests', net.writes.length, 1);
            if (!/order is locked/.test(await ui(s, 'pmOrderDetailErrorStrip').innerText())) errs.push('the reason is not on the page');
            same(errs, 'status shown', await status(s), 'CRTD');
            if (!(await ui(s, 'pmOrderReleaseBtn').isEnabled())) errs.push('Release is off after a refusal');
            return errs;
        }
    },
    {
        name: 'Completion saved but not read back: a message box says so and the order is read again',
        answers: { tecoOrder: NOT_RELOADED },
        run: async (s, net) => {
            const errs = [];
            const reads = net.reads.getDetail;
            net.order = order('TECO');
            await click(s, 'pmOrderTecoBtn');
            await pressBoxButton(s, 'OK');
            await errorBox(s, errs, /SAP saved the change/);
            same(errs, 'requests', net.writes.length, 1);
            same(errs, 'reads of the order after it', net.reads.getDetail - reads, 1);
            same(errs, 'status shown', await status(s), 'TECO');
            return errs;
        }
    },
    {
        name: 'Cost center: empty is refused here, a value is sent once in capitals and the button goes',
        answers: { maintainAccountAssignment: order('CRTD', { costCenter: '10112021AB' }) },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmOrderCostCenterBtn');
            await click(s, 'pmSetCostCenterSaveBtn');
            same(errs, 'requests with an empty field', net.writes.length, 0);
            await input(s, 'pmSetCostCenterInput').fill('10112021ab');
            await click(s, 'pmSetCostCenterSaveBtn');
            same(errs, 'requests', net.writes.map((w) => w.body), [{ maintenanceOrder: ORDER, costCenter: '10112021AB' }]);
            if (await shown(s, 'pmMaintainCostCenterDialog')) errs.push('the dialog is still open');
            if (await shown(s, 'pmOrderCostCenterBtn')) errs.push('the button is still there although a cost center is set');
            return errs;
        }
    },
    {
        name: 'Cost center not confirmed by SAP: message box, order read again, Save is off',
        answers: { maintainAccountAssignment: NOT_CONFIRMED },
        run: async (s, net) => {
            const errs = [];
            const reads = net.reads.getDetail;
            await click(s, 'pmOrderCostCenterBtn');
            await input(s, 'pmSetCostCenterInput').fill('1011202101');
            await click(s, 'pmSetCostCenterSaveBtn');
            await errorBox(s, errs, /NOT confirmed/);
            await pressBoxButton(s, 'Close');
            same(errs, 'reads of the order after it', net.reads.getDetail - reads, 1);
            if (await ui(s, 'pmSetCostCenterSaveBtn').isEnabled()) errs.push('Save is still on');
            same(errs, 'requests', net.writes.length, 1);
            return errs;
        }
    },
    {
        name: 'Operation: next number is proposed, a missing text is refused here, then one request with a key',
        answers: { addOperation: order('CRTD', { operations: [...order().operations, operation20] }) },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmAddOperationBtn');
            same(errs, 'proposed number', await input(s, 'pmAddOpNumber').inputValue(), '0020');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests without a text', net.writes.length, 0);
            await input(s, 'pmAddOpDesc').fill('New seal');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests', net.writes.map((w) => w.body), [{ input: {
                maintenanceOrder: ORDER, operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'New seal'
            } }]);
            if (net.writes[0] && !net.writes[0].key) errs.push('no Idempotency-Key');
            same(errs, 'operations shown', await rows(s, 'pmOrderOperationsTable'), 2);
            if (await shown(s, 'pmAddOperationDialog')) errs.push('the dialog is still open');
            return errs;
        }
    },
    {
        name: 'Operation refused by SAP: the input stays, and sending again uses the same key',
        answers: { addOperation: REFUSED },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmAddOperationBtn');
            await input(s, 'pmAddOpDesc').fill('New seal');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'text kept', await input(s, 'pmAddOpDesc').inputValue(), 'New seal');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests', net.writes.length, 2);
            if (new Set(net.writes.map((w) => w.key)).size !== 1) errs.push('the second request has another key');
            return errs;
        }
    },
    {
        name: 'Operation not confirmed by SAP: dialog closes, order is read again, opening it again asks first',
        answers: { addOperation: NOT_CONFIRMED },
        run: async (s, net) => {
            const errs = [];
            const reads = net.reads.getDetail;
            await click(s, 'pmAddOperationBtn');
            await input(s, 'pmAddOpDesc').fill('New seal');
            await click(s, 'pmAddOpSubmitBtn');
            await errorBox(s, errs, /NOT confirmed/);
            await pressBoxButton(s, 'Close');
            if (await shown(s, 'pmAddOperationDialog')) errs.push('the dialog is still open');
            same(errs, 'reads of the order after it', net.reads.getDetail - reads, 1);
            await click(s, 'pmAddOperationBtn');
            const box = await resultBox(s.page, 5000);
            if (box.type !== 'warning') errs.push(`expected a question before the dialog opens, got ${box.type} "${box.text}"`);
            await pressBoxButton(s, 'No');
            if (await shown(s, 'pmAddOperationDialog')) errs.push('the dialog opened after No');
            same(errs, 'requests', net.writes.length, 1);
            return errs;
        }
    },
    {
        name: 'Component: a missing material is refused here, then one request with the quantity as a number',
        answers: { addComponent: order('CRTD', { components: [component10] }) },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmAddComponentBtn');
            await click(s, 'pmAddCompSubmitBtn');
            same(errs, 'requests without a material', net.writes.length, 0);
            await input(s, 'pmAddCompMaterial').fill('E2E-MAT');
            await input(s, 'pmAddCompQty').fill('2.5');
            await input(s, 'pmAddCompUnit').fill('KG');
            await click(s, 'pmAddCompSubmitBtn');
            same(errs, 'requests', net.writes.map((w) => w.body), [{ input: {
                maintenanceOrder: ORDER, operation: '0010', product: 'E2E-MAT', requiredQuantity: 2.5, unit: 'KG', plant: '1120', storageLocation: '', itemCategory: 'L'
            } }]);
            if (net.writes[0] && !net.writes[0].key) errs.push('no Idempotency-Key');
            same(errs, 'components shown', await rows(s, 'pmOrderComponentsTable'), 1);
            return errs;
        }
    },
    {
        name: 'Component refused by SAP: the reason is in the dialog and the input stays',
        answers: { addComponent: REFUSED },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmAddComponentBtn');
            await input(s, 'pmAddCompMaterial').fill('E2E-MAT');
            await input(s, 'pmAddCompUnit').fill('KG');
            await click(s, 'pmAddCompSubmitBtn');
            same(errs, 'requests', net.writes.length, 1);
            if (!/order is locked/.test(await ui(s, 'pmAddComponentDialog').innerText())) errs.push('the reason is not in the dialog');
            same(errs, 'material kept', await input(s, 'pmAddCompMaterial').inputValue(), 'E2E-MAT');
            return errs;
        }
    },
    {
        name: 'A completed order offers no change',
        order: order('TECO'),
        run: async (s) => {
            const open = [];
            for (const id of ['pmOrderReleaseBtn', 'pmOrderScheduleBtn', 'pmOrderTecoBtn', 'pmOrderCostCenterBtn', 'pmAddOperationBtn', 'pmAddComponentBtn']) {
                if (await shown(s, id)) open.push(id);
            }
            return open.length ? [`still offered: ${open.join(', ')}`] : [];
        }
    },
    {
        name: 'Drawing upload: no file is refused here, a file is sent once with a key, an unattached one gives a warning',
        answers: { uploadDrawing: { ...drawing('PENDING'), orderAttached: false } },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmUploadDrawingBtn');
            const upload = s.page.locator('.sapMDialog').last().getByRole('button', { name: 'Upload', exact: true });
            await upload.click();
            same(errs, 'requests without a file', net.writes.length, 0);
            await s.page.locator('input[type=file]').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
            await s.page.locator('.sapMDialog').last().locator('input[maxlength="80"]').fill('E2E supplier');
            await s.settle();
            await upload.click();
            await s.settle();
            same(errs, 'requests', net.writes.length, 1);
            const sent = ((net.writes[0] || {}).body || {}).input || {};
            same(errs, 'file name sent', sent.fileName, 'a.pdf');
            if (!/^data:application\/pdf;base64,/.test(sent.contentBase64 || '')) errs.push('the file content is missing');
            if (net.writes[0] && !net.writes[0].key) errs.push('no Idempotency-Key');
            const box = await resultBox(s.page, 5000);
            if (box.type !== 'warning' || !box.text.includes('DOC-1')) errs.push(`expected a warning naming the document, got ${box.type} "${box.text}"`);
            return errs;
        }
    },
    ...[['Approve', 'APPROVED'], ['Reject', 'REJECTED']].map(([button, decision]) => ({
        name: `Drawing: ${button} sends one decision and the list is read again`,
        drawings: [drawing('PENDING')],
        answers: { reviewDrawing: drawing(decision) },
        run: async (s, net) => {
            const errs = [];
            const reads = net.reads.listDrawings;
            await ui(s, 'pmOrderDrawingsTable').getByRole('button', { name: button, exact: true }).click();
            await s.settle();
            same(errs, 'requests', net.writes.map((w) => [w.body.drawingId, w.body.decision]), [[DRAWING_ID, decision]]);
            same(errs, 'reads of the list after it', net.reads.listDrawings - reads, 1);
            return errs;
        }
    }))
];

/** Answers the whole service from the case; an action without an answer in the case fails the case. */
function mockService(page, c) {
    const net = { order: c.order || order(), writes: [], reads: {}, unexpected: [] };
    return page.route((url) => url.pathname.startsWith(SERVICE) && !url.pathname.endsWith('$metadata'), (route) => {
        const req = route.request();
        const name = decodeURIComponent(new URL(req.url()).pathname).slice(SERVICE.length).split('(')[0];
        if (req.method() === 'GET') {
            net.reads[name] = (net.reads[name] || 0) + 1;
            return route.fulfill(json(200, name === 'getDetail' ? net.order : { value: name === 'listDrawings' ? c.drawings || [] : [] }));
        }
        net.writes.push({ action: name, body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
        const answer = (c.answers || {})[name];
        if (!answer) { net.unexpected.push(name); return route.fulfill(json(500, { error: { code: '500', message: `not mocked: ${name}` } })); }
        return route.fulfill(answer.message ? json(answer.status, { error: { code: answer.code, message: answer.message } }) : json(200, answer));
    }).then(() => net);
}

async function verifyMaintenanceActions(options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    console.log('\n=== Changes on the maintenance order page (write guard on; every answer mocked) ===');
    const errors = [];
    const details = [];
    for (const c of CASES) {
        const s = await openSession({ baseUrl });
        let errs;
        try {
            const net = await mockService(s.page, c);
            await openHash(s, `pm/maintenance-orders/${ORDER}`);
            await ui(s, 'pmOrderDetailStatus').waitFor({ state: 'visible', timeout: 15000 });
            errs = await c.run(s, net);
            net.unexpected.forEach((a) => errs.push(`unexpected request ${a}`));
            s.consoleErrors.filter((e) => /^(PAGEERROR|CONTRACT)/.test(e)).forEach((e) => errs.push(e));
            s.blocked.forEach((b) => errs.push(`write guard blocked ${b.reason}`));
        } catch (err) {
            errs = [`${err.name}: ${err.message.split('\n')[0]}`];
        } finally {
            await s.close();
        }
        console.log(`  [${errs.length ? 'FAIL' : 'PASS'}] ${c.name}`);
        errs.forEach((e) => console.log(`      - ${e}`));
        details.push({ case: c.name, status: errs.length ? 'FAIL' : 'PASS', errors: errs });
        errs.forEach((e) => errors.push(`${c.name}: ${e}`));
    }
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

if (require.main === module) {
    verifyMaintenanceActions().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyMaintenanceActions };
