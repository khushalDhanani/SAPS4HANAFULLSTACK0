'use strict';

const {
    getControllerClass,
    mkController,
    resetMocks,
    mockPost,
    mockGet,
    mockFragmentLoad,
    mockAnnounce
} = require('./purchaseOrdersAskAIHelper');

describe('PurchaseOrders Ask AI helpers - streaming, retrieval and status/item batching', () => {
    let ControllerClass;

    beforeEach(() => {
        ControllerClass = getControllerClass();
        resetMocks();
    });

    test('truncated stream (finish_reason=length) appends a hint; thinking heartbeats are ignored', async () => {
        const { c, data } = mkController('q');
        const chunks = ['data: {"thinking":true}\n\ndata: {"delta":"partial"}\n\ndata: {"done":true,"model":"m","finishReason":"length"}\n\n'];
        let i = 0;
        global.fetch = jest.fn().mockResolvedValue({ ok: true, body: { getReader: () => ({ read: () => Promise.resolve(i < chunks.length ? { value: new TextEncoder().encode(chunks[i++]), done: false } : { done: true }) }) } });
        await c.onAIAsk();
        expect(data.messages[1].content).toBe('partial\n\n_aiTruncated_');
    });

    test('_parseSSE splits complete events and keeps the unterminated tail', () => {
        const r = ControllerClass._parseSSE('data: {"delta":"He"}\n\ndata: {"delta":"llo"}\n\ndata: {"do');
        expect(r.events).toEqual([{ delta: 'He' }, { delta: 'llo' }]);
        expect(r.rest).toBe('data: {"do');
    });

    test('streams the answer progressively and finishes with model + caption', async () => {
        const { c, data } = mkController('stream me');
        const chunks = ['data: {"delta":"Hel"}\n\n', 'data: {"delta":"lo **x**"}\n\ndata: {"done":true,"model":"m-s"}\n\n'];
        let i = 0;
        const enc = new TextEncoder();
        global.fetch = jest.fn().mockResolvedValue({ ok: true, body: { getReader: () => ({ read: () => Promise.resolve(i < chunks.length ? { value: enc.encode(chunks[i++]), done: false } : { done: true }) }) } });
        const seen = [];
        const origRefresh = c._refreshAIMessages;
        c._refreshAIMessages = function (a, now) { seen.push(a[a.length - 1].content); return origRefresh.call(this, a, now); };
        await c.onAIAsk();
        expect(global.fetch).toHaveBeenCalledWith('/ai/chat/stream', expect.objectContaining({ method: 'POST' }));
        // The server checks the CSRF token on cookie-session writes (srv/auth/csrf.js, audit F5).
        expect(global.fetch.mock.calls[0][1].headers['X-CSRF-Token']).toBe('csrf-t');
        expect(mockPost).not.toHaveBeenCalled();
        expect(seen).toContain('Hel');
        expect(data.messages[1]).toMatchObject({ role: 'assistant', content: 'Hello **x**', html: '<p>Hello <strong>x</strong></p>' });
        expect(data.messages[1].meta).toContain('aiMetaModel:m-s');
        expect(data.busy).toBe(false);
    });

    test('falls back to the OData action when the stream cannot start, and errors after first chunk are shown', async () => {
        const { c, data } = mkController('q');
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });
        mockPost.mockResolvedValue({ answer: 'via odata', model: 'm' });
        await c.onAIAsk();
        expect(data.messages[1].content).toBe('via odata');

        data.question = 'again';
        const chunks = ['data: {"delta":"part"}\n\ndata: {"error":"AI provider error: boom","status":502}\n\n'];
        let i = 0;
        global.fetch = jest.fn().mockResolvedValue({ ok: true, body: { getReader: () => ({ read: () => Promise.resolve(i < chunks.length ? { value: new TextEncoder().encode(chunks[i++]), done: false } : { done: true }) }) } });
        mockPost.mockClear();
        await c.onAIAsk();
        expect(mockPost).not.toHaveBeenCalled();
        expect(data.messages[data.messages.length - 1]).toMatchObject({ role: 'assistant', error: true, content: 'AI provider error: boom' });
    });

    test('onAIAsk sends history + system prompt and appends assistant bubble', async () => {
        const { c, data } = mkController(' hi ');
        mockPost.mockResolvedValue({ answer: 'One PO', model: 'm' });
        await c.onAIAsk();
        expect(mockAnnounce).toHaveBeenCalledWith('One PO', 'Polite');
        expect(mockPost).toHaveBeenCalledWith('/odata/v4/ai/chat', {
            messages: [{ role: 'user', content: 'hi' }], system: expect.stringContaining('"po":"1"')
        });
        expect(data.messages.map(m => m.role)).toEqual(['user', 'assistant']);
        expect(data.messages[1].html).toContain('<p>One PO</p>');
        expect(data.messages[1].meta).toBe('aiMetaTotal:1234 · aiMetaRows:1 · aiMetaModel:m');
        expect(data.messages[1].metaTooltip).toContain('1234 purchase orders in the filtered list');
        expect(data.question).toBe('');
        expect(data.busy).toBe(false);

        // second turn carries the history, error bubbles excluded
        data.question = 'more';
        data.messages.push({ role: 'assistant', error: true, content: 'boom' });
        await c.onAIAsk();
        expect(mockPost.mock.calls[1][1].messages).toEqual([
            { role: 'user', content: 'hi' }, { role: 'assistant', content: 'One PO' }, { role: 'user', content: 'more' }
        ]);
    });

    test('onAIAsk shows provider error as error bubble and ignores empty/busy', async () => {
        const { c, data } = mkController('q');
        mockPost.mockRejectedValue(new Error('AI provider error: 429'));
        await c.onAIAsk();
        expect(mockAnnounce).toHaveBeenCalledWith('AI provider error: 429', 'Polite');
        expect(data.messages[1]).toMatchObject({ role: 'assistant', error: true, content: 'AI provider error: 429' });
        expect(data.busy).toBe(false);
        mockPost.mockClear();
        data.question = '';
        expect(c.onAIAsk()).toBeUndefined();
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('_extractPONumbers finds 10-digit numbers only, deduped', () => {
        expect(ControllerClass._extractPONumbers('PO 6100000059 and 6100000059, item 10, qty 12345678901'))
            .toEqual(['6100000059']);
        expect(ControllerClass._extractPONumbers('')).toEqual([]);
    });

    test('PO number in question is fetched with items and replaces the table row', async () => {
        const { c, data } = mkController('status of 6100000059?');
        mockGet.mockResolvedValue({ PurchaseOrder: '6100000059', SupplierName: 'Zed', PurchasingDocumentStatusName: 'Open',
            to_PurchaseOrderItem: [{ PurchaseOrderItem: '10', Material: 'M1', OrderQuantity: '5', NetAmount: '50', FirstDeliveryDate: '2026-10-01T00:00:00Z' }] });
        mockPost.mockResolvedValue({ answer: 'Open', model: 'm' });
        await c.onAIAsk();
        expect(mockGet).toHaveBeenCalledWith(expect.stringContaining("/PurchaseOrders('6100000059')?$expand=to_PurchaseOrderItem"));
        const sys = mockPost.mock.calls[0][1].system;
        expect(sys).toContain('"po":"6100000059"');
        expect(sys).toContain('"items":[{"item":"10","material":"M1"');
        expect(sys).not.toContain('do NOT exist');
        expect(data.messages[1].content).toBe('Open');
    });

    test('unknown PO number is reported as not found in the prompt', async () => {
        const { c } = mkController('what about 9999999999');
        mockPost.mockResolvedValue({ answer: 'n/a', model: 'm' });
        await c.onAIAsk();
        expect(mockPost.mock.calls[0][1].system).toContain('do NOT exist or are not accessible: 9999999999');
    });

    test('widget mounts once into the page and opens/closes via the model', async () => {
        const c = new ControllerClass();
        const data = {};
        const model = { getProperty: p => data[p.slice(1)], setProperty: (p, v) => { data[p.slice(1)] = v; } };
        const page = { addContent: jest.fn() };
        c.getView = () => ({ getId: () => 'v', setModel: (m) => { Object.assign(data, m.d); }, getModel: () => model });
        c.byId = id => id === 'purchaseOrdersPage' ? page : null;
        mockFragmentLoad.mockResolvedValue([{ id: 'fab' }, { id: 'widget' }]);
        await c._initAIWidget();
        await c._initAIWidget();
        expect(mockFragmentLoad).toHaveBeenCalledTimes(1);
        expect(page.addContent).toHaveBeenCalledTimes(2);
        expect(data.open).toBe(false);
        await c.onAskAI();
        expect(data.open).toBe(true);
        c.onAIClose();
        expect(data.open).toBe(false);
    });

    test('_statusFilter matches the Status column (SAP code, not deleted / Deleted) and _asksAboutStatus detects status questions', () => {
        const f = ControllerClass._statusFilter('04');
        expect(f.and).toBe(true);
        expect(f.filters.map(x => [x.path, x.op, x.v])).toEqual([['PurchasingDocumentStatus', 'EQ', '04'], ['PurchasingDocumentDeletionCode', 'NE', 'L']]);
        const d = ControllerClass._statusFilter('Deleted');
        expect([d.path, d.op, d.v]).toEqual(['PurchasingDocumentDeletionCode', 'EQ', 'L']);
        ['', 'Approved', 'Draft', 'true', '4', '004', undefined].forEach(k => expect(ControllerClass._statusFilter(k)).toBeNull());
        expect(ControllerClass._asksAboutStatus('How many open POs?')).toBe(true);
        expect(ControllerClass._asksAboutStatus('Which supplier appears most often?')).toBe(false);
    });

    test('status question adds exact server-side status counts by SAP status code to the prompt', async () => {
        const { c } = mkController('how many open POs?');
        const counts = { all: 2800, '01': 38, '02': 149, '04': 1441 };
        c.byId = id => id === 'purchaseOrdersTable' ? {
            getBinding: () => ({ getCurrentContexts: () => [], getCount: () => 2800, getFilters: () => [] }),
            getModel: () => ({ bindList: (path, ctx, sorters, filters) => {
                const code = filters && filters.length ? filters[0].v : 'all';
                return { requestContexts: () => Promise.resolve([]), getCount: () => counts[code] ?? 0, destroy: jest.fn() };
            } })
        } : null;
        mockPost.mockResolvedValue({ answer: '187', model: 'm' });
        await c.onAIAsk();
        const sys = mockPost.mock.calls[0][1].system;
        expect(sys).toContain('STATUS COUNTS for the whole list by SAP status (server-side, exact): 01 Draft = 38, 02 In Approval = 149, 03 Not Yet Sent = 0, 04 Sent = 1441, 05 Follow-On Documents = 0, 08 Released = 0, 38 Rejected = 0, Other = 1172');
    });

    test('item questions fetch line items in PO batches and add item aggregates to the prompt', async () => {
        const { c } = mkController('Which material is ordered most and in which plant?');
        expect(ControllerClass._asksAboutItems('how many POs per group')).toBe(false);
        const pos = Array.from({ length: 90 }, (_, i) => 'P' + i);
        const bindCalls = [];
        c.byId = id => id === 'purchaseOrdersTable' ? {
            getBinding: () => ({ getCurrentContexts: () => [], getCount: () => 90, getFilters: () => [] }),
            getModel: () => ({ bindList: (path, ctx, sorters, filters) => {
                bindCalls.push({ path, n: filters && filters[0] && filters[0].filters ? filters[0].filters.length : 0 });
                if (path === '/PurchaseOrderItems') {
                    const k = filters[0].filters.length;
                    return { requestContexts: () => Promise.resolve(Array.from({ length: k }, (_, i) => ({ getObject: () => ({ PurchaseOrder: filters[0].filters[i].v, PurchaseOrderItem: '00010', Material: i % 2 ? 'M1' : 'M2', PurchaseOrderItemText: 'T', Plant: '1120', OrderQuantity: '2.5', PurchaseOrderQuantityUnit: 'KG', NetAmount: '10', DocumentCurrency: 'INR' }) }))), destroy: jest.fn() };
                }
                return { requestContexts: () => Promise.resolve(pos.map(po => ({ getObject: () => ({ PurchaseOrder: po }) }))), getCount: () => 90, destroy: jest.fn() };
            } })
        } : null;
        mockPost.mockResolvedValue({ answer: 'M2', model: 'm' });
        await c.onAIAsk();
        const itemCalls = bindCalls.filter(b => b.path === '/PurchaseOrderItems');
        expect(itemCalls.map(b => b.n)).toEqual([40, 40, 10]);
        const sys = mockPost.mock.calls[0][1].system;
        expect(sys).toContain('ITEM_AGGREGATES');
        expect(sys).toContain('"byMaterial":[{"key":"M2 T","items":45,"qty":{"KG":112.5},"net":{"INR":450}}');
        expect(sys).toContain('"purchaseOrders":90');
        expect(sys).toContain('PURCHASE_ORDER_ITEMS');
    });

    test('_extractSearchTerms keeps product words and drops stop words / PO numbers', () => {
        expect(ControllerClass._extractSearchTerms('Do we have any purchase orders for Apple Macbook pro?')).toEqual(['Apple', 'Macbook', 'pro']);
        expect(ControllerClass._extractSearchTerms('How many POs per purchasing group?')).toEqual([]);
        expect(ControllerClass._extractSearchTerms('status of 6100000059')).toEqual([]);
    });

    test('search terms trigger a whole-list item search and matching PO headers join the context', async () => {
        const { c } = mkController('Any POs for Macbook?');
        const paths = [];
        c.byId = id => id === 'purchaseOrdersTable' ? {
            getBinding: () => ({ getCurrentContexts: () => [], getCount: () => 3, getFilters: () => [] }),
            getModel: () => ({ bindList: (path, ctx, sorters, filters) => {
                paths.push(path + (filters && filters[0] && filters[0].filters ? ':' + filters[0].filters.length : ''));
                if (path === '/PurchaseOrderItems') {
                    return { requestContexts: () => Promise.resolve([{ getObject: () => ({ PurchaseOrder: '8000000052', PurchaseOrderItem: '00010', Material: '8000009753', PurchaseOrderItemText: 'Apple Macbook Pro 14", M5', OrderQuantity: '2', PurchaseOrderQuantityUnit: 'NOS', NetAmount: '400000', DocumentCurrency: 'INR' }) }]), getCount: () => 37, destroy: jest.fn() };
                }
                if (filters && filters[0] && filters[0].filters && filters[0].filters[0].path === 'PurchaseOrder') {
                    return { requestContexts: () => Promise.resolve([{ getObject: () => ({ PurchaseOrder: '8000000052', SupplierName: 'iStore' }) }]), destroy: jest.fn() };
                }
                return { requestContexts: () => Promise.resolve([{ getObject: () => ({ PurchaseOrder: '1' }) }]), getCount: () => 3, destroy: jest.fn() };
            } })
        } : null;
        mockPost.mockResolvedValue({ answer: 'yes', model: 'm' });
        await c.onAIAsk();
        expect(paths).toContain('/PurchaseOrderItems:1');
        const sys = mockPost.mock.calls[0][1].system;
        expect(sys).toContain('ITEM_SEARCH: a server-side search over ALL purchase order items');
        expect(sys).toContain('ALL the terms ["Macbook"] found 37 matching line items');
        expect(sys).toContain('"bySupplier":[{"key":"? iStore","items":1');
        expect(sys).toContain('Apple Macbook Pro 14');
        expect(sys).toContain('"supplierName":"iStore"');
    });

    test('search falls back from ALL terms to ANY term when nothing matches', async () => {
        const { c } = mkController('Macbook or laptop');
        const modes = [];
        c.byId = id => id === 'purchaseOrdersTable' ? {
            getBinding: () => ({ getCurrentContexts: () => [], getCount: () => 0, getFilters: () => [] }),
            getModel: () => ({ bindList: (path, ctx, sorters, filters) => {
                if (path === '/PurchaseOrderItems') {
                    modes.push(filters[0].and);
                    const hit = filters[0].and === false;
                    return { requestContexts: () => Promise.resolve(hit ? [{ getObject: () => ({ PurchaseOrder: '1', PurchaseOrderItemText: 'Laptop' }) }] : []), getCount: () => hit ? 8 : 0, destroy: jest.fn() };
                }
                return { requestContexts: () => Promise.resolve([]), getCount: () => 0, destroy: jest.fn() };
            } })
        } : null;
        mockPost.mockResolvedValue({ answer: 'x', model: 'm' });
        await c.onAIAsk();
        expect(modes).toEqual([true, false]);
        expect(mockPost.mock.calls[0][1].system).toContain('ANY of the terms ["Macbook","laptop"] found 8');
    });

    test('_asksAboutItems detects due date, schedule and overdue queries', () => {
        expect(ControllerClass._asksAboutItems('which POs are due on 30 October?')).toBe(true);
        expect(ControllerClass._asksAboutItems('when is the scheduled delivery date?')).toBe(true);
        expect(ControllerClass._asksAboutItems('any overdue orders?')).toBe(true);
    });

    test('_fetchMentionedPurchaseOrders tags verified live SAP retrieval status and scope', async () => {
        const { c } = mkController('what about 4500001234?');
        mockGet.mockResolvedValue({
            PurchaseOrder: '4500001234', Supplier: '100001', SupplierName: 'ACME', PurchasingDocumentStatusName: 'Released',
            to_PurchaseOrderItem: [
                { PurchaseOrderItem: '00010', Material: 'M100', PurchaseOrderItemText: 'Valve', OrderQuantity: '10', PurchaseOrderQuantityUnit: 'EA', NetAmount: '1200', FirstDeliveryDate: '2026-10-30T00:00:00Z' }
            ]
        });
        mockPost.mockResolvedValue({ answer: 'ok', model: 'm' });
        await c.onAIAsk();
        const sys = mockPost.mock.calls[0][1].system;
        expect(sys).toContain('"retrievalStatus":"VERIFIED_LIVE_SAP"');
        expect(sys).toContain('"dataScope":"Single Document Expand (/PurchaseOrders(\'4500001234\')?$expand=to_PurchaseOrderItem)"');
        expect(sys).toContain('"delivery":"2026-10-30"');
    });
});
