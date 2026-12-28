/**
 * Focused tests for the HandlingUnits controller print/download logic that is pure enough to exercise
 * without a UI5 runtime: the large-job confirmation thresholds (button actions), the row-button -> HU
 * mapping (from the binding context, never a row index), and the /printing busy toggle.
 */
const P = '../../../app/fiori-app/webapp/modules/wm/handling-unit/util/';

// Real Barcode + HuLabelPrinter + HuLabelLayout (all pure); everything else is mocked.
let Barcode, Printer, Layout;
global.window = global.window || {};
global.sap = { ui: { define: (d, f) => { Barcode = f(); }, require: { toUrl: () => '' } } };
require(P + 'Barcode.js');
global.sap.ui.define = (d, f) => { Layout = f(Barcode); };
require(P + 'HuLabelLayout.js');
global.sap.ui.define = (d, f) => { Printer = f(Barcode, Layout); };
require(P + 'HuLabelPrinter.js');

// Mocks shared across tests.
const ODataClient = { post: jest.fn(), get: jest.fn() };
const HuLabelPdf = { download: jest.fn(() => Promise.resolve()) };
const HuBatchReader = { read: jest.fn(() => Promise.resolve([])) };
const MessageToast = { show: jest.fn() };
const MBox = { Action: { OK: 'OK', CANCEL: 'CANCEL' }, confirm: jest.fn(), warning: jest.fn(), error: jest.fn() };
const BusyDialog = function () { return { open() {}, close() {}, setText() {}, destroy() {} }; };
const PmValueHelp = { openTableSelectDialog: jest.fn() };
const HuLabelSizeDialog = { open: jest.fn(() => Promise.resolve('B')) }; // default: user picks B

// Load the controller, capturing the methods object from BaseController.extend(name, obj).
let ctrl;
const BaseController = { extend: (name, obj) => { ctrl = obj; return obj; } };
global.sap.ui.define = (deps, f) => {
    f(BaseController, function () {}, ODataClient, {}, MessageToast, MBox, BusyDialog, Printer, HuLabelPdf, HuBatchReader, Layout, HuLabelSizeDialog,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, PmValueHelp);
};
require('../../../app/fiori-app/webapp/modules/wm/handling-unit/controller/HandlingUnits.controller.js');

/** A `this` whose missing members fall through to the real controller methods. */
function subject(overrides) {
    const model = { _d: {}, getProperty(p) { return this._d[p]; }, setProperty(p, v) { this._d[p] = v; } };
    const base = Object.create(ctrl);
    return Object.assign(base, {
        _model: model,
        getModel: () => model,
        getText: (k) => k,
        _labelTexts: () => ({}),
        byId: () => ({ getSelectedItems: () => [], getItems: () => [] })
    }, overrides);
}

function rowButton(huId, extra) {
    let busy = false;
    return Object.assign({
        getBindingContext: () => ({ getObject: () => ({ HandlingUnitExternalID: huId, CreationDateTime: '2026-10-06' }) }),
        setBusyIndicatorDelay() {}, getBusy: () => busy, setBusy: jest.fn((v) => { busy = v; })
    }, extra);
}

beforeEach(() => { jest.clearAllMocks(); });

describe('size picker wiring (dialog -> job at the chosen size)', () => {
    it('onRowDownload downloads at the picked size with a _<size> filename suffix', async () => {
        HuLabelSizeDialog.open.mockResolvedValueOnce('C');
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: 'HU9', MaterialName: 'Pump', SerialNumber: '' }] });
        const btn = rowButton('HU9');
        await subject().onRowDownload({ getSource: () => btn });
        expect(HuLabelSizeDialog.open.mock.calls[0][1]).toMatchObject({ verb: 'download', count: 1 });
        const [labels, file, size] = HuLabelPdf.download.mock.calls[0];
        expect(file).toBe('HU_HU9_C.pdf');
        expect(size).toBe('C');
        expect(labels[0].huNumber).toBe('HU9');
    });
    it('Cancel on the picker (null) runs no job — no read, no download', async () => {
        HuLabelSizeDialog.open.mockResolvedValueOnce(null);
        await subject().onRowDownload({ getSource: () => rowButton('HU9') });
        expect(ODataClient.post).not.toHaveBeenCalled();
        expect(HuLabelPdf.download).not.toHaveBeenCalled();
    });
    it('onDownloadSelected names the bulk file HU_labels_<stamp>_<size>.pdf and passes the size', async () => {
        HuLabelSizeDialog.open.mockResolvedValueOnce('A');
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: '1000', MaterialName: 'M', SerialNumber: '' }] });
        const rows = [{ HandlingUnitExternalID: '1000', CreationDateTime: '2026-10-06' }];
        const s = subject({ byId: () => ({ getSelectedItems: () => rows.map((o) => ({ getBindingContext: () => ({ getObject: () => o }) })) }) });
        await s.onDownloadSelected();
        const [, file, size] = HuLabelPdf.download.mock.calls[0];
        expect(file).toMatch(/^HU_labels_\d{8}_\d{4}_A\.pdf$/);
        expect(size).toBe('A');
    });
});

describe('_partitionByFit (Gate 1 routes dense barcodes to a larger size)', () => {
    it('keeps a scannable HU and skips a too-dense one, naming the next size', () => {
        const r = subject()._partitionByFit([{ huNumber: '2000019997' }, { huNumber: 'AB12CD34EF56GH78IJ90' }], 'A');
        expect(r.fit.map((l) => l.huNumber)).toEqual(['2000019997']);
        expect(r.skipped).toHaveLength(1);
        expect(r.skipped[0].huNumber).toBe('AB12CD34EF56GH78IJ90');
        expect(r.skipped[0].reason).toBe('huLabelTooSmall'); // getText stub returns the key
    });
});

describe('_runRowJob (row button -> that row\'s HU, from the binding context)', () => {
    it('reads exactly the row HU and outputs a label for it', async () => {
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: 'HU9', MaterialName: 'Pump', SerialNumber: 'S9' }] });
        const out = jest.fn(() => Promise.resolve());
        const btn = rowButton('HU9');
        await subject()._runRowJob(btn, out);
        expect(ODataClient.post.mock.calls[0][0]).toBe('/odata/v4/handling-unit/labels');
        expect(ODataClient.post.mock.calls[0][1]).toEqual({ handlingUnitExternalIDs: ['HU9'] });
        expect(out).toHaveBeenCalledTimes(1);
        const labels = out.mock.calls[0][0];
        expect(labels).toEqual([{ huNumber: 'HU9', materialName: 'Pump', createdDate: '06-Oct-2026', srNo: 'S9' }]);
        expect(btn.setBusy).toHaveBeenCalledWith(true);
        expect(btn.setBusy).toHaveBeenLastCalledWith(false);
    });
    it('ignores a second row job while the first is still busy (double-click guard)', async () => {
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: 'HU9', MaterialName: 'Pump', SerialNumber: 'S9' }] });
        const out = jest.fn(() => Promise.resolve());
        const btn = rowButton('HU9');
        const s = subject();
        const p1 = s._runRowJob(btn, out);
        const r2 = s._runRowJob(btn, out); // second "click" before the first finished
        expect(r2).toBeUndefined();
        await p1;
        expect(out).toHaveBeenCalledTimes(1);
    });
    it('shows a toast and does not output when the HU has bad data', async () => {
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: 'HÜ', MaterialName: 'x' }] }); // non-Code128 id
        const out = jest.fn();
        await subject()._runRowJob(rowButton('HÜ'), out);
        expect(out).not.toHaveBeenCalled();
        expect(MessageToast.show).toHaveBeenCalled();
    });
});

describe('_readLabelRecords (chunked parallel labels())', () => {
    const rows = (n, base = 1000) => Array.from({ length: n }, (_, i) => ({ HandlingUnitExternalID: String(base + i), Warehouse: '', CreationDateTime: '2026-10-06' }));
    const echo = (u, b) => Promise.resolve({ Items: b.handlingUnitExternalIDs.map((id) => ({ HandlingUnitExternalID: id, MaterialName: 'M' + id, SerialNumber: '' })) });

    it('splits into 200-id chunks and keeps results in the original order', async () => {
        ODataClient.post.mockImplementation(echo);
        const r = rows(450);
        const out = await subject()._readLabelRecords(r, () => {}, () => false, []);
        expect(ODataClient.post).toHaveBeenCalledTimes(3); // 200 + 200 + 50
        expect(out.map((x) => x.huNumber)).toEqual(r.map((x) => x.HandlingUnitExternalID)); // order preserved across chunks
        // each POST carries at most 200 ids
        ODataClient.post.mock.calls.forEach((c) => expect(c[1].handlingUnitExternalIDs.length).toBeLessThanOrEqual(200));
    });

    it('aborts the whole job (rejects, no partial) when a chunk fails after retry and fallback', async () => {
        ODataClient.post.mockRejectedValue(new Error('labels down'));      // labels() fails (and its retry)
        HuBatchReader.read.mockRejectedValueOnce(new Error('slow path down')); // the per-HU fallback also fails
        await expect(subject()._readLabelRecords(rows(150), () => {}, () => false, [])).rejects.toThrow(/slow path down|labels down/);
    });

    it('stops launching chunks once cancelled (cancel checked between chunks)', async () => {
        ODataClient.post.mockImplementation(echo);
        let progressTicks = 0; let cancelled = false;
        await subject()._readLabelRecords(rows(800), () => { progressTicks++; if (progressTicks >= 1) { cancelled = true; } }, () => cancelled, []);
        // 4 chunks total; concurrency 3 fire first, then cancel -> the 4th chunk is never requested
        expect(ODataClient.post).toHaveBeenCalledTimes(3);
    });
});

describe('/printing busy flag (disables buttons during a job)', () => {
    it('is set while a bulk job runs and cleared when it finishes', async () => {
        ODataClient.post.mockResolvedValue({ Items: [{ HandlingUnitExternalID: 'HU1', MaterialName: 'Pump', SerialNumber: '' }] });
        const s = subject();
        const out = jest.fn(() => Promise.resolve());
        const p = s._runLabelJob([{ HandlingUnitExternalID: 'HU1', CreationDateTime: '2026-10-06' }], out, 'huPrintSummary');
        expect(s._model.getProperty('/printing')).toBe(true); // set synchronously
        await p;
        expect(s._model.getProperty('/printing')).toBe(false);
        expect(out).toHaveBeenCalledTimes(1);
    });
});

describe('formatCount (KPI count formatting)', () => {
    it('formats thousands with grouping separators', () => {
        const s = subject();
        expect(s.formatCount(17502)).toBe('17,502');
        expect(s.formatCount(1076)).toBe('1,076');
        expect(s.formatCount('7657')).toBe('7,657');
    });

    it('formats zero correctly', () => {
        const s = subject();
        expect(s.formatCount(0)).toBe('0');
        expect(s.formatCount('0')).toBe('0');
    });

    it('returns "-" for missing, null, undefined, empty, or NaN values', () => {
        const s = subject();
        expect(s.formatCount(null)).toBe('-');
        expect(s.formatCount(undefined)).toBe('-');
        expect(s.formatCount('')).toBe('-');
        expect(s.formatCount('abc')).toBe('-');
        expect(s.formatCount(NaN)).toBe('-');
    });
});

describe('_loadKpis (status KPI loading and busy toggle)', () => {
    it('sets kpiBusy, loads statusKpis, updates kpiTotal and kpis, and clears kpiBusy', async () => {
        ODataClient.get.mockResolvedValueOnce({
            Total: 17502,
            Items: [{ code: 'A', name: 'Planned', count: 1076 }, { code: 'B', name: 'Active', count: 7657 }]
        });
        const s = subject();
        const p = s._loadKpis();
        expect(s._model.getProperty('/kpiBusy')).toBe(true);
        await p;
        expect(s._model.getProperty('/kpiTotal')).toBe(17502);
        expect(s._model.getProperty('/kpis')).toHaveLength(2);
        expect(s._model.getProperty('/kpiBusy')).toBe(false);
    });

    it('clears kpiBusy even when statusKpis fails', async () => {
        ODataClient.get.mockRejectedValueOnce(new Error('Network error'));
        const s = subject();
        const p = s._loadKpis();
        expect(s._model.getProperty('/kpiBusy')).toBe(true);
        await p;
        expect(s._model.getProperty('/kpiBusy')).toBe(false);
    });
});

describe('list size (first page, then Load more)', () => {
    const result = (truncated) => ({ Items: [{ HandlingUnitExternalID: '1' }], TotalCount: 1, SapCount: 900, Truncated: truncated });

    it('onGo reads 200 rows and offers Load more when SAP holds more', async () => {
        ODataClient.get.mockResolvedValueOnce(result(true));
        const s = subject();
        s._model._d['/plant'] = '';
        s._model.getData = () => ({ plant: '', storageLocation: '', packagingMaterial: '', handlingUnitExternalID: '', status: '', shippingPoint: '' });
        s.onGo();
        await new Promise(setImmediate);
        expect(ODataClient.get.mock.calls[0][0]).toContain(',limit=200)');
        expect(s._model.getProperty('/canLoadMore')).toBe(true);
    });

    it('onLoadMore reads up to the 1000 cap and then hides Load more', async () => {
        ODataClient.get.mockResolvedValueOnce(result(true));
        const s = subject();
        s._model.getData = () => ({ plant: '', storageLocation: '', packagingMaterial: '', handlingUnitExternalID: '', status: '', shippingPoint: '' });
        s.onLoadMore();
        await new Promise(setImmediate);
        expect(ODataClient.get.mock.calls[0][0]).toContain(',limit=1000)');
        expect(s._model.getProperty('/canLoadMore')).toBe(false);
    });
});

describe('onSubmitCreate after a not-confirmed answer', () => {
    const notConfirmed = 'Create handling unit: SAP may have saved this change to handling unit 2000020166, but it could not be read back, so it is NOT confirmed. Check it in SAP before trying again.';
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('shows the warning, turns submit off, and a second press sends nothing', async () => {
        const c = subject({ blockSubmitIfNotConfirmed: require('../helpers/realBlockSubmit').realBlockSubmit(), getText: (_k, _a, fallback) => fallback || _k });
        c._model.getData = () => c._model._d;
        c._model._d.idempotencyKey = 'wm-hu-test1';
        ODataClient.post.mockReset();
        ODataClient.post.mockRejectedValueOnce(new Error(notConfirmed));

        c.onSubmitCreate();
        await flush();

        expect(c._model.getProperty('/submitBlocked')).toBe(true);
        expect(c._model.getProperty('/error')).toContain('Create is turned off');

        c._model._d.submitBlocked = true;
        c.onSubmitCreate();

        expect(ODataClient.post).toHaveBeenCalledTimes(1);
        expect(ODataClient.post.mock.calls[0][2]).toEqual({ 'Idempotency-Key': 'wm-hu-test1' });
    });
});

test('the status filter is a list that starts with "no filter"', async () => {
    ODataClient.get.mockImplementation((url) => Promise.resolve({ Items: url.includes("'status'") ? [{ key: 'A', text: 'Active' }] : [{ key: '1110', text: 'Plant' }] }));
    const s = subject();
    s._model.setProperty('/vhStatus', [{ key: '', text: 'huStatusAll' }]);
    s._loadValueHelps();
    await new Promise(setImmediate);
    expect(s._model.getProperty('/vhStatus')).toEqual([{ key: '', text: 'huStatusAll' }, { key: 'A', text: 'Active' }]);
    expect(s._model.getProperty('/vhPlant')).toEqual([{ key: '1110', text: 'Plant' }]);
});

test('the value help of a filter lists its suggestions and puts the chosen code into the field', () => {
    const s = subject({ getView: () => 'view' });
    s._model.setProperty('/vhPlant', [{ key: '1110', text: 'Catalyst' }]);
    const setValue = jest.fn();
    s.onValueHelpRequest({ getSource: () => ({ setValue, getBinding: () => ({ getPath: () => '/vhPlant' }) }) });
    const [view, title, entries, choose] = PmValueHelp.openTableSelectDialog.mock.calls[0];
    expect([view, title, entries]).toEqual(['view', 'huPlant', [{ code: '1110', name: 'Catalyst' }]]);
    choose({ code: '1110' });
    expect(setValue).toHaveBeenCalledWith('1110');
});
