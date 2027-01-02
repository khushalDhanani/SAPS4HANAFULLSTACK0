'use strict';

/**
 * Automated rediss:// TLS verification against real Valkey containers:
 *   1. Trusted CA via NODE_EXTRA_CA_CERTS succeeds and round-trips data without leaking credentials.
 *   2. Untrusted CA (default trust store) is rejected during TLS handshake without leaking credentials.
 *   3. Hostname mismatch (valid CA, wrong certificate SAN) is rejected without leaking credentials.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const IMAGE = 'valkey/valkey:8.1.13-alpine';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

function pickFreePort() {
  return Number(execFileSync(process.execPath, [
    '-e',
    "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"
  ], { encoding: 'utf8' }).trim());
}

function generateCerts(dir) {
  const caKey = path.join(dir, 'ca.key');
  const caCrt = path.join(dir, 'ca.crt');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', caKey, '-out', caCrt, '-days', '1',
    '-subj', '/CN=TestRedisCA'
  ], { stdio: 'pipe' });

  const makeServerCert = (prefix, san) => {
    const key = path.join(dir, `${prefix}.key`);
    const csr = path.join(dir, `${prefix}.csr`);
    const crt = path.join(dir, `${prefix}.crt`);
    const ext = path.join(dir, `${prefix}.ext`);
    fs.writeFileSync(ext, `subjectAltName=${san}\n`);
    execFileSync('openssl', [
      'req', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', key, '-out', csr, '-subj', `/CN=${prefix}`
    ], { stdio: 'pipe' });
    execFileSync('openssl', [
      'x509', '-req', '-in', csr, '-CA', caCrt, '-CAkey', caKey, '-CAcreateserial',
      '-out', crt, '-days', '1', '-extfile', ext
    ], { stdio: 'pipe' });
    // Valkey runs as uid 999 inside the container and must be able to read mounted cert/key files.
    fs.chmodSync(key, 0o644);
    fs.chmodSync(crt, 0o644);
  };

  makeServerCert('valid', 'DNS:localhost,IP:127.0.0.1');
  makeServerCert('mismatch', 'DNS:wrong-host.example.invalid');
  // Valkey runs as uid 999 with --cap-drop ALL, so on Linux it also needs execute/read on the mounted directory itself.
  fs.chmodSync(dir, 0o755);
  fs.chmodSync(caCrt, 0o644);
  return { caCrt };
}

function startTlsValkey(certDir, certPrefix, sni) {
  const name = `saps4hana-redis-tls-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const password = crypto.randomBytes(24).toString('hex');
  const port = pickFreePort();
  const cmd = [
    'printf "requirepass %s\\n" "$REDIS_PASSWORD" |',
    'exec valkey-server - --save "" --appendonly no --protected-mode yes',
    '--port 0 --tls-port 6379',
    `--tls-cert-file /tls/${certPrefix}.crt`,
    `--tls-key-file /tls/${certPrefix}.key`,
    '--tls-ca-cert-file /tls/ca.crt',
    '--tls-auth-clients no'
  ].join(' ');
  docker(
    'run', '-d', '--rm', '--name', name,
    '--read-only', '--cap-drop', 'ALL',
    '--memory', '128m', '--memory-swap', '128m',
    '-v', `${certDir}:/tls:ro`,
    '-e', `REDIS_PASSWORD=${password}`,
    '-p', `127.0.0.1:${port}:6379`,
    IMAGE, 'sh', '-c', cmd
  );
  const waitReady = async (timeoutMs = 10000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const out = docker(
          'exec', name, 'sh', '-c',
          `REDISCLI_AUTH="$REDIS_PASSWORD" valkey-cli --tls --cacert /tls/ca.crt --sni ${sni} -h 127.0.0.1 -p 6379 ping`
        );
        if (out.includes('PONG')) return true;
      } catch {
        // still booting
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(`TLS Valkey container ${name} did not become ready within ${timeoutMs} ms`);
  };
  const stop = () => {
    try { docker('rm', '-f', name); } catch { /* already gone */ }
  };
  return { name, url: `rediss://127.0.0.1:${port}`, password, waitReady, stop };
}

function runTlsProbe({ url, password, extraCaCerts }) {
  const script = `
    const { redisCacheSettings } = require('./srv/common/redisConfig');
    const { createRedisCache } = require('./srv/common/redisCache');
    const logger = require('./srv/common/logger')('redis-cache');
    const warnings = [];
    const origWarn = logger.warn.bind(logger);
    logger.warn = (...args) => { warnings.push(args.join(' ')); };
    (async () => {
      const cfg = redisCacheSettings({
        REDIS_URL: process.env.PROBE_URL,
        REDIS_PASSWORD: process.env.PROBE_PASSWORD,
        REDIS_KEY_PREFIX: 'tls-test:',
        REDIS_CONNECT_TIMEOUT_MS: '1500',
        REDIS_COMMAND_TIMEOUT_MS: '1000',
        REDIS_FAILURE_THRESHOLD: '1'
      });
      const cache = createRedisCache(cfg);
      const connected = await cache.connect();
      const ping = connected ? await cache.ping() : 'DOWN';
      const setOk = connected ? await cache.set('tls-key', { secure: true }, 5000) : false;
      const got = connected ? await cache.get('tls-key') : { hit: false };
      cache.close();
      logger.warn = origWarn;
      console.log(JSON.stringify({ connected, ping, setOk, got, warnings }));
    })();
  `;
  const env = { ...process.env, PROBE_URL: url, PROBE_PASSWORD: password };
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (extraCaCerts) env.NODE_EXTRA_CA_CERTS = extraCaCerts;
  else delete env.NODE_EXTRA_CA_CERTS;
  const stdout = execFileSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '../..'),
    env,
    encoding: 'utf8',
    timeout: 20000
  });
  const lines = stdout.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

describe('Redis/Valkey rediss:// TLS certificate verification', () => {
  let certDir;
  let caCrt;
  let validServer;
  let mismatchServer;

  beforeAll(async () => {
    certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saps4hana-redis-tls-'));
    ({ caCrt } = generateCerts(certDir));
    validServer = startTlsValkey(certDir, 'valid', 'localhost');
    mismatchServer = startTlsValkey(certDir, 'mismatch', 'wrong-host.example.invalid');
    await Promise.all([validServer.waitReady(), mismatchServer.waitReady()]);
  }, 60000);

  afterAll(() => {
    if (validServer) validServer.stop();
    if (mismatchServer) mismatchServer.stop();
    if (certDir) fs.rmSync(certDir, { recursive: true, force: true });
  });

  test('trusted CA via NODE_EXTRA_CA_CERTS connects over rediss:// and round-trips data', () => {
    const res = runTlsProbe({ url: validServer.url, password: validServer.password, extraCaCerts: caCrt });
    expect(res.connected).toBe(true);
    expect(res.ping).toBe('UP');
    expect(res.setOk).toBe(true);
    expect(res.got).toMatchObject({ hit: true, value: { secure: true } });
    expect(res.warnings.join('\n')).not.toContain(validServer.password);
  });

  test('untrusted CA is rejected over rediss:// without leaking credentials', () => {
    const res = runTlsProbe({ url: validServer.url, password: validServer.password, extraCaCerts: null });
    expect(res.connected).toBe(false);
    expect(res.ping).toBe('DOWN');
    expect(res.setOk).toBe(false);
    expect(res.got).toEqual({ hit: false });
    const joined = res.warnings.join('\n');
    expect(joined).toMatch(/self[- ]signed|unable to verify|unable to get local issuer|certificate/i);
    expect(joined).not.toContain(validServer.password);
  });

  test('hostname mismatch is rejected over rediss:// even when CA is trusted, without leaking credentials', () => {
    const res = runTlsProbe({ url: mismatchServer.url, password: mismatchServer.password, extraCaCerts: caCrt });
    expect(res.connected).toBe(false);
    expect(res.ping).toBe('DOWN');
    expect(res.setOk).toBe(false);
    expect(res.got).toEqual({ hit: false });
    const joined = res.warnings.join('\n');
    expect(joined).toMatch(/altname|does not match|hostname|IP/i);
    expect(joined).not.toContain(mismatchServer.password);
  });
});
