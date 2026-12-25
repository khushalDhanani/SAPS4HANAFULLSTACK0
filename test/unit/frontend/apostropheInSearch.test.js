'use strict';

/**
 * Scan finding U1 (2026-12-25): OData ends a text at an apostrophe, so O'Brien must be sent as O''Brien. Each search is
 * run against the real UI5 module with only the transport doubled.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { realODataText } = require('../helpers/realBlockSubmit');

const WEBAPP = path.resolve(__dirname, '../../../app/fiori-app/webapp');
const CREATE_NOTIFICATION = 'modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js';

/** Runs a UI5 module and gives it the doubles by the last part of the dependency name. */
function load(file, doubles = {}, globals = {}) {
  let result;
  vm.runInNewContext(fs.readFileSync(path.join(WEBAPP, file), 'utf8'), {
    console, setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}, ...globals,
    sap: { ui: { define: (deps, factory) => { result = factory(...deps.map((d) => ({ ODataText: realODataText(), ...doubles })[d.split('/').pop()] || {})); } } }
  });
  return result;
}

const sent = (get) => get.mock.calls.map(([url]) => decodeURIComponent(url));
const answering = () => ({ get: jest.fn().mockResolvedValue({ value: [] }) });

test('customer return: customer, material and reference document search', async () => {
  const ODataClient = answering();
  const service = load('modules/sd/customer-return/service/CustomerReturnService.js', { ODataClient });
  await service.getCustomers(" O'Brien ", 5);
  await service.getMaterials("5' pipe", 5);
  await service.getReferenceDocuments("O'Brien", 5);
  expect(sent(ODataClient.get)).toEqual([
    expect.stringMatching(/getCustomers\(search='O''Brien',top=5\)$/),
    expect.stringMatching(/getMaterials\(search='5'' pipe',top=5\)$/),
    expect.stringMatching(/getReferenceDocuments\(search='O''Brien',top=5\)$/)
  ]);
});

test.each([
  ['modules/sd/sales-order/service/SalesOrderService.js', 'resolveMaterial'],
  ['modules/sd/sales-inquiry/service/SalesInquiryService.js', 'resolveMaterial']
])('%s: material lookup by name', async (file) => {
  const ODataClient = answering();
  const service = load(file, { ODataClient });
  const lookup = Object.values(service).find((fn) => /MaterialName eq/.test(String(fn)));
  await lookup.call(service, "5' pipe");
  expect(sent(ODataClient.get)[0]).toContain("Material eq '5'' pipe' or MaterialName eq '5'' pipe' or contains(MaterialName,'5'' pipe')");
});

test('shared list reader without a model', async () => {
  const client = load('service/ODataClient.js');
  client.get = jest.fn().mockResolvedValue({ value: [] });
  await client.readEntitySet('/svc', null, '/Customers', [{ sPath: 'Name', oValue1: "O'Brien" }]);
  expect(sent(client.get)[0]).toContain("Name eq 'O''Brien'");
});

test('create notification: every search and lookup', async () => {
  const ODataClient = answering();
  const PmListState = load('modules/pm/PmListState.js');
  const controller = load(CREATE_NOTIFICATION, { ODataClient, PmListState, BaseController: { extend: (_name, members) => members } });
  const model = { getProperty: (p) => (p === '/form/plant' ? "1'2" : []), setProperty: () => {} };
  const self = { ...controller, getView: () => ({ getModel: () => model }), getText: (k) => k };
  self._loadEquipmentVh("O'Brien");
  expect(sent(ODataClient.get)[0]).toMatch(/searchEquipment\(query='O''Brien',plant='1''2'\)$/);
  // The other five calls sit inside event handlers; none may build a quoted value by hand.
  expect(fs.readFileSync(path.join(WEBAPP, CREATE_NOTIFICATION), 'utf8')).not.toMatch(/='" \+ encodeURIComponent\(/);
});

test('orders due and quarantine labels: a plant pattern is never pre-filled, and the server decides on typed plants', async () => {
  const ODataClient = { get: jest.fn().mockResolvedValue({ plants: ['11*', '1100..1199', '2100'], unrestricted: false }) };
  const orders = load('modules/le/outbound-delivery/service/OutboundDeliveryService.js', { ODataClient });
  await expect(orders.getPlantContext()).resolves.toEqual({ plants: ['2100'], unrestricted: false, patterns: true });
  const labels = load('modules/wm/quarantine-label/service/QuarantineLabelService.js', { ODataClient });
  expect((await labels.getPlantContext()).plants).toEqual(['2100']);
});

test.each([
  ['sales order', 'modules/sd/sales-order/service/SalesOrderService.js', (s) => s.getSalesOrder("5'1"), "SalesOrders('5''1')"],
  ['sales order customer', 'modules/sd/sales-order/service/SalesOrderService.js', (s) => s.getCustomerDefaults("O'B", "1'0", "2'0", "3'0"), "(Customer='O''B',SalesOrganization='1''0',DistributionChannel='2''0',Division='3''0')"],
  ['inquiry', 'modules/sd/sales-inquiry/service/SalesInquiryService.js', (s) => s.getSalesInquiry("1'2"), "SalesInquiries('1''2')"],
  ['inquiry customer', 'modules/sd/sales-inquiry/service/SalesInquiryService.js', (s) => s.getCustomerDefaults("O'B"), "(Customer='O''B')"],
  ['delivery status', 'modules/le/outbound-delivery/service/OutboundDeliveryService.js', (s) => s.getDeliveryStatus("8'1"), "DeliveryDocument='8''1'"],
  ['billing types', 'modules/le/outbound-delivery/service/OutboundDeliveryService.js', (s) => s.getBillingDocumentTypes("8'1"), "DeliveryDocument='8''1'"],
  ['delivery without reference', 'modules/le/outbound-delivery/service/OutboundDeliveryService.js', (s) => s.getDeliveryWithoutRef("8'1"), "OutboundDelivery='8''1'"],
  ['supplier', 'modules/mm/purchase-order/service/PurchaseOrderService.js', (s) => s.getSupplierDefaults("O'B", "1'0", "2'0"), "(Supplier='O''B',CompanyCode='1''0',PurchasingOrganization='2''0')"]
])('code field with an apostrophe: %s', async (_name, file, call, expected) => {
  const ODataClient = answering();
  await Promise.resolve(call(load(file, { ODataClient }))).catch(() => {}); // an empty answer may be refused afterwards
  expect(sent(ODataClient.get)[0]).toContain(expected);
});

test('log filters: instance and user', () => {
  const logic = load('modules/admin/sap-logs/util/SapLogsLogic.js');
  const state = { fromUtc: 'a', toUtc: 'b', instance: "s'1", userFilter: "o'b" };
  expect(decodeURIComponent(logic.buildSystemLogUrl(state))).toContain("instance='s''1'");
  expect(decodeURIComponent(logic.buildSecurityAuditLogUrl(state))).toContain("user='O''B'");
});

test('no module puts a value between quotes without doubling its apostrophes', () => {
  const files = fs.readdirSync(WEBAPP, { recursive: true }).filter((f) => f.endsWith('.js') && !f.includes('thirdparty'));
  const found = files.flatMap((f) => fs.readFileSync(path.join(WEBAPP, f), 'utf8').split('\n')
    .filter((line) => /'" \+ (encodeURIComponent\(|sEncoded)/.test(line) && !/replace\(\/'\/g, "''"\)/.test(line)).map((line) => `${f}: ${line.trim()}`));
  expect(files.length).toBeGreaterThan(100);
  expect(found).toEqual([]);
});
