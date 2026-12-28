'use strict';

const cds = require('@sap/cds');
const { odataString } = require('../../common/filterUtils');

// SAP refuses a whole read (HTTP 400 "Reduce search term length") when one substringof() term is longer than its field.
// Such a field cannot contain the term, so it is left out. When no field is left, nothing matches: a key is never empty.

/**
 * OData V2 $filter for "one of these fields contains the term".
 *
 * @param {string} term
 * @param {Object<string, number>} fields - field name: MaxLength in the SAP $metadata; the first field is never empty in SAP
 * @returns {string}
 */
function searchFilter(term, fields) {
  const names = Object.keys(fields).filter((name) => term.length <= fields[name]);
  if (!names.length) return `${Object.keys(fields)[0]} eq ''`;
  return `(${names.map((name) => `substringof(${odataString(term)},${name})`).join(' or ')})`;
}

/** The entity a CAP query reads, following navigation steps such as PurchaseOrders(...)/to_Items. */
function _entityOf(query, definitions) {
  const steps = (query.SELECT.from?.ref || []).map((step) => step.id || step);
  return steps.slice(1).reduce((entity, step) => definitions[entity?.elements?.[step]?.target], definitions[steps[0]]);
}

/**
 * The same query with every contains() that is longer than its field replaced by a condition no row meets.
 *
 * @param {Object} query - CAP query; never changed, because CAP shares it
 * @returns {Object}
 */
function fitSearchTerms(query) {
  const where = query?.SELECT?.where;
  if (!Array.isArray(where)) return query;
  const entity = _entityOf(query, cds.model?.definitions || {});
  const key = entity && Object.keys(entity.keys || {})[0];
  if (!key) return query;

  let changed = false;
  const fit = (token) => {
    if (Array.isArray(token?.xpr)) return { ...token, xpr: token.xpr.map(fit) };
    if (token?.func !== 'contains') return token;
    const [field, term] = token.args || [];
    const length = entity.elements[field?.ref?.at(-1)]?.length;
    if (!length || String(term?.val ?? '').length <= length) return token;
    changed = true;
    return { xpr: [{ ref: [key] }, '=', { val: '' }] };
  };
  const fitted = where.map(fit);
  if (!changed) return query;
  const copy = cds.ql.clone(query);
  copy.SELECT.where = fitted;
  return copy;
}

module.exports = { searchFilter, fitSearchTerms };
