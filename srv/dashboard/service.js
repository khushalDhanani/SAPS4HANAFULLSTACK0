'use strict';

const cds = require('@sap/cds');
const purchaseOrderAdapter = require('../integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const { mapS4Error } = require('../integration/s4hana/S4ErrorMapper');
const { readableResources } = require('../auth/authorization/capEnforcer');
const { rejectWithSapError } = require('../common/sapRequestError');

/**
 * Which CAP service read right unlocks each dashboard metric. A metric is read from SAP only when the caller
 * may read at least one of its services in the app; otherwise it is reported as `not_permitted` and no SAP
 * call is made. SAP then authorizes every remaining count with the caller's own SAP identity.
 */
const METRIC_RESOURCES = Object.freeze({
  totalCount: ['PurchaseOrderService'],
  supplierCount: ['PurchaseOrderService'],
  salesInquiryCount: ['SalesInquiryService'],
  customerCount: ['SalesInquiryService', 'SalesOrderService', 'CustomerInvoiceService', 'CustomerReturnService'],
  openSalesOrderCount: ['SalesOrderService'],
  totalSalesOrderCount: ['SalesOrderService'],
  warehouseCount: ['HandlingUnitService'],
  openReservationCount: ['HandlingUnitService'],
  ordersDueCount: ['OutboundDeliveryService'],
  customerInvoiceCount: ['CustomerInvoiceService'],
  customerReturnCount: ['CustomerReturnService'],
  maintenanceOrderCount: ['MaintenanceOrderService'],
  maintenanceNotificationCount: ['MaintenanceNotificationService']
});

async function permittedMetricKeys(req, deps = {}) {
  const resources = [...new Set(Object.values(METRIC_RESOURCES).flat())];
  const readable = await (deps.readableResources || readableResources)({ req, resources, ...(deps.db ? { db: deps.db } : {}) });
  return Object.entries(METRIC_RESOURCES)
    .filter(([, needed]) => needed.some((r) => readable.has(r)))
    .map(([key]) => key);
}

async function getDashboardMetrics(req, deps = {}) {
  const adapter = deps.adapter || purchaseOrderAdapter;
  try {
    const metricKeys = await permittedMetricKeys(req, deps);
    const metrics = await adapter.getDashboardMetrics({ metricKeys });
    return JSON.stringify(metrics);
  } catch (error) {
    const sapError = mapS4Error(error);
    const status = sapError.status >= 500 ? 503 : sapError.status;
    return rejectWithSapError(req, sapError, { status, prefix: 'Dashboard metrics are not available: ' });
  }
}

class DashboardService extends cds.ApplicationService {
  async init() {
    this.on('getDashboardMetrics', (req) => getDashboardMetrics(req));
    return super.init();
  }
}

module.exports = DashboardService;
module.exports.METRIC_RESOURCES = METRIC_RESOURCES;
module.exports.permittedMetricKeys = permittedMetricKeys;
module.exports.getDashboardMetrics = getDashboardMetrics;
