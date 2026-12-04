'use strict';

/**
 * The LE caches hold SAP data read with the signed-in user's own SAP credentials, so they are kept per SAP user
 * session: one user's cached read never answers another user (audit 2026-12-04, step 2). Shipping points per plant
 * (TVSTZ) and the sales order approval statuses (SD_F1873_SO_WL_SRV) are the two caches that did not use TtlCache.
 */

const cds = require('@sap/cds');
const { OutboundDeliveryAdapter } = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');

const asUser = (id) => { cds.context = { user: { id, sapSessionId: `sid-${id}` } }; };

describe('LE caches are kept per SAP user session', () => {
    afterEach(() => { cds.context = undefined; });

    test('shipping points read by one user are not served to another', async () => {
        const rfc = { readTable: jest.fn().mockResolvedValue([{ WERKS: '1120', VSTEL: 'WAVG' }]) };
        const adapter = new OutboundDeliveryAdapter({ client: { get: jest.fn(), post: jest.fn() }, rfc });
        adapter.businessConfigResolver = null;

        asUser('USERA');
        expect(await adapter.getShippingPointsForPlant('1120')).toEqual(['WAVG']);
        expect(await adapter.getShippingPointsForPlant('1120')).toEqual(['WAVG']);
        expect(rfc.readTable).toHaveBeenCalledTimes(1);

        asUser('USERB');
        await adapter.getShippingPointsForPlant('1120');
        expect(rfc.readTable).toHaveBeenCalledTimes(2);
    });

    test('approval statuses read by one user are not served to another', async () => {
        const client = {
            get: jest.fn().mockResolvedValue({ status: 200, data: { d: { results: [{ SalesOrder: '100', SalesDocApprovalStatus: 'A' }] } } }),
            post: jest.fn()
        };
        const adapter = new OutboundDeliveryAdapter({ client, rfc: null });

        asUser('USERA');
        expect((await adapter.ordersDue._fetchApprovalStatusMap()).get('100')).toBe('A');
        await adapter.ordersDue._fetchApprovalStatusMap();
        expect(client.get).toHaveBeenCalledTimes(1);

        asUser('USERB');
        await adapter.ordersDue._fetchApprovalStatusMap();
        expect(client.get).toHaveBeenCalledTimes(2);
    });
});
