'use strict';

/** An open tab learns that the server runs another version than the one its files were built from (VersionService). */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../../../app/fiori-app/webapp/service/VersionService.js');
const OWN = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** The service as built from a commit, in a tab whose timer and visibility the test controls. */
function tab(commit, answer) {
  const t = { visibilityState: 'visible', answers: [] };
  t.fetch = jest.fn(async () => answer());
  const document = { get visibilityState() { return t.visibilityState; }, addEventListener: (name, fn) => { t[name] = fn; } };
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8').replace('@@APP_COMMIT@@', commit), {
    sap: { ui: { define: (_n, factory) => { t.service = factory(); } } },
    fetch: t.fetch, document, setInterval: (fn, ms) => { t.tick = fn; t.ms = ms; }
  });
  t.service.watch((isNew) => t.answers.push(isNew));
  return t;
}
const version = (value) => () => ({ ok: true, json: async () => ({ version: value }) });
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('asks at once, every 5 minutes and when the tab becomes visible, without the session cookie', async () => {
  let server = OWN;
  const t = tab(OWN, () => version(server)());
  await settled();
  expect(t.fetch).toHaveBeenCalledWith('/version', { credentials: 'omit', cache: 'no-store' });
  expect(t.ms).toBe(300000);
  server = OTHER;
  t.tick();
  await settled();
  server = OWN; // gone back to the version of this tab
  t.visibilitychange();
  await settled();
  expect(t.answers).toEqual([false, true, false]);
});

test('a tab with old files notices it with its very first question', async () => {
  const t = tab(OWN, version(OTHER));
  await settled();
  expect(t.answers).toEqual([true]);
});

test('a hidden tab does not ask', async () => {
  const t = tab(OWN, version(OTHER));
  t.visibilityState = 'hidden';
  t.tick();
  t.visibilitychange();
  expect(t.fetch).toHaveBeenCalledTimes(1);
});

test.each([
  ['the server does not know its version', version('')],
  ['the server answers with an error', () => ({ ok: false })],
  ['the server does not answer', () => { throw new Error('offline'); }]
])('no notice when %s', async (_name, answer) => {
  const t = tab(OWN, answer);
  await settled();
  expect(t.answers).toEqual([]);
});

test.each([['development', '@@APP_COMMIT@@'], ['an image built without a commit', '']])('%s: never asks', (_name, commit) => {
  expect(tab(commit, version(OTHER)).fetch).not.toHaveBeenCalled();
});
