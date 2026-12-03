namespace saps4hana.pm;

/**
 * Operational idempotency, reconciliation, and audit log for PM Notification creation.
 * SAP S/4HANA remains the authoritative system of record for notifications (ADR-0001).
 */
entity NotificationAudit {
    key requestKey     : String(100);
    requestId          : String(100);
    notificationType   : String(4);
    notificationNumber : String(12);
    status             : String(24);   // PENDING | CREATED | UNCERTAIN_TIMEOUT | FAILED | ROLLED_BACK
    sapClassification  : String(24);   // SUCCESS | WARNING | ERROR | ABORT | TIMEOUT
    description        : String(40);
    plant              : String(4);
    equipment          : String(18);
    functionalLocation : String(30);
    sapMessages        : LargeString;
    errorCode          : String(60);
    createdBy          : String(120);
    createdAt          : Timestamp;
    completedAt        : Timestamp;
    updatedAt          : Timestamp;
}
