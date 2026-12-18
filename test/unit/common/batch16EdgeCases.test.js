'use strict';

const { extractRuntimeRoles, resolveRoles } = require('../../../srv/auth/authorization/roleResolver');
const { PRINCIPAL_STATUS } = require('../../../srv/auth/authorization/identityResolver');
const { mapS4Error, SAP_NOT_AUTHORIZED_MESSAGE } = require('../../../srv/integration/s4hana/S4ErrorMapper');
const { loadRoleMap, mapRoles } = require('../../../srv/auth/sapRoleMapper');

describe('Batch 16: roleResolver, S4ErrorMapper, sapRoleMapper edge cases', () => {
  test('roleResolver covers object roles, runtime/hybrid/database modes, and invalid assignments', async () => {
    expect(extractRuntimeRoles(null)).toEqual([]);
    expect(extractRuntimeRoles({ roles: { Viewer: true, Admin: false }, is: () => false })).toEqual(['Viewer']);

    const rt = await resolveRoles({
      req: { user: { roles: ['Viewer'] } },
      source: 'runtime'
    });
    expect(rt).toMatchObject({ effectiveRoles: ['Viewer'], roleSource: 'runtime', dbAssignmentsAvailable: false });

    const hyb = await resolveRoles({
      req: { user: { roles: ['Viewer'] } },
      identity: { principalStatus: PRINCIPAL_STATUS.RESOLVED, principalId: 'U1' },
      readUserRoles: async () => [
        { roleCode: 'SalesManager', status: 'ACTIVE' },
        { code: 'SalesManager', status: 'ACTIVE' }, // duplicate
        { roleCode: 'Admin', status: 'REVOKED' }, // ineffective
        42,
        '  '
      ],
      source: 'hybrid'
    });
    expect(hyb.effectiveRoles).toEqual(['SalesManager', 'Viewer']);
    expect(hyb.dbAssignmentsAvailable).toBe(true);
  });

  test('S4ErrorMapper covers XML/JSON code extraction, 428, 405, 501, 403 empty, 500 tech, and SADL/OBJREF', () => {
    const xmlErr = new Error('<error><code>Z_ERR</code><message><![CDATA[XML fail]]></message></error>');
    expect(mapS4Error(xmlErr)).toMatchObject({ code: 'Z_ERR', message: 'XML fail' });

    const jsonErr = new Error('prefix {"error":{"code":"Z_JSON","message":{"value":"JSON fail"}}}');
    expect(mapS4Error(jsonErr)).toMatchObject({ code: 'Z_JSON', message: 'JSON fail' });

    expect(mapS4Error({ message: 'precondition required', response: { status: 428 } })).toMatchObject({
      status: 428,
      code: 'PRECONDITION_REQUIRED',
      message: expect.stringContaining('If-Match')
    });
    expect(mapS4Error({ message: 'nope', response: { status: 405 } })).toMatchObject({ status: 405, code: 'METHOD_NOT_ALLOWED' });
    expect(mapS4Error({ message: 'nope', response: { status: 501 } })).toMatchObject({ status: 501, code: 'NOT_IMPLEMENTED' });
    expect(mapS4Error({ message: 'teapot', response: { status: 418 } })).toMatchObject({ status: 418 });
    expect(mapS4Error({ message: 'Forbidden', response: { status: 403 } })).toMatchObject({ status: 403, message: SAP_NOT_AUTHORIZED_MESSAGE });
    expect(mapS4Error({ message: 'tech', response: { status: 499, data: { error: { code: '/IWBEP/CX_MGW_TECH_EXCEPTION' } } } })).toMatchObject({ status: 500 });
    expect(mapS4Error({ message: 'OBJECTS_OBJREF_NOT_ASSIGNED_NO' }).message).toContain('DEPRECATED');
    expect(mapS4Error({ message: 'CX_SADL_ENTITY_CUD_DISABLED' }).message).toContain('disabled');
    expect(mapS4Error({ message: 'All SAP strategies exhausted: details' })).toMatchObject({ status: 422 });
  });

  test('sapRoleMapper covers loadRoleMap validation branches and mapRoles admin claim warning', () => {
    expect(loadRoleMap('/nonexistent.json', { readFileSync: () => { throw new Error('EACCES'); } })).toBeNull();
    expect(() => loadRoleMap('/a.json', { readFileSync: () => '[]' })).toThrow(/must be a JSON object/);
    expect(() => loadRoleMap('/a.json', { readFileSync: () => '{"ZROLE":"Viewer"}' })).toThrow(/must be an array/);
    expect(() => loadRoleMap('/a.json', { readFileSync: () => '{"zrole":["Viewer"]}' })).toThrow(/upper case/);
    expect(() => loadRoleMap('/a.json', { readFileSync: () => '{"ZROLE":["SalesManager"]}' })).toThrow(/explicit read-only override/);

    expect(mapRoles('ALICE', ['Z_ADMIN', 'Z_VIEW'], { Z_ADMIN: ['Admin'], Z_VIEW: ['Viewer'] })).toEqual(['Viewer']);
  });
});
