'use strict';

const {
  sanitizeRolePattern,
  buildFlatOrOptions,
  chunkRoleNames,
  classifyRole,
  listAvailableRoles,
  verifyRoleExistsInCall,
} = require('../../../srv/integration/s4hana/admin/UserRoleCatalogReader');

function makeRfc(handler) {
  return {
    session: (fn) => fn(handler),
  };
}

describe('Unit: UserRoleCatalogReader', () => {
  test('sanitizeRolePattern converts wildcards and blocks invalid characters', () => {
    expect(sanitizeRolePattern('')).toBe('');
    expect(sanitizeRolePattern('z_sales')).toBe('%Z_SALES%');
    expect(sanitizeRolePattern('Z_FIN*')).toBe('Z_FIN%');
    expect(() => sanitizeRolePattern("Z_A' OR 1=1")).toThrow(/invalid characters/i);
    expect(() => sanitizeRolePattern('Z ROLE;DROP')).toThrow(/invalid characters/i);
  });

  test('buildFlatOrOptions stays <= 72 chars per line with leading space on continuation OR lines', () => {
    const names = Array.from({ length: 6 }, (_, i) => `Z_TEST_ROLE_LONG_NAME_${i}`);
    const lines = buildFlatOrOptions('AGR_NAME', names);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(72);
      expect(line).not.toMatch(/[()]/);
    }
    expect(lines[1].startsWith(' OR ')).toBe(true);
    expect(lines.join('')).not.toContain("'OR ");
  });

  test('chunkRoleNames deduplicates, uppercases and chunks names', () => {
    const batches = chunkRoleNames(['z_a', 'Z_A', 'z_b', 'z_c'], 2);
    expect(batches).toEqual([['Z_A', 'Z_B'], ['Z_C']]);
  });

  test('classifyRole distinguishes composite, derived, and single roles', () => {
    expect(classifyRole('', true)).toBe('composite');
    expect(classifyRole('Z_PARENT', true)).toBe('composite');
    expect(classifyRole('Z_PARENT', false)).toBe('derived');
    expect(classifyRole('', false)).toBe('single');
  });

  test('listAvailableRoles searches AGR_DEFINE, enriches English AGR_TEXTS & AGR_AGRS sequentially, and filters roleType', async () => {
    const callOrder = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const call = jest.fn(async (fm, params) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      callOrder.push(params.QUERY_TABLE);
      inFlight--;

      if (params.QUERY_TABLE === 'AGR_DEFINE') {
        expect(params.OPTIONS).toEqual([{ TEXT: "AGR_NAME LIKE '%Z_%'" }]);
        return {
          FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }],
          DATA: [
            { WA: 'Z_COMP| ' },
            { WA: 'Z_DERIVED|Z_MASTER' },
            { WA: 'Z_SINGLE| ' },
          ],
        };
      }
      if (params.QUERY_TABLE === 'AGR_TEXTS') {
        return {
          FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }],
          DATA: [
            { WA: 'Z_COMP|D|00000|Komposit' },
            { WA: 'Z_COMP|E|00000|Composite Role' },
            { WA: 'Z_DERIVED|D|00000|Abgeleitet' },
            { WA: 'Z_SINGLE|E|00001|Ignored second line' },
            { WA: 'Z_SINGLE|E|00000|Single Role' },
          ],
        };
      }
      if (params.QUERY_TABLE === 'AGR_AGRS') {
        return {
          FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'CHILD_AGR' }],
          DATA: [{ WA: 'Z_COMP|Z_SINGLE' }],
        };
      }
      return { DATA: [] };
    });

    const all = await listAvailableRoles(makeRfc(call), { search: 'z_', maxRows: 10 });
    expect(maxInFlight).toBe(1);
    expect(callOrder).toEqual(['AGR_DEFINE', 'AGR_TEXTS', 'AGR_AGRS']);
    expect(all).toEqual([
      { name: 'Z_COMP', description: 'Composite Role', roleType: 'composite', parentRole: '' },
      { name: 'Z_DERIVED', description: 'Abgeleitet', roleType: 'derived', parentRole: 'Z_MASTER' },
      { name: 'Z_SINGLE', description: 'Single Role', roleType: 'single', parentRole: '' },
    ]);

    const onlyComposites = await listAvailableRoles(makeRfc(call), { search: 'z_', maxRows: 10, roleType: 'composite' });
    expect(onlyComposites).toEqual([
      { name: 'Z_COMP', description: 'Composite Role', roleType: 'composite', parentRole: '' },
    ]);
  });

  test('listAvailableRoles returns empty array on TABLE_WITHOUT_DATA and rejects invalid roleType', async () => {
    const emptyRfc = makeRfc(jest.fn().mockRejectedValue(Object.assign(new Error('no data'), { key: 'TABLE_WITHOUT_DATA' })));
    await expect(listAvailableRoles(emptyRfc, { search: 'ZZNONE' })).resolves.toEqual([]);
    await expect(listAvailableRoles(emptyRfc, { roleType: 'bogus' })).rejects.toMatchObject({ status: 400 });
  });

  test('listAvailableRoles preserves 403 NOT_AUTHORIZED table refusals and maps other errors to 502', async () => {
    const forbiddenRfc = makeRfc(jest.fn().mockRejectedValue(Object.assign(new Error('refused'), { status: 403, code: 'SAP_TABLE_NOT_AUTHORIZED' })));
    await expect(listAvailableRoles(forbiddenRfc, {})).rejects.toMatchObject({ status: 403 });

    const brokenRfc = makeRfc(jest.fn().mockRejectedValue(new Error('network drop')));
    await expect(listAvailableRoles(brokenRfc, {})).rejects.toMatchObject({ status: 502 });
  });

  test('verifyRoleExistsInCall returns role metadata, 404 for unknown roles, and 400 for bad names', async () => {
    const call = jest.fn(async (_fm, params) => {
      if (params.QUERY_TABLE === 'AGR_DEFINE') {
        if (params.OPTIONS[0].TEXT.includes('MISSING')) return { DATA: [] };
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_ROLE|' }] };
      }
      if (params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_ROLE|E|00000|Test Role' }] };
      }
      return { DATA: [] };
    });

    await expect(verifyRoleExistsInCall(call, 'z_role')).resolves.toEqual({
      name: 'Z_ROLE',
      description: 'Test Role',
      roleType: 'single',
      parentRole: '',
    });
    await expect(verifyRoleExistsInCall(call, 'MISSING')).rejects.toMatchObject({ status: 404 });
    await expect(verifyRoleExistsInCall(call, 'BAD ROLE!')).rejects.toMatchObject({ status: 400 });
  });
});
