'use strict';

/** The session store of docker-compose.yml (its image, command and limits) as a throwaway container on a local port. */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

function startSessionStore() {
  const compose = fs.readFileSync(path.resolve(__dirname, '../../docker-compose.yml'), 'utf8');
  const service = require('yaml').parse(compose).services['session-store'];
  const name = `saps4hana-store-test-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const password = crypto.randomBytes(32).toString('hex');
  docker('run', '-d', '--rm', '--name', name, '--read-only', '--cap-drop', 'ALL', '--user', service.user, '--memory', service.mem_limit,
    '--memory-swap', service.memswap_limit, '-e', `SESSION_STORE_PASSWORD=${password}`, '-p', '127.0.0.1::6379',
    service.image, ...service.command.map((part) => part.replaceAll('$$', '$')));
  const port = docker('port', name, '6379/tcp').split('\n')[0].split(':').pop();
  return {
    env: { SESSION_PASSWORD_KEY: crypto.randomBytes(32).toString('hex'), SESSION_STORE_PASSWORD: password, SESSION_STORE_URL: `redis://127.0.0.1:${port}` },
    /** How many passwords it holds. */
    size: () => Number(docker('exec', name, 'sh', '-c', 'REDISCLI_AUTH="$SESSION_STORE_PASSWORD" valkey-cli dbsize').replace(/\D/g, '')),
    freeze: () => docker('pause', name),
    unfreeze: () => docker('unpause', name),
    stop: () => { try { docker('rm', '-f', name); } catch { /* already gone */ } }
  };
}

module.exports = { startSessionStore };
