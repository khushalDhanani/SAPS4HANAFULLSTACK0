/**
 * Unit Tests for OrdersDueForDelivery Controller - Delivery Without Reference Dialog & Actions
 * (OrdersDueForDelivery.controller.js)
 */

const { setupOrdersDueEnvironment } = require('./ordersDueTestHelper');

describe('OrdersDueForDelivery Controller - Delivery Without Reference Dialog & Actions', () => {
    let env;
    let controller;
    let mockView;
    let MockMessageBox;
    let MockOutboundDeliveryService;

    const fillDialog = () => {
        const model = mockView.getModel('deliveryNoRefDialog');
        Object.entries({
            '/shippingPoint': '1104', '/plant': '1110', '/storageLocation': 'FG01', '/shipToParty': '10135',
            '/items': [{ itemNo: '000010', material: 'M1', quantity: 1, uom: 'KG' }]
        }).forEach(([path, value]) => model.setProperty(path, value));
    };

    const flushLocal = () => new Promise((resolve) => setTimeout(resolve, 0));

    beforeAll(() => {
        env = setupOrdersDueEnvironment();
        MockMessageBox = env.MockMessageBox;
        MockOutboundDeliveryService = env.MockOutboundDeliveryService;
    });

    afterAll(() => {
        env.restore();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        const ctx = env.createTestContext();
        controller = ctx.controller;
        mockView = ctx.mockView;
    });

    test('delivery without reference: turns submit off and sends nothing more, until the dialog is reopened', async () => {
        controller.onInit();
        MockOutboundDeliveryService.createOutboundDelivery.mockReset();
        const model = mockView.getModel('deliveryNoRefDialog');
        model.setProperty('/submitBlocked', true);

        controller.onConfirmCreateDeliveryNoRef();
        await flushLocal();
        expect(MockOutboundDeliveryService.createDeliveryWithoutRef).not.toHaveBeenCalled();

        controller._pCreateDeliveryNoRefDialog = Promise.resolve({ open: jest.fn() });
        controller.onOpenCreateDeliveryNoRefDialog();
        expect(model.getProperty('/submitBlocked')).toBe(false);
    });

    test('delivery without reference: a repeat sends the same key, a reopened dialog a new one', async () => {
        controller.onInit();
        controller._pCreateDeliveryNoRefDialog = Promise.resolve({ open: jest.fn(), close: jest.fn() });
        const send = MockOutboundDeliveryService.createDeliveryWithoutRef;
        send.mockRejectedValue(new Error('Material is blocked'));
        for (const reopen of [true, false, true]) {
            if (reopen) controller.onOpenCreateDeliveryNoRefDialog();
            fillDialog();
            controller.onConfirmCreateDeliveryNoRef();
            await flushLocal();
        }
        const keys = send.mock.calls.map(([params]) => params.idempotencyKey);
        send.mockReset();
        expect(keys[0]).toMatch(/^le-dnr-/);
        expect(keys[1]).toBe(keys[0]);
        expect(keys[2]).not.toBe(keys[0]);
    });

    test('onOpenCreateDeliveryNoRefDialog clears values left over from the last use', () => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryNoRefDialog');
        dialogModel.setProperty('/salesOrg', '1000');
        dialogModel.setProperty('/distChannel', '14');
        dialogModel.setProperty('/division', '00');
        dialogModel.setProperty('/busy', true);
        dialogModel.setProperty('/items', [{ itemNo: '000010' }, { itemNo: '000020' }, { itemNo: '000030' }]);
        controller._pCreateDeliveryNoRefDialog = Promise.resolve({ open: jest.fn() });

        controller.onOpenCreateDeliveryNoRefDialog();

        // No guessed sales area: the server posts these values as typed.
        expect(dialogModel.getProperty('/salesOrg')).toBe('');
        expect(dialogModel.getProperty('/distChannel')).toBe('');
        expect(dialogModel.getProperty('/division')).toBe('');
        expect(dialogModel.getProperty('/busy')).toBe(false);
        for (const path of ['/shippingPoint', '/plant', '/storageLocation', '/shipToParty']) expect(dialogModel.getProperty(path)).toBe('');
        expect(dialogModel.getProperty('/items')).toEqual([{ itemNo: '000010', material: '', quantity: '', uom: '' }]);
    });

    test('onAddDeliveryNoRefItem adds a new line item with incremented item number', () => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryNoRefDialog');
        expect(dialogModel.getProperty('/items')).toHaveLength(1);

        controller.onAddDeliveryNoRefItem();

        const items = dialogModel.getProperty('/items');
        expect(items).toHaveLength(2);
        expect(items[1]).toEqual({ itemNo: '000020', material: '', quantity: '', uom: '' });
    });

    test('onDeleteDeliveryNoRefItem deletes the line item of the pressed row', () => {
        controller.onInit();
        controller.onAddDeliveryNoRefItem();
        const dialogModel = mockView.getModel('deliveryNoRefDialog');
        expect(dialogModel.getProperty('/items')).toHaveLength(2);

        const mockEvent = {
            getSource: () => ({
                getBindingContext: () => ({
                    getPath: () => '/items/0'
                })
            })
        };

        controller.onDeleteDeliveryNoRefItem(mockEvent);
        expect(dialogModel.getProperty('/items').map((item) => item.itemNo)).toEqual(['000020']);
    });

    test('onDeleteDeliveryNoRefItem warns and prevents deletion if only one item remains', () => {
        controller.onInit();
        const mockEvent = {
            getSource: () => ({
                getBindingContext: () => ({
                    getPath: () => '/items/0'
                })
            })
        };

        controller.onDeleteDeliveryNoRefItem(mockEvent);
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('At least one line item is required'));
        expect(mockView.getModel('deliveryNoRefDialog').getProperty('/items')).toHaveLength(1);
    });

    test('onConfirmCreateDeliveryNoRef validates required fields', () => {
        controller.onInit();
        fillDialog();
        const dialogModel = mockView.getModel('deliveryNoRefDialog');
        dialogModel.setProperty('/shippingPoint', '');

        controller.onConfirmCreateDeliveryNoRef();
        expect(MockMessageBox.error).toHaveBeenCalled();
        expect(MockOutboundDeliveryService.createDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test.each([
        ['an item without quantity', { material: 'M2', quantity: '', uom: 'KG' }],
        ['an item with quantity 0', { material: 'M2', quantity: 0, uom: 'KG' }],
        ['an item without material', { material: ' ', quantity: 1, uom: 'KG' }],
        ['an item without unit', { material: 'M2', quantity: 1, uom: '' }]
    ])('onConfirmCreateDeliveryNoRef sends nothing with %s next to a complete one', (_name, item) => {
        controller.onInit();
        fillDialog();
        mockView.getModel('deliveryNoRefDialog').setProperty('/items', [{ material: 'M1', quantity: 1, uom: 'KG' }, item]);

        controller.onConfirmCreateDeliveryNoRef();

        expect(MockMessageBox.error).toHaveBeenCalled();
        expect(MockOutboundDeliveryService.createDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('onConfirmCreateDeliveryNoRef turns submit off after a not-confirmed answer', async () => {
        controller.onInit();
        fillDialog();
        MockMessageBox.error.mockClear();
        MockOutboundDeliveryService.createDeliveryWithoutRef.mockClear();
        MockOutboundDeliveryService.createDeliveryWithoutRef.mockRejectedValueOnce(
            new Error('SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again.')
        );

        controller.onConfirmCreateDeliveryNoRef();
        await flushLocal();

        expect(mockView.getModel('deliveryNoRefDialog').getProperty('/submitBlocked')).toBe(true);
        expect(MockMessageBox.error.mock.calls[0][0]).toContain('Create is turned off');

        controller.onConfirmCreateDeliveryNoRef();

        expect(MockOutboundDeliveryService.createDeliveryWithoutRef).toHaveBeenCalledTimes(1);
    });

    test('onConfirmCreateDeliveryNoRef creates delivery and updates follow-up panel', async () => {
        controller.onInit();
        fillDialog();
        controller.onCancelCreateDeliveryNoRef = jest.fn();
        controller.onRefresh = jest.fn();
        controller.onLoadDeliveryStatus = jest.fn();

        MockOutboundDeliveryService.createDeliveryWithoutRef.mockResolvedValueOnce({ OutboundDelivery: '80000059' });

        await controller.onConfirmCreateDeliveryNoRef();

        expect(MockOutboundDeliveryService.createDeliveryWithoutRef).toHaveBeenCalledWith(expect.objectContaining({
            shippingPoint: '1104',
            deliveryType: 'LO2',
            plant: '1110',
            storageLocation: 'FG01',
            shipToParty: '10135'
        }));
        expect(controller.onCancelCreateDeliveryNoRef).toHaveBeenCalled();
        expect(mockView.getModel('deliveryFollowUp').getProperty('/delivery')).toBe('80000059');
        expect(controller.onLoadDeliveryStatus).toHaveBeenCalled();
        expect(MockMessageBox.success).toHaveBeenCalledWith(
            expect.stringContaining('80000059'),
            expect.any(Object)
        );
    });
});
