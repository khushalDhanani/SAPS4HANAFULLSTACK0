'use strict';

const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../common/visibleError');
const MaintenanceOrderAdapter = require('../../integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { plantScope, isPlantAllowed } = require('../../auth/scope');

/** A create may only name plants in the user's plant scope (both the planning and the maintenance plant). */
function assertCreatePlants(input, user) {
    const allowed = plantScope(user);
    const planning = String(input.maintenancePlanningPlant || '').trim().toUpperCase();
    for (const plant of [planning, String(input.maintenancePlant || planning).trim().toUpperCase()]) {
        if (plant && !isPlantAllowed(plant, allowed)) {
            throw Object.assign(new Error(`Plant ${plant} is outside the authenticated user's plant scope`), { status: 403, statusCode: 403, $sanitize: false });
        }
    }
}

/** Thin CAP binding; all SAP calls live in MaintenanceOrderAdapter. */
class MaintenanceOrderService extends cds.ApplicationService {
    async init() {
        const adapter = new MaintenanceOrderAdapter();
        const run = (fn) => async (req) => {
            try {
                return await fn(req.data || {}, req);
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'SAP S/4HANA request failed' });
            }
        };
        this.on('list', run((data) => adapter.list(data)));
        this.on('getMetrics', run(() => adapter.getMetrics()));
        this.on('getDetail', run((data) => adapter.getDetail(data.maintenanceOrder)));
        this.on('createOrder', run((data, req) => {
            const input = data.input || data;
            assertCreatePlants(input, req.user);
            return adapter.create(input);
        }));
        this.on('addOperation', run((data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            return adapter.addOperation(input);
        }));
        this.on('addComponent', run((data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            return adapter.addComponent(input);
        }));
        this.on('releaseOrder', run((data) => adapter.releaseOrder(data.maintenanceOrder)));
        this.on('scheduleOrder', run((data) => adapter.scheduleOrder(data.maintenanceOrder)));
        this.on('tecoOrder', run((data) => adapter.tecoOrder(data.maintenanceOrder)));
        this.on('maintainAccountAssignment', run((data) => adapter.maintainAccountAssignment(data)));
        this.on('getValueHelps', run((data) => adapter.getValueHelps(data.plant)));
        this.on('searchPlants', run((data) => adapter.searchPlants(data.query)));
        this.on('searchWorkCenters', run((data) => adapter.searchWorkCenters(data.query, data.plant)));
        this.on('searchEquipment', run((data) => adapter.searchEquipment(data.query, data.plant)));
        this.on('searchFunctionalLocations', run((data) => adapter.searchFunctionalLocations(data.query, data.plant)));
        this.on('searchNotifications', run((data) => adapter.searchNotifications(data.query)));
        this.on('searchMaterials', run((data) => adapter.searchMaterials(data.query)));
        this.on('searchStorageLocations', run((data) => adapter.searchStorageLocations(data.query, data.plant)));
        this.on('searchCostCenters', run((data) => adapter.searchCostCenters(data.query, data.controllingArea)));
        return super.init();
    }
}

module.exports = MaintenanceOrderService;
module.exports.assertCreatePlants = assertCreatePlants;
