'use strict';

const path = require('path');
const cds = require('@sap/cds');
const express = require('express');

describe('Supplier Drawing Plant-Scope & Review', () => {
  let service;
  let mockDrawingRow;
  let readPlants;
  const getDetail = jest.fn();

  afterAll(() => cds.db.disconnect());

  beforeAll(async () => {
    const db = await cds.connect.to('db');
    db.model = cds.compile.for.nodejs(await cds.load(path.resolve(__dirname, '../../../db')));

    jest.doMock('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter', () => {
      return class MockMaintenanceOrderAdapter {
        getDetail(orderId) { return getDetail(orderId); }
        readPlants(orders) { return readPlants(orders); }
      };
    });
    jest.doMock('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter', () => {
      return class MockDmsDocumentAdapter {};
    });

    const serviceCds = path.resolve(__dirname, '../../../srv/pm/maintenance-order/service.cds');
    const serviceJs = path.resolve(__dirname, '../../../srv/pm/maintenance-order/service.js');
    const csn = await cds.load([path.resolve(__dirname, '../../../db'), serviceCds]);
    const app = express();
    const services = await cds.serve('MaintenanceOrderService').from(csn).with(serviceJs).in(app);
    service = Array.isArray(services) ? services[0] : services;

    mockDrawingRow = {
      ID: '11111111-1111-4111-8111-111111111111',
      maintenanceOrder: '4000056006',
      equipment: '10000001',
      tagNumber: 'TAG-101',
      documentNumber: 'DOC-101',
      revision: 'A',
      description: 'Pump Drawing',
      supplier: 'Acme',
      fileName: 'pump.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'PDF',
      fileSize: 12,
      contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
      status: 'PENDING',
      uploadedBy: 'khushal',
      uploadedAt: new Date().toISOString()
    };
    await INSERT.into('saps4hana.pm.SupplierDrawing').entries(mockDrawingRow);
  });

  afterAll(() => {
    jest.dontMock('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
    jest.dontMock('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
  });

  beforeEach(() => {
    getDetail.mockReset().mockImplementation(async (orderId) => ({ maintenanceOrder: orderId, maintenancePlanningPlant: '1120', maintenancePlant: '1120' }));
  });

  describe.each(['listDrawings', 'getDrawingAuditLog'])('%s without an order', (action) => {
    const user = new cds.User({ id: 'reader', roles: ['MaintenanceUser'], attr: { Plant: ['1120'] } });
    const order = (maintenanceOrder, plant) => ({ maintenanceOrder, maintenancePlanningPlant: plant, maintenancePlant: plant });
    const shown = async () => (await service.tx({ user }).send(action, {})).map((r) => r.maintenanceOrder).sort();

    beforeAll(async () => {
      for (const maintenanceOrder of ['5000001', '000005000002', '5000003', '5000004', '5000005']) {
        const more = { maintenanceOrder, documentNumber: `D-${maintenanceOrder}` };
        if (action === 'listDrawings') await INSERT.into('saps4hana.pm.SupplierDrawing').entries({ ...mockDrawingRow, ID: cds.utils.uuid(), ...more });
        else await INSERT.into('saps4hana.pm.SupplierDrawingAudit').entries({ ID: cds.utils.uuid(), drawingId: mockDrawingRow.ID, action: 'UPLOADED', tagNumber: 'T', revision: 'A', actor: 'x', createdAt: new Date().toISOString(), ...more });
      }
    });

    test('shows the user\'s plants only: not another plant, an unknown order or one without a plant', async () => {
      readPlants = jest.fn(async () => ({ rows: [order('5000001', '1120'), order('5000002', '1120'), order('5000003', '1130'), order('5000004', '')], refused: [] }));
      expect(await shown()).toEqual(['000005000002', '5000001']);
      expect(readPlants).toHaveBeenCalledTimes(1);
      expect(readPlants.mock.calls[0][0]).toContain('5000002'); // stored with leading zeros
      expect(getDetail).not.toHaveBeenCalled();
    });

    test('a refused group is read order by order, so one refusal does not hide the others', async () => {
      readPlants = jest.fn(async () => ({ rows: [], refused: ['5000001', '5000003'] }));
      getDetail.mockImplementation(async (id) => { if (id === '5000003') throw Object.assign(new Error('no'), { status: 403 }); return order(id, '1120'); });
      expect(await shown()).toEqual(['5000001']);
    });

    test.each([[401, 401], [404, 503], [500, 503]])('SAP answers %s: the list fails with %s', async (status, expected) => {
      readPlants = jest.fn(async () => { throw Object.assign(new Error('x'), { status }); });
      const err = await shown().catch((e) => e);
      expect(Number(err.status || err.code)).toBe(expected);
    });
  });

  test('the uploader may approve their own drawing (owner decision 2026-12-15), but not one of another plant', async () => {
    const review = (plant) => service.tx({ user: new cds.User({ id: 'khushal', roles: ['MaintenanceUser'], attr: { Plant: [plant] } }) })
      .send('reviewDrawing', { drawingId: mockDrawingRow.ID, decision: 'APPROVED', comment: 'Own drawing' });
    await expect(review('1130')).rejects.toMatchObject({ status: 403 });
    await expect(review('1120')).resolves.toMatchObject({ status: 'APPROVED', uploadedBy: 'khushal', reviewedBy: 'khushal' });
  });

  test('blocks listDrawings and getDrawingContent for an out-of-scope plant', async () => {
    const otherPlantUser = new cds.User({ id: 'other-user', roles: ['MaintenanceUser'], attr: { Plant: ['1130'] } });

    await expect(
      service.tx({ user: otherPlantUser }).send('listDrawings', {
        maintenanceOrder: '4000056006'
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      service.tx({ user: otherPlantUser }).send('getDrawingContent', {
        drawingId: mockDrawingRow.ID,
        mode: 'PREVIEW'
      })
    ).rejects.toMatchObject({ status: 403 });
  });
});
