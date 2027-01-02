'use strict';

const LOG = require('../../../common/logger')('pm-creator-names');
const { odataString } = require('../../../common/filterUtils');

const NOTIFICATION_URL = '/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification';
const NOTIFICATION_CHUNK = 50;
// The scheduling of maintenance plans (report RISTRA20) writes IP10 and the date as creator of an order, not a user (live 2026-12-31).
const SCHEDULED_CREATOR = /^IP\d{10}$/;

const plainNumber = (value) => String(value || '').trim().replace(/^0+/, '');
const isScheduled = (creator) => SCHEDULED_CREATOR.test(creator || '');

/** Full names of SAP users. Read as the connection user, only for the IDs given. A user without a name, or a failed read, is missing. */
async function readUserNames(rfc, userIds, cache) {
    const ids = [...new Set(userIds.filter(Boolean))];
    const missing = ids.filter((id) => cache.get(`name:${id}`) === undefined);
    if (missing.length && typeof rfc?.readTable === 'function') {
        try {
            const where = missing.map((id, i) => `${i ? 'OR ' : ''}BNAME = '${id.replace(/'/g, "''")}'`);
            const rows = await rfc.readTable('USER_ADDR', ['BNAME', 'NAME_TEXTC'], where, 0, 0, false, { allowSystemCredentials: true });
            const names = new Map((rows || []).map((r) => [String(r.BNAME || '').trim(), String(r.NAME_TEXTC || '').trim()]));
            missing.forEach((id) => cache.set(`name:${id}`, names.get(id) || ''));
        } catch (err) {
            LOG.warn(`Names of the creators could not be read: ${err?.message || err}`);
        }
    }
    return new Map(ids.map((id) => [id, cache.get(`name:${id}`)]).filter(([, name]) => name));
}

/** Creators of notifications, by number without leading zeros. Read with the rights of the signed-in user. */
async function readNotificationCreators(client, numbers, cache) {
    const wanted = [...new Set(numbers.map(plainNumber).filter(Boolean))];
    const missing = wanted.filter((no) => cache.get(`notification:${no}`) === undefined);
    const chunks = [];
    for (let i = 0; i < missing.length; i += NOTIFICATION_CHUNK) chunks.push(missing.slice(i, i + NOTIFICATION_CHUNK));
    await Promise.all(chunks.map(async (chunk) => {
        const filter = chunk.map((no) => `MaintenanceNotification eq ${odataString(no.padStart(12, '0'))}`).join(' or ');
        try {
            const res = await client.get(`${NOTIFICATION_URL}?$select=MaintenanceNotification,CreatedByUser&$top=${chunk.length}&$filter=${encodeURIComponent(filter)}&$format=json`);
            (res?.data?.d?.results || []).forEach((row) => {
                cache.set(`notification:${plainNumber(row.MaintenanceNotification)}`, String(row.CreatedByUser || '').trim());
            });
        } catch (err) {
            LOG.warn(`Creators of the linked notifications could not be read: ${err?.message || err}`);
        }
    }));
    return new Map(wanted.map((no) => [no, cache.get(`notification:${no}`)]));
}

/**
 * Name of the creator of each order, in the order of the rows. An order from maintenance plan scheduling gets the creator of
 * the notification SAP made in the same run; '' when that one is not known. A user without a name keeps the user ID.
 *
 * @param {{ rfc: object, client: object, cache: object }} sap
 * @param {Array<{ createdByUser: string, maintenanceNotification: string }>} orders
 * @returns {Promise<string[]>}
 */
async function orderCreatorNames({ rfc, client, cache }, orders) {
    const notificationCreators = await readNotificationCreators(client,
        orders.filter((o) => isScheduled(o.createdByUser)).map((o) => o.maintenanceNotification), cache);
    const users = orders.map((o) => {
        const user = isScheduled(o.createdByUser) ? notificationCreators.get(plainNumber(o.maintenanceNotification)) : o.createdByUser;
        return isScheduled(user) ? '' : user || '';
    });
    const names = await readUserNames(rfc, users, cache);
    return users.map((user) => names.get(user) || user);
}

/** Searches SAP Users (READ-ONLY) via BAPI_USER_GETLIST, cached and filtered client-side. */
async function searchSapUsers(rfc, cache, query = '') {
    let allUsers = cache.get('users:all');
    if (!allUsers) {
        // Without WITH_USERNAME SAP leaves every name empty; without MAX_ROWS it returns all users.
        const res = await rfc.call('BAPI_USER_GETLIST', { WITH_USERNAME: 'X' });
        allUsers = (res?.USERLIST || []).map((u) => ({
            code: String(u.USERNAME || '').trim(),
            name: String(u.FULLNAME || [u.FIRSTNAME, u.LASTNAME].filter(Boolean).join(' ') || u.USERNAME || '').trim()
        })).filter((u) => u.code);
        cache.set('users:all', allUsers);
    }

    const q = String(query || '').trim().toUpperCase();
    const filtered = q
        ? allUsers.filter((u) => u.code.toUpperCase().includes(q) || u.name.toUpperCase().includes(q))
        : allUsers;
    return filtered.slice(0, 20);
}

module.exports = { orderCreatorNames, readUserNames, searchSapUsers, isScheduled, plainNumber };
