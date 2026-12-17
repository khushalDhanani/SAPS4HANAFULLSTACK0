'use strict';

const path = require('path');
const cds = require('@sap/cds');
const express = require('express');

describe('Supplier Drawing Plant-Scope & Review', () => {
  let service;
  let mockDrawingRow;

  afterAll(() => cds.db.disconnect());

  beforeAll(async () => {
    const db = await cds.connect.to('db');
    db.model = cds.compile.for.nodejs(await cds.load(path.resolve(__dirname, '../../../db')));

    jest.doMock('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter', () => {
      return class MockMaintenanceOrderAdapter {
        async getDetail(orderId) {
          return {
            maintenanceOrder: orderId,
            maintenancePlanningPlant: '1120',
            maintenancePlant: '1120'
          };
        }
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
