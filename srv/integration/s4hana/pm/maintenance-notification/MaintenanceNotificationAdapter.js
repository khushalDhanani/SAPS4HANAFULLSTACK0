'use strict';

const LOG = require('../../../../common/logger')('maintenance-notification-adapter');
const { RfcClient } = require('../../RfcClient');
const { S4HttpClient } = require('../../S4HttpClient');
const { odataString } = require('../../../../common/filterUtils');
const { searchFilter } = require('../../searchTerm');
const { resolveFunctionalLocationInternal } = require('../resolveFunctionalLocation');
const TtlCache = require('../../../../common/TtlCache');
const { PM_NOTIFICATION_TYPES, PM_PRIORITIES } = require('./constants');

const PLANT_VH_URL = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/I_Plant';
const TECH_OBJECT_VH_URL = '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject';
const NOTIF_LIST_URL = '/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification';
const NOTIF_LIST_SELECT = [
    'MaintenanceNotification',
    'NotificationType',
    'NotificationText',
    'TechnicalObject',
    'TechnicalObjectLabel',
    'TechnicalObjectDescription',
    'FunctionalLocation',
    'FunctionalLocationLabelName',
    'MaintenancePlanningPlant',
    'PlantName',
    'MaintPriority',
    'MaintPriorityDesc',
    'NotifProcessingPhase',
    'NotifProcessingPhaseDesc',
    'CreationDate',
    'CreationTime',
    'CreatedByUser',
    'ReportedByUser'
].join(',');

const { parseODataV2Date } = require('../../odataDateUtils');
const { safeRollback } = require('../bapiRollback');
const { readUserNames } = require('../creatorNames');

function _parseODataDate(dateVal) {
    if (!dateVal) return '';
    const s = String(dateVal);
    if (s.includes('/Date(')) return parseODataV2Date(s) || '';
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return '';
}

function _parseEdmTime(timeVal) {
    if (!timeVal) return '';
    const m = String(timeVal).match(/^PT(\d{2})H(\d{2})M(\d{2})S$/);
    return m ? `${m[1]}:${m[2]}:${m[3]}` : '';
}
const { validateCreateNotification } = require('./validator');
const {
    mapCreateInputToBapi,
    classifyBapiReturn,
    mapHeaderExportToDomain
} = require('./mapper');

function _buildSapError(stage, classified, fallbackStatus = 422) {
    const first = classified.errors[0] || {};
    const msg = classified.errors.map((e) => e.message).filter(Boolean).join('; ')
        || `SAP ${stage} failed`;
    const isAuth = /not authorized|no authorization|S_RFC/i.test(msg);
    const status = classified.hasSystemAbort ? 502 : (isAuth ? 403 : fallbackStatus);
    return Object.assign(new Error(msg), {
        status,
        code: first.id && first.number ? `${first.id}/${first.number}` : `SAP_${stage.toUpperCase()}_ERROR`,
        sapMessages: classified.all,
        sapOrigin: true // SAP's own BAPI RETURN messages
    });
}

const _safeRollback = (call) => safeRollback(call, LOG);

class MaintenanceNotificationAdapter {
    /**
     * @param {object} [options]
     * @param {RfcClient} [options.rfcClient]
     */
    constructor(options = {}) {
        this._rfc = options.rfcClient || new RfcClient();
        this._http = options.httpClient || new S4HttpClient();
        this._vhCache = new TtlCache({ defaultTtlMs: 5 * 60 * 1000, maxEntries: 100 });
        this._creatorCache = new TtlCache({ defaultTtlMs: 30 * 60 * 1000, maxEntries: 5000 });
    }

    /**
     * Executes the full PM Notification creation lifecycle inside one SAP RFC LUW session:
     * validate -> BAPI_ALM_NOTIF_CREATE -> BAPI_ALM_NOTIF_SAVE -> BAPI_TRANSACTION_COMMIT (WAIT='X')
     * -> BAPI_ALM_NOTIF_GET_DETAIL read-back confirmation.
     *
     * @param {object} rawInput
     * @param {object} [options]
     * @param {boolean} [options.failOnWarning=false]
     * @returns {Promise<object>}
     */
    async createNotification(rawInput, options = {}) {
        const input = validateCreateNotification(rawInput);
        if (input.functionalLocation) {
            input.functionalLocation = await resolveFunctionalLocationInternal(this._http, input.functionalLocation);
        }
        const bapiParams = mapCreateInputToBapi(input);
        const failOnWarning = Boolean(options.failOnWarning);

        // Kept outside the session: its own timer can fire while COMMIT or the read-back waits, and that error must still carry the number.
        let committing = '';
        return this._rfc.session(async (call) => {
            // 1. BAPI_ALM_NOTIF_CREATE
            const createRes = await call('BAPI_ALM_NOTIF_CREATE', bapiParams);
            const createReturn = classifyBapiReturn(createRes?.RETURN);

            if (createReturn.hasFailure) {
                await _safeRollback(call);
                throw _buildSapError('create', createReturn);
            }
            if (failOnWarning && createReturn.warnings.length > 0) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error(createReturn.warnings.map((w) => w.message).join('; ')),
                    { status: 422, code: 'SAP_WARNING_REJECTED', sapMessages: createReturn.all }
                );
            }

            const tempNumber = String(createRes?.NOTIFHEADER_EXPORT?.NOTIF_NO || '').trim();
            if (!tempNumber) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error('BAPI_ALM_NOTIF_CREATE did not return a notification number'),
                    { status: 502, code: 'SAP_MISSING_NOTIF_NO', sapMessages: createReturn.all }
                );
            }

            // 2. BAPI_ALM_NOTIF_SAVE
            const saveRes = await call('BAPI_ALM_NOTIF_SAVE', { NUMBER: tempNumber });
            const saveReturn = classifyBapiReturn(saveRes?.RETURN);
            if (saveReturn.hasFailure) {
                await _safeRollback(call);
                throw _buildSapError('save', saveReturn);
            }

            const savedNumber = String(saveRes?.NOTIFHEADER?.NOTIF_NO || tempNumber).trim();
            if (!savedNumber || savedNumber.startsWith('%')) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error('BAPI_ALM_NOTIF_SAVE did not return a permanent SAP notification number'),
                    { status: 502, code: 'SAP_UNCONFIRMED_NOTIF_NO', sapMessages: [...createReturn.all, ...saveReturn.all] }
                );
            }

            // 3. BAPI_TRANSACTION_COMMIT (WAIT = 'X')
            committing = savedNumber;
            const commitRes = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });

            const commitReturn = classifyBapiReturn(commitRes?.RETURN);
            if (commitReturn.hasFailure) {
                throw _buildSapError('commit', commitReturn, 502);
            }

            // 4. Read-back confirmation via BAPI_ALM_NOTIF_GET_DETAIL
            let detailRes;
            try {
                detailRes = await call('BAPI_ALM_NOTIF_GET_DETAIL', { NUMBER: savedNumber });
            } catch (readErr) {
                throw Object.assign(
                    new Error(`Notification ${savedNumber} committed but read-back verification failed: ${readErr?.message || readErr}`),
                    { status: 502, code: 'SAP_READBACK_FAILED', candidateNumber: savedNumber }
                );
            }

            const detailReturn = classifyBapiReturn(detailRes?.RETURN);
            const confirmed = mapHeaderExportToDomain(detailRes?.NOTIFHEADER_EXPORT);
            if (detailReturn.hasFailure || !confirmed) {
                throw Object.assign(
                    new Error(`Notification ${savedNumber} could not be confirmed by BAPI_ALM_NOTIF_GET_DETAIL`),
                    { status: 502, code: 'SAP_READBACK_UNCONFIRMED', candidateNumber: savedNumber, sapMessages: detailReturn.all }
                );
            }

            const allMessages = [...createReturn.all, ...saveReturn.all, ...commitReturn.all];
            return {
                success: true,
                notificationNumber: confirmed.notificationNumber,
                notificationType: confirmed.notificationType || input.notificationType,
                status: 'CREATED',
                message: `Notification ${confirmed.notificationNumber} created and verified in SAP S/4HANA`,
                detail: confirmed,
                sapMessages: allMessages
            };
        }).catch((err) => {
            // Once COMMIT was sent, any failure (timeout, dropped connection, refused commit, failed read-back) leaves the result open.
            if (committing && err) {
                err.uncertainCommit = true;
                err.candidateNumber = committing;
            }
            throw err;
        });
    }

    /**
     * Reads a persisted PM notification from SAP S/4HANA (READ-ONLY).
     * Also used for reconciling uncertain commit timeouts.
     *
     * @param {string} notificationNumber
     * @returns {Promise<object|null>}
     */
    async getNotificationDetail(notificationNumber) {
        const cleanNo = String(notificationNumber || '').trim();
        if (!cleanNo) {
            throw Object.assign(new Error('notificationNumber is required'), { status: 400 });
        }

        const res = await this._rfc.call('BAPI_ALM_NOTIF_GET_DETAIL', { NUMBER: /^\d+$/.test(cleanNo) ? cleanNo.padStart(12, '0') : cleanNo });
        const ret = classifyBapiReturn(res?.RETURN);
        if (ret.hasFailure) {
            throw _buildSapError('read', ret, 404);
        }
        return mapHeaderExportToDomain(res?.NOTIFHEADER_EXPORT);
    }

    /**
     * Returns live PM notification types (TQ80/TQ80_T where QMTYP='01') and
     * priorities by priority type (T356/T356_T) from SAP S/4HANA (READ-ONLY).
     *
     * @param {string} [userId] - Calling user id used to isolate the cache entry per user
     * @returns {Promise<{ notificationTypes: Array<object>, priorities: Array<object> }>}
     */
    async getValueHelps(userId = '') {
        const userKey = String(userId || '').trim().toUpperCase();
        const cacheKey = userKey ? `valueHelps:pm:${userKey}` : 'valueHelps:pm';
        const cached = this._vhCache.get(cacheKey);
        if (cached) return cached;

        if (typeof this._rfc?.readTable !== 'function') {
            return {
                notificationTypes: Object.entries(PM_NOTIFICATION_TYPES).map(([code, name]) => ({
                    code, name, priorityType: code === 'I1' ? '' : 'PM'
                })),
                priorities: Object.entries(PM_PRIORITIES).map(([code, name]) => ({
                    code, name, priorityType: 'PM'
                }))
            };
        }

        const [tq80, tq80t, t356, t356t] = await Promise.all([
            this._rfc.readTable('TQ80', ['QMART', 'QMTYP', 'RBNR', 'AUART', 'PARGR', 'STSMA', 'ARTPR'], ["QMTYP = '01'"]),
            this._rfc.readTable('TQ80_T', ['QMART', 'QMARTX'], ["SPRAS = 'E'"]),
            this._rfc.readTable('T356', ['ARTPR', 'PRIOK', 'TAGBN', 'EHTBG', 'TAGEN', 'EHTEN'], []),
            this._rfc.readTable('T356_T', ['ARTPR', 'PRIOK', 'PRIOKX'], ["SPRAS = 'E'"])
        ]);

        const typeTextMap = new Map(tq80t.map((r) => [String(r.QMART || '').trim(), String(r.QMARTX || '').trim()]));
        const notificationTypes = tq80.map((r) => {
            const code = String(r.QMART || '').trim();
            return {
                code,
                name: typeTextMap.get(code) || PM_NOTIFICATION_TYPES[code] || code,
                priorityType: String(r.ARTPR || '').trim(),
                orderType: String(r.AUART || '').trim(),
                catalogProfile: String(r.RBNR || '').trim(),
                partnerProcedure: String(r.PARGR || '').trim(),
                statusProfile: String(r.STSMA || '').trim()
            };
        }).filter((t) => t.code).sort((a, b) => a.code.localeCompare(b.code));

        const prioTextMap = new Map(t356t.map((r) => [
            `${String(r.ARTPR || '').trim()}|${String(r.PRIOK || '').trim()}`,
            String(r.PRIOKX || '').trim()
        ]));
        const usedPrioTypes = new Set(notificationTypes.map((t) => t.priorityType).filter(Boolean));
        const priorities = t356
            .filter((r) => usedPrioTypes.has(String(r.ARTPR || '').trim()))
            .map((r) => {
                const priorityType = String(r.ARTPR || '').trim();
                const code = String(r.PRIOK || '').trim();
                const startOffset = parseInt(r.TAGBN, 10) || 0;
                const startUnit = r.EHTBG === 'H' ? 'H' : 'D';
                const endOffset = parseInt(r.TAGEN, 10) || 0;
                const endUnit = r.EHTEN === 'H' ? 'H' : 'D';
                return {
                    code,
                    name: prioTextMap.get(`${priorityType}|${code}`) || PM_PRIORITIES[code] || code,
                    priorityType,
                    startOffset,
                    startUnit,
                    endOffset,
                    endUnit,
                    responseSummary: `Required Start: +${startOffset}${startUnit.toLowerCase()}, Required End: +${endOffset}${endUnit.toLowerCase()}`
                };
            })
            .filter((p) => p.code)
            .sort((a, b) => `${a.priorityType}|${a.code}`.localeCompare(`${b.priorityType}|${b.code}`));

        const result = { notificationTypes, priorities };
        this._vhCache.set(cacheKey, result);
        return result;
    }

    /**
     * The PM notification types (TQ80, QMTYP = '01') a given SAP user may create, from SAP's own authorization check
     * (READ-ONLY): AUTHORITY_CHECK on I_QMEL with QMART = type and TCD = IW21, for that user, run with the connection
     * user's credentials at sign-in (as the role lookup is). AUTHORITY_CHECK always ends in a classic exception
     * (docs/abap/system-metadata.md sections 17 and 20): USER_IS_AUTHORIZED = allowed, USER_NOT_AUTHORIZED = not
     * allowed; anything else (USER_DONT_EXIST, USER_IS_LOCKED, an RFC failure, a normal return) throws, so the caller
     * can fail closed.
     *
     * @param {string} username - SAP user name
     * @returns {Promise<string[]>} allowed type codes, sorted
     */
    async getAuthorizedNotificationTypes(username) {
        const user = String(username || '').trim().toUpperCase();
        if (!/^[A-Z0-9_./-]{1,12}$/.test(user)) {
            throw Object.assign(new Error('A valid SAP user name is required'), { status: 400 });
        }
        return this._rfc.session(async (call) => {
            const tq80 = await call('RFC_READ_TABLE', {
                QUERY_TABLE: 'TQ80', DELIMITER: '|', FIELDS: [{ FIELDNAME: 'QMART' }], OPTIONS: [{ TEXT: "QMTYP = '01'" }]
            });
            const types = [...new Set((tq80?.DATA || []).map(({ WA }) => String(WA || '').trim()).filter(Boolean))].sort();
            const allowed = [];
            for (const type of types) {
                let key;
                try {
                    await call('AUTHORITY_CHECK', {
                        USER: user, OBJECT: 'I_QMEL', FIELD1: 'QMART', VALUE1: type, FIELD2: 'TCD', VALUE2: 'IW21'
                    });
                    key = 'RETURNED_NORMALLY';
                } catch (err) {
                    key = err && err.key;
                    if (key !== 'USER_IS_AUTHORIZED' && key !== 'USER_NOT_AUTHORIZED') throw err;
                }
                if (key === 'USER_IS_AUTHORIZED') allowed.push(type);
                else if (key !== 'USER_NOT_AUTHORIZED') {
                    throw Object.assign(new Error(`AUTHORITY_CHECK gave no answer for notification type ${type}`), { status: 502 });
                }
            }
            return allowed;
        }, { allowSystemCredentials: true });
    }

    /**
     * Searches SAP Plants (READ-ONLY) via EAM_ORDER_MONITOR/I_Plant.
     *
     * @param {string} [query]
     * @returns {Promise<Array<{ code: string, name: string }>>}
     */
    async searchPlants(query = '') {
        const q = String(query || '').trim();
        const cacheKey = `plants:${q.toUpperCase()}`;
        const cached = this._vhCache.get(cacheKey);
        if (cached) return cached;

        const parts = ['$select=Plant,PlantName', '$top=20', '$format=json'];
        if (q) {
            parts.push(`$filter=${encodeURIComponent(searchFilter(q, { Plant: 4, PlantName: 30 }))}`);
        }
        const res = await this._http.get(`${PLANT_VH_URL}?${parts.join('&')}`);
        const rows = (res?.data?.d?.results || []).map((r) => ({
            code: String(r.Plant || '').trim(),
            name: String(r.PlantName || '').trim()
        })).filter((r) => r.code);
        this._vhCache.set(cacheKey, rows);
        return rows;
    }

    /**
     * Searches SAP Equipment (READ-ONLY) via EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject,
     * filtered by Plant when provided and returning its installed Functional Location.
     *
     * @param {string} [query]
     * @param {string} [plant]
     * @returns {Promise<Array<object>>}
     */
    async searchEquipment(query = '', plant = '') {
        const q = String(query || '').trim();
        const p = String(plant || '').trim().toUpperCase();
        const cacheKey = `equip:${p}:${q.toUpperCase()}`;
        const cached = this._vhCache.get(cacheKey);
        if (cached) return cached;

        let filter = "TechObjIsEquipOrFuncnlLoc eq 'EAMS_EQUI'";
        if (p) {
            const safePlant = odataString(p);
            filter += ` and (MaintenancePlant eq ${safePlant} or MaintenancePlanningPlant eq ${safePlant})`;
        }
        if (q) {
            filter += ` and ${searchFilter(q, { TechnicalObjectLabel: 40, Equipment: 18, TechnicalObjectDescription: 40 })}`;
        }
        const select = [
            'Equipment', 'TechnicalObjectLabel', 'TechnicalObjectDescription',
            'MaintenancePlant', 'MaintenancePlanningPlant',
            'SuperiorTechnicalObjectLabel', 'SuperiorObjIsEquipOrFuncnlLoc', 'SuperiorTechnicalObjectName'
        ].join(',');
        const url = `${TECH_OBJECT_VH_URL}?$filter=${encodeURIComponent(filter)}&$select=${select}&$top=20&$format=json`;
        const res = await this._http.get(url);
        const rows = (res?.data?.d?.results || []).map((r) => {
            const hasFl = r.SuperiorObjIsEquipOrFuncnlLoc === 'EAMS_FL';
            return {
                code: String(r.TechnicalObjectLabel || r.Equipment || '').trim(),
                name: String(r.TechnicalObjectDescription || '').trim(),
                plant: String(r.MaintenancePlant || r.MaintenancePlanningPlant || '').trim(),
                functionalLocation: hasFl ? String(r.SuperiorTechnicalObjectLabel || '').trim() : '',
                functionalLocationName: hasFl ? String(r.SuperiorTechnicalObjectName || '').trim() : ''
            };
        }).filter((r) => r.code);
        this._vhCache.set(cacheKey, rows);
        return rows;
    }

    /**
     * Searches SAP Functional Locations (READ-ONLY) via EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject.
     *
     * @param {string} [query]
     * @param {string} [plant]
     * @returns {Promise<Array<{ code: string, label: string, name: string }>>}
     */
    async searchFunctionalLocations(query = '', plant = '') {
        const q = String(query || '').trim();
        const p = String(plant || '').trim().toUpperCase();
        const cacheKey = `fl:${p}:${q.toUpperCase()}`;
        const cached = this._vhCache.get(cacheKey);
        if (cached) return cached;

        let filter = "TechObjIsEquipOrFuncnlLoc eq 'EAMS_FL'";
        if (p) {
            const safePlant = odataString(p);
            filter += ` and (MaintenancePlant eq ${safePlant} or MaintenancePlanningPlant eq ${safePlant})`;
        }
        if (q) {
            filter += ` and ${searchFilter(q, { TechnicalObjectLabel: 40, TechnicalObjectDescription: 40, TechnicalObject: 40 })}`;
        }
        const url = `${TECH_OBJECT_VH_URL}?$filter=${encodeURIComponent(filter)}&$select=TechnicalObject,TechnicalObjectLabel,TechnicalObjectDescription,MaintenancePlant&$top=20&$format=json`;
        const res = await this._http.get(url);
        const rows = (res?.data?.d?.results || []).map((r) => ({
            code: String(r.TechnicalObject || '').trim(),
            label: String(r.TechnicalObjectLabel || r.TechnicalObject || '').trim(),
            name: String(r.TechnicalObjectDescription || '').trim(),
            plant: String(r.MaintenancePlant || '').trim()
        })).filter((r) => r.code);
        this._vhCache.set(cacheKey, rows);
        return rows;
    }

    /**
     * Lists actually installed SAP Equipment (SuperiorTechnicalObjectLabel != '')
     * via EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject (READ-ONLY).
     */
    async listInstalledEquipment(params = {}) {
        const top = Math.max(1, Math.min(parseInt(params.top, 10) || 25, 200));
        const skip = Math.max(0, parseInt(params.skip, 10) || 0);
        const plant = String(params.plant || '').trim().toUpperCase();
        const q = String(params.searchQuery || '').trim();

        let filter = "TechObjIsEquipOrFuncnlLoc eq 'EAMS_EQUI' and SuperiorTechnicalObjectLabel ne ''";
        if (plant) {
            const safePlant = odataString(plant);
            filter += ` and (MaintenancePlant eq ${safePlant} or MaintenancePlanningPlant eq ${safePlant})`;
        }
        if (q) {
            filter += ` and ${searchFilter(q, { TechnicalObjectLabel: 40, Equipment: 18, TechnicalObjectDescription: 40, SuperiorTechnicalObjectLabel: 40 })}`;
        }
        const select = [
            'Equipment', 'TechnicalObjectLabel', 'TechnicalObjectDescription',
            'MaintenancePlant', 'MaintenancePlanningPlant',
            'SuperiorTechnicalObjectLabel', 'SuperiorTechnicalObjectName', 'SuperiorObjIsEquipOrFuncnlLoc'
        ].join(',');
        const url = `${TECH_OBJECT_VH_URL}?$filter=${encodeURIComponent(filter)}&$select=${select}&$top=${top}&$skip=${skip}&$inlinecount=allpages&$format=json`;
        const res = await this._http.get(url);
        const d = res?.data?.d || {};
        const totalCount = d.__count !== undefined ? parseInt(d.__count, 10) : (d.results || []).length;
        const items = (d.results || []).map((r) => {
            const rawEq = String(r.TechnicalObjectLabel || r.Equipment || '').trim();
            const equipment = /^\d+$/.test(rawEq) ? (rawEq.replace(/^0+/, '') || '0') : rawEq;
            return {
                equipment,
                description: String(r.TechnicalObjectDescription || '').trim(),
                plant: String(r.MaintenancePlant || r.MaintenancePlanningPlant || '').trim(),
                functionalLocation: String(r.SuperiorTechnicalObjectLabel || '').trim(),
                functionalLocationName: String(r.SuperiorTechnicalObjectName || '').trim()
            };
        }).filter((r) => r.equipment);

        return { totalCount, items };
    }

    /**
     * Searches SAP Users (READ-ONLY) via BAPI_USER_GETLIST (cached, client-side filtered).
     *
     * @param {string} [query]
     * @returns {Promise<Array<{ code: string, name: string }>>}
     */
    async searchUsers(query = '') {
        let allUsers = this._vhCache.get('users:all');
        if (!allUsers) {
            // Without WITH_USERNAME SAP leaves every name empty; without MAX_ROWS it returns all users.
            const res = await this._rfc.call('BAPI_USER_GETLIST', { WITH_USERNAME: 'X' });
            allUsers = (res?.USERLIST || []).map((u) => ({
                code: String(u.USERNAME || '').trim(),
                name: String(u.FULLNAME || [u.FIRSTNAME, u.LASTNAME].filter(Boolean).join(' ') || u.USERNAME || '').trim()
            })).filter((u) => u.code);
            this._vhCache.set('users:all', allUsers);
        }

        const q = String(query || '').trim().toUpperCase();
        const filtered = q
            ? allUsers.filter((u) => u.code.toUpperCase().includes(q) || u.name.toUpperCase().includes(q))
            : allUsers;
        return filtered.slice(0, 20);
    }

    /** Name of every notification type (TQ80_T, English). A failed read only costs the names, never the list. */
    async _notificationTypeNames() {
        if (typeof this._rfc?.readTable !== 'function') return PM_NOTIFICATION_TYPES;
        try {
            return await this._vhCache.getOrSet('notificationTypeNames', async () => {
                const rows = await this._rfc.readTable('TQ80_T', ['QMART', 'QMARTX'], ["SPRAS = 'E'"]);
                return Object.fromEntries((rows || []).map((r) => [String(r.QMART || '').trim(), String(r.QMARTX || '').trim()]));
            });
        } catch (err) {
            LOG.warn('Names of the notification types could not be read:', err.message);
            return PM_NOTIFICATION_TYPES;
        }
    }

    /**
     * Lists PM notifications from SAP S/4HANA API_MAINTNOTIFICATION (READ-ONLY).
     *
     * @param {object} [params]
     * @param {string} [params.searchQuery]
     * @param {string} [params.status]
     * @param {string} [params.priority]
     * @param {number} [params.top=25]
     * @param {number} [params.skip=0]
     * @returns {Promise<{ totalCount: number, items: Array<object> }>}
     */
    async listNotifications(params = {}) {
        const top = Math.max(1, Math.min(parseInt(params.top, 10) || 25, 200));
        const skip = Math.max(0, parseInt(params.skip, 10) || 0);

        const clauses = [];
        const status = String(params.status || '').trim();
        if (status) clauses.push(`NotifProcessingPhase eq ${odataString(status)}`);

        const priority = String(params.priority || '').trim();
        if (priority) clauses.push(`MaintPriority eq ${odataString(priority)}`);

        const q = String(params.searchQuery || '').trim();
        if (q) {
            clauses.push(searchFilter(q, { MaintenanceNotification: 12, NotificationText: 40, TechnicalObjectLabel: 40, FunctionalLocationLabelName: 40, CreatedByUser: 12 }));
        }

        const qsParts = [
            `$select=${NOTIF_LIST_SELECT}`,
            '$orderby=CreationDate desc,CreationTime desc',
            `$top=${top}`,
            `$skip=${skip}`,
            '$inlinecount=allpages',
            '$format=json'
        ];
        if (clauses.length > 0) {
            qsParts.push(`$filter=${encodeURIComponent(clauses.join(' and '))}`);
        }

        const [res, typeNames] = await Promise.all([this._http.get(`${NOTIF_LIST_URL}?${qsParts.join('&')}`), this._notificationTypeNames()]);
        const d = res?.data?.d || {};
        const totalCount = d.__count !== undefined ? parseInt(d.__count, 10) : (d.results || []).length;
        const items = (d.results || []).map((row) => {
            const equip = String(row.TechnicalObjectLabel || row.TechnicalObject || '').trim();
            const fl = String(row.FunctionalLocationLabelName || row.FunctionalLocation || '').trim();
            const techDisplay = [equip, fl].filter(Boolean).join(' / ');
            return {
                notificationNumber: String(row.MaintenanceNotification || '').trim(),
                notificationType: String(row.NotificationType || '').trim(),
                notificationTypeName: typeNames[String(row.NotificationType || '').trim()] || '',
                description: String(row.NotificationText || '').trim(),
                equipment: equip,
                functionalLocation: fl,
                technicalObjectDisplay: techDisplay,
                technicalObjectDesc: String(row.TechnicalObjectDescription || '').trim(),
                plant: String(row.MaintenancePlanningPlant || '').trim(),
                plantName: String(row.PlantName || '').trim(),
                priority: String(row.MaintPriority || '').trim(),
                priorityText: String(row.MaintPriorityDesc || row.MaintPriority || '').trim(),
                status: String(row.NotifProcessingPhase || '').trim(),
                statusText: String(row.NotifProcessingPhaseDesc || row.NotifProcessingPhase || '').trim(),
                createdDate: _parseODataDate(row.CreationDate),
                createdTime: _parseEdmTime(row.CreationTime),
                createdBy: String(row.CreatedByUser || '').trim(),
                reportedBy: String(row.ReportedByUser || '').trim()
            };
        });

        const names = await readUserNames(this._rfc, items.map((item) => item.createdBy), this._creatorCache);
        items.forEach((item) => { item.createdByName = names.get(item.createdBy) || item.createdBy; });
        return { totalCount, items };
    }

    async _callNotificationFunction(notificationNumber, functionImport) {
        const num = String(notificationNumber || '').trim().replace(/^0+/, '');
        if (!num) {
            throw Object.assign(new Error('Notification number is required.'), { status: 400, $sanitize: false });
        }
        const safeKey = encodeURIComponent(`'${num.replace(/'/g, "''")}'`);
        const url = `/sap/opu/odata/sap/API_MAINTNOTIFICATION/${functionImport}?MaintenanceNotification=${safeKey}&$format=json`;
        const res = await this._http.post(url, {});
        const row = res && res.data && res.data.d ? res.data.d : {};
        return {
            notificationNumber: String(row.MaintenanceNotification || num).trim(),
            status: String(row.NotifProcessingPhase || '').trim(),
            statusText: String(row.NotifProcessingPhaseDesc || '').trim()
        };
    }

    async setInProcess(notificationNumber) {
        return this._callNotificationFunction(notificationNumber, 'SetMaintNotifToInProcess');
    }

    async completeNotification(notificationNumber) {
        return this._callNotificationFunction(notificationNumber, 'CompleteMaintNotification');
    }
}

module.exports = MaintenanceNotificationAdapter;
