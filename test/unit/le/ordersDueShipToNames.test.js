'use strict';

const fs = require('fs');
const path = require('path');
const { OutboundDeliveryAdapter, makeMockClient } = require('./outboundDeliveryAdapterHelper');

describe('Unit: ship-to names of the orders due for delivery', () => {
  let client;
  let adapter;
  const answer = (results) => ({ status: 200, data: { d: { results } } });

  beforeEach(() => {
    client = makeMockClient();
    adapter = new OutboundDeliveryAdapter({ client });
  });

  test('reads each customer once and sets its name; an unknown customer gets an empty name', async () => {
    client.get.mockResolvedValue(answer([{ Customer: '10082', CustomerName: 'Customer A' }]));
    const rows = await adapter.addShipToNames([{ ShipToParty: '10082' }, { ShipToParty: '10082' }, { ShipToParty: "1'2" }, { ShipToParty: '' }]);
    expect(rows.map((r) => r.ShipToPartyName)).toEqual(['Customer A', 'Customer A', '', '']);
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get.mock.calls[0][0]).toBe(
      "/sap/opu/odata/sap/LE_SHP_QC_DLVREF_SRV/I_Customer_VH?$select=Customer,CustomerName&$filter=Customer eq '10082' or Customer eq '1''2'"
    );
  });

  test('more than 50 customers are read in several requests', async () => {
    client.get.mockImplementation(async (url) => answer([...url.matchAll(/eq '(\d+)'/g)].map((m) => ({ Customer: m[1], CustomerName: `N${m[1]}` }))));
    const rows = await adapter.addShipToNames(Array.from({ length: 51 }, (_, i) => ({ ShipToParty: String(i) })));
    expect(client.get).toHaveBeenCalledTimes(2);
    expect(rows[50].ShipToPartyName).toBe('N50');
  });

  test('a failed name read keeps the rows with their numbers', async () => {
    client.get.mockRejectedValue(new Error('SAP not reachable'));
    await expect(adapter.addShipToNames([{ ShipToParty: '10082' }])).resolves.toEqual([{ ShipToParty: '10082', ShipToPartyName: '' }]);
  });

  test('no rows: SAP is not asked', async () => {
    await expect(adapter.addShipToNames([])).resolves.toEqual([]);
    expect(client.get).not.toHaveBeenCalled();
  });

  test('without a plant the empty table asks for a plant instead of reporting that SAP has no orders', () => {
    const view = fs.readFileSync(path.join(__dirname, '../../../app/fiori-app/webapp/modules/le/outbound-delivery/view/OrdersDueForDelivery.view.xml'), 'utf8');
    expect(view).toContain('noDataText="{= ${ordersDueView>/plant} ? ${i18n>ordersDueNoDataText} : ${i18n>ordersDuePlantRequired} }"');
  });
});
