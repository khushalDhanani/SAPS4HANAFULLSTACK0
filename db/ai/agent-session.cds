namespace saps4hana.ai;

// The AI feature was removed on 2026-12-26 and nothing reads or writes these tables. Keep them in the model until the
// owner approves dropping them: CAP refuses to drop a table, and then no later schema change is applied at startup.

/**
 * Unused. Conversation sessions of the removed agent.
 */
entity AgentSession {
    key id        : UUID;
    userId        : String(120) not null;
    module        : String(20) not null;   // e.g. 'MM'
    title         : String(120);
    status        : String(20) not null;   // 'ACTIVE' | 'CLOSED'
    createdAt     : Timestamp;
    updatedAt     : Timestamp;
}

/**
 * Unused. Messages and tool calls of a session.
 */
entity AgentMessage {
    key id           : UUID;
    session          : Association to AgentSession not null;
    seq              : Integer not null;
    role             : String(20) not null; // 'user' | 'assistant' | 'tool'
    content          : LargeString;
    toolName         : String(60);
    toolArgs         : LargeString;
    toolResult       : LargeString;
    promptTokens     : Integer;
    completionTokens : Integer;
    model            : String(80);
    createdAt        : Timestamp;
}

/**
 * Unused. Purchase order proposals of the removed agent.
 */
entity AgentProposal {
    key id         : UUID;
    session        : Association to AgentSession not null;
    userId         : String(120) not null;
    actionName     : String(60) not null;   // e.g. 'MM_PO_CREATE'
    status         : String(24) not null;   // 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'FAILED'
    summary        : String(500);
    payloadJson    : LargeString not null;
    documentNumber : String(40);
    errorMessage   : String(500);
    createdAt      : Timestamp;
    decidedAt      : Timestamp;
}
