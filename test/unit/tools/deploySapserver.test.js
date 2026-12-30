'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync, spawn } = require('child_process');
const yaml = require('yaml');

const TOOLS = path.join(__dirname, '../../../tools/docker');

/**
 * Runs deploy-sapserver.sh and stack.sh on a temporary clone with stand-ins for docker, curl and backup.sh. The
 * stand-ins keep: c/<place> = the tag its container runs, loaded = the place the running proxy points to, images.
 * Releases other than "old" and "latest" are the new version.
 */
describe('deploy-sapserver.sh', () => {
  let root, server, before, target;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const executable = (file, body) => fs.writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const read = (name) => { try { return fs.readFileSync(path.join(root, name), 'utf8').trim(); } catch { return null; } };
  const calls = () => (read('calls') || '').split('\n').filter(Boolean);
  const running = () => fs.readdirSync(path.join(root, 'c')).sort();
  const env = (faults = {}) => ({ ...process.env, PATH: `${root}/bin:${process.env.PATH}`, CALLS: `${root}/calls`, STATE: root, MEMINFO: `${root}/meminfo`, DEPLOY_DIR: server, DEPLOY_BRANCH: 'main', TARGET_SHA: target, ...faults });
  const deploy = (faults) => spawnSync('bash', [path.join(TOOLS, 'deploy-sapserver.sh')], { env: env(faults), encoding: 'utf8' });

  /** A server with two places on which release "old" runs in the first one. */
  const twoPlaces = () => {
    fs.mkdirSync(path.join(server, 'docker/state'), { recursive: true });
    fs.writeFileSync(path.join(server, 'docker/state/stack.env'), 'ACTIVE=backend\nACTIVE_TAG=old\nPREVIOUS_TAG=older\n');
    fs.writeFileSync(path.join(server, 'docker/state/upstream.caddy'), 'reverse_proxy backend:4004\n');
    fs.writeFileSync(path.join(root, 'c/backend'), 'old');
  };
  const expectOldInCharge = (run, tag) => {
    expect(run.stderr).toContain(`Rolled back: ${before} is running and ready.`);
    expect({ status: run.status, running: running(), tag: read('c/backend'), proxy: read('loaded'), commit: git(server, 'rev-parse', 'HEAD') })
      .toEqual({ status: expect.any(Number), running: ['backend'], tag, proxy: 'backend', commit: before });
    expect(run.status).not.toBe(0);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-test-'));
    const origin = path.join(root, 'origin');
    server = path.join(root, 'server');
    for (const dir of ['bin', 'c', 'origin']) fs.mkdirSync(path.join(root, dir));
    executable(path.join(root, 'bin/docker'), `echo "docker $*" >> "$CALLS"
two() { grep -q two docker-compose.yml; }
load() { if two; then sed 's/reverse_proxy \\(.*\\):4004/\\1/' docker/state/upstream.caddy > "$STATE/loaded"; else echo backend > "$STATE/loaded"; fi; }
last="\${!#}"
case "$*" in
  'compose config --services') echo backend; two && echo backend-2; true;;
  'compose ps -aq '*) if [ "$last" = backend-2 ] && ! two; then exit 1; fi; [ -f "$STATE/c/$last" ] && echo "id-$last";;
  'compose port proxy 443') echo 0.0.0.0:443;;
  'compose port backend 4004') [ -f "$STATE/c/backend" ] && echo 127.0.0.1:4004;;
  'compose port backend-2 4004') [ -f "$STATE/c/backend-2" ] && echo 127.0.0.1:4005;;
  'compose run '*) [ -z "$BAD_PROXY" ];;
  'compose build '*) [ -n "$HANG" ] && { echo $$ > "$STATE/build-pid"; touch "$STATE/hanging"; exec /bin/sleep 20; }; [ -z "$BUILD_FAILS" ] && echo "$BACKEND_TAG" >> "$STATE/images";;
  'compose up -d session-store') [ -z "$STORE_FAILS" ];;
  'compose up -d --no-deps --no-build '*) [ -z "$START_FAILS" ] || exit 1; echo "$BACKEND_TAG" > "$STATE/c/$last";;
  'compose up -d --no-deps proxy') now="$(two && echo two || echo one)"; [ "$(cat "$STATE/proxy")" = "$now" ] || { echo "$now" > "$STATE/proxy"; load; };;
  'compose exec -T proxy kill -USR1 1') [ -n "$IGNORES_SIGNAL" ] || load;;
  'compose rm -f '*) [ -z "$REMOVE_FAILS" ] && rm -f "$STATE/c/$last";;
  'rm -f id-'*) rm -f "$STATE/c/\${last#id-}";;
  'inspect '*) [ -f "$STATE/c/\${last#id-}" ] && echo sha256:abc;;
  'image ls '*) cat "$STATE/images";;
  'image inspect '*) grep -qx "\${last#*:}" "$STATE/images";;
  'image rm '*) echo "\${last#*:}" >> "$STATE/removed";;
esac`);
    // BROKEN: "ready" (the new version never gets ready), "https" (the proxy never answers).
    executable(path.join(root, 'bin/curl'), `place=$(cat "$STATE/loaded")
case "$*" in *127.0.0.1:4004/*) place=backend;; *127.0.0.1:4005/*) place=backend-2;; *) [ "$BROKEN" = https ] && { printf 503; exit; };; esac
tag=$(cat "$STATE/c/$place" 2>/dev/null) || { printf 503; exit 22; }
case "$*" in
  */health/ready) case "$tag" in old|latest) ;; *) [ "$BROKEN" = ready ] && exit 22;; esac; echo '{"status":"UP"}';;
  */version) [ "$tag" = latest ] && echo 'Not Found' || echo "{\\"version\\":\\"x\\",\\"release\\":\\"$tag\\"}";;
  *index.html*) printf 200;;
esac`);
    executable(path.join(root, 'bin/sleep'), '');
    fs.writeFileSync(path.join(root, 'images'), 'latest\nold\nolder\n0123456789ab-20260101000000\ndev\n');
    fs.writeFileSync(path.join(root, 'meminfo'), 'MemTotal: 8000000 kB\nMemAvailable: 4000000 kB\n');
    fs.writeFileSync(path.join(root, 'loaded'), 'backend');
    fs.writeFileSync(path.join(root, 'proxy'), 'two');

    git(origin, 'init', '-q', '-b', 'main');
    executable(path.join(origin, 'backup.sh'), 'echo "backup of $BACKUP_ROOT at $(git rev-parse HEAD)" >> "$CALLS"; exit "${BACKUP_EXIT:-0}"');
    fs.writeFileSync(path.join(origin, '.gitignore'), '.env\ndocker/state/\n');
    fs.writeFileSync(path.join(origin, 'docker-compose.yml'), 'two places\n');
    git(origin, 'add', '.');
    git(origin, 'commit', '-q', '-m', 'old');
    git(root, 'clone', '-q', origin, server);
    fs.writeFileSync(path.join(server, '.env'), 'SERVER_NAME=app.example.invalid\n');
    before = git(server, 'rev-parse', 'HEAD');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'new');
    target = git(origin, 'rev-parse', 'HEAD');
    twoPlaces();
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('starts the new version beside the old one, switches, and only then stops the old one', () => {
    const run = deploy();

    expect({ status: run.status, stdout: run.stdout }).toEqual({ status: 0, stdout: expect.stringContaining('Deploy complete') });
    const release = read('c/backend-2');
    expect(release).toMatch(new RegExp(`^${target.slice(0, 12)}-\\d{14}$`));
    expect(running()).toEqual(['backend-2']);
    expect(read('loaded')).toBe('backend-2');
    expect(read('server/docker/state/stack.env')).toBe(`ACTIVE=backend-2\nACTIVE_TAG=${release}\nPREVIOUS_TAG=old`);
    expect(git(server, 'rev-parse', 'HEAD')).toBe(target);
    const order = [`backup of ${server} at ${before}`, 'docker compose build', 'docker compose up -d --no-deps --no-build backend-2', 'docker compose exec -T proxy kill -USR1 1', 'docker compose stop backend'];
    const found = order.map((start) => calls().findIndex((call) => call.startsWith(start)));
    expect(found).toEqual([...found].sort((a, b) => a - b));
    expect(found[0]).toBeGreaterThan(-1);
    expect(read('removed')).toBe('0123456789ab-20260101000000'); // not old, latest or dev
  });

  test('the next deployment uses the other place again', () => {
    expect(deploy().status).toBe(0);
    expect(deploy().status).toBe(0);
    expect(running()).toEqual(['backend']);
    expect(read('loaded')).toBe('backend');
  });

  test.each([
    ['the backup fails', { BACKUP_EXIT: '1' }, 'backup failed; nothing was deployed'],
    ['too little memory is free', { MEMINFO: 'low' }, 'only 900 MB of memory available, 1500 MB needed']
  ])('when %s, nothing is changed', (_name, faults, message) => {
    fs.writeFileSync(path.join(root, 'low'), 'MemAvailable: 900000 kB\n');
    if (faults.MEMINFO) faults = { MEMINFO: path.join(root, 'low') };
    const run = deploy(faults);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(message);
    expect(calls().filter((call) => !/^(backup|docker compose ps)/.test(call))).toEqual([]);
    expect(git(server, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('when the state folder is not writable, nothing is changed', () => {
    fs.chmodSync(path.join(server, 'docker/state'), 0o555);
    const run = deploy();
    fs.chmodSync(path.join(server, 'docker/state'), 0o755);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('docker/state is not writable');
    expect(calls()).toEqual([]);
  });

  const FAULTS = [
    ['the proxy configuration is invalid', { BAD_PROXY: '1' }],
    ['the build fails', { BUILD_FAILS: '1' }],
    ['the container does not start', { START_FAILS: '1' }],
    ['the new version does not get ready', { BROKEN: 'ready' }]
  ];
  test.each([...FAULTS, ['the proxy ignores the signal', { IGNORES_SIGNAL: '1' }]])('when %s, the old version stays in charge', (_name, faults) => {
    const run = deploy(faults);

    expectOldInCharge(run, 'old');
    expect(read('server/docker/state/upstream.caddy')).toBe('reverse_proxy backend:4004');
    expect(calls().filter((call) => call.startsWith('docker compose stop'))).toEqual([]);
  });

  test('when HTTPS answers neither before nor after, it says that users cannot reach the app and stops nothing', () => {
    const run = deploy({ BROKEN: 'https' });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('users cannot reach the app');
    expect(running()).toEqual(['backend', 'backend-2']);
  });

  test('a cancelled run, started as the workflow does, cleans up at once', async () => {
    // The runner writes the line into a file and signals only the bash that reads it.
    const { jobs } = yaml.parse(fs.readFileSync(path.join(TOOLS, '../../.github/workflows/ci.yml'), 'utf8'));
    fs.writeFileSync(path.join(root, 'step.sh'), jobs['deploy-sapserver'].steps.at(-1).run);
    const child = spawn('bash', ['-e', path.join(root, 'step.sh')], { env: env({ HANG: '1', GITHUB_WORKSPACE: path.join(TOOLS, '../..') }) });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    const ended = new Promise((resolve) => { child.on('exit', resolve); });
    while (read('hanging') === null) await new Promise((resolve) => setTimeout(resolve, 20));
    const at = Date.now();
    child.kill('SIGTERM');

    expectOldInCharge({ status: await ended, stderr }, 'old');
    expect(Date.now() - at).toBeLessThan(8000); // GitHub kills a cancelled job after 10 s
    expect(() => process.kill(Number(read('build-pid')), 0)).toThrow('ESRCH'); // the build does not go on
  });

  test('what a killed run left over is removed, also when the proxy already points to it', () => {
    fs.writeFileSync(path.join(root, 'c/backend-2'), 'half');
    fs.writeFileSync(path.join(root, 'loaded'), 'backend-2');
    const run = deploy({ BUILD_FAILS: '1' });

    expectOldInCharge(run, 'old');
  });

  test('after a first run that was killed, a fault in the switch goes back to the backend that runs', () => {
    // The new commit is checked out already, but there is no state file yet.
    fs.rmSync(path.join(server, 'docker/state'), { recursive: true });
    fs.writeFileSync(path.join(root, 'c/backend'), 'latest');
    const curl = path.join(root, 'bin/curl');
    // HTTPS does not answer while the proxy points to the new version.
    fs.writeFileSync(curl, fs.readFileSync(curl, 'utf8').replace('*) [', '*) [ "$place" = backend-2 ] && { printf 503; exit; }; ['));
    const run = deploy();

    expectOldInCharge(run, 'latest');
    expect(read('server/docker/state/upstream.caddy')).toBe('reverse_proxy backend:4004');
  });

  test('when neither version can take over, the proxy stays with the one that may still answer', () => {
    const docker = path.join(root, 'bin/docker');
    // The old backend dies during the switch and does not start again.
    fs.writeFileSync(docker, fs.readFileSync(docker, 'utf8').replace("|| load;;", '|| { load; rm -f "$STATE/c/backend"; touch "$STATE/dead"; };;')
      .replace("--no-build '*) ", "--no-build '*) [ ! -e \"$STATE/dead\" ] || exit 1; "));
    const curl = path.join(root, 'bin/curl');
    fs.writeFileSync(curl, fs.readFileSync(curl, 'utf8').replace('*) [', '*) [ "$place" = backend-2 ] && { printf 503; exit; }; ['));
    const run = deploy();

    expect(run.stderr).toContain('is not ready: the app is DOWN, or the failed version still answers');
    expect({ status: run.status, running: running(), proxy: read('loaded') }).toEqual({ status: 1, running: ['backend-2'], proxy: 'backend-2' });
  });

  test('a run beside another one is refused', () => {
    executable(path.join(root, 'bin/flock'), 'exit 1');
    const run = deploy();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('a deployment or another stack.sh is running');
    expect(calls()).toEqual([]);
  });

  test.each(['"app.example.invalid"', "'app.example.invalid'", 'app.example.invalid\r'])('SERVER_NAME=%j is read as Compose does', (name) => {
    fs.writeFileSync(path.join(server, '.env'), `SERVER_NAME=${name}\n`);
    const curl = path.join(root, 'bin/curl');
    fs.writeFileSync(curl, fs.readFileSync(curl, 'utf8').replace('place=$(', 'case "$*" in *resolve*" https://app.example.invalid:443/"*) ;; *resolve*) exit 3;; esac\nplace=$('));
    expect(deploy().status).toBe(0);
  });

  test('an old backend that cannot be removed does not undo the deployment', () => {
    const run = deploy({ REMOVE_FAILS: '1' });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('the old backend (backend) could not be removed');
    expect(read('loaded')).toBe('backend-2');
  });

  describe('first run on a server with one backend', () => {
    beforeEach(() => {
      const origin = path.join(root, 'origin');
      fs.writeFileSync(path.join(origin, 'docker-compose.yml'), 'one place\n');
      git(origin, 'commit', '-qam', 'one place');
      git(server, 'pull', '-q');
      before = git(server, 'rev-parse', 'HEAD');
      fs.writeFileSync(path.join(origin, 'docker-compose.yml'), 'two places\n');
      git(origin, 'commit', '-qam', 'two places');
      target = git(origin, 'rev-parse', 'HEAD');
      fs.rmSync(path.join(server, 'docker/state'), { recursive: true });
      fs.writeFileSync(path.join(root, 'c/backend'), 'latest');
      fs.writeFileSync(path.join(root, 'proxy'), 'one');
    });

    test('changes to two places', () => {
      const run = deploy();

      expect(run.status).toBe(0);
      expect(running()).toEqual(['backend-2']);
      expect(read('loaded')).toBe('backend-2');
      expect(calls()).toContain('docker tag sha256:abc saps4hana-fullstack:latest');
      expect(read('server/docker/state/stack.env')).toContain('PREVIOUS_TAG=latest');
    });

    test.each([...FAULTS, ['HTTPS does not answer with the new version', { IGNORES: '1' }]])('when %s, the old layout runs again', (_name, faults) => {
      if (faults.IGNORES) {
        // The new proxy starts but keeps pointing to the old backend.
        const docker = path.join(root, 'bin/docker');
        fs.writeFileSync(docker, fs.readFileSync(docker, 'utf8').replace('load() { if two;', 'load() { if false;'));
      }
      const run = deploy(faults);

      expectOldInCharge(run, 'latest');
      expect(read('proxy')).toBe('one');
      expect(read('server/docker/state/stack.env')).toBeNull();
    });
  });

  test.each([
    ['both settings', 'SESSION_PASSWORD_KEY=k\nSESSION_STORE_PASSWORD=p\n', {}, true],
    ['both settings, but it does not start', 'SESSION_PASSWORD_KEY=k\nSESSION_STORE_PASSWORD=p\n', { STORE_FAILS: '1' }, true],
    ['one setting', 'SESSION_PASSWORD_KEY=k\nSESSION_STORE_PASSWORD=\n', {}, false]
  ])('session store with %s: started before the backend only when set up, and never a reason to stop', (_name, settings, faults, starts) => {
    fs.appendFileSync(path.join(server, '.env'), settings);
    const run = deploy(faults);

    expect(run.status).toBe(0);
    const store = calls().indexOf('docker compose up -d session-store');
    expect(store > -1).toBe(starts);
    if (starts) expect(store).toBeLessThan(calls().findIndex((call) => call.includes('--no-build backend-2')));
    expect(run.stderr.includes('the session store did not start')).toBe(Boolean(faults.STORE_FAILS));
  });

  test('without SERVER_NAME there is no proxy to switch: nothing is deployed', () => {
    fs.writeFileSync(path.join(server, '.env'), 'SERVER_NAME=\n');
    const run = deploy();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('SERVER_NAME is not set');
    expect(calls()).toEqual([]);
  });

  describe('stack.sh', () => {
    const stack = (command, faults) => {
      const dir = path.join(server, 'tools/docker');
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(TOOLS, 'stack.sh'), path.join(dir, 'stack.sh'));
      return spawnSync('bash', [path.join(dir, 'stack.sh'), command], { env: env(faults), encoding: 'utf8' });
    };

    test('start without a state file runs the image "latest" in the first place', () => {
      fs.rmSync(path.join(server, 'docker/state'), { recursive: true });
      fs.rmSync(path.join(root, 'c/backend'));
      expect(stack('start').status).toBe(0);
      expect(read('c/backend')).toBe('latest');
      expect(read('server/docker/state/upstream.caddy')).toBe('reverse_proxy backend:4004');
      expect(calls().filter((call) => call.includes(' build '))).toEqual([]);
    });

    test('start on a new server builds a release', () => {
      fs.rmSync(path.join(server, 'docker/state'), { recursive: true });
      fs.writeFileSync(path.join(root, 'images'), '');
      expect(stack('start').status).toBe(0);
      expect(read('c/backend')).toMatch(/^[0-9a-f]{12}-\d{14}$/);
    });

    test('back runs the previous release in the other place; a second time returns', () => {
      expect(stack('back').status).toBe(0);
      expect({ running: running(), tag: read('c/backend-2'), proxy: read('loaded') }).toEqual({ running: ['backend-2'], tag: 'older', proxy: 'backend-2' });
      expect(stack('back').status).toBe(0);
      expect(read('c/backend')).toBe('old');
    });

    test('back keeps the running release when the previous one does not get ready, or when there is none', () => {
      expect(stack('back', { BROKEN: 'ready' }).stderr).toContain('older does not run; going on with old');
      expect({ running: running(), proxy: read('loaded') }).toEqual({ running: ['backend'], proxy: 'backend' });
      fs.writeFileSync(path.join(server, 'docker/state/stack.env'), 'ACTIVE=backend\nACTIVE_TAG=old\nPREVIOUS_TAG=\n');
      expect(stack('back')).toMatchObject({ status: 1, stderr: expect.stringContaining('no previous release') });
    });

    test('back does not take the page of the version to be replaced for the one before /version', () => {
      fs.writeFileSync(path.join(server, 'docker/state/stack.env'), 'ACTIVE=backend\nACTIVE_TAG=old\nPREVIOUS_TAG=latest\n');
      expect(stack('back', { IGNORES_SIGNAL: '1' })).toMatchObject({ status: 1, stderr: expect.stringContaining('latest does not run') });
      expect({ running: running(), proxy: read('loaded') }).toEqual({ running: ['backend'], proxy: 'backend' });
      expect(stack('back').status).toBe(0);
      expect(read('c/backend-2')).toBe('latest');
    });

    test.each([['start', 'backend', 'old'], ['back', 'backend-2', 'older']])('%s works when the active backend is down and another one was left over', (command, place, tag) => {
      fs.rmSync(path.join(root, 'c/backend'));
      fs.writeFileSync(path.join(root, 'c/backend-2'), 'half');
      fs.writeFileSync(path.join(root, 'loaded'), 'backend-2');
      expect(stack(command).status).toBe(0);
      expect({ running: running(), tag: read(`c/${place}`), proxy: read('loaded') }).toEqual({ running: [place], tag, proxy: place });
    });

    test('while the active backend does not start, the proxy stays with the one left over', () => {
      fs.rmSync(path.join(root, 'c/backend'));
      fs.writeFileSync(path.join(root, 'c/backend-2'), 'half');
      fs.writeFileSync(path.join(root, 'loaded'), 'backend-2');
      expect(stack('back', { START_FAILS: '1' })).toMatchObject({ status: 1, stderr: expect.stringContaining('backend-2 was left running') });
      expect({ running: running(), proxy: read('loaded') }).toEqual({ running: ['backend-2'], proxy: 'backend-2' });
    });

    test('a state file that cannot be written completely never replaces the one in place', () => {
      executable(path.join(root, 'bin/cat'), 'exit 1'); // a full disk
      const run = spawnSync('bash', ['-s', TOOLS, server], { env: env(), encoding: 'utf8', input: '. "$1/stack.sh"; cd "$2"; if switch_to backend-2; then echo switched; fi' });
      fs.rmSync(path.join(root, 'bin/cat'));
      expect(run.stdout).toBe('');
      expect(read('server/docker/state/upstream.caddy')).toBe('reverse_proxy backend:4004');
      expect(calls().filter((call) => call.includes('USR1'))).toEqual([]);
    });

    test('an unknown command explains the known ones', () => {
      expect(stack('restart')).toMatchObject({ status: 2, stderr: expect.stringContaining('stack.sh start') });
    });
  });
});
