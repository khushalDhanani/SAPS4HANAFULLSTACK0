'use strict';

const LOG = require('../../../../common/logger')('outbound-delivery-adapter');
const { odataString } = require('../../../../common/filterUtils');
const { todayYMD } = require('../../../../common/dateUtils');
const { mapS4Error } = require('../../S4ErrorMapper');
const { _parseODataV2Date } = require('./outboundDeliveryDateUtils');

const BILLING_SERVICE_PATH = '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_CREATE';
const DELIVERY_READ_PATH = '/sap/opu/odata/sap/SD_SOF';
const SD_DOC_CATEGORY_DELIVERY = 'J';

class OutboundDeliveryBilling {
  constructor(adapter) {
    this.adapter = adapter;
  }

  get client() {
    return this.adapter.client;
  }

  /**
   * Reads the delivery header statuses from S/4HANA (picking, goods movement, billing). Returns null when SAP has no such delivery.
   */
  async getDeliveryStatus(deliveryDocument, options = {}) {
    const dlv = String(deliveryDocument || '').trim();
    if (!dlv) {
      const err = new Error('DeliveryDocument is required.');
      err.status = 400;
      throw err;
    }
    const select = 'DeliveryDocument,DeliveryDocumentType,ShippingPoint,SoldToParty,SalesOrganization,OverallPickingStatus,OverallGoodsMovementStatus,OverallDelivReltdBillgStatus,OverallSDProcessStatus,ActualGoodsMovementDate';
    const url = `${DELIVERY_READ_PATH}/I_DeliveryDocument?$filter=${encodeURIComponent(`DeliveryDocument eq ${odataString(dlv)}`)}&$select=${select}&$top=1&$format=json`;
    let res;
    try {
      res = await this.client.get(url, options);
    } catch (err) {
      throw mapS4Error(err, 'getDeliveryStatus');
    }
    const rows = res.data?.d?.results || res.data?.value || [];
    const r = Array.isArray(rows) && rows.length ? rows[0] : null;
    if (!r) return null;
    return {
      DeliveryDocument: r.DeliveryDocument || dlv,
      DeliveryDocumentType: r.DeliveryDocumentType || '',
      ShippingPoint: r.ShippingPoint || '',
      SoldToParty: r.SoldToParty || '',
      SalesOrganization: r.SalesOrganization || '',
      OverallPickingStatus: r.OverallPickingStatus || '',
      OverallGoodsMovementStatus: r.OverallGoodsMovementStatus || '',
      OverallDelivReltdBillgStatus: r.OverallDelivReltdBillgStatus || '',
      OverallSDProcessStatus: r.OverallSDProcessStatus || '',
      ActualGoodsMovementDate: _parseODataV2Date(r.ActualGoodsMovementDate)
    };
  }

  /**
   * Billing document types S/4HANA allows for this delivery (SD_CUSTOMER_INVOICES_CREATE/GetBillingDocumentTypes).
   */
  async getBillingDocumentTypes(deliveryDocument, options = {}) {
    const dlv = String(deliveryDocument || '').trim();
    if (!dlv) {
      const err = new Error('DeliveryDocument is required.');
      err.status = 400;
      throw err;
    }
    const url = `${BILLING_SERVICE_PATH}/GetBillingDocumentTypes?ReferenceSDDocument=${odataString(dlv)}`;
    let res;
    try {
      res = await this.client.post(url, { data: {}, ...options });
    } catch (err) {
      // SAP offers this read only as POST, so the client reports a lost answer like a lost write. Nothing can have been saved.
      throw mapS4Error(err.code === 'SAP_WRITE_NOT_CONFIRMED' ? err.cause : err, 'getBillingDocumentTypes');
    }
    const rows = res.data?.d?.results || res.data?.d || res.data?.value || [];
    return (Array.isArray(rows) ? rows : []).map(r => ({
      BillingDocumentType: r.BillingDocumentType || '',
      BillingDocumentTypeName: r.BillingDocumentTypeName || ''
    })).filter(r => r.BillingDocumentType);
  }

  /**
   * Creates a billing document for an outbound delivery via SD_CUSTOMER_INVOICES_CREATE/CreateBillingDocuments.
   * The billing document number comes only from SAP's FunctionImportResult; SAP's messages are returned verbatim.
   */
  async createBillingDocument({ deliveryDocument, billingDocumentType, billingDocumentDate, salesOrganization }, options = {}) {
    const dlv = String(deliveryDocument || '').trim();
    const type = String(billingDocumentType || '').trim();
    if (!dlv) {
      const err = new Error('DeliveryDocument is required to create a billing document.');
      err.status = 400;
      throw err;
    }

    const ymd = billingDocumentDate
      ? String(billingDocumentDate).slice(0, 10).replace(/-/g, '')
      : todayYMD().replace(/-/g, '');

    const params = [
      `RefSDDocWithInvalidPartner=''`,
      `OldBillToPartyAddressId=''`,
      `NewBillToPartyAddressId=''`,
      `SalesOrganization=${odataString(salesOrganization || '')}`,
      `ReferenceSDDocumentItem=''`,
      `ToBeBilledQuantity=''`,
      `SnapshotRequested=''`,
      `ReferenceSDDocumentCategory=${odataString(SD_DOC_CATEGORY_DELIVERY)}`,
      `DestinationCountry=''`,
      `BillingDocumentType=${odataString(type)}`,
      `SeparateBilllingDocumentsRequested=''`,
      `RequestedBillingDocumentDate=${odataString(ymd)}`,
      `BillingDocumentReleaseRequested=''`,
      `BillingDocumentDate=${odataString(ymd)}`,
      `ReferenceSDDocument=${odataString(dlv)}`,
      `RequestedBillingDocumentType=${odataString(type)}`
    ];
    const url = `${BILLING_SERVICE_PATH}/CreateBillingDocuments?${params.join('&')}`;
    LOG.info(`Creating billing document: POST ${url}`);
    let res;
    try {
      res = await this.client.post(url, { data: {}, ...options });
    } catch (err) {
      throw mapS4Error(err, 'createBillingDocument');
    }
    const rows = res.data?.d?.results || res.data?.d || res.data?.value || [];
    const results = Array.isArray(rows) ? rows : [rows];
    const messages = results
      .filter(r => r && (r.Message || r.MessageType))
      .map(r => ({ MessageType: r.MessageType || '', MessageId: r.MessageId || '', Message: r.Message || '' }));
    const created = results.find(r => r && r.BillingDocument && String(r.BillingDocument).trim() !== '');
    if (!created) {
      // Without an error message from SAP nothing says it refused, so a document may exist.
      const refused = messages.some(m => ['E', 'A'].includes(m.MessageType));
      const err = new Error(`S/4HANA returned no billing document for delivery ${dlv}: ${messages.map(m => m.Message).filter(Boolean).join(' | ') || 'no message'}${refused ? '' : '. It is NOT confirmed. Check it in SAP before trying again.'}`);
      err.status = 422;
      if (!refused) err.code = 'NO_DOCUMENT_NUMBER';
      err.details = messages;
      throw err;
    }
    return {
      BillingDocument: String(created.BillingDocument).trim(),
      BillToParty: created.BillToParty || '',
      BillToPartyName: created.BillToPartyName || '',
      Messages: messages
    };
  }
}

module.exports = OutboundDeliveryBilling;
