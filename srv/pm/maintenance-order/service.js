'use strict';

const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../common/visibleError');
const MaintenanceOrderAdapter = require('../../integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const DmsDocumentAdapter = require('../../integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { plantScope, isPlantAllowed, assertPlantsInScope } = require('../../auth/scope');
const { validateDrawingUpload } = require('./drawingValidator');
const { withOptionalIdempotency } = require('../../common/transactionAttempt');
const LOG = require('../../common/logger')('maintenance-order-service');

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
        const assertOrderPlants = (user, maintenanceOrder) => assertPlantsInScope(user, async () => {
            const order = await adapter.getDetail(maintenanceOrder);
            return [order.maintenancePlanningPlant, order.maintenancePlant].filter(Boolean);
        }, `maintenance order ${maintenanceOrder}`);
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
        this.on('addOperation', run(async (data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            await assertOrderPlants(req.user, input.maintenanceOrder);
            return adapter.addOperation(input);
        }));
        this.on('addComponent', run(async (data, req) => {
            const input = data.input || data;
            assertCreatePlants({ maintenancePlanningPlant: input.plant, maintenancePlant: input.plant }, req.user);
            await assertOrderPlants(req.user, input.maintenanceOrder);
            return adapter.addComponent(input);
        }));
        this.on('releaseOrder', inOrderPlant((data) => adapter.releaseOrder(data.maintenanceOrder)));
        this.on('scheduleOrder', inOrderPlant((data) => adapter.scheduleOrder(data.maintenanceOrder)));
        this.on('tecoOrder', inOrderPlant((data) => adapter.tecoOrder(data.maintenanceOrder)));
        this.on('maintainAccountAssignment', inOrderPlant((data) => adapter.maintainAccountAssignment(data)));
        this.on('getValueHelps', run((data) => adapter.getValueHelps(data.plant)));
        this.on('searchPlants', run((data) => adapter.searchPlants(data.query)));
        this.on('searchWorkCenters', run((data) => adapter.searchWorkCenters(data.query, data.plant)));
        this.on('searchEquipment', run((data) => adapter.searchEquipment(data.query, data.plant)));
        this.on('searchFunctionalLocations', run((data) => adapter.searchFunctionalLocations(data.query, data.plant)));
        this.on('searchNotifications', run((data) => adapter.searchNotifications(data.query)));
        this.on('searchMaterials', run((data) => adapter.searchMaterials(data.query)));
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
            if (plantScope(user) === null) return rows;
            const decisionByOrder = new Map();
            const out = [];
            for (const row of rows) {
                const orderId = String(row.maintenanceOrder || '').trim();
                if (!orderId) continue;
                if (!decisionByOrder.has(orderId)) {
                    try {
                        await assertOrderPlants(user, orderId);
                        decisionByOrder.set(orderId, true);
                    } catch (err) {
                        if (err.status === 403 || err.statusCode === 403) {
                            decisionByOrder.set(orderId, false);
                        } else {
                            throw err;
                        }
                    }
                }
                if (decisionByOrder.get(orderId)) out.push(row);
            }
            return out;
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
            const rows = await q;
            const tagFilter = String(data.tagNumber || '').trim().toUpperCase();
            const statusFilter = String(data.status || '').trim().toUpperCase();
            const search = String(data.searchQuery || '').trim().toUpperCase();
            const matched = rows.filter((r) => {
                if (orderFilter && String(r.maintenanceOrder || '').replace(/^0+/, '') !== orderFilter) return false;
                if (tagFilter && !String(r.tagNumber || '').toUpperCase().includes(tagFilter)) return false;
                if (statusFilter && String(r.status || '').toUpperCase() !== statusFilter) return false;
                if (search) {
                    const hay = `${r.documentNumber} ${r.tagNumber} ${r.supplier} ${r.description} ${r.fileName}`.toUpperCase();
                    if (!hay.includes(search)) return false;
                }
                return true;
            });
            return orderFilter ? matched : filterRowsByOrderPlantScope(req.user, matched);
        }));

        this.on('getDrawingContent', run(async (data, req) => {
            const { SupplierDrawing } = getDrawingEntities();
            const id = String(data.drawingId || '').trim();
            if (!id) throw Object.assign(new Error('Drawing ID is required.'), { status: 400, $sanitize: false });
            const row = await SELECT.one.from(SupplierDrawing).where({ ID: id });
            if (!row) throw Object.assign(new Error('Drawing not found.'), { status: 404, $sanitize: false });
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
            const rows = await SELECT.from(SupplierDrawingAudit).orderBy('createdAt desc');
            const tagFilter = String(data.tagNumber || '').trim().toUpperCase();
            const docFilter = String(data.documentNumber || '').trim().toUpperCase();
            const matched = rows.filter((r) => {
                if (orderFilter && String(r.maintenanceOrder || '').replace(/^0+/, '') !== orderFilter) return false;
                if (tagFilter && String(r.tagNumber || '').toUpperCase() !== tagFilter) return false;
                if (docFilter && String(r.documentNumber || '').toUpperCase() !== docFilter) return false;
                return true;
            });
            return orderFilter ? matched : filterRowsByOrderPlantScope(req.user, matched);
        }));

        this.on('uploadDrawing', run(async (data, req) => {
            const { SupplierDrawing } = getDrawingEntities();
            const valid = validateDrawingUpload(data.input || data);
            await assertOrderPlants(req.user, valid.maintenanceOrder);
            const now = new Date().toISOString();
            const actor = req.user?.id || 'anonymous';
            const dir = await dmsAdapter.createDocumentInfoRecord({
                documentNumber: valid.documentNumber,
                documentVersion: valid.revision,
                description: valid.description || `${valid.tagNumber} ${valid.fileName}`,
                equipment: valid.equipment
            });
            await dmsAdapter.checkInOriginalFile({
                documentType: dir.documentType,
                documentNumber: dir.documentNumber,
                documentPart: dir.documentPart,
                documentVersion: dir.documentVersion,
                fileName: valid.fileName,
                fileExtension: valid.fileExtension,
                description: valid.description || `${valid.tagNumber} ${valid.fileName}`,
                contentBase64: valid.contentBase64
            });
            let orderAttached = false;
            if (String(process.env.PM_DMS_GOS_ATTACH_ENABLED || '').trim().toLowerCase() === 'true') {
                try {
                    await dmsAdapter.attachToMaintenanceOrderGos({
                        maintenanceOrder: valid.maintenanceOrder,
                        fileName: valid.fileName,
                        description: valid.description || `${valid.tagNumber} (${dir.documentNumber})`,
                        contentBase64: valid.contentBase64
                    });
                    orderAttached = true;
                } catch (gosErr) {
                    orderAttached = false;
                    LOG.warn('[maintenance-order] SAP GOS attachment skipped:', gosErr?.message || gosErr);
                }
            }
            const resolvedDocNum = dir.documentNumber || valid.documentNumber;
            const dmsMeta = {
                dmsDocumentType: dir.documentType,
                dmsDocumentPart: dir.documentPart,
                dmsDocumentVersion: dir.documentVersion,
                dmsSynced: true
            };
            const row = {
                ID: cds.utils.uuid(),
                ...valid,
                documentNumber: resolvedDocNum,
                ...dmsMeta,
                status: 'PENDING',
                reviewComment: '',
                reviewedBy: null,
                reviewedAt: null,
                uploadedBy: actor,
                uploadedAt: now
            };
            await INSERT.into(SupplierDrawing).entries(row);
            await recordAudit({
                drawingId: row.ID,
                maintenanceOrder: row.maintenanceOrder,
                tagNumber: row.tagNumber,
                documentNumber: row.documentNumber,
                revision: row.revision,
                action: 'UPLOADED',
                actor,
                comment: `${orderAttached ? '' : 'Not attached to the order in SAP. '}Uploaded ${row.fileName} (${row.fileExtension})`.slice(0, 255)
            });
            return { ...toSummary(row), orderAttached };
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
            if (!existing) throw Object.assign(new Error('Drawing not found.'), { status: 404, $sanitize: false });
            await assertOrderPlants(req.user, existing.maintenanceOrder);

            const now = new Date().toISOString();
            const actor = req.user?.id || 'anonymous';
            if (existing.uploadedBy && existing.uploadedBy.toLowerCase() === actor.toLowerCase()) {
                throw Object.assign(new Error('Uploader cannot approve or reject their own drawing (four-eyes policy).'), {
                    status: 403,
                    statusCode: 403,
                    $sanitize: false
                });
            }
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
