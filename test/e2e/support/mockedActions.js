'use strict';

/** Shared by the suites that press the buttons of a page while every answer of its service is MOCKED (screen proof only, never SAP). */

const { openSession } = require('./screenCheck');
const { resultBox } = require('./actionRoundTrip');

const ui = (s, id) => s.page.locator(`[id$="--${id}"]`).first();
const input = (s, id) => s.page.locator(`[id$="--${id}-inner"]`).first();
const shown = (s, id) => ui(s, id).isVisible();
const click = async (s, id) => { await ui(s, id).click(); await s.settle(); };
const rows = (s, id) => s.page.locator(`[id$="--${id}"] tbody tr.sapMListTblRow`).count();

function same(errs, label, got, want) {
    if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`${label}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
}

async function errorBox(s, errs, text) {
    const box = await resultBox(s.page, 5000).catch(() => ({ type: 'no box', text: '' }));
    if (box.type !== 'error' || !text.test(box.text)) errs.push(`expected an error box ${text}, got ${box.type} "${box.text}"`);
}

const json = (status, body) => ({
    status, contentType: 'application/json;odata.metadata=minimal', headers: { 'OData-Version': '4.0' }, body: JSON.stringify(body)
});

/**
 * Answers the whole service: GET from read(name, c, net), which is a result or { failed: { status, code, message } }, POST from c.answers[name], which is a result,
 * { status, code, message } for an error, or 'lost' for a dropped connection. A POST without an answer fails the case.
 * An answer may be a function of net, and it and read() may return a promise, to answer late.
 */
async function mockService(page, { service, read }, c, net) {
    await page.route((url) => url.pathname.startsWith(service) && !url.pathname.endsWith('$metadata'), async (route) => {
        const req = route.request();
        const name = decodeURIComponent(new URL(req.url()).pathname).slice(service.length).split('(')[0];
        if (req.method() === 'GET') {
            net.reads[name] = (net.reads[name] || 0) + 1;
            const got = await read(name, c, net);
            return route.fulfill(got.failed ? json(got.failed.status, { error: got.failed }) : json(200, got));
        }
        net.writes.push({ action: name, body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
        let answer = (c.answers || {})[name];
        if (typeof answer === 'function') answer = await answer(net);
        if (answer === 'lost') return route.abort('connectionreset');
        if (!answer) { net.unexpected.push(name); return route.fulfill(json(500, { error: { code: '500', message: `not mocked: ${name}` } })); }
        return route.fulfill(answer.code ? json(answer.status, { error: { code: answer.code, message: answer.message } }) : json(200, answer));
    });
}

/**
 * Runs each case in its own session behind the write guard.
 *
 * @param {{ title: string, service: string, cases: object[], read: Function, open: Function, prepare?: Function }} suite
 */
async function runMockedCases(suite, options = {}) {
    const baseUrl = (options.baseUrl || process.env.TARGET_URL || 'http://localhost:4004').replace(/\/+$/, '');
    console.log(`\n=== ${suite.title} (write guard on; every answer mocked) ===`);
    const errors = [];
    const details = [];
    for (const c of suite.cases) {
        const s = await openSession({ baseUrl });
        let errs;
        try {
            const net = { writes: [], reads: {}, unexpected: [] };
            if (suite.prepare) suite.prepare(c, net);
            await mockService(s.page, suite, c, net);
            await suite.open(s, c);
            errs = await c.run(s, net);
            net.unexpected.forEach((a) => errs.push(`unexpected request ${a}`));
            s.consoleErrors.filter((e) => /^(PAGEERROR|CONTRACT)/.test(e)).forEach((e) => errs.push(e));
            s.blocked.forEach((b) => errs.push(`write guard blocked ${b.reason}`));
        } catch (err) {
            errs = [`${err.name}: ${err.message.split('\n')[0]}`];
        } finally {
            await s.close();
        }
        console.log(`  [${errs.length ? 'FAIL' : 'PASS'}] ${c.name}`);
        errs.forEach((e) => console.log(`      - ${e}`));
        details.push({ case: c.name, status: errs.length ? 'FAIL' : 'PASS', errors: errs });
        errs.forEach((e) => errors.push(`${c.name}: ${e}`));
    }
    return { status: errors.length ? 'FAIL' : 'PASS', errors, details };
}

module.exports = { ui, input, shown, click, rows, same, errorBox, runMockedCases };
