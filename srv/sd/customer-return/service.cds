@(requires: 'authenticated-user')
service CustomerReturnService @(path: '/odata/v4/customer-return') {

    @readonly
    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    entity CustomerReturns {
        key CustomerReturn                     : String(10);
            CustomerReturnType                 : String(4);
            CustomerReturnType_Text            : String(20);
            SoldToParty                        : String(10);
            SoldToPartyName                    : String(80);
            ShipToParty                        : String(10);
            ShipToPartyName                    : String(80);
            ShippingCondition                  : String(2);
            ShippingCondition_Text             : String(20);
            CustomerReturnDate                 : Date;
            PricingDate                        : Date;
            ReturnsOrderReason                 : String(3);
            SDDocumentReasonText               : String(40);
            PurchaseOrderByCustomer            : String(35);
            ReferenceSDDocument                : String(10);
            ReferenceSDDocumentCategory        : String(4);
            SDDocumentCategoryName             : String(60);
            SalesOrganization                  : String(4);
            DistributionChannel                : String(2);
            OrganizationDivision               : String(2);
            TotalNetAmount                     : Decimal(15, 2);
            TransactionCurrency                : String(5);
            CreatedByUser                      : String(12);
            OverallSDDocumentRejectionSts      : String(1);
            OverallSDDocumentRejectionSts_Text : String(20);
    };

    @readonly
    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    entity CustomerReturnItems {
        key CustomerReturn         : String(10);
        key CustomerReturnItem     : String(6);
            Material               : String(40);
            Material_Text          : String(40);
            MaterialGroup          : String(9);
            MaterialGroup_Text     : String(20);
            Batch                  : String(10);
            OrderQuantity          : Decimal(15, 3);
            OrderQuantityUnit      : String(3);
            NetAmount              : Decimal(15, 2);
            Currency               : String(5);
            DeliveryDate           : Date;
            ProductionPlant        : String(4);
            PlantName              : String(30);
            StorageLocation        : String(4);
            StorageLocationName    : String(16);
            ShippingPoint          : String(4);
            ShippingPoint_Text     : String(30);
            ReturnReason           : String(3);
            ReturnReason_Text      : String(40);
            ReferenceSDDocument    : String(10);
            ReferenceSDDocumentItem: String(6);
            GoodsMovementType      : String(3);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getReturnMetrics() returns {
        totalReturns        : Integer;
        // One total per currency: amounts in different currencies are never added together.
        netValueByCurrency  : many {
            currency : String(5);
            amount   : Decimal(15, 2);
            returns  : Integer;
        };
        poorQualityCount    : Integer;
        damagedTransitCount : Integer;
        otherReasonsCount   : Integer;
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getReturnReasons() returns array of {
        ReasonCode : String(3);
        ReasonText : String(40);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getCustomers(
        search : String,
        top    : Integer
    ) returns array of {
        Customer     : String(10);
        CustomerName : String(80);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getMaterials(
        search : String,
        top    : Integer
    ) returns array of {
        Material      : String(40);
        Material_Text : String(40);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getPlants() returns array of {
        Plant     : String(4);
        PlantName : String(30);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getDocumentTypes() returns array of {
        CustomerReturnType      : String(4);
        CustomerReturnType_Text : String(40);
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getReferenceDocuments(
        search   : String,
        top      : Integer,
        category : String(4) // 'M' = invoices; otherwise the orders SAP offers as a reference
    ) returns array of {
        ReferenceSDDocument    : String(10);
        SDDocumentCategory     : String(4);
        SDDocumentCategoryName : String(60);
        SoldToParty            : String(10);
        SalesOrganization      : String(4);
        DistributionChannel    : String(2);
        Division               : String(2);
        DocumentDate           : Date;
    };

    @(requires: ['Viewer', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    function getReferenceItems(
        document : String(10),
        category : String(4) // 'M' = invoice, 'C' = sales order; the other kind is tried when SAP has no such document
    ) returns array of {
        ReferenceSDDocumentItem : String(6);
        Material                : String(40);
        OrderQuantity           : Decimal(15, 3);
        OrderQuantityUnit       : String(3);
        ProductionPlant         : String(4);
    };

    @(requires: ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'])
    action createCustomerReturn(
        CustomerReturnType          : String(4),
        SoldToParty                 : String(10),
        ReturnsOrderReason          : String(3),
        ReferenceSDDocument         : String(10),
        ReferenceSDDocumentCategory : String(4),
        SalesOrganization           : String(4),
        DistributionChannel         : String(2),
        OrganizationDivision        : String(2),
        CustomerReturnDate          : Date,
        PurchaseOrderByCustomer     : String(35),
        Items                       : array of {
            Material                : String(40);
            OrderQuantity           : Decimal(15, 3);
            OrderQuantityUnit       : String(3);
            ProductionPlant         : String(4);
            StorageLocation         : String(4);
            ReturnReason            : String(3);
            ReferenceSDDocument     : String(10);
            ReferenceSDDocumentItem : String(6);
        }
    ) returns {
        CustomerReturn      : String(10);
        CustomerReturnType  : String(4);
        SoldToParty         : String(10);
        TotalNetAmount      : Decimal(15, 2);
        TransactionCurrency : String(5);
        NotSentToSap        : array of String; // entered fields the SAP create route cannot take
        Success             : Boolean;
        Message             : String;
    };
}
