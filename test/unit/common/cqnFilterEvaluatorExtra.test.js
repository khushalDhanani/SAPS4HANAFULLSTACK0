'use strict';

const { applyWhere } = require('../../../srv/common/cqnFilterEvaluator');

describe('srv/common/cqnFilterEvaluator (extra branches)', () => {
  const rows = [
    { Name: ' Alpha ', Code: '10', Note: null },
    { Name: 'BETA', Code: '2', Note: 'ok' },
    { Name: 'Gamma', Code: '20', Note: 'ok' }
  ];

  test('supports tolower, toupper, trim, substringof, !=, <>, and numeric vs string comparisons', () => {
    expect(applyWhere(rows, [{ func: 'tolower', args: [{ ref: ['Name'] }] }, '=', { val: 'beta' }])).toEqual([rows[1]]);
    expect(applyWhere(rows, [{ func: 'toupper', args: [{ ref: ['Name'] }] }, '=', { val: 'BETA' }])).toEqual([rows[1]]);
    expect(applyWhere(rows, [{ func: 'trim', args: [{ ref: ['Name'] }] }, '=', { val: 'Alpha' }])).toEqual([rows[0]]);
    expect(applyWhere(rows, [{ func: 'substringof', args: [{ val: 'mm' }, { ref: ['Name'] }] }])).toEqual([rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '!=', { val: '10' }])).toEqual([rows[1], rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '<>', { val: '2' }])).toEqual([rows[0], rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '>', { val: 5 }])).toEqual([rows[0], rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '>=', { val: 10 }])).toEqual([rows[0], rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '<', { val: 10 }])).toEqual([rows[1]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, '<=', { val: 10 }])).toEqual([rows[0], rows[1]]);
  });

  test('supports not, parentheses, xpr, nested arrays, null comparisons, and unknown func fallback', () => {
    expect(applyWhere(rows, ['not', { ref: ['Note'] }, 'is', 'null'])).toEqual([rows[1], rows[2]]);
    expect(applyWhere(rows, ['(', { ref: ['Code'] }, '=', { val: '2' }, ')'])).toEqual([rows[1]]);
    expect(applyWhere(rows, [{ xpr: [{ ref: ['Code'] }, '=', { val: '20' }] }])).toEqual([rows[2]]);
    expect(applyWhere(rows, [[{ ref: ['Code'] }, '=', { val: '2' }]])).toEqual([rows[1]]);
    expect(applyWhere(rows, [{ ref: ['Note'] }, '=', null])).toEqual([rows[0]]);
    expect(applyWhere(rows, [{ func: 'unknownfn', args: [{ ref: ['Name'] }] }])).toEqual(rows);
  });

  test('"in" and "not in" are applied, and the conditions after them are kept', () => {
    const two = { list: [{ val: '10' }, { val: '2' }] };
    expect(applyWhere(rows, [{ ref: ['Code'] }, 'in', two])).toEqual([rows[0], rows[1]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, 'not', 'in', two])).toEqual([rows[2]]);
    expect(applyWhere(rows, [{ ref: ['Code'] }, 'in', two, 'and', { ref: ['Note'] }, '=', { val: 'ok' }])).toEqual([rows[1]]);
  });
});
