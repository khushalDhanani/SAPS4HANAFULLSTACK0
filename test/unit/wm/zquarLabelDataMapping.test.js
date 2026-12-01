'use strict';

/**
 * ZQUAR 4 x 6 label: CAP label rows -> label fields & inspection lot data mapping.
 */
const {
    Layout, Pdf, Rows, jsPDF, TEXTS, L4x6, textItems
} = require('./zquarLabelHelper');

describe('Phase B: CAP label rows -> label fields (mapping decided with the user)', () => {
    // One CAP row as QuarantineLabelService.labelRows returns it (synthetic DEMO data)
    const capRow = {
        MaterialDescription: 'DEMO MATERIAL 01', Material: '000000000000123456', MaterialDocument: '9900000001', PostingDate: '2026-10-27', Batch: 'DEMOB1',
        SupplierBatch: 'DM-001', SupplierName: 'DEMO SUPPLIER', BatchCharacteristics: 'DEMO-MFR', ManufacturingDate: '2026-10-01',
        DateKind: 'EXPIRY', DateValue: '2027-04-01', PostedQuantity: '140.00 KG', ContainerQuantity: '10.005', Unit: 'KG',
        Container: '1 OF 14', StorageUnit: '00000000009900000001', Text: 'DM12345678', InspectionLot: '010000005588'
    };

    it('maps every label field, with DD/MM/YYYY dates, 2-decimal net weight with a space and no leading zeros', () => {
        expect(Rows.toLabels([capRow], TEXTS)).toEqual([{
            materialName: 'DEMO MATERIAL 01', itemCode: '123456', materialCode: '123456', grnNo: '9900000001', grnDate: '27/10/2026', inwNo: 'DM12345678',
            inspectionLot: '010000005588',
            qtyReceived: '140.00 KG', containerNo: '1 of 14', manufacturer: 'DEMO-MFR', supplier: 'DEMO SUPPLIER',
            batchNo: 'DM-001', mfgDate: '01/10/2026', expiryDate: '01/04/2027', netWeight: '10.01 KG', barcode: '9900000001',
            preparedBy: '-', captions: undefined
        }]);
    });

    it('prefers SAP PreparedBy from row and falls back to generator user or empty', () => {
        const sapRow = { ...capRow, PreparedBy: 'SAP_USER_12' };
        expect(Rows.toLabels([sapRow], TEXTS, 'DEMO-USER')[0].preparedBy).toBe('SAP_USER_12');
        expect(Rows.toLabels([capRow, capRow], TEXTS, 'DEMO-USER').map((r) => r.preparedBy)).toEqual(['DEMO-USER', 'DEMO-USER']);
        expect(Rows.toLabels([capRow], TEXTS)[0].preparedBy).toBe('-');
    });

    it('prefers InwardNo and falls back to Text or empty', () => {
        expect(Rows.toLabels([{ ...capRow, InwardNo: 'INW-999', Text: '' }], TEXTS)[0].inwNo).toBe('INW-999');
        expect(Rows.toLabels([{ ...capRow, InwardNo: '', Text: 'TEXT-888' }], TEXTS)[0].inwNo).toBe('TEXT-888');
        expect(Rows.toLabels([{ ...capRow, InwardNo: '', Text: '' }], TEXTS)[0].inwNo).toBe('-');
    });

    it('a retest date keeps its own caption instead of "Expiry Date"', () => {
        const [l] = Rows.toLabels([{ ...capRow, DateKind: 'RETEST' }], TEXTS);
        expect(l.captions).toEqual({ expiryDate: TEXTS.retestDate });
        const r = Layout.render(L4x6(), l, TEXTS);
        expect(textItems(r).map((i) => i.text)).toContain('Retest Date');
        expect(textItems(r).map((i) => i.text)).not.toContain(TEXTS.expiryDate);
    });

    it('empty or odd values: empty values become dash (-), alphanumeric storage units keep their zeros', () => {
        const [l] = Rows.toLabels([{ Container: '1 OF 1', StorageUnit: '00DEMO', DateValue: '', ContainerQuantity: '' }], TEXTS);
        expect(l).toMatchObject({ grnDate: '-', expiryDate: '-', netWeight: '-', barcode: '00DEMO', inwNo: '-', batchNo: '-' });
        expect(Rows.twoDecimals('5.000-')).toBe('5.000-'); // not a number: unchanged, never guessed
        expect(Rows.withoutLeadingZeros('0000000000')).toBe('0');
    });

    it('CAP rows -> mapping -> renderer -> PDF: one 288 x 432 pt page per container', () => {
        const rows = Array.from({ length: 3 }, (_, i) => ({ ...capRow, Container: `${i + 1} OF 3`, StorageUnit: `0000000000990000000${i + 1}` }));
        const g = Pdf.generate(jsPDF, Rows.toLabels(rows, TEXTS), TEXTS, {});
        const s = Buffer.from(g.doc.output('arraybuffer')).toString('latin1');
        expect(s.match(/\/MediaBox\s*\[[^\]]*\]/g)).toHaveLength(3);
        expect(g.warnings).toEqual([]);
    });

    it('a storage unit too long for the barcode fails with a coded error naming the label', () => {
        const rows = Rows.toLabels([capRow, { ...capRow, StorageUnit: 'DEMO-STORAGE-UNIT-20' }], TEXTS);
        expect(() => Pdf.generate(jsPDF, rows, TEXTS, {})).toThrow(expect.objectContaining({ code: 'barcodeTooLong', label: 2 }));
    });
});
