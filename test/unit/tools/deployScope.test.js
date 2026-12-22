'use strict';

/**
 * deploy-sapserver deploys only when a push to main changes runtime files (SD-02,
 * docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md): tools/docker/deployScope.js and its wiring in
 * .github/workflows/ci.yml. The runtime list is checked against what the Dockerfile copies and compose mounts, so a new
 * COPY cannot silently stop deploying.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isRuntimePath, deployScope, changedFiles } = require('../../../tools/docker/deployScope');

const root = path.resolve(__dirname, '../../..');

describe('deployScope', () => {
  test.each([
    'srv/auth/csrf.js', 'app/fiori-app/webapp/Component.js', 'db/schema.cds', 'config/x.json', 'docker/proxy/Caddyfile',
    'server.js', 'Dockerfile', 'docker-compose.yml', 'package-lock.json', 'app/fiori-app/ui5.yaml'
  ])('%s is a runtime file', (f) => expect(isRuntimePath(f)).toBe(true));

  test.each([
    'WORKSTATUS.md', 'docs/deployment/docker.md', 'test/unit/x.test.js', 'tools/docker/deploy-sapserver.sh',
    '.github/workflows/ci.yml', 'docker-compose.dev.yml', 'srvx/a.js', 'app/fiori-app/README.md'
  ])('%s is not a runtime file', (f) => expect(isRuntimePath(f)).toBe(false));

  test('docs-only pushes do not deploy; one runtime file does; unknown changes deploy', () => {
    expect(deployScope(['WORKSTATUS.md', 'docs/a.md'])).toEqual({ runtime: false, reason: 'no runtime file among 2 changed file(s)' });
    expect(deployScope(['docs/a.md', 'srv/a.js'])).toEqual({ runtime: true, reason: 'runtime file changed: srv/a.js' });
    expect(deployScope(null)).toEqual({ runtime: true, reason: 'changed files unknown: deploying' });
  });

  test('changedFiles: no usable range or a git error gives null (then it deploys)', () => {
    const exec = jest.fn(() => 'srv/a.js\ndocs/b.md\n');
    expect(changedFiles('a'.repeat(40), 'b'.repeat(40), exec)).toEqual(['srv/a.js', 'docs/b.md']);
    expect(changedFiles('0'.repeat(40), 'b'.repeat(40), exec)).toBeNull();
    expect(changedFiles('', 'b'.repeat(40), exec)).toBeNull();
    expect(changedFiles('a'.repeat(40), 'not-a-sha; rm -rf /', exec)).toBeNull();
    expect(changedFiles('a'.repeat(40), 'b'.repeat(40), () => { throw new Error('bad object'); })).toBeNull();
  });

  test('changedFiles reads a real range without requiring deep history', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    expect(changedFiles(head, head)).toEqual([]);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-scope-'));
    try {
      const git = (args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' }).trim();
      git(['init']);
      git(['config', 'user.email', 'ci@example.com']);
      git(['config', 'user.name', 'CI']);
      git(['config', 'commit.gpgsign', 'false']);
      fs.writeFileSync(path.join(tmp, 'README.md'), 'init\n');
      git(['add', 'README.md']);
      git(['commit', '-m', 'init']);
      const base = git(['rev-parse', 'HEAD']);
      fs.mkdirSync(path.join(tmp, 'srv'));
      fs.writeFileSync(path.join(tmp, 'srv/a.js'), '// a\n');
      git(['add', 'srv/a.js']);
      git(['commit', '-m', 'add srv/a.js']);
      const next = git(['rev-parse', 'HEAD']);
      expect(changedFiles(base, next, (cmd, args, opts) => execFileSync(cmd, args, { ...opts, cwd: tmp }))).toEqual(['srv/a.js']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('every Dockerfile COPY source and every compose mount of the repo is a runtime path', () => {
    const sources = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').split('\n')
      .filter((l) => /^\s*COPY\s/.test(l) && !/--from=/.test(l))
      .flatMap((l) => l.replace(/^\s*COPY\s+/, '').split(/\s+/).filter((t) => !t.startsWith('--')).slice(0, -1));
    expect(sources.length).toBeGreaterThan(5);
    for (const src of sources) {
      const probe = src.includes('*') ? src.replaceAll('*', '') : (fs.statSync(path.join(root, src)).isDirectory() ? `${src}/x` : src);
      expect([src, isRuntimePath(probe)]).toEqual([src, true]);
    }
    const mounts = [...fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8').matchAll(/^\s+- \.\/([^:]+):/gm)].map((m) => m[1]);
    for (const m of mounts.filter((x) => x !== 'certs')) expect([m, isRuntimePath(`${m}/x`) || isRuntimePath(m)]).toEqual([m, true]);
  });

  test('ci.yml: a push to main only reports whether a deployment is needed', () => {
    const jobs = require('yaml').parse(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')).jobs;
    expect(jobs['deploy-scope'].steps.find((s) => s.id === 'scope').run).toContain('tools/docker/deployScope.js');
    expect(jobs['deploy-scope'].steps[0].with['fetch-depth']).toBe(0);
    expect(jobs['deploy-scope'].steps.at(-1)).toMatchObject({ if: "steps.scope.outputs.runtime == 'true'", run: expect.stringContaining('::notice') });
  });

  test('ci.yml: only the owner deploys, by hand, from main, after all gates', () => {
    const { on, jobs } = require('yaml').parse(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
    const job = jobs['deploy-sapserver'];
    expect(on.workflow_dispatch.inputs.deploy_to_sapserver).toMatchObject({ type: 'boolean', default: false });
    expect(job.needs).toEqual(['ci', 'ui5-and-mta', 'docker-image', 'browser-e2e-sap-free']);
    expect(job.environment).toBe('sapserver-production');
    // No always() or !cancelled(): a failed gate must skip the deployment.
    const expression = job.if.match(/^\$\{\{(.*)\}\}$/)[1];
    expect(expression).not.toMatch(/always|cancelled|failure|\|\|/);
    const manual = { event_name: 'workflow_dispatch', ref: 'refs/heads/main', triggering_actor: 'owner', repository_owner: 'owner', event: { inputs: { deploy_to_sapserver: 'true' } } };
    const deploys = (change) => new Function('github', `return ${expression}`)({ ...manual, ...change });
    expect(deploys({})).toBe(true);
    expect(deploys({ event_name: 'push', event: { inputs: {} } })).toBe(false);
    expect(deploys({ event_name: 'pull_request' })).toBe(false);
    expect(deploys({ ref: 'refs/heads/development' })).toBe(false);
    expect(deploys({ event: { inputs: { deploy_to_sapserver: 'false' } } })).toBe(false);
    expect(deploys({ triggering_actor: 'someone-else' })).toBe(false);
  });

  test('ci.yml: the required check fails a pull request into main from any branch but development', () => {
    const job = require('yaml').parse(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')).jobs.ci;
    expect(job.name).toBe('Build, Test & Validate'); // the name GitHub requires before a merge into main
    const step = job.steps.find((s) => /pull request into main/.test(s.name));
    expect(step.run).toContain('exit 1');
    const blocked = (event_name, base_ref, head_ref) =>
      new Function('github', `return ${step.if}`)({ event_name, base_ref, head_ref });
    expect(blocked('pull_request', 'main', 'fix/x')).toBe(true);
    expect(blocked('pull_request', 'main', 'dependabot/npm_and_yarn/terser-5.51.4')).toBe(true);
    expect(blocked('pull_request', 'main', 'development')).toBe(false);
    expect(blocked('pull_request', 'development', 'fix/x')).toBe(false);
    expect(blocked('push', '', '')).toBe(false);
  });
});
