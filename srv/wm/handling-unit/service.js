const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../common/visibleError');
const HandlingUnitAdapter = require('../../integration/s4hana/wm/HandlingUnitAdapter');
const { plantScope } = require('../../auth/scope');
const { isPattern } = require('../../auth/roleScope');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { withOptionalIdempotency } = require('../../common/transactionAttempt');
const LOG = require('../../common/logger')('handling-unit-service');

/** Thin CAP binding; validation, the SAP reads and the BAPI writes live in HandlingUnitAdapter. */
module.exports = class HandlingUnitService extends cds.ApplicationService {
  async init() {
    const adapter = new HandlingUnitAdapter();
    // Plant authorization (server-side; never from the browser) — see srv/auth/scope.js.
    const scope = (req) => plantScope(req.user);
    // A list or count without a plant filters SAP by plant code, so a limit such as '11*' becomes the plants SAP lists under it.
    const plantCodes = async (req) => {
      const allowedPlants = scope(req);
      if (!allowedPlants || !allowedPlants.some(isPattern)) return allowedPlants;
      const { Items } = await adapter.valueHelp({ kind: 'plant', allowedPlants });
      return Items.map((item) => String(item.key).trim().toUpperCase());
    };
    const run = (fn) => async (req) => {
      try {
        return await fn(req.data || {}, req);
      } catch (err) {
        throwIfTextMustShow(err);
        return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'SAP S/4HANA request failed' });
      }
    };
    this.on('list', run(async (data, req) => adapter.list({ ...data, allowedPlants: await plantCodes(req) })));
    this.on('detail', run((data, req) => adapter.detail({ ...data, allowedPlants: scope(req) })));
    this.on('hierarchy', run((data, req) => adapter.hierarchy({ ...data, allowedPlants: scope(req) })));
    this.on('valueHelp', run((data, req) => adapter.valueHelp({ ...data, allowedPlants: scope(req) })));
    this.on('statusKpis', run(async (data, req) => adapter.statusKpis({ allowedPlants: await plantCodes(req) })));
    this.on('serials', run((data, req) => adapter.serials({ ...data, allowedPlants: scope(req) })));
    this.on('labels', run((data, req) => adapter.labels({ ...data, allowedPlants: scope(req) })));
    // Write actions keep their role guards; plant scope is applied additively (403 for an HU/plant outside scope).
    this.on('create', run((data, req) => withOptionalIdempotency(req, {
      flow: 'WM_HU_CREATE',
      userId: req.user?.id,
      payload: data,
      log: LOG,
      run: () => adapter.create({ ...data, allowedPlants: scope(req) }),
      extractDocumentNumber: (result) => result?.HandlingUnitExternalID,
      formatReplay: (number) => ({ HandlingUnitExternalID: number, Deleted: false, Items: [] })
    })));
    this.on('pack', run((data, req) => adapter.pack({ ...data, allowedPlants: scope(req) })));
    this.on('unpack', run((data, req) => adapter.unpack({ ...data, allowedPlants: scope(req) })));
    this.on('remove', run((data, req) => adapter.remove({ ...data, allowedPlants: scope(req) })));
    return super.init();
  }
};
