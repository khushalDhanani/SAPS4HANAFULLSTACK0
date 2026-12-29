'use strict';

const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../common/visibleError');
const { runInOwnTx, alreadySaved } = require('../../common/transactionAttempt');
const LOG = require('../../common/logger')('maintenance-notification-service');
const MaintenanceNotificationAdapter = require('../../integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
const { notificationTypeScope, allowsType } = require('./notificationTypeScope');
const { rejectWithSapError } = require('../../common/sapRequestError');
const { rowInWriteScope } = require('../../auth/authorization/capEnforcer');

const AUDIT_ENTITY = 'saps4hana.pm.NotificationAudit';

/**
 * Claims the request key before SAP is called: the insert on the primary key decides, so two parallel requests cannot both
 * create. A FAILED key (nothing in SAP) may be taken once more. Returns null when claimed, else the row that holds the key.
 */
async function claimRequestKey(row) {
    const { requestKey, ...fields } = row;
    try {
        await runInOwnTx(cds.ql.INSERT.into(AUDIT_ENTITY).entries(row));
        return null;
    } catch (insertErr) {
        const existing = await runInOwnTx(cds.ql.SELECT.one.from(AUDIT_ENTITY).where({ requestKey }));
        if (!existing) throw insertErr;
        if (existing.status !== 'FAILED') return existing;
        const taken = await runInOwnTx(cds.ql.UPDATE(AUDIT_ENTITY).set(fields).where({ requestKey, status: 'FAILED' }));
        return taken === 1 ? null : { ...existing, status: 'PENDING' };
    }
}

/** Whether a repeated key carries the notification it was first used for. The record holds these fields only, not the long text. */
const sameNotification = (row, existing) => ['notificationType', 'description', 'plant', 'equipment', 'functionalLocation']
    .every((field) => String(existing[field] || '') === row[field]);

async function resolveTypeScope(adapter, user) {
    const scope = notificationTypeScope(user);
    if (!scope || scope.status !== 'CHECK_REQUIRED') return scope;

    // This user carries no result of the SAP check that runs at sign-in. CAP's
    // authenticated principal is checked directly by the existing READ-ONLY SAP
    // authority probe; an unmappable identity or SAP failure denies by default.
    const attr = (user && user.attr) || {};
    const sapUsername = String(attr.logon_name || '').trim();
    try {
        const types = await adapter.getAuthorizedNotificationTypes(sapUsername);
        return { status: types.length ? 'OK' : 'NONE_ALLOWED', types };
    } catch (err) {
        LOG.warn('PM notification type authorization check failed; denying access', { code: err?.code || err?.key || 'UNKNOWN' });
        return { status: 'CHECK_FAILED', types: [] };
    }
}

/**
 * CAP Service Handler for SAP PM Notification Creation (BAPI_ALM_NOTIF_CREATE).
 */
module.exports = class MaintenanceNotificationService extends cds.ApplicationService {
    async init() {
        const adapter = new MaintenanceNotificationAdapter();

        const handleCreate = async (req) => {
            const data = req.data || {};
            const requestKey = String(data.requestId || data.requestKey || '').trim();
            const responseRequestId = requestKey || cds.utils.uuid();
            const userId = req.user?.id || 'anonymous';
            const requestingSapUser = String(req.user?.attr?.logon_name || (
                String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production' ? '' : userId
            )).trim();

            // The notification types SAP lets this user create, checked at sign-in (notificationTypeScope.js).
            const typeScope = await resolveTypeScope(adapter, req.user);
            if (!allowsType(typeScope, data.notificationType)) {
                const type = String(data.notificationType || '').trim().toUpperCase();
                return req.error(403, typeScope.status === 'CHECK_FAILED'
                    ? 'Your PM notification types could not be checked in SAP at sign-in. Sign in again.'
                    : `Your SAP authorizations do not allow creating notification type ${type || '(none)'}.`);
            }

            if (!requestingSapUser) {
                return req.error(403, 'A verified SAP logon identity is required to create a maintenance notification.');
            }

            try {
                if (requestKey && cds.db) {
                    const now = new Date().toISOString();
                    const row = {
                        requestKey,
                        requestId: responseRequestId,
                        notificationType: String(data.notificationType || '').trim().toUpperCase().slice(0, 4),
                        notificationNumber: '',
                        status: 'PENDING',
                        sapClassification: '',
                        description: String(data.description || '').trim().slice(0, 40),
                        plant: String(data.plant || data.planningPlant || '').trim().toUpperCase().slice(0, 4),
                        equipment: String(data.equipment || '').trim().toUpperCase().slice(0, 18),
                        functionalLocation: String(data.functionalLocation || '').trim().toUpperCase().slice(0, 30),
                        sapMessages: '[]',
                        errorCode: '',
                        createdBy: userId,
                        createdAt: now,
                        completedAt: null,
                        updatedAt: now
                    };
                    const existing = await claimRequestKey(row);
                    if (existing) {
                        const number = String(existing.notificationNumber || '').replace(/^0+/, '');
                        if (existing.status === 'CREATED' && existing.notificationNumber) {
                            if (!sameNotification(row, existing)) return req.error(alreadySaved(number));
                            return {
                                success: true,
                                notificationNumber: existing.notificationNumber,
                                notificationType: existing.notificationType,
                                status: 'CREATED',
                                message: `Duplicate request ignored; SAP notification ${existing.notificationNumber} already created`,
                                requestId: responseRequestId,
                                sapMessages: []
                            };
                        }
                        if (existing.status === 'UNCERTAIN_TIMEOUT') {
                            const reconciled = await this._reconcileUncertain(adapter, existing, responseRequestId);
                            if (reconciled) return sameNotification(row, existing) ? reconciled : req.error(alreadySaved(number));
                            return req.error({
                                status: 409, code: 'SAP_WRITE_NOT_CONFIRMED',
                                message: `The earlier send of this request is NOT confirmed${number ? ` (notification ${number})` : ''}: it may have been saved. Check it in SAP before trying again.`
                            });
                        }
                        return req.error({ status: 409, code: 'REQUEST_IN_PROGRESS', message: 'This request is still being processed. Check it in SAP before trying again.' });
                    }
                }

                const payload = {
                    ...data,
                    reportedBy: requestingSapUser
                };
                const result = await adapter.createNotification(payload, {
                    failOnWarning: Boolean(data.failOnWarning)
                });

                if (requestKey && cds.db) {
                    const hasWarn = (result.sapMessages || []).some((m) => m.type === 'W');
                    const completedTs = new Date().toISOString();
                    // SAP has the notification: a failed record of it must not look like a failed create.
                    await runInOwnTx(
                        cds.ql.UPDATE(AUDIT_ENTITY)
                            .set({
                                notificationNumber: result.notificationNumber,
                                notificationType: result.notificationType,
                                status: 'CREATED',
                                sapClassification: hasWarn ? 'WARNING' : 'SUCCESS',
                                sapMessages: JSON.stringify(result.sapMessages || []),
                                errorCode: '',
                                completedAt: completedTs,
                                updatedAt: completedTs
                            })
                            .where({ requestKey })
                    ).catch((dbErr) => LOG.error(`Could not record created notification ${result.notificationNumber}:`, dbErr.message));
                }

                return {
                    success: true,
                    notificationNumber: result.notificationNumber,
                    notificationType: result.notificationType,
                    status: result.status,
                    message: result.message,
                    requestId: responseRequestId,
                    sapMessages: result.sapMessages || []
                };
            } catch (err) {
                if (requestKey && cds.db) {
                    const status = err?.uncertainCommit ? 'UNCERTAIN_TIMEOUT' : 'FAILED';
                    const sapMsgs = err?.sapMessages || [];
                    const hasAbort = sapMsgs.some((m) => m.type === 'A' || m.type === 'X');
                    const sapClassification = err?.uncertainCommit ? 'TIMEOUT' : (hasAbort ? 'ABORT' : 'ERROR');
                    const completedTs = new Date().toISOString();
                    await runInOwnTx(
                        cds.ql.UPDATE(AUDIT_ENTITY)
                            .set({
                                notificationNumber: String(err?.candidateNumber || ''),
                                status,
                                sapClassification,
                                sapMessages: JSON.stringify(sapMsgs),
                                errorCode: String(err?.code || err?.status || 'ERROR').slice(0, 60),
                                completedAt: completedTs,
                                updatedAt: completedTs
                            })
                            .where({ requestKey })
                    ).catch((dbErr) => LOG.warn('Failed to update NotificationAudit:', dbErr.message));
                }
                if (err?.uncertainCommit) {
                    const number = String(err.candidateNumber || '').replace(/^0+/, '');
                    throw Object.assign(
                        new Error(`SAP may have saved notification ${number || '(number unknown)'}, but it is NOT confirmed. Check it in SAP before creating it again.`),
                        { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, cause: err }
                    );
                }
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'SAP S/4HANA notification creation failed' });
            }
        };

        this.on('createNotification', handleCreate);

        this.on('getNotificationDetail', async (req) => {
            try {
                const detail = await adapter.getNotificationDetail(req.data?.notificationNumber);
                if (!detail) return req.error(404, 'Notification not found in SAP S/4HANA');
                return detail;
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to read notification detail' });
            }
        });

        this.on('getValueHelps', async (req) => {
            try {
                const helps = await adapter.getValueHelps(req.user?.id);
                const typeScope = await resolveTypeScope(adapter, req.user);
                if (!typeScope) return { ...helps, notificationTypesCheck: 'NOT_RESTRICTED' };
                const notificationTypes = (helps.notificationTypes || []).filter((t) => allowsType(typeScope, t.code));
                const prioTypes = new Set(notificationTypes.map((t) => t.priorityType).filter(Boolean));
                const priorities = (helps.priorities || []).filter((p) => prioTypes.has(p.priorityType));
                const status = typeScope.status === 'OK' && !notificationTypes.length ? 'NONE_ALLOWED' : typeScope.status;
                return { notificationTypes, priorities, notificationTypesCheck: status };
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to load PM value helps from SAP' });
            }
        });
        this.on('searchPlants', async (req) => {
            try {
                return await adapter.searchPlants(req.data?.query || '');
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to search plants' });
            }
        });
        this.on('searchEquipment', async (req) => {
            try {
                return await adapter.searchEquipment(req.data?.query || '', req.data?.plant || '');
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to search equipment' });
            }
        });
        this.on('searchFunctionalLocations', async (req) => {
            try {
                return await adapter.searchFunctionalLocations(req.data?.query || '', req.data?.plant || '');
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to search functional locations' });
            }
        });
        this.on('searchUsers', async (req) => {
            try {
                return await adapter.searchUsers(req.data?.query || '');
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to search SAP users' });
            }
        });
        this.on('list', async (req) => {
            try {
                return await adapter.listNotifications(req.data || {});
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to list maintenance notifications' });
            }
        });

        this.on('listInstalledEquipment', async (req) => {
            try {
                return await adapter.listInstalledEquipment(req.data || {});
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to list installed equipment' });
            }
        });

        // A status change names only the number, so the notification's own plants and type, read from SAP, decide.
        const assertInScope = async (req) => {
            const row = await adapter.getNotificationDetail(req.data && req.data.notificationNumber);
            if (!row) throw Object.assign(new Error('Notification not found in SAP S/4HANA'), { status: 404, $sanitize: false });
            const { notificationType, planningPlant, maintenancePlant } = row;
            // Without a technical object the maintenance plant is empty; the planning plant must always be there.
            const scoped = { notificationType, planningPlant: planningPlant || '', ...(maintenancePlant && { maintenancePlant }) };
            if (!rowInWriteScope({ srv: this, req, row: scoped })) {
                throw Object.assign(new Error('This notification is outside your authorized plants or notification types.'), { status: 403, $sanitize: false });
            }
        };

        this.on('setInProcess', async (req) => {
            try {
                await assertInScope(req);
                return await adapter.setInProcess(req.data && req.data.notificationNumber);
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to set notification in process' });
            }
        });

        this.on('completeNotification', async (req) => {
            try {
                await assertInScope(req);
                return await adapter.completeNotification(req.data && req.data.notificationNumber);
            } catch (err) {
                throwIfTextMustShow(err);
                return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to complete notification' });
            }
        });

        return super.init();
    }

    async _reconcileUncertain(adapter, existing, requestId) {
        if (!existing.notificationNumber) return null;
        try {
            const detail = await adapter.getNotificationDetail(existing.notificationNumber);
            if (detail && detail.notificationNumber) {
                await runInOwnTx(
                    cds.ql.UPDATE(AUDIT_ENTITY)
                        .set({
                            status: 'CREATED',
                            errorCode: '',
                            updatedAt: new Date().toISOString()
                        })
                        .where({ requestKey: existing.requestKey })
                );
                return {
                    success: true,
                    notificationNumber: detail.notificationNumber,
                    notificationType: detail.notificationType || existing.notificationType,
                    status: 'CREATED',
                    message: `Reconciled: SAP notification ${detail.notificationNumber} was committed`,
                    requestId: requestId || existing.requestKey,
                    sapMessages: []
                };
            }
        } catch (err) {
            LOG.warn('Reconciliation check for', existing.notificationNumber, 'did not confirm persistence:', err?.message || err);
        }
        return null;
    }
};
