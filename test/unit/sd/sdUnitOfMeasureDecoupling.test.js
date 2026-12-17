'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SalesInquiryAdapter } = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('SD UnitOfMeasureVH decoupling from MM PO services', () => {
  test('SalesInquiryAdapter.getUnitsOfMeasure queries SD_F2370_INQY_WL_SRV / SD_F1873_SO_WL_SRV SAP__UnitsOfMeasure only', async () => {
    const adapter = new SalesInquiryAdapter({ client: { destinationName: 'S4' } });
    const soRun = jest.fn(async () => [
      { UnitCode: 'EA', ExternalCode: 'PC', ISOCode: 'PCE', Text: 'Piece' },
      { UnitCode: 'KGM', ExternalCode: 'KG', ISOCode: 'KGM', Text: 'Kilogram' }
    ]);
    const wlRun = jest.fn(async () => [
      { UnitCode: 'EA', ExternalCode: 'PC', ISOCode: 'PCE', Text: 'Piece' }
    ]);
    adapter.s4hanaSO = { run: soRun };
    adapter.s4hanaWL = { run: wlRun };
    adapter.s4hanaFS = {};

    const soUnits = await adapter.getUnitsOfMeasure({}, { preferSo: true });
    expect(soRun).toHaveBeenCalledTimes(1);
    expect(wlRun).not.toHaveBeenCalled();
    expect(soUnits).toEqual([
      { UnitOfMeasure: 'PC', UnitOfMeasure_Text: 'Piece', ISOCode: 'PCE' },
      { UnitOfMeasure: 'KG', UnitOfMeasure_Text: 'Kilogram', ISOCode: 'KGM' }
    ]);

    const wlUnits = await adapter.getUnitsOfMeasure({}, { preferSo: false });
    expect(wlRun).toHaveBeenCalledTimes(1);
    expect(wlUnits).toEqual([
      { UnitOfMeasure: 'PC', UnitOfMeasure_Text: 'Piece', ISOCode: 'PCE' }
    ]);
  });

  test('SD CDS and valueHelp configs no longer reference C_PURCHASEORDER_FS_SRV', () => {
    const root = path.resolve(__dirname, '../../..');
    for (const rel of [
      'srv/sd/sales-order/service.cds',
      'srv/sd/sales-inquiry/service.cds',
      'srv/sd/sales-order/handlers/valueHelp.config.js',
      'srv/sd/sales-inquiry/handlers/valueHelp.config.js'
    ]) {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(text).not.toContain('C_PURCHASEORDER_FS_SRV');
      expect(text).not.toContain('readFsData');
    }
  });
});
