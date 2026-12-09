'use strict';

/**
 * F-06 (2026-12-09): in hybrid mode the role middleware filled the 'db-roles' catalogue cache through a reader that
 * did not exist (readers.readActiveRoles). Every cache miss, including the first request after the entry expired,
 * threw inside the middleware; the catch left the user with no roles at all.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const {
  applyDatabaseUserRolesMiddleware,
  prepareAuthorizationDatabase
} = require('../../../../srv/auth/authorization/capEnforcer');
const { AuthorizationCache, resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');
const TTL_MS = 1000;

async function createIsolatedDb(tmpDir) {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await cds.connect.to({
    kind: 'sqlite',
    impl: sqliteService,
    model,
    credentials: { url: path.join(tmpDir, 'hybrid-cache.sqlite') }
  });
  for (const ddl of cds.compile(model).to.sql({ dialect: 'sqlite' })) {
    await db.run(ddl);
  }
  await prepareAuthorizationDatabase(db);
  return db;
}

function viewerRequest() {
  return { user: new cds.User({ id: 'hybrid.viewer@corp.com', roles: { Viewer: 1 }, attr: { user_uuid: 'xsuaa-hybrid-uuid' } }) };
}

describe('hybrid role source: role catalogue cache miss and expiry (F-06)', () => {
  let tmpDir;
  let db;
  let savedRoleSource;

  beforeEach(async () => {
    savedRoleSource = process.env.APP_USER_ROLE_SOURCE;
    resetSharedAuthorizationCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hybrid-cache-'));
    db = await createIsolatedDb(tmpDir);
    process.env.APP_USER_ROLE_SOURCE = 'hybrid';
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (savedRoleSource === undefined) delete process.env.APP_USER_ROLE_SOURCE;
    else process.env.APP_USER_ROLE_SOURCE = savedRoleSource;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('keeps the token role mapped on the first request and again after the catalogue entry expires', async () => {
    const cache = new AuthorizationCache({ defaultTtlMs: TTL_MS });
    const mw = applyDatabaseUserRolesMiddleware({ db, cache });
    let clock = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => clock);

    // 1. Cold cache: the catalogue is read from the Role table.
    const first = viewerRequest();
    await mw(first, {}, () => {});
    expect(first.user.is('Viewer')).toBe(true);
    const catalogue = cache.get('db-roles', '__catalog__', 'active');
    expect(Array.isArray(catalogue)).toBe(true);
    expect(catalogue).toContain('Viewer');
    expect(new Set(catalogue).size).toBe(catalogue.length);

    // 2. The entry expires: the next request must read the catalogue again, not lose every role.
    clock += TTL_MS + 1;
    expect(cache.get('db-roles', '__catalog__', 'active')).toBeUndefined();
    const second = viewerRequest();
    await mw(second, {}, () => {});
    expect(second.user.is('Viewer')).toBe(true);
    expect(cache.get('db-roles', '__catalog__', 'active')).toEqual(catalogue);
  });
});
