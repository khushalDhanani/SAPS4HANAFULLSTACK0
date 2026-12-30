'use strict';

const http = require('node:http');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { track, followConnections, drain, shutDownFirst } = require('../../../srv/common/requestDrain');

const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
};

describe('requestDrain', () => {
  test('ends at once without a server and without requests', async () => {
    await expect(drain(undefined, 1000)).resolves.toBe(true);
  });

  test('waits for a running answer, although its connection is kept alive, and refuses new connections', async () => {
    let answer;
    const server = await listen((req, res) => { answer = () => res.end('ok'); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const running = fetch(url).then((res) => res.text());
    while (!answer) await new Promise((resolve) => setTimeout(resolve, 5));

    const drained = drain(server, 5000);
    await expect(new Promise((resolve, reject) => http.get(url, { agent: false }, resolve).on('error', reject))).rejects.toThrow('ECONNREFUSED');
    answer();

    await expect(running).resolves.toBe('ok');
    await expect(drained).resolves.toBe(true);
  });

  test('a connection that never sent a request does not hold it up; one with a running request does', async () => {
    let answer;
    const server = await listen((req, res) => { answer = () => res.end('ok'); });
    followConnections(server);
    const { port } = server.address();
    const silent = net.connect(port, '127.0.0.1').on('error', () => {});
    await new Promise((resolve) => server.once('connection', resolve));

    const running = fetch(`http://127.0.0.1:${port}`).then((res) => res.text());
    while (!answer) await new Promise((resolve) => setTimeout(resolve, 5));
    const drained = drain(server, 5000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    answer();

    await expect(running).resolves.toBe('ok');
    await expect(drained).resolves.toBe(true);
    silent.destroy();
  });

  test('follows a CAP request until it is done, and gives up at the limit', async () => {
    let done;
    track({ on: (event, fn) => { expect(event).toBe('done'); done = fn; } });

    await expect(drain(undefined, 100)).resolves.toBe(false);
    const drained = drain(undefined, 5000);
    done();
    await expect(drained).resolves.toBe(true);
  });

  test('the other shutdown listeners run after the first one, once, with the error; a second signal joins', async () => {
    const steps = [];
    let finish;
    const first = (err) => { steps.push(['first', err]); return new Promise((resolve) => { finish = resolve; }); };
    const cds = new EventEmitter();
    cds.on('shutdown', first);
    cds.once('shutdown', (err) => { steps.push(['once', err]); });
    cds.on('shutdown', async (err) => { steps.push(['other', err]); });
    shutDownFirst(cds, first, 5000);
    const signal = (err) => Promise.all(cds.listeners('shutdown').map((fn) => fn(err))); // as cds serve does

    const both = [signal('error'), signal()];
    expect(steps).toEqual([['first', 'error']]);
    finish();
    await Promise.all(both);
    expect(steps).toEqual([['first', 'error'], ['once', 'error'], ['other', 'error']]);
  });

  test('a later listener that fails or never ends does not hold up the shutdown', async () => {
    const cds = new EventEmitter();
    const first = async () => {};
    cds.on('shutdown', first);
    cds.on('shutdown', async () => { throw new Error('disconnect failed'); });
    cds.on('shutdown', () => new Promise(() => {}));
    shutDownFirst(cds, first, 50);

    await expect(Promise.all(cds.listeners('shutdown').map((fn) => fn()))).resolves.toBeDefined();
  });
});
