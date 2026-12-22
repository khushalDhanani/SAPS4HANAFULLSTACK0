'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { summarize, jestTimings } = require('../../../tools/ci/ci-timings');
const { checkTestFiles } = require('../../../tools/ci/check-test-files');

const at = (seconds) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const job = (name, created, started, completed, extra = {}) => ({
    name, status: 'completed', conclusion: 'success', created_at: at(created), started_at: at(started), completed_at: at(completed), steps: [], ...extra
});

describe('tools/ci/ci-timings.js', () => {
    it('adds up queue, installation, run and machine time, and rounds billed minutes up per job', () => {
        const steps = [
            { name: 'Install root dependencies', started_at: at(10), completed_at: at(25) },
            { name: 'Install UI5 application dependencies', started_at: at(25), completed_at: at(30) },
            { name: 'Install Playwright Chromium', started_at: at(30), completed_at: at(37) }
        ];
        const s = summarize({ id: 7, run_started_at: at(0) }, [job('Jest shard 1/2', 1, 3, 93, { steps }), job('ci', 94, 96, 100)]);
        expect(s).toMatchObject({ id: 7, total: 100, machine: 94, billedMinutes: 3 });
        expect(s.jobs[0]).toEqual({ name: 'Jest shard 1/2', result: 'success', queue: 2, install: 20, run: 90 });
    });

    it('leaves out skipped, unfinished and deployment jobs, and counts from the latest attempt', () => {
        const s = summarize({ id: 7, created_at: at(0), run_started_at: at(400) }, [
            job('ci', 400, 402, 460),
            job('Browser E2E, full suite', 400, 400, 900, { conclusion: 'skipped' }),
            job('running', 400, 402, 402, { status: 'in_progress', conclusion: null, completed_at: null }),
            job('Auto-Deploy to sapserver (/opt/sap)', 460, 5000, 5120)
        ]);
        expect(s.jobs.map((j) => j.name)).toEqual(['ci']);
        expect(s.total).toBe(60);
        expect(() => summarize({ id: 8 }, [])).toThrow('run 8 has no finished job');
    });

    it('takes the median per test file over several runs', () => {
        const run = (ms) => [{ testResults: [{ name: '/x/test/unit/a.test.js', startTime: 0, endTime: ms }] }];
        expect(jestTimings([run(1000), run(9000), run(2000)])).toEqual({ 'test/unit/a.test.js': 2 });
        expect(() => jestTimings([[{ testResults: [{ name: '/x/a.js', startTime: 0, endTime: 1 }] }]])).toThrow('unexpected test path');
    });

    it('refuses missing or wrong run ids without calling GitHub', () => {
        const run = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, '../../../tools/ci/ci-timings.js'), ...args], { encoding: 'utf8' });
        expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining('usage') });
        expect(run('1; ls')).toMatchObject({ status: 1, stderr: expect.stringContaining('usage') });
    });
});

describe('tools/ci/check-test-files.js', () => {
    const shard = (...names) => ({ testResults: names.map((name) => ({ name })) });

    it('passes only when every listed file ran exactly once', () => {
        expect(checkTestFiles(['a', 'b'], [shard('a'), shard('b')])).toEqual([]);
        expect(checkTestFiles(['a', 'b', 'c'], [shard('a', 'b'), shard('b', 'x')])).toEqual(['Not run by any shard: c', 'Run 2 times: b', "Not in Jest's list: x"]);
        expect(checkTestFiles([], [])).toEqual(['Jest lists no test files.']);
    });
});
