'use strict';

/**
 * Starts a throwaway Valkey/Redis cache container on a local loopback port for
 * end-to-end stress and failure-injection tests.
 */

const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

function _pickFreePort() {
  // Node's child_process sync probe keeps startRedisCacheServer synchronous like test/support/sessionStore.js.
  const out = execFileSync(process.execPath, [
    '-e',
    "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"
  ], { encoding: 'utf8' }).trim();
  return Number(out);
}

function startRedisCacheServer({ maxMemory = '64mb', policy = 'allkeys-lru', image = 'valkey/valkey:8.1.13-alpine' } = {}) {
  const name = `saps4hana-redis-test-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const password = crypto.randomBytes(32).toString('hex');
  const port = _pickFreePort();
  const cmd = `printf "requirepass %s\\n" "$REDIS_PASSWORD" | exec valkey-server - --save "" --appendonly no --maxmemory ${maxMemory} --maxmemory-policy ${policy} --protected-mode yes`;
  docker(
    'run', '-d', '--rm', '--name', name,
    '--read-only', '--cap-drop', 'ALL',
    '--memory', '128m', '--memory-swap', '128m',
    '-e', `REDIS_PASSWORD=${password}`,
    '-p', `127.0.0.1:${port}:6379`,
    image, 'sh', '-c', cmd
  );
  const url = `redis://127.0.0.1:${port}`;
  const cli = (...args) => docker('exec', name, 'sh', '-c', `REDISCLI_AUTH="$REDIS_PASSWORD" valkey-cli ${args.join(' ')}`);

  return {
    name,
    url,
    port: Number(port),
    password,
    cli,
    waitReady: async (timeoutMs = 10000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          if (cli('ping').includes('PONG')) return true;
        } catch {
          // still booting
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`Valkey container ${name} did not become ready within ${timeoutMs} ms`);
    },
    pause: () => docker('pause', name),
    unpause: () => docker('unpause', name),
    restart: () => docker('restart', '-t', '1', name),
    stop: () => { try { docker('rm', '-f', name); } catch { /* already gone */ } }
  };
}

module.exports = { startRedisCacheServer };
