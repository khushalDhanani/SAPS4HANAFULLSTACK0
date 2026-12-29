'use strict';

const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../common/visibleError');
const MaintenanceOrderAdapter = require('../../integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const DmsDocumentAdapter = require('../../integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { isUnrestricted, findPlantOutside, assertOrderInScope } = require('./orderPlantScope');
const { validateDrawingUpload } = require('./drawingValidator');
const { uploadDrawing, UPLOADING } = require('./drawingUpload');
const { withOptionalIdempotency, alreadySaved } = require('../../common/transactionAttempt');
const LOG = require('../../common/logger')('maintenance-order-service');

const MAX_DRAWING_ROWS = 500;
/** Order numbers are stored without leading zeros; rows from outside the upload may carry them. */
const storedOrderNumbers = (order) => [order, order.padStart(12, '0')];

/** Newest rows first. More rows than the limit are left out, before the plant check, and logged. */
async function newestRows(query, what) {
    const rows = await query.limit(MAX_DRAWING_ROWS);
    if (rows.length === MAX_DRAWING_ROWS) LOG.warn(`${what}: only the newest ${MAX_DRAWING_ROWS} rows were read; filter by order to see older ones.`);
    return rows;
}

/** A create may only name plants in the user's plant scope (both the planning and the maintenance plant). */
function assertCreatePlants(input, user) {
    const planning = String(input.maintenancePlanningPlant || '').trim().toUpperCase();
    const maintenance = String(input.maintenancePlant || planning).trim().toUpperCase();
    if (!planning && !maintenance) return; // the adapter answers a missing plant
    const plant = findPlantOutside(user, planning || maintenance, maintenance);
    if (plant) {
        throw Object.assign(new Error(`Plant ${plant} is outside the authenticated user's plant scope`), { status: 403, statusCode: 403, $sanitize: false });
    }
}

/** Thin CAP binding; all SAP calls live in MaintenanceOrderAdapter. */
class MaintenanceOrderService extends cds.ApplicationService {
    async init() {
        const adapter = new MaintenanceOrderAdapter();
        const dmsAdapter = new DmsDocumentAdapter();
        const run = (fn) => async (req) => {
            try {
                return await fn(req.data || {}, req);
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'SAP S/4HANA request failed' });
            }
        };
        // A plant named by the request proves nothing about the order: its own plants are read from SAP before a change.
        const assertOrderPlants = (user, maintenanceOrder) =>
            assertOrderInScope(user, () => adapter.getDetail(maintenanceOrder), maintenanceOrder);
        const inOrderPlant = (change) => run(async (data, req) => {
            await assertOrderPlants(req.user, data.maintenanceOrder);
            return change(data);
        });
        this.on('list', run((data) => adapter.list(data)));
        this.on('getMetrics', run(() => adapter.getMetrics()));
        this.on('getDetail', run((data) => adapter.getDetail(data.maintenanceOrder)));
        this.on('createOrder', run((data, req) => {
            const input = data.input || data;
            assertCreatePlants(input, req.user);
            return withOptionalIdempotency(req, {
                flow: 'PM_ORD_CREATE',
                userId: req.user?.id || 'anonymous',
                payload: input,
                log: LOG,
                extractDocumentNumber: (res) => res?.maintenanceOrder || res?.MaintenanceOrder,
                formatReplay: (docNum) => ({ maintenanceOrder: docNum }),
                run: () => adapter.create(input)
            });
        }));
        // A repeat adds nothing to the order, so it is answered as "already saved", not as a new success.
        const addOnce = (req, flow, input, add) => withOptionalIdempotency(req, {
            flow,
            userId: req.user?.id || 'anonymous',
            payload: input,
            log: LOG,
            extractDocumentNumber: () => input.maintenanceOrder,
            formatReplay: (order) => { throw alreadySaved(order); },
            run: () => add(input)
        });
        // Read for every user, administrators too. The errors name no order as a property: that would mark the request as maybe saved.
        const assertComponentsAllowed = async (maintenanceOrder, refused = 'no component can be added') => {
            const refuse = (status, message) => Object.assign(new Error(message), { status, statusCode: status, $sanitize: false });
            const order = await adapter.getDetail(maintenanceOrder).catch((err) => {
                if (err.status >= 400 && err.status < 500) throw err;
                LOG.warn(`Status of maintenance order ${maintenanceOrder} not read before a change of its components: ${err?.message || err}`);
                return null;
            });
            if (!order?.systemStatusText) {
                throw refuse(503, `The status of maintenance order ${maintenanceOrder} could not be read from SAP; nothing was posted (NOT posted). Try again.`);
            }
            if (order.componentsAllowed) return order;
            if (['Success', 'Error'].includes(order.statusState)) {
                throw refuse(409, `Maintenance order ${maintenanceOrder} has the status "${order.statusLabel}", so ${refused}. Nothing was posted.`);
            }
            throw refuse(409, `Release the order first: maintenance order ${maintenanceOrder} is not released, so ${refused}. Nothing was posted.`);
        };
        this.on('addOperation', run(async (data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            await assertOrderPlants(req.user, input.maintenanceOrder);
            return addOnce(req, 'PM_ORD_ADD_OPERATION', input, (i) => adapter.addOperation(i));
        }));
        this.on('addComponent', run(async (data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            await assertOrderPlants(req.user, input.maintenanceOrder);
            return addOnce(req, 'PM_ORD_ADD_COMPONENT', input, async (i) => {
                await assertComponentsAllowed(i.maintenanceOrder);
                return adapter.addComponent(i);
            });
        }));
        // The components' own plants are checked; plant 1520 only receives, so the user needs no right for it here.
        const readGatePass = async (maintenanceOrder, user) => {
            await assertOrderPlants(user, maintenanceOrder);
            const order = await assertComponentsAllowed(maintenanceOrder, 'no gate pass can be requested');
            const request = await adapter.readGatePass(order);
            request.items.filter((i) => !i.reason).forEach((i) => assertCreatePlants({ maintenancePlanningPlant: i.plant, maintenancePlant: i.plant }, user));
            return request;
        };
        this.on('getGatePass', run((data, req) => readGatePass(data.maintenanceOrder, req.user)));
        this.on('requestGatePass', run(async (data, req) => withOptionalIdempotency(req, {
            flow: 'PM_ORD_GATE_PASS',
            userId: req.user?.id || 'anonymous',
            payload: { maintenanceOrder: data.maintenanceOrder, storageLocation: data.storageLocation },
            log: LOG,
            extractDocumentNumber: (res) => res?.reservation,
            formatReplay: (reservation) => ({ reservation }),
            run: async () => adapter.createGatePass(data.maintenanceOrder, await readGatePass(data.maintenanceOrder, req.user), data.storageLocation)
        })));
        this.on('releaseOrder', inOrderPlant((data) => adapter.releaseOrder(data.maintenanceOrder)));
        this.on('scheduleOrder', inOrderPlant((data) => adapter.scheduleOrder(data.maintenanceOrder)));
        this.on('tecoOrder', inOrderPlant((data) => adapter.tecoOrder(data.maintenanceOrder)));
        this.on('maintainAccountAssignment', inOrderPlant((data) => adapter.maintainAccountAssignment(data)));
        this.on('getValueHelps', run((data) => adapter.getValueHelps(data.plant)));
        this.on('searchPlants', run((data) => adapter.searchPlants(data.query)));
        this.on('searchWorkCenters', run((data) => adapter.searchWorkCenters(data.query, data.plant)));
        this.on('searchPurchasing', run((data) => adapter.searchPurchasing(data.field, data.query)));
        this.on('searchEquipment', run((data) => adapter.searchEquipment(data.query, data.plant)));
        this.on('searchFunctionalLocations', run((data) => adapter.searchFunctionalLocations(data.query, data.plant)));
        this.on('searchNotifications', run((data) => adapter.searchNotifications(data.query)));
        this.on('searchMaterials', run(async (data, req) => {
            if (data.plant) assertCreatePlants({ maintenancePlanningPlant: data.plant, maintenancePlant: data.plant }, req.user);
            if (data.maintenanceOrder) await assertOrderPlants(req.user, data.maintenanceOrder);
            return adapter.searchMaterials(data.query, data.plant, data.maintenanceOrder, data.scope);
        }));
        this.on('searchStorageLocations', run((data) => adapter.searchStorageLocations(data.query, data.plant)));
        this.on('searchCostCenters', run((data) => adapter.searchCostCenters(data.query, data.controllingArea)));

        const getDrawingEntities = () => {
            const { SupplierDrawing, SupplierDrawingAudit } = cds.entities('saps4hana.pm');
            return { SupplierDrawing, SupplierDrawingAudit };
        };
        const toSummary = (row) => {
            if (!row) return null;
            const { contentBase64: _omit, ...rest } = row;
            return rest;
        };
        const recordAudit = async (entry) => {
            const { SupplierDrawingAudit } = getDrawingEntities();
            await INSERT.into(SupplierDrawingAudit).entries({
                ID: cds.utils.uuid(),
                ...entry,
                createdAt: new Date().toISOString()
            });
        };

        const filterRowsByOrderPlantScope = async (user, rows) => {
            if (isUnrestricted(user)) return rows;
            const plainNumber = (row) => String(row.maintenanceOrder || '').trim().replace(/^0+/, '');
            const orders = [...new Set(rows.map(plainNumber).filter(Boolean))];
            if (!orders.length) return [];
            let read;
            try {
                read = await adapter.readPlants(orders);
            } catch (err) {
                if (err.status === 401) throw err; // opens the SAP password prompt
                throw Object.assign(new Error('The plants of the maintenance orders could not be read from SAP, so no drawings are shown. Try again.'),
                    { status: 503, statusCode: 503, $sanitize: false, cause: err });
            }
            const visible = new Set(read.rows
                .filter((o) => (o.maintenancePlanningPlant || o.maintenancePlant) && !findPlantOutside(user, o.maintenancePlanningPlant, o.maintenancePlant))
                .map((o) => o.maintenanceOrder));
            for (const order of read.refused) {
                try {
                    await assertOrderPlants(user, order);
                    visible.add(order);
                } catch (err) {
                    if (err.status !== 403 && err.statusCode !== 403) throw err;
                }
            }
            return rows.filter((row) => visible.has(plainNumber(row)));
        };

        this.on('listDrawings', run(async (data, req) => {
            const { SupplierDrawing } = getDrawingEntities();
            const orderFilter = String(data.maintenanceOrder || '').trim().replace(/^0+/, '');
            if (orderFilter) {
                await assertOrderPlants(req.user, orderFilter);
            }
            const q = SELECT.from(SupplierDrawing).columns(
                'ID', 'maintenanceOrder', 'equipment', 'tagNumber', 'documentNumber', 'revision',
                'description', 'supplier', 'fileName', 'mimeType', 'fileExtension', 'fileSize',
                'status', 'reviewComment', 'reviewedBy', 'reviewedAt', 'uploadedBy', 'uploadedAt',
                'dmsDocumentType', 'dmsDocumentPart', 'dmsDocumentVersion', 'dmsSynced'
            ).orderBy('uploadedAt desc');
            q.where({ status: { '!=': UPLOADING } });
            if (orderFilter) q.where({ maintenanceOrder: { in: storedOrderNumbers(orderFilter) } });
            const tagFilter = String(data.tagNumber || '').trim().toUpperCase();
            const statusFilter = String(data.status || '').trim().toUpperCase();
            const search = String(data.searchQuery || '').trim().toUpperCase();
            if (tagFilter) q.where`contains(toupper(tagNumber), ${tagFilter})`;
            if (statusFilter) q.where({ status: statusFilter });
            if (search) {
                q.where`(contains(toupper(documentNumber), ${search}) or contains(toupper(tagNumber), ${search}) or contains(toupper(supplier), ${search})
                    or contains(toupper(description), ${search}) or contains(toupper(fileName), ${search}))`;
            }
            const rows = await newestRows(q, 'Drawing list');
            return orderFilter ? rows : filterRowsByOrderPlantScope(req.user, rows);
        }));

        this.on('getDrawingContent', run(async (data, req) => {
            const { SupplierDrawing } = getDrawingEntities();
            const id = String(data.drawingId || '').trim();
            if (!id) throw Object.assign(new Error('Drawing ID is required.'), { status: 400, $sanitize: false });
            const row = await SELECT.one.from(SupplierDrawing).where({ ID: id });
            if (!row || row.status === UPLOADING) throw Object.assign(new Error('Drawing not found.'), { status: 404, $sanitize: false });
            await assertOrderPlants(req.user, row.maintenanceOrder);
            const action = String(data.mode || '').toUpperCase() === 'PREVIEW' ? 'PREVIEWED' : 'DOWNLOADED';
            await recordAudit({
                drawingId: row.ID,
                maintenanceOrder: row.maintenanceOrder,
                tagNumber: row.tagNumber,
                documentNumber: row.documentNumber,
                revision: row.revision,
                action,
                actor: req.user?.id || 'anonymous',
                comment: `${action === 'PREVIEWED' ? 'Previewed' : 'Downloaded'} ${row.fileName}`
            });
            return {
                ID: row.ID,
                fileName: row.fileName,
                mimeType: row.mimeType,
                fileExtension: row.fileExtension,
                contentBase64: row.contentBase64
            };
        }));

        this.on('getDrawingAuditLog', run(async (data, req) => {
            const { SupplierDrawingAudit } = getDrawingEntities();
            const orderFilter = String(data.maintenanceOrder || '').trim().replace(/^0+/, '');
            if (orderFilter) {
                await assertOrderPlants(req.user, orderFilter);
            }
            const tagFilter = String(data.tagNumber || '').trim().toUpperCase();
            const docFilter = String(data.documentNumber || '').trim().toUpperCase();
            const q = SELECT.from(SupplierDrawingAudit).orderBy('createdAt desc');
            if (orderFilter) q.where({ maintenanceOrder: { in: storedOrderNumbers(orderFilter) } });
            if (tagFilter) q.where({ tagNumber: tagFilter });
            if (docFilter) q.where({ documentNumber: docFilter });
            const rows = await newestRows(q, 'Drawing audit log');
            return orderFilter ? rows : filterRowsByOrderPlantScope(req.user, rows);
        }));

        this.on('uploadDrawing', run(async (data, req) => {
            const valid = validateDrawingUpload(data.input || data);
            await assertOrderPlants(req.user, valid.maintenanceOrder);
            return uploadDrawing(req, { valid, dms: dmsAdapter, log: LOG });
        }));

        this.on('reviewDrawing', run(async (data, req) => {
            const { SupplierDrawing } = getDrawingEntities();
            const id = String(data.drawingId || '').trim();
            const decision = String(data.decision || '').trim().toUpperCase();
            const comment = String(data.comment || '').trim();
            if (!id) throw Object.assign(new Error('Drawing ID is required.'), { status: 400, $sanitize: false });
            if (decision !== 'APPROVED' && decision !== 'REJECTED') {
                throw Object.assign(new Error('Decision must be APPROVED or REJECTED.'), { status: 400, $sanitize: false });
            }
            const existing = await SELECT.one.from(SupplierDrawing).where({ ID: id });
            if (!existing || existing.status === UPLOADING) throw Object.assign(new Error('Drawing not found.'), { status: 404, $sanitize: false });
            await assertOrderPlants(req.user, existing.maintenanceOrder);

            const now = new Date().toISOString();
            const actor = req.user?.id || 'anonymous';
            await UPDATE(SupplierDrawing).set({
                status: decision,
                reviewComment: comment,
                reviewedBy: actor,
                reviewedAt: now
            }).where({ ID: id });
            await recordAudit({
                drawingId: id,
                maintenanceOrder: existing.maintenanceOrder,
                tagNumber: existing.tagNumber,
                documentNumber: existing.documentNumber,
                revision: existing.revision,
                action: decision,
                actor,
                comment: comment || `Drawing ${decision.toLowerCase()}`
            });
            const updated = await SELECT.one.from(SupplierDrawing).where({ ID: id });
            return toSummary(updated);
        }));

        return super.init();
    }
}

module.exports = MaintenanceOrderService;
module.exports.assertCreatePlants = assertCreatePlants;
