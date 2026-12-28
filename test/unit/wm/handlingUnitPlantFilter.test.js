'use strict';

const HandlingUnitAdapter = require('../../../srv/integration/s4hana/wm/HandlingUnitAdapter');

// SAP leaves plant and storage location empty on most headers and keeps them on the items (live 2026-12-28: 17,345 of 18,323).
const HEADERS = [
  { HandlingUnitExternalID: '5', Warehouse: '', Plant: '', StorageLocation: '', HandlingUnitProcessStatus: 'A' },
  { HandlingUnitExternalID: '4', Warehouse: '', Plant: '1110', StorageLocation: '', HandlingUnitProcessStatus: 'B' },
  { HandlingUnitExternalID: '3', Warehouse: '', Plant: '1120', StorageLocation: 'CS02', HandlingUnitProcessStatus: 'B' },
  { HandlingUnitExternalID: '2', Warehouse: '', Plant: '', StorageLocation: '', HandlingUnitProcessStatus: 'B' }
];
const ITEMS = [
  { HandlingUnitExternalID: '2', Plant: '1120', StorageLocation: 'FG01' },
  { HandlingUnitExternalID: '3', Plant: '1110', StorageLocation: 'CS02' }, // the header says 1120 and wins
  { HandlingUnitExternalID: '4', Plant: '1110', StorageLocation: 'CS02' },
  { HandlingUnitExternalID: '5', Plant: '1110', StorageLocation: 'CS02' }
];

/** Answers like SAP: $filter by handling unit number, $skip/$top paging, $inlinecount. */
function setup({ headers = HEADERS, headerCount } = {}) {
  const calls = [];
  const client = {
    get: async (path, { query } = {}) => {
      const q = Object.fromEntries(query.split('&').map((p) => [p.slice(0, p.indexOf('=')), decodeURIComponent(p.slice(p.indexOf('=') + 1))]));
      calls.push({ path, q });
      if (path.includes('I_HandlingUnitStatus') || path.includes('Stat')) return { data: { d: { results: [] } } };
      const isItem = path.includes('I_HandlingUnitItemCombined');
      const ids = [...(q.$filter || '').matchAll(/HandlingUnitExternalID eq '(\w+)'/g)].map((m) => m[1]);
      const rows = (isItem ? ITEMS : headers).filter((r) => !ids.length || ids.includes(r.HandlingUnitExternalID));
      const skip = Number(q.$skip || 0);
      return { data: { d: { __count: String((!isItem && headerCount) || rows.length), results: rows.slice(skip, skip + Number(q.$top)) } } };
    },
    getText: jest.fn()
  };
  return { a: new HandlingUnitAdapter({ client }), calls, client };
}
const ids = (r) => r.Items.map((i) => i.HandlingUnitExternalID);

describe('handling units by plant and storage location', () => {
  it.each([
    [{ plant: '1110' }, ['5', '4']],
    [{ storageLocation: 'CS02' }, ['5', '4', '3']],
    [{ plant: '1110', storageLocation: 'CS02' }, ['5', '4']],
    [{ plant: '1120' }, ['3', '2']],
    [{ allowedPlants: ['1120'], storageLocation: 'CS02' }, ['3']],
    [{ plant: '1130' }, []]
  ])('%j finds units by the header value or, when that is empty, by the item', async (input, expected) => {
    const r = await setup().a.list(input);
    expect(ids(r)).toEqual(expected);
    expect(r).toMatchObject({ SapCount: expected.length, Truncated: false });
  });

  it('shows the plant and storage location the unit was found by', async () => {
    const r = await setup().a.list({ plant: '1110', handlingUnitExternalID: '5' });
    expect(r.Items).toEqual([expect.objectContaining({ HandlingUnitExternalID: '5', Plant: '1110', StorageLocation: 'CS02' })]);
  });

  it('counts every match but reads full rows for `limit` units only', async () => {
    const { a, calls } = setup();
    const r = await a.list({ plant: '1110', limit: 1 });
    expect(r).toMatchObject({ TotalCount: 1, SapCount: 2, Truncated: true });
    expect(calls.at(-1).q.$filter).toBe("HandlingUnitExternalID eq '5'");
  });

  it('reads all pages, and refuses an incomplete answer instead of showing a shorter list', async () => {
    const headers = Array.from({ length: 5001 }, (_, i) => ({ ...HEADERS[1], HandlingUnitExternalID: String(9000 + i) }));
    const all = await setup({ headers }).a.list({ plant: '1110', limit: 1 });
    expect(all.SapCount).toBe(5001);
    await expect(setup({ headerCount: 9 }).a.list({ plant: '1110' })).rejects.toMatchObject({ status: 502 });
  });

  it('the status tiles of a user with a plant limit count the same units as the list', async () => {
    const { a, client } = setup();
    a.hierarchyKpiReader.valueHelp = async () => ({ Items: [{ key: 'A', text: 'Planned' }, { key: 'B', text: 'Active' }] });
    const r = await a.statusKpis({ allowedPlants: ['1110'] });
    expect(r).toEqual({ Total: 2, Items: [{ code: 'A', name: 'Planned', count: 1 }, { code: 'B', name: 'Active', count: 1 }] });
    expect(await a.statusKpis({ allowedPlants: [] })).toMatchObject({ Total: 0 });
    expect(client.getText).not.toHaveBeenCalled();
  });
});
