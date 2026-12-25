const { extractFilterParam, extractFilterParams, extractKeyLookup, odataString, applyWhere } = require('../../../srv/common/filterUtils');

describe('Unit: filterUtils', () => {
  describe('extractFilterParam', () => {
    it('should return null for null or missing req or fieldName', () => {
      expect(extractFilterParam(null, 'Plant')).toBeNull();
      expect(extractFilterParam({}, null)).toBeNull();
      expect(extractFilterParam({}, '')).toBeNull();
    });

    it('should extract parameter from req.data', () => {
      const req = { data: { Plant: '1120', Warehouse: '0001' } };
      expect(extractFilterParam(req, 'Plant')).toBe('1120');
      expect(extractFilterParam(req, 'Warehouse')).toBe('0001');
    });

    it('should extract parameter from req.params object', () => {
      const req = { params: [{ Plant: '1010' }] };
      expect(extractFilterParam(req, 'Plant')).toBe('1010');
    });

    it('should extract single primitive key parameter from req.params', () => {
      const req = { params: ['0000000010'] };
      expect(extractFilterParam(req, 'SalesInquiry')).toBe('0000000010');
    });

    it('should extract parameter from req.query.SELECT.where (string token format)', () => {
      const req = {
        query: {
          SELECT: {
            where: ['Plant', '=', '1120', 'and', 'Material', '=', '1000000514']
          }
        }
      };
      expect(extractFilterParam(req, 'Plant')).toBe('1120');
      expect(extractFilterParam(req, 'Material')).toBe('1000000514');
    });

    it('should extract parameter from req.query.SELECT.where (object ref / val format)', () => {
      const req = {
        query: {
          SELECT: {
            where: [
              { ref: ['Warehouse'] },
              '=',
              { val: '0001' },
              'and',
              { ref: ['Plant'] },
              '=',
              { val: '1120' }
            ]
          }
        }
      };
      expect(extractFilterParam(req, 'Warehouse')).toBe('0001');
      expect(extractFilterParam(req, 'Plant')).toBe('1120');
    });

    it('should extract parameter from the raw $filter in the request URL', () => {
      const req = { req: { url: `/Stock?$filter=${encodeURIComponent("Plant eq '1120' and Material eq '1000000514'")}` } };
      expect(extractFilterParam(req, 'Plant')).toBe('1120');
      expect(extractFilterParam(req, 'Material')).toBe('1000000514');
    });

    it('should extract parameter from decoded req.req.url fallback', () => {
      const req = {
        req: {
          url: "/odata/v4/warehouse-management/Warehouses?$filter=Warehouse%20eq%20'0001'"
        }
      };
      expect(extractFilterParam(req, 'Warehouse')).toBe('0001');
    });

    it('should return null when parameter is not found', () => {
      const req = { query: { SELECT: { where: ['Plant', '=', '1120'] } } };
      expect(extractFilterParam(req, 'StorageLocation')).toBeNull();
    });
  });

  describe('a comparison one value cannot stand for', () => {
    const eq = (field, val) => [{ ref: [field] }, '=', { val }];
    const reqOf = (...where) => ({ query: { SELECT: { where } } });

    it.each([
      ['or', reqOf(...eq('Plant', '1110'), 'or', ...eq('Plant', '1120'))],
      ['or with another field', reqOf(...eq('Plant', '1110'), 'or', ...eq('Material', 'M1'))],
      ['nested or', reqOf({ xpr: [...eq('Plant', '1110'), 'or', ...eq('Plant', '1120')] }, 'and', ...eq('Material', 'M1'))],
      ['or in plain parentheses', reqOf('(', ...eq('Plant', '1110'), 'or', ...eq('Plant', '1120'), ')', 'and', ...eq('Material', 'M1'))],
      ['not', reqOf('not', { xpr: eq('Plant', '1110') })],
      ['in', reqOf({ ref: ['Plant'] }, 'in', { list: [{ val: '1110' }, { val: '1120' }] })],
      ['two different values', reqOf(...eq('Plant', '1110'), 'and', ...eq('Plant', '1120'))]
    ])('is refused with 400: %s', (_name, req) => {
      expect(() => extractFilterParam(req, 'Plant')).toThrow(expect.objectContaining({ status: 400, message: expect.stringContaining('Plant') }));
    });

    it('does not affect another field, or the same field in a nested "and"', () => {
      const req = reqOf({ xpr: [...eq('Plant', '1110'), 'or', ...eq('Plant', '1120')] }, 'and', { xpr: [...eq('Material', 'M1'), 'and', { ref: ['Status'] }, '!=', { val: 'C' }] });
      expect(extractFilterParam(req, 'Material')).toBe('M1');
      expect(extractFilterParam(req, 'Status')).toBeNull();
    });

    it('extractKeyLookup gives the key only when the filter is nothing but the key', () => {
      expect(extractKeyLookup(reqOf(...eq('SalesOrder', '1')), 'SalesOrder')).toBe('1');
      expect(extractKeyLookup({ params: [{ SalesOrder: '1' }], query: { SELECT: { one: true } } }, 'SalesOrder')).toBe('1');
      expect(extractKeyLookup(reqOf(...eq('SalesOrder', '1'), 'or', ...eq('SalesOrder', '2')), 'SalesOrder')).toBeNull();
      expect(extractKeyLookup(reqOf(...eq('SalesOrder', '1'), 'and', ...eq('SoldToParty', '3')), 'SalesOrder')).toBeNull();
      expect(extractKeyLookup(reqOf('not', { xpr: eq('SalesOrder', '1') }), 'SalesOrder')).toBeNull();
      expect(extractKeyLookup({}, 'SalesOrder')).toBeNull();
    });
  });

  describe('extractFilterParams', () => {
    it('should extract multiple parameters into an object', () => {
      const req = {
        query: {
          SELECT: {
            where: [
              { ref: ['Material'] }, '=', { val: 'MAT01' },
              'and',
              { ref: ['Plant'] }, '=', { val: '1120' },
              'and',
              { ref: ['StorageLocation'] }, '=', { val: 'CS01' }
            ]
          }
        }
      };
      const params = extractFilterParams(req, ['Material', 'Plant', 'StorageLocation', 'Batch']);
      expect(params).toEqual({
        Material: 'MAT01',
        Plant: '1120',
        StorageLocation: 'CS01',
        Batch: ''
      });
    });
  });

  describe('extractIfMatch', () => {
    const { extractIfMatch } = require('../../../srv/common/filterUtils');

    it('should return null for null, undefined, or primitive non-object inputs', () => {
      expect(extractIfMatch(null)).toBeNull();
      expect(extractIfMatch(undefined)).toBeNull();
      expect(extractIfMatch('W/"123"')).toBeNull();
      expect(extractIfMatch(123)).toBeNull();
    });

    it('should extract direct ifMatch or etag property', () => {
      expect(extractIfMatch({ ifMatch: 'W/"2026-10-28T10:00:00Z"' })).toBe('W/"2026-10-28T10:00:00Z"');
      expect(extractIfMatch({ etag: 'W/"etag-val"' })).toBe('W/"etag-val"');
    });

    it('should extract from req.headers (case-insensitive keys)', () => {
      expect(extractIfMatch({ headers: { 'if-match': 'W/"lower-case-etag"' } })).toBe('W/"lower-case-etag"');
      expect(extractIfMatch({ headers: { 'If-Match': 'W/"upper-case-etag"' } })).toBe('W/"upper-case-etag"');
    });

    it('should extract from Express req.req.headers or req._.req.headers', () => {
      expect(extractIfMatch({ req: { headers: { 'if-match': 'W/"express-etag"' } } })).toBe('W/"express-etag"');
      expect(extractIfMatch({ _: { req: { headers: { 'If-Match': 'W/"cds-internal-req-etag"' } } } })).toBe('W/"cds-internal-req-etag"');
    });

    it('should extract from req.data.ETag or req.data.etag', () => {
      expect(extractIfMatch({ data: { ETag: 'W/"body-etag"' } })).toBe('W/"body-etag"');
      expect(extractIfMatch({ data: { etag: 'W/"body-etag-lower"' } })).toBe('W/"body-etag-lower"');
      expect(extractIfMatch({ data: { '@odata.etag': 'W/"odata-annotated-etag"' } })).toBe('W/"odata-annotated-etag"');
    });

    it('should return null when no ETag or If-Match exists', () => {
      expect(extractIfMatch({ headers: {}, data: { Material: 'M1' } })).toBeNull();
    });
  });

  describe('applyPaging', () => {
    const { applyPaging } = require('../../../srv/common/filterUtils');

    it('should return non-array inputs unmodified', () => {
      expect(applyPaging(null, {})).toBeNull();
      expect(applyPaging('abc', {})).toBe('abc');
    });

    it('should slice array when SELECT.limit is provided with numbers', () => {
      const items = [1, 2, 3, 4, 5];
      const req = { query: { SELECT: { limit: { rows: 2, offset: 1 } } } };
      const res = applyPaging(items, req);
      expect(res).toEqual([2, 3]);
    });

    it('should slice array when SELECT.limit contains { val: N } AST objects', () => {
      const items = ['a', 'b', 'c', 'd', 'e'];
      const req = { query: { SELECT: { limit: { rows: { val: 3 }, offset: { val: 0 } } } } };
      const res = applyPaging(items, req);
      expect(res).toEqual(['a', 'b', 'c']);
    });

    it('should attach $count when count: true is requested in query', () => {
      const items = [10, 20, 30, 40, 50, 60];
      const req = {
        query: {
          SELECT: {
            count: true,
            limit: { rows: { val: 2 }, offset: { val: 0 } }
          }
        }
      };
      const res = applyPaging(items, req);
      expect([...res]).toEqual([10, 20]);
      expect(res.$count).toBe(6);
    });

    it('should preserve existing $count if items already has it set', () => {
      const items = [1, 2];
      items.$count = 100;
      const req = { query: { SELECT: { limit: { rows: 1 } } } };
      const res = applyPaging(items, req);
      expect([...res]).toEqual([1]);
      expect(res.$count).toBe(100);
    });

    it('ignores req._queryOptions, which CAP 10 never sets: the page comes from SELECT.limit only', () => {
      const items = [1, 2, 3, 4, 5];
      const res = applyPaging(items, { _queryOptions: { $top: '2', $skip: '1', $count: 'true' } });
      expect([...res]).toEqual(items);
      expect(res.$count).toBeUndefined();
    });
  });

  describe('odataString', () => {
    it('should enclose standard string values in single quotes', () => {
      expect(odataString('1000000045')).toBe("'1000000045'");
      expect(odataString('CS01')).toBe("'CS01'");
    });

    it('should escape single quotes by doubling them', () => {
      expect(odataString("O'Neill")).toBe("'O''Neill'");
      expect(odataString("Item's and other's")).toBe("'Item''s and other''s'");
      expect(odataString("'''")).toBe("''''''''");
    });

    it('should return empty string literal for null, undefined, or empty string', () => {
      expect(odataString(null)).toBe("''");
      expect(odataString(undefined)).toBe("''");
      expect(odataString('')).toBe("''");
    });

    it('should convert numbers and booleans to quoted strings', () => {
      expect(odataString(123)).toBe("'123'");
      expect(odataString(0)).toBe("'0'");
      expect(odataString(false)).toBe("'false'");
    });
  });

  describe('applyWhere (in-memory $filter for RFC-backed value helps)', () => {
    const rows = [
      { PaymentTerms: '0001', PaymentTermsName: 'Payable immediately' },
      { PaymentTerms: 'AD30', PaymentTermsName: '120 Days from Invoice Date' },
      { PaymentTerms: 'NT30', PaymentTermsName: 'Net 30 days' }
    ];
    const contains = (field, val) => ({ func: 'contains', args: [{ ref: [field] }, { val }] });

    it('returns the rows unchanged when there is nothing to filter', () => {
      expect(applyWhere(rows, undefined)).toBe(rows);
      expect(applyWhere(rows, [])).toBe(rows);
      expect(applyWhere('not-an-array', [])).toBe('not-an-array');
    });

    it('applies contains case-insensitively across an or-group, as the UI5 suggestion filter sends it', () => {
      const where = ['(', contains('PaymentTerms', 'ad3'), 'or', contains('PaymentTermsName', 'ad3'), ')'];
      expect(applyWhere(rows, where).map((r) => r.PaymentTerms)).toEqual(['AD30']);
      const byText = [{ xpr: [contains('PaymentTerms', 'days'), 'or', contains('PaymentTermsName', 'days')] }];
      expect(applyWhere(rows, byText).map((r) => r.PaymentTerms)).toEqual(['AD30', 'NT30']);
    });

    it('combines an or-group with an and-ed equality (contact search within one customer)', () => {
      const contacts = [
        { ContactPerson: '25158', Customer: '10135', FullName: 'Babu Rao' },
        { ContactPerson: '25160', Customer: '10135', FullName: 'MN Rao' },
        { ContactPerson: '25799', Customer: '10514', FullName: 'Pradip Rao' }
      ];
      const where = [{ xpr: [contains('ContactPerson', 'rao'), 'or', contains('FullName', 'rao')] }, 'and', { ref: ['Customer'] }, '=', { val: '10135' }];
      expect(applyWhere(contacts, where).map((r) => r.ContactPerson)).toEqual(['25158', '25160']);
      expect(applyWhere(contacts, [{ ref: ['Customer'] }, '=', { val: '10514' }])).toHaveLength(1);
      expect(applyWhere(contacts, [{ ref: ['Customer'] }, '!=', { val: '10514' }])).toHaveLength(2);
    });

    it('never hides rows for constructs it does not understand', () => {
      expect(applyWhere(rows, [{ func: 'geo.distance', args: [] }])).toHaveLength(3);
      expect(applyWhere(rows, [{ ref: ['PaymentTerms'] }, 'is', 'not', 'null'])).toHaveLength(3);
    });
  });
});

describe('assertFilterSupported and applyOrderBy', () => {
  const { assertFilterSupported, applyOrderBy } = require('../../../srv/common/filterUtils');
  const ref = (f) => ({ ref: [f] });
  const has = (f, v) => ({ func: 'contains', args: [{ func: 'tolower', args: [ref(f)] }, { val: v }] });
  const run = (where) => () => assertFilterSupported({ query: { SELECT: { where } } }, { equals: ['A'], notEquals: { A: ['C'], B: true }, contains: ['T', 'U'] });

  test('accepts the comparisons a handler applies', () => {
    for (const where of [undefined, [], [ref('A'), '=', { val: '1' }], [ref('A'), '=', { val: false }],
      [{ xpr: [ref('A'), '!=', { val: 'C' }, 'and', ref('B'), '<>', { val: '9' }] }, 'and', '(', has('T', 'x'), 'or', has('U', 'x'), ')']]) {
      expect(run(where)).not.toThrow();
    }
  });

  test('refuses with 400 what the handler would drop', () => {
    for (const where of [[ref('X'), '=', { val: '1' }], [ref('A'), '=', { val: '' }], [ref('A'), '>', { val: '1' }], [ref('A'), '!=', { val: 'D' }],
      [ref('A'), '=', { val: '1' }, 'or', has('T', 'x')], ['not', has('T', 'x')], [has('X', 'x')], [{ func: 'startswith', args: [ref('T'), { val: 'x' }] }],
      [has('T', 'x'), 'and', has('U', 'y')]]) {
      expect(run(where)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  test('sorts by several fields, empty values first, and leaves rows without $orderby alone', () => {
    const rows = [{ d: '2', n: '1' }, { d: null, n: '2' }, { d: '2', n: '3' }, { d: '2', n: '3' }];
    const by = (orderBy) => applyOrderBy(rows, { query: { SELECT: { orderBy } } }).map((r) => r.n);
    expect(by([{ ref: ['d'], sort: 'asc' }, { ref: ['n'], sort: 'desc' }])).toEqual(['2', '3', '3', '1']);
    expect(applyOrderBy(rows, {})).toBe(rows);
  });
});
