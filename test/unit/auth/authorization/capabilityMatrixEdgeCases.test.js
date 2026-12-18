'use strict';

const {
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities
} = require('../../../../srv/authorization/sapCapabilityMatrix');

describe('sapCapabilityMatrix legacy/Viewer fallback edge cases', () => {
  test('deriveCapabilitiesForSapRole respects Viewer-only roleMap when no write role derived', () => {
    const warnings = [];
    const grants = deriveCapabilitiesForSapRole({
      agrName: 'Z_VIEWER_ROLE',
      entries: [],
      tcodes: [],
      gatewayServices: [],
      orgScope: { dimensions: { PLANT: ['1120'] } },
      roleMap: { Z_VIEWER_ROLE: ['Viewer'] },
      warnings
    });
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ roleCode: 'Viewer', externalRoleName: 'Z_VIEWER_ROLE' });
    expect(warnings).toEqual([]);
  });

  test('deriveUserCapabilities uses legacy roleMap fallback when capability reader is absent', () => {
    const res = deriveUserCapabilities({
      validEntries: [{ name: 'Z_VIEWER_ROLE' }, { name: 'Z_NO_SCOPE' }],
      agrScopeMap: new Map([
        ['Z_VIEWER_ROLE', { dimensions: { PLANT: ['1120'] } }],
        ['Z_NO_SCOPE', { dimensions: {} }]
      ]),
      roleMap: {
        Z_VIEWER_ROLE: ['Viewer'],
        Z_NO_SCOPE: ['Viewer']
      },
      hasCapabilityReader: false
    });

    expect(res.roles.map((r) => r.roleCode)).toEqual(['Viewer']);
    expect(res.warnings).toContain('SCOPE_UNRESOLVED:Z_NO_SCOPE->Viewer');
  });
});
