'use strict';

/**
 * Local/self-hosted CAP launcher (`npm start` / `npm run watch`).
 * Spawns Node directly (never `sh -c`) so macOS SIP does not strip `DYLD_LIBRARY_PATH`
 * before `node-rfc` loads the SAP NW RFC SDK.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function buildLaunchEnv(baseEnv = process.env, rootDir = path.resolve(__dirname, '..')) {
  const env = { ...baseEnv };
  const certCandidates = [
    path.join(os.homedir(), '.sap-certs/s4-dev.pem'),
    path.resolve(rootDir, 'certs/ca-bundle.pem')
  ];
  for (const certPath of certCandidates) {
    if (fs.existsSync(certPath)) {
      env.NODE_EXTRA_CA_CERTS = certPath;
    }
  }

  const libName = process.platform === 'darwin' ? 'libsapnwrfc.dylib' : 'libsapnwrfc.so';
  const envKey = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
  const libCandidates = [
    env.SAPNWRFC_HOME && path.join(env.SAPNWRFC_HOME, 'lib'),
    path.resolve(rootDir, 'nwrfcsdk/lib'),
    path.join(os.homedir(), 'nwrfcsdk/lib'),
    '/usr/local/sap/nwrfcsdk/lib'
  ].filter(Boolean);

  for (const dir of libCandidates) {
    if (fs.existsSync(path.join(dir, libName))) {
      const current = env[envKey] ? env[envKey].split(path.delimiter) : [];
      if (!current.includes(dir)) {
        env[envKey] = [dir, ...current].join(path.delimiter);
      }
      break;
    }
  }
  return env;
}

if (require.main === module) {
  const env = buildLaunchEnv();
  const isWatch = process.argv[2] === '--watch';
  const entry = require.resolve(isWatch ? '@sap/cds-dk/bin/cds.js' : '@sap/cds/bin/serve.js');
  const args = isWatch ? ['watch', '--exclude', 'data'] : process.argv.slice(2);
  const result = spawnSync(process.execPath, [entry, ...args], { stdio: 'inherit', env });
  if (result.signal) {
    process.kill(process.pid, result.signal);
  }
  process.exit(result.status ?? 1);
}

module.exports = { buildLaunchEnv };
