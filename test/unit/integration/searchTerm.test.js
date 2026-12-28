'use strict';

const cds = require('@sap/cds');
const { searchFilter, fitSearchTerms } = require('../../../srv/integration/s4hana/searchTerm');
const { runRemoteService } = require('../../../srv/integration/s4hana/SapRequestContext');

const contains = (field, val) => ({ func: 'contains', args: [{ ref: [field] }, { val }] });
const never = { xpr: [{ ref: ['Doc'] }, '=', { val: '' }] };

describe('search terms longer than an SAP field', () => {
  let model;
  beforeAll(() => {
    model = cds.model;
    cds.model = cds.linked(cds.compile(`service S {
      entity Docs { key Doc: String(10); Name: String(35); Note: String; Items: Composition of many Items on Items.Doc = Doc; }
      entity Items { key Doc: String(10); key Item: String(5); Text: String(40); }
    }`));
  });
  afterAll(() => { cds.model = model; });

  it('searchFilter leaves out fields that are too short, and matches nothing when none is left', () => {
    const fields = { Doc: 10, Name: 35 };
    expect(searchFilter("O'Neill", fields)).toBe("(substringof('O''Neill',Doc) or substringof('O''Neill',Name))");
    expect(searchFilter('Laboratories Ltd', fields)).toBe("(substringof('Laboratories Ltd',Name))");
    expect(searchFilter('x'.repeat(36), fields)).toBe("Doc eq ''");
  });

  it('fitSearchTerms replaces only the terms that do not fit and keeps the original query', () => {
    const term = 'Laboratories Ltd';
    const query = cds.ql.SELECT.from('S.Docs');
    query.SELECT.where = [{ ref: ['Note'] }, '=', { val: 'x' }, 'and', { xpr: [contains('Doc', term), 'or', contains('Name', term), 'or', contains('Note', term)] }];
    const fitted = fitSearchTerms(query);
    expect(fitted.SELECT.where).toEqual([{ ref: ['Note'] }, '=', { val: 'x' }, 'and', { xpr: [never, 'or', contains('Name', term), 'or', contains('Note', term)] }]);
    expect(fitted.SELECT.from).toEqual(query.SELECT.from);
    expect(query.SELECT.where[4].xpr[0]).toEqual(contains('Doc', term));
  });

  it('fitSearchTerms returns the same query when every term fits or the entity is unknown', () => {
    const short = cds.ql.SELECT.from('S.Docs');
    short.SELECT.where = [contains('Doc', '4711')];
    const unknown = cds.ql.SELECT.from('Other.Docs');
    unknown.SELECT.where = [contains('Doc', 'x'.repeat(50))];
    for (const query of [short, unknown, cds.ql.SELECT.from('S.Docs'), {}, undefined]) expect(fitSearchTerms(query)).toBe(query);
  });

  it('follows a navigation step, as in the items of one document', () => {
    const query = { SELECT: { from: { ref: [{ id: 'S.Docs', where: [] }, 'Items'] }, where: [contains('Item', '1234567')] } };
    expect(fitSearchTerms(query).SELECT.where).toEqual([never]);
  });

  it('runRemoteService sends the fitted query to SAP', async () => {
    const service = { run: jest.fn(async () => []) };
    const query = cds.ql.SELECT.from('S.Docs');
    query.SELECT.where = [contains('Doc', 'Laboratories Ltd')];
    await runRemoteService(service, query, { username: '', password: '' });
    expect(service.run.mock.calls[0][0].SELECT.where).toEqual([never]);
  });
});
