'use strict';

/**
 * Whether a push to main changes what runs on sapserver, so that the owner knows if a deployment is needed; merges of
 * docs, tests or WORKSTATUS.md only need none (SD-02, docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md).
 * The deployment itself starts by hand (deploy-sapserver in .github/workflows/ci.yml) and restarts the backend.
 *
 * Runtime files: what the Dockerfile copies into the image, what docker-compose.yml mounts or reads, and the build
 * inputs. When the changed files cannot be listed (first push, force push, git error) the answer is "deploy".
 *
 * CLI: BEFORE=<sha> AFTER=<sha> node tools/docker/deployScope.js  ->  prints "runtime=true|false" (GITHUB_OUTPUT).
 */

const { execFileSync } = require('child_process');

const RUNTIME_FILES = new Set([
  'Dockerfile', '.dockerignore', 'docker-compose.yml', 'package.json', 'package-lock.json', '.npmrc',
  'server.js', 'xs-security.json', 'tools/reconcile-tx-attempts.js',
  'app/fiori-app/package.json', 'app/fiori-app/package-lock.json', 'app/fiori-app/ui5.yaml'
]);
const RUNTIME_DIRS = ['srv/', 'db/', 'config/', 'docker/', 'app/fiori-app/webapp/'];

function isRuntimePath(file) {
  const f = String(file || '').trim();
  return RUNTIME_FILES.has(f) || RUNTIME_DIRS.some((d) => f.startsWith(d));
}

/**
 * @param {string[]|null} files changed files, or null when they could not be listed
 * @returns {{ runtime: boolean, reason: string }}
 */
function deployScope(files) {
  if (!Array.isArray(files)) return { runtime: true, reason: 'changed files unknown: deploying' };
  const hit = files.find(isRuntimePath);
  return hit
    ? { runtime: true, reason: `runtime file changed: ${hit}` }
    : { runtime: false, reason: `no runtime file among ${files.length} changed file(s)` };
}

/** The files changed between two commits, or null when that cannot be told. */
function changedFiles(before, after, exec = execFileSync) {
  const sha = /^[0-9a-f]{7,40}$/;
  if (!sha.test(String(before || '')) || /^0+$/.test(before) || !sha.test(String(after || ''))) return null;
  try {
    return exec('git', ['diff', '--name-only', before, after], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

if (require.main === module) {
  const result = deployScope(changedFiles(process.env.BEFORE, process.env.AFTER));
  console.error(`deploy scope: ${result.reason}`);
  console.log(`runtime=${result.runtime}`);
}

module.exports = { isRuntimePath, deployScope, changedFiles, RUNTIME_DIRS, RUNTIME_FILES };
