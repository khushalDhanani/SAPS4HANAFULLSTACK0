namespace saps4hana.tx;

/**
 * One row per SAP write request, claimed before SAP is called (ADR-0008, M2). The primary key makes the claim
 * atomic: a second request with the same key cannot start a second SAP write. SAP stays the system of record;
 * this row only records what the app sent and what it knows about the outcome.
 */
entity TransactionAttempt {
    key idempotencyKey : String(100);
    flow               : String(40);   // e.g. MM_PO_CREATE
    userId             : String(120);
    payloadHash        : String(64);   // sha256 of the request body: same key + other body = 409
    status             : String(24);   // PENDING | CONFIRMED | REJECTED | UNCERTAIN
    documentNumber     : String(40);   // DMS document numbers have up to 25 characters
    errorCode          : String(60);
    createdAt          : Timestamp;
    updatedAt          : Timestamp;
}
