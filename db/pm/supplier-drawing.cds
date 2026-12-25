namespace saps4hana.pm;

using { cuid } from '@sap/cds/common';

/**
 * Supplier technical drawings & documents linked to Maintenance Orders, Equipment, and Tag Numbers.
 * Stores drawing metadata, revision, approval status, and validated file content.
 */
entity SupplierDrawing : cuid {
    maintenanceOrder : String(12) not null;
    equipment        : String(18);
    tagNumber        : String(40) not null;
    documentNumber   : String(40) not null;
    revision         : String(10) not null;
    description      : String(255);
    supplier         : String(80) not null;
    fileName         : String(255) not null;
    mimeType         : String(120) not null;
    fileExtension    : String(16) not null;
    fileSize         : Integer not null;
    contentBase64    : LargeString not null;
    status           : String(20) not null default 'PENDING'; // UPLOADING (SAP document without a confirmed file, never listed) | PENDING | APPROVED | REJECTED
    reviewComment    : String(255);
    reviewedBy       : String(120);
    reviewedAt       : Timestamp;
    uploadedBy       : String(120);
    uploadedAt       : Timestamp;
    dmsDocumentType  : String(3);
    dmsDocumentPart  : String(3);
    dmsDocumentVersion : String(2);
    dmsSynced        : Boolean default false;
}

/**
 * Immutable audit & revision history log for supplier drawings.
 */
entity SupplierDrawingAudit : cuid {
    drawingId        : UUID not null;
    maintenanceOrder : String(12) not null;
    tagNumber        : String(40) not null;
    documentNumber   : String(40) not null;
    revision         : String(10) not null;
    action           : String(30) not null; // UPLOADED | APPROVED | REJECTED | PREVIEWED | DOWNLOADED
    actor            : String(120);
    comment          : String(255);
    createdAt        : Timestamp;
}
