'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

describe('Docker Configuration Integrity', () => {
  const rootDir = path.resolve(__dirname, '../../..');

  test('package.json has @cap-js/sqlite in dependencies for standalone container runtime', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    expect(pkg.dependencies['@cap-js/sqlite']).toBeDefined();
    expect(pkg.devDependencies['@cap-js/sqlite']).toBeUndefined();
  });

  test('docker-compose.yml always runs self-hosted production; .env cannot switch it (audit F-07, ADR-0005)', () => {
    const backend = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8').split(/^ {2}proxy:/m)[0];
    expect(backend).toMatch(/^\s*- NODE_ENV=production\s*$/m);
    expect(backend).toMatch(/^\s*- CDS_ENV=selfhosted\s*$/m);
    expect(backend).not.toMatch(/NODE_ENV=\$\{/);
    // the dev override must clear the profile: selfhosted refuses to start without NODE_ENV=production
    const dev = fs.readFileSync(path.join(rootDir, 'docker-compose.dev.yml'), 'utf8');
    expect(dev).toMatch(/^\s*- NODE_ENV=development\s*$/m);
    expect(dev).toMatch(/^\s*- CDS_ENV=\s*$/m);
  });

  test('docker-compose.yml applies the documented platform, installs the RFC prebuild, and disables the dev token issuer', () => {
    const backend = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8').split(/^ {2}proxy:/m)[0];
    expect(backend).toMatch(/^\s*platform: \$\{PLATFORM:-linux\/amd64\}\s*$/m);
    expect(backend).toMatch(/^\s*PLATFORM: \$\{PLATFORM:-linux\/amd64\}\s*$/m);
    expect(backend).toMatch(/^\s*INSTALL_RFC_PREBUILD: \$\{INSTALL_RFC_PREBUILD:-true\}\s*$/m);
    expect(backend).toMatch(/^\s*- ENABLE_DEV_TOKEN_ISSUER=false\s*$/m);
    expect(backend).toMatch(/^\s*- LOCAL_AUTH_SECRET=\s*$/m);
  });

  test('Dockerfile defaults to self-hosted production and does not hardcode CDS_ENV=production or srv/csn.json', () => {
    const dockerfileContent = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    expect(dockerfileContent).toMatch(/^ENV NODE_ENV=production\b/m);
    expect(dockerfileContent).toMatch(/^\s+CDS_ENV=selfhosted\b/m);
    expect(dockerfileContent).not.toMatch(/^ENV NODE_ENV=development\b/m);
    expect(dockerfileContent).not.toContain('CDS_ENV=production');
    expect(dockerfileContent).not.toContain('srv/csn.json');
  });

  test('env templates opt in to NODE_ENV=development only through a commented line (audit F-07)', () => {
    for (const file of ['.env.docker.example', '.env.example']) {
      const envExample = fs.readFileSync(path.join(rootDir, file), 'utf8');
      expect(envExample).not.toMatch(/^NODE_ENV=development/m);
      expect(envExample).toMatch(/^# NODE_ENV=development$/m);
    }
  });

  test('server.js issues and verifies the session-bound CSRF token after the session cookie (audit F5)', () => {
    const serverJsContent = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    const order = ['app.use(sessionCookie.applySessionCookie)', 'app.use(localTokenUtil.applyBearerToken)',
      'app.use(csrf.issueCsrfToken)', 'app.use(csrf.verifyCsrfToken)'].map((s) => serverJsContent.indexOf(s));
    order.forEach((i) => expect(i).toBeGreaterThan(-1));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('docker-compose.yml mounts ./certs and configures NODE_EXTRA_CA_CERTS for custom CA support', () => {
    const composeContent = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(composeContent).toContain('NODE_EXTRA_CA_CERTS');
    expect(composeContent).toContain('./certs:/run/certs:ro');
  });

  test('docker-compose.yml mounts a database directory, not the single db.sqlite file (audit S-5)', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const backend = compose.split(/^ {2}proxy:/m)[0];
    // SQLite runs in WAL mode: a single-file mount leaves db.sqlite-wal and db.sqlite-shm inside the container.
    expect(backend).not.toMatch(/-\s*\.\/db\.sqlite\b/);
    const mount = backend.match(/^\s*-\s*\.\/data:(\/home\/node\/data)\s*$/m);
    expect(mount).not.toBeNull();
    const url = backend.match(/^\s*-\s*CDS_REQUIRES_DB_CREDENTIALS_URL=(\S+)\s*$/m);
    expect(url).not.toBeNull();
    expect(path.posix.dirname(url[1])).toBe(mount[1]);
    expect(fs.readFileSync(path.join(rootDir, '.gitignore'), 'utf8')).toMatch(/^\/data\/$/m);
    expect(fs.readFileSync(path.join(rootDir, '.dockerignore'), 'utf8')).toMatch(/^data$/m);
  });

  test('docker stop lets running requests finish: cds serve handles SIGTERM, compose waits longer than CAP', () => {
    const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    // node server.js has no SIGTERM handler: docker stop cut running SAP calls (exit 143)
    expect(dockerfile).toMatch(/^CMD \["node", "node_modules\/@sap\/cds\/bin\/serve\.js"\]$/m);
    const backend = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8').split(/^ {2}proxy:/m)[0];
    const grace = Number((backend.match(/^\s*stop_grace_period:\s*(\d+)s\s*$/m) || [])[1]);
    const probe = "console.log(require('@sap/cds').env.server.force_exit_timeout)";
    const run = spawnSync(process.execPath, ['-e', probe], { cwd: rootDir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production', CDS_ENV: 'selfhosted' } });
    const forceExitMs = Number(run.stdout.trim().split('\n').pop());
    expect(forceExitMs).toBeGreaterThanOrEqual(30000); // the SAP HTTP and RFC timeouts
    expect(grace * 1000).toBeGreaterThan(forceExitMs);
  });

  test('CI builds the production image and runs the self-hosted smoke test on it (PR gate)', () => {
    // same parser as e2eRunner.test.js (yaml, transitive via @sap/cds)
    const job = require('yaml').parse(fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8')).jobs['docker-image'];
    expect(job).toBeDefined();
    expect(job.if).toBeUndefined(); // runs on every push and PR, not only on demand
    const runs = job.steps.map((s) => s.run || '').join('\n');
    expect(runs).toMatch(/docker build -t saps4hana-fullstack:ci \./);
    expect(runs).toMatch(/tools\/docker\/smoke-selfhosted\.sh saps4hana-fullstack:ci/);
    expect(JSON.stringify(job)).not.toMatch(/secrets\./); // no SAP or other secrets in this job
    const script = path.join(rootDir, 'tools/docker/smoke-selfhosted.sh');
    expect(fs.statSync(script).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(script, 'utf8')).toMatch(/S4_DESTINATION_URL=https:\/\/s4\.example\.invalid/);
  });

  test('the selfhosted profile keeps its database in the mounted directory', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const url = compose.match(/^\s*-\s*CDS_REQUIRES_DB_CREDENTIALS_URL=(\S+)\s*$/m)[1];
    const probe = "const e = require('@sap/cds').env.requires; console.log(JSON.stringify({ kind: e.db.kind, url: e.db.credentials.url, auth: e.auth.kind }))";
    const env = { ...process.env, NODE_ENV: 'production', CDS_ENV: 'selfhosted' };
    delete env.CDS_REQUIRES_DB_CREDENTIALS_URL;
    const run = spawnSync(process.execPath, ['-e', probe], { cwd: rootDir, encoding: 'utf8', env });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').pop())).toEqual({ kind: 'sqlite', url, auth: 'custom' });
  });

  test('the development profile of CAP takes its database file from that environment variable', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const url = compose.match(/^\s*-\s*CDS_REQUIRES_DB_CREDENTIALS_URL=(\S+)\s*$/m)[1];
    const probe = "const e = require('@sap/cds').env.requires.db; console.log(JSON.stringify({ kind: e.kind, url: e.credentials.url }))";
    const run = spawnSync(process.execPath, ['-e', probe], {
      cwd: rootDir, encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', CDS_REQUIRES_DB_CREDENTIALS_URL: url }
    });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').pop())).toEqual({ kind: 'sqlite', url });
  });

  test('the image creates the data directory for the unprivileged user; backup.sh reads the database from it (audit S-5)', () => {
    const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('mkdir -p /home/node/data && chown node:node /home/node/data');
    expect(dockerfile.indexOf('/home/node/data')).toBeLessThan(dockerfile.indexOf('USER node'));
    const backup = fs.readFileSync(path.join(rootDir, 'backup.sh'), 'utf8');
    expect(backup).toContain('sqlite3 data/db.sqlite ".backup');
    expect(backup).toMatch(/\[ -f data\/db\.sqlite \] \|\|/);
    expect(backup).not.toMatch(/sqlite3 db\.sqlite/);
    expect(backup.indexOf('[ -f data/db.sqlite ]')).toBeLessThan(backup.indexOf('sqlite3 data/db.sqlite'));
  });

  test('backup.sh writes only age-encrypted files: the .env and the TLS key never land in backups/ in clear', () => {
    const backup = fs.readFileSync(path.join(rootDir, 'backup.sh'), 'utf8');
    expect(backup).toMatch(/age -R "\$recipients" -o "backups\/db-\$d\.sqlite\.age"/);
    expect(backup).toMatch(/tar czf - \.env certs .*\| age -R "\$recipients" -o "backups\/config-\$d\.tgz\.age"/);
    expect(backup).not.toMatch(/tar czf backups\//); // the old plain archive
    expect(backup).not.toMatch(/-o "?backups\/[^"]*\.sqlite"/); // no plain database copy in backups/
    expect(backup).toMatch(/^umask 077$/m);
    expect(backup).toContain('PRAGMA integrity_check');
  });

  test('docker-compose.yml publishes the plain-HTTP services on loopback only and the TLS proxy alone on the network', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const published = compose.split('\n').filter((line) => /^\s*- "[^"]*:\d+"\s*$/.test(line)).map((line) => line.trim());
    expect(published).toEqual([
      '- "127.0.0.1:${PORT:-4004}:4004"',
      '- "${HTTPS_PORT:-443}:443"'
    ]);
    expect(compose).toMatch(/proxy:[\s\S]*profiles:\s*\n\s*- tls/);
    const caddyfile = fs.readFileSync(path.join(rootDir, 'docker/proxy/Caddyfile'), 'utf8');
    expect(caddyfile).toContain('reverse_proxy backend:4004');
    expect(caddyfile).toContain('tls /run/certs/server.crt /run/certs/server.key');
  });
  test.each(['.env.example', '.env.docker.example', 'docs/DOCKER.md'])('%s does not say that the login screen takes S4_PASSWORD', (file) => {
    const text = fs.readFileSync(path.join(rootDir, file), 'utf8');
    expect(text).not.toMatch(/takes `?S4_PASSWORD|accepts `?S4_PASSWORD/);
    expect(text).toMatch(/S4_PASSWORD`?\)? (is|are) refused/);
    expect(text).not.toMatch(/\(khushal, S4_USERNAME\)/);
  });

  test.each(['.env.example', '.env.docker.example'])('%s says when LOCAL_DEV_PASSWORD works and that the example secret is refused', (file) => {
    const text = fs.readFileSync(path.join(rootDir, file), 'utf8');
    expect(text).toContain('only when APP_ROLE=cap-local (the isolated Docker dev profile), and never for a user who holds Admin');
    expect(text).not.toContain('only when NODE_ENV=development or APP_ROLE=cap-local'); // the login action accepts it for cap-local only (audit S-7)
    expect(text).toContain('refuses');
    expect(text).toMatch(/^LOCAL_DEV_PASSWORD=$/m);
  });
  test('the standalone backend drops all Linux capabilities and cannot gain privileges (audit S-6)', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const backend = compose.split(/^ {2}proxy:/m)[0];
    expect(backend).toMatch(/cap_drop:\s*\n\s*- ALL/);
    expect(backend).toMatch(/security_opt:\s*\n\s*- no-new-privileges:true/);
  });

  test('the backend writes no core dumps: it holds the SAP session passwords and their key in memory (audit F-09)', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const backend = compose.split(/^ {2}proxy:/m)[0];
    expect(backend).toMatch(/ulimits:\s*\n\s*core:\s*\n\s*soft: 0\s*\n\s*hard: 0/);
  });

  test('the TLS proxy answers 404 for the health endpoints and proxies everything else (audit S-6)', () => {
    const caddyfile = fs.readFileSync(path.join(rootDir, 'docker/proxy/Caddyfile'), 'utf8');
    expect(caddyfile).toMatch(/@health path \/health \/health\/\*/);
    expect(caddyfile).toMatch(/handle @health \{\s*respond 404\s*\}/);
    expect(caddyfile).toMatch(/handle \{\s*reverse_proxy backend:4004 \{\s*flush_interval -1\s*\}\s*\}/);
  });

  test('docker-compose.yml lets the app trust one proxy by default, so the sign-in limit sees the client address behind the tls proxy', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('- TRUST_PROXY_HOPS=${TRUST_PROXY_HOPS:-1}');
    expect(compose).toMatch(/proxy:[\s\S]*profiles:\s*\n\s*- tls/);
  });

  test.each(['.env.example', '.env.docker.example'])('%s needs no user list: automatic roles are set up, without sample users', (file) => {
    const text = fs.readFileSync(path.join(rootDir, file), 'utf8');
    expect(text).toMatch(/^APP_ALLOW_ANY_SAP_USER=true$/m);
    expect(text).toMatch(/^APP_DEFAULT_ROLES=$/m); // no blanket Viewer (role audit 2026-12-08)
    expect(text).not.toMatch(/APP_SAP_ROLE_PREFIX/);
    expect(text).toMatch(/^APP_ADMIN_USERS=$/m);
    expect(text).toMatch(/^APP_USER_ROLES=$/m);
    expect(text).toMatch(/^APP_USERS_FILE=$/m);
    expect(text).not.toMatch(/JDOE|ASMITH|JSMITH|MADMIN|KHUSHAL/);
    expect(text).toContain("a role change in SAP applies at the user's next sign-in");
  });

  test('standalone Docker config leaves S4_RFC_DESTINATION_NAME blank while preserving S4_DESTINATION_NAME', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('- S4_RFC_DESTINATION_NAME=${S4_RFC_DESTINATION_NAME:-}');
    expect(compose).toContain('- S4_DESTINATION_NAME=${S4_DESTINATION_NAME:-S4HANA_PO_API}');

    const envDockerExample = fs.readFileSync(path.join(rootDir, '.env.docker.example'), 'utf8');
    expect(envDockerExample).toMatch(/^S4_RFC_DESTINATION_NAME=$/m);
    expect(envDockerExample).toMatch(/^S4_DESTINATION_NAME=S4HANA_PO_API$/m);
  });

  test('docker-compose.yml sets TZ and password expiry schedule defaults for container runs', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('- TZ=${TZ:-Asia/Kolkata}');
    expect(compose).toContain('- PWD_NOTIFY_HOUR=${PWD_NOTIFY_HOUR:-10}');
    expect(compose).toContain('- PWD_NOTIFY_TZ=${PWD_NOTIFY_TZ:-Asia/Kolkata}');
  });
});
