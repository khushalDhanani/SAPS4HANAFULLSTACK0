'use strict';

/**
 * Shared constants, error builder, and SQL/RFC formatting helpers for WM Label readers.
 */

const MAKT_LANGUAGE = 'E';
const LIST_MAX_DAYS = 31;
const LIST_MAX_ITEMS = 5000;
const LOOKUP_CHUNK = 50;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const sapDate = (v) => {
  const s = String(v ?? '').trim();
  return /^\d{8}$/.test(s) && s !== '00000000' ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : '';
};

const isoDate = (v) => {
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
};

const quote = (v) => `'${String(v).replace(/'/g, "''")}'`;

const orLines = (prefix, field, values) => values.map((v, i) => `${i ? 'OR' : `${prefix} (`} ${field} = ${quote(v)}`)
  .concat(')');

module.exports = {
  MAKT_LANGUAGE,
  LIST_MAX_DAYS,
  LIST_MAX_ITEMS,
  LOOKUP_CHUNK,
  httpError,
  sapDate,
  isoDate,
  quote,
  orLines,
};
