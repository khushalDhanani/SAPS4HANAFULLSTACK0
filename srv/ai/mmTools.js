'use strict';

const cds = require('@sap/cds');
const { validateCreatePurchaseOrderPayload } = require('../mm/purchase-order/validation/purchaseOrder.validation');

const MAX_LIST_LIMIT = 25;
const SAFE_CODE_RE = /^[A-Za-z0-9_.\-/]{1,40}$/;

function clampLimit(val, fallback = 10, max = MAX_LIST_LIMIT) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

function cleanCode(val, fieldName) {
  if (val === undefined || val === null || val === '') return null;
  const s = String(val).trim();
  if (!SAFE_CODE_RE.test(s)) {
    throw new Error(`Invalid ${fieldName} format`);
  }
  return s;
}

function cleanQuery(val) {
  return String(val || '').trim().slice(0, 80);
}

async function getPurchaseOrderService() {
  return cds.connect.to('PurchaseOrderService');
}

function runInUserContext(poSrv, req, work) {
  if (typeof poSrv.tx === 'function') {
    const ctx = { user: req.user, headers: req.headers || {} };
    if (req.http || req.sapSessionId) {
      ctx.http = req.http || { req };
    }
    return poSrv.tx(ctx, work);
  }
  return work(poSrv);
}

async function listPurchaseOrders(args, req) {
  const limit = clampLimit(args?.top, 10);
  const where = {};
  const supplier = cleanCode(args?.supplier, 'supplier');
  const companyCode = cleanCode(args?.companyCode, 'companyCode');
  const purchasingOrg = cleanCode(args?.purchasingOrg, 'purchasingOrg');
  const status = cleanCode(args?.status, 'status');
  if (supplier) where.Supplier = supplier;
  if (companyCode) where.CompanyCode = companyCode;
  if (purchasingOrg) where.PurchasingOrganization = purchasingOrg;
  if (status) where.PurchasingDocumentStatus = status;

  const poSrv = await getPurchaseOrderService();

  const q = SELECT.from('PurchaseOrderService.PurchaseOrders')
    .columns(
      'PurchaseOrder', 'PurchaseOrderType', 'CompanyCode', 'PurchasingOrganization',
      'Supplier', 'SupplierName', 'PurchaseOrderDate', 'PurchaseOrderNetAmount',
      'DocumentCurrency', 'PurchasingDocumentStatus', 'PurchasingDocumentStatusName'
    )
    .limit(limit);
  if (Object.keys(where).length) q.where(where);

  const rows = await runInUserContext(poSrv, req, (tx) => tx.run(q));
  return { count: Array.isArray(rows) ? rows.length : 0, items: rows || [] };
}

async function getPurchaseOrder(args, req) {
  const poNumber = cleanCode(args?.purchaseOrder, 'purchaseOrder');
  if (!poNumber) throw new Error('purchaseOrder is required');
  const poSrv = await getPurchaseOrderService();

  const [headers, items] = await runInUserContext(poSrv, req, (tx) => Promise.all([
    tx.run(SELECT.from('PurchaseOrderService.PurchaseOrders').where({ PurchaseOrder: poNumber }).limit(1)),
    tx.run(SELECT.from('PurchaseOrderService.PurchaseOrderItems').where({ PurchaseOrder: poNumber }).limit(50))
  ]));

  const header = Array.isArray(headers) ? headers[0] : null;
  if (!header) return { found: false, purchaseOrder: poNumber };
  return { found: true, header, items: items || [] };
}

async function getSupplierDefaults(args, req) {
  const supplier = cleanCode(args?.supplier, 'supplier');
  if (!supplier) throw new Error('supplier is required');
  const companyCode = cleanCode(args?.companyCode, 'companyCode') || '';
  const purchasingOrg = cleanCode(args?.purchasingOrg, 'purchasingOrg') || '';
  const poSrv = await getPurchaseOrderService();

  return runInUserContext(poSrv, req, (tx) => tx.send({
    event: 'getSupplierDefaults',
    data: { Supplier: supplier, CompanyCode: companyCode, PurchasingOrganization: purchasingOrg }
  }));
}

async function searchMaterials(args, req) {
  const queryText = cleanQuery(args?.query);
  if (!queryText) throw new Error('query is required');
  const plant = cleanCode(args?.plant, 'plant');
  const limit = clampLimit(args?.top, 10, 20);
  const poSrv = await getPurchaseOrderService();

  const q = SELECT.from('PurchaseOrderService.MaterialVH')
    .columns('Material', 'Plant', 'MaterialName', 'MaterialGroup', 'MaterialBaseUnit')
    .limit(limit);
  if (plant) {
    q.where({ Plant: plant, and: { Material: { like: `%${queryText}%` }, or: { MaterialName: { like: `%${queryText}%` } } } });
  } else {
    q.where({ Material: { like: `%${queryText}%` }, or: { MaterialName: { like: `%${queryText}%` } } });
  }
  const rows = await runInUserContext(poSrv, req, (tx) => tx.run(q));
  return { count: Array.isArray(rows) ? rows.length : 0, items: rows || [] };
}

async function searchSuppliers(args, req) {
  const queryText = cleanQuery(args?.query);
  if (!queryText) throw new Error('query is required');
  const limit = clampLimit(args?.top, 10, 20);
  const poSrv = await getPurchaseOrderService();

  const q = SELECT.from('PurchaseOrderService.SupplierVH')
    .limit(limit)
    .where({ Supplier: { like: `%${queryText}%` }, or: { SupplierName: { like: `%${queryText}%` } } });
  const rows = await runInUserContext(poSrv, req, (tx) => tx.run(q));
  return { count: Array.isArray(rows) ? rows.length : 0, items: rows || [] };
}

const MM_TOOLS = Object.freeze({
  list_purchase_orders: {
    description: 'List Purchase Orders. Args: { supplier?, companyCode?, purchasingOrg?, status?, top? }',
    run: listPurchaseOrders
  },
  get_purchase_order: {
    description: 'Get Purchase Order header and line items. Args: { purchaseOrder }',
    run: getPurchaseOrder
  },
  get_supplier_defaults: {
    description: 'Get supplier defaults (currency, payment terms, incoterms). Args: { supplier, companyCode?, purchasingOrg? }',
    run: getSupplierDefaults
  },
  search_materials: {
    description: 'Search materials by code or name. Args: { query, plant?, top? }',
    run: searchMaterials
  },
  search_suppliers: {
    description: 'Search suppliers by ID or name. Args: { query, top? }',
    run: searchSuppliers
  }
});

async function executeMmTool(toolName, args, req) {
  const tool = MM_TOOLS[toolName];
  if (!tool) {
    throw new Error(`Unknown or disallowed tool: ${toolName}`);
  }
  return tool.run(args || {}, req);
}

function validatePoProposal(payload) {
  const validation = validateCreatePurchaseOrderPayload(payload);
  return validation;
}

module.exports = {
  MM_TOOLS,
  executeMmTool,
  validatePoProposal
};
