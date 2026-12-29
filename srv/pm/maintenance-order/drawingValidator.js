'use strict';

const ALLOWED_EXTENSIONS = new Set(['PDF', 'DWG', 'DXF', 'PNG', 'JPG', 'JPEG', 'TIF', 'TIFF']);
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

const MIME_BY_EXT = Object.freeze({
    PDF: 'application/pdf',
    DWG: 'application/acad',
    DXF: 'application/dxf',
    PNG: 'image/png',
    JPG: 'image/jpeg',
    JPEG: 'image/jpeg',
    TIF: 'image/tiff',
    TIFF: 'image/tiff'
});

function _badRequest(message) {
    return Object.assign(new Error(message), { status: 400, statusCode: 400, $sanitize: false });
}

/**
 * Validates supplier drawing upload input (required metadata, allowed extension, base64 payload, max size).
 * Returns normalized fields ready for DB persistence.
 */
function validateDrawingUpload(input = {}) {
    const maintenanceOrder = String(input.maintenanceOrder || '').trim().replace(/^0+/, '');
    const equipment = String(input.equipment || '').trim();
    const tagNumber = String(input.tagNumber || '').trim().toUpperCase();
    const documentNumber = String(input.documentNumber || '').trim().toUpperCase();
    const revision = String(input.revision || '').trim().toUpperCase();
    const description = String(input.description || '').trim();
    const supplier = String(input.supplier || '').trim();
    const fileName = String(input.fileName || '').trim();
    const linkEquipment = input.linkEquipment === true && equipment !== '';
    const rawBase64 = String(input.contentBase64 || '').trim();

    if (!maintenanceOrder) throw _badRequest('Maintenance Order number is required.');
    if (!tagNumber) throw _badRequest('Equipment Tag Number is required.');
    if (!revision) throw _badRequest('Revision is required.');
    if (!supplier) throw _badRequest('Supplier name is required.');
    if (!fileName) throw _badRequest('File name is required.');
    if (!rawBase64) throw _badRequest('File content is required.');

    const extMatch = fileName.match(/\.([A-Za-z0-9]+)$/);
    const fileExtension = extMatch ? extMatch[1].toUpperCase() : '';
    if (!fileExtension || !ALLOWED_EXTENSIONS.has(fileExtension)) {
        throw _badRequest(`Unsupported file format '${fileExtension || 'unknown'}'. Allowed: PDF, DWG, DXF, PNG, JPG, JPEG, TIF, TIFF.`);
    }

    const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanBase64, 'base64');
    if (!buf || buf.length === 0) {
        throw _badRequest('Uploaded file content is empty or invalid.');
    }
    if (buf.length > MAX_FILE_BYTES) {
        throw _badRequest(`File size (${(buf.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed 10 MB.`);
    }

    const mimeType = String(input.mimeType || '').trim() || MIME_BY_EXT[fileExtension] || 'application/octet-stream';

    return {
        maintenanceOrder,
        equipment,
        linkEquipment,
        tagNumber,
        documentNumber,
        revision,
        description,
        supplier,
        fileName,
        mimeType,
        fileExtension,
        fileSize: buf.length,
        contentBase64: cleanBase64
    };
}

module.exports = {
    ALLOWED_EXTENSIONS,
    MAX_FILE_BYTES,
    MIME_BY_EXT,
    validateDrawingUpload
};
