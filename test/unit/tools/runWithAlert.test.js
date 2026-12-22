'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.join(__dirname, '../../..');

/** Runs the wrapper in a temporary folder; a stand-in for curl records the message, its config and its arguments. */
describe('run-with-alert.sh', () => {
  let root;
  const at = (name) => path.join(root, name);
  const run = (command, env = {}) => spawnSync('bash', ['tools/docker/run-with-alert.sh', 'job', 'bash', '-c', command], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env, BACKUP_ROOT: root, PATH: `${at('bin')}:${process.env.PATH}` }, encoding: 'utf8'
  });
  const mails = () => fs.readdirSync(at('sent')).sort().map((f) => fs.readFileSync(at(`sent/${f}`), 'utf8'));
  const subjects = () => mails().map((m) => /^Subject: (.*)$/m.exec(m)[1]);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-test-'));
    for (const dir of ['bin', 'backups', 'sent']) fs.mkdirSync(at(dir));
    fs.writeFileSync(at('.env'), [
      'SMTP_HOST=old.example.com', 'SMTP_HOST=mail.example.com', 'SMTP_PORT=587', 'SMTP_USER=sender',
      'SMTP_PASS="test\\"pass\\\\word"'.replace(/\\"/, '"'), 'MAIL_FROM="SAP Alerts <sap@example.com>"',
      'LOCK_NOTIFY_TO=one@example.com, two@example.com', ''
    ].join('\n'));
    fs.writeFileSync(at('bin/curl'), `#!/bin/bash
[ -z "$MAIL_DOWN" ] || exit 7
n=$(ls "${root}/sent" | wc -l | tr -d ' ')
echo "args: $*" > "${root}/sent/$n"
while [ $# -gt 0 ]; do [ "$1" = -K ] && cat "$2" >> "${root}/sent/$n"; shift; done
cat >> "${root}/sent/$n"
`, { mode: 0o755 });
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('a job that works sends nothing', () => {
    expect(run('true').status).toBe(0);
    expect(mails()).toEqual([]);
  });

  test('one email when a problem starts, none while it stays the same, one when it changes and one when it ends', () => {
    expect(run('echo "2026-12-21 10:00:01 APP DOWN"').stdout).toContain('APP DOWN'); // still reaches the log
    run('echo "2026-12-21 10:05:01 APP DOWN"');
    expect(subjects()).toEqual(['[SAP server] FAILED: job']);
    expect(run('echo broken >&2; exit 3').status).toBe(3);
    run('true');
    run('true');
    expect(subjects()).toEqual(['[SAP server] FAILED: job', '[SAP server] FAILED: job', '[SAP server] OK again: job']);
    expect(mails()[1]).toContain('exit code 3\nbroken');
  });

  test('a problem that lasts is repeated after a day', () => {
    run('exit 1');
    const old = new Date(Date.now() - 24 * 3600000);
    fs.utimesSync(at('backups/.alert-job'), old, old);
    run('exit 1');
    expect(mails()).toHaveLength(2);
  });

  test('an email that cannot be sent is tried again on the next run', () => {
    expect(run('exit 1', { MAIL_DOWN: '1' }).stdout).toContain('ALERT EMAIL NOT SENT');
    run('exit 1');
    expect(mails()).toHaveLength(1);
  });

  test('uses the .env settings, requires TLS and keeps the password off the command line', () => {
    run('exit 1');
    const [mail] = mails();
    expect(mail).toContain('url = "smtp://mail.example.com:587"');
    expect(mail).toContain('user = "sender:test\\"pass\\\\\\\\word"');
    expect(mail).toContain('mail-from = "sap@example.com"');
    expect(mail).toContain('mail-rcpt = "one@example.com"\nmail-rcpt = "two@example.com"');
    const args = mail.split('\n')[0];
    expect(args).toContain('--ssl-reqd');
    expect(args).not.toMatch(/pass|sender/);
  });
});
