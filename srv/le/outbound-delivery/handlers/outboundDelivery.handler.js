const LOG = require('../../../common/logger')('outbound-delivery');
const outboundDeliveryAdapter = require('../../../integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
const deliveryNoRefAdapter = require('../../../integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter');
const { applyOrderBy, applyPaging, applyWhere, assertFilterSupported, extractFilterParam, extractIfMatch } = require('../../../common/filterUtils');
const { plantScope, plantContext, isPlantAllowed, assertPlantsInScope } = require('../../../auth/scope');
const { throwIfTextMustShow } = require('../../../common/visibleError');
const { withOptionalIdempotency } = require('../../../common/transactionAttempt');
const { rejectWithSapError } = require('../../../common/sapRequestError');

/** SAP posts by delivery number, so the plants on the delivery decide. */
const assertDeliveryInScope = (req) => assertPlantsInScope(
  req.user,
  () => outboundDeliveryAdapter.readDeliveryPlants(req.data?.DeliveryDocument),
  `delivery ${req.data?.DeliveryDocument}`
);

/**
 * The same plant check before a read of one delivery (audit F11, 2026-12-08): 404 when SAP has no items for it, 403
 * outside the user's plants, 503 when the plants cannot be read. Admin and "*" users skip it (no extra SAP read).
 */
const assertDeliveryReadable = (req, deliveryDocument) => assertPlantsInScope(
  req.user,
  () => outboundDeliveryAdapter.readDeliveryPlants(deliveryDocument),
  `delivery ${deliveryDocument}`,
  { read: true }
);

// Fields of the computed worklist rows a text search may match (OrdersDueForDelivery has no SoldToParty/Material).
const SEARCH_FIELDS = ['SalesOrder', 'ShipToParty', 'ShippingPoint'];

const ORDERS_DUE_FILTERS = ['Plant', 'ShippingPoint', 'SalesOrder', 'IsDeliverable', 'SalesDocApprovalStatus', 'SalesOrderItem', 'ScheduleLine'];

/** SAP returns these short lists whole, so the request's $filter, $orderby and page are applied here. */
const wholeListResult = (rows, req) => applyPaging(applyOrderBy(applyWhere(rows, req.query?.SELECT?.where), req), req);

/** contains(field, 'term') clauses on SEARCH_FIELDS anywhere in the CQN where (the UI sends them as one OR group). */
function searchTerms(where, out = []) {
  for (const t of where || []) {
    if (t && t.func === 'contains' && t.args && t.args[0] && t.args[0].ref && SEARCH_FIELDS.includes(t.args[0].ref[0]) && t.args[1] && t.args[1].val != null) {
      out.push({ field: t.args[0].ref[0], term: String(t.args[1].val).toUpperCase() });
    } else if (t && Array.isArray(t.xpr)) {
      searchTerms(t.xpr, out);
    }
  }
  return out;
}

/**
 * Registers Outbound Delivery business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerOutboundDeliveryHandlers(srv) {
  // 1. READ OrdersDueForDelivery
  srv.on('READ', 'OrdersDueForDelivery', async (req) => {
    try {
      // Plant, ShippingPoint and SalesOrder select the rows in the adapter; the other fields are compared here.
      for (const field of ORDERS_DUE_FILTERS) extractFilterParam(req, field); // refuses "or" and "not" before SAP is read
      const isDeliverableParam = extractFilterParam(req, 'IsDeliverable');
      const approvalStatusParam = extractFilterParam(req, 'SalesDocApprovalStatus');
      const itemParam = extractFilterParam(req, 'SalesOrderItem');
      const scheduleLineParam = extractFilterParam(req, 'ScheduleLine');
      assertFilterSupported(req, { equals: ORDERS_DUE_FILTERS, contains: SEARCH_FIELDS });
      const orders = await outboundDeliveryAdapter.getOrdersDueForDelivery(req);
      let filtered = orders;

      if (isDeliverableParam !== null) {
        const targetBool = String(isDeliverableParam).toLowerCase() === 'true';
        filtered = filtered.filter(o => Boolean(o.IsDeliverable) === targetBool);
      }
      if (approvalStatusParam !== null) {
        filtered = filtered.filter(o => String(o.SalesDocApprovalStatus || '') === String(approvalStatusParam));
      }
      if (itemParam !== null) filtered = filtered.filter(o => Number(o.SalesOrderItem) === Number(itemParam));
      if (scheduleLineParam !== null) filtered = filtered.filter(o => Number(o.ScheduleLine) === Number(scheduleLineParam));
      // The rows are computed here, so CAP does not apply $filter to them: apply the text search ourselves
      const terms = searchTerms(req.query && req.query.SELECT && req.query.SELECT.where);
      if (terms.length) {
        filtered = filtered.filter(o => terms.some(({ field, term }) => String(o[field] || '').toUpperCase().includes(term)));
      }

      return applyPaging(applyOrderBy(filtered, req), req);
    } catch (err) {
      LOG.error(`Failed to read due orders: ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 2. READ ShippingPointVH
  srv.on('READ', 'ShippingPointVH', async (req) => {
    try {
      const shippingPoints = await outboundDeliveryAdapter.getShippingPoints({ req });
      return wholeListResult(shippingPoints, req);
    } catch (err) {
      LOG.error(`Failed to read shipping points: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 3. Action createOutboundDelivery
  srv.on('createOutboundDelivery', async (req) => {
    const { SalesOrder, ShippingPoint, DeliveryDate } = req.data || {};

    if (!SalesOrder || String(SalesOrder).trim() === '') {
      return req.error(400, 'SalesOrder is required to create an outbound delivery.');
    }

    if (!ShippingPoint || String(ShippingPoint).trim() === '') {
      return req.error(400, 'ShippingPoint is required to create an outbound delivery and cannot be defaulted.');
    }

    const resolvedSP = String(ShippingPoint).trim();

    try {
      // shortcut: the order's own plant has no proven read here, so its shipping point decides; read VBAP-WERKS once verified.
      const allowedPlants = plantScope(req.user);
      if (allowedPlants !== null) await outboundDeliveryAdapter.assertShippingPointInPlants(resolvedSP, allowedPlants);
      const ifMatch = extractIfMatch(req);
      const payload = {
        salesOrder: SalesOrder,
        shippingPoint: resolvedSP,
        deliveryDate: DeliveryDate
      };
      return await withOptionalIdempotency(req, {
        flow: 'LE_DLV_CREATE',
        userId: req.user?.id || 'anonymous',
        payload: req.data,
        log: LOG,
        run: async () => {
          const result = ifMatch
            ? await outboundDeliveryAdapter.createDeliveryFromOrder(payload, { ifMatch })
            : await outboundDeliveryAdapter.createDeliveryFromOrder(payload);
          return result.OutboundDelivery || '';
        }
      });
    } catch (err) {
      LOG.error(`Error in createOutboundDelivery (${err.status || 500}): ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 4. Function getDefaultShippingPoint
  srv.on('getDefaultShippingPoint', async () => {
    return {
      ShippingPoint: '',
      ShippingPoints: []
    };
  });

  // 5. Follow-up / billing on an existing delivery — SAP's result only, never a synthesized number
  srv.on('getDeliveryStatus', async (req) => {
    try {
      await assertDeliveryReadable(req, req.data?.DeliveryDocument);
      const status = await outboundDeliveryAdapter.getDeliveryStatus(req.data?.DeliveryDocument);
      if (!status) return req.error(404, `Delivery ${req.data?.DeliveryDocument} was not found in S/4HANA.`);
      return status;
    } catch (err) {
      LOG.error(`getDeliveryStatus failed: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 502 });
    }
  });

  srv.on('getBillingDocumentTypes', async (req) => {
    try {
      await assertDeliveryReadable(req, req.data?.DeliveryDocument);
      return await outboundDeliveryAdapter.getBillingDocumentTypes(req.data?.DeliveryDocument);
    } catch (err) {
      LOG.error(`getBillingDocumentTypes failed: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 502 });
    }
  });

  srv.on('createBillingDocument', async (req) => {
    const { DeliveryDocument, BillingDocumentType, BillingDocumentDate } = req.data || {};
    try {
      await assertDeliveryInScope(req);
      const ifMatch = extractIfMatch(req);
      const payload = { deliveryDocument: DeliveryDocument, billingDocumentType: BillingDocumentType, billingDocumentDate: BillingDocumentDate };
      return await withOptionalIdempotency(req, {
        flow: 'SD_BIL_CREATE',
        userId: req.user?.id,
        payload: req.data,
        log: LOG,
        run: () => (ifMatch
          ? outboundDeliveryAdapter.createBillingDocument(payload, { ifMatch })
          : outboundDeliveryAdapter.createBillingDocument(payload)),
        extractDocumentNumber: (result) => result?.BillingDocument,
        formatReplay: (number) => ({ BillingDocument: number, Messages: [] })
      });
    } catch (err) {
      LOG.error(`createBillingDocument failed: ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 502 });
    }
  });

  // Function getPlantContext: the user's plants for the worklist plant selector. Same scope the adapter enforces;
  // an Admin (unrestricted) may still have a Plant attribute, which pre-selects it.
  srv.on('getPlantContext', (req) => plantContext(req.user));

  // 6. Function getOrdersDueMetrics: counts over the full due set (same SAP read as the worklist, unpaged)
  srv.on('getOrdersDueMetrics', async (req) => {
    try {
      const rows = await outboundDeliveryAdapter.getOrdersDueForDelivery(req);
      if (!Array.isArray(rows)) {
        throw new Error('Orders due for delivery could not be read from S/4HANA');
      }
      const shippingPoints = new Set();
      const distinctOrders = new Set();
      const readyOrders = new Set();
      const inApprovalOrders = new Set();
      let readyToDeliverCount = 0;
      let inApprovalCount = 0;
      for (const r of rows) {
        if (!r) continue;
        if (r.ShippingPoint) shippingPoints.add(r.ShippingPoint);
        if (r.SalesOrder) {
          distinctOrders.add(r.SalesOrder);
          if (r.IsDeliverable) readyOrders.add(r.SalesOrder);
          if (r.SalesDocApprovalStatus === 'A') inApprovalOrders.add(r.SalesOrder);
        }
        if (r.IsDeliverable) readyToDeliverCount++;
        if (r.SalesDocApprovalStatus === 'A') inApprovalCount++;
      }
      return {
        scheduleLineCount: rows.length,
        readyToDeliverCount,
        inApprovalCount,
        shippingPointCount: shippingPoints.size,
        distinctOrdersCount: distinctOrders.size,
        readyOrdersCount: readyOrders.size,
        inApprovalOrdersCount: inApprovalOrders.size
      };
    } catch (err) {
      LOG.error(`Failed to compute orders-due metrics: ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 502 });
    }
  });

  // 7. Delivery Without Reference (LE_SHP_QC_DLVNOREF_SRV) Handlers
  srv.on('READ', 'DeliveryWithoutRefTypes', async (req) => {
    try {
      const types = await deliveryNoRefAdapter.getDeliveryTypes();
      return wholeListResult(types, req);
    } catch (err) {
      LOG.error(`Failed to read delivery types without ref: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  srv.on('READ', 'DeliveryWithoutRefShipToParties', async (req) => {
    try {
      const parties = await deliveryNoRefAdapter.getShipToParties();
      return wholeListResult(parties, req);
    } catch (err) {
      LOG.error(`Failed to read ship-to parties: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  srv.on('createDeliveryWithoutRef', async (req) => {
    const data = req.data || {};
    // Server-side plant scope: only plants the user is authorized for (Admin: unrestricted)
    if (!isPlantAllowed(data.Plant, plantScope(req.user))) {
      return req.error(403, `Plant ${data.Plant || '(none)'} is outside the authenticated user's plant scope`);
    }
    // A partly typed sales area could mix with another one read from SAP.
    const salesArea = [data.SalesOrganization, data.DistributionChannel, data.Division].map((v) => String(v || '').trim());
    if (salesArea.some(Boolean) && !salesArea.every(Boolean)) {
      return req.error(400, 'Enter Sales Organization, Distribution Channel and Division together, or leave all three empty.');
    }
    try {
      // The shipping point must belong to the user's plants too, as for createOutboundDelivery (audit F18, 2026-12-08).
      const allowedPlants = plantScope(req.user);
      if (allowedPlants !== null) await outboundDeliveryAdapter.assertShippingPointInPlants(String(data.ShippingPoint || '').trim(), allowedPlants);
      const ifMatch = extractIfMatch(req);
      const payload = {
        shippingPoint: data.ShippingPoint,
        deliveryType: data.DeliveryDocumentType,
        salesOrg: data.SalesOrganization,
        distChannel: data.DistributionChannel,
        division: data.Division,
        shipToParty: data.ShipToParty,
        plant: data.Plant,
        storageLocation: data.StorageLocation,
        plannedGoodsIssueDate: data.PlannedGoodsIssueDate,
        items: data.Items
      };
      // The user types the sales area in this dialog; SAP validates it; plant and shipping point scope are checked above.
      return await withOptionalIdempotency(req, {
        flow: 'LE_DLV_NOREF_CREATE',
        userId: req.user?.id,
        payload: req.data,
        log: LOG,
        run: () => deliveryNoRefAdapter.createDeliveryWithoutRef(payload, ifMatch ? { ifMatch, isTrusted: true } : { isTrusted: true }),
        extractDocumentNumber: (result) => result?.OutboundDelivery,
        formatReplay: (number) => ({
          OutboundDelivery: number,
          ShippingPoint: data.ShippingPoint,
          DeliveryDocumentType: data.DeliveryDocumentType,
          PlannedGoodsIssueDate: data.PlannedGoodsIssueDate,
          Plant: data.Plant,
          StorageLocation: data.StorageLocation,
          ShipToParty: data.ShipToParty,
          ItemCount: (data.Items || []).length
        })
      });
    } catch (err) {
      LOG.error(`Error in createDeliveryWithoutRef (${err.status || 500}): ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  srv.on('getDeliveryWithoutRef', async (req) => {
    const deliveryId = req.data?.OutboundDelivery;
    if (!deliveryId) return req.error(400, 'OutboundDelivery parameter is required.');
    try {
      await assertDeliveryReadable(req, deliveryId);
      return await deliveryNoRefAdapter.getDeliveryWithoutRef(deliveryId);
    } catch (err) {
      LOG.error(`getDeliveryWithoutRef failed: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 502 });
    }
  });
}

module.exports = registerOutboundDeliveryHandlers;
module.exports.searchTerms = searchTerms;
