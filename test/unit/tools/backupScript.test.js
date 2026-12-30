'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '../../../backup.sh');

/** Runs backup.sh in a temporary folder with stand-ins for docker, age and chmod. */
describe('backup.sh', () => {
  let root;
  const file = (name) => path.join(root, 'backups', name);
  const stub = (name, body) => fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
    for (const dir of ['bin', 'backups', 'certs', 'docker/proxy']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    for (const name of ['.env', 'docker-compose.yml', 'docker/proxy/Caddyfile', 'backup-recipients.txt']) {
      fs.writeFileSync(path.join(root, name), 'x');
    }
    stub('tar', 'echo "$*" > "$BACKUP_ROOT/tar-call"');
    stub('docker', 'case "$*" in *--list*) cat >/dev/null; echo "TABLE DATA public cds_model";; *) echo dump;; esac');
    stub('age', 'while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done; cat >/dev/null; echo encrypted > "$out"');
    // Like the server: files made by another user refuse chmod.
    stub('chmod', 'case "$*" in *foreign*) echo "Operation not permitted" >&2; exit 1;; esac; exec /bin/chmod "$@"');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('the configuration backup includes the active backend once it is recorded', () => {
    const packed = () => {
      spawnSync('bash', [SCRIPT], { env: { ...process.env, BACKUP_ROOT: root, PATH: `${root}/bin:${process.env.PATH}` } });
      return fs.readFileSync(path.join(root, 'tar-call'), 'utf8').trim();
    };
    expect(packed()).toBe('czf - .env certs docker-compose.yml docker/proxy');
    fs.mkdirSync(path.join(root, 'docker/state'));
    expect(packed()).toBe('czf - .env certs docker-compose.yml docker/proxy docker/state');
  });

  test('another user\'s file does not stop it; only backups older than 14 days are deleted', () => {
    const old = new Date(Date.now() - 20 * 86400000);
    for (const name of ['db-foreign.dump.age', 'db-old.dump.age', 'config-old.tgz.age', 'roles-before-change.txt']) {
      fs.writeFileSync(file(name), 'x');
      if (name !== 'db-foreign.dump.age') fs.utimesSync(file(name), old, old);
    }

    const run = spawnSync('bash', [SCRIPT], {
      env: { ...process.env, BACKUP_ROOT: root, PATH: `${root}/bin:${process.env.PATH}` }, encoding: 'utf8'
    });

    expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: '' });
    const left = fs.readdirSync(path.join(root, 'backups')).map((n) => n.replace(/\d{4}-\d{2}-\d{2}-\d{4}/, 'NOW')).sort();
    expect(left).toEqual(['config-NOW.tgz.age', 'db-NOW.dump.age', 'db-foreign.dump.age', 'roles-before-change.txt']);
  });
});
