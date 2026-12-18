'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../../..');

// Matches AGENTS.md Section 4 reserved root entrypoints, globs, and dotfiles.
const ALLOWED_ROOT_EXACT = new Set([
  'AGENTS.md',
  'GEMINI.md',
  'README.md',
  'WORKSTATUS.md',
  'backup.sh',
  'eslint.config.js',
  'healthcheck.sh',
  'jest.config.js',
  'mta.yaml',
  'opencode.json',
  'package-lock.json',
  'package.json',
  'server.js',
  'xs-security.json'
]);

const ALLOWED_ROOT_PATTERNS = [
  /^\.[^/]+$/, // root dotfiles (.gitignore, .mcp.json, .env*.example, etc.)
  /^Dockerfile(\..+)?$/,
  /^docker-compose(\..+)?\.yml$/,
  /^compose(\..+)?\.yaml$/
];

function isAllowedRootFile(name) {
  return ALLOWED_ROOT_EXACT.has(name) || ALLOWED_ROOT_PATTERNS.some((re) => re.test(name));
}

function walkFiles(dir, matcher, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      walkFiles(full, matcher, out);
    } else if (matcher(entry.name, full)) {
      out.push(full);
    }
  }
  return out;
}

describe('Repository hygiene & AGENTS.md Section 4/5 guards', () => {
  test('repository root contains only reserved entrypoints, config globs, and dotfiles', () => {
    const trackedAndUnignored = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard'],
      { cwd: ROOT, encoding: 'utf8' }
    )
      .split(/\r?\n/)
      .filter((f) => f && !f.includes('/'));

    const unexpected = trackedAndUnignored.filter((f) => !isAllowedRootFile(f));
    expect(unexpected).toEqual([]);
  });

  test('no unit test file exceeds 500 lines (Phase 6 modularization guard)', () => {
    const unitTests = walkFiles(path.join(ROOT, 'test/unit'), (name) => name.endsWith('.test.js'));
    const oversized = unitTests
      .map((file) => {
        const text = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
        return {
          file: path.relative(ROOT, file),
          lines: text ? text.split(/\r?\n/).length : 0
        };
      })
      .filter((entry) => entry.lines > 500);

    expect(oversized).toEqual([]);
  });

  test('every CAP service.js under srv/ is referenced by at least one unit or integration test', () => {
    const serviceFiles = walkFiles(path.join(ROOT, 'srv'), (name) => name === 'service.js');
    const testFiles = [
      ...walkFiles(path.join(ROOT, 'test/unit'), (name) => name.endsWith('.test.js')),
      ...walkFiles(path.join(ROOT, 'test/integration'), (name) => name.endsWith('.test.js'))
    ];
    const testContents = testFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

    const untested = serviceFiles
      .map((f) => path.relative(ROOT, f).replace(/\\/g, '/'))
      .filter((rel) => {
        const noExt = rel.replace(/\.js$/, '');
        const cdsPath = path.join(ROOT, rel.replace(/\.js$/, '.cds'));
        const serviceNames = fs.existsSync(cdsPath)
          ? [...fs.readFileSync(cdsPath, 'utf8').matchAll(/\bservice\s+([A-Za-z0-9_]+)/g)].map((m) => m[1])
          : [];
        const hasPathRef = testContents.includes(rel) || testContents.includes(noExt);
        const hasServiceRef = serviceNames.some((name) => testContents.includes(name));
        return !hasPathRef && !hasServiceRef;
      });

    expect(untested).toEqual([]);
  });
});
