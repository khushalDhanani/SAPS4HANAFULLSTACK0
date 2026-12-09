const cds = require('@sap/cds');
const QuarantineLabelAdapter = require('../../integration/s4hana/wm/QuarantineLabelAdapter');
const { plantScope, plantContext } = require('../../auth/scope');
const { addPageCheck } = require('./labelOutput');
const { rejectWithSapError } = require('../../common/sapRequestError');

/** Thin CAP binding; validation, plant authorization and the SAP calls live in QuarantineLabelAdapter. */
module.exports = class QuarantineLabelService extends cds.ApplicationService {
  async init() {
    const adapter = new QuarantineLabelAdapter();
    this.on('generateLabels', async (req) => {
      try {
        // Plant authorization is server-side from the authenticated user (null = Admin, unrestricted)
        const result = await adapter.generate({
          ...(req.data || {}),
          allowedPlants: plantScope(req.user)
        });
        return addPageCheck(result);
      } catch (err) {
        return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Quarantine labels could not be generated' });
      }
    });
    this.on('labelRows', async (req) => {
      try {
        return await adapter.labelRows({
          ...(req.data || {}),
          allowedPlants: plantScope(req.user)
        });
      } catch (err) {
        return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Quarantine label data could not be read' });
      }
    });
    this.on('listDocuments', async (req) => {
      try {
        return await adapter.listDocuments({ ...(req.data || {}), allowedPlants: plantScope(req.user) });
      } catch (err) {
        return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Material documents could not be read' });
      }
    });
    // The user's plants for the selector; an Admin (unrestricted) may still have a Plant attribute, which pre-selects it
    this.on('getPlantContext', (req) => plantContext(req.user));
    return super.init();
  }
};
