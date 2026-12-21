'use strict';

const cds = require('@sap/cds');
const { resolveDbScope } = require('../../../srv/auth/authorization/scopeResolver');
const { setDbScope, hasDbDimension, clearDbScope } = require('../../../srv/auth/dbScopeContext');
const { isUnrestricted, findPlantOutside, assertOrderInScope } = require('../../../srv/pm/maintenance-order/orderPlantScope');

/** A MaintenanceUser with the given database scope rows, resolved as a request resolves them. attrPlants: plants of any role. */
async function userWith(scopes, attrPlants) {
    const user = new cds.User({ id: 'pm', roles: ['MaintenanceUser'], attr: attrPlants ? { Plant: attrPlants } : {} });
    const rows = Object.entries(scopes).flatMap(([dimension, codes]) => codes.map((code) => (
        { dimension, code, role_code: 'MaintenanceUser', status: 'ACTIVE', source: 'SAP_SYNC' })));
    const resolved = await resolveDbScope({ roles: ['MaintenanceUser'], principalId: 'PM', readRoleScopes: async () => [], readUserScopes: async () => rows });
    const plant = resolved.dimensions.PLANT;
    setDbScope(user, { plants: plant && !plant.unrestricted ? plant.codes : null, warehouses: null, dimensions: resolved.dimensions });
    return user;
}

describe('plants of a maintenance order', () => {
    // [case, scopes, attribute plants, planning plant, maintenance plant, plant outside]
    test.each([
        ['maintenance and planning plant held', { MAINT_PLANT: ['1120'], WORK_PLANT: ['1130'] }, null, '1130', '1120', undefined],
        ['every planning plant, own maintenance plant', { MAINT_PLANT: ['1120'], WORK_PLANT: ['*'] }, null, '1130', '1120', undefined],
        ['every planning plant does not open every maintenance plant', { MAINT_PLANT: ['1120'], WORK_PLANT: ['*'] }, null, '1130', '1130', '1130'],
        ['other planning plant', { MAINT_PLANT: ['*'], WORK_PLANT: ['1120'] }, null, '1130', '1120', '1130'],
        ['plants of another role neither open nor close', { MAINT_PLANT: ['1120'], WORK_PLANT: ['1120'] }, ['1130'], '1120', '1120', undefined],
        ['"*" of another role does not open', { MAINT_PLANT: ['1120'], WORK_PLANT: ['1120'] }, ['*'], '1130', '1130', '1130'],
        ['own PLANT value still limits', { PLANT: ['1130'], MAINT_PLANT: ['*'], WORK_PLANT: ['*'] }, ['1130'], '1120', '1120', '1120'],
        ['only a planning plant value: PLANT decides', { WORK_PLANT: ['*'] }, null, '1120', '1120', '1120'],
        ['PLANT only, as before', { PLANT: ['1120'] }, ['1120'], '1120', '1120', undefined],
        ['missing maintenance plant', { MAINT_PLANT: ['1120'], WORK_PLANT: ['1120'] }, null, '1120', '', '(none)']
    ])('%s', async (_name, scopes, attrPlants, planning, maintenance, outside) => {
        const user = await userWith(scopes, attrPlants);
        expect(findPlantOutside(user, planning, maintenance)).toBe(outside);
        expect(isUnrestricted(user)).toBe(false);
    });

    test('unrestricted: Admin, and "*" for both plants without a PLANT limit', async () => {
        expect(isUnrestricted(new cds.User({ id: 'a', roles: ['Admin'] }))).toBe(true);
        expect(isUnrestricted(await userWith({ MAINT_PLANT: ['*'], WORK_PLANT: ['*'] }))).toBe(true);
        expect(isUnrestricted(new cds.User({ id: 'n', roles: ['MaintenanceUser'] }))).toBe(false);
    });

    test('an order without plants is refused, and a SAP "not found" is passed on', async () => {
        const user = await userWith({ MAINT_PLANT: ['1120'], WORK_PLANT: ['1120'] });
        await expect(assertOrderInScope(user, async () => null, '1')).rejects.toMatchObject({ status: 503 });
        await expect(assertOrderInScope(user, async () => { throw Object.assign(new Error('x'), { status: 404 }); }, '1')).rejects.toMatchObject({ status: 404 });
    });

    test('hasDbDimension forgets a cleared scope', async () => {
        const user = await userWith({ WORK_PLANT: ['*'] });
        expect([hasDbDimension(user, 'work_plant'), hasDbDimension(user, 'PLANT'), hasDbDimension(null, 'PLANT')]).toEqual([true, false, false]);
        clearDbScope(user);
        expect(hasDbDimension(user, 'WORK_PLANT')).toBe(false);
    });
});
