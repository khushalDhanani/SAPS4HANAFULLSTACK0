'use strict';

/**
 * Centralized SAP S/4HANA Service, RFC/BAPI & Table Entitlement Registry.
 *
 * Single source of truth linking every CAP application service and role to the actual
 * SAP Gateway OData technical services (IWSG / IWSV), remote-enabled RFC/BAPI function modules
 * (S_RFC), and SAP DDIC tables read via RFC_READ_TABLE (S_TABU_DIS / S_TABU_NAM).
 *
 * Never invent technical IDs: all Gateway IWSG IDs below were confirmed directly against
 * `/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection` and verified adapter files under
 * `srv/integration/s4hana/`.
 */

const ODATA_SERVICES = Object.freeze({
  C_PURREQUISITION_FS_SRV: Object.freeze({
    serviceName: 'C_PURREQUISITION_FS_SRV',
    gatewayServiceId: 'ZC_PURREQUISITION_FS_SRV_0001',
    basePath: '/sap/opu/odata/sap/C_PURREQUISITION_FS_SRV',
    module: 'pm',
    probePath: '/sap/opu/odata/sap/C_PURREQUISITION_FS_SRV/C_PurRequisitionItemFs?$top=1&$select=PurchaseRequisition'
  }),
  C_PURCHASEORDER_FS_SRV: Object.freeze({
    serviceName: 'C_PURCHASEORDER_FS_SRV',
    gatewayServiceId: 'ZC_PURCHASEORDER_FS_SRV_0001',
    basePath: '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV',
    module: 'mm',
    probePath: '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/C_PurchaseOrderFs?$top=1&$select=PurchaseOrder'
  }),
  MM_PUR_PO_MAINT_V2_SRV: Object.freeze({
    serviceName: 'MM_PUR_PO_MAINT_V2_SRV',
    gatewayServiceId: 'ZMM_PUR_PO_MAINT_V2_SRV_0001',
    basePath: '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV',
    module: 'mm',
    probePath: '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/C_MM_SupplierValueHelp?$top=1'
  }),
  SD_F2370_INQY_WL_SRV: Object.freeze({
    serviceName: 'SD_F2370_INQY_WL_SRV',
    gatewayServiceId: 'ZSD_F2370_INQY_WL_SRV_0001',
    basePath: '/sap/opu/odata/sap/SD_F2370_INQY_WL_SRV',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370?$top=1'
  }),
  SD_F2369_INQY_FS_SRV: Object.freeze({
    serviceName: 'SD_F2369_INQY_FS_SRV',
    gatewayServiceId: 'ZSD_F2369_INQY_FS_SRV_0001',
    basePath: '/sap/opu/odata/sap/SD_F2369_INQY_FS_SRV',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/SD_F2369_INQY_FS_SRV/I_Material?$top=1'
  }),
  SD_F1873_SO_WL_SRV: Object.freeze({
    serviceName: 'SD_F1873_SO_WL_SRV',
    gatewayServiceId: 'ZSD_F1873_SO_WL_SRV_0001',
    basePath: '/sap/opu/odata/sap/SD_F1873_SO_WL_SRV',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873?$top=1'
  }),
  LORD_ODATA_ORDER_SRV: Object.freeze({
    serviceName: 'LORD_ODATA_ORDER_SRV',
    gatewayServiceId: 'ZLORD_ODATA_ORDER_SRV_0001',
    basePath: '/sap/opu/odata/sap/LORD_ODATA_ORDER_SRV',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/LORD_ODATA_ORDER_SRV/'
  }),
  FAR_CUSTOMER_LIST_V2: Object.freeze({
    serviceName: 'FAR_CUSTOMER_LIST_V2',
    gatewayServiceId: 'ZFAR_CUSTOMER_LIST_V2_0001',
    basePath: '/sap/opu/odata/sap/FAR_CUSTOMER_LIST_V2',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/FAR_CUSTOMER_LIST_V2/C_CustomerList?$top=1'
  }),
  API_BUSINESS_PARTNER: Object.freeze({
    serviceName: 'API_BUSINESS_PARTNER',
    gatewayServiceId: 'ZAPI_BUSINESS_PARTNER_0001',
    basePath: '/sap/opu/odata/sap/API_BUSINESS_PARTNER',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_CustomerSalesArea?$top=1'
  }),
  SD_CUSTOMER_INVOICES_MANAGE: Object.freeze({
    serviceName: 'SD_CUSTOMER_INVOICES_MANAGE',
    gatewayServiceId: 'ZSD_CUSTOMER_INVOICES_MANAGE_0001',
    basePath: '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_MANAGE',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_MANAGE/C_BillingDocument_F0797?$top=1'
  }),
  SD_CUSTOMER_INVOICES_CREATE: Object.freeze({
    serviceName: 'SD_CUSTOMER_INVOICES_CREATE',
    gatewayServiceId: 'ZSD_CUSTOMER_INVOICES_CREATE_0001',
    basePath: '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_CREATE',
    module: 'le',
    probePath: '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_CREATE/'
  }),
  SD_F2651_CRT_CREATE_SRV: Object.freeze({
    serviceName: 'SD_F2651_CRT_CREATE_SRV',
    gatewayServiceId: 'ZSD_F2651_CRT_CREATE_SRV_0001',
    basePath: '/sap/opu/odata/sap/SD_F2651_CRT_CREATE_SRV',
    module: 'sd',
    probePath: '/sap/opu/odata/sap/SD_F2651_CRT_CREATE_SRV/C_CustomerReturnOPg?$top=1'
  }),
  LE_SHP_QC_DLVREF_SRV: Object.freeze({
    serviceName: 'LE_SHP_QC_DLVREF_SRV',
    gatewayServiceId: 'ZLE_SHP_QC_DLVREF_SRV_0001',
    basePath: '/sap/opu/odata/sap/LE_SHP_QC_DLVREF_SRV',
    module: 'le',
    probePath: '/sap/opu/odata/sap/LE_SHP_QC_DLVREF_SRV/C_DelivWthRefQuickCreate?$top=1'
  }),
  LE_SHP_QC_DLVNOREF_SRV: Object.freeze({
    serviceName: 'LE_SHP_QC_DLVNOREF_SRV',
    gatewayServiceId: 'ZLE_SHP_QC_DLVNOREF_SRV_0001',
    basePath: '/sap/opu/odata/sap/LE_SHP_QC_DLVNOREF_SRV',
    module: 'le',
    probePath: '/sap/opu/odata/sap/LE_SHP_QC_DLVNOREF_SRV/'
  }),
  SD_SOFM_CREDIT_BLOCK_SRV: Object.freeze({
    serviceName: 'SD_SOFM_CREDIT_BLOCK_SRV',
    gatewayServiceId: 'ZSD_SOFM_CREDIT_BLOCK_SRV_0001',
    basePath: '/sap/opu/odata/sap/SD_SOFM_CREDIT_BLOCK_SRV',
    module: 'le',
    probePath: '/sap/opu/odata/sap/SD_SOFM_CREDIT_BLOCK_SRV/'
  }),
  SD_SOF: Object.freeze({
    serviceName: 'SD_SOF',
    gatewayServiceId: 'ZSD_SOF_0001',
    basePath: '/sap/opu/odata/sap/SD_SOF',
    module: 'le',
    probePath: '/sap/opu/odata/sap/SD_SOF/'
  }),
  API_WAREHOUSE: Object.freeze({
    serviceName: 'API_WAREHOUSE',
    gatewayServiceId: 'ZAPI_WAREHOUSE_0001',
    basePath: '/sap/opu/odata/sap/API_WAREHOUSE',
    module: 'wm',
    probePath: '/sap/opu/odata/sap/API_WAREHOUSE/Warehouse?$top=1'
  }),
  API_HANDLING_UNIT: Object.freeze({
    serviceName: 'API_HANDLING_UNIT',
    gatewayServiceId: 'ZAPI_HANDLING_UNIT_0001',
    basePath: '/sap/opu/odata/sap/API_HANDLING_UNIT',
    module: 'wm',
    probePath: '/sap/opu/odata/sap/API_HANDLING_UNIT/HandlingUnit?$top=1'
  }),
  C_HANDLINGUNITMONITOR_CDS: Object.freeze({
    serviceName: 'C_HANDLINGUNITMONITOR_CDS',
    gatewayServiceId: 'ZC_HANDLINGUNITMONITOR_CDS_0001',
    basePath: '/sap/opu/odata/sap/C_HANDLINGUNITMONITOR_CDS',
    module: 'wm',
    probePath: '/sap/opu/odata/sap/C_HANDLINGUNITMONITOR_CDS/HandlingUnit?$top=1'
  }),
  UI_HANDLINGUNITHIERNODE: Object.freeze({
    serviceName: 'UI_HANDLINGUNITHIERNODE',
    gatewayServiceId: 'ZUI_HANDLINGUNITHIERNODE_0001',
    basePath: '/sap/opu/odata/sap/UI_HANDLINGUNITHIERNODE',
    module: 'wm',
    probePath: '/sap/opu/odata/sap/UI_HANDLINGUNITHIERNODE/C_HandlingUnitHierarchyNode?$top=1'
  }),
  API_PACKINGINSTRUCTION: Object.freeze({
    serviceName: 'API_PACKINGINSTRUCTION',
    gatewayServiceId: 'ZAPI_PACKINGINSTRUCTION_0001',
    basePath: '/sap/opu/odata/sap/API_PACKINGINSTRUCTION',
    module: 'wm',
    probePath: '/sap/opu/odata/sap/API_PACKINGINSTRUCTION/PackingInstructionHeader?$top=1'
  }),
  API_MAINTENANCEORDER_V2: Object.freeze({
    serviceName: 'API_MAINTENANCEORDER;v=2',
    gatewayServiceId: 'ZAPI_MAINTENANCEORDER_0002',
    basePath: '/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2',
    module: 'pm',
    probePath: '/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2/MaintenanceOrder?$top=1&$select=MaintenanceOrder'
  }),
  API_MAINTNOTIFICATION: Object.freeze({
    serviceName: 'API_MAINTNOTIFICATION',
    gatewayServiceId: 'ZAPI_MAINTNOTIFICATION_0001',
    basePath: '/sap/opu/odata/sap/API_MAINTNOTIFICATION',
    module: 'pm',
    probePath: '/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification?$top=1&$select=MaintenanceNotification'
  }),
  EAM_ORDER_MONITOR: Object.freeze({
    serviceName: 'EAM_ORDER_MONITOR',
    gatewayServiceId: 'ZEAM_ORDER_MONITOR_0001',
    basePath: '/sap/opu/odata/sap/EAM_ORDER_MONITOR',
    module: 'pm',
    probePath: '/sap/opu/odata/sap/EAM_ORDER_MONITOR/I_Plant?$top=1&$select=Plant'
  }),
  EAM_OBJPG_TECHNICALOBJECT_SRV: Object.freeze({
    serviceName: 'EAM_OBJPG_TECHNICALOBJECT_SRV',
    gatewayServiceId: 'ZEAM_OBJPG_TECHNICALOBJECT_SRV_0001',
    basePath: '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV',
    module: 'pm',
    probePath: '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject?$top=1'
  }),
  IWFND_CATALOGSERVICE_V2: Object.freeze({
    serviceName: 'IWFND/CATALOGSERVICE;v=2',
    gatewayServiceId: 'IWFND/CATALOGSERVICE',
    basePath: '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2',
    module: 'auth',
    probePath: '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection?$top=1'
  }),
  IWFND_USERSERVICE: Object.freeze({
    serviceName: 'iwfnd/USERSERVICE',
    gatewayServiceId: 'IWFND/USERSERVICE',
    basePath: '/sap/opu/odata/iwfnd/USERSERVICE',
    module: 'admin',
    systemOnly: true,
    probePath: '/sap/opu/odata/iwfnd/USERSERVICE/UserCollection?$top=1&$select=username'
  })
});

const CAP_SERVICE_ENTITLEMENTS = Object.freeze({
  PurchaseOrderService: Object.freeze({
    module: 'mm',
    readOData: Object.freeze(['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV']),
    writeOData: Object.freeze(['MM_PUR_PO_MAINT_V2_SRV']),
    optionalOData: Object.freeze(['API_BUSINESS_PARTNER']),
    rfcFunctions: Object.freeze([]),
    tables: Object.freeze([])
  }),
  SalesInquiryService: Object.freeze({
    module: 'sd',
    readOData: Object.freeze(['SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'FAR_CUSTOMER_LIST_V2']),
    writeOData: Object.freeze(['LORD_ODATA_ORDER_SRV']),
    optionalOData: Object.freeze(['MM_PUR_PO_MAINT_V2_SRV', 'API_BUSINESS_PARTNER']),
    rfcFunctions: Object.freeze(['BAPI_INQUIRY_CREATEFROMDATA2', 'BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK', 'RFC_READ_TABLE']),
    tables: Object.freeze(['VBAK', 'T052U', 'KNVK'])
  }),
  SalesOrderService: Object.freeze({
    module: 'sd',
    readOData: Object.freeze(['SD_F1873_SO_WL_SRV', 'SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'LORD_ODATA_ORDER_SRV', 'FAR_CUSTOMER_LIST_V2']),
    writeOData: Object.freeze(['LORD_ODATA_ORDER_SRV']),
    optionalOData: Object.freeze(['MM_PUR_PO_MAINT_V2_SRV', 'API_BUSINESS_PARTNER']),
    rfcFunctions: Object.freeze(['RFC_READ_TABLE']),
    tables: Object.freeze(['T052U', 'KNVK'])
  }),
  CustomerInvoiceService: Object.freeze({
    module: 'sd',
    readOData: Object.freeze(['SD_CUSTOMER_INVOICES_MANAGE']),
    writeOData: Object.freeze(['SD_CUSTOMER_INVOICES_MANAGE']),
    rfcFunctions: Object.freeze([]),
    tables: Object.freeze([])
  }),
  CustomerReturnService: Object.freeze({
    module: 'sd',
    readOData: Object.freeze(['SD_F2651_CRT_CREATE_SRV', 'SD_CUSTOMER_INVOICES_MANAGE']),
    writeOData: Object.freeze(['LORD_ODATA_ORDER_SRV']),
    rfcFunctions: Object.freeze(['BAPI_CUSTOMERRETURN_CREATE', 'BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK', 'RFC_READ_TABLE']),
    tables: Object.freeze(['T001W', 'VBAK', 'VBAP', 'VBRK', 'VBRP', 'PRCD_ELEMENTS', 'KNVV'])
  }),
  OutboundDeliveryService: Object.freeze({
    module: 'le',
    readOData: Object.freeze(['LE_SHP_QC_DLVREF_SRV', 'LE_SHP_QC_DLVNOREF_SRV', 'SD_F1873_SO_WL_SRV', 'SD_SOFM_CREDIT_BLOCK_SRV', 'SD_SOF']),
    writeOData: Object.freeze(['LE_SHP_QC_DLVREF_SRV', 'LE_SHP_QC_DLVNOREF_SRV', 'SD_CUSTOMER_INVOICES_CREATE', 'SD_SOFM_CREDIT_BLOCK_SRV']),
    rfcFunctions: Object.freeze(['RFC_READ_TABLE']),
    tables: Object.freeze(['TVSTZ', 'LIPS', 'T001L', 'T001K', 'T001', 'T320'])
  }),
  HandlingUnitService: Object.freeze({
    module: 'wm',
    readOData: Object.freeze(['C_HANDLINGUNITMONITOR_CDS', 'API_HANDLING_UNIT', 'UI_HANDLINGUNITHIERNODE']),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['BAPI_HU_CREATE', 'BAPI_HU_PACK', 'BAPI_HU_UNPACK', 'BAPI_HU_DELETE', 'BAPI_TRANSACTION_COMMIT', 'RFC_READ_TABLE']),
    tables: Object.freeze(['VEKP', 'VEPO', 'SER06', 'OBJK'])
  }),
  PackingInstructionService: Object.freeze({
    module: 'wm',
    readOData: Object.freeze(['API_PACKINGINSTRUCTION']),
    writeOData: Object.freeze(['API_PACKINGINSTRUCTION']),
    optionalOData: Object.freeze(['SD_F2369_INQY_FS_SRV']), // component material names
    rfcFunctions: Object.freeze([]),
    tables: Object.freeze([])
  }),
  QuarantineLabelService: Object.freeze({
    module: 'wm',
    readOData: Object.freeze([]),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['Z_MM_QUAR_LABEL_PDF', 'RFC_GET_FUNCTION_INTERFACE', 'RFC_READ_TABLE']),
    tables: Object.freeze(['TFDIR', 'MATDOC', 'MSEG', 'MKPF', 'QALS', 'LTAP', 'MCH1', 'MARA', 'MAKT', 'BUT000', 'AUSP'])
  }),
  MibLabelService: Object.freeze({
    module: 'wm',
    readOData: Object.freeze([]),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['Z_MM_MIB_LABEL_PDF', 'RFC_READ_TABLE']),
    tables: Object.freeze(['TFDIR', 'LTAK', 'LTAP', 'MAKT', 'AFPO'])
  }),
  MaintenanceOrderService: Object.freeze({
    module: 'pm',
    readOData: Object.freeze(['API_MAINTENANCEORDER_V2', 'EAM_ORDER_MONITOR', 'EAM_OBJPG_TECHNICALOBJECT_SRV', 'API_MAINTNOTIFICATION']),
    writeOData: Object.freeze([]),
    // value helps: external operations; supplier of a document; approval of external operations (requisitionApproval.js)
    optionalOData: Object.freeze(['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV', 'C_PURREQUISITION_FS_SRV']),
    rfcFunctions: Object.freeze([
      'BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK', 'RFC_READ_TABLE',
      'BAPI_DOCUMENT_CREATE2', 'BAPI_DOCUMENT_GETDETAIL2', 'BAPI_DOCUMENT_SETSTATUS',
      // Supplier drawing upload: original into DMS, attachment on the order (DmsDocumentAdapter)
      'CVAPI_DOC_CHECKIN', 'SO_FOLDER_ROOT_ID_GET', 'SO_DOCUMENT_INSERT_API1', 'BINARY_RELATION_CREATE_COMMIT',
      'CVAPI_DOC_CHECKOUTVIEW', // file of a drawing kept in SAP (orderDocuments.js)
      'BAPI_RESERVATION_CREATE1', // gate pass request (gatePass.js)
      'BAPI_REQUISITION_GETRELINFO', 'BAPI_REQUISITION_RELEASE_GEN', // approval of external operations (requisitionApproval.js)
      'BAPI_USER_GETLIST' // Created By value help (creatorNames.js)
    ]),
    tables: Object.freeze(['JEST', 'TJ02T', 'TJ30T', 'T399X', 'T356_T', 'MAKT', 'MARA', 'MARC', 'RESB', 'EQST', 'TPST', 'STPO', 'T001L', 'CSKT',
      'DRAD', 'DRAW', 'TDWO', // drawings linked in SAP (orderDocuments.js)
      'ASMD', 'ASMDT', // services for external operations (serviceLines.js)
      'TQ80', // order type of a notification type
      'T001K', 'T001', // order currency (operationDefaults.js)
      'USER_ADDR' // names of the creators (creatorNames.js)
    ])
  }),
  MaintenanceNotificationService: Object.freeze({
    module: 'pm',
    readOData: Object.freeze(['API_MAINTNOTIFICATION', 'EAM_ORDER_MONITOR', 'EAM_OBJPG_TECHNICALOBJECT_SRV']),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['BAPI_ALM_NOTIF_CREATE', 'BAPI_ALM_NOTIF_SAVE', 'BAPI_ALM_NOTIF_GET_DETAIL', 'BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK', 'BAPI_USER_GETLIST', 'AUTHORITY_CHECK', 'RFC_READ_TABLE']),
    tables: Object.freeze(['TQ80', 'TQ80_T', 'T356', 'T356_T', 'USER_ADDR'])
  }),
  DashboardService: Object.freeze({
    module: 'dashboard',
    readOData: Object.freeze([
      'C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV', 'SD_F2370_INQY_WL_SRV', 'SD_F1873_SO_WL_SRV',
      'API_WAREHOUSE', 'LE_SHP_QC_DLVREF_SRV',
      'SD_CUSTOMER_INVOICES_MANAGE', 'SD_F2651_CRT_CREATE_SRV',
      'API_MAINTENANCEORDER_V2', 'API_MAINTNOTIFICATION'
    ]),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze([]),
    tables: Object.freeze([])
  }),
  UserManagementService: Object.freeze({
    module: 'admin',
    readOData: Object.freeze([]),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['BAPI_USER_GETLIST', 'BAPI_USER_GET_DETAIL', 'BAPI_USER_LOCK', 'BAPI_USER_UNLOCK', 'BAPI_USER_ACTGROUPS_ASSIGN', 'BAPI_TRANSACTION_COMMIT', 'BAPI_TRANSACTION_ROLLBACK', 'RFC_READ_TABLE']),
    tables: Object.freeze(['USR02', 'USER_ADDR', 'USH02', 'AGR_DEFINE', 'AGR_TEXTS', 'AGR_AGRS'])
  }),
  SapLogsService: Object.freeze({
    module: 'admin',
    readOData: Object.freeze([]),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['TH_SERVER_LIST', 'RSLG_READ_SLG', 'RSAU_API_GET_LOG_DATA']),
    tables: Object.freeze([])
  }),
  AuthorizationService: Object.freeze({
    module: 'admin',
    readOData: Object.freeze(['IWFND_USERSERVICE']),
    writeOData: Object.freeze([]),
    rfcFunctions: Object.freeze(['BAPI_USER_GET_DETAIL', 'RFC_READ_TABLE']),
    tables: Object.freeze(['USR02', 'USER_ADDR', 'UST04', 'USH02', 'AGR_USERS', 'AGR_AGRS', 'USOBHASH', 'AGR_1251', 'AGR_TCODES', 'AGR_1252'])
  })
});

const ROLE_SAP_ENTITLEMENTS = Object.freeze({
  PurchasingManager: Object.freeze({
    primaryOData: Object.freeze(['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV']),
    primaryRfc: Object.freeze([])
  }),
  SalesManager: Object.freeze({
    primaryOData: Object.freeze([
      'SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'SD_F1873_SO_WL_SRV',
      'LORD_ODATA_ORDER_SRV', 'SD_CUSTOMER_INVOICES_MANAGE', 'SD_F2651_CRT_CREATE_SRV',
      'LE_SHP_QC_DLVREF_SRV', 'SD_CUSTOMER_INVOICES_CREATE'
    ]),
    primaryRfc: Object.freeze(['BAPI_INQUIRY_CREATEFROMDATA2', 'BAPI_CUSTOMERRETURN_CREATE'])
  }),
  SalesRepresentative: Object.freeze({
    primaryOData: Object.freeze([
      'SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'SD_F1873_SO_WL_SRV',
      'LORD_ODATA_ORDER_SRV', 'SD_CUSTOMER_INVOICES_MANAGE', 'SD_F2651_CRT_CREATE_SRV',
      'LE_SHP_QC_DLVREF_SRV', 'SD_CUSTOMER_INVOICES_CREATE'
    ]),
    primaryRfc: Object.freeze(['BAPI_INQUIRY_CREATEFROMDATA2', 'BAPI_CUSTOMERRETURN_CREATE'])
  }),
  SalesRepresentativeNoBilling: Object.freeze({
    primaryOData: Object.freeze([
      'SD_F2370_INQY_WL_SRV', 'SD_F2369_INQY_FS_SRV', 'SD_F1873_SO_WL_SRV',
      'LORD_ODATA_ORDER_SRV', 'SD_F2651_CRT_CREATE_SRV', 'LE_SHP_QC_DLVREF_SRV'
    ]),
    primaryRfc: Object.freeze(['BAPI_INQUIRY_CREATEFROMDATA2', 'BAPI_CUSTOMERRETURN_CREATE'])
  }),
  WarehouseClerk: Object.freeze({
    primaryOData: Object.freeze([
      'C_HANDLINGUNITMONITOR_CDS', 'API_HANDLING_UNIT', 'API_PACKINGINSTRUCTION', 'LE_SHP_QC_DLVNOREF_SRV'
    ]),
    primaryRfc: Object.freeze(['BAPI_HU_CREATE', 'Z_MM_QUAR_LABEL_PDF', 'Z_MM_MIB_LABEL_PDF'])
  }),
  WarehouseManager: Object.freeze({
    primaryOData: Object.freeze([
      'C_HANDLINGUNITMONITOR_CDS', 'API_HANDLING_UNIT', 'API_PACKINGINSTRUCTION', 'LE_SHP_QC_DLVNOREF_SRV'
    ]),
    primaryRfc: Object.freeze(['BAPI_HU_CREATE', 'Z_MM_QUAR_LABEL_PDF', 'Z_MM_MIB_LABEL_PDF'])
  }),
  MaintenanceUser: Object.freeze({
    primaryOData: Object.freeze([
      'API_MAINTNOTIFICATION', 'API_MAINTENANCEORDER_V2', 'EAM_ORDER_MONITOR', 'EAM_OBJPG_TECHNICALOBJECT_SRV'
    ]),
    primaryRfc: Object.freeze(['BAPI_ALM_NOTIF_CREATE', 'BAPI_ALM_NOTIF_SAVE', 'BAPI_ALM_NOTIF_GET_DETAIL'])
  }),
  MaintenanceViewer: Object.freeze({
    primaryOData: Object.freeze([
      'API_MAINTNOTIFICATION', 'API_MAINTENANCEORDER_V2', 'EAM_ORDER_MONITOR', 'EAM_OBJPG_TECHNICALOBJECT_SRV'
    ]),
    primaryRfc: Object.freeze([])
  }),
  MaintenanceApprover: Object.freeze({
    // Explicit-grant-only role; reads orders via paired MaintenanceUser/MaintenanceViewer and releases PRs via RFC.
    primaryOData: Object.freeze([]),
    primaryRfc: Object.freeze(['BAPI_REQUISITION_GETRELINFO', 'BAPI_REQUISITION_RELEASE_GEN'])
  })
});

function _norm(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function listAllODataServices() {
  return Object.values(ODATA_SERVICES);
}

function getODataServiceDefinition(key) {
  const clean = _norm(key);
  if (!clean) return null;
  if (ODATA_SERVICES[clean]) return ODATA_SERVICES[clean];
  return listAllODataServices().find(
    (s) => _norm(s.gatewayServiceId) === clean || _norm(s.serviceName) === clean
  ) || null;
}

function getRoleEntitlements(roleCode) {
  const ent = ROLE_SAP_ENTITLEMENTS[roleCode];
  if (!ent) return null;
  const requiredOData = ent.primaryOData.map((k) => ODATA_SERVICES[k]).filter(Boolean);
  return {
    roleCode,
    requiredOData,
    requiredGatewayIds: requiredOData.map((s) => s.gatewayServiceId),
    requiredRfc: [...ent.primaryRfc]
  };
}

/**
 * Matches a held SAP S_SERVICE / USOBHASH identifier set against an OData service entry.
 * Supports Gateway IWSG ID (`ZAPI_MAINTNOTIFICATION_0001`), IWSV name (`API_MAINTNOTIFICATION`), or wildcard `*`.
 */
function hasGatewayServiceAuth(heldServicesSet, serviceKeyOrDef) {
  if (!heldServicesSet || heldServicesSet.size === 0) return false;
  if (heldServicesSet.has('*')) return true;
  const def = typeof serviceKeyOrDef === 'string' ? getODataServiceDefinition(serviceKeyOrDef) : serviceKeyOrDef;
  if (!def) return false;
  const gwId = _norm(def.gatewayServiceId);
  const extName = _norm(def.serviceName).replace(/;V=\d+$/, '');
  if (heldServicesSet.has(gwId) || heldServicesSet.has(extName) || heldServicesSet.has(_norm(def.serviceName))) {
    return true;
  }
  for (const held of heldServicesSet) {
    if (!held.includes('*')) continue;
    const pattern = new RegExp(`^${held.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    if (pattern.test(gwId) || pattern.test(extName)) return true;
  }
  return false;
}

/**
 * Evaluates whether derived CAP roles have corresponding SAP Gateway S_SERVICE (IWSG) authorizations.
 * Returns structured warnings (`SAP_MISSING_ODATA_SERVICE:<Role>-><IWSG>`) and optionally filters
 * roles when `enforce === true`.
 */
function evaluateUserSapReadiness({
  derivedRoles = [],
  heldGatewayServices = new Set(),
  enforce = false
} = {}) {
  const warnings = [];
  const missingByRole = {};
  const allowedRoles = [];
  const blockedRoles = [];
  const heldSet = heldGatewayServices instanceof Set
    ? heldGatewayServices
    : new Set([...(heldGatewayServices || [])].map(_norm).filter(Boolean));

  for (const roleCode of derivedRoles || []) {
    const ent = getRoleEntitlements(roleCode);
    if (!ent || ent.requiredOData.length === 0) {
      allowedRoles.push(roleCode);
      continue;
    }
    const missing = ent.requiredOData
      .filter((svc) => !hasGatewayServiceAuth(heldSet, svc))
      .map((svc) => svc.gatewayServiceId);

    if (missing.length > 0) {
      missingByRole[roleCode] = missing;
      for (const gwId of missing) {
        warnings.push(`SAP_MISSING_ODATA_SERVICE:${roleCode}->${gwId}`);
      }
      if (enforce) {
        blockedRoles.push(roleCode);
        continue;
      }
    }
    allowedRoles.push(roleCode);
  }

  return {
    allowedRoles,
    blockedRoles,
    missingByRole,
    warnings: [...new Set(warnings)].sort()
  };
}

module.exports = {
  ODATA_SERVICES,
  CAP_SERVICE_ENTITLEMENTS,
  ROLE_SAP_ENTITLEMENTS,
  listAllODataServices,
  getODataServiceDefinition,
  getRoleEntitlements,
  hasGatewayServiceAuth,
  evaluateUserSapReadiness
};
