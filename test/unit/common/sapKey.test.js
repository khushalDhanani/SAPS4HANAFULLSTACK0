'use strict';

const { sapKey, sapKeyOpt, PATTERNS } = require('../../../srv/integration/s4hana/sapKey');

const FIELDS = Object.keys(PATTERNS);
const badRequest = (message) => expect.objectContaining({ status: 400, message });
const thrown = (fn) => { try { fn(); } catch (e) { return e; } return null; };

describe('sapKey: the check before a value goes into an RFC_READ_TABLE condition', () => {
  // One of these passing would let a caller change the condition SAP runs.
  test.each(FIELDS)('%s refuses quotes, spaces, wildcards and line breaks', (field) => {
    for (const bad of ["1'", "1' OR '1' = '1", '1 1', '1%', '1"', '1;', '1(', '1\n1', '1=1', 'Ä1']) {
      expect(thrown(() => sapKey(bad, field))).toEqual(badRequest(`${PATTERNS[field][1]} is missing or invalid`));
    }
  });

  test.each(FIELDS)('%s refuses a missing value and a value longer than any SAP key', (field) => {
    for (const bad of [undefined, null, '', '   ', '1'.repeat(41)]) {
      expect(thrown(() => sapKey(bad, field))).toEqual(badRequest(`${PATTERNS[field][1]} is missing or invalid`));
    }
  });

  test('returns the value trimmed and in upper case, also for a number', () => {
    expect(sapKey(' fg01 ', 'lgort')).toBe('FG01');
    expect(sapKey(4711, 'vbeln')).toBe('4711');
  });

  test('names the caller\'s own label in the message', () => {
    expect(thrown(() => sapKey('x', 'plant', 'Receiving plant'))).toEqual(badRequest('Receiving plant is missing or invalid'));
  });

  test('an unknown field is a program error, never an unchecked value', () => {
    expect(() => sapKey('1', 'nosuchfield')).toThrow("sapKey: unknown field 'nosuchfield'");
  });

  test('sapKeyOpt allows an empty value and checks every other one', () => {
    for (const empty of [undefined, null, '', '  ']) expect(sapKeyOpt(empty, 'batch')).toBe('');
    expect(sapKeyOpt('a1', 'batch')).toBe('A1');
    expect(thrown(() => sapKeyOpt("a'1", 'batch', 'Lot'))).toEqual(badRequest('Lot is missing or invalid'));
  });
});
