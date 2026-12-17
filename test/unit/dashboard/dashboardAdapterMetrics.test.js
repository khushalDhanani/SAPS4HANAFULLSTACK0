'use strict';

/**
 * Unit Tests for Purchase Order Adapter Dashboard Metrics
 * (PurchaseOrderAdapter.js getDashboardMetrics)
 */

const poAdapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');

describe('Unit: PurchaseOrderAdapter getDashboardMetrics', () => {
    const COUNTS = {
        'C_PURCHASEORDER_FS_SRV/C_PurchaseOrderFs': '2729',
        'C_MM_SupplierValueHelp': '4376',
        'C_MM_MaterialValueHelp': '151976',
        'SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370': '618',
        'SD_F2370_INQY_WL_SRV/I_Customer_VH': '891',
        'I_GLAccountStdVH': '33784',
        'I_CostCenterVH': '952',
        'I_ProfitCenterStdVH': '103',
        'I_MasterFixedAssetStdVH': '304',
        'I_WBSElementBasicDataStdVH': '489',
        'I_InternalOrderStdVH': '141',
        'C_PurchaseContractValHelp': '24',
        'C_MM_CompanyCodeValueHelp': '69',
        'C_MM_PlantValueHelp': '76',
        'C_MM_StorLocValueHelp': '689',
        'C_MM_MaterialGroupValueHelp': '258',
        'C_PurchasingOrgValueHelp': '9',
        'C_PurchasingGroupValueHelp': '44',
        'API_WAREHOUSE/Warehouse': '1',
        'UI_RESERVATION_ITM_MNG_V2': '54',
        'LE_SHP_QC_DLVREF_SRV/C_DelivWthRefQuickCreate': '1078',
        'SD_CUSTOMER_INVOICES_MANAGE/C_BillingDocument_F0797': '508',
        'SD_F2651_CRT_CREATE_SRV/C_CustomerReturnOPg': '183',
        'API_MAINTENANCEORDER;v=2/MaintenanceOrder': '125',
        'API_MAINTNOTIFICATION/MaintenanceNotification': '49662'
    };

    const liveSap = (overrides = {}) => jest.fn().mockImplementation((dest, config) => {
        const u = config.url;
        for (const [fragment, behaviour] of Object.entries(overrides)) {
            if (u.includes(fragment)) return typeof behaviour === 'function' ? behaviour() : Promise.resolve(behaviour);
        }
        if (u.includes('ZAPI_GETBUPA_SRV/BusinessPartnerSet/$count')) return Promise.resolve({ data: '6677' });
        if (u.includes('CATALOGSERVICE;v=2/ServiceCollection/$count')) return Promise.resolve({ data: '1345' });
        if (u.includes("OverallSDProcessStatus ne 'C'")) return Promise.resolve({ data: { d: { __count: '498' } } });
        if (u.includes('SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873')) return Promise.resolve({ data: { d: { __count: '880' } } });
        const hit = Object.keys(COUNTS).find((fragment) => u.includes(fragment));
        if (hit) return Promise.resolve({ data: { d: { __count: COUNTS[hit] } } });
        return Promise.reject(new Error('Unexpected URL ' + u));
    });

    beforeEach(() => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('getDashboardMetrics reads all 13 counts live from SAP and reports none unavailable', async () => {
        const mockExecute = liveSap();
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute });

        expect(mockExecute).toHaveBeenCalledTimes(13);
        expect(typeof metrics.asOf).toBe('string');
        expect(new Date(metrics.asOf).getTime()).not.toBeNaN();
        delete metrics.asOf; // read time, asserted above
        expect(metrics.notPermitted).toEqual([]);
        expect(Object.values(metrics.status)).toEqual(Array(13).fill('ok'));
        delete metrics.notPermitted;
        delete metrics.status;
        expect(metrics).toEqual({
            totalCount: 2729,
            supplierCount: 4376,
            salesInquiryCount: 618,
            customerCount: 891,
            openSalesOrderCount: 498,
            totalSalesOrderCount: 880,
            warehouseCount: 1,
            openReservationCount: 54,
            ordersDueCount: 1078,
            customerInvoiceCount: 508,
            customerReturnCount: 183,
            maintenanceOrderCount: 125,
            maintenanceNotificationCount: 49662,
            unavailable: []
        });
    });

    test('reads the purchase order total with $top=1 and returns no spend estimate or sampled rate', async () => {
        const mockExecute = liveSap();
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute });

        const poCall = mockExecute.mock.calls.map((c) => c[1].url).find((u) => u.includes('C_PurchaseOrderFs'));
        expect(poCall).toContain('$inlinecount=allpages&$top=1');
        expect(poCall).not.toContain('$top=100');
        expect(metrics).not.toHaveProperty('totalSpend');
        expect(metrics).not.toHaveProperty('completeRate');
    });

    test('a failed service call yields null for that count only, never 0, and lists it as unavailable', async () => {
        const mockExecute = liveSap({
            'API_WAREHOUSE/Warehouse': () => Promise.reject(new Error('404 service not activated')),
            'SD_F2370_INQY_WL_SRV/I_Customer_VH': () => Promise.reject(new Error('403 not authorized'))
        });
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute });

        expect(metrics.warehouseCount).toBeNull();
        expect(metrics.customerCount).toBeNull();
        expect(metrics.totalCount).toBe(2729);
        expect(metrics.unavailable.sort()).toEqual(['customerCount', 'warehouseCount']);
    });

    test('a response without a count yields null instead of the number of rows returned', async () => {
        const mockExecute = liveSap({
            'C_PURCHASEORDER_FS_SRV/C_PurchaseOrderFs': { data: { d: { results: [{ PurchaseOrder: '4500000001' }] } } },
            'SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370': { data: '<html>not a count</html>' }
        });
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute });

        expect(metrics.totalCount).toBeNull();
        expect(metrics.salesInquiryCount).toBeNull();
        expect(metrics.unavailable).toEqual(expect.arrayContaining(['totalCount', 'salesInquiryCount']));
    });

    test('a genuine zero from SAP is kept as 0', async () => {
        const mockExecute = liveSap({ 'LE_SHP_QC_DLVREF_SRV/C_DelivWthRefQuickCreate': { data: { d: { __count: '0' } } } });
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute });
        expect(metrics.ordersDueCount).toBe(0);
        expect(metrics.unavailable).not.toContain('ordersDueCount');
    });

    test('propagates an unresolvable destination instead of returning empty figures', async () => {
        jest.spyOn(poAdapter, '_getDestination').mockRejectedValue(new Error("Destination 'S4HANA_PO_API' not found"));
        await expect(poAdapter.getDashboardMetrics({ executeHttpRequest: jest.fn() })).rejects.toThrow('not found');
    });

    test('caches dashboard metrics on subsequent calls when useCache is enabled', async () => {
        poAdapter.clearMetricsCache();
        const mockExecute = liveSap();
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute, useCache: true };

        const metrics1 = await poAdapter.getDashboardMetrics(opts);
        expect(mockExecute).toHaveBeenCalledTimes(13);

        // Second call should return cached object without invoking executeHttpRequest
        const metrics2 = await poAdapter.getDashboardMetrics(opts);
        expect(mockExecute).toHaveBeenCalledTimes(13); // No new calls
        expect(metrics2).toEqual(metrics1);
    });

    test('forceRefresh re-reads all 13 counts, master data counts included', async () => {
        poAdapter.clearMetricsCache();
        const mockExecute = liveSap();
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute, useCache: true };

        await poAdapter.getDashboardMetrics(opts);
        expect(mockExecute).toHaveBeenCalledTimes(13);

        await poAdapter.getDashboardMetrics({ ...opts, forceRefresh: true });
        expect(mockExecute).toHaveBeenCalledTimes(26);
    });

    test('clearMetricsCache invalidates cached metrics', async () => {
        poAdapter.clearMetricsCache();
        const mockExecute = liveSap();
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute, useCache: true };

        await poAdapter.getDashboardMetrics(opts);
        expect(mockExecute).toHaveBeenCalledTimes(13);

        poAdapter.clearMetricsCache();
        await poAdapter.getDashboardMetrics(opts);
        expect(mockExecute).toHaveBeenCalledTimes(26);
    });

    test('coalesces concurrent in-flight getDashboardMetrics calls into a single batch of 13 requests', async () => {
        poAdapter.clearMetricsCache();
        let resolveExecute;
        const delayedExecution = new Promise((resolve) => { resolveExecute = resolve; });
        const mockExecute = jest.fn().mockImplementation((dest, config) => {
            return delayedExecution.then(() => liveSap()(dest, config));
        });
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute, useCache: true };

        // 3 concurrent callers invoke getDashboardMetrics at the exact same moment
        const p1 = poAdapter.getDashboardMetrics(opts);
        const p2 = poAdapter.getDashboardMetrics(opts);
        const p3 = poAdapter.getDashboardMetrics(opts);

        // Resolve the underlying HTTP calls
        resolveExecute();
        const [m1, m2, m3] = await Promise.all([p1, p2, p3]);

        // Only 13 calls executed total (1 single pass), not 3 * 13 = 39
        expect(mockExecute).toHaveBeenCalledTimes(13);
        expect(m1).toEqual(m2);
        expect(m2).toEqual(m3);
        expect(m1.totalCount).toBe(2729);
    });

    test('caches failed/unavailable responses with negative TTL to shield backend from repeated storms', async () => {
        poAdapter.clearMetricsCache();
        const failMock = jest.fn().mockRejectedValue(new Error('500 Internal Server Error'));
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: failMock, useCache: true, negativeTtlMs: 2000 };

        const metrics1 = await poAdapter.getDashboardMetrics(opts);
        expect(failMock).toHaveBeenCalledTimes(13);
        expect(metrics1.unavailable.length).toBe(13);
        expect(metrics1.error).toContain('500 Internal Server Error');

        // Subsequent call within negative TTL should return cached failure without re-executing 13 calls
        const metrics2 = await poAdapter.getDashboardMetrics(opts);
        expect(failMock).toHaveBeenCalledTimes(13); // No new calls!
        expect(metrics2).toEqual(metrics1);
    });

    test('every metric refused with HTTP 403: says the SAP user is not authorized, not that SAP is unavailable', async () => {
        poAdapter.clearMetricsCache();
        const { SAP_NOT_AUTHORIZED_MESSAGE } = require('../../../srv/integration/s4hana/S4ErrorMapper');
        const forbidden = jest.fn().mockRejectedValue(Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } }));
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: forbidden, useCache: false });

        expect(metrics.unavailable.length).toBe(13);
        expect(metrics.error).toBe(SAP_NOT_AUTHORIZED_MESSAGE);

        const mixed = jest.fn()
            .mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 500'), { response: { status: 500 } }))
            .mockRejectedValue(Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } }));
        const mixedMetrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mixed, useCache: false });
        expect(mixedMetrics.error).toContain('SAP S/4HANA backend unavailable');
    });

    test('fast-fails on 401 Unauthorized probe and halts remaining 13 calls to avoid SU01 lockouts', async () => {
        poAdapter.clearMetricsCache();
        const authFailMock = jest.fn().mockRejectedValue(new Error('HTTP 401 Unauthorized: logon rejected'));
        const opts = { destination: { url: 'https://mock.s4hana' }, executeHttpRequest: authFailMock, useCache: true };

        const metrics = await poAdapter.getDashboardMetrics(opts);

        // Crucial: Only the 1st probe call executed, avoiding 13 more 401 errors
        expect(authFailMock).toHaveBeenCalledTimes(1);
        expect(metrics.unavailable.length).toBe(13);
        expect(metrics.error).toContain('HTTP 401 Unauthorized');
        expect(metrics.totalCount).toBeNull();
        expect(metrics.supplierCount).toBeNull();

        // Second call within negative TTL also returns cached failure with 0 new calls
        const metrics2 = await poAdapter.getDashboardMetrics(opts);
        expect(authFailMock).toHaveBeenCalledTimes(1);
        expect(metrics2).toEqual(metrics);
    });

    test('getDashboardMetrics reads only the permitted metrics and never calls SAP for the others', async () => {
        const mockExecute = liveSap();
        const metrics = await poAdapter.getDashboardMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute,
            metricKeys: ['salesInquiryCount', 'customerCount']
        });
        expect(mockExecute).toHaveBeenCalledTimes(2);
        expect(mockExecute.mock.calls.every(([, req]) => /SD_F2370_INQY_WL_SRV/.test(req.url))).toBe(true);
        expect(metrics.salesInquiryCount).toBe(618);
        expect(metrics.totalCount).toBeNull();
        expect(metrics.maintenanceOrderCount).toBeNull();
        expect(metrics.notPermitted).toHaveLength(11);
        expect(metrics.unavailable).toEqual([]);
        expect(metrics.status.totalCount).toBe('not_permitted');
        expect(metrics.status.salesInquiryCount).toBe('ok');
    });

    test('getDashboardMetrics with no permitted metric makes no SAP call', async () => {
        const mockExecute = liveSap();
        const metrics = await poAdapter.getDashboardMetrics({ destination: { url: 'https://mock.s4hana' }, executeHttpRequest: mockExecute, metricKeys: [] });
        expect(mockExecute).not.toHaveBeenCalled();
        expect(metrics.notPermitted).toHaveLength(13);
        expect(metrics.error).toBeUndefined();
    });

    test('getDashboardMetrics reports SAP 403 per metric as sap_forbidden while other metrics stay live', async () => {
        const base = liveSap();
        const mockExecute = jest.fn((dest, req) => (/API_MAINTENANCEORDER/.test(req.url)
            ? Promise.reject(Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } }))
            : base(dest, req)));
        const metrics = await poAdapter.getDashboardMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute,
            metricKeys: ['maintenanceOrderCount', 'maintenanceNotificationCount']
        });
        expect(metrics.status.maintenanceOrderCount).toBe('sap_forbidden');
        expect(metrics.maintenanceOrderCount).toBeNull();
        expect(metrics.unavailable).toEqual(['maintenanceOrderCount']);
        expect(metrics.status.maintenanceNotificationCount).toBe('ok');
        expect(typeof metrics.maintenanceNotificationCount).toBe('number');
    });
});
