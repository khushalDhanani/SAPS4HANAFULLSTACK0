'use strict';

const { odataString } = require('../../../common/filterUtils');
const { httpError, inPlantScope, plantClause } = require('./handlingUnitUtils');

const MONITOR = '/sap/opu/odata/sap/C_HANDLINGUNITMONITOR_CDS/HandlingUnit';
const ITEM_COMBINED = '/sap/opu/odata/sap/C_HANDLINGUNITMONITOR_CDS/I_HandlingUnitItemCombined';
const SCAN_PAGE = 5000;
const PARALLEL = 4;

/** Runs `task` for every entry, a few at a time; the answers keep the order of the entries. */
async function inParallel(entries, task) {
  const answers = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, entries.length) }, async () => {
    while (next < entries.length) {
      const i = next++;
      answers[i] = await task(entries[i]);
    }
  }));
  return answers;
}

/** All rows of a read. An incomplete read is an error, not a shorter list. */
async function readAll(results, path, { filter, ...params }, context) {
  const page = (skip) => results(path, {
    ...params, ...(filter ? { $filter: filter } : {}), $top: SCAN_PAGE, $skip: skip, $inlinecount: 'allpages', $format: 'json'
  }, context);
  const first = await page(0);
  const total = Number(first.__count || 0);
  const skips = [];
  for (let skip = SCAN_PAGE; skip < total; skip += SCAN_PAGE) skips.push(skip);
  const rows = [first, ...await inParallel(skips, page)].flatMap((d) => d.results || []);
  if (rows.length < total) throw httpError(502, 'SAP did not return all handling units. Try again.');
  return rows;
}

/**
 * Keys of the handling units in the given plants and storage location, newest first. Read-only.
 * SAP keeps both on the items for most units and leaves them empty on the header, and it cannot filter headers by item,
 * so headers and items are read separately and compared here. A value on the header wins, as in the detail page.
 *
 * @param {Function} results - (path, params, context) => OData V2 `d`
 * @param {Object} input
 * @param {string[]|null} input.plants - plant codes; null for every plant
 * @param {string} [input.storageLocation]
 * @param {string} [input.handlingUnit]
 * @param {string[]} [input.filter] - further conditions on the header
 * @returns {Promise<Array<{HandlingUnitExternalID: string, Warehouse: string, Plant: string, StorageLocation: string, HandlingUnitProcessStatus: string}>>}
 */
async function findByPlant(results, { plants, storageLocation = '', handlingUnit = '', filter = [] }) {
  const id = handlingUnit ? `HandlingUnitExternalID eq ${odataString(handlingUnit)}` : '';
  // "or": an item can supply one of the two values while the header holds the other.
  const place = [plantClause(plants), storageLocation && `StorageLocation eq ${odataString(storageLocation)}`].filter(Boolean).join(' or ');
  const [headers, items] = await Promise.all([
    readAll(results, MONITOR, {
      $select: 'HandlingUnitExternalID,Warehouse,Plant,StorageLocation,HandlingUnitProcessStatus',
      $orderby: 'CreationDateTime desc,HandlingUnitExternalID desc',
      filter: [...filter, id].filter(Boolean).join(' and ')
    }, 'Read handling units'),
    readAll(results, ITEM_COMBINED, {
      $select: 'HandlingUnitExternalID,Plant,StorageLocation',
      $orderby: 'HandlingUnitExternalID,HandlingUnitItem',
      filter: [`(${place})`, id].filter(Boolean).join(' and ')
    }, 'Read handling unit items by plant')
  ]);

  const itemsOf = new Map();
  for (const item of items) {
    if (!itemsOf.has(item.HandlingUnitExternalID)) itemsOf.set(item.HandlingUnitExternalID, []);
    itemsOf.get(item.HandlingUnitExternalID).push(item);
  }
  const wanted = (h) => inPlantScope(plants, h.Plant) && (!storageLocation || h.StorageLocation === storageLocation);
  return headers.map((h) => [{}, ...(itemsOf.get(h.HandlingUnitExternalID) || [])]
    .map((item) => ({ ...h, Plant: h.Plant || item.Plant || '', StorageLocation: h.StorageLocation || item.StorageLocation || '' }))
    .find(wanted)).filter(Boolean);
}

module.exports = { findByPlant, inParallel };
