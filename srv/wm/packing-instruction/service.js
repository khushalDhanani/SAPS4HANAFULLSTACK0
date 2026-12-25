const cds = require('@sap/cds');
const PackingInstructionAdapter = require('../../integration/s4hana/wm/PackingInstructionAdapter');
const { throwIfTextMustShow } = require('../../common/visibleError');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { withOptionalIdempotency } = require('../../common/transactionAttempt');
const LOG = require('../../common/logger')('packing-instruction-service');

/** Thin CAP binding; validation and the SAP calls live in PackingInstructionAdapter. */
module.exports = class PackingInstructionService extends cds.ApplicationService {
  async init() {
    const adapter = new PackingInstructionAdapter();
    /** The attempt keeps only the number; the screen opens the document by its id, so read that from SAP. */
    const alreadyCreated = async (number, externalName) => {
      try {
        const { Items } = await adapter.list({ externalName });
        const found = Items.find((item) => String(item.PackingInstructionNumber) === number);
        if (found) return await adapter.get({ systemUUID: found.PackingInstructionSystemUUID });
      } catch (err) {
        LOG.warn(`Read of created packing instruction ${number} failed: ${err.message}`);
      }
      return { PackingInstructionNumber: number };
    };
    const run = (fn) => async (req) => {
      try {
        return await fn(req.data || {}, req);
      } catch (err) {
        throwIfTextMustShow(err);
        return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'SAP S/4HANA request failed' });
      }
    };
    this.on('list', run((data) => adapter.list(data)));
    this.on('get', run((data) => adapter.get(data)));
    this.on('create', run((data, req) => withOptionalIdempotency(req, {
      flow: 'WM_PI_CREATE',
      userId: req.user?.id,
      payload: data,
      log: LOG,
      run: () => adapter.create(data),
      extractDocumentNumber: (result) => result?.PackingInstructionNumber,
      formatReplay: (number) => alreadyCreated(number, data.externalName)
    })));
    return super.init();
  }
};
