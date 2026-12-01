'use strict';

/**
 * ZQUAR 4 x 6 label: vertical variant (left strip with SOP number, barcode left, Aether logo right).
 */
const {
    Layout, Pdf, EPS, TEXTS, DEMO, LVert, find, pdf
} = require('./zquarLabelHelper');

describe('vertical variant (left strip with SOP number)', () => {
    it('layout exposes variant, vertical rule extending up to Prepared by, left strip, barcode left, and logo right', () => {
        const L = LVert();
        expect(L.variant).toBe('vertical');
        expect(L.ruleV.y0).toBe(0);
        expect(L.ruleV.y1).toBeCloseTo(L.rows.end, 1);
        expect(L.ruleV.y1).toBeLessThan(432);
        expect(L.ruleV.x).toBeCloseTo(36.7, 0);
        expect(L.ruleH.y).toBeCloseTo(34 + 1.5, 0);
        expect(L.ruleH.x1).toBe(288);
        expect(L.strip).toBeDefined();
        expect(L.strip.quarantine).toBeDefined();
        expect(L.strip.formNumber).toBeDefined();
        expect(L.strip.center).toBeCloseTo(L.rows.end / 2, 1);
        expect(L.strip.length).toBeCloseTo(L.rows.end - 2 * L.edge, 1);
        expect(L.content.x0).toBeGreaterThan(L.ruleV.x);

        // Barcode positioned on the left side, starting from the "P" position of Prepared by
        expect(L.barcode.x0).toBeCloseTo(L.content.x0, 1);
        expect(L.barcode.firstBarX).toBeCloseTo(L.content.x0, 1);
        expect(L.barcode.right).toBeLessThan(215);
        expect(L.barcode.axis).toBeCloseTo((L.barcode.x0 + L.barcode.right) / 2, 1);

        // Dedicated logo space positioned on the right side
        expect(L.logo).toBeDefined();
        expect(L.logo.x).toBeGreaterThan(L.barcode.right);
        expect(L.logo.x + L.logo.w).toBeLessThanOrEqual(288 - L.edge + EPS);
        expect(L.logo.x + L.logo.w).toBeGreaterThan(260);
        expect(L.logo.y).toBeCloseTo(L.barcode.top, 1);
        expect(L.logo.y + L.logo.h).toBeCloseTo(L.barcode.hrTop + L.barcode.hrPt, 0);
    });

    it('renders QUARANTINE and SOP Number in vertical write up (angle 90) on the left side of vertical rule', () => {
        const L = LVert();
        const r = Layout.render(L, DEMO, TEXTS);
        const q = find(r, TEXTS.quarantine);
        const f = find(r, TEXTS.formNumber);
        expect(q).toBeDefined();
        expect(f).toBeDefined();
        [q, f].forEach((it) => {
            expect(it).toMatchObject({ angle: 90, hScale: 1 });
            expect(it.x).toBeLessThan(L.ruleV.x);
            expect(it.band[0]).toBeGreaterThanOrEqual(0);
            expect(it.band[1]).toBeLessThanOrEqual(L.ruleV.x);
            expect(it.y).toBeGreaterThan(0);
            expect(it.y).toBeLessThanOrEqual(L.ruleV.y1);
        });
        expect(q.bold).toBe(true);
        expect(f.bold).toBe(false);
    });

    it('draws vertical rule extending only up to Prepared by and horizontal rule under company title', () => {
        const L = LVert();
        const r = Layout.render(L, DEMO, TEXTS);
        const rules = r.items.filter((i) => i.kind === 'rule');
        expect(rules).toHaveLength(2);
        const vRule = rules.find((item) => item.w === L.ruleW);
        const hRule = rules.find((item) => item.h === L.ruleW);
        expect(vRule).toBeDefined();
        expect(hRule).toBeDefined();
        expect(vRule.h).toBeCloseTo(L.ruleV.y1, 1);
        expect(vRule.h).toBeLessThan(432);
        expect(vRule.x).toBeCloseTo(L.ruleV.x - L.ruleW / 2, 0);
        expect(hRule.y).toBeCloseTo(L.ruleH.y - L.ruleW / 2, 0);
        expect(hRule.w).toBeCloseTo(288 - vRule.x, 0);
    });

    it('places all 14 field rows in content area right of vertical rule without overlap', () => {
        const L = LVert();
        const r = Layout.render(L, DEMO, TEXTS);
        expect(r.fields).toHaveLength(14);
        r.fields.forEach((fd) => {
            expect(fd.caption.x).toBeGreaterThan(L.ruleV.x);
            expect(fd.value.x).toBeGreaterThan(fd.caption.x);
            expect(fd.value.end).toBeLessThanOrEqual(288);
        });
        // 14th row (Prepared by) ends right at vertical rule termination
        expect(r.fields[13].key).toBe('preparedBy');
        expect(r.fields[13].slot.y1).toBeCloseTo(L.ruleV.y1, 1);
    });

    it('renders barcode on the left side and dedicated Aether corporate logo space on the right without border', () => {
        const L = LVert();
        const r = Layout.render(L, DEMO, TEXTS);

        // Barcode starts exactly from the "P" position of "Prepared by"
        const prepBy = r.fields.find((f) => f.key === 'preparedBy');
        const firstBar = r.items.find((i) => i.kind === 'bar');
        expect(prepBy).toBeDefined();
        expect(firstBar).toBeDefined();
        expect(firstBar.x).toBeCloseTo(prepBy.caption.x, 1);

        // Barcode stays within bounds on the left
        expect(r.barcode).toBeDefined();
        expect(r.barcode.firstBarX).toBeCloseTo(prepBy.caption.x, 1);
        expect(r.barcode.x0).toBeGreaterThanOrEqual(L.edge - EPS);
        expect(r.barcode.x0 + r.barcode.widthPt).toBeLessThanOrEqual(L.barcode.right + EPS);
        const hr = r.items.find((i) => i.kind === 'text' && i.text === DEMO.barcode);
        expect(hr).toBeDefined();
        expect(hr.x).toBeLessThan(L.barcode.right);

        // Dedicated logo on the right without border (no box item)
        const boxItem = r.items.find((i) => i.kind === 'box');
        expect(boxItem).toBeUndefined();

        // Aether logo vector item, fitted with reduced size and balanced alignment
        const logoItem = r.items.find((i) => i.kind === 'logo');
        expect(logoItem).toBeDefined();
        expect(logoItem.paths).toHaveLength(30);
        expect(logoItem.viewBox).toEqual({ w: 4232, h: 2804 });
        expect(logoItem.x).toBeGreaterThan(L.barcode.right);
        expect(logoItem.x + logoItem.w).toBeLessThanOrEqual(288 - L.edge + EPS);
        expect(logoItem.y).toBeGreaterThanOrEqual(L.logo.y);
        expect(logoItem.y + logoItem.h).toBeLessThanOrEqual(L.logo.y + L.logo.h + EPS);
        expect(logoItem.w / logoItem.h).toBeCloseTo(4232 / 2804, 3); // exact aspect ratio preserved
        expect(logoItem.w).toBeLessThan(60); // reduced size (was ~78.7 pt)
        expect(logoItem.w).toBeGreaterThan(45);

        // Balanced horizontal alignment: gap to barcode matches gap to right margin within 1.0 pt
        const leftGap = L.logo.x - L.barcode.right;
        const rightGap = (288 - L.edge) - (L.logo.x + L.logo.w);
        expect(Math.abs(leftGap - rightGap)).toBeLessThan(1.0);
    });

    it('generates valid PDF and HTML with rotated vertical strip texts, barcode left, and Aether SVG logo right', () => {
        const rows = [DEMO];
        const pdfStr = pdf(rows, { variant: 'vertical' });
        expect(pdfStr).toContain('/PrintScaling /None');
        expect(pdfStr).toMatch(/\/MediaBox\s*\[0 0 288\.? 432\.?\]/);

        const h = Pdf.buildHtml(rows, TEXTS, { variant: 'vertical' });
        expect(h).toContain('rotate(-90)');
        expect(h).toContain(TEXTS.quarantine);
        expect(h).toContain(TEXTS.formNumber);
        expect(h).not.toContain('fill="none" stroke="#000"'); // No border box around logo
        expect(h).toContain('<svg x=');
        expect(h).toContain('viewBox="0 0 4232 2804"');
        expect(h).toContain('M1854.06');
    });
});
