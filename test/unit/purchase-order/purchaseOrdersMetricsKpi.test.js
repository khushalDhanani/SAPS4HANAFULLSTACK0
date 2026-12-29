'use strict';

/**
 * Unit Tests for Purchase Orders Authentic Procurement KPI Metrics & Table Wiring
 * (PurchaseOrders.controller.js)
 */

const fs = require('fs');
const path = require('path');
const {
    createTestContext
} = require('./purchaseOrdersFilterSortHelper');

describe('PurchaseOrders Controller - Authentic Procurement KPI Metrics & Wiring', () => {
    let controller;
    let mockControls;
    let mockBinding;
    let mockView;
    let mockViewModel;
    let mockODataClient;

    beforeEach(() => {
        const ctx = createTestContext();
        controller = ctx.controller;
        mockControls = ctx.mockControls;
        mockBinding = ctx.mockBinding;
        mockView = ctx.mockView;
        mockViewModel = ctx.mockViewModel;
        mockODataClient = ctx.mockODataClient;
    });

    describe('Authentic Procurement KPI Metrics', () => {
        it('should initialize viewModel with authentic placeholders and no completeRate', () => {
            controller.onInit();
            expect(mockView.setModel).toHaveBeenCalled();
            const oModel = mockView.setModel.mock.calls[0][0];
            expect(oModel.data.totalCount).toBe('-');
            expect(oModel.data.supplierCount).toBe('-');
            expect(oModel.data.completeRate).toBeUndefined();
        });

        it('should read supplierCount from the JSON string that getDashboardMetrics returns in value', async () => {
            mockODataClient.get.mockResolvedValueOnce({ value: JSON.stringify({ supplierCount: 5120, totalCount: 3220 }) });
            await controller._loadServerSupplierCount();

            expect(mockODataClient.get).toHaveBeenCalledWith('/odata/v4/dashboard/getDashboardMetrics()');
            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/supplierCount', 5120);
            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/totalCount', 3220);
        });

        it('should show "-" when getDashboardMetrics reports no supplier count', async () => {
            mockODataClient.get.mockResolvedValueOnce({ value: JSON.stringify({ supplierCount: null, unavailable: ['supplierCount'] }) });
            await controller._loadServerSupplierCount();

            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/supplierCount', '-');
        });

        it('should handle string JSON and string value from server getDashboardMetrics', async () => {
            mockODataClient.get.mockResolvedValueOnce(JSON.stringify({ value: JSON.stringify({ supplierCount: 150 }) }));
            await controller._loadServerSupplierCount();

            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/supplierCount', 150);
        });

        it('should fallback to "-" when server metrics request fails', async () => {
            mockODataClient.get.mockRejectedValueOnce(new Error('Network failure'));
            await controller._loadServerSupplierCount();

            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/totalCount', '-');
            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/supplierCount', '-');
        });

        it('should update displayCount, not the total, from the updateFinished total parameter', () => {
            const oEvent = {
                getSource: jest.fn().mockReturnValue({}),
                getParameter: (sName) => (sName === 'total' ? 2788 : undefined)
            };

            mockViewModel.setProperty.mockClear();
            controller._updateKpiMetrics(oEvent);

            expect(mockViewModel.setProperty).toHaveBeenCalledWith('/displayCount', 2788);
            expect(mockViewModel.setProperty).not.toHaveBeenCalledWith('/totalCount', expect.anything());
        });

        it('should not publish a completeRate KPI on updateFinished', () => {
            const oEvent = {
                getSource: jest.fn().mockReturnValue({}),
                getParameter: (sName) => (sName === 'total' ? 2788 : undefined)
            };

            controller._updateKpiMetrics(oEvent);

            expect(mockViewModel.setProperty).not.toHaveBeenCalledWith('/completeRate', expect.anything());
        });

        it('should refresh server supplier count on table refresh', () => {
            controller._loadServerSupplierCount = jest.fn();
            controller.onRefresh();

            expect(mockBinding.refresh).toHaveBeenCalled();
            expect(controller._loadServerSupplierCount).toHaveBeenCalled();
        });
    });

    describe('onInit table wiring and 401 guidance', () => {
        it('registers the KPI handler exactly once on updateFinished', () => {
            const oTable = mockControls.purchaseOrdersTable;
            expect(oTable.attachUpdateFinished).toHaveBeenCalledTimes(1);
            expect(oTable.attachUpdateFinished).toHaveBeenCalledWith(controller._updateKpiMetrics, controller);
            expect(oTable.attachEventOnce).not.toHaveBeenCalled();
        });

        it('401 guidance names the server settings in both bundles and the fallback', () => {
            const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
            const sources = [
                fs.readFileSync(path.join(webapp, 'i18n/i18n.properties'), 'utf8').split('\n').find((l) => l.startsWith('poAuthErrorMsg=')),
                fs.readFileSync(path.join(webapp, 'i18n/i18n_en.properties'), 'utf8').split('\n').find((l) => l.startsWith('poAuthErrorMsg=')),
                fs.readFileSync(path.join(webapp, 'modules/mm/purchase-order/controller/PurchaseOrders.controller.js'), 'utf8').split('\n').find((l) => l.includes('"poAuthErrorMsg"'))
            ];
            sources.forEach((text) => {
                expect(text).toContain('S4_USERNAME and S4_PASSWORD in the server settings');
            });
        });
    });
});
