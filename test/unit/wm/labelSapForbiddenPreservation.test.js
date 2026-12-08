'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MibLabelAdapter } = require('../../../srv/integration/s4hana/wm/MibLabelAdapter');
const QuarantineLabelAdapterModule = require('../../../srv/integration/s4hana/wm/QuarantineLabelAdapter');
const QuarantineLabelAdapter = QuarantineLabelAdapterModule.QuarantineLabelAdapter || QuarantineLabelAdapterModule;

function loadCreatePurchaseOrderMessages() {
  const file = path.resolve(__dirname, '../../../app/fiori-app/webapp/modules/mm/purchase-order/controller/CreatePurchaseOrderMessages.js');
  let exported;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    sap: {
      ui: {
        define: (_deps, factory) => {
          exported = factory();
        }
      }
    },
    JSON
  });
  return exported.createCreatePurchaseOrderMessages({});
}

describe('WM SAP_FORBIDDEN preservation & UI 403 SAP_FORBIDDEN vs CAP RBAC distinction', () => {
  test('MibLabelAdapter and QuarantineLabelAdapter preserve HTTP 403 SAP_FORBIDDEN instead of overwriting to 503', async () => {
    const deniedRfc = {
      readTable: jest.fn(async () => {
        const err = new Error('Your SAP user is not authorized to read SAP table TFDIR (RFC_READ_TABLE: NOT_AUTHORIZED).');
        err.status = 403;
        err.code = 'SAP_FORBIDDEN';
        err.sapOrigin = true;
        throw err;
      }),
      call: jest.fn(async () => {
        const err = new Error('RFC_NO_AUTHORITY for RFC_GET_FUNCTION_INTERFACE');
        err.key = 'RFC_NO_AUTHORITY';
        throw err;
      })
    };

    const mib = new MibLabelAdapter(deniedRfc);
    await expect(mib.assertAvailable()).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN', sapOrigin: true });

    const quar = new QuarantineLabelAdapter(deniedRfc);
    await expect(quar.assertAvailable()).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN', sapOrigin: true });
    await expect(quar.assertAcceptsForm('ZFORM')).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN', sapOrigin: true });
  });

  test('non-authorization TFDIR transport failures still answer 503', async () => {
    const downRfc = {
      readTable: jest.fn(async () => { throw new Error('Connection reset'); })
    };
    await expect(new MibLabelAdapter(downRfc).assertAvailable()).rejects.toMatchObject({ status: 503 });
    await expect(new QuarantineLabelAdapter(downRfc).assertAvailable()).rejects.toMatchObject({ status: 503 });
  });

  test('CreatePurchaseOrderMessages distinguishes SAP_FORBIDDEN from CAP RBAC 403', () => {
    const proto = loadCreatePurchaseOrderMessages();
    const ctx = {
      ...proto,
      getText: (_key, _args, fallback) => fallback
    };

    const sapCfg = ctx._getErrorMessageConfig({
      status: 403,
      code: 'SAP_FORBIDDEN',
      message: "S/4HANA POST failed: No authorization to access Service 'ZMM_PUR_PO_MAINT_V2_SRV_0001'"
    });
    expect(sapCfg.title).toBe('Authorization Denied in SAP S/4HANA');
    expect(sapCfg.message).toContain('ZMM_PUR_PO_MAINT_V2_SRV_0001');

    const capCfg = ctx._getErrorMessageConfig({
      status: 403,
      message: 'Forbidden'
    });
    expect(capCfg.title).toBe('Authorization Denied');
  });
});
