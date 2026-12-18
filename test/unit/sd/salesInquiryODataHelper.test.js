'use strict';

const helper = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryODataHelper');

describe('srv/integration/s4hana/sd/sales-inquiry/salesInquiryODataHelper', () => {
  test('_formatODataV2Literal handles null, boolean, number, Date, /Date(...)/, and single-quote escaping', () => {
    expect(helper._formatODataV2Literal(null)).toBe('null');
    expect(helper._formatODataV2Literal(true)).toBe('true');
    expect(helper._formatODataV2Literal(false)).toBe('false');
    expect(helper._formatODataV2Literal(42)).toBe('42');
    expect(helper._formatODataV2Literal(new Date('2026-12-18T10:00:00.000Z'))).toBe("datetime'2026-12-18T10:00:00'");
    expect(helper._formatODataV2Literal('/Date(1700000000000)/')).toBe('/Date(1700000000000)/');
    expect(helper._formatODataV2Literal("O'Reilly")).toBe("'O''Reilly'");
  });

  test('_cqnOrderByToOData translates strings, objects, and arrays', () => {
    expect(helper._cqnOrderByToOData(null)).toBe('');
    expect(helper._cqnOrderByToOData(' SalesOrder desc ')).toBe('SalesOrder desc');
    expect(helper._cqnOrderByToOData([
      { ref: ['SalesOrders', 'SalesOrder'], sort: 'desc' },
      { val: 'CreationDate' },
      'Customer asc'
    ])).toBe('SalesOrder desc, CreationDate, Customer asc');
  });

  test('_cqnWhereToODataFilter translates strings, dictionaries, refs, ops, and OData functions', () => {
    expect(helper._cqnWhereToODataFilter('')).toBe('');
    expect(helper._cqnWhereToODataFilter(" SalesOrder eq '1' ")).toBe("SalesOrder eq '1'");
    expect(helper._cqnWhereToODataFilter({ SalesOrganization: '1000', Skip: undefined })).toBe("SalesOrganization eq '1000'");
    expect(helper._cqnWhereToODataFilter([
      '(', { ref: ['SalesOrders', 'Customer'] }, '=', { val: 'C1' }, 'and', { ref: ['Amount'] }, '!=', { val: 0 }, ')',
      'or', { func: 'contains', args: [{ ref: ['SalesOrders', 'Name'] }, { val: 'pump' }] },
      'or', { func: 'startswith', args: [{ ref: ['Code'] }, { val: 'A' }] },
      'or', { func: 'endswith', args: [{ ref: ['Code'] }, { val: 'Z' }] }
    ])).toBe("(Customer eq 'C1' and Amount ne 0) or substringof('pump', Name) or startswith(Code, 'A') or endswith(Code, 'Z')");
  });

  test('_cqnWhereToODataFilter handles single-node objects, nested arrays, unknown funcs, and primitives', () => {
    expect(helper._cqnWhereToODataFilter({ func: 'substringof', args: ['pump', { ref: ['Name'] }] })).toBe("substringof('pump', Name)");
    expect(helper._cqnWhereToODataFilter([
      null,
      [{ ref: ['A'] }, '=', 5],
      'or',
      { func: 'tolower', args: [{ ref: ['B'] }, 10] },
      '=',
      true,
      'customOp'
    ])).toBe('(A eq 5) or tolower(B, 10) eq true customOp');
  });
});
