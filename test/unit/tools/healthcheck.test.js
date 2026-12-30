'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Runs healthcheck.sh with stand-ins for curl, df and sleep; UP is the port of the backend that answers, HTTPS the one of the proxy. */
describe('healthcheck.sh', () => {
  let root;
  const check = (UP, HTTPS = '443') => spawnSync('bash', [path.join(__dirname, '../../../healthcheck.sh')], {
    env: { ...process.env, BACKUP_ROOT: root, PATH: `${root}/bin:${process.env.PATH}`, UP, HTTPS }, encoding: 'utf8'
  }).stdout;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'health-test-'));
    for (const dir of ['bin', 'backups']) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, 'backups/db-now.dump.age'), 'x');
    const stub = (name, body) => fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, '.env'), 'SERVER_NAME=server\n');
    stub('curl', '[[ "$*" == *":$UP/health" || "$*" == *" https://127.0.0.1:$HTTPS/fiori-app/webapp/index.html" ]]');
    stub('df', 'echo 10%');
    stub('sleep', '');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test.each(['4004', '4005'])('is silent while the backend on port %s answers', (port) => {
    expect(check(port)).toBe('');
  });

  test('reports when neither answers', () => {
    expect(check('none')).toMatch(/^[\d-]+ [\d:]+ APP DOWN\n$/);
  });

  test('reports when the backend answers but users do not reach it through the proxy', () => {
    expect(check('4004', 'none')).toMatch(/^[\d-]+ [\d:]+ HTTPS DOWN\n$/);
  });

  test('asks on the port in .env, and not at all without a proxy', () => {
    fs.writeFileSync(path.join(root, '.env'), 'SERVER_NAME="server"\nHTTPS_PORT="8443"\n');
    expect(check('4004', '8443')).toBe('');
    fs.writeFileSync(path.join(root, '.env'), 'SERVER_NAME=\n');
    expect(check('4004', 'none')).toBe('');
  });
});
