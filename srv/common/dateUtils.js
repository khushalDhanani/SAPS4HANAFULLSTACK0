/**
 * Shared Date Utilities for SAP S/4HANA Full-Stack
 *
 * Provides robust formatting for SAP date formats (/Date(ms)/, ISO 8601, Date objects, epoch numbers)
 * into ISO YYYY-MM-DD representation.
 */

/**
 * Formats an S/4HANA date representation into an ISO YYYY-MM-DD string.
 *
 * @param {string|number|Date|null|undefined} dateVal - Input date value
 * @param {object} [options]
 * @param {string|null} [options.emptyFallback=null] - Fallback value when input is null, undefined, or empty
 * @returns {string|null} Formatted YYYY-MM-DD or fallback
 */
function formatDateToYMD(dateVal, options = {}) {
  const emptyFallback = options.emptyFallback !== undefined ? options.emptyFallback : null;

  if (dateVal === null || dateVal === undefined || dateVal === '') {
    return emptyFallback;
  }

  let d = null;
  if (typeof dateVal === 'string') {
    const trimmed = dateVal.trim();
    if (!trimmed) {
      return emptyFallback;
    }
    // Match /Date(1234567890)/ or /Date(1234567890+0000)/
    const match = /\/Date\((\d+)(?:[+-]\d+)?\)\//.exec(trimmed);
    if (match) {
      d = new Date(parseInt(match[1], 10));
    } else if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.split('T')[0];
    } else if (/^\d{8}(\d{6})?$/.test(trimmed)) {
      // SAP compact YYYYMMDD or YYYYMMDDhhmmss (e.g. 20261003075128)
      const year = trimmed.substring(0, 4);
      const month = trimmed.substring(4, 6);
      const day = trimmed.substring(6, 8);
      return `${year}-${month}-${day}`;
    } else {
      d = new Date(trimmed);
    }
  } else if (dateVal instanceof Date) {
    d = dateVal;
  } else if (typeof dateVal === 'number') {
    d = new Date(dateVal);
  }

  if (!d || isNaN(d.getTime())) {
    return emptyFallback;
  }

  return d.toISOString().split('T')[0];
}

/**
 * Today as YYYY-MM-DD in the server's time zone (TZ, Asia/Kolkata on the self-hosted server).
 * toISOString() gives the UTC day, which is still yesterday until 05:30 IST.
 *
 * @param {Date} [now]
 * @returns {string}
 */
function todayYMD(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

module.exports = {
  formatDateToYMD,
  todayYMD
};
