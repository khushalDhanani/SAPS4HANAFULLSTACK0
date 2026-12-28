const LOG = require('../../../../common/logger')('sales-inquiry-adapter');
const { unansweredWrite } = require('../../S4HttpClient');
const { preserveSapError } = require('../../S4HttpErrors');
const { fixedOrderCurrency } = require('../../../../common/fixedOrderCurrency');
const { INQUIRY_EXTENSION_FIELDS, _formatODataV2Date } = require('./salesInquiryODataHelper');

function validateItems(items) {
  if (Array.isArray(items) && items.length > 0) {
    for (let idx = 0; idx < items.length; idx++) {
      const itm = items[idx];
      const lineNum = itm.SalesOrderItem || itm.SalesInquiryItem || String((idx + 1) * 10).padStart(6, '0');
      const itemUnit = itm.OrderQuantityUnit || itm.SalesUnit || itm.UnitOfMeasure || itm.BaseUnit;
      if (!itemUnit || !String(itemUnit).trim()) {
        throw new Error(`Order quantity unit (SalesUnit) is required for item ${lineNum}`);
      }
      if (itm.OrderQuantity === undefined || itm.OrderQuantity === null || String(itm.OrderQuantity).trim() === '') {
        throw new Error(`OrderQuantity is required for item ${lineNum}`);
      }
      const qty = parseFloat(itm.OrderQuantity);
      if (isNaN(qty) || qty <= 0) {
        throw new Error(`OrderQuantity must be greater than 0 for item ${lineNum}`);
      }
    }
  }
}

async function createSalesOrderDocument(adapter, effectiveDocType, header, items, options = {}) {
  const destination = options.destination || await adapter._getDestination(options);
  const servicePath = '/sap/opu/odata/sap/LORD_ODATA_ORDER_SRV';
  const executeFn = options.executeHttpRequest || adapter.client._execute;

  const custRef = (header.PurchaseOrderNumber || header.PurchaseOrderByCustomer)
    ? String(header.PurchaseOrderNumber || header.PurchaseOrderByCustomer).trim()
    : '';

  validateItems(items);

  const deepItems = [];
  if (Array.isArray(items) && items.length > 0) {
    for (let idx = 0; idx < items.length; idx++) {
      const itm = items[idx];
      const qty = parseFloat(itm.OrderQuantity);

      const _lineNum = itm.SalesOrderItem || itm.SalesInquiryItem || String((idx + 1) * 10).padStart(6, '0');
      const resolvedMaterial = await adapter.resolveMaterial(itm.Material);

      const itemUnit = itm.OrderQuantityUnit || itm.SalesUnit || itm.UnitOfMeasure || itm.BaseUnit;
      if (!itemUnit || !String(itemUnit).trim()) {
        throw new Error(`Order quantity unit (SalesUnit) is required for item ${_lineNum}`);
      }
      const cleanItemUnit = String(itemUnit).trim().toUpperCase();

      const itemDesc = itm.SalesOrderItemText || itm.ItemDescr;
      const itemObj = {
        MaterialID: resolvedMaterial || itm.Material || '',
        OrderQty: String(qty.toFixed(3)),
        SalesUnit: cleanItemUnit
      };
      if (itemDesc && String(itemDesc).trim() !== '') {
        itemObj.ItemDescr = String(itemDesc).trim();
      }
      if (itm.Plant && String(itm.Plant).trim() !== '') {
        itemObj.Plant = String(itm.Plant).trim().toUpperCase();
      }
      if (itm.RequestedDeliveryDate) {
        const formattedDate = _formatODataV2Date(itm.RequestedDeliveryDate);
        if (formattedDate) itemObj.RequestedDeliveryDate = formattedDate;
      }

      // No PriceCondSet: SAP pricing determines the price; a typed price is never posted (gap G-SD1, user answer A3).
      deepItems.push(itemObj);
    }
  }

  if (!header.SalesOrganization || String(header.SalesOrganization).trim() === '') {
    throw new Error('SalesOrganization is required for Sales Order creation');
  }
  if (!header.DistributionChannel || String(header.DistributionChannel).trim() === '') {
    throw new Error('DistributionChannel is required for Sales Order creation');
  }
  const orderDivision = header.OrganizationDivision || header.Division;
  if (!orderDivision || String(orderDivision).trim() === '') {
    throw new Error('Division is required for Sales Order creation');
  }

  const headerPayload = {
    SalesOrderTypeCode: effectiveDocType,
    SalesOrganization: String(header.SalesOrganization).trim(),
    DistributionChannel: String(header.DistributionChannel).trim(),
    Division: String(orderDivision).trim(),
    SoldToPartyID: header.SoldToParty || '',
    PurchaseOrderNumber: custRef,
    ItemSet: deepItems
  };
  const poDate = header.PurchaseOrderDate || header.CustomerPurchaseOrderDate;
  if (poDate) {
    const formattedPoDate = _formatODataV2Date(poDate);
    if (formattedPoDate) headerPayload.PurchaseOrderDate = formattedPoDate;
  }
  if (header.RequestedDeliveryDate) {
    const formattedHdrDate = _formatODataV2Date(header.RequestedDeliveryDate);
    if (formattedHdrDate) headerPayload.RequestedDeliveryDate = formattedHdrDate;
  }
  const payTerms = header.PaymentTerms || header.PaymentTermCode;
  if (payTerms && String(payTerms).trim() !== '') {
    headerPayload.PaymentTermCode = String(payTerms).trim();
  }

  // Collect Header Partners
  const headerPartners = [];
  if (header.ShipToParty && String(header.ShipToParty).trim() !== '') {
    headerPartners.push({
      PartnerFunctionCode: 'SH',
      CustomerID: String(header.ShipToParty).trim()
    });
  }

  if (header.ContactPerson && String(header.ContactPerson).trim() !== '') {
    // SAP's contact person number (KNVK-PARNR) has 10 digits; the app shows it without the zeros.
    const sContactPerson = String(header.ContactPerson).trim().replace(/^\d+$/, (n) => n.padStart(10, '0'));
    const fields = await adapter._getLeanOrderFields(destination, executeFn);
    if (fields.header.has('ContactPerson')) {
      headerPayload.ContactPerson = sContactPerson;
    } else if (fields.partner && (fields.partner.has('CustomerID') || fields.partner.has('ContactPersonID'))) {
      const cpEntry = {
        PartnerFunctionCode: 'ZP',
        CustomerID: sContactPerson
      };
      if (fields.partner.has('ContactPersonID')) {
        cpEntry.ContactPersonID = sContactPerson;
      }
      headerPartners.push(cpEntry);
    } else {
      const err = new Error('Contact Person is not supported by the SAP backend service (LORD_ODATA_ORDER_SRV HeaderSet metadata has no ContactPerson property and HeaderPartnerSet has no CustomerID property). Maintain Contact Person directly in SAP.');
      err.status = 400;
      throw err;
    }
  }

  if (headerPartners.length > 0) {
    headerPayload.HeaderPartnerSet = headerPartners;
  }

  // Extension fields
  const notTransmitted = [];
  const providedExt = INQUIRY_EXTENSION_FIELDS
    .filter(f => f !== 'ContactPerson')
    .filter(f => String(header[f] ?? '').trim() !== '');
  if (providedExt.length > 0) {
    const fields = await adapter._getLeanOrderFields(destination, executeFn);
    for (const f of providedExt) {
      if (fields.header.has(f)) headerPayload[f] = String(header[f]).trim();
      else notTransmitted.push(f);
    }
    if (notTransmitted.length > 0) {
      LOG.warn(`LORD_ODATA_ORDER_SRV has no field for ${notTransmitted.join(', ')};`
        + ' the sales order will stay incomplete until these are maintained directly in SAP or the service is extended.');
    }
  }

  let createResp;
  try {
    createResp = await executeFn(destination, {
      method: 'post',
      url: `${servicePath}/HeaderSet`,
      data: headerPayload,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    }, { fetchCsrfToken: options.fetchCsrfToken !== undefined ? options.fetchCsrfToken : true });
  } catch (orderErr) {
    const unanswered = unansweredWrite(orderErr);
    if (unanswered) throw unanswered;
    const sapMsg = orderErr.response?.data?.error?.message?.value ||
      orderErr.response?.data?.error?.innererror?.errordetails?.[0]?.message ||
      orderErr.message;
    LOG.error('Failed to create Sales Order in S/4HANA:', sapMsg);
    throw preserveSapError(orderErr, sapMsg, { fallbackStatus: 502 });
  }

  const sNewOrderId = createResp.data?.d?.SalesOrderID || createResp.data?.SalesOrderID;
  if (!sNewOrderId) {
    throw Object.assign(new Error('Sales Order number not returned from SAP S/4HANA: the order is NOT confirmed. Check it in SAP before trying again.'),
      { status: 502, code: 'NO_DOCUMENT_NUMBER', $sanitize: false });
  }

  // Read-back verification from SAP
  let s4Header = createResp.data?.d || createResp.data || {};
  if (options.readBack !== false) {
    let readHeader = {};
    let readPartners = [];
    try {
      const readResp = await executeFn(destination, {
        method: 'get',
        url: `${servicePath}/HeaderSet(%27${sNewOrderId}%27)?$expand=HeaderPartnerSet`,
        headers: {
          'Accept': 'application/json',
          ...(options.headers || {})
        }
      }, { fetchCsrfToken: false });
      if (readResp?.data?.d || readResp?.data) {
        readHeader = readResp.data?.d || readResp.data;
        s4Header = readHeader;
        readPartners = readHeader.HeaderPartnerSet?.results || (Array.isArray(readHeader.HeaderPartnerSet) ? readHeader.HeaderPartnerSet : []);
      } else {
        throw new Error('SAP returned no order data');
      }
    } catch (readErr) {
      // The order number came from SAP, but the order is not confirmed until it is read back (AGENTS.md DoD).
      // SalesOrder on the error makes the handler answer SALES_ORDER_CREATED_VERIFICATION_FAILED: the UI then
      // tells the user the order exists and must not be entered again.
      LOG.warn(`Could not read back HeaderSet for order ${sNewOrderId}:`, readErr.message);
      const unverified = new Error(`Sales Order ${sNewOrderId} was created in SAP S/4HANA, but it could not be read back to confirm it (${readErr.message}). Check the order in SAP before entering it again.`);
      unverified.status = 502;
      unverified.SalesOrder = sNewOrderId;
      throw unverified;
    }

    const mismatches = [];
    const expPayTerms = String(header.PaymentTerms || header.PaymentTermCode || '').trim();
    if (expPayTerms) {
      const actualPayTerms = String(readHeader.PaymentTermCode || readHeader.PaymentTerms || '').trim();
      if (actualPayTerms && actualPayTerms !== expPayTerms) {
        mismatches.push(`Payment Terms expected '${expPayTerms}' but found '${actualPayTerms}'`);
      }
    }

    // DocumentCurrency is read-only in the service: SAP takes the customer's currency, so it can only be checked afterwards.
    const expCurrency = String(header.TransactionCurrency || fixedOrderCurrency(effectiveDocType)).trim().toUpperCase();
    const actualCurrency = String(readHeader.DocumentCurrency || '').trim();
    if (expCurrency && actualCurrency && actualCurrency !== expCurrency) {
      mismatches.push(`Currency expected '${expCurrency}' but found '${actualCurrency}'`);
    }

    const expContact = String(header.ContactPerson || '').trim();
    if (expContact) {
      const actualContact = String(readHeader.ContactPerson || '').trim();
      const noZeros = (v) => String(v || '').trim().replace(/^0+/, '');
      const partnerMatch = readPartners.some(p =>
        (!p.PartnerFunctionCode || p.PartnerFunctionCode === 'ZP' || p.PartnerFunctionCode === 'CP') &&
        [p.CustomerID, p.PartnerNumber, p.ContactPersonID].some(v => noZeros(v) !== '' && noZeros(v) === noZeros(expContact)));
      if (actualContact) {
        if (actualContact !== expContact) {
          mismatches.push(`Contact Person expected '${expContact}' but found '${actualContact}'`);
        }
      } else if (!partnerMatch && readPartners.length > 0) {
        mismatches.push(`Contact Person expected '${expContact}' but not found in order partners`);
      }
    }

    if (mismatches.length > 0) {
      const mismatchErr = new Error(`Sales Order ${sNewOrderId} created, but read-back verification failed: ${mismatches.join('; ')}`);
      mismatchErr.status = 502;
      mismatchErr.SalesOrder = sNewOrderId;
      mismatchErr.mismatches = mismatches;
      throw mismatchErr;
    }
  }

  const sapNet = s4Header.NetAmount;
  const sapTotal = s4Header.TotalAmount;
  const sapTax = s4Header.TaxAmount;
  const sapCurrency = s4Header.DocumentCurrency || '';
  const finalNet = (sapNet !== undefined && sapNet !== null && String(sapNet).trim() !== '') ? String(sapNet) : '';

  return {
    SalesDocument: sNewOrderId,
    SalesOrderID: sNewOrderId,
    SalesOrder: sNewOrderId,
    SalesInquiry: sNewOrderId,
    TotalNetAmount: finalNet,
    NetAmount: finalNet || undefined,
    TotalAmount: sapTotal !== undefined && sapTotal !== null ? String(sapTotal) : undefined,
    TaxAmount: sapTax !== undefined && sapTax !== null ? String(sapTax) : undefined,
    TransactionCurrency: sapCurrency,
    notTransmitted: notTransmitted
  };
}

module.exports = {
  validateItems,
  createSalesOrderDocument
};
