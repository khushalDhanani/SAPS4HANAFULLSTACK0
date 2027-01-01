'use strict';
/* global window */

/**
 * Changes on the maintenance order page (pm/maintenance-orders/{orderId}), write guard on. Every answer of
 * /odata/v4/maintenance-order is MOCKED, so this proves the screen only, never SAP:
 * release, schedule and technical completion (question, one request, result, refusal, not read back), cost center,
 * operation, component, drawings from SAP, drawing upload and review, a completed order that offers no change, and the create form: a late answer, and what a notification or equipment fills;
 * approval of external work: its status on the order, the list of waiting requisitions, one approval, a refusal and an unconfirmed one.
 */

const { openHash } = require('../support/screenCheck');
const { pressBoxButton, resultBox } = require('../support/actionRoundTrip');
const { ui, input, shown, click, rows, same, errorBox, runMockedCases } = require('../support/mockedActions');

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

// As the server derives them from the whole status codes.
const statusFields = (codes) => ({
    isReleased: codes.includes('REL'),
    componentsAllowed: codes.includes('REL') && !['TECO', 'CLSD', 'LKD', 'DLFL'].some((c) => codes.includes(c)),
    statusState: codes.includes('LKD') || codes.includes('DLFL') ? 'Error' : codes.includes('TECO') ? 'Success' : codes.includes('REL') ? 'Information' : codes.includes('CRTD') ? 'Warning' : 'None'
});
const order = (status = 'CRTD', more = {}) => ({
    maintenanceOrder: ORDER, maintenanceOrderType: 'PM01', maintenanceOrderDesc: 'E2E pump', maintenanceNotification: NOTIFICATION,
    maintenancePlanningPlant: '1120', maintenancePlant: '1120', mainWorkCenter: 'MECH', systemStatusText: status, statusLabel: status || 'No Status', ...statusFields(status.split(' ')),
    costCenter: '', controllingArea: '1000',
    operations: [{ operation: '0010', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'Check pump', status }],
    components: [], ...more
});

const drawing = (status) => ({
    ID: DRAWING_ID, maintenanceOrder: ORDER, tagNumber: 'TAG-1', documentNumber: 'DOC-1', revision: 'A', supplier: 'E2E', fileName: 'a.pdf', status
});

const operation20 = { operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'New seal', status: 'CRTD' };
const component10 = { operation: '0010', component: '0010', product: 'E2E-MAT', requiredQuantity: '2.5', plant: '1120', itemCategory: 'L' };

/** Without the hidden words for screen readers in the lines below it. */
const status = async (s) => (await ui(s, 'pmOrderDetailStatus').innerText()).trim().split('\n')[0];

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

const CREATE = 'pm/maintenance-orders/create';
async function fillCreate(s, text, plant = '1120') {
    const values = { Type: 'ZBDN', Desc: text, Priority: '1', PlanPlant: plant, WorkCenter: 'MECH' };
    for (const [field, value] of Object.entries(values)) {
        await input(s, `inpMaintOrder${field}`).fill(value);
        await input(s, `inpMaintOrder${field}`).press('Tab');
    }
}

const LIST = 'pm/maintenance-orders';
const pending = (purchaseRequisition, more) => ({
    maintenanceOrder: ORDER, operation: '0020', description: 'New seal', plant: '1120', purchaseRequisition, itemCount: 1, totalValue: '30,000.00 INR',
    purchasingGroup: '131', purchasingGroupName: 'Buyer A', createdByName: 'E2E Maker', createdOn: '2026-12-29', waitingDays: 2, ownRequisition: false, ...more
});
const PENDING = [pending('10000001'), pending('10000002', { ownRequisition: true }), pending('10000003', { totalValue: '' })];
const approvals = (net) => net.writes.filter((w) => w.action === 'approveRequisition');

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
            await s.settle();
            same(errs, 'proposed number', (await ui(s, 'pmAddOpNumber').innerText()).trim().split('\n')[0], '0020');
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
        name: 'External operation: PM02 shows the purchasing fields with proposals and names, and sends them once',
        answers: { addOperation: order('CRTD', { operations: [...order().operations, { ...operation20, controlKey: 'PM02' }] }) },
        run: async (s, net) => {
            const errs = [];
            const key = async (value) => { await input(s, 'pmAddOpCtrlKey').fill(value); await input(s, 'pmAddOpCtrlKey').press('Tab'); await s.settle(); };
            await click(s, 'pmAddOperationBtn');
            same(errs, 'purchasing group with PM01', await shown(s, 'pmAddOpPurchGroup'), false);
            same(errs, 'approval note with PM01', await shown(s, 'pmAddOpApprovalNote'), false);
            await input(s, 'pmAddOpDesc').fill('New seal');
            await key('PM02');
            if (!/needs approval/.test(await ui(s, 'pmAddOpApprovalNote').innerText())) errs.push('PM02 does not say that approval is needed');
            same(errs, 'proposals', await Promise.all(['MaterialGroup', 'PurchGroup', 'PurchOrg', 'CostElement', 'Qty', 'Unit', 'Price'].map((f) => input(s, `pmAddOp${f}`).inputValue())),
                ['SERV', '', 'AE01', '609000', '1', '', '']);
            if (!/Services/.test(await ui(s, 'pmAddOpMaterialGroup').innerText())) errs.push('the name of the material group is not shown');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests without a purchasing group', net.writes.length, 0);
            await input(s, 'pmAddOpPurchGroup').pressSequentially('13');
            await s.page.locator('.sapMSuggestionsPopover, .sapMPopover').getByText('Buyer A').first().click({ timeout: 5000 });
            same(errs, 'purchasing group chosen', await input(s, 'pmAddOpPurchGroup').inputValue(), '131');
            await s.settle();
            if (!/Buyer A/.test(await ui(s, 'pmAddOpApprovalNote').innerText())) errs.push('the approval note does not name the purchasing group');
            await input(s, 'pmAddOpUnit').fill('H');
            await input(s, 'pmAddOpUnit').press('Tab');
            await input(s, 'pmAddOpPrice').fill('99.5');
            await input(s, 'pmAddOpPrice').press('Tab');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests', net.writes.map((w) => w.body), [{ input: {
                maintenanceOrder: ORDER, operation: '0020', controlKey: 'PM02', workCenter: 'MECH', plant: '1120', description: 'New seal',
                quantity: 1, unit: 'H', materialGroup: 'SERV', purchasingGroup: '131', purchasingOrganization: 'AE01', costElement: '609000', price: 99.5, currency: 'INR'
            } }]);
            if (await shown(s, 'pmAddOperationDialog')) errs.push('the dialog is still open');
            await click(s, 'pmAddOperationBtn');
            same(errs, 'purchasing group in a new dialog', await shown(s, 'pmAddOpPurchGroup'), false);
            return errs;
        }
    },
    {
        name: 'External services: PM03 shows service lines, a service brings its text and unit, and both lines are sent once',
        answers: { addOperation: order('CRTD', { operations: [...order().operations, { ...operation20, controlKey: 'PM03' }] }) },
        run: async (s, net) => {
            const errs = [];
            const table = ui(s, 'pmAddOpServiceLines');
            const cell = (row, column) => table.locator('tbody tr.sapMLIB').nth(row).locator('input').nth(column);
            const fill = async (row, column, value) => { await cell(row, column).fill(value); await cell(row, column).press('Tab'); };
            await click(s, 'pmAddOperationBtn');
            same(errs, 'service lines with PM01', await shown(s, 'pmAddOpServiceLines'), false);
            await input(s, 'pmAddOpDesc').fill('Piping work');
            await input(s, 'pmAddOpCtrlKey').fill('PM03');
            await input(s, 'pmAddOpCtrlKey').press('Tab');
            await s.settle();
            same(errs, 'cost element with PM03', await shown(s, 'pmAddOpCostElement'), false);
            await input(s, 'pmAddOpPurchGroup').fill('131');
            await input(s, 'pmAddOpPurchGroup').press('Tab');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests with an empty line', net.writes.length, 0);
            await cell(0, 0).press('F4');
            await s.page.getByText('E2E Pipeline').last().click();
            await s.settle();
            same(errs, 'line of the service', await Promise.all([0, 1, 3, 5].map((c) => cell(0, c).inputValue())), ['3000203', 'E2E Pipeline', 'M3', '']);
            await fill(0, 4, '12.5');
            await click(s, 'pmAddOpAddLineBtn');
            await fill(1, 1, 'Cleaning');
            await fill(1, 2, '2');
            await fill(1, 4, '3');
            await click(s, 'pmAddOpSubmitBtn');
            same(errs, 'requests', net.writes.map((w) => w.body), [{ input: {
                maintenanceOrder: ORDER, operation: '0020', controlKey: 'PM03', workCenter: 'MECH', plant: '1120', description: 'Piping work',
                materialGroup: 'SERV', purchasingGroup: '131', purchasingOrganization: 'AE01',
                serviceLines: [
                    { service: '3000203', shortText: 'E2E Pipeline', quantity: 1, unit: 'M3', price: 12.5, glAccount: '' },
                    { service: '', shortText: 'Cleaning', quantity: 2, unit: 'NOS', price: 3, glAccount: '609000' }
                ]
            } }]);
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
        order: order('REL'),
        answers: { addComponent: order('REL', { components: [component10] }) },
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
        order: order('REL'),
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
        name: 'Gate pass: proposes plant and locations, sends the selected parts once and shows the reservation',
        order: order('REL', { components: [component10] }),
        gatePass: { reservation: '', receivingPlant: '1520', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01', items: [
            { item: '0001', material: 'E2E-MAT', description: 'Bearing', quantity: 2.5, unit: 'KG', plant: '1520', storageLocation: 'FB01', reason: '' },
            { item: '0002', material: 'E2E-STOCK', description: 'Bolt', quantity: 4, unit: 'EA', plant: '1520', storageLocation: 'FB01', reason: '' },
            { item: '0003', material: 'E2E-ELSE', description: 'Plate', quantity: 1, unit: 'EA', plant: '1130', storageLocation: '', reason: 'PLANT' }
        ] },
        answers: { requestGatePass: { reservation: '536300' } },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmGatePassBtn');
            const text = await ui(s, 'pmGatePassDialog').innerText();
            [/E2E-MAT/, /2\.5 KG/, /not used in plant 1520/, /already in stock there/, /Fabrication/, /Main plant/].filter((r) => !r.test(text)).forEach((r) => errs.push(`the dialog does not show ${r}`));
            const boxes = ui(s, 'pmGatePassTable').locator('tbody [role="checkbox"]');
            same(errs, 'selected parts', await boxes.evaluateAll((l) => l.map((b) => [b.getAttribute('aria-checked'), b.getAttribute('aria-disabled') === 'true'])), [['true', false], ['true', false], ['false', true]]);
            await boxes.nth(1).click();
            await input(s, 'pmGatePassLocation').fill('');
            await click(s, 'pmGatePassSubmitBtn');
            same(errs, 'requests without a location', net.writes.length, 0);
            await input(s, 'pmGatePassLocation').fill('MT01');
            await input(s, 'pmGatePassLocation').press('Tab');
            await click(s, 'pmGatePassSubmitBtn');
            same(errs, 'requests', net.writes.map((w) => [w.action, w.body]), [['requestGatePass', { input: { maintenanceOrder: ORDER, sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'MT01', items: ['0001'] } }]]);
            if (net.writes[0] && !net.writes[0].key) errs.push('no Idempotency-Key');
            if (!/536300/.test(await s.page.locator('.sapMMessageBox').last().innerText())) errs.push('the reservation number is not shown');
            return errs;
        }
    },
    {
        name: 'Gate pass: an open request is named and nothing can be sent; the button is off before the release',
        order: order('REL', { components: [component10] }),
        gatePass: { reservation: '536299', receivingPlant: '1520', storageLocation: 'FB01', items: [{ item: '0001', material: 'E2E-MAT', quantity: 1, unit: 'KG', plant: '1120', reason: '' }] },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmGatePassBtn');
            if (!/536299/.test(await ui(s, 'pmGatePassOpenRequest').innerText())) errs.push('the open reservation is not named');
            same(errs, 'Request', await ui(s, 'pmGatePassSubmitBtn').isEnabled(), false);
            await click(s, 'pmGatePassCancelBtn');
            net.order = order('CRTD', { components: [component10] });
            await s.page.reload();
            await ui(s, 'pmGatePassBtn').waitFor({ state: 'visible', timeout: 15000 });
            await s.settle();
            same(errs, 'button before the release', await ui(s, 'pmGatePassBtn').isEnabled(), false);
            same(errs, 'requests', net.writes.length, 0);
            return errs;
        }
    },
    {
        name: 'Component: off until the order is released, then on without a new read',
        answers: { releaseOrder: order('REL') },
        run: async (s, net) => {
            const errs = [];
            same(errs, 'Add Component before', await ui(s, 'pmAddComponentBtn').isEnabled(), false);
            same(errs, 'Add Operation before', await ui(s, 'pmAddOperationBtn').isEnabled(), true);
            if (!/Release the order first/.test(await ui(s, 'pmAddComponentReason').innerText())) errs.push('the reason is not shown');
            const reads = net.reads.getDetail;
            await click(s, 'pmOrderReleaseBtn');
            await pressBoxButton(s, 'OK');
            same(errs, 'reads of the order', net.reads.getDetail, reads);
            same(errs, 'reason after', await shown(s, 'pmAddComponentReason'), false);
            await click(s, 'pmAddComponentBtn');
            same(errs, 'dialog', await shown(s, 'pmAddComponentDialog'), true);
            return errs;
        }
    },
    ...[
        ['PREL without REL is not released', 'CRTD MANC PREL', true, 'Release the order first', 'Warning'],
        ['a locked order gives its status as the reason', 'REL LKD', false, 'REL LKD', 'Error'],
        ['an order without a status says so', '', true, 'The order status could not be read', 'None']
    ].map(([name, codes, release, reason, state]) => ({
        name: `Component: ${name}`,
        order: order(codes),
        run: async (s) => {
            const errs = [];
            same(errs, 'Release offered', await shown(s, 'pmOrderReleaseBtn'), release);
            same(errs, 'Add Component', await ui(s, 'pmAddComponentBtn').isEnabled(), false);
            const text = await ui(s, 'pmAddComponentReason').innerText();
            if (!text.includes(reason)) errs.push(`reason "${text}", expected "${reason}"`);
            const css = await ui(s, 'pmOrderDetailStatus').getAttribute('class');
            if (!css.split(' ').includes(`sapMObjStatus${state}`)) errs.push(`status colour "${css}", expected ${state}`);
            return errs;
        }
    })),
    {
        name: 'Component: the material search starts in "Plant Materials", says when it shows only the first 25, needs a plant, and takes a suggestion',
        order: order('REL'),
        materials: Array.from({ length: 25 }, (_, i) => ({ code: `E2E-${i}`, name: 'Bearing', plant: '1120', source: 'Plant 1120', unit: 'KG' })),
        run: async (s, net) => {
            const errs = [];
            const urls = [];
            s.page.on('request', (r) => { if (r.url().includes('/searchMaterials(')) urls.push(decodeURIComponent(r.url())); });
            await click(s, 'pmAddComponentBtn');
            const sources = (await ui(s, 'pmAddCompMaterialScope').innerText()).trim().split(/\s*\n\s*/);
            same(errs, 'sources', sources, ['Plant Materials', 'Order & BOM']);
            await ui(s, 'pmAddCompMaterial').locator('[id$="-vhi"]').click();
            await s.settle();
            const list = s.page.locator('.sapMDialog').last();
            if (!/first 25/.test(await list.innerText())) errs.push('the title does not name the first 25');
            if (urls.length !== 1 || !/scope='PLANT'/.test(urls[0])) errs.push(`requests: ${urls.join(' ')}`);
            await list.getByText('E2E-3', { exact: true }).click();
            await s.settle();
            same(errs, 'material', await input(s, 'pmAddCompMaterial').inputValue(), 'E2E-3');
            await input(s, 'pmAddCompPlant').fill('');
            await s.settle();
            await ui(s, 'pmAddCompMaterial').locator('[id$="-vhi"]').click();
            await s.settle();
            same(errs, 'requests without a plant', net.reads.searchMaterials, 1);
            if (!await s.page.getByText('Select a plant first').first().isVisible()) errs.push('the plant is not asked for');
            await input(s, 'pmAddCompPlant').fill('1120');
            await input(s, 'pmAddCompPlant').press('Tab');
            await s.settle();
            same(errs, 'field is red with a plant', await ui(s, 'pmAddCompMaterial').locator('.sapMInputBaseContentWrapperError').count(), 0);
            await input(s, 'pmAddCompMaterial').fill('');
            await input(s, 'pmAddCompUnit').fill('');
            await input(s, 'pmAddCompMaterial').pressSequentially('BEA');
            await s.page.waitForTimeout(400);
            await s.settle();
            await s.page.locator('.sapMSuggestionsPopover, .sapMSuggestionPopup').getByText('E2E-7', { exact: true }).first().click();
            await s.settle();
            same(errs, 'suggestion chosen', [await input(s, 'pmAddCompMaterial').inputValue(), await input(s, 'pmAddCompUnit').inputValue()], ['E2E-7', 'KG']);
            return errs;
        }
    },
    {
        name: 'Component: a failed material search says why in the window and at the field, until the field is emptied',
        order: order('REL'),
        materialError: { status: 400, code: 'E2E', message: 'MARA cannot be read' },
        run: async (s) => {
            const errs = [];
            const red = () => ui(s, 'pmAddCompMaterial').locator('.sapMInputBaseContentWrapperError').count();
            await click(s, 'pmAddComponentBtn');
            await ui(s, 'pmAddCompMaterial').locator('[id$="-vhi"]').click();
            await s.settle();
            const list = s.page.locator('.sapMDialog').last();
            if (!/MARA cannot be read/.test(await list.innerText())) errs.push('the reason is not in the window');
            await list.getByRole('button', { name: 'Cancel', exact: true }).click();
            await s.settle();
            await input(s, 'pmAddCompMaterial').pressSequentially('BEA');
            await s.page.waitForTimeout(400);
            await s.settle();
            same(errs, 'field is red after the failure', await red(), 1);
            await input(s, 'pmAddCompMaterial').fill('');
            await s.settle();
            same(errs, 'field is red when empty', await red(), 0);
            return errs;
        }
    },
    ...['TECO', 'TECO DLFL'].map((codes) => ({
        name: `A completed order (${codes}) offers no change, and there is no Partners section`,
        order: order(codes),
        run: async (s) => {
            const open = [];
            for (const id of ['pmOrderReleaseBtn', 'pmOrderScheduleBtn', 'pmOrderTecoBtn', 'pmOrderCostCenterBtn', 'pmAddOperationBtn', 'pmAddComponentBtn', 'pmAddComponentReason', 'pmOrderPartnersSection']) {
                if (await shown(s, id)) open.push(id);
            }
            return open.length ? [`still offered: ${open.join(', ')}`] : [];
        }
    })),
    {
        name: 'Document upload: no file is refused here, a file is sent once with a key, an unattached one gives a warning',
        answers: { uploadDrawing: { ...drawing('PENDING'), orderAttached: false } },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmUploadDrawingBtn');
            const upload = s.page.locator('.sapMDialog').last().getByRole('button', { name: 'Upload', exact: true });
            const alsoEquipment = s.page.getByRole('checkbox', { name: 'Also show on other orders for this equipment' });
            same(errs, 'equipment link without equipment', await alsoEquipment.isEnabled(), false);
            const equipment = s.page.locator('.sapMDialog').last().locator('input[maxlength="18"]');
            await equipment.fill('10000001');
            await equipment.press('Tab');
            same(errs, 'equipment link proposed', await alsoEquipment.isChecked(), false);
            await alsoEquipment.click();
            await upload.click();
            same(errs, 'requests without a file', net.writes.length, 0);
            await s.page.locator('input[type=file]').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
            await s.page.locator('.sapMDialog').last().locator('input[maxlength="80"]').fill('acme');
            await s.page.locator('.sapMDialog').last().locator('input[maxlength="80"]').press('F4');
            await s.page.getByText('E2E Acme Pumps, Surat').last().click();
            await s.settle();
            if (!(await s.page.locator('.sapMDialog').last().innerText()).includes('E2E Acme Pumps, Surat')) errs.push('the name of the picked supplier is not shown');
            await s.settle();
            await upload.click();
            await s.settle();
            same(errs, 'requests', net.writes.length, 1);
            const sent = ((net.writes[0] || {}).body || {}).input || {};
            same(errs, 'file name sent', sent.fileName, 'a.pdf');
            same(errs, 'equipment link sent', sent.linkEquipment, true);
            same(errs, 'supplier sent', sent.supplier, '10300001 E2E Acme Pumps, Surat');
            if (!/^data:application\/pdf;base64,/.test(sent.contentBase64 || '')) errs.push('the file content is missing');
            if (net.writes[0] && !net.writes[0].key) errs.push('no Idempotency-Key');
            const box = await resultBox(s.page, 5000);
            if (box.type !== 'warning' || !box.text.includes('DOC-1')) errs.push(`expected a warning naming the document, got ${box.type} "${box.text}"`);
            return errs;
        }
    },
    {
        name: 'Documents: files in SAP are listed and counted with the uploads; all can be opened, only uploads reviewed',
        drawings: [drawing('PENDING')],
        sapDrawings: { value: [{ documentNumber: '5000000007', revision: '00', linkedTo: 'EQUIPMENT', equipment: '10000001', description: 'E2E pump GA', status: 'WR', documentPart: '000', fileName: 'pump.png', fileId: 'F1' }] },
        sapContent: { fileName: 'pump.png', mimeType: 'image/png', fileExtension: 'PNG', contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' },
        run: async (s, net) => {
            const errs = [];
            const table = ui(s, 'pmOrderDrawingsTable');
            await table.getByText('5000000007').waitFor({ timeout: 5000 });
            const text = await table.innerText();
            ['DOC-1', 'E2E pump GA', 'pump.png', 'In SAP, linked to the equipment'].filter((t) => !text.includes(t)).forEach((t) => errs.push(`not shown: ${t}`));
            same(errs, 'Approve buttons', await table.getByRole('button', { name: 'Approve', exact: true }).count(), 1);
            if (!(await s.page.locator('body').innerText()).includes('Documents (2)')) errs.push('the section does not count both');
            if (await shown(s, 'pmOrderDrawingsError')) errs.push('an error is shown');
            const row = table.locator('tr', { hasText: '5000000007' });
            const [file] = await Promise.all([s.page.waitForEvent('download', { timeout: 5000 }), row.getByRole('button', { name: 'Download', exact: true }).click()]);
            same(errs, 'downloaded file', file.suggestedFilename(), 'pump.png');
            await row.getByRole('button', { name: 'Preview', exact: true }).click();
            await s.page.locator('.sapMDialog img[src^="blob:"], .sapMDialog [style*="blob:"]').first().waitFor({ state: 'attached', timeout: 5000 });
            same(errs, 'files read from SAP', net.reads.getSapDrawingContent, 2);
            return errs;
        }
    },
    {
        name: 'Documents: SAP cannot be read: the reason and the uploads are shown, and no number',
        drawings: [drawing('PENDING')],
        sapDrawings: { failed: { status: 403, code: 'SAP_TABLE_NOT_AUTHORIZED', message: 'E2E simulated: not authorized to read SAP table DRAD' } },
        run: async (s) => {
            const errs = [];
            await ui(s, 'pmOrderDrawingsError').waitFor({ timeout: 5000 });
            if (!(await ui(s, 'pmOrderDrawingsError').innerText()).includes('table DRAD')) errs.push('the reason is missing');
            if (!(await ui(s, 'pmOrderDrawingsTable').innerText()).includes('DOC-1')) errs.push('the upload is not shown');
            if (/Documents \(\d+\)/.test(await s.page.locator('body').innerText())) errs.push('a number is shown although the list is not complete');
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
    })),
    {
        name: 'Create: SAP answers after the next order was started: empty form, new input stays, new key',
        hash: CREATE,
        answers: { createOrder: (net) => net.gate.then(() => ({ maintenanceOrder: ORDER, maintenanceNotification: '' })) },
        run: async (s, net) => {
            const errs = [];
            let answer;
            net.gate = new Promise((resolve) => { answer = resolve; });
            await fillCreate(s, 'E2E first');
            await s.page.locator('[id$="--pmCreateOrderPage"] .sapMPanelExpandable [role="button"]').first().click(); // the optional fields
            await input(s, 'inpMaintOrderEquip').fill('E2E-EQ');
            await input(s, 'inpMaintOrderEquip').press('Tab');
            await ui(s, 'btnMaintOrderSubmit').click();
            // What "Create order" on a notification hands over; no wait for open requests, as SAP is slow here.
            await s.page.evaluate(() => { window.location.hash = '#/pm/maintenance-orders'; });
            await ui(s, 'btnMaintOrderSubmit').waitFor({ state: 'hidden', timeout: 15000 });
            await s.page.evaluate((hash) => new Promise((resolve) => {
                window.sap.ui.require(['sap/ui/core/Component', 'sap/ui/model/json/JSONModel'], (Component, JSONModel) => {
                    Component.registry.forEach((c) => c.setModel(new JSONModel({ code: '10000002', name: 'E2E second', plant: '1130' }), 'pmPrefillOrderNotif'));
                    window.location.hash = `#/${hash}`;
                    resolve();
                });
            }), CREATE);
            await ui(s, 'btnMaintOrderSubmit').waitFor({ state: 'visible', timeout: 15000 });
            answer();
            await s.page.getByText(ORDER).first().waitFor({ timeout: 5000 });
            await s.settle();
            same(errs, 'text and equipment after the late answer',
                [await input(s, 'inpMaintOrderDesc').inputValue(), await input(s, 'inpMaintOrderEquip').inputValue()], ['E2E second', '']);
            if (await shown(s, 'pmCreateOrderSuccessStrip')) errs.push('the first order is shown as the result of the second');
            await fillCreate(s, 'E2E second', '1130');
            await ui(s, 'btnMaintOrderSubmit').click();
            await s.settle();
            same(errs, 'notifications sent', net.writes.map((w) => w.body.input.maintenanceNotification), ['', '10000002']);
            same(errs, 'different keys', new Set(net.writes.map((w) => w.key)).size, 2);
            return errs;
        }
    },
    {
        name: 'Create: a typed notification fills the form, and the order is sent without more input',
        hash: CREATE, proposals: true,
        answers: { createOrder: { maintenanceOrder: ORDER, maintenanceNotification: NOTIFICATION } },
        run: async (s, net) => {
            const errs = [];
            await openOptional(s);
            await input(s, 'inpMaintOrderNotif').fill(NOTIFICATION);
            await input(s, 'inpMaintOrderNotif').press('Tab');
            await s.settle();
            if (!(await ui(s, 'pmCreateOrderFilledStrip').innerText()).includes(NOTIFICATION)) errs.push('the page does not say where the values come from');
            await ui(s, 'btnMaintOrderSubmit').click();
            await s.settle();
            same(errs, 'order sent', net.writes.map((w) => w.body.input), [{
                maintenanceNotification: NOTIFICATION, maintenanceOrderType: 'ZBDN', maintenanceOrderDesc: 'E2E pump leaks', maintenancePlanningPlant: '1120',
                maintenancePlant: '1120', mainWorkCenter: 'MECH', equipment: '20000001', functionalLocation: 'E2E-FL1', maintPriority: '2'
            }]);
            return errs;
        }
    },
    {
        name: 'Create: equipment fills plants, work center and location; the next equipment replaces them; own input stays',
        hash: CREATE, proposals: true,
        run: async (s) => {
            const errs = [];
            const values = () => Promise.all(['PlanPlant', 'MaintPlant', 'WorkCenter', 'FuncLoc'].map((f) => input(s, `inpMaintOrder${f}`).inputValue()));
            const equipment = async (number) => {
                await input(s, 'inpMaintOrderEquip').fill(number);
                await input(s, 'inpMaintOrderEquip').press('Tab');
                await s.settle();
            };
            await openOptional(s);
            await equipment('20000001');
            same(errs, 'first equipment', await values(), ['1120', '1120', 'MECH', 'E2E-FL1']);
            if (!/E2E Works/.test(await s.page.locator('[id$="--pmCreateOrderPage"]').innerText())) errs.push('the name of the plant is not shown');
            await equipment('20000002');
            same(errs, 'next equipment', await values(), ['1130', '1130', 'ELEC', '']);
            await input(s, 'inpMaintOrderWorkCenter').fill('INST');
            await input(s, 'inpMaintOrderWorkCenter').press('Tab');
            await equipment('20000001');
            same(errs, 'own work center after another equipment', await values(), ['1120', '1120', 'INST', 'E2E-FL1']);
            return errs;
        }
    },
    {
        name: 'Approval status: the order shows number, type and status of each requisition, also of a purchased component',
        order: order('REL', {
            operations: ['APPROVED', 'PENDING', 'NONE'].map((approvalStatus, i) => ({ ...operation20, operation: `00${i + 2}0`, controlKey: 'PM02', purchaseRequisition: `1000000${i}`, approvalStatus, requisitionType: i === 2 ? 'NB' : 'ZNB', requisitionTypeWrong: i === 2 })),
            components: [{ ...component10, purchaseRequisition: '10000009', approvalStatus: 'REJECTED' }]
        }),
        run: async (s) => {
            const errs = [];
            const text = await ui(s, 'pmOrderOperationsTable').innerText();
            ['10000000', 'Approved', '10000001', 'Waiting for approval', '10000002', 'No approval set up in SAP', 'Type ZNB', 'Type NB is not ZNB'].filter((t) => !text.includes(t)).forEach((t) => errs.push(`operations do not show ${t}`));
            same(errs, 'warnings about the type', await ui(s, 'pmOrderOperationsTable').getByText('is not ZNB').count(), 1);
            await ui(s, 'pmOrderComponentsTable').scrollIntoViewIfNeeded();
            const parts = await ui(s, 'pmOrderComponentsTable').innerText();
            ['10000009', 'Rejected'].filter((t) => !parts.includes(t)).forEach((t) => errs.push(`components do not show ${t}`));
            return errs;
        }
    },
    {
        name: 'Approvals: the list names value and creator, blocks an own requisition, and approves one after a question',
        hash: LIST,
        answers: { listPendingRequisitions: (net) => ({ value: net.approved ? PENDING.slice(1) : PENDING }), approveRequisition: (net) => { net.approved = true; return { purchaseRequisition: '10000001', approvalStatus: 'APPROVED' }; } },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmPendingApprovalsBtn');
            const table = ui(s, 'pmApprovalsTable');
            const text = await table.innerText();
            ['10000001', '30,000.00 INR', 'E2E Maker', 'Buyer A', '2 days', 'another person must approve it'].filter((t) => !text.includes(t)).forEach((t) => errs.push(`the list does not show ${t}`));
            if (!/ME54N/.test(await ui(s, 'pmApprovalsRejectNote').innerText())) errs.push('the way to reject is not shown');
            const buttons = table.getByRole('button', { name: 'Approve', exact: true });
            same(errs, 'Approve enabled (other, own, no value)', await Promise.all([0, 1, 2].map((i) => buttons.nth(i).isEnabled())), [true, false, false]);
            await buttons.first().click();
            const question = await s.page.locator('.sapMMessageBox').last().innerText();
            ['10000001', '30,000.00 INR', ORDER].filter((q) => !question.includes(q)).forEach((q) => errs.push(`the question does not name ${q}`));
            await pressBoxButton(s, 'Cancel');
            same(errs, 'approvals after Cancel', approvals(net).length, 0);
            await buttons.first().click();
            await pressBoxButton(s, 'OK');
            await s.settle();
            same(errs, 'approvals', approvals(net).map((w) => w.body), [{ input: { maintenanceOrder: ORDER, purchaseRequisition: '10000001', totalValue: '30,000.00 INR' } }]);
            if (!approvals(net)[0]?.key) errs.push('the approval has no key');
            same(errs, 'rows after the approval', await rows(s, 'pmApprovalsTable'), 2);
            return errs;
        }
    },
    ...[['refused by SAP', REFUSED, /order is locked/, 2], ['not confirmed by SAP', NOT_CONFIRMED, /NOT confirmed/, 1]].map(([what, answer, message, sent]) => ({
        name: `Approval ${what}: the reason is shown; ${sent === 1 ? 'the next press asks to check SAP first' : 'it can be tried again'}`,
        hash: LIST,
        answers: { listPendingRequisitions: { value: PENDING }, approveRequisition: answer },
        run: async (s, net) => {
            const errs = [];
            await click(s, 'pmPendingApprovalsBtn');
            const press = async () => { await ui(s, 'pmApprovalsTable').getByRole('button', { name: 'Approve', exact: true }).first().click(); await s.settle(); };
            await press();
            await pressBoxButton(s, 'OK');
            await errorBox(s, errs, message);
            await pressBoxButton(s, 'Close');
            await press();
            if (sent === 1) {
                if (!/checked in SAP/.test(await s.page.locator('.sapMMessageBox').last().innerText())) errs.push('it does not ask whether SAP was checked');
                await pressBoxButton(s, 'No');
            } else {
                await pressBoxButton(s, 'OK');
                await errorBox(s, errs, message);
            }
            same(errs, 'approvals sent', approvals(net).length, sent);
            return errs;
        }
    }))
];

const openOptional = (s) => s.page.locator('[id$="--pmCreateOrderPage"] .sapMPanelExpandable [role="button"]').first().click();
/** What the searches of the create form answer in the cases with `proposals`. */
const PROPOSALS = {
    getValueHelps: { orderTypes: [{ code: 'ZBDN', name: 'Breakdown' }], priorities: [{ code: '2', name: 'High' }], statusOptions: [] },
    searchNotifications: { value: [{ code: NOTIFICATION, notificationType: 'BD', orderType: 'ZBDN', name: 'E2E pump leaks', plant: '1120', equipment: '20000001', functionalLocation: 'E2E-FL1', workCenter: 'MECH', workCenterPlant: '1120', priority: '2' }] },
    searchEquipment: { value: [
        { code: '20000001', name: 'E2E pump', plant: '1120', planningPlant: '1120', workCenter: 'MECH', workCenterPlant: '1120', functionalLocation: 'E2E-FL1', functionalLocationName: 'E2E hall' },
        { code: '20000002', name: 'E2E motor', plant: '1130', planningPlant: '1130', workCenter: 'ELEC', workCenterPlant: '1130', functionalLocation: '' }
    ] },
    searchPlants: { value: [{ code: '1120', name: 'E2E Works' }, { code: '1130', name: 'E2E Other' }] },
    searchWorkCenters: { value: [{ code: 'MECH', name: 'Mechanics' }, { code: 'ELEC', name: 'Electricians' }] }
};

const read = (name, c, net) => {
    if (c.proposals) return PROPOSALS[name] || { value: [] };
    if (name === 'getDetail') return net.order;
    if (name === 'getOperationDefaults') {
        return {
            operation: '0020', controlKey: 'PM01', workCenter: 'MECH', workCenterName: 'Mechanics',
            plant: '1120', plantName: 'E2E Works',
            materialGroup: 'SERV', materialGroupName: 'Services',
            purchasingOrganization: 'AE01', purchasingOrgName: 'AE Purch Org',
            costElement: '609000', costElementName: 'Repairs',
            quantity: 1, currency: 'INR', textLineUnit: 'NOS', textLineGlAccount: '609000'
        };
    }
    if (name === 'getComponentDefaults') {
        return { operation: '0010', plant: '1120', plantName: 'E2E Works', requiredQuantity: 1, itemCategory: 'L' };
    }
    if (name === 'getMaterialDefaults') {
        return { product: '', description: '', unit: '', storageLocation: '', storageLocationName: '' };
    }
    if (name === 'searchMaterials') return c.materialError ? { failed: c.materialError } : { value: c.materials || [] };
    if (name === 'getGatePass') return c.gatePass;
    if (name === 'getSapDrawingContent') return c.sapContent;
    if (name === 'listSapDrawings') return c.sapDrawings || { value: [] };
    if (name === 'searchPlants' && c.gatePass) return { value: [{ code: '1120', name: 'Main plant' }] };
    if (name === 'searchStorageLocations') return { value: [{ code: 'FB01', name: 'Fabrication' }, { code: 'MT01', name: 'Maintenance' }] };
    if (name === 'searchPurchasing') return { value: [{ code: 'SERV', name: 'Services' }, { code: '131', name: 'Buyer A' }, { code: '10300001', name: 'E2E Acme Pumps, Surat' }, { code: '3000203', name: 'E2E Pipeline', unit: 'M3' }] };
    return { value: name === 'listDrawings' ? c.drawings || [] : [] };
};

const verifyMaintenanceActions = (options) => runMockedCases({
    title: 'Changes on the maintenance order page', service: SERVICE, cases: CASES, read,
    prepare: (c, net) => { net.order = c.order || order(); },
    open: async (s, c) => {
        if (c.hash) return openHash(s, c.hash);
        await openHash(s, `pm/maintenance-orders/${ORDER}`);
        await ui(s, 'pmOrderDetailStatus').waitFor({ state: 'visible', timeout: 15000 });
    }
}, options);

if (require.main === module) {
    verifyMaintenanceActions().then((r) => process.exit(r.status === 'PASS' ? 0 : 1));
}

module.exports = { verifyMaintenanceActions };
