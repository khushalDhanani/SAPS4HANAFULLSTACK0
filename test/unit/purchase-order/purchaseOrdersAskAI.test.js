'use strict';

const {
    ControllerClass,
    mkController,
    resetMocks,
    mockPost
} = require('./purchaseOrdersAskAIHelper');

beforeEach(() => {
    resetMocks();
});

describe('PurchaseOrders Ask AI helpers - Core & Prompt', () => {
    test('_toAIRow keeps only compact business fields', () => {
        const row = ControllerClass._toAIRow({
            PurchaseOrder: '4500000001', PurchaseOrderType: 'NB', Supplier: '100001', SupplierName: 'ACME',
            CompanyCode: '1000', PurchasingOrganization: '1000', PurchasingGroup: '001',
            CreationDate: '2026-09-20T00:00:00Z', CreatedByUser: 'KHUSHAL', PurchaseOrderNetAmount: '1200.50',
            DocumentCurrency: 'INR', PurchasingDocumentStatusName: 'Released', PurchasingDocumentDeletionCode: 'L',
            Secret: 'x'
        });
        expect(row).toEqual({
            po: '4500000001', type: 'NB', supplier: '100001', supplierName: 'ACME', company: '1000',
            purchOrg: '1000', purchGroup: '001', created: '2026-09-20',
            netAmount: '1200.50', currency: 'INR', status: 'Released', deleted: true
        });
        expect(row.Secret).toBeUndefined();
    });

    test('_toAIItem omits employee identifiers from the provider payload', () => {
        const item = ControllerClass._toAIItem({
            PurchaseOrder: '4500000001', PurchaseOrderItem: '10', Material: 'MAT-1',
            RequisitionerName: 'Employee Name', CreatedByUser: 'EMPLOYEE'
        });
        expect(item).not.toHaveProperty('requisitioner');
        expect(JSON.stringify(item)).not.toContain('Employee Name');
        expect(JSON.stringify(item)).not.toContain('EMPLOYEE');
    });

    test('_buildAISystemPrompt embeds rows as JSON and the real scope totals', () => {
        const p = ControllerClass._buildAISystemPrompt([{ po: '1' }]);
        expect(p).toContain('PURCHASE_ORDERS = [{"po":"1"}]');
        expect(p).toContain('SCOPE: 1 purchase orders are included below');
        const q = ControllerClass._buildAISystemPrompt([{ po: '1' }], [], { shown: 40, total: 1234, supplierTotal: 57, filtered: true });
        expect(q).toContain("with the user's current filters contains 1234 purchase orders in total from 57 suppliers; the 40 most recent ones are included below");
        expect(q).toContain('never count the rows below');
        const t = ControllerClass._buildAISystemPrompt([{ po: '1' }], [], { shown: 1, total: 9, filtered: true, topPOsByNet: [{ po: '7', netAmount: '99' }] });
        expect(t).toContain('TOP_PURCHASE_ORDERS_BY_NET_AMOUNT across the WHOLE list (current filters), sorted by the server');
        expect(t).toContain('[{"po":"7","netAmount":"99"}]');
        expect(t).toContain('NEVER enumerate or scan the rows');
        const r = ControllerClass._buildAISystemPrompt([{ po: '1' }], [], { shown: 150, total: 150 });
        expect(r).toContain('ALL of them are included below');
        expect(r).not.toContain('never count the rows below');
    });

    test('onAIAsk fetches up to AI_CONTEXT_ROWS from the server and passes count + filter state', async () => {
        const { c } = mkController('how many POs?');
        mockPost.mockResolvedValue({ answer: '1234', model: 'm' });
        await c.onAIAsk();
        expect(c._requested).toContain(ControllerClass.AI_CONTEXT_ROWS);
        expect(mockPost.mock.calls[0][1].system).toContain('contains 1234 purchase orders in total from 57 suppliers; the 1 most recent ones are included below');
    });

    test('falls back to loaded table rows when the server read fails', async () => {
        const { c } = mkController('q');
        const orig = c.byId;
        c.byId = id => id === 'purchaseOrdersTable' ? Object.assign({}, orig(id), { getModel: () => ({ bindList: () => ({ requestContexts: () => Promise.reject(new Error('x')), destroy: jest.fn() }) }) }) : null;
        mockPost.mockResolvedValue({ answer: 'ok', model: 'm' });
        await c.onAIAsk();
        expect(mockPost.mock.calls[0][1].system).toContain('"po":"1"');
    });

    test('_toHtml escapes HTML and renders bullets/bold', () => {
        const html = ControllerClass._toHtml('Total: **3** POs\n- A <b>x</b>\n- B\nDone');
        expect(html).toBe('<p>Total: <strong>3</strong> POs</p><ul><li>A &lt;b&gt;x&lt;/b&gt;</li><li>B</li></ul><p>Done</p>');
        expect(ControllerClass._toHtml('')).toBe('');
    });

    test('_toHtml renders headings, numbered lists, tables, code, italics and links', () => {
        const md = '## Top suppliers\n\n| Supplier | POs | Net |\n|---|---|---|\n| Alpha | 42 | 1,200.50 |\n\n1. first\n2. second\n\nUse `ME23N` and *see* [docs](https://help.sap.com/x)\n\n```\nraw <x>\n```\n---';
        const html = ControllerClass._toHtml(md);
        expect(html).toContain('<h4>Top suppliers</h4>');
        expect(html).toContain('<table><thead><tr><th>Supplier</th><th>POs</th><th>Net</th></tr></thead><tbody><tr><td>Alpha</td><td class="num">42</td><td class="num">1,200.50</td></tr></tbody></table>');
        expect(html).toContain('<ol><li>first</li><li>second</li></ol>');
        expect(html).toContain('<code>ME23N</code>');
        expect(html).toContain('<em>see</em>');
        expect(html).toContain('<a href="https://help.sap.com/x" target="_blank" rel="noopener noreferrer">docs</a>');
        expect(html).toContain('<pre><code>raw &lt;x&gt;\n</code></pre>');
        expect(html).toContain('<hr/>');
        expect(ControllerClass._toHtml('[x](javascript:alert(1))')).not.toContain('<a');
    });

    test('top POs by net are fetched server-sorted for every question', async () => {
        const { c } = mkController('top 5 po');
        const calls = [];
        c.byId = id => id === 'purchaseOrdersTable' ? {
            getBinding: () => ({ getCurrentContexts: () => [], getCount: () => 5, getFilters: () => [] }),
            getModel: () => ({ bindList: (path, ctx, sorters) => { calls.push(sorters && sorters[0] && sorters[0].p);
                return { requestContexts: () => Promise.resolve([{ getObject: () => ({ PurchaseOrder: '9', PurchaseOrderNetAmount: '5' }) }]), getCount: () => 5, destroy: jest.fn() }; } })
        } : null;
        mockPost.mockResolvedValue({ answer: 'ok', model: 'm' });
        await c.onAIAsk();
        expect(calls).toContain('PurchaseOrderNetAmount');
        expect(mockPost.mock.calls[0][1].system).toContain('TOP_PURCHASE_ORDERS_BY_NET_AMOUNT');
    });

    test('_aggregateRows computes exact per-supplier / status / month figures', () => {
        const rows = [
            { po: '1', supplier: 'S1', supplierName: 'Alpha', netAmount: '100.5', currency: 'INR', status: 'Sent', company: '1000', type: 'NB', purchOrg: '1000', purchGroup: '001', created: '2026-09-01' },
            { po: '2', supplier: 'S1', supplierName: 'Alpha', netAmount: '50', currency: 'INR', status: 'Draft', company: '1000', type: 'NB', purchOrg: '1000', purchGroup: '002', created: '2026-09-15' },
            { po: '3', supplier: 'S2', supplierName: 'Beta', netAmount: '900', currency: 'USD', status: 'Sent', company: '1140', type: 'ZINT', purchOrg: '1140', purchGroup: '001', created: '2026-08-20' }
        ];
        const a = ControllerClass._aggregateRows(rows);
        expect(a.rows).toBe(3);
        expect(a.netByCurrency).toEqual({ INR: 150.5, USD: 900 });
        expect(a.topSuppliersByCount[0]).toEqual({ supplier: 'S1 Alpha', count: 2, net: { INR: 150.5 } });
        expect(a.topSuppliersByNet[0].supplier).toBe('S2 Beta');
        expect(a.byStatus).toEqual([{ key: 'Sent', count: 2, net: { INR: 100.5, USD: 900 } }, { key: 'Draft', count: 1, net: { INR: 50 } }]);
        expect(a.byMonth.map(e => e.key + ':' + e.count)).toEqual(['2026-09:2', '2026-08:1']);
        expect(a.byPurchGroup).toEqual([{ key: '001', count: 2, net: { INR: 100.5, USD: 900 } }, { key: '002', count: 1, net: { INR: 50 } }]);
        expect(a.byPurchOrg.map(e => e.key)).toEqual(['1000', '1140']);
        expect(a).not.toHaveProperty('byCreatedBy');
        expect(a.byCurrency.map(e => e.key)).toEqual(['INR', 'USD']);
        expect(ControllerClass._buildAISystemPrompt(rows)).toContain('AGGREGATES over the included purchase orders');
    });

    test('_buildAISystemPrompt embeds evidence-backed traceability protocol and SAP field catalog', () => {
        const p = ControllerClass._buildAISystemPrompt([{ po: '4500001234' }], ['9999999999'], { shown: 1, total: 1 });
        expect(p).toContain('EVIDENCE-BACKED TRACEABILITY PROTOCOL (CRITICAL REQUIREMENT)');
        expect(p).toContain('Make every business answer traceable to the relevant SAP records');
        expect(p).toContain('SAP_FIELD_CATALOG: po=PurchaseOrder (EBELN), item=PurchaseOrderItem (EBELP)');
        expect(p).toContain('supplier=Supplier (LIFNR)');
        expect(p).toContain('delivery=FirstDeliveryDate (EINDT)');
        expect(p).toContain('### Verified SAP Records');
        expect(p).toContain('### AI Interpretation');
        expect(p).toContain('PO 4500001234 has 3 items due on 30 October');
        expect(p).toContain('[Retrieval Status: VERIFIED_LIVE_SAP]');
        expect(p).toContain('[Retrieval Status: NOT_FOUND_IN_SAP]');
    });

    test('_toHtml renders evidence badges and blockquotes alongside markdown tables', () => {
        const md = '### Summary\nPO **4500001234** verified.\n\n> Source confirmed via EKKO/EKPO\n\n' +
            '[Verified SAP Record] [Retrieval Status: VERIFIED_LIVE_SAP] [Data Scope: Single Document Expand]\n\n' +
            '| Item | Due Date |\n|---|---|\n| 00010 | 2026-10-30 |\n\n' +
            '### AI Interpretation\n[AI Interpretation] Supplier will deliver on schedule.';
        const html = ControllerClass._toHtml(md);
        expect(html).toContain('<h5>Summary</h5>');
        expect(html).toContain('<blockquote>Source confirmed via EKKO/EKPO</blockquote>');
        expect(html).toContain('<span class="aiBadge aiBadgeVerified">Verified SAP Record</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeRetrieval">Retrieval Status: VERIFIED_LIVE_SAP</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeScope">Data Scope: Single Document Expand</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeInterpretation">AI Interpretation</span>');
        expect(html).toContain('<table><thead><tr><th>Item</th><th>Due Date</th></tr></thead>');
    });

    test('_classifyCompleteness accurately categorizes exact totals, partial results, empty results and fallback/failed queries', () => {
        expect(ControllerClass._classifyCompleteness(10, 10, false, false)).toBe('EXACT_TOTAL');
        expect(ControllerClass._classifyCompleteness(15, 10, false, false)).toBe('EXACT_TOTAL');
        expect(ControllerClass._classifyCompleteness(5, 20, false, false)).toBe('PARTIAL_RESULT');
        expect(ControllerClass._classifyCompleteness(10, null, false, false)).toBe('PARTIAL_RESULT');
        expect(ControllerClass._classifyCompleteness(300, 1500, false, false)).toBe('PARTIAL_RESULT');
        expect(ControllerClass._classifyCompleteness(0, 0, false, false)).toBe('EMPTY_RESULT');
        expect(ControllerClass._classifyCompleteness(0, null, false, false)).toBe('EMPTY_RESULT');
        expect(ControllerClass._classifyCompleteness(10, 10, true, false)).toBe('FAILED_QUERY_FALLBACK');
        expect(ControllerClass._classifyCompleteness(10, 10, false, true)).toBe('FAILED_QUERY_FALLBACK');
        expect(ControllerClass._classifyCompleteness(0, 0, true, true)).toBe('FAILED_QUERY_FALLBACK');
        expect(ControllerClass._classifyCompleteness(5, 20, true, false)).toBe('FAILED_QUERY_FALLBACK');
    });

    test('_buildAISystemPrompt instructs model on data completeness and never presents capped context as complete dataset', () => {
        const pPartial = ControllerClass._buildAISystemPrompt([{ po: '1' }], [], { shown: 40, total: 1000, filtered: false });
        expect(pPartial).toContain('DATA COMPLETENESS STATUS: PARTIAL_RESULT');
        expect(pPartial).toContain('NEVER present capped context rows as complete dataset analysis');
        expect(pPartial).toContain('The context is capped at 40 purchase orders out of 1000 total matching records in SAP');
        expect(pPartial).toContain('AGGREGATES over the included purchase orders (PARTIAL, computed ONLY over the 40 included purchase orders; do not present as entire dataset totals)');
        expect(pPartial).toContain('DETERMINISTIC DATASET CALCULATION PROTOCOL:');
        expect(pPartial).toContain('For total counts across the list, use SCOPE.total or STATUS COUNTS (exact, server-calculated)');
        expect(pPartial).toContain('use TOP_PURCHASE_ORDERS_BY_NET_AMOUNT (exact, server-sorted across the entire filtered dataset)');

        const pFallback = ControllerClass._buildAISystemPrompt([{ po: '1' }], [], { shown: 5, total: 50, isFallback: true, queryFailed: true });
        expect(pFallback).toContain('DATA COMPLETENESS STATUS: FAILED_QUERY_FALLBACK');
        expect(pFallback).toContain('NEVER present fallback table rows as complete dataset analysis');
        expect(pFallback).toContain('[Data Scope: Fallback Table Rows (Query Failed)]');
        expect(pFallback).toContain('[Retrieval Status: FAILED_QUERY_FALLBACK]');

        const pExact = ControllerClass._buildAISystemPrompt([{ po: '1' }, { po: '2' }], [], { shown: 2, total: 2 });
        expect(pExact).toContain('DATA COMPLETENESS STATUS: EXACT_TOTAL');
        expect(pExact).toContain('[Data Scope: Complete Dataset (2 POs)]');

        const pEmpty = ControllerClass._buildAISystemPrompt([], [], { shown: 0, total: 0 });
        expect(pEmpty).toContain('DATA COMPLETENESS STATUS: EMPTY_RESULT');
        expect(pEmpty).toContain('[Data Scope: Empty Result (0 POs)]');
    });

    test('_aiMetaText and _aiMetaTooltip distinguish exact, partial, empty, and fallback states', () => {
        const ctl = { getText: (k, a) => a ? `${k}:${a.join(",")}` : k };
        const metaPartial = ControllerClass._aiMetaText(ctl, { shown: 40, total: 1000, completeness: 'PARTIAL_RESULT' }, 'gemini-1.5');
        expect(metaPartial).toBe('aiMetaTotal:1000 · aiMetaRows:40 · aiMetaModel:gemini-1.5');

        const tipPartial = ControllerClass._aiMetaTooltip({ shown: 40, total: 1000, filtered: true, completeness: 'PARTIAL_RESULT' });
        expect(tipPartial).toContain('1000 purchase orders in the filtered list (server count)');
        expect(tipPartial).toContain('Partial result: 40 of 1000 purchase orders loaded (capped context; row aggregates are partial).');

        const metaFallback = ControllerClass._aiMetaText(ctl, { shown: 5, total: 1000, isFallback: true, queryFailed: true }, 'gemini-1.5');
        expect(metaFallback).toBe('aiMetaFallback · aiMetaRows:5 · aiMetaModel:gemini-1.5');

        const tipFallback = ControllerClass._aiMetaTooltip({ shown: 5, total: 1000, isFallback: true, queryFailed: true, completeness: 'FAILED_QUERY_FALLBACK' });
        expect(tipFallback).toContain('Fallback table rows only (server query failed; incomplete context)');

        const tipExact = ControllerClass._aiMetaTooltip({ shown: 10, total: 10, completeness: 'EXACT_TOTAL' });
        expect(tipExact).toContain('Exact totals: all 10 matching purchase orders analyzed.');

        const tipEmpty = ControllerClass._aiMetaTooltip({ shown: 0, total: 0, completeness: 'EMPTY_RESULT' });
        expect(tipEmpty).toContain('Empty result: 0 purchase orders match.');
    });

    test('_toHtml maps semantic completeness states to appropriate badge CSS classes', () => {
        const md = '[Data Scope: Capped Context (40 of 1234 POs)]\n' +
            '[Data Scope: Fallback Table Rows (Query Failed)]\n' +
            '[Retrieval Status: FAILED_QUERY_FALLBACK]\n' +
            '[Retrieval Status: NOT_FOUND_IN_SAP]\n' +
            '[Data Scope: Empty Result (0 POs)]\n' +
            '[Data Scope: Complete Dataset (20 POs)]\n' +
            '[Retrieval Status: VERIFIED_LIVE_SAP]';
        const html = ControllerClass._toHtml(md);
        expect(html).toContain('<span class="aiBadge aiBadgePartial">Data Scope: Capped Context (40 of 1234 POs)</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeFailed">Data Scope: Fallback Table Rows (Query Failed)</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeFailed">Retrieval Status: FAILED_QUERY_FALLBACK</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeFailed">Retrieval Status: NOT_FOUND_IN_SAP</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeEmpty">Data Scope: Empty Result (0 POs)</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeScope">Data Scope: Complete Dataset (20 POs)</span>');
        expect(html).toContain('<span class="aiBadge aiBadgeRetrieval">Retrieval Status: VERIFIED_LIVE_SAP</span>');
    });
});
