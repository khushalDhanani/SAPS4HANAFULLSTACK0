'use strict';

/**
 * Unit Tests for Purchase Orders Table Sorting, Column Toggling, Navigation, & Autocomplete
 * (PurchaseOrders.controller.js)
 */

const {
    createTestContext
} = require('./purchaseOrdersFilterSortHelper');

describe('PurchaseOrders Controller - Table Sorting & Navigation', () => {
    let controller;
    let mockControls;
    let mockBinding;
    let mockColumns;
    let mockValueHelpService;

    beforeEach(() => {
        const ctx = createTestContext();
        controller = ctx.controller;
        mockControls = ctx.mockControls;
        mockBinding = ctx.mockBinding;
        mockColumns = ctx.mockColumns;
        mockValueHelpService = ctx.mockValueHelpService;
    });

    const createSortEvent = (sProperty) => ({
        getSource: () => ({
            data: (k) => (k === 'sortProperty' ? sProperty : null)
        })
    });

    describe('Column Sorting (OData $orderby)', () => {
        it('should toggle from descending to ascending when clicking the current sort column', () => {
            expect(controller._sCurrentSortProperty).toBe('CreationDate');
            expect(controller._bCurrentSortDescending).toBe(true);

            controller.onSortColumn(createSortEvent('CreationDate'));

            expect(controller._bCurrentSortDescending).toBe(false);
            expect(mockBinding.sort).toHaveBeenCalledWith([
                expect.objectContaining({ sPath: 'CreationDate', bDescending: false }),
                expect.objectContaining({ sPath: 'PurchaseOrder', bDescending: false })
            ]);

            const colDate = mockColumns.find((c) => c.id === 'colDate');
            expect(colDate.setSortIndicator).toHaveBeenCalledWith('Ascending');
        });

        it('should switch sort property and default to descending when clicking a new column', () => {
            controller.onSortColumn(createSortEvent('SupplierName'));

            expect(controller._sCurrentSortProperty).toBe('SupplierName');
            expect(controller._bCurrentSortDescending).toBe(true);
            expect(mockBinding.sort).toHaveBeenCalledWith([
                expect.objectContaining({ sPath: 'SupplierName', bDescending: true })
            ]);

            const colSup = mockColumns.find((c) => c.id === 'colSup');
            const colDate = mockColumns.find((c) => c.id === 'colDate');
            expect(colSup.setSortIndicator).toHaveBeenCalledWith('Descending');
            expect(colDate.setSortIndicator).toHaveBeenCalledWith('None');
        });

        it('should support sorting for all table columns', () => {
            const columns = [
                'PurchaseOrder',
                'SupplierName',
                'CompanyCode',
                'PurchasingOrganization',
                'CreationDate',
                'CreatedByUser',
                'PurchasingCompletenessStatus'
            ];

            columns.forEach((prop) => {
                controller.onSortColumn(createSortEvent(prop));
                expect(controller._sCurrentSortProperty).toBe(prop);
                const aLastCall = mockBinding.sort.mock.calls[mockBinding.sort.mock.calls.length - 1][0];
                expect(aLastCall[0].sPath).toBe(prop);
                if (prop === 'CreationDate') {
                    expect(aLastCall.length).toBe(2);
                    expect(aLastCall[1].sPath).toBe('PurchaseOrder');
                } else {
                    expect(aLastCall.length).toBe(1);
                }
            });
        });

        it('should ignore event if sortProperty customData is missing', () => {
            const oEvent = {
                getSource: () => ({
                    data: () => null
                })
            };

            controller.onSortColumn(oEvent);
            expect(mockBinding.sort).not.toHaveBeenCalled();
        });
    });

    describe('Table Refresh & State Preservation', () => {
        it('should invoke binding refresh without altering filter or sort criteria', () => {
            controller._sCurrentSortProperty = 'SupplierName';
            controller._bCurrentSortDescending = true;

            controller.onRefresh();

            expect(mockBinding.refresh).toHaveBeenCalledTimes(1);
            expect(controller._sCurrentSortProperty).toBe('SupplierName');
            expect(controller._bCurrentSortDescending).toBe(true);
        });
    });

    describe('Suggestion Delegation', () => {
        it('should delegate suggest event to ValueHelpService.applySuggestionFilter', () => {
            const mockInput = { id: 'input' };
            const oEvent = {
                getSource: () => mockInput,
                getParameter: jest.fn().mockReturnValue('101')
            };

            controller.onSuggest(oEvent);
            expect(mockValueHelpService.applySuggestionFilter).toHaveBeenCalledWith(
                mockInput,
                '101'
            );
        });
    });

    describe('Navigation to Purchase Order Detail', () => {
        it('should navigate to purchaseOrderDetail route when table item is pressed', () => {
            const mockNavTo = jest.fn();
            controller.getOwnerComponent = () => ({
                getRouter: () => ({
                    navTo: mockNavTo
                })
            });

            const mockContext = {
                getProperty: jest.fn().mockReturnValue('300000001')
            };
            const oEvent = {
                getParameter: jest.fn().mockReturnValue({
                    getBindingContext: () => mockContext
                })
            };

            controller.onItemPress(oEvent);

            expect(mockNavTo).toHaveBeenCalledWith('purchaseOrderDetail', {
                PurchaseOrder: '300000001'
            });
        });

        it('should not navigate if item context is missing', () => {
            const mockNavTo = jest.fn();
            controller.getOwnerComponent = () => ({
                getRouter: () => ({
                    navTo: mockNavTo
                })
            });

            const oEvent = {
                getParameter: jest.fn().mockReturnValue(null)
            };

            controller.onItemPress(oEvent);
            expect(mockNavTo).not.toHaveBeenCalled();
        });
    });

    describe('Table Wiring Diagnostics', () => {
        it('reports a diagnostic instead of throwing when the table control is missing', () => {
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
            delete mockControls.purchaseOrdersTable;
            try {
                expect(() => controller.onInit()).not.toThrow();
                expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('purchaseOrdersTable'));
            } finally {
                errorSpy.mockRestore();
            }
        });
    });
});
