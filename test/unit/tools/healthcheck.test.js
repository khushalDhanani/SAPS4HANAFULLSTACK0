'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Runs healthcheck.sh with stand-ins for curl, df and sleep; UP is the port that answers. */
describe('healthcheck.sh', () => {
  let root;
  const check = (UP) => spawnSync('bash', [path.join(__dirname, '../../../healthcheck.sh')], {
    env: { ...process.env, BACKUP_ROOT: root, PATH: `${root}/bin:${process.env.PATH}`, UP }, encoding: 'utf8'
  }).stdout;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'health-test-'));
    for (const dir of ['bin', 'backups']) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, 'backups/db-now.dump.age'), 'x');
    const stub = (name, body) => fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub('curl', '[[ "$*" == *":$UP/health" ]]');
    stub('df', 'echo 10%');
    stub('sleep', '');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test.each(['4004', '4005'])('is silent while the backend on port %s answers', (port) => {
    expect(check(port)).toBe('');
  });

  test('reports when neither answers', () => {
    expect(check('none')).toMatch(/APP DOWN\n$/);
  });
});
