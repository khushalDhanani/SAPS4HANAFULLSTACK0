'use strict';

/**
 * Unit Tests for Sales Inquiry Metrics Adapter and Dashboard View XML Bindings
 * (SalesInquiryAdapter.js & Dashboard.view.xml)
 */

const fs = require('fs');
const path = require('path');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('Unit: SalesInquiryAdapter getSalesMetrics', () => {
    test('queries SD_F1873_SO_WL_SRV for open and total sales order counts', async () => {
        const mockExecute = jest.fn()
            .mockResolvedValueOnce({ data: { d: { __count: '498', results: [{ SalesOrder: '2500000' }] } } })
            .mockResolvedValueOnce({ data: { d: { __count: '880', results: [{ SalesOrder: '2500000' }] } } });

        const metrics = await salesInquiryAdapter.getSalesMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute
        });

        expect(metrics).toEqual({ openOrdersCount: 498, totalOrdersCount: 880 });
        expect(mockExecute).toHaveBeenCalledTimes(2);
        expect(mockExecute.mock.calls[0][1].url).toContain("$filter=OverallSDProcessStatus ne 'C'");
    });

    test('queries SD_F2370_INQY_WL_SRV for open and total sales inquiry counts when entity is inquiry', async () => {
        const mockExecute = jest.fn()
            .mockResolvedValueOnce({ data: { d: { __count: '12', results: [{ SalesInquiry: '10000001' }] } } })
            .mockResolvedValueOnce({ data: { d: { __count: '45', results: [{ SalesInquiry: '10000001' }] } } });

        const metrics = await salesInquiryAdapter.getSalesMetrics({
            entity: 'inquiry',
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute
        });

        expect(metrics).toEqual({
            openInquiriesCount: 12,
            totalInquiriesCount: 45,
            openOrdersCount: 12,
            totalOrdersCount: 45
        });
        expect(mockExecute).toHaveBeenCalledTimes(2);
        expect(mockExecute.mock.calls[0][1].url).toContain('SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370');
        expect(mockExecute.mock.calls[0][1].url).toContain("$filter=OverallSDProcessStatus ne 'C'");
        expect(mockExecute.mock.calls[1][1].url).toContain('SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370');
    });

    test('getInquiryMetrics queries SD_F2370_INQY_WL_SRV via getSalesMetrics', async () => {
        const mockExecute = jest.fn()
            .mockResolvedValueOnce({ data: { d: { __count: '12', results: [{ SalesInquiry: '10000001' }] } } })
            .mockResolvedValueOnce({ data: { d: { __count: '45', results: [{ SalesInquiry: '10000001' }] } } });

        const metrics = await salesInquiryAdapter.getInquiryMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute
        });

        expect(metrics.openInquiriesCount).toBe(12);
        expect(metrics.totalInquiriesCount).toBe(45);
        expect(mockExecute).toHaveBeenCalledTimes(2);
    });

    test('fails with 502 instead of returning zero counts when the SAP call fails', async () => {
        const mockExecute = jest.fn().mockRejectedValue(new Error('Gateway timeout'));

        await expect(salesInquiryAdapter.getSalesMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute
        })).rejects.toMatchObject({ status: 502, message: expect.stringContaining('Gateway timeout') });
    });

    test('fails with 503 instead of returning fixed counts when the destination cannot be resolved', async () => {
        const spy = jest.spyOn(salesInquiryAdapter, '_getDestination').mockRejectedValue(new Error("Destination 'S4HANA_PO_API' not found"));
        try {
            await expect(salesInquiryAdapter.getSalesMetrics({ executeHttpRequest: jest.fn() }))
                .rejects.toMatchObject({ status: 503, message: expect.stringContaining('not found') });
        } finally {
            spy.mockRestore();
        }
    });

    test('fails when SAP answers without a count instead of inventing one', async () => {
        const mockExecute = jest.fn().mockResolvedValue({ data: { d: { results: [] } } });

        await expect(salesInquiryAdapter.getSalesMetrics({
            destination: { url: 'https://mock.s4hana' },
            executeHttpRequest: mockExecute
        })).rejects.toMatchObject({ status: 502, message: expect.stringContaining('returned no count') });
    });
});

describe('Unit: Dashboard view binds only live figures', () => {
    const viewXml = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/view/Dashboard.view.xml'), 'utf8');
    const controllerSource = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/controller/Dashboard.controller.js'), 'utf8');
    const metricKeys = [...controllerSource.match(/var METRIC_KEYS = \[([\s\S]*?)\];/)[1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
    const nonMetricModelKeys = [
        'selectedTab', 'metricsError', 'metricsMessageType'
    ];

    test('every dashboardView binding is a live SAP metric or a status field', () => {
        const bound = [...new Set([...viewXml.matchAll(/dashboardView>\/([A-Za-z0-9]+)/g)].map((m) => m[1]))];
        const unknown = bound.filter((key) => !metricKeys.includes(key) && !nonMetricModelKeys.includes(key));
        expect(unknown).toEqual([]);
    });

    test('every NumericContent value is bound through formatMetricValue', () => {
        const numericValues = [...viewXml.matchAll(/<NumericContent[^>]*value="([^"]*)"/g)].map((m) => m[1]);
        expect(numericValues.length).toBeGreaterThan(0);
        numericValues.forEach((binding) => expect(binding).toMatch(/formatter: '\.formatMetricValue'/));
    });

    test('every tile showing a figure takes its Loading / Failed state from that same figure', () => {
        const attrs = '(?:[^>"]|"[^"]*")*';
        const tiles = [...viewXml.matchAll(new RegExp(`<GenericTile\\b(${attrs})>\\s*<TileContent\\b${attrs}>\\s*<NumericContent\\b(${attrs})>`, 'g'))]
            .filter(([, , numeric]) => /\svalue="/.test(numeric));
        const figureCount = [...viewXml.matchAll(/<NumericContent[^>]*value="/g)].length;
        expect(figureCount).toBeGreaterThan(0);
        expect(tiles.length).toBe(figureCount);

        const mismatched = tiles.filter(([, tile, numeric]) => {
            const state = tile.match(/\sstate="\{path: '(?:dashboardView>\/|adminView>\/kpis\/)(\w+)', formatter: '\.formatTileState'\}"/);
            const value = numeric.match(/\svalue="\{path: '(?:dashboardView>\/|adminView>\/kpis\/)(\w+)'/);
            return !state || !value || state[1] !== value[1];
        }).map(([, tile]) => tile.match(/\sid="(\w+)"/)[1]);
        expect(mismatched).toEqual([]);
    });

    test('the old header card is gone, and Create PO and Manage Orders stay in the Procurement section', () => {
        const webapp = path.join(__dirname, '../../../app/fiori-app/webapp');
        ['dashboardHero', 'dashboardSubtitle', 'dashboardConnectionStatus', 'btnRefreshDashboard'].forEach((text) => {
            expect(viewXml).not.toContain(text);
        });
        expect(fs.readFileSync(path.join(webapp, 'css/style.css'), 'utf8')).not.toContain('dashboardHero');
        expect(fs.readFileSync(path.join(webapp, 'i18n/i18n.properties'), 'utf8')).not.toContain('Integrated S/4HANA business');
        expect(fs.readFileSync(path.join(webapp, 'i18n/i18n_en.properties'), 'utf8')).not.toContain('Integrated S/4HANA business');
        expect(viewXml).toContain('id="btnMMCreatePO"');
        expect(viewXml).toContain('id="btnMMManagePOs"');
    });

    test('the view shows no hard-coded "Client 220" status', () => {
        expect(viewXml).not.toMatch(/Client 220/);
    });

    test('the sidebar items and the dashboard sections offer the same keys, in order', () => {
        const appViewXml = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/view/App.view.xml'), 'utf8');
        const navManager = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/controller/AppShellNavigationManager.js'), 'utf8');
        const navKeys = [...appViewXml.matchAll(/<tnt:NavigationListItem[^>]*?key="([a-zA-Z-]+)"/g)].map((m) => m[1]);
        const sectionKeys = [...viewXml.matchAll(/dashboardView>\/selectedTab\} === '([a-zA-Z-]+)'/g)].map((m) => m[1]);
        expect(navKeys).toEqual(['overview', 'mm', 'sd', 'le', 'ewm', 'pm', 'user-master', 'sap-logs', 'role-rights']);
        expect(sectionKeys).toEqual(navKeys.filter((key) => key !== 'role-rights'));
        expect(navManager).toMatch(/sKey === ["']role-rights["'][\s\S]*?navTo\(["']roleRights["']\)/);
    });

    test('every press handler used by the view exists on the controller', () => {
        const handlers = [...new Set([...viewXml.matchAll(/(?:press|select)="\.([A-Za-z]+)"/g)].map((m) => m[1]))];
        handlers.forEach((handler) => expect(controllerSource).toMatch(new RegExp(`\\b${handler}: function`)));
    });
});
