'use strict';

/**
 * ZQUAR 4 x 6 label: barcode formatters (Code 128 B) and print document (exact label size).
 */
const {
    Barcode, Layout, Pdf, Printer, EPS, MM, TEXTS, DEMO, L4x6, textItems, top
} = require('./zquarLabelHelper');

describe('ZQUAR 4 x 6 label — barcode & print document', () => {
    it('Code 128 encoder: subset B on request, subset C stays the default for digits (HU label unchanged)', () => {
        expect(Barcode.encode('2000019997')[0]).toBe(105);
        expect(Barcode.encode('2000019997', 'B')[0]).toBe(104);
        expect(Barcode.bars('2000019997', 'B').bars).toHaveLength(40);
    });

    describe('barcode: Code 128 B, bigger, whole-dot module, quiet zones', () => {
        it('10 characters -> 40 bars, 145 modules + 2 x 10 quiet, module 4 dots at 203 dpi, inside the content width', () => {
            const L = L4x6();
            const r = Layout.render(L, DEMO, TEXTS);
            const g = r.barcode;
            const bars = r.items.filter((i) => i.kind === 'bar');
            expect(Barcode.encode(DEMO.barcode, 'B')[0]).toBe(104); // start B, same symbology as today
            expect(bars).toHaveLength(40);
            expect(g.moduleDots).toBe(4);
            expect(g.modulePt).toBeCloseTo(4 * 72 / 203, 12);
            expect(g.totalModules).toBe(11 * (10 + 2) + 13 + 20);
            expect(g.widthPt).toBeCloseTo(165 * 4 * 72 / 203, 9);
            expect(bars[0].x - g.x0).toBeCloseTo(10 * g.modulePt, 9);
            const last = bars[bars.length - 1];
            expect(g.x0 + g.widthPt - (last.x + last.w)).toBeCloseTo(10 * g.modulePt, 9);
            expect(Math.abs(g.x0 + g.widthPt / 2 - L.axis)).toBeLessThanOrEqual(L.dotPt / 2 + EPS); // centred, snapped to a dot
            expect(g.x0).toBeGreaterThanOrEqual(4 * MM - EPS);
            expect(g.x0 + g.widthPt).toBeLessThanOrEqual(288 - 4 * MM + EPS);
            expect(Math.abs(g.x0 / L.dotPt - Math.round(g.x0 / L.dotPt))).toBeLessThan(1e-9);
            bars.forEach((b) => {
                expect(b).toMatchObject({ y: L.barcode.top, h: L.barcode.h });
                expect(Math.abs(b.w / g.modulePt - Math.round(b.w / g.modulePt))).toBeLessThan(1e-9);
                expect([1, 2, 3, 4]).toContain(Math.round(b.w / g.modulePt));
            });
            const hrItem = textItems(r).filter((i) => i.text === DEMO.barcode).pop();
            expect(hrItem.pt).toBe(13);
            expect(hrItem.align).toBe('center'); // centred under the bars
            expect(hrItem.x).toBeCloseTo((bars[0].x + last.x + last.w) / 2, 9);
            expect(top(hrItem)).toBeCloseTo(L.barcode.hrTop, 6);
        });
        it('300 dpi: target 6 whole dots; 10 characters need 237.6 pt there and fit the full content width', () => {
            const L = Layout.layout('4x6', { dpi: 300 });
            const g = Layout.render(L, DEMO, TEXTS).barcode;
            expect(g.moduleDots).toBe(6);
            expect(g.modulePt).toBeCloseTo(6 * 72 / 300, 12);
            expect(g.widthPt).toBeCloseTo(165 * 6 * 72 / 300, 9);
            expect(g.x0 + g.widthPt).toBeLessThanOrEqual(288 - 4 * MM + EPS);
            expect(Layout.barcodeGeometry(L, '99000100010001')).toMatchObject({ moduleDots: 5 }); // longer value: largest whole-dot module
        });
        it('a longer value takes the largest whole-dot module that fits, never below 0.375 mm', () => {
            const g = Layout.barcodeGeometry(L4x6(), 'DEMO-12345678');
            expect(g.moduleDots).toBe(3);
            expect(g.modulePt * 25.4 / 72).toBeGreaterThanOrEqual(0.375 - EPS);
            expect(g.widthPt).toBeLessThanOrEqual(288 - 4 * MM - g.x0 + EPS);
        });
        it('fails with a clear error when even the minimum module does not fit (never squeezed)', () => {
            expect(() => Layout.barcodeGeometry(L4x6(), 'DEMO-1234567890123')).toThrow(/too long for the label.*0\.375 mm/);
            expect(() => Layout.layout('4x6', { dpi: 600 })).toThrow(/203, 300/);
        });
    });

    describe('print document (exact label size, no fit-to-page)', () => {
        const rows = [DEMO, { ...DEMO, supplier: 'A & B <Ltd>', containerNo: '2 of 14', barcode: '9900000002' }];
        const html = () => Pdf.buildHtml(rows, TEXTS, {});

        it('@page is exactly the label (288 x 432 pt) with no margin; one SVG page of that size per label', () => {
            const h = html();
            expect(h).toContain('@page{size:288pt 432pt;margin:0}');
            const svgs = h.match(/<svg [^>]*>/g);
            expect(svgs).toHaveLength(2);
            svgs.forEach((t) => expect(t).toContain('width="288pt" height="432pt" viewBox="0 0 288 432"'));
            expect(h).toMatch(/\.zq\{display:block;break-after:page/);
        });

        it('draws exactly the PDF draw list: same bars, rules and texts at the same coordinates', () => {
            const page = html().split('<svg ')[1];
            const r = Layout.render(L4x6(), DEMO, TEXTS);
            const bars = r.items.filter((i) => i.kind === 'bar');
            expect(page.match(/<rect /g)).toHaveLength(bars.length + 15); // bars + the 15 hairlines
            expect(page).toContain(`<rect x="${bars[0].x}" y="${bars[0].y}" width="${bars[0].w}" height="${bars[0].h}"`);
            expect(page).not.toContain('<line ');
            textItems(r).forEach((t) => expect(page).toContain(`translate(${t.x} ${t.y})`));
            const s0 = r.items.find((i) => i.kind === 'sep');
            expect(page).toContain(`<rect x="${s0.x}" y="${s0.y}" width="${s0.w}" height="${s0.h}" fill="#000" fill-opacity="0.05"`);
            expect(page).toContain('text-anchor="middle">' + TEXTS.quarantine + '<');
            expect(page).toContain('text-anchor="middle">' + TEXTS.title + '<');
        });

        it('escapes values and refuses an undrawable label by number', () => {
            expect(html()).toContain('A &amp; B &lt;Ltd&gt;');
            expect(() => Pdf.buildHtml([DEMO, { ...DEMO, barcode: '9'.repeat(40) }], TEXTS, {}))
                .toThrow(expect.objectContaining({ code: 'barcodeTooLong', label: 2 }));
            expect(() => Pdf.buildHtml([], TEXTS, {})).toThrow('No labels');
        });

        it('print() hands the document to the shared HU iframe printer; errors reject without printing', async () => {
            const spy = jest.spyOn(Printer, 'printHtml').mockResolvedValue();
            await Pdf.print(rows, TEXTS, {});
            expect(spy).toHaveBeenCalledWith(html());
            spy.mockClear();
            await expect(Pdf.print([], TEXTS, {})).rejects.toThrow('No labels');
            expect(spy).not.toHaveBeenCalled();
            spy.mockRestore();
        });
    });
});
