'use strict';

// Contract: every SAP OData service, RFC function and table that a CAP service's adapter code can reach
// is listed in that service's CAP_SERVICE_ENTITLEMENTS entry (srv/integration/s4hana/sapServiceRegistry.js).
// Reach is followed through relative requires from the service implementation, without entering shared
// infrastructure (srv/auth, srv/authorization, srv/common, the s4hana root clients), and usage is read only
// from files under srv/integration/s4hana/. The analysis is per file, so a file shared by several services
// reports all of its calls for each of them: KNOWN_UNREACHED lists those, and must not go stale.

const fs = require('fs');
const path = require('path');
const cds = require('@sap/cds');
const { CAP_SERVICE_ENTITLEMENTS, ODATA_SERVICES } = require('../../../srv/integration/s4hana/sapServiceRegistry');

const ROOT = path.resolve(__dirname, '../../..');
const SRV = path.join(ROOT, 'srv') + path.sep;
const ADAPTERS = path.join(ROOT, 'srv', 'integration', 's4hana') + path.sep;
const SHARED = /[/\\]srv[/\\](auth|authorization|common)[/\\]|[/\\]srv[/\\]integration[/\\]s4hana[/\\][^/\\]+\.js$/;

// The PurchaseOrderAdapter also holds the cross-module dashboard counts, called only by DashboardService.
const DASHBOARD_COUNTS = [
  'SD_F2370_INQY_WL_SRV', 'SD_F1873_SO_WL_SRV', 'API_WAREHOUSE', 'LE_SHP_QC_DLVREF_SRV',
  'SD_CUSTOMER_INVOICES_MANAGE', 'SD_F2651_CRT_CREATE_SRV', 'API_MAINTENANCEORDER_V2', 'API_MAINTNOTIFICATION'
].map((k) => `odata:${k}`);
const notIn = (list, own) => list.filter((k) => !own.includes(k));

/** Service → usage found in a shared file that the service never calls (reason in the comment). */
const KNOWN_UNREACHED = {
  // PurchaseOrderAdapter.getDashboardMetrics: exposed only by DashboardService.
  PurchaseOrderService: DASHBOARD_COUNTS,
  // valueHelp.config.js uses the PO adapter only for payment terms (optional MM_PUR_PO_MAINT_V2_SRV).
  SalesInquiryService: ['odata:C_PURCHASEORDER_FS_SRV', ...notIn(DASHBOARD_COUNTS, ['odata:SD_F2370_INQY_WL_SRV'])],
  // Shares the PO value-help config and SalesInquiryAdapter; createSalesInquiryViaRfc (RFC + VBAK read-back)
  // belongs to SalesInquiryService.
  SalesOrderService: [
    'odata:C_PURCHASEORDER_FS_SRV', ...notIn(DASHBOARD_COUNTS, ['odata:SD_F2370_INQY_WL_SRV', 'odata:SD_F1873_SO_WL_SRV']),
    'rfc:BAPI_TRANSACTION_COMMIT', 'rfc:BAPI_TRANSACTION_ROLLBACK', 'table:VBAK'
  ]
};

/** Unregistered services whose reach must fall inside another service's entry. */
const COVERED_BY = {
  // Sign-in reads the user's creatable PM notification types through MaintenanceNotificationAdapter.
  AuthService: 'MaintenanceNotificationService'
};

const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (f) => strip(fs.readFileSync(f, 'utf8'));

function reachableFiles(start) {
  const seen = new Set();
  const todo = [start];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, rel] of read(file).matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const base = path.resolve(path.dirname(file), rel);
      const hit = [base, `${base}.js`, path.join(base, 'index.js')]
        .find((c) => c.endsWith('.js') && fs.existsSync(c) && fs.statSync(c).isFile());
      if (hit && hit.startsWith(SRV) && !SHARED.test(hit)) todo.push(hit);
    }
  }
  return [...seen];
}

const findODataServiceByPath = (p) => Object.values(ODATA_SERVICES).find((s) => p.toLowerCase().startsWith(s.basePath.toLowerCase()));
const odataKey = (def) => Object.keys(ODATA_SERVICES).find((k) => ODATA_SERVICES[k] === def);

function sapUsage(files) {
  const used = new Set();
  for (const file of files.filter((f) => f.startsWith(ADAPTERS))) {
    const text = read(file);
    for (const [, p] of text.matchAll(/(\/sap\/opu\/odata\/sap\/[A-Za-z0-9_]+(?:;v=\d+)?)/g)) {
      const def = findODataServiceByPath(p);
      used.add(`odata:${def ? odataKey(def) : `UNREGISTERED ${p}`}`);
    }
    for (const [, fn] of text.matchAll(/\bcall\(\s*['"]([A-Z][A-Z0-9_/]+)['"]/g)) used.add(`rfc:${fn}`);
    for (const [, t] of text.matchAll(/(?:readTable\(|QUERY_TABLE:)\s*['"]([A-Z][A-Z0-9_/]+)['"]/g)) used.add(`table:${t}`);
  }
  return used;
}

function entitlementKeys(e) {
  return new Set([
    ...[...(e.readOData || []), ...(e.writeOData || []), ...(e.optionalOData || [])].map((k) => `odata:${k}`),
    ...e.rfcFunctions.map((k) => `rfc:${k}`),
    ...e.tables.map((k) => `table:${k}`)
  ]);
}

describe('SAP service registry contract (registry == adapter usage)', () => {
  let usageByService;

  beforeAll(async () => {
    const csn = await cds.load('*', { cwd: ROOT });
    usageByService = {};
    for (const [name, def] of Object.entries(csn.definitions)) {
      if (def.kind !== 'service' || def['@cds.external'] || !def.$location?.file.startsWith('srv/')) continue;
      const impl = path.join(ROOT, def.$location.file.replace(/\.cds$/, '.js'));
      if (fs.existsSync(impl)) usageByService[name.split('.').pop()] = sapUsage(reachableFiles(impl));
    }
  });

  test('the extraction finds services and SAP usage (guards against a silent no-op)', () => {
    expect(Object.keys(usageByService)).toEqual(expect.arrayContaining(['PurchaseOrderService', 'MaintenanceOrderService']));
    expect(usageByService.MaintenanceOrderService).toContain('rfc:BAPI_ALM_ORDER_MAINTAIN');
  });

  test('every SAP service, RFC function and table an adapter uses is in its CAP service entitlement', () => {
    const drift = {};
    for (const [service, used] of Object.entries(usageByService)) {
      if (!used.size || COVERED_BY[service]) continue;
      const entry = CAP_SERVICE_ENTITLEMENTS[service];
      const allowed = entry ? entitlementKeys(entry) : new Set();
      const known = new Set(KNOWN_UNREACHED[service] || []);
      const missing = [...used].filter((k) => !allowed.has(k) && !known.has(k)).sort();
      if (missing.length) drift[service] = entry ? missing : ['NOT REGISTERED', ...missing];
    }
    expect(drift).toEqual({});
  });

  test('services covered by another entry stay inside it', () => {
    for (const [service, owner] of Object.entries(COVERED_BY)) {
      const allowed = entitlementKeys(CAP_SERVICE_ENTITLEMENTS[owner]);
      expect({ [service]: [...usageByService[service]].filter((k) => !allowed.has(k)) }).toEqual({ [service]: [] });
    }
  });

  test('KNOWN_UNREACHED entries are still reported by the extraction and not already registered', () => {
    for (const [service, keys] of Object.entries(KNOWN_UNREACHED)) {
      const allowed = entitlementKeys(CAP_SERVICE_ENTITLEMENTS[service]);
      const stale = keys.filter((k) => !usageByService[service].has(k) || allowed.has(k));
      expect({ [service]: stale }).toEqual({ [service]: [] });
    }
  });
});
