namespace saps4hana.pm;

@(requires: 'authenticated-user')
service MaintenanceOrderService @(path: '/odata/v4/maintenance-order') {

    type MaintenanceOrderItem {
        maintenanceOrder           : String(12);
        maintenanceOrderType       : String(4);
        maintenanceOrderTypeName   : String(60);
        maintenanceOrderDesc       : String(40);
        maintenancePlan            : String(12);
        maintenanceNotification    : String(12);
        maintenancePlanningPlant   : String(4);
        maintenancePlant           : String(4);
        plantName                  : String(40);
        planningPlantDiff          : String(4);
        mainWorkCenter             : String(8);
        equipment                  : String(18);
        equipmentName              : String(40);
        functionalLocation         : String(30);
        functionalLocationLabel    : String(40);
        functionalLocationName     : String(60);
        maintPriority              : String(1);
        systemStatusText           : String(40);
        userStatusText             : String(40);
        statusLabel                : String(80);
        statusState                : String(20);
        statusTooltip              : String(500);
        maintOrdBasicStartDate     : String(10); // formatted YYYY-MM-DD
        maintOrdBasicEndDate       : String(10);
        maintOrderCreationDate     : String(10); // formatted YYYY-MM-DD (UTC fallback)
        maintOrderCreationDateTime : String(30); // ISO UTC timestamp for browser-timezone display
        createdByUser              : String(12);
        createdByName              : String(80); // empty: created by maintenance plan scheduling, user not known
    };

    type MaintenanceOrderListResult {
        totalCount         : Integer;
        items              : array of MaintenanceOrderItem;
        // Rows of this SAP page removed by the user's plant scope (capEnforcer); the next page starts after them.
        scopeFilteredCount : Integer;
    };

    type MaintenanceOrderMetrics {
        totalCount : Integer;
    };

    // Read-only: list maintenance orders with optional filters and paging.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function list(plant: String(4),
                  planningPlant: String(4),
                  mainWorkCenter: String(8),
                  orderType: String(4),
                  priority: String(1),
                  status: String(4),
                  createdBy: String(12),
                  dateFrom: String(10),
                  dateTo: String(10),
                  searchQuery: String(100),
                  top: Integer,
                  skip: Integer)                                                                returns MaintenanceOrderListResult;

    // Read-only: total count of maintenance orders (for KPI tile).
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getMetrics()                                                                       returns MaintenanceOrderMetrics;

    type MaintenanceOrderOperationItem {
        operation           : String(4);
        subOperation        : String(4);
        controlKey          : String(4);
        workCenter          : String(8);
        plant               : String(4);
        description         : String(40);
        duration            : String(24);
        actualWork          : String(16);
        status              : String(40);
        purchaseRequisition : String(10);
        purchaseRequisitionItem : String(5);
        approvalStatus      : String(10); // APPROVED, PENDING, REJECTED, NONE (no release strategy), DELETED, UNKNOWN (not read)
        requisitionType     : String(4); // document type; external operations only, empty when not read
        requisitionTypeWrong : Boolean;  // not the type for external work
    };

    type MaintenanceOrderComponentItem {
        operation         : String(4);
        component         : String(4);
        product           : String(18);
        description       : String(40);
        requiredQuantity  : String(24);
        withdrawnQuantity : String(24);
        plant             : String(4);
        storageLocation   : String(4);
        itemCategory      : String(1);
        reservation       : String(10);
        price             : String(24);
        purchaseRequisition : String(10);
        purchaseRequisitionItem : String(5);
        approvalStatus    : String(10); // as in MaintenanceOrderOperationItem
    };

    type MaintenanceOrderDetail {
        maintenanceOrder           : String(12);
        maintenanceOrderType       : String(4);
        maintenanceOrderTypeName   : String(60);
        maintenanceOrderDesc       : String(40);
        maintenancePlan            : String(12);
        maintenanceNotification    : String(12);
        maintenancePlanningPlant   : String(4);
        maintenancePlant           : String(4);
        plantName                  : String(40);
        planningPlantDiff          : String(4);
        mainWorkCenter             : String(8);
        equipment                  : String(18);
        equipmentName              : String(40);
        functionalLocation         : String(30);
        functionalLocationLabel    : String(40);
        functionalLocationName     : String(60);
        maintPriority              : String(1);
        systemStatusText           : String(40);
        userStatusText             : String(40);
        statusLabel                : String(80);
        statusState                : String(20);
        statusTooltip              : String(500);
        isReleased                 : Boolean; // the system status holds the code REL
        componentsAllowed          : Boolean; // released, and not completed, closed, locked or flagged for deletion
        maintOrdBasicStartDate     : String(10);
        maintOrdBasicEndDate       : String(10);
        maintOrderCreationDate     : String(10);
        maintOrderCreationDateTime : String(30);
        createdByUser              : String(12);
        createdByName              : String(80); // empty: created by maintenance plan scheduling, user not known
        costCenter                 : String(10);
        controllingArea            : String(4);
        operations                 : array of MaintenanceOrderOperationItem;
        components                 : array of MaintenanceOrderComponentItem;
    };

    // Read-only: full detail of a single maintenance order (header + operations + components).
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getDetail(maintenanceOrder: String(12))                                            returns MaintenanceOrderDetail;

    type CreateMaintenanceOrderInput {
        maintenanceOrderType     : String(4);
        maintenanceOrderDesc     : String(40);
        maintenancePlanningPlant : String(4);
        maintenancePlant         : String(4);
        mainWorkCenter           : String(8);
        equipment                : String(18);
        functionalLocation       : String(30);
        maintPriority            : String(1);
        maintenanceNotification  : String(12);
    };

    // Create a maintenance order in SAP S/4HANA via BAPI_ALM_ORDER_MAINTAIN.
    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   createOrder(input: CreateMaintenanceOrderInput)                                    returns MaintenanceOrderItem;

    type OperationDefaults {
        operation              : String(4);
        controlKey             : String(4);
        workCenter             : String(8);
        workCenterName         : String(100);
        plant                  : String(4);
        plantName              : String(40);
        materialGroup          : String(9);
        materialGroupName      : String(100);
        purchasingOrganization : String(4);
        purchasingOrgName      : String(100);
        costElement            : String(10);
        costElementName        : String(100);
        quantity               : Decimal(13, 3);
        currency               : String(5);
        textLineUnit           : String(3);
        textLineGlAccount      : String(10);
    };

    // Read-only: backend-derived defaults and display names for Add Operation on a maintenance order.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getOperationDefaults(maintenanceOrder: String(12))                                 returns OperationDefaults;

    type ServiceLineInput {
        service   : String(18); // empty for a line with only a text
        shortText : String(40);
        quantity  : Decimal(13, 3);
        unit      : String(3);
        price     : Decimal(11, 2);
        glAccount : String(10); // required without a service; otherwise SAP takes the account of the service
    };

    type AddOperationInput {
        maintenanceOrder       : String(12);
        operation              : String(4);
        controlKey             : String(4);
        workCenter             : String(8);
        plant                  : String(4);
        description            : String(40);
        // Only for external operations. PM02 and PM03: material group, purchasing group and organization.
        // PM02: the fields down to currency, price and currency optional. PM03: supplier (optional) and serviceLines.
        materialGroup          : String(9);
        purchasingGroup        : String(3);
        purchasingOrganization : String(4);
        costElement            : String(10);
        quantity               : Decimal(13, 3);
        unit                   : String(3);
        price                  : Decimal(11, 2);
        currency               : String(5);
        supplier               : String(10);
        serviceLines           : array of ServiceLineInput;
    };

    type GatePassItem {
        item            : String(4);
        material        : String(40);
        description     : String(40);
        quantity        : Decimal(13, 3);
        unit            : String(3);
        plant           : String(4);
        storageLocation : String(4);
        // Why it cannot be sent: PLANT (not used in the receiving plant), CATEGORY (no stock item), DONE (nothing open); else empty.
        reason          : String(8);
    };

    type GatePassRequest {
        // The open 301 reservation of this order, if there is one.
        reservation     : String(10);
        receivingPlant  : String(4);
        // Proposals the user can change.
        sendingPlant           : String(4);
        sendingStorageLocation : String(4);
        storageLocation        : String(4);
        items           : many GatePassItem;
    };

    type GatePassInput {
        maintenanceOrder       : String(12);
        sendingPlant           : String(4);
        sendingStorageLocation : String(4);
        // Receiving storage location in plant 1520.
        storageLocation        : String(4);
        // Item numbers of the chosen components.
        items                  : many String(4);
    };

    type GatePassResult {
        reservation : String(10);
    };

    type ComponentDefaults {
        operation        : String(4);
        plant            : String(4);
        plantName        : String(40);
        requiredQuantity : Decimal(13, 3);
        itemCategory     : String(1);
    };

    type MaterialDefaults {
        product             : String(18);
        description         : String(40);
        unit                : String(3);
        storageLocation     : String(4);
        storageLocationName : String(16);
    };

    // Read-only: backend-derived defaults for Add Component on a maintenance order.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getComponentDefaults(maintenanceOrder: String(12))                                 returns ComponentDefaults;

    // Read-only: material-master defaults (unit, text, issue storage location) for Add Component.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getMaterialDefaults(product: String(18), plant: String(4))                         returns MaterialDefaults;

    type AddComponentInput {
        maintenanceOrder : String(12);
        operation        : String(4);
        product          : String(18);
        requiredQuantity : Decimal(13, 3);
        unit             : String(3);
        plant            : String(4);
        storageLocation  : String(4);
        itemCategory     : String(1);
    };

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   addOperation(input: AddOperationInput)                                             returns MaintenanceOrderDetail;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   addComponent(input: AddComponentInput)                                             returns MaintenanceOrderDetail;

    // Read-only: the components a gate pass request can send to plant 1520.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getGatePass(maintenanceOrder: String(12))                                          returns GatePassRequest;

    // One 301 reservation from the sending plant to plant 1520 for the chosen components.
    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   requestGatePass(input: GatePassInput)                                              returns GatePassResult;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   releaseOrder(maintenanceOrder: String(12))                                         returns MaintenanceOrderDetail;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   scheduleOrder(maintenanceOrder: String(12))                                        returns MaintenanceOrderDetail;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   tecoOrder(maintenanceOrder: String(12))                                            returns MaintenanceOrderDetail;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   maintainAccountAssignment(maintenanceOrder: String(12), costCenter: String(10))    returns MaintenanceOrderDetail;

    type ValueHelpOption {
        code                   : String(40);
        name                   : String(100);
        plant                  : String(4);
        planningPlant          : String(4);
        workCenter             : String(8);
        workCenterPlant        : String(4);
        functionalLocation     : String(40);
        functionalLocationName : String(100);
        unit                   : String(10);
        source                 : String(40);
    };

    type MaintenanceOrderValueHelps {
        orderTypes    : array of ValueHelpOption;
        priorities    : array of ValueHelpOption;
        statusOptions : array of ValueHelpOption;
    };

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getValueHelps(plant: String(4))                                                    returns MaintenanceOrderValueHelps;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchPlants(query: String(40))                                                    returns array of ValueHelpOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchWorkCenters(query: String(40), plant: String(4))                             returns array of ValueHelpOption;

    // Read-only: codes and names for materialGroup, purchasingGroup, purchasingOrganization, costElement, supplier or service (with its unit).
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchPurchasing(field: String(30), query: String(40))                             returns array of ValueHelpOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchEquipment(query: String(40), plant: String(4))                               returns array of ValueHelpOption;

    type NotificationOption {
        code               : String(12);
        notificationType   : String(4);
        orderType          : String(4);
        name               : String(100);
        plant              : String(4);
        workCenter         : String(8);
        workCenterPlant    : String(4);
        equipment          : String(40);
        functionalLocation : String(40);
        priority           : String(1);
    };

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchFunctionalLocations(query: String(40), plant: String(4))                     returns array of ValueHelpOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchNotifications(query: String(40))                                             returns array of NotificationOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchMaterials(query: String(40), plant: String(4), maintenanceOrder: String(12), scope: String(10)) returns array of ValueHelpOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchStorageLocations(query: String(40), plant: String(4))                        returns array of ValueHelpOption;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchCostCenters(query: String(40), controllingArea: String(4))                   returns array of ValueHelpOption;

    // Read-only: SAP users (code + full name) for Created By filter value help.
    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function searchUsers(query: String(40))                                                     returns array of ValueHelpOption;

    // ─── Supplier Drawing Upload & Tag Number Management ─────────────────────

    type SupplierDrawingSummary {
        ID                 : UUID;
        maintenanceOrder   : String(12);
        equipment          : String(18);
        tagNumber          : String(40);
        documentNumber     : String(40);
        revision           : String(10);
        description        : String(255);
        supplier           : String(80);
        fileName           : String(255);
        mimeType           : String(120);
        fileExtension      : String(16);
        fileSize           : Integer;
        status             : String(20);
        reviewComment      : String(255);
        reviewedBy         : String(120);
        reviewedAt         : Timestamp;
        uploadedBy         : String(120);
        uploadedAt         : Timestamp;
        dmsDocumentType    : String(3);
        dmsDocumentPart    : String(3);
        dmsDocumentVersion : String(2);
        dmsSynced          : Boolean;
        orderAttached      : Boolean; // uploadDrawing only: false = the file is in DMS, but not on the order
    };

    /** A document kept in SAP and linked there to the order or its equipment; not an upload of this app for the order. */
    type SapDrawing {
        documentType   : String(3);
        documentNumber : String(25);
        documentPart   : String(3);
        revision       : String(2);
        linkedTo       : String(10); // ORDER | EQUIPMENT
        equipment      : String(18);
        description    : String(40);
        status         : String(2);
        fileName       : String(255); // empty: the document has no file
        fileId         : String(32); // empty: nothing to open
        uploadedBy     : String(12);
    };

    type SupplierDrawingContent {
        ID            : UUID;
        fileName      : String(255);
        mimeType      : String(120);
        fileExtension : String(16);
        contentBase64 : LargeString;
    };

    type SupplierDrawingAuditItem {
        ID               : UUID;
        drawingId        : UUID;
        maintenanceOrder : String(12);
        tagNumber        : String(40);
        documentNumber   : String(40);
        revision         : String(10);
        action           : String(30);
        actor            : String(120);
        comment          : String(255);
        createdAt        : Timestamp;
    };

    type UploadDrawingInput {
        maintenanceOrder : String(12);
        equipment        : String(18);
        linkEquipment    : Boolean; // true = link the equipment too, so its other orders show the document
        tagNumber        : String(40);
        documentNumber   : String(40);
        revision         : String(10);
        description      : String(255);
        supplier         : String(80);
        fileName         : String(255);
        mimeType         : String(120);
        contentBase64    : LargeString;
    };

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function listDrawings(maintenanceOrder: String(12),
                          tagNumber: String(40),
                          status: String(20),
                          searchQuery: String(100))                                             returns array of SupplierDrawingSummary;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function listSapDrawings(maintenanceOrder: String(12))                                      returns array of SapDrawing;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getSapDrawingContent(maintenanceOrder: String(12),
                                  documentNumber: String(25),
                                  documentPart: String(3),
                                  revision: String(2),
                                  fileId: String(32),
                                  mode: String(16))                                             returns SupplierDrawingContent;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getDrawingContent(drawingId: UUID, mode: String(16))                               returns SupplierDrawingContent;

    @(requires: [
        'Viewer',
        'Admin',
        'MaintenanceUser',
        'MaintenanceViewer'
    ])
    function getDrawingAuditLog(maintenanceOrder: String(12),
                                tagNumber: String(40),
                                documentNumber: String(40))                                     returns array of SupplierDrawingAuditItem;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   uploadDrawing(input: UploadDrawingInput)                                           returns SupplierDrawingSummary;

    @(requires: [
        'Admin',
        'MaintenanceUser'
    ])
    action   reviewDrawing(drawingId: UUID, decision: String(20), comment: String(255))         returns SupplierDrawingSummary;

    /** One external operation (PM02, PM03) whose purchase requisition waits for its release in SAP. */
    type PendingRequisition {
        maintenanceOrder    : String(12);
        operation           : String(4);
        description         : String(40);
        plant               : String(4);
        purchaseRequisition : String(10);
        itemCount           : Integer;
        totalValue          : String(200); // whole requisition, for example "30,000.00 INR"; empty: not readable
        purchasingGroup     : String(3);
        purchasingGroupName : String(40);
        createdByName       : String(80);
        createdOn           : String(10); // YYYY-MM-DD
        waitingDays         : Integer;
        ownRequisition      : Boolean; // created by the caller, who may not approve it
    };

    type ApproveRequisitionInput {
        maintenanceOrder    : String(12);
        purchaseRequisition : String(10);
        totalValue          : String(200); // as shown to the approver; another value in SAP refuses the approval
    };

    type RequisitionApproval {
        purchaseRequisition : String(10);
        approvalStatus      : String(10);
    };

    // Reads only. An action, because an action is checked with the plants of the approver role, a function with those of any role that reads orders.
    @(requires: [
        'Admin',
        'MaintenanceApprover'
    ])
    action   listPendingRequisitions()                                                          returns array of PendingRequisition;

    // Releases the requisition in SAP with the release right of the signed-in user.
    @(requires: [
        'Admin',
        'MaintenanceApprover'
    ])
    action   approveRequisition(input: ApproveRequisitionInput)                                 returns RequisitionApproval;
}
