'use strict';

jest.mock('../../../srv/auth/authorization/capEnforcer', () => {
  const actual = jest.requireActual('../../../srv/auth/authorization/capEnforcer');
  return {
    ...actual,
    authorizeExpressRequest: jest.fn(async () => ({ allowed: true }))
  };
});

const { EventEmitter } = require('node:events');
const aiClient = require('../../../srv/common/aiClient');
const aiServiceModule = require('../../../srv/ai/service');

describe('srv/ai/service (edge, auth, and streaming paths)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeRes() {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      writableEnded: false,
      headers: {},
      chunks: [],
      ended: false,
      status: jest.fn((c) => { res.statusCode = c; return res; }),
      json: jest.fn((b) => { res.body = b; return res; }),
      setHeader: jest.fn((k, v) => { res.headers[k] = v; }),
      flushHeaders: jest.fn(),
      write: jest.fn((c) => { res.chunks.push(c); }),
      end: jest.fn(() => { res.ended = true; res.writableEnded = true; res.emit('close'); })
    });
    return res;
  }

  test('AIService._run validates body, model, system length, message length, and user message', async () => {
    const svc = new aiServiceModule();
    const adminUser = { id: 'U1', is: (r) => r === 'authenticated-user' || r === 'Admin' };
    const cases = [
      [null, 'chat request body must be an object'],
      [{ model: '../bad', messages: [{ role: 'user', content: 'hi' }] }, 'invalid model name format'],
      [{ model: 'other/model', messages: [{ role: 'user', content: 'hi' }] }, 'this model is not allowed'],
      [{ system: 'x'.repeat(100000), messages: [{ role: 'user', content: 'hi' }] }, 'system prompt exceeds'],
      [{ messages: [{ role: 'assistant', content: 'hi' }] }, 'a user message is required'],
      [{ messages: [{ role: 'user', content: 'x'.repeat(9000) }] }, 'question exceeds'],
      [{ messages: [{ role: 'user', content: 'x'.repeat(9000) }, { role: 'user', content: 'ok' }] }, 'message exceeds']
    ];

    for (const [payload, expectedMsg] of cases) {
      const reject = jest.fn();
      await svc._run({ user: adminUser, reject }, payload);
      expect(reject).toHaveBeenCalledWith(400, expect.stringContaining(expectedMsg));
    }
  });

  test('streamHandler enforces auth, validates input, streams SSE chunks, and maps stream errors', async () => {
    const unauthRes = makeRes();
    await aiServiceModule.streamHandler({ user: { id: 'anonymous' } }, unauthRes);
    expect(unauthRes.status).toHaveBeenCalledWith(401);

    const user = { id: 'U1', is: (r) => r === 'authenticated-user' || r === 'Admin' };
    const badRes = makeRes();
    await aiServiceModule.streamHandler({ user, body: {} }, badRes);
    expect(badRes.status).toHaveBeenCalledWith(400);

    jest.spyOn(aiClient, 'chatStream').mockImplementationOnce(async function* () {
      yield 'Hello ';
      yield { delta: 'world' };
      return { model: aiClient.getDefaultModel(), finishReason: 'stop' };
    });
    const okRes = makeRes();
    await aiServiceModule.streamHandler({ user, body: { messages: [{ role: 'user', content: 'hi' }] } }, okRes);
    expect(okRes.ended).toBe(true);
    expect(okRes.chunks.join('')).toContain('"delta":"Hello "');
    expect(okRes.chunks.join('')).toContain('"done":true');

    jest.spyOn(aiClient, 'chatStream').mockReturnValueOnce({
      next: async () => { throw Object.assign(new Error('rate limit'), { status: 429 }); }
    });
    const errRes = makeRes();
    await aiServiceModule.streamHandler({ user, body: { messages: [{ role: 'user', content: 'hi' }] } }, errRes);
    expect(errRes.chunks.join('')).toContain('"status":429');
  });

  test('streamHandler cancels the provider request and stops streaming when the browser disconnects', async () => {
    const user = { id: 'U1', is: (r) => r === 'authenticated-user' || r === 'Admin' };
    let signal;
    let closed = false;
    jest.spyOn(aiClient, 'chatStream').mockImplementationOnce(async function* (_messages, options) {
      signal = options.signal;
      try {
        yield 'first ';
        yield 'second';
        // The provider honours the signal: its pending request fails once it is aborted.
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      } finally {
        closed = true;
      }
    });
    const res = makeRes();
    res.write.mockImplementationOnce((c) => { res.chunks.push(c); res.emit('close'); }); // the tab closes after the first chunk

    await aiServiceModule.streamHandler({ user, body: { messages: [{ role: 'user', content: 'hi' }] } }, res);

    expect(signal.aborted).toBe(true);
    expect(closed).toBe(true);
    expect(res.chunks.join('')).toContain('"delta":"first "');
    expect(res.chunks.join('')).not.toContain('second');
    expect(res.chunks.join('')).not.toContain('"done"');
    expect(res.chunks.join('')).not.toContain('"error"');
    expect(res.ended).toBe(true);
  });

  test('streamHandler does not abort a stream that finished normally', async () => {
    const user = { id: 'U1', is: (r) => r === 'authenticated-user' || r === 'Admin' };
    let signal;
    jest.spyOn(aiClient, 'chatStream').mockImplementationOnce(async function* (_messages, options) {
      signal = options.signal;
      yield 'ok';
      return { model: 'm', finishReason: 'stop' };
    });
    const res = makeRes();
    await aiServiceModule.streamHandler({ user, body: { messages: [{ role: 'user', content: 'hi' }] } }, res);
    expect(res.chunks.join('')).toContain('"done":true');
    expect(signal.aborted).toBe(false);
  });

  test('AIService._run rejects unauthenticated/unauthorized users and maps provider errors', async () => {
    const svc = new aiServiceModule();
    const reject = jest.fn();
    await svc._run({ user: { id: 'anonymous' }, reject }, {});
    expect(reject).toHaveBeenCalledWith(401, 'Unauthorized');

    await svc._run({ user: { id: 'U1', is: (r) => r === 'authenticated-user' }, reject }, {});
    expect(reject).toHaveBeenCalledWith(403, expect.stringContaining('Forbidden'));

    const adminUser = { id: 'U1', is: (r) => r === 'authenticated-user' || r === 'Admin' };
    jest.spyOn(aiClient, 'chat').mockRejectedValueOnce(Object.assign(new Error('not configured'), { code: 'AI_NOT_CONFIGURED' }));
    await svc._run({ user: adminUser, reject }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(reject).toHaveBeenCalledWith(503, 'not configured');
  });
});
