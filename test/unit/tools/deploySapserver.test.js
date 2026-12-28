'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '../../../tools/docker/deploy-sapserver.sh');

/** Runs deploy-sapserver.sh on a temporary clone with stand-ins for docker, curl and backup.sh. */
describe('deploy-sapserver.sh', () => {
  let root, server, before, target;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const executable = (file, body) => fs.writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const calls = () => fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n');

  const deploy = (backupExit) => spawnSync('bash', [SCRIPT], {
    env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, CALLS: `${root}/calls`, BACKUP_EXIT: backupExit, DEPLOY_DIR: server, DEPLOY_BRANCH: 'main', TARGET_SHA: target },
    encoding: 'utf8'
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-test-'));
    const origin = path.join(root, 'origin');
    server = path.join(root, 'server');
    fs.mkdirSync(path.join(root, 'bin'));
    fs.mkdirSync(origin);
    executable(path.join(root, 'bin/docker'), 'echo "docker $*" >> "$CALLS"; case "$*" in *Health.Status*) echo healthy;; *.Image*) echo sha256:old;; esac');
    executable(path.join(root, 'bin/curl'), 'echo \'{"status":"UP"}\'');

    git(origin, 'init', '-q', '-b', 'main');
    executable(path.join(origin, 'backup.sh'), 'echo "backup of $BACKUP_ROOT at $(git rev-parse HEAD)" >> "$CALLS"; exit "$BACKUP_EXIT"');
    fs.writeFileSync(path.join(origin, '.env'), '');
    git(origin, 'add', '.');
    git(origin, 'commit', '-q', '-m', 'old');
    git(root, 'clone', '-q', origin, server);
    before = git(server, 'rev-parse', 'HEAD');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'new');
    target = git(origin, 'rev-parse', 'HEAD');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('backs up the running version before it deploys the new one', () => {
    const run = deploy('0');

    expect({ status: run.status, stdout: run.stdout }).toEqual({ status: 0, stdout: expect.stringContaining('Deploy complete') });
    expect(calls()[0]).toBe(`backup of ${server} at ${before}`);
    expect(calls()).toContain('docker compose -f docker-compose.yml --profile tls up -d --build backend');
    expect(git(server, 'rev-parse', 'HEAD')).toBe(target);
  });

  test('a failed backup stops the deployment and leaves the running app alone', () => {
    const run = deploy('1');

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('backup failed; nothing was deployed');
    expect(calls()).toHaveLength(1); // the backup only: no docker call
    expect(git(server, 'rev-parse', 'HEAD')).toBe(before);
  });
});
