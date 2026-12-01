'use strict';

const HandlingUnitAdapter = require('../../../srv/integration/s4hana/wm/HandlingUnitAdapter');

// Shapes as returned live by the three V2 services (HU 1000000000, client 220, 2026-10-06).
const listRow = {
  HandlingUnitExternalID: '1000000000', Warehouse: '', HandlingUnitIDChar32: '005056B40AF61FE08DD83C72B2D7F7F0',
  HandlingUnitOrigin: 'ERP', PackagingMaterial: '2000000042', PackagingMaterialName: 'Pallet', Plant: '1010',
  StorageLocation: '', StorageBin: '0000000007', GrossWeight: '209.200', NetWeight: '200.000', WeightUnit: 'KG',
  GrossVolume: '0.000', VolumeUnit: '', HandlingUnitProcessStatus: '', CreatedByUser: 'SAP_USER_01', CreationDateTime: '/Date(1747886400000)/'
};
const detailHeader = {
  HandlingUnitExternalID: '1000000000', Warehouse: '', PackagingMaterial: '2000000042', Plant: '1010',
  GrossWeight: '209.200', NetWeight: '200.000', HandlingUnitTareWeight: '9.200', WeightUnit: 'KG',
  HandlingUnitPackingObjectKey: '000002000000', CreatedByUser: 'SAP_USER_01', CreationDateTime: '/Date(1747886400000)/'
};
const detailItem = {
  HandlingUnitItem: '000001', Material: '000000000004000000002', MaterialName: 'HEEP', Plant: '1130',
  StorageLocation: 'FG01', Batch: 'HE1P250001', HandlingUnitQuantity: '200.000', HandlingUnitQuantityUnit: 'KG',
  HandlingUnitReferenceDocument: '', HandlingUnitGoodsReceiptDate: null
};
const hierRows = [
  { Node: '0000000007', ParentNode: '', HierarchyLevel: 0, HandlingUnitOrProductName: '1000000000', PackagingMaterial: '2000000042', HandlingUnitQuantity: '0.000', HandlingUnitQuantityUnit: '' },
  { Node: '0000000007000001', ParentNode: '0000000007', HierarchyLevel: 1, HandlingUnitOrProductName: '000000004000000002', Product: '000000000004000000002', HandlingUnitQuantity: '200.000', HandlingUnitQuantityUnit: 'KG' }
];

/** Fake S4HttpClient.get: routes by path, records the decoded query. */
function adapter(routes) {
  const calls = [];
  const client = {
    get: async (path, { query } = {}) => {
      calls.push({ path, query: query ? decodeURIComponent(query) : '' });
      for (const [match, d] of routes) if (path.includes(match)) return { data: { d } };
      return { data: { d: {} } };
    }
  };
  return { a: new HandlingUnitAdapter({ client }), calls };
}

module.exports = { HandlingUnitAdapter, listRow, detailHeader, detailItem, hierRows, adapter };
