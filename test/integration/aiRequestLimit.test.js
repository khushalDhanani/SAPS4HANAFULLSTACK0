'use strict';

/** Scan finding A1 (2026-12-25): one user can send only so many AI requests per hour, whichever way they are sent. */

process.env.AI_MAX_REQUESTS_PER_HOUR = '3';

const cds = require('@sap/cds');
const aiClient = require('../../srv/common/aiClient');

const { axios } = cds.test(__dirname + '/../../');

const QUESTION = { messages: [{ role: 'user', content: 'hi' }] };
const send = (user, path, body, headers = {}) => axios.post(path, body, { auth: { username: user, password: '' }, headers, validateStatus: () => true });
const chat = (user, body = QUESTION) => send(user, '/odata/v4/ai/chat', body);
const ask = (user) => send(user, '/odata/v4/ai/askAI', { question: 'hi' });
const stream = (user) => send(user, '/ai/chat/stream', QUESTION);

let provider;
beforeEach(() => {
  provider = jest.spyOn(aiClient, 'chat').mockResolvedValue({ content: 'answer', model: 'm' });
  jest.spyOn(aiClient, 'chatStream').mockImplementation(async function* () { provider(); yield 'answer'; return { model: 'm' }; });
});
afterEach(() => { provider.mockRestore(); });
afterAll(() => { delete process.env.AI_MAX_REQUESTS_PER_HOUR; jest.restoreAllMocks(); });

test('chat, single question and stream share one limit; it says when to try again and does not touch other users', async () => {
  expect([(await chat('khushal')).status, (await ask('khushal')).status, (await stream('khushal')).status]).toEqual([200, 200, 200]);

  for (const request of [chat, ask]) {
    const refused = await request('khushal');
    expect(refused.status).toBe(429);
    expect(refused.data.error.message).toMatch(/^You have reached the limit of 3 AI requests per hour\. Try again in \d+ minutes?\.$/);
  }
  const refusedStream = await stream('khushal');
  expect(refusedStream.status).toBe(429);
  expect(refusedStream.data.error).toMatch(/limit of 3 AI requests/);
  expect(Number(refusedStream.headers['retry-after'])).toBeGreaterThan(3500);
  expect(provider).toHaveBeenCalledTimes(3);

  expect((await chat('test-viewer-1120')).status).toBe(200);
});

test('a batch cannot get around the limit, and a refused input does not use it up', async () => {
  for (let i = 0; i < 4; i += 1) expect((await chat('test-purchasing', { messages: [] })).status).toBe(400);
  const requests = Array.from({ length: 5 }, (_, i) => ({ id: String(i), method: 'POST', url: '/askAI', headers: { 'content-type': 'application/json' }, body: { question: 'hi' } }));
  const batch = await send('test-purchasing', '/odata/v4/ai/$batch', { requests });
  expect(batch.data.responses.map((r) => r.status).sort()).toEqual([200, 200, 200, 429, 429]);
  expect(provider).toHaveBeenCalledTimes(3);
});
