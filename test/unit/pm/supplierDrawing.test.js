'use strict';

const { validateDrawingUpload, MAX_FILE_BYTES } = require('../../../srv/pm/maintenance-order/drawingValidator');

describe('Supplier Drawing Upload Validator', () => {
    const validBase64 = Buffer.from('%PDF-1.4 test drawing').toString('base64');

    test('accepts valid PDF and DWG uploads and normalizes fields', () => {
        const pdf = validateDrawingUpload({
            maintenanceOrder: '004000056006',
            equipment: '10000001',
            tagNumber: 'tag-pump-101',
            documentNumber: 'dwg-001',
            revision: 'a',
            description: 'Pump GA Drawing',
            supplier: 'Acme Engineering',
            fileName: 'pump_ga.pdf',
            contentBase64: `data:application/pdf;base64,${validBase64}`
        });
        expect(pdf.maintenanceOrder).toBe('4000056006');
        expect(pdf.tagNumber).toBe('TAG-PUMP-101');
        expect(pdf.documentNumber).toBe('DWG-001');
        expect(pdf.revision).toBe('A');
        expect(pdf.fileExtension).toBe('PDF');
        expect(pdf.mimeType).toBe('application/pdf');
        expect(pdf.fileSize).toBeGreaterThan(0);

        const dwg = validateDrawingUpload({
            maintenanceOrder: '4000056006',
            tagNumber: 'TAG-VALVE-02',
            documentNumber: 'DWG-002',
            revision: '01',
            supplier: 'Valve Corp',
            fileName: 'valve.dwg',
            contentBase64: validBase64
        });
        expect(dwg.fileExtension).toBe('DWG');
        expect(dwg.mimeType).toBe('application/acad');
    });

    test('the equipment is linked only when asked for with true, and only when there is one', () => {
        const link = (more) => validateDrawingUpload({ maintenanceOrder: '1', tagNumber: 'T', revision: 'A', supplier: 'S', fileName: 'a.pdf', contentBase64: validBase64, ...more }).linkEquipment;
        expect(link({ equipment: '10000001', linkEquipment: true })).toBe(true);
        expect(link({ equipment: '10000001' })).toBe(false);
        expect(link({ equipment: '10000001', linkEquipment: 'false' })).toBe(false);
        expect(link({ equipment: ' ', linkEquipment: true })).toBe(false);
    });

    test('rejects unsupported file formats with 400', () => {
        expect(() => validateDrawingUpload({
            maintenanceOrder: '4000056006',
            tagNumber: 'TAG-1',
            documentNumber: 'DOC-1',
            revision: 'A',
            supplier: 'Acme',
            fileName: 'malware.exe',
            contentBase64: validBase64
        })).toThrow(/Unsupported file format/);
    });

    test('allows blank documentNumber for SAP DMS auto-generation', () => {
        const res = validateDrawingUpload({
            maintenanceOrder: '4000056006',
            tagNumber: 'TAG-1',
            documentNumber: '',
            revision: 'A',
            supplier: 'Acme',
            fileName: 'auto.pdf',
            contentBase64: validBase64
        });
        expect(res.documentNumber).toBe('');
        expect(res.tagNumber).toBe('TAG-1');
    });

    test('rejects missing required metadata with 400', () => {
        expect(() => validateDrawingUpload({
            maintenanceOrder: '4000056006',
            tagNumber: '',
            documentNumber: 'DOC-1',
            revision: 'A',
            supplier: 'Acme',
            fileName: 'test.pdf',
            contentBase64: validBase64
        })).toThrow(/Equipment Tag Number is required/);
    });

    test.each([
        ['maintenanceOrder', '000', 'Maintenance Order number is required.'],
        ['revision', ' ', 'Revision is required.'],
        ['supplier', ' ', 'Supplier name is required.'],
        ['fileName', '', 'File name is required.'],
        ['contentBase64', '', 'File content is required.'],
        ['contentBase64', '====', 'Uploaded file content is empty or invalid.']
    ])('rejects %s = %j with 400', (field, value, message) => {
        const valid = { maintenanceOrder: '4000056006', tagNumber: 'TAG-1', revision: 'A', supplier: 'Acme', fileName: 'test.pdf', contentBase64: validBase64 };
        expect(() => validateDrawingUpload({ ...valid, [field]: value })).toThrow(expect.objectContaining({ message, status: 400 }));
    });

    test('rejects files exceeding 10 MB with 400', () => {
        const oversized = Buffer.alloc(MAX_FILE_BYTES + 1, 65).toString('base64');
        expect(() => validateDrawingUpload({
            maintenanceOrder: '4000056006',
            tagNumber: 'TAG-1',
            documentNumber: 'DOC-1',
            revision: 'A',
            supplier: 'Acme',
            fileName: 'huge.pdf',
            contentBase64: oversized
        })).toThrow(/exceeds maximum allowed 10 MB/);
    });
});
