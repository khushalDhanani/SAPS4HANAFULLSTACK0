#!/usr/bin/env node
'use strict';

/**
 * tools/scan-secrets.js
 *
 * Automated Secret Scanner for SAP S/4HANA Full-Stack Project.
 * Scans git-tracked files, and new files Git does not ignore, for credential leaks, tokens, private keys, and sensitive environment patterns.
 * Strictly adheres to AGENTS.md Security and Environment rules.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');

// Regex patterns for credential detection
const SECRET_RULES = [
  {
    name: 'Private Key Block',
    regex: /-----BEGIN (?:RSA|EC|DSA|OPENSSH|PGP)?\s*PRIVATE KEY-----/i
  },
  {
    name: 'AWS Access Key ID',
    regex: /\bAKIA[0-9A-Z]{16}\b/
  },
  {
    name: 'NVIDIA NIM API Key',
    regex: /\bnvapi-[A-Za-z0-9_-]{30,}\b/,
    nonTestOnly: true
  },
  {
    name: 'OpenAI API Key',
    regex: /\bsk-[A-Za-z0-9_-]{30,}\b/,
    nonTestOnly: true
  },
  {
    name: 'GitHub Personal Access Token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}\b/,
    nonTestOnly: true
  },
  {
    name: 'Hardcoded S/4HANA Password in non-test file',
    regex: /(?:S4_PASSWORD|S4HANA_PASSWORD|SAP_PASSWORD)\s*[:=]\s*["'][^"'\s${}]{6,}["']/,
    nonTestOnly: true
  },
  {
    name: 'Hardcoded password comparison',
    regex: /(?:timingSafeEqual|compareSync)\([^,)]+,\s*["'`]/,
    nonTestOnly: true
  },
  {
    name: 'Real name in an SAP user field',
    regex: /\b(?:USNAM|ERNAM|AENAM|BNAME|UNAME)\b["'`]?\s*[:=]\s*["'`](?!SAP_USER_\d|KHUSHAL\b|TESTUSER\b|IP\d{10}\b)[A-Za-z]/,
    nonTestOnly: true
  },
  {
    // Audit F-13 (2026-12-09): deployment and configuration templates must not carry a real person's address.
    // Reserved example domains (RFC 2606 / 6761) and the template placeholder domain stay allowed.
    name: 'Email address in deployment configuration',
    regex: /[A-Za-z0-9._%+-]+@(?!(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost|your-company\.com)(?![A-Za-z0-9-]|\.[A-Za-z0-9]))[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/,
    appliesTo: (relPath) => /^(?:config\/|docker-compose[^/]*\.ya?ml$|docker\/|\.env[^/]*\.example$)/.test(relPath)
  },
  {
    name: 'Private network address',
    regex: /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.])/,
    nonTestOnly: true
  }
];

// Keys in .env.local and .env whose real values must never be in a tracked file, in any form. The app no longer uses
// the two AI keys, but an old .env may still hold them.
const LOCAL_SECRET_KEYS = [
  'S4_PASSWORD',
  'LOCAL_DEV_PASSWORD',
  'LOCAL_AUTH_SECRET',
  'NVIDIA_API_KEY',
  'AICORE_SERVICE_KEY',
  'POSTGRES_PASSWORD',
  'CDS_REQUIRES_DB_CREDENTIALS_PASSWORD',
  'REDIS_PASSWORD',
  'SESSION_STORE_PASSWORD',
  'SESSION_PASSWORD_KEY'
];
const MIN_LOCAL_VALUE_LENGTH = 8; // shorter values match ordinary words and would only produce noise

// File exclusions
const IGNORED_PATHS = [
  'node_modules',
  '.git',
  'dist',
  'package-lock.json',
  'test-results',
  'tools/scan-secrets.js'
];

// Fails closed: an empty file list would otherwise report "0 secrets" without scanning anything.
function getTrackedFiles(exec = execSync) {
  let stdout;
  try {
    stdout = exec('git ls-files --cached --others --exclude-standard', { cwd: PROJECT_ROOT, encoding: 'utf8' });
  } catch (err) {
    throw new Error(`Cannot list tracked files (git ls-files failed): ${err.message}`);
  }
  const files = String(stdout)
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
    .filter((f) => !IGNORED_PATHS.some((ignored) => f.startsWith(ignored)));
  if (files.length === 0) {
    throw new Error('git ls-files returned no files to scan');
  }
  return files;
}

function verifyGitignore(exec = execSync) {
  const gitignorePath = path.join(PROJECT_ROOT, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    return { ok: false, message: '.gitignore does not exist!' };
  }

  const gitignoreContent = fs.readFileSync(gitignorePath, 'utf8');
  // config/app-users.json is the generated sign-in list (tools/import-users.js): real user names and their roles.
  const requiredPatterns = ['.env', '.env.*', '.env.local', 'config/app-users.json'];
  const missing = requiredPatterns.filter((pattern) => !gitignoreContent.includes(pattern));

  if (missing.length > 0) {
    return { ok: false, message: `Missing required secret patterns in .gitignore: ${missing.join(', ')}` };
  }

  // Only the explicitly permitted templates may be tracked; their contents are still scanned.
  const allowedTemplates = ['.env.example', '.env.docker.example'];
  try {
    const rawTracked = exec('git ls-files .env .env.local .env.*', { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
    const trackedSecrets = rawTracked
      .split('\n')
      .map((f) => f.trim())
      .filter((f) => f && !allowedTemplates.includes(f));

    if (trackedSecrets.length > 0) {
      return { ok: false, message: `FATAL: Sensitive environment file(s) are tracked in git: ${trackedSecrets.join(', ')}` };
    }
  } catch (_) {
    // ignore
  }

  return { ok: true };
}

/** Real secret values and the SAP host from the local environment files; none in CI, where they do not exist. */
function localSecretValues(read) {
  if (!read) {
    return [...new Set(['.env.local', '.env'].flatMap((file) => localSecretValues(() => fs.readFileSync(path.join(PROJECT_ROOT, file), 'utf8'))))];
  }
  let env;
  try {
    env = require('dotenv').parse(read());
  } catch (_) {
    return [];
  }
  const values = LOCAL_SECRET_KEYS.map((key) => String(env[key] || '').trim());
  try {
    values.push(new URL(env.S4_DESTINATION_URL).hostname);
  } catch (_) { /* no URL configured */ }
  return values.filter((value) => value.length >= MIN_LOCAL_VALUE_LENGTH);
}

/** Reports the file and line only: a finding must never print the value it found. */
function findLocalValues(relPath, content, values) {
  const findings = [];
  content.split('\n').forEach((line, idx) => {
    if (values.some((value) => line.includes(value))) {
      findings.push({ file: relPath, line: idx + 1, rule: 'Value from the local environment file', snippet: '' });
    }
  });
  return findings;
}

const USER_COLUMNS = new Set(['USNAM', 'ERNAM', 'AENAM', 'BNAME', 'UNAME']);
const NEUTRAL_USER = /^(?:SAP_USER_\d+|KHUSHAL|TESTUSER|IP\d{10}|[^A-Za-z]*)$/;

/** Real names in the user column of a Markdown table: the rule for "BNAME: 'name'" does not see those. */
function findUserNamesInTables(relPath, content) {
  if (!relPath.endsWith('.md')) return [];
  const cells = (line) => (line.trim().startsWith('|') ? line.split('|').slice(1, -1).map((c) => c.trim().replace(/`/g, '')) : null);
  const lines = content.split('\n');
  const findings = [];
  let userColumns = [];
  lines.forEach((line, idx) => {
    const row = cells(line);
    if (!row) {
      userColumns = [];
    } else if (/^\s*\|[\s:|-]+$/.test(lines[idx + 1] || '')) {
      userColumns = row.flatMap((name, i) => (USER_COLUMNS.has(name) ? [i] : []));
    } else if (userColumns.some((i) => !NEUTRAL_USER.test(row[i] || ''))) {
      findings.push({ file: relPath, line: idx + 1, rule: 'Real name in an SAP user table', snippet: '' });
    }
  });
  return findings;
}

function scanFile(relPath, localValues = []) {
  const fullPath = path.join(PROJECT_ROOT, relPath);
  if (!fs.existsSync(fullPath)) return [];
  try {
    if (!fs.statSync(fullPath).isFile()) return [];
  } catch (_) {
    return [];
  }

  // Check if binary
  const buffer = fs.readFileSync(fullPath);
  for (let i = 0; i < Math.min(buffer.length, 512); i++) {
    if (buffer[i] === 0) return []; // Binary file
  }

  const content = buffer.toString('utf8');
  const lines = content.split('\n');
  const findings = [...findLocalValues(relPath, content, localValues), ...findUserNamesInTables(relPath, content)];
  const isTest = relPath.startsWith('test/') || relPath.includes('.test.') || relPath.includes('fixtures/');

  lines.forEach((line, idx) => {
    SECRET_RULES.forEach((rule) => {
      if (rule.nonTestOnly && isTest) return;
      if (typeof rule.appliesTo === 'function' && !rule.appliesTo(relPath)) return;

      if (rule.regex.test(line)) {
        findings.push({
          file: relPath,
          line: idx + 1,
          rule: rule.name,
          snippet: line.trim().slice(0, 80)
        });
      }
    });
  });

  return findings;
}

function run() {
  console.log('[SECRET SCAN] Starting automated secret and credential scan...');

  const gitignoreCheck = verifyGitignore();
  if (!gitignoreCheck.ok) {
    console.error(`[SECRET SCAN] FAILED: ${gitignoreCheck.message}`);
    process.exit(1);
  }

  let trackedFiles;
  try {
    trackedFiles = getTrackedFiles();
  } catch (err) {
    console.error(`[SECRET SCAN] FAILED: ${err.message}`);
    process.exit(1);
  }
  console.log(`[SECRET SCAN] Inspecting ${trackedFiles.length} tracked files against ${SECRET_RULES.length} detection rules...`);

  let allFindings = [];
  const localValues = localSecretValues();
  for (const file of trackedFiles) {
    const findings = scanFile(file, localValues);
    if (findings.length > 0) {
      allFindings = allFindings.concat(findings);
    }
  }

  if (allFindings.length > 0) {
    console.error(`\n[SECRET SCAN] VIOLATION DETECTED: Found ${allFindings.length} exposed secret(s):`);
    allFindings.forEach((f) => {
      console.error(`  - ${f.file}:${f.line} [${f.rule}]`);
    });
    console.error('\nImmediate action required: Remove credentials from code, rotate keys, and use environment variables.');
    process.exit(1);
  }

  console.log('[SECRET SCAN] SUCCESS: 0 secrets, credentials, or private keys detected. Gitignore rules verified.\n');
  process.exit(0);
}

if (require.main === module) {
  run();
}

module.exports = { scanFile, verifyGitignore, getTrackedFiles, SECRET_RULES, localSecretValues, findLocalValues, findUserNamesInTables };
