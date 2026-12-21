'use strict';

/**
 * "Today" is the business day in the local time zone, not the UTC day. Runs in a child process at 01:30 IST on
 * 1 January 2027 (still 31 December in UTC), so the result does not depend on the machine's time zone. No SAP call.
 */

const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');

const SCRIPT = `
const RealDate = Date;
const NOW = RealDate.parse('2026-12-31T20:00:00Z');
global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
const root = process.argv[1];
const srv = (p) => require(root + '/srv/' + p);
const ui = (p) => {
  let mod;
  global.sap = { ui: { define: (deps, factory) => { mod = factory(...deps.map((d) => (d.endsWith('JSONModel') ? class { constructor(x) { this.d = x; } getData() { return this.d; } } : {}))); } } };
  const exported = require(root + '/app/fiori-app/webapp/modules/' + p);
  return mod || exported;
};
(async () => {
  const out = {};
  out.salesDocBapi = srv('integration/s4hana/sd/salesDocBapi').todaySap();
  const Billing = srv('integration/s4hana/le/outbound-delivery/OutboundDeliveryBilling');
  const urls = [];
  const client = { post: async (url) => { urls.push(url); return { data: { d: { results: [{ BillingDocument: '1' }] } } }; } };
  await new Billing({ client }).createBillingDocument({ deliveryDocument: '80000001', billingDocumentType: 'F2' });
  out.billing = /[?&]BillingDocumentDate='(\\d+)'/.exec(decodeURIComponent(urls[0]))[1];
  const resolver = { resolve: async () => ({}) };
  out.inquiry = (await srv('integration/s4hana/sd/sales-inquiry/salesInquiryMasterData').getSalesInquiryDefaults.call({ resolver })).SalesInquiryDate;
  out.order = (await srv('integration/s4hana/sd/sales-inquiry/salesOrderReader').getSalesOrderDefaults({ resolver })).SalesOrderDate;
  const po = srv('mm/purchase-order/mapping/purchaseOrder.mapper').normalizePurchaseOrderData({
    header: { PurchaseOrderType: 'ZDOM' }, items: [{ OrderQuantity: 1, UnitOfMeasure: 'KG', Material: 'M', Plant: '1120' }]
  }, { user: 'U' });
  out.purchaseOrder = po.header.DocumentDate;
  const DmsDocumentAdapter = srv('integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
  out.drawing = DmsDocumentAdapter.prototype._generateCollisionFreeDocNumber().split('-')[1];
  const { DeliveryNoRefAdapter } = srv('integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter');
  let delivery;
  const noRef = new DeliveryNoRefAdapter({ rfc: {}, client: { post: async (_url, o) => { delivery = o.data; return { data: { d: { OutboundDelivery: '1' } } }; } } });
  noRef.resolver = resolver;
  await noRef.createDeliveryWithoutRef({ shippingPoint: '1', shipToParty: '1', plant: '1120', storageLocation: 'FG01', items: [{ material: 'M', quantity: 1, uom: 'KG' }] });
  out.goodsIssueTomorrow = new RealDate(Number(/\\d+/.exec(delivery.PlannedGoodsIssueDate)[0])).toISOString();
  const { isUserValidityActive } = srv('authorization/userRoleSync');
  out.expiredYesterday = isUserValidityActive('20260101', '20261231');
  out.startsToday = isUserValidityActive('20270101', '99991231');
  const { _extractMatchingAgrMetadata } = srv('authorization/userRoleSync');
  const role = _extractMatchingAgrMetadata([{ name: 'Z_A', validFrom: '20270101', validTo: '20270101' }], { Z_A: ['Viewer'] }, 'Viewer');
  out.roleValidity = [role.validFrom, role.validTo];
  const { calculatePasswordStatus } = srv('integration/s4hana/admin/UserPasswordExpiryUtil');
  const pwd = { BNAME: 'U', USTYP: 'A', PWDCHGDATE: '20261231' };
  const days = (referenceDate) => calculatePasswordStatus(pwd, { expirationDays: 90, warningDays: 14, referenceDate }).pwdDaysRemaining;
  out.passwordDays = [days(), days(new Date()), days('20270101')];
  out.uiOrder = JSON.stringify(ui('sd/sales-order/model/SalesOrderModel.js').createInitialModel('U').getData()).match(/20\\d\\d-\\d\\d-\\d\\d/g);
  out.uiInquiry = JSON.stringify(ui('sd/sales-inquiry/model/SalesInquiryModel.js').createInitialModel('U').getData()).match(/20\\d\\d-\\d\\d-\\d\\d/g);
  process.stdout.write('RESULT' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
`;

test('at 01:30 IST documents, screens and account validity use the new day', () => {
  const stdout = execFileSync(process.execPath, ['-e', SCRIPT, ROOT], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, TZ: 'Asia/Kolkata' }
  });
  const { uiOrder, uiInquiry, ...out } = JSON.parse(stdout.split('RESULT')[1]);
  expect(out).toEqual({
    salesDocBapi: '20270101',
    billing: '20270101',
    inquiry: '2027-01-01',
    order: '2027-01-01',
    purchaseOrder: '2027-01-01',
    drawing: '20270101',
    goodsIssueTomorrow: '2027-01-02T00:00:00.000Z',
    expiredYesterday: false,
    startsToday: true,
    roleValidity: ['2026-12-31T18:30:00.000Z', '2027-01-01T18:29:59.999Z'],
    passwordDays: [89, 89, 89]
  });
  expect(new Set([...uiOrder, ...uiInquiry])).toEqual(new Set(['2027-01-01']));
});

test('no code takes the calendar day of "now" from toISOString()', () => {
  const fs = require('node:fs');
  const files = ['srv', 'app/fiori-app/webapp'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter((f) => f.endsWith('.js') && !/(^|\/)(thirdparty|resources|node_modules|dist)\//.test(f)).map((f) => path.join(dir, f)));
  expect(files.length).toBeGreaterThan(100);
  const bad = files.filter((f) => /new Date\(\)\.toISOString\(\)\.(slice\(0, ?10\)|split\(["']T["']\))/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  expect(bad).toEqual([]);
});
