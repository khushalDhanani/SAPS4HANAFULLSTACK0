const { verifyGitignore, getTrackedFiles, SECRET_RULES, scanFile, localSecretValues, findLocalValues, findUserNamesInTables } = require('../../../tools/scan-secrets');

describe('Release Automation: Secret Scanner Unit Tests', () => {
  it('fails closed when git ls-files fails', () => {
    const exec = () => { throw new Error('git: command not found'); };
    expect(() => getTrackedFiles(exec)).toThrow(/git ls-files failed.*git: command not found/);
  });

  it('fails closed when git ls-files returns no scannable files', () => {
    expect(() => getTrackedFiles(() => '')).toThrow(/returned no files to scan/);
    expect(() => getTrackedFiles(() => 'node_modules/x.js\npackage-lock.json\n')).toThrow(/returned no files to scan/);
  });

  it('returns tracked files minus ignored paths', () => {
    expect(getTrackedFiles(() => 'srv/a.js\nnode_modules/b.js\n\ntools/c.js\n')).toEqual(['srv/a.js', 'tools/c.js']);
    expect(getTrackedFiles().length).toBeGreaterThan(0);
    const exec = jest.fn(() => 'srv/new.js\n');
    getTrackedFiles(exec);
    expect(exec.mock.calls[0][0]).toContain('--others --exclude-standard'); // a new file is scanned before its first commit
  });

  it('validates that .gitignore contains necessary environment secret rules', () => {
    const res = verifyGitignore();
    expect(res.ok).toBe(true);
  });

  it('requires local backup directory backups/ to be ignored', () => {
    const fs = require('fs');
    const ignored = fs.readFileSync(require('path').resolve(__dirname, '../../../.gitignore'), 'utf8');
    expect(ignored.split(/\r?\n/)).toContain('backups/');
  });

  it('requires the generated sign-in list config/app-users.json to be ignored', () => {
    const fs = require('fs');
    const realRead = fs.readFileSync;
    const ignored = realRead(require('path').resolve(__dirname, '../../../.gitignore'), 'utf8');
    expect(ignored.split(/\r?\n/)).toContain('config/app-users.json');

    // A .gitignore without the rule fails the scan.
    const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => (
      String(file).endsWith('.gitignore') ? ignored.split('config/app-users.json').join('') : realRead(file, ...rest)
    ));
    try {
      expect(verifyGitignore(() => '')).toEqual({
        ok: false, message: 'Missing required secret patterns in .gitignore: config/app-users.json'
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('accepts only the explicitly allowed environment templates', () => {
    expect(verifyGitignore(() => '.env.example\n.env.docker.example\n')).toEqual({ ok: true });
  });

  it.each(['.env', '.env.local', '.env.docker.local', '.env.production', '.env.other.example', '.env.docker.local.example.bak'])(
    'rejects tracked environment file %s alongside allowed templates', (file) => {
      const result = verifyGitignore(() => `.env.example\n.env.docker.example\n${file}\n`);
      expect(result.ok).toBe(false);
      expect(result.message).toBe(`FATAL: Sensitive environment file(s) are tracked in git: ${file}`);
    }
  );

  it('keeps allowed templates in the content scan and detects credentials inside them', () => {
    const files = getTrackedFiles(() => '.env.example\n.env.docker.example\n');
    expect(files).toEqual(['.env.example', '.env.docker.example']);
    const read = jest.spyOn(require('fs'), 'readFileSync').mockReturnValue(Buffer.from('S4_PASSWORD="scanner-test-value"\n'));
    try {
      for (const file of files) {
        expect(scanFile(file)).toEqual(expect.arrayContaining([
          expect.objectContaining({ file, rule: 'Hardcoded S/4HANA Password in non-test file' })
        ]));
      }
    } finally {
      read.mockRestore();
    }
  });

  it('detects private key blocks in scanned text', () => {
    const privateKeyRule = SECRET_RULES.find((r) => r.name === 'Private Key Block');
    expect(privateKeyRule).toBeDefined();
    const rsaFixture = ['-----BEGIN', 'RSA', 'PRIVATE KEY-----'].join(' ') + '\nMIIEowIBAAKCAQEA...';
    const genericFixture = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
    expect(privateKeyRule.regex.test(rsaFixture)).toBe(true);
    expect(privateKeyRule.regex.test(genericFixture)).toBe(true);
    expect(privateKeyRule.regex.test('const normalString = "hello";')).toBe(false);
  });

  it('detects AWS access key IDs in scanned text', () => {
    const awsRule = SECRET_RULES.find((r) => r.name === 'AWS Access Key ID');
    expect(awsRule).toBeDefined();
    const awsFixture1 = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const awsFixture2 = ['AKIA', '1234567890ABCDEF'].join('');
    expect(awsRule.regex.test(awsFixture1)).toBe(true);
    expect(awsRule.regex.test(awsFixture2)).toBe(true);
    expect(awsRule.regex.test('normalTextWithoutKeys')).toBe(false);
  });

  it('detects hardcoded S/4 passwords in production code', () => {
    const pwdRule = SECRET_RULES.find((r) => r.name.includes('Hardcoded S/4HANA Password'));
    expect(pwdRule).toBeDefined();
    expect(pwdRule.regex.test('S4_PASSWORD = "supersecretpassword123"')).toBe(true);
    expect(pwdRule.regex.test('S4HANA_PASSWORD: "anothersecretvalue"')).toBe(true);
    expect(pwdRule.regex.test('S4HANA_PASSWORD: "${S4HANA_PASSWORD}"')).toBe(false);
  });

  it('detects a password written into a comparison, the form that got past this scanner', () => {
    const rule = SECRET_RULES.find((r) => r.name === 'Hardcoded password comparison');
    expect(rule).toBeDefined();
    expect(rule.regex.test('localTokenUtil.timingSafeEqual(sPass, "not-a-real-value")')).toBe(true);
    expect(rule.regex.test('localTokenUtil.timingSafeEqual(sPass, sEnvDevPass)')).toBe(false);
  });

  it('detects a real name in an SAP user field and accepts the neutral labels', () => {
    const rule = SECRET_RULES.find((r) => r.name === 'Real name in an SAP user field');
    expect(rule).toBeDefined();
    ['"USNAM":"SOMEPERSON"', "ERNAM: 'SOMEPERSON'", 'BNAME = "someperson"'].forEach((v) => expect(rule.regex.test(v)).toBe(true));
    ['"USNAM":"SAP_USER_07"', "ERNAM: 'KHUSHAL'", "USNAM: 'TESTUSER'", 'USNAM: row.USNAM', "['ERNAM', 'ERDAT']"].forEach((v) => expect(rule.regex.test(v)).toBe(false));
  });

  it('detects a real name in the user column of a Markdown table, the form that got past this scanner', () => {
    const table = (...names) => ['| BNAME | USTYP |', '|---|---|', ...names.map((n) => `| ${n} | A |`)].join('\n');
    const lines = (file, text) => findUserNamesInTables(file, text).map((f) => f.line);
    expect(lines('docs/x.md', table('SAP_USER_07', 'SOMEPERSON', '`OTHERPERSON`', 'KHUSHAL', ''))).toEqual([4, 5]);
    expect(findUserNamesInTables('docs/x.md', table('SOMEPERSON'))[0].snippet).toBe('');
    expect(lines('docs/x.md', '| Field | Type |\n|---|---|\n| BNAME | CHAR |')).toEqual([]);
    expect(lines('docs/x.md', `${table('SAP_USER_1')}\n\n| Field | Type |\n| --- | --- |\n| MATNR | CHAR |`)).toEqual([]);
    expect(lines('srv/x.js', table('SOMEPERSON'))).toEqual([]);
  });

  it('detects private network addresses and not public ones', () => {
    const rule = SECRET_RULES.find((r) => r.name === 'Private network address');
    expect(rule).toBeDefined();
    ['10.20.30.40', 'https://172.16.0.5:44300', '172.31.255.1', '192.168.1.1'].forEach((v) => expect(rule.regex.test(v)).toBe(true));
    ['8.8.8.8', '172.15.0.1', '172.32.0.1', 'version 10.1.1', '1.10.20.30.40'].forEach((v) => expect(rule.regex.test(v)).toBe(false));
  });

  it('detects a real email address in deployment configuration only (audit F-13)', () => {
    const rule = SECRET_RULES.find((r) => r.name === 'Email address in deployment configuration');
    expect(rule).toBeDefined();
    ['LOCK_NOTIFY_TO: someone@corp.co.in', 'LOCK_NOTIFY_TO=a.person@company.com', 'x: ops@mail.example.de'].forEach((v) => expect(rule.regex.test(v)).toBe(true));
    ['LOCK_NOTIFY_TO=', 'security-alerts@example.com', 'a@example.test', 'b@sub.example.org', 'c@host.invalid', 'd@your-company.com', 'no address here']
      .forEach((v) => expect(rule.regex.test(v)).toBe(false));

    ['config/role-map.json', 'docker-compose.yml', 'docker-compose.dev.yml', 'docker/proxy/Caddyfile', '.env.example', '.env.docker.example'].forEach((f) => expect(rule.appliesTo(f)).toBe(true));
    ['srv/admin/lockNotifier.js', 'docs/deployment/docker.md', 'test/integration/lockNotificationHelper.js', 'WORKSTATUS.md']
      .forEach((f) => expect(rule.appliesTo(f)).toBe(false));

    for (const file of ['docker-compose.yml', '.env.example']) {
      expect(scanFile(file).filter((x) => x.rule === rule.name)).toEqual([]);
    }
  });

  describe('real values from the local environment file', () => {
    const SECRET = 'an-example-value-1';

    it('reads secrets and the SAP host, and skips short or missing values', () => {
      const values = localSecretValues(() => (
        `S4_PASSWORD=${SECRET}\n` +
        'REDIS_PASSWORD=redis-secret-value\n' +
        'SESSION_STORE_PASSWORD=session-store-secret\n' +
        'SESSION_PASSWORD_KEY=session-key-secret\n' +
        'S4_DESTINATION_URL=https://sap.example.test:44300\n' +
        'LOCAL_DEV_PASSWORD=short\n' +
        'S4_CLIENT=220\n'
      ));
      expect(values).toEqual(expect.arrayContaining([
        SECRET,
        'redis-secret-value',
        'session-store-secret',
        'session-key-secret',
        'sap.example.test'
      ]));
      expect(values).not.toContain('short');
      expect(values).not.toContain('220');
      expect(localSecretValues(() => { throw new Error('ENOENT'); })).toEqual([]);
    });

    it('finds a value in any form and never includes it in the finding', () => {
      const findings = findLocalValues('notes.md', `line one\nsomeCall(x, "${SECRET}")\n`, [SECRET]);
      expect(findings).toEqual([expect.objectContaining({ file: 'notes.md', line: 2, rule: 'Value from the local environment file' })]);
      expect(JSON.stringify(findings)).not.toContain(SECRET);
      expect(findLocalValues('notes.md', 'nothing here', [SECRET])).toEqual([]);
    });
  });

  it('the repository has no finding for the new rules and local values', () => {
    const files = getTrackedFiles();
    const local = localSecretValues();
    const found = files.flatMap((f) => scanFile(f, local)).map((x) => `${x.file}:${x.line} ${x.rule}`);
    expect(found).toEqual([]);
  });
});
