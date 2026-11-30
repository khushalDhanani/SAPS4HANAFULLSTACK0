'use strict';

/**
 * Unit Tests for Purchase Orders FilterBar Criteria & Global Search
 * Covers:
 * - Filter criteria construction (all individual fields and combinations)
 * - Global search + FilterBar combination
 * - DateRange formatting and filtering (EQ, BT, GE)
 * - Status code and deletion code filtering
 * - FilterBar clear action
 */

const {
    createTestContext,
    FilterOperator
} = require('./purchaseOrdersFilterSortHelper');

describe('PurchaseOrders Controller - FilterBar & Global Search', () => {
    let controller;
    let mockControls;
    let mockBinding;

    beforeEach(() => {
        const ctx = createTestContext();
        controller = ctx.controller;
        mockControls = ctx.mockControls;
        mockBinding = ctx.mockBinding;
    });

    describe('Initial State', () => {
        it('should initialize default sort state to CreationDate descending (latest entered data first)', () => {
            expect(controller._sCurrentSortProperty).toBe('CreationDate');
            expect(controller._bCurrentSortDescending).toBe(true);
        });

        it('should return empty filter list when all controls are empty', () => {
            const aFilters = controller._buildFilterCriteria();
            expect(aFilters).toEqual([]);
        });
    });

    describe('FilterBar - Individual Field Filtering', () => {
        it('should filter by PurchaseOrder using Contains', () => {
            mockControls.fbPO.getValue.mockReturnValue('4500000001');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('PurchaseOrder');
            expect(aFilters[0].sOperator).toBe(FilterOperator.Contains);
            expect(aFilters[0].oValue1).toBe('4500000001');
        });

        it('should filter by Supplier ID or Supplier Name', () => {
            mockControls.fbSupplier.getValue.mockReturnValue('10300001');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].bAnd).toBe(false);
            expect(aFilters[0].aFilters.length).toBe(2);
            expect(aFilters[0].aFilters[0].sPath).toBe('Supplier');
            expect(aFilters[0].aFilters[1].sPath).toBe('SupplierName');
        });

        it('should filter by CompanyCode using EQ', () => {
            mockControls.fbCompanyCode.getValue.mockReturnValue('1010');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('CompanyCode');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('1010');
        });

        it('should filter by PurchasingOrganization using EQ', () => {
            mockControls.fbPurchasingOrg.getValue.mockReturnValue('1010');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('PurchasingOrganization');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('1010');
        });

        it('should filter by PurchasingGroup using EQ', () => {
            mockControls.fbPurchasingGroup.getValue.mockReturnValue('001');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('PurchasingGroup');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('001');
        });

        it('should filter by PurchaseOrderType using EQ', () => {
            mockControls.fbDocType.getValue.mockReturnValue('NB');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('PurchaseOrderType');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('NB');
        });

        it('should filter by CreationDate with BT when start and end dates differ', () => {
            mockControls.fbDateRange.getDateValue.mockReturnValue(new Date(2026, 8, 1));
            mockControls.fbDateRange.getSecondDateValue.mockReturnValue(new Date(2026, 8, 5));

            const aFilters = controller._buildFilterCriteria();
            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('CreationDate');
            expect(aFilters[0].sOperator).toBe(FilterOperator.BT);
            expect(aFilters[0].oValue1).toBe('2026-09-01');
            expect(aFilters[0].oValue2).toBe('2026-09-05');
        });

        it('should filter by CreationDate with EQ when start and end dates are identical', () => {
            mockControls.fbDateRange.getDateValue.mockReturnValue(new Date(2026, 8, 1));
            mockControls.fbDateRange.getSecondDateValue.mockReturnValue(new Date(2026, 8, 1));

            const aFilters = controller._buildFilterCriteria();
            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('CreationDate');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('2026-09-01');
        });

        it('should filter by CreationDate with GE when only start date is provided', () => {
            mockControls.fbDateRange.getDateValue.mockReturnValue(new Date(2026, 8, 1));
            mockControls.fbDateRange.getSecondDateValue.mockReturnValue(null);

            const aFilters = controller._buildFilterCriteria();
            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('CreationDate');
            expect(aFilters[0].sOperator).toBe(FilterOperator.GE);
            expect(aFilters[0].oValue1).toBe('2026-09-01');
        });

        it('should filter by SAP status code, excluding POs marked for deletion (as the Status column shows)', () => {
            mockControls.fbStatus.getSelectedKey.mockReturnValue('04');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].bAnd).toBe(true);
            expect(aFilters[0].aFilters.length).toBe(2);
            expect(aFilters[0].aFilters[0].sPath).toBe('PurchasingDocumentStatus');
            expect(aFilters[0].aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].aFilters[0].oValue1).toBe('04');
            expect(aFilters[0].aFilters[1].sPath).toBe('PurchasingDocumentDeletionCode');
            expect(aFilters[0].aFilters[1].sOperator).toBe(FilterOperator.NE);
            expect(aFilters[0].aFilters[1].oValue1).toBe('L');
        });

        it('should filter by Deleted as deletion code L', () => {
            mockControls.fbStatus.getSelectedKey.mockReturnValue('Deleted');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].sPath).toBe('PurchasingDocumentDeletionCode');
            expect(aFilters[0].sOperator).toBe(FilterOperator.EQ);
            expect(aFilters[0].oValue1).toBe('L');
        });

        it('should ignore the retired display-status keys', () => {
            ['Approved', 'Draft', 'In Approval', 'Rejected', 'true', 'false'].forEach((sKey) => {
                mockControls.fbStatus.getSelectedKey.mockReturnValue(sKey);
                expect(controller._buildFilterCriteria().length).toBe(0);
            });
        });

        it('should filter by CreatedByUser (matching user ID or full name)', () => {
            mockControls.fbCreatedBy.getValue.mockReturnValue('SAP_USER_23');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].bAnd).toBe(false);
            expect(aFilters[0].aFilters.length).toBe(2);
            expect(aFilters[0].aFilters[0].sPath).toBe('CreatedByUser');
            expect(aFilters[0].aFilters[0].sOperator).toBe(FilterOperator.Contains);
            expect(aFilters[0].aFilters[0].oValue1).toBe('SAP_USER_23');
            expect(aFilters[0].aFilters[1].sPath).toBe('UserFullName');
            expect(aFilters[0].aFilters[1].sOperator).toBe(FilterOperator.Contains);
            expect(aFilters[0].aFilters[1].oValue1).toBe('SAP_USER_23');
        });
    });

    describe('Global Toolbar Search & Combined Queries', () => {
        it('should create OR filter across PO, Supplier, SupplierName, CompanyCode, CreatedByUser, and UserFullName for global search', () => {
            mockControls.searchField.getValue.mockReturnValue('SAP');
            const aFilters = controller._buildFilterCriteria();

            expect(aFilters.length).toBe(1);
            expect(aFilters[0].bAnd).toBe(false);
            expect(aFilters[0].aFilters.length).toBe(6);
            expect(aFilters[0].aFilters[0].sPath).toBe('PurchaseOrder');
            expect(aFilters[0].aFilters[1].sPath).toBe('Supplier');
            expect(aFilters[0].aFilters[2].sPath).toBe('SupplierName');
            expect(aFilters[0].aFilters[3].sPath).toBe('CompanyCode');
            expect(aFilters[0].aFilters[4].sPath).toBe('CreatedByUser');
            expect(aFilters[0].aFilters[5].sPath).toBe('UserFullName');
        });

        it('should combine global search AND multiple FilterBar fields', () => {
            mockControls.searchField.getValue.mockReturnValue('SAP');
            mockControls.fbPO.getValue.mockReturnValue('4500000001');
            mockControls.fbCompanyCode.getValue.mockReturnValue('1010');
            mockControls.fbStatus.getSelectedKey.mockReturnValue('04');

            const aFilters = controller._buildFilterCriteria();
            expect(aFilters.length).toBe(4);

            controller._applyFilters();
            expect(mockBinding.filter).toHaveBeenCalledTimes(1);
            const appliedFilter = mockBinding.filter.mock.calls[0][0];
            expect(appliedFilter.bAnd).toBe(true);
            expect(appliedFilter.aFilters.length).toBe(4);
        });

        it('should pass empty array to binding when all filters are cleared', () => {
            controller._applyFilters();
            expect(mockBinding.filter).toHaveBeenCalledWith([]);
        });
    });

    describe('FilterBar Clear Action', () => {
        it('should clear all control values and re-apply filters to binding', () => {
            mockControls.fbPO.setValue('4500000001');
            mockControls.fbSupplier.setValue('10300001');
            mockControls.fbCompanyCode.setValue('1010');
            mockControls.fbPurchasingOrg.setValue('1010');
            mockControls.fbPurchasingGroup.setValue('001');
            mockControls.fbDocType.setValue('NB');
            mockControls.fbCreatedBy.setValue('SAP_USER_23');
            mockControls.fbStatus.setSelectedKey('true');

            controller.onFilterBarClear();

            expect(mockControls.fbPO.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbSupplier.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbCompanyCode.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbPurchasingOrg.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbPurchasingGroup.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbDocType.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbCreatedBy.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbDateRange.setValue).toHaveBeenCalledWith('');
            expect(mockControls.fbDateRange.setDateValue).toHaveBeenCalledWith(null);
            expect(mockControls.fbDateRange.setSecondDateValue).toHaveBeenCalledWith(null);
            expect(mockControls.fbStatus.setSelectedKey).toHaveBeenCalledWith('');

            expect(mockBinding.filter).toHaveBeenCalledWith([]);
        });
    });
});
