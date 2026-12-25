'use strict';

/** The key rules of actions that add to an existing SAP object (scan finding S2, 2026-12-25). */

const { realWriteKeys } = require('../helpers/realBlockSubmit');

const A = '4000001|component';
const B = '4000002|component';
const error = (code) => Object.assign(new Error('x'), { code });
let box;
let keys;
beforeEach(() => {
  box = { warning: jest.fn(), Action: { YES: 'YES', NO: 'NO' } };
  let n = 0;
  keys = new (realWriteKeys(box).WriteKeys)(() => `key-${(n += 1)}`);
});

test.each([
  ['REQUEST_ALREADY_SAVED', 'done', true, false],
  ['REQUEST_SETTLED', 'done', true, false],
  ['SAP_WRITE_NOT_CONFIRMED', 'blocked', false, true],
  ['SAP_READBACK_UNCONFIRMED', 'blocked', false, true],
  ['REQUEST_IN_PROGRESS', 'kept', false, false],
  ['IDEMPOTENCY_KEY_REUSED', 'kept', false, false],
  ['SOMETHING_NEW', 'kept', false, false],
  [undefined, 'kept', false, false]
])('%s: %s, new key %s, blocked %s', (code, outcome, renewed, blocked) => {
  const key = keys.get(A);
  expect(keys.failed(A, key, error(code))).toBe(outcome);
  expect(keys.isBlocked(A)).toBe(blocked);
  expect(keys.get(A) !== key).toBe(renewed);
});

test('no error object keeps the key', () => {
  const key = keys.get(A);
  expect(keys.failed(A, key, undefined)).toBe('kept');
  expect(keys.get(A)).toBe(key);
});

test('each object has its own key: a success on B leaves the lost request on A protected', () => {
  const lost = keys.get(A);
  keys.failed(A, lost, error());
  keys.saved(B, keys.get(B));
  expect(keys.get(A)).toBe(lost);
});

test('a late answer to an older key changes nothing', () => {
  const old = keys.get(A);
  keys.saved(A, old);
  const current = keys.get(A);
  keys.failed(A, old, error('SAP_WRITE_NOT_CONFIRMED'));
  keys.saved(A, old);
  expect(keys.isBlocked(A)).toBe(false);
  expect(keys.get(A)).toBe(current);
});

test('a blocked action opens only after a successful reload and a yes; the page reload alone does not unlock it', async () => {
  const key = keys.get(A);
  keys.failed(A, key, error('SAP_WRITE_NOT_CONFIRMED'));
  expect(await keys.mayOpen(A, async () => false, 'checked?')).toBe(false);
  expect(box.warning).not.toHaveBeenCalled();
  for (const [answer, open] of [[null, false], ['NO', false], ['YES', true]]) {
    box.warning.mockImplementationOnce((_text, o) => o.onClose(answer));
    expect(await keys.mayOpen(A, async () => true, 'checked?')).toBe(open);
    expect(keys.isBlocked(A)).toBe(!open);
  }
  expect(keys.get(A)).not.toBe(key);
});

test('an action that is not blocked opens without a reload', async () => {
  const reload = jest.fn();
  expect(await keys.mayOpen(A, reload, 'checked?')).toBe(true);
  expect(reload).not.toHaveBeenCalled();
});
