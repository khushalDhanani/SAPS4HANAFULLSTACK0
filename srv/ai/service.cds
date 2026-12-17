@(requires: ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin', 'MaintenanceUser'])
@path: '/odata/v4/ai'
@cds.server.body_parser.limit: '4mb'   // chat context (up to 300 POs + aggregates + history) exceeds the 100kb default
service AIService {
    type AIAnswer {
        answer           : String;
        model            : String;
        promptTokens     : Integer;
        completionTokens : Integer;
    }

    type ChatMessage {
        role    : String enum { user; assistant; };
        content : String;
    }

    /** Single question to the LLM chosen by AI_PROVIDER. */
    @(requires: ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin', 'MaintenanceUser'])
    action askAI(question : String not null, system : String, model : String) returns AIAnswer;

    /** Multi-turn chat; client sends the conversation so far (last message must be from user). */
    @(requires: ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin', 'MaintenanceUser'])
    action chat(messages : many ChatMessage not null, system : String, model : String) returns AIAnswer;
}
