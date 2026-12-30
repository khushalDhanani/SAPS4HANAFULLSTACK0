'use strict';

/**
 * Deploys with the real scripts, proxy and database while users work, without SAP and without secrets (SAP is a
 * stand-in inside a test image). Used by CI (.github/workflows/ci.yml, job docker-image) and by hand:
 *   node tools/docker/deploy-test.js saps4hana-fullstack:ci
 * Containers, volumes, networks and images have names of their own and are removed at the end.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { rootDir, signIn } = require('../../test/support/appProcess');

const image = process.argv[2];
if (!image) { console.error('usage: node tools/docker/deploy-test.js <image>'); process.exit(2); }

const NAME = `deploytest${process.pid}`;
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-real-')));
const [origin, server] = [path.join(dir, 'origin'), path.join(dir, 'server')];
const env = { ...process.env, COMPOSE_PROJECT_NAME: NAME, COMPOSE_PROFILES: '*', DEPLOY_DIR: server, DEPLOY_BRANCH: 'main', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const sh = (cwd, file, ...args) => execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (cwd, ...args) => sh(cwd, 'git', ...args);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
const check = (name, actual, expected) => {
  const [a, e] = [actual, expected].map((value) => JSON.stringify(value));
  if (a !== e) failed++;
  console.log(a === e ? `PASS ${name}` : `FAIL ${name}: expected ${e}, got ${a}`);
};

/** A script of the server, without blocking this process. */
const script = (file, extra, ...args) => new Promise((resolve) => {
  const child = spawn('bash', [path.join(server, 'tools/docker', file), ...args], { cwd: server, env: { ...env, ...extra } });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { log += data; });
  child.on('exit', (status) => resolve({ status, log }));
});

const DOCKERFILE = `FROM ${image}
COPY --chown=node:node support ./test/support
ENV NODE_OPTIONS="--require /home/node/app/test/support/fakeRfcPreload.js" FAKE_RFC_LOG=/tmp/rfc.log
`;
const FOOTER = 'ARG APP_COMMIT=""\nENV APP_COMMIT=$APP_COMMIT\n';
const SAP = `require('https').createServer({ cert: require('fs').readFileSync('/run/certs/server.crt'), key: require('fs').readFileSync('/run/certs/server.key') }, (req, res) => {
  const known = /^(TESTUSER|SECOND|SAPCONN):/.test(Buffer.from(String(req.headers.authorization).slice(6), 'base64').toString());
  res.writeHead(known ? 200 : 401, { 'content-type': 'application/json', 'x-csrf-token': 'x' });
  res.end('{"d":{"results":[]}}');
}).listen(443);
`;

function commit(message, extra) {
  fs.writeFileSync(path.join(origin, 'Dockerfile'), DOCKERFILE + extra + FOOTER);
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', message);
  return git(origin, 'rev-parse', 'HEAD');
}

function setUp() {
  for (const sub of ['origin/docker', 'origin/tools/docker', 'origin/support']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const copy = (from, to = from, change = (text) => text) => fs.writeFileSync(path.join(origin, to), change(fs.readFileSync(path.join(rootDir, from), 'utf8')), { mode: 0o755 });
  const own = (text) => text.replaceAll('container_name: saps4hana-', `container_name: ${NAME}-`).replaceAll('saps4hana-fullstack', NAME);
  copy('docker-compose.yml', 'docker-compose.yml', own);
  // Own images only, and a version that does not start is given up after 20 s.
  copy('tools/docker/stack.sh', 'tools/docker/stack.sh', (text) => own(text).replace(/.*docker image prune.*\n/, '').replace('{2:-30}', '{2:-10}'));
  copy('tools/docker/deploy-sapserver.sh');
  copy('.gitignore');
  copy('test/support/fakeRfcPreload.js', 'support/fakeRfcPreload.js');
  fs.writeFileSync(path.join(origin, 'support/sap.js'), SAP);
  fs.cpSync(path.join(rootDir, 'docker/proxy'), path.join(origin, 'docker/proxy'), { recursive: true });
  fs.writeFileSync(path.join(origin, 'backup.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  git(origin, 'init', '-q', '-b', 'main');
  commit('first', '');
  git(dir, 'clone', '-q', origin, server);

  fs.mkdirSync(path.join(server, 'certs'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.crt', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,DNS:sap.test'], { cwd: path.join(server, 'certs'), stdio: 'ignore' });
  fs.copyFileSync(path.join(server, 'certs/server.crt'), path.join(server, 'certs/ca-bundle.pem'));
  tls.setDefaultCACertificates([fs.readFileSync(path.join(server, 'certs/server.crt'), 'utf8')]); // this process trusts only this one (Node 22.19)
  for (const file of fs.readdirSync(path.join(server, 'certs'))) fs.chmodSync(path.join(server, 'certs', file), 0o644);
  fs.mkdirSync(path.join(server, 'nwrfcsdk'));
  const random = () => crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(server, '.env'), [
    'SERVER_NAME=localhost', 'PORT=0', 'PORT_2=0', 'HTTPS_PORT=0', 'POSTGRES_HOST_PORT=0', `POSTGRES_PASSWORD=${random()}`,
    `SESSION_PASSWORD_KEY=${random()}`, `SESSION_STORE_PASSWORD=${random()}`, `PLATFORM=${sh(dir, 'docker', 'image', 'inspect', '-f', '{{.Os}}/{{.Architecture}}', image)}`,
    'S4_DESTINATION_URL=https://sap.test', 'S4_CLIENT=100', 'S4_RFC_SYSNR=00', 'S4_USERNAME=SAPCONN', 'S4_PASSWORD=made-up', 'APP_ALLOW_ANY_SAP_USER=true',
    'LOCK_POLL_INTERVAL_SEC=0', 'SAP_SYNC_ENABLED=false', ''
  ].join('\n'));
}

function cleanUp() {
  const quiet = (...args) => { try { return sh(dir, 'docker', ...args); } catch { return ''; } };
  quiet('rm', '-f', `${NAME}-sap`);
  if (fs.existsSync(path.join(server, '.env'))) quiet('compose', '--project-directory', server, '-f', path.join(server, 'docker-compose.yml'), 'down', '-v', '--remove-orphans');
  for (const tag of quiet('image', 'ls', NAME, '--format', '{{.Repository}}:{{.Tag}}').split('\n').filter(Boolean)) quiet('image', 'rm', '-f', tag);
  fs.rmSync(dir, { recursive: true, force: true });
}

async function main() {
  setUp();
  // The stand-in for SAP has to be there before the first backend; it shares the network that "start" creates.
  sh(server, 'docker', 'compose', 'up', '-d', '--wait', 'postgres');
  sh(server, 'docker', 'run', '-d', '--name', `${NAME}-sap`, '--network', `${NAME}_default`, '--network-alias', 'sap.test', '--user', '0',
    '-v', `${server}/certs:/run/certs:ro`, '-v', `${origin}/support/sap.js:/sap.js:ro`, '--entrypoint', 'node', image, '/sap.js');
  const started = await script('stack.sh', {}, 'start');
  check('stack.sh start', started.status, 0);
  if (started.status) return console.error(started.log);

  const url = `https://localhost:${sh(server, 'docker', 'compose', 'port', 'proxy', '443').split(':').pop()}`;
  const version = async () => (await (await fetch(`${url}/version`)).json()).version;
  const state = () => sh(server, 'bash', 'tools/docker/stack.sh', 'status').split('\n')[0];
  const sql = (text) => sh(server, 'docker', 'compose', 'exec', '-T', 'postgres', 'psql', '-U', 'saps4hana', '-tAc', text);
  const info = async (cookie, headers = {}) => {
    const res = await fetch(`${url}/odata/v4/auth/getUserInfo()`, { headers: { cookie, ...headers } });
    if (res.status !== 200) return { status: res.status };
    const { authenticated, username, sapPasswordRequired } = await res.json();
    return { authenticated, username, sapPasswordRequired };
  };
  const users = { TESTUSER: await signIn(url, 'TESTUSER'), SECOND: await signIn(url, 'SECOND') };
  const signedIn = (username) => ({ authenticated: true, username, sapPasswordRequired: false });

  /** Runs action while users work; every answer that is not the expected one is reported. */
  const underLoad = async (action) => {
    let working = true;
    const count = { page: 0, user: 0, posting: 0, signIn: 0 };
    const faults = [];
    const loop = async (kind, pause, request) => {
      while (working) {
        const fault = await request().catch((err) => String(err.cause || err));
        count[kind]++;
        if (fault) faults.push(`${kind}: ${fault}`);
        await wait(pause);
      }
    };
    const expectUser = async (username, headers) => {
      const got = await info(users[username], headers);
      return JSON.stringify(got) === JSON.stringify(signedIn(username)) ? '' : JSON.stringify(got);
    };
    const loops = [
      loop('page', 20, async () => { const res = await fetch(`${url}/fiori-app/webapp/index.html`); await res.text(); return res.status === 200 ? '' : res.status; }),
      ...Object.keys(users).map((name) => loop('user', 50, () => expectUser(name))),
      // Three SAP calls of 1.5 s with a second SAP sign-in: always some of them are running while the proxy switches.
      ...[0, 1, 2].map((n) => wait(n * 1500).then(() => loop('posting', 0, () => expectUser('TESTUSER', { 'x-test-posting': 'two-sessions' })))),
      // Writes a session row: the old version has to go on writing after the new one has changed the schema.
      loop('signIn', 300, async () => { await signIn(url, 'SECOND'); return ''; })
    ];
    const result = await action();
    await wait(1000);
    working = false;
    await Promise.all(loops);
    console.log(`     requests during this: ${JSON.stringify(count)}`);
    check('  no request failed', faults.slice(0, 5), []);
    return result;
  };
  const deploy = (sha) => underLoad(() => script('deploy-sapserver.sh', { TARGET_SHA: sha }));

  const first = await version();
  const before = Number(sql('SELECT count(*) FROM saps4hana_auth_AppSession'));
  const second = commit('adds a table and a column', `RUN printf '%s\\n' "using { saps4hana.auth.AppSession } from './auth/app-session';" "extend AppSession with { probe : String(10) default 'x'; }" "entity saps4hana.auth.Probe { key id : Integer; }" > db/probe.cds\n`);
  let run = await deploy(second);
  check('deployment of a version with a new table and column', run.status, 0);
  if (run.status) console.error(run.log);
  check('  the new version answers', await version(), second);
  check('  the schema was extended', sql("SELECT count(*) FROM information_schema.columns WHERE table_name IN ('saps4hana_auth_appsession', 'saps4hana_auth_probe') AND column_name IN ('probe', 'id')"), '2');
  check('  saved rows are still there', Number(sql('SELECT count(*) FROM saps4hana_auth_AppSession')) >= before, true);
  for (const name of Object.keys(users)) check(`  ${name} is still signed in and not asked for a password`, await info(users[name]), signedIn(name));

  const active = state();
  run = await deploy(commit('does not start', 'RUN echo "throw new Error(\'broken\')" > server.js\n'));
  check('deployment of a version that does not start', { failed: run.status !== 0, rolledBack: run.log.includes('is running and ready') }, { failed: true, rolledBack: true });
  check('  the version before it answers', [await version(), state(), git(server, 'rev-parse', 'HEAD')], [second, active, second]);

  run = await underLoad(() => script('stack.sh', {}, 'back'));
  check('stack.sh back', [run.status, await version()], [0, first]);
  for (const name of Object.keys(users)) check(`  ${name} is still signed in`, await info(users[name]), signedIn(name));

  // Docker shows this mark only in its own file: with it, "unless-stopped" does not start the container after a reboot.
  const stoppedByHand = (service) => sh(server, 'docker', 'run', '--rm', '--user', '0', '--network', 'none', '--entrypoint', 'grep',
    '-v', `${sh(server, 'docker', 'info', '-f', '{{.DockerRootDir}}')}/containers/${sh(server, 'docker', 'compose', 'ps', '-q', service)}:/c:ro`,
    image, '-o', '"HasBeenManuallyStopped":[a-z]*', '/c/config.v2.json');
  for (const service of ['proxy', 'backend', 'postgres', 'session-store']) check(`  ${service} starts again after a reboot`, stoppedByHand(service), '"HasBeenManuallyStopped":false');
}

process.on('SIGINT', () => { cleanUp(); process.exit(130); });
main().catch((err) => { failed++; console.error(err.stderr || err); }).finally(() => {
  if (failed) { try { console.error(sh(server, 'docker', 'compose', 'logs', '--tail', '40')); } catch { /* nothing runs */ } }
  cleanUp();
  console.log(failed ? `deploy-test: ${failed} check(s) failed` : 'deploy-test: all checks passed');
  process.exit(failed ? 1 : 0);
});
