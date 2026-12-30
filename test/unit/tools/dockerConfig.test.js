'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

describe('Docker Configuration Integrity', () => {
  const rootDir = path.resolve(__dirname, '../../..');

  test('package.json ships the PostgreSQL adapter and no SQLite one', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    expect(pkg.dependencies['@cap-js/postgres']).toBeDefined();
    expect({ ...pkg.dependencies, ...pkg.devDependencies }['@cap-js/sqlite']).toBeUndefined();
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

  test('docker-compose.yml keeps the database in a volume, needs its password from .env, and starts the backend after it', () => {
    const { services, volumes } = require('yaml').parse(fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8'));
    expect(services.postgres.volumes).toEqual(['postgres-data:/var/lib/postgresql']);
    expect(volumes).toHaveProperty('postgres-data');
    expect(services.backend.depends_on.postgres).toEqual({ condition: 'service_healthy' });
    for (const [service, variable] of [['postgres', 'POSTGRES_PASSWORD'], ['backend', 'CDS_REQUIRES_DB_CREDENTIALS_PASSWORD']]) {
      expect(services[service].environment).toContain(`${variable}=\${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}`);
    }
  });

  test('the session store keeps nothing on a disk, is reachable only for the backend, and is optional', () => {
    const { services, networks } = require('yaml').parse(fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8'));
    const { 'session-store': store, ...others } = services;
    expect(store).toMatchObject({ read_only: true, cap_drop: ['ALL'], profiles: ['session-store'], networks: ['session-store'], ulimits: { core: { soft: 0, hard: 0 } } });
    expect(store.image).toMatch(/^valkey\/valkey:\d+\.\d+\.\d+-alpine$/);
    expect(store.memswap_limit).toBe(store.mem_limit); // no swap
    for (const key of ['ports', 'volumes', 'env_file']) expect(store).not.toHaveProperty(key);
    expect(store.command.join(' ')).toMatch(/--save "" --appendonly no .*--maxmemory-policy noeviction/);
    expect(networks['session-store']).toEqual({ internal: true });
    expect(Object.keys(others).filter((name) => (others[name].networks || []).includes('session-store'))).toEqual(['backend']);
    expect(Object.keys(services.backend.depends_on)).toEqual(['postgres']);
    // both reach the backend from .env; the examples hold no value
    expect(fs.readFileSync(path.join(rootDir, '.env.docker.example'), 'utf8')).toMatch(/^SESSION_PASSWORD_KEY=\nSESSION_STORE_PASSWORD=$/m);
  });

  test('docker stop lets running requests finish: cds serve handles SIGTERM, compose waits longer than CAP', () => {
    const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    // node server.js has no SIGTERM handler: docker stop cut running SAP calls (exit 143)
    expect(dockerfile).toMatch(/^CMD \["node", "node_modules\/@sap\/cds\/bin\/serve\.js"\]$/m);
    const backend = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8').split(/^ {2}proxy:/m)[0];
    const grace = Number((backend.match(/^\s*stop_grace_period:\s*(\d+)s\s*$/m) || [])[1]);
    const probe = "console.log(require('@sap/cds').env.server.force_exit_timeout)";
    const childEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', CDS_ENV: 'selfhosted' };
    const run = spawnSync(process.execPath, ['-e', probe], { cwd: rootDir, encoding: 'utf8', env: childEnv });
    expect(run.status).toBe(0);
    const forceExitMs = Number(run.stdout.trim().split('\n').pop());
    const server = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    const limitMs = (name) => Number((server.match(new RegExp(`^const ${name} = (\\d+);`, 'm')) || [])[1]);
    expect(limitMs('REQUEST_SHUTDOWN_MS')).toBeGreaterThanOrEqual(30000); // the SAP HTTP and RFC timeouts
    expect(limitMs('CRASH_SHUTDOWN_MS')).toBeGreaterThanOrEqual(30000);
    expect(grace * 1000).toBeGreaterThan(limitMs('REQUEST_SHUTDOWN_MS') + limitMs('SESSION_SHUTDOWN_MS') + limitMs('OTHERS_SHUTDOWN_MS') + forceExitMs);
    // healthcheck.sh must not report the app as down while a restart waits: that time plus 20 s for the start
    const [, tries, delay] = fs.readFileSync(path.join(rootDir, 'healthcheck.sh'), 'utf8').match(/seq 1 (\d+)\)[\s\S]*sleep (\d+)/);
    expect((tries - 1) * delay).toBeGreaterThanOrEqual(grace + 20);
  });

  test('CI builds the production image and runs the self-hosted smoke test on it (PR gate)', () => {
    // same parser as e2eRunner.test.js (yaml, transitive via @sap/cds)
    const job = require('yaml').parse(fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8')).jobs['docker-image'];
    expect(job).toBeDefined();
    expect(job.needs).toBe('tested');
    expect(job.if).toBe("needs.tested.outputs.skip != 'true'"); // skipped only when a run with the same files already passed
    const runs = job.steps.map((s) => s.run || '').join('\n');
    expect(runs).toMatch(/docker build --build-arg "APP_COMMIT=\$GITHUB_SHA" -t saps4hana-fullstack:ci \./);
    expect(runs).toMatch(/tools\/docker\/smoke-selfhosted\.sh saps4hana-fullstack:ci/);
    expect(JSON.stringify(job)).not.toMatch(/secrets\./); // no SAP or other secrets in this job
    const script = path.join(rootDir, 'tools/docker/smoke-selfhosted.sh');
    expect(fs.statSync(script).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(script, 'utf8')).toMatch(/S4_DESTINATION_URL=https:\/\/s4\.example\.invalid/);
  });

  test.each(['Dockerfile', 'Dockerfile.dev'])('%s installs with the npm settings the lockfile was made with', (file) => {
    // without legacy-peer-deps, npm ci refuses the lockfile
    expect(fs.readFileSync(path.join(rootDir, '.npmrc'), 'utf8')).toMatch(/^legacy-peer-deps=true$/m);
    expect(fs.readFileSync(path.join(rootDir, file), 'utf8')).toMatch(/^COPY .*package.*\.json \.npmrc \.\/$/m);
  });

  test('every profile uses PostgreSQL', () => {
    const probe = "const e = require('@sap/cds').env.requires; console.log(JSON.stringify([e.db.kind, e.db.credentials?.host]))";
    const db = (NODE_ENV, CDS_ENV) => {
      const env = { ...process.env, NODE_ENV, CDS_ENV };
      delete env.CDS_REQUIRES_DB_CREDENTIALS_HOST;
      return JSON.parse(spawnSync(process.execPath, ['-e', probe], { cwd: rootDir, encoding: 'utf8', env }).stdout.trim().split('\n').pop());
    };
    expect(db('production', 'selfhosted')).toEqual(['postgres', 'postgres']);
    expect(db('development', '')).toEqual(['postgres', '127.0.0.1']);
    expect(db('test', '')).toEqual(['postgres', '127.0.0.1']);
  });

  test('backup.sh writes only age-encrypted files: the .env and the TLS key never land in backups/ in clear', () => {
    const backup = fs.readFileSync(path.join(rootDir, 'backup.sh'), 'utf8');
    expect(backup).toMatch(/age -R "\$recipients" -o "backups\/db-\$d\.dump\.age"/);
    expect(backup).toMatch(/tar czf - \.env certs .*\| age -R "\$recipients" -o "backups\/config-\$d\.tgz\.age"/);
    expect(backup).not.toMatch(/tar czf backups\//); // the old plain archive
    expect(backup).not.toMatch(/-o "?backups\/[^"]*\.dump"/); // no plain database copy in backups/
    expect(backup).toMatch(/^umask 077$/m);
    expect(backup.indexOf('pg_restore --list')).toBeLessThan(backup.indexOf('age -R "$recipients" -o "backups/db-')); // checked before it is kept
  });

  test('healthcheck.sh alerts when backups are missing or older than 26 hours', () => {
    const hc = fs.readFileSync(path.join(rootDir, 'healthcheck.sh'), 'utf8');
    expect(hc).toContain('db-*.dump.age');
    expect(hc).toContain('-mmin -1560');
    expect(hc).toContain('BACKUP DIR UNREADABLE');
    expect(hc).toContain('BACKUP STALE OR MISSING');
  });

  test('docker-compose.yml publishes the plain-HTTP services on loopback only and the TLS proxy alone on the network', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    const published = compose.split('\n').filter((line) => /^\s*- "[^"]*:\d+"\s*$/.test(line)).map((line) => line.trim());
    expect(published).toEqual([
      '- "127.0.0.1:${PORT:-4004}:4004"',
      '- "127.0.0.1:${PORT_2:-4005}:4004"',
      '- "127.0.0.1:${POSTGRES_HOST_PORT:-5434}:5432"',
      '- "${HTTPS_PORT:-443}:443"'
    ]);
    expect(compose).toMatch(/proxy:[\s\S]*profiles:\s*\n\s*- tls/);
    const caddyfile = fs.readFileSync(path.join(rootDir, 'docker/proxy/Caddyfile'), 'utf8');
    expect(caddyfile).not.toMatch(/^\s*reverse_proxy/m); // stack.sh writes it, for the active backend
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
    expect(text).toMatch(/only when NODE_ENV=development[\s\S]*The login screen never accepts\s*\n# it/);
    expect(text).toMatch(/the server refuses\s*\n?# to start with the value below|the server refuses to start with the value below/);
    expect(text).toMatch(/^LOCAL_DEV_PASSWORD=$/m);
  });
  test('the development override can switch sign-in on, which docker-compose.yml switches off', () => {
    const dev = fs.readFileSync(path.join(rootDir, 'docker-compose.dev.yml'), 'utf8');
    expect(dev).toContain('- ENABLE_DEV_TOKEN_ISSUER=${ENABLE_DEV_TOKEN_ISSUER:-}');
    expect(dev).toContain('- LOCAL_AUTH_SECRET=${LOCAL_AUTH_SECRET:-}');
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

  test('two backend places with the same settings; a plain "up" starts neither, the development override starts one', () => {
    const load = (file) => require('yaml').parse(fs.readFileSync(path.join(rootDir, file), 'utf8').replace('!reset []', 'reset'), { merge: true });
    const { services } = load('docker-compose.yml');
    const { container_name: name1, profiles: profile1, ports: ports1, ...first } = services.backend;
    const { container_name: name2, profiles: profile2, ports: ports2, ...second } = services['backend-2'];
    expect(second).toEqual(first);
    expect(first.environment).toContain('APP_RELEASE=${BACKEND_TAG:-latest}');
    expect([profile1, profile2]).toEqual([['backend'], ['backend-2']]);
    expect(new Set([name1, name2, ...ports1, ...ports2]).size).toBe(4);
    expect(services.proxy.depends_on).toBeUndefined(); // it runs on while the backends change
    expect(services.proxy.image).toMatch(/^caddy:\d+\.\d+\.\d+-alpine$/);
    expect(load('docker-compose.dev.yml').services.backend.profiles).toBe('reset');
  });

  test('the TLS proxy answers 404 for the health endpoints and proxies everything else (audit S-6)', () => {
    const caddyfile = fs.readFileSync(path.join(rootDir, 'docker/proxy/Caddyfile'), 'utf8');
    expect(caddyfile).toMatch(/@health path \/health \/health\/\*/);
    expect(caddyfile).toMatch(/handle @health \{\s*respond 404\s*\}/);
    expect(caddyfile).toMatch(/handle \{\s*import \/etc\/caddy-state\/upstream\.caddy\s*\}/);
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
    expect(text).toContain('A role added in SAP applies with the next SAP sync (SAP_SYNC_INTERVAL_SEC)');
  });

  test('Docker config names the S/4 destination', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('- S4_DESTINATION_NAME=${S4_DESTINATION_NAME:-S4HANA_PO_API}');

    const envDockerExample = fs.readFileSync(path.join(rootDir, '.env.docker.example'), 'utf8');
    expect(envDockerExample).toMatch(/^S4_DESTINATION_NAME=S4HANA_PO_API$/m);
  });

  test('docker-compose.yml sets TZ and password expiry schedule defaults for container runs', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('- TZ=${TZ:-Asia/Kolkata}');
    expect(compose).toContain('- PWD_NOTIFY_HOUR=${PWD_NOTIFY_HOUR:-10}');
    expect(compose).toContain('- PWD_NOTIFY_TZ=${PWD_NOTIFY_TZ:-Asia/Kolkata}');
  });
});
