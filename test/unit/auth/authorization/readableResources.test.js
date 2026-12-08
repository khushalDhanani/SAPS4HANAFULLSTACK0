'use strict';

const { readableResources } = require('../../../../srv/auth/authorization/capEnforcer');
const { resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

/**
 * readableResources fails closed. The positive and mixed-role paths run against the real catalogue in
 * test/integration/authorization/userWiseDbEnforcement.test.js (MaintenanceUser dashboard case).
 */
describe('capEnforcer.readableResources (fail-closed paths)', () => {
  afterEach(() => resetSharedAuthorizationCache());

  const RESOURCES = ['PurchaseOrderService', 'MaintenanceOrderService'];

  test('no database: nothing is readable', async () => {
    const out = await readableResources({ req: { user: { id: 'ALICE' } }, resources: RESOURCES, db: null });
    expect([...out]).toEqual([]);
  });

  test.each([
    ['no user', {}],
    ['anonymous user', { user: { id: 'anonymous', _is_anonymous: true } }],
    ['privileged pseudo user', { user: { id: 'privileged', _is_privileged: true } }]
  ])('%s: nothing is readable and the database is not queried', async (_label, req) => {
    const db = { run: jest.fn() };
    const out = await readableResources({ req, resources: RESOURCES, db });
    expect([...out]).toEqual([]);
    expect(db.run).not.toHaveBeenCalled();
  });

  test('a database error yields an empty set instead of an error or a partial grant', async () => {
    const db = { run: jest.fn().mockRejectedValue(new Error('connection lost')), model: { definitions: {} } };
    const out = await readableResources({ req: { user: { id: 'ALICE', roles: { Viewer: 1 } } }, resources: RESOURCES, db });
    expect([...out]).toEqual([]);
  });
});
