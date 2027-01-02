'use strict';

/**
 * E2E runner governance: every Playwright suite file is registered in a runner (no suite can be added and silently
 * never run), and failure evidence is kept only for failed suites.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const evidence = require('../../e2e/support/evidence');

const E2E = path.join(__dirname, '../../e2e');
const RUNNERS = ['runAllE2E.js', 'runSapRoundTrips.js'].map((f) => fs.readFileSync(path.join(E2E, f), 'utf8'));

function suiteFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? suiteFiles(p) : (e.name.endsWith('.e2e.js') ? [p] : []);
    });
}

describe('E2E suite registration', () => {
    it('finds suites to check', () => {
        expect(suiteFiles(E2E).length).toBeGreaterThan(20);
    });

    it('registers every *.e2e.js suite in runAllE2E.js or runSapRoundTrips.js', () => {
        const unregistered = suiteFiles(E2E)
            .map((f) => path.basename(f, '.js'))
            .filter((name) => !RUNNERS.some((src) => src.includes(`/${name}'`)));
        expect(unregistered).toEqual([]);
    });
});

describe('SAP-free browser E2E PR gate', () => {
    const yaml = require('yaml');
    const ci = yaml.parse(fs.readFileSync(path.join(__dirname, '../../../.github/workflows/ci.yml'), 'utf8'));
    const job = ci.jobs['e2e-shard'];
    const gate = ci.jobs['browser-e2e-sap-free'];
    const sapFreeFiles = () => RUNNERS[0].split('\n').filter((l) => l.includes('sapFree: true')).map((l) => l.match(/file: '([^']+)'/)[1]);

    it('marks exactly the suites that pass without SAP', () => {
        expect(sapFreeFiles()).toEqual(['negative/verifyNegativeUi.e2e.js', 'negative/verifyAdministrationMenu.e2e.js', 'admin/verifyRoleRightsScreens.e2e.js', 'shell/verifySapPasswordPrompt.e2e.js', 'shell/verifyVersionNotice.e2e.js', 'negative/verifyWriteAuthorization.e2e.js', 'negative/verifyRoleMatrix.e2e.js', 'wm/verifyQuarantineLabels.e2e.js', 'wm/verifyMibLabels.e2e.js', 'pm/verifyMaintenanceActions.e2e.js', 'pm/verifyNotificationActions.e2e.js']);
    });

    it('uses Node 24 actions while retaining Node 22 application tests and a pinned runner', () => {
        const allowedActions = ['actions/checkout@v5', 'actions/setup-node@v5', 'actions/upload-artifact@v6', 'actions/download-artifact@v8', 'actions/cache/restore@v5', 'actions/cache/save@v5'];
        for (const configured of Object.values(ci.jobs)) {
            expect(configured['runs-on']).not.toContain('ubuntu-latest');
            for (const step of configured.steps) {
                if (step.uses) expect(allowedActions).toContain(step.uses);
                if (step.uses === 'actions/setup-node@v5') expect(step.with['node-version']).toBe(22);
            }
        }
        expect(job['runs-on']).toBe('ubuntu-24.04');
        expect(ci.jobs.ci['runs-on']).toBe('ubuntu-24.04');
        expect(ci.on.workflow_dispatch.inputs.e2e_runner.default).toBe('ubuntu-24.04');
    });

    it('runs on every PR and on pushes to main, without SAP environment or secrets', () => {
        expect(Object.keys(ci.on)).toEqual(expect.arrayContaining(['push', 'pull_request']));
        // A push to a feature branch would test the same commit as its pull_request run a second time.
        expect(ci.on.push.branches).toEqual(['main']);
        // development has no push run, so the pull requests into and out of it must run the gates.
        expect(ci.on.pull_request.branches).toEqual(expect.arrayContaining(['main', 'development']));
        expect(job.needs).toBe('tested');
        expect(job.if).toBe("needs.tested.outputs.skip != 'true'");
        expect(job.environment).toBeUndefined();
        expect(JSON.stringify(job)).not.toMatch(/secrets\.|S4_|ALLOW_LIVE_SAP/);
        expect(job.steps.map((s) => s.run)).toContain('npm run test:e2e:sap-free -- --only=${{ matrix.only }}');
    });

    it('runs every SAP-free suite in exactly one group', () => {
        const { selectSuites } = require('../../e2e/support/selectSuites');
        const { include, ...rest } = job.strategy.matrix;
        expect(rest).toEqual({});
        expect(job.strategy['fail-fast']).toBe(false);
        const suites = sapFreeFiles().map((file) => ({ name: '', file }));
        const selected = include.flatMap(({ only }) => {
            expect(only).toBeTruthy(); // no terms would select every suite
            return selectSuites(suites, only).map((s) => s.file);
        });
        expect(selected.sort()).toEqual(sapFreeFiles().sort());
    });

    it('fails the required browser check unless every group passed, and never skips it', () => {
        expect(gate.name).toBe('Browser E2E, SAP-free suites (PR gate)');
        expect(gate.needs).toEqual(['tested', 'e2e-shard']);
        expect(gate.if).toBe('${{ always() }}');
        expect(gate.steps[0]).toMatchObject({ if: "needs.tested.outputs.skip != 'true' && needs.e2e-shard.result != 'success'" });
        expect(gate.steps[0].run).toContain('exit 1');
    });

    it('starts the gates in parallel and deploys only after all of them', () => {
        expect(ci.jobs.tested.needs).toBeUndefined();
        expect(ci.jobs['deploy-scope'].needs).toBeUndefined();
        for (const name of ['jest-shard', 'checks', 'ui5-build', 'docker-image', 'e2e-shard']) {
            expect(ci.jobs[name].needs).toBe('tested');
            expect(ci.jobs[name].if).toBe("needs.tested.outputs.skip != 'true'");
        }
        // deploy-scope: a push deploys only when runtime files changed (test/unit/tools/deployScope.test.js).
        expect(ci.jobs['deploy-sapserver'].needs).toEqual(['tested', 'ci', 'ui5-build', 'docker-image', 'browser-e2e-sap-free', 'deploy-scope']);
        const shard = ci.jobs['jest-shard'];
        // test:coverage leaves the performance suite out, so its own step must stay
        const checks = ci.jobs.checks.steps.map((s) => s.run || '');
        for (const command of ['npm run scan:secrets', 'npm run scan:dependencies', 'npm run lint', 'npm run test:performance']) expect(checks).toContain(command);
        expect(checks.join()).toContain('node tools/smoke-test-deployment.js');
        // Label PDF tests require jspdf from app/fiori-app/node_modules; dropping this install turned CI red (fbcaba38).
        expect(shard.steps.map((s) => s.run)).toContain('cd app/fiori-app\nnpm ci\n');
    });

    it('shards Jest and checks the thresholds on the merged coverage under the required check name', () => {
        const shard = ci.jobs['jest-shard'];
        const shards = shard.strategy.matrix.shard;
        expect(shard.strategy['fail-fast']).toBe(false);
        const run = shard.steps.map((s) => s.run || '').find((r) => r.includes('test:coverage'));
        expect(shard.name).toBe('Jest shard ${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(run).toContain('--maxWorkers=4 ');
        expect(run).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }} ');
        expect(shards).toEqual(Array.from({ length: shards.length }, (_, i) => i + 1));
        const merge = ci.jobs.ci;
        // The branch ruleset requires this name; a skipped job would count as passed, so it must run and fail itself.
        expect(merge.name).toBe('Build, Test & Validate');
        expect(merge.needs).toEqual(['tested', 'jest-shard', 'checks']);
        expect(merge.if).toBe('${{ !cancelled() }}');
        expect(merge.steps[0]).toMatchObject({ if: "needs.tested.outputs.skip != 'true' && (needs.jest-shard.result != 'success' || needs.checks.result != 'success')" });
        expect(merge.steps[0].run).toContain('exit 1');
        const check = merge.steps.map((s) => s.run || '').find((r) => r.includes('tools/ci/check-coverage.js'));
        expect(shard.outputs).toEqual({ total: '${{ strategy.job-total }}' });
        expect(merge.steps.find((s) => s.run === check).env).toEqual({ SHARDS: '${{ needs.jest-shard.outputs.total }}' });
        expect(check).toContain('[ "$#" -eq "$SHARDS" ]');
        expect(check).toContain('node tools/ci/check-test-files.js shards/jest-test-files/test-files.json ');
        // The list comes from a job without --shard, so a shard cannot shorten it.
        const list = ci.jobs.checks.steps.find((s) => (s.run || '').includes('--listTests')).run;
        expect(list).toBe('npm run -s test:coverage -- --listTests --json > test-files.json');
        expect(ci.jobs.checks.steps.find((s) => s.with?.name === 'jest-test-files').with).toMatchObject({ path: 'test-files.json', 'if-no-files-found': 'error' });
        expect(merge.steps.find((s) => s.uses === 'actions/download-artifact@v8').with.pattern).toBe('jest-*');
    });

    it('loads the database image the tests use before the installation, without waiting for it', () => {
        const [, image] = fs.readFileSync(path.join(__dirname, '../../../tools/postgres/throwaway.js'), 'utf8').match(/'(postgres:[^']+)'/);
        for (const name of ['jest-shard', 'checks', 'e2e-shard']) expect(ci.jobs[name].steps[0].run).toBe(`docker pull -q ${image} > /dev/null 2>&1 &`);
    });

    it('keeps the Jest cache apart per shard, dependencies and Jest settings, and saves none for a pull request', () => {
        const step = (uses) => ci.jobs['jest-shard'].steps.find((s) => s.uses === uses);
        const restore = step('actions/cache/restore@v5').with;
        const save = step('actions/cache/save@v5');
        expect(save.with).toEqual({ path: restore.path, key: restore.key });
        expect(restore.key).toBe(`${restore['restore-keys']}\${{ github.sha }}`);
        for (const part of ["hashFiles('package-lock.json', 'jest.config.js')", 'matrix.shard', 'strategy.job-total']) expect(restore.key).toContain(part);
        expect(save.if).toBe("github.event_name != 'pull_request'");
    });

    it('bounds every job with a timeout', () => {
        for (const [name, configured] of Object.entries(ci.jobs)) expect([name, configured['timeout-minutes'] > 0]).toEqual([name, true]);
    });

    it('reuses a passed run only for the same repository tree and never on manual dispatch', () => {
        const tested = ci.jobs.tested;
        const mark = ci.jobs['mark-tested'];
        expect(tested.permissions).toEqual({ contents: 'read', actions: 'read' });
        const findRun = tested.steps[0].run;
        expect(findRun).toContain('workflow_dispatch');
        expect(findRun).toContain('.workflow_run.head_repository_id == .workflow_run.repository_id');
        expect(findRun).toContain('ci-passed-$tree');
        expect(mark.needs).toEqual(['tested', 'ci', 'ui5-build', 'docker-image', 'browser-e2e-sap-free']);
        // No always() or !cancelled(): a skipped or failed gate must not publish a marker.
        expect(mark.if).toBe("needs.tested.outputs.tree != ''");
        expect(mark.steps.find((s) => s.uses === 'actions/upload-artifact@v6').with).toMatchObject({
            name: 'ci-passed-${{ needs.tested.outputs.tree }}',
            'retention-days': 1,
            'if-no-files-found': 'error'
        });
    });

    it('splits the role matrix into shards that together cover every UI user once, with the API checks once', () => {
        const { SHARDS, UI_USERS } = require('../../e2e/negative/verifyRoleMatrix.e2e');
        expect(SHARDS.flatMap((s) => s.uiUsers)).toEqual(UI_USERS);
        expect(SHARDS.filter((s) => s.api)).toHaveLength(1);
        expect(new Set(SHARDS.map((s) => s.name)).size).toBe(SHARDS.length);
    });

    it('splits the negative UI cases into parts that together run every case once', () => {
        const { SHARDS, negativeUiCases } = require('../../e2e/negative/verifyNegativeUi.e2e');
        const names = (part) => negativeUiCases('', part).map((c) => c.name);
        const parts = SHARDS.map((s) => names(s.part));
        expect(names().length).toBeGreaterThan(30);
        expect(parts.flat().sort()).toEqual(names().sort());
        expect(new Set(names()).size).toBe(names().length);
        // Dealt out evenly: no part is empty or holds most of the cases.
        const sizes = parts.map((p) => p.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(new Set(SHARDS.map((s) => s.name)).size).toBe(SHARDS.length);
        expect(RUNNERS[0]).toContain('...NEGATIVE_UI_SHARDS.map(');
    });
});

describe('E2E failure evidence', () => {
    const fakeSession = () => {
        const calls = [];
        return {
            calls,
            context: { tracing: { start: async () => calls.push('start'), stop: async ({ path: p }) => { fs.writeFileSync(p, 'zip'); calls.push('stop'); } } },
            page: { screenshot: async ({ path: p }) => { fs.writeFileSync(p, 'png'); } }
        };
    };
    let results;
    beforeEach(() => { results = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-test-')); });
    afterEach(() => fs.rmSync(results, { recursive: true, force: true }));

    it('records nothing outside a suite', async () => {
        expect(await evidence.startSession(fakeSession().context)).toBeNull();
    });

    it('keeps trace and screenshot of a failed suite', async () => {
        const s = fakeSession();
        evidence.beginSuite('Submit failures (mocked)');
        await (await evidence.startSession(s.context)).capture(s.page);
        const dir = evidence.endSuite(true, results);
        expect(dir).toBe(path.join(results, 'e2e-evidence', 'submit-failures-mocked'));
        expect(fs.readdirSync(dir).sort()).toEqual(['session-1.png', 'session-1.zip']);
    });

    it('drops the evidence of a passed suite', async () => {
        const s = fakeSession();
        evidence.beginSuite('Passing suite');
        await (await evidence.startSession(s.context)).capture(s.page);
        expect(evidence.endSuite(false, results)).toBeNull();
        expect(fs.existsSync(path.join(results, 'e2e-evidence'))).toBe(false);
    });

    it('keeps the evidence of parallel suites apart', async () => {
        const worker = async (name, failed) => {
            for (const i of [1, 2]) {
                if (i === 1) evidence.beginSuite(name);
                const s = fakeSession();
                await new Promise((r) => setTimeout(r, 5));
                await (await evidence.startSession(s.context)).capture(s.page);
            }
            return evidence.endSuite(failed, results);
        };
        const [a, b] = await Promise.all([worker('Suite A', true), worker('Suite B', true)]);
        expect(a).toBe(path.join(results, 'e2e-evidence', 'suite-a'));
        expect(b).toBe(path.join(results, 'e2e-evidence', 'suite-b'));
        expect(fs.readdirSync(a).length).toBe(4);
        expect(fs.readdirSync(b).length).toBe(4);
    });

    it('keeps only the last 8 sessions of a long suite', async () => {
        evidence.beginSuite('Long');
        for (let i = 0; i < 10; i++) {
            const s = fakeSession();
            await (await evidence.startSession(s.context)).capture(s.page);
        }
        expect(fs.readdirSync(evidence.endSuite(true, results)).length).toBe(16);
    });
});
