'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');
const AGENTS = path.join(ROOT, 'AGENTS.md');

// Antigravity 1.5.14 dropped everything after byte 23,938 of AGENTS.md (2026-12-18); keep the file under 23 KiB.
const SHARED_BUDGET_BYTES = 23 * 1024;
// Codex cuts AGENTS.md off at `project_doc_max_bytes` (32 KiB by default) without failing the session.
const CODEX_DEFAULT_BYTES = 32 * 1024;

describe('Agent instruction budget', () => {
  const config = fs.readFileSync(path.join(ROOT, '.codex/config.toml'), 'utf8');
  const match = config.match(/^project_doc_max_bytes\s*=\s*(\d+)\s*$/m);
  const size = fs.statSync(AGENTS).size;

  it('sets project_doc_max_bytes at the top level of .codex/config.toml', () => {
    expect(match).not.toBeNull();
    const firstTable = config.search(/^\[/m);
    expect(firstTable === -1 || match.index < firstTable).toBe(true);
  });

  it('fits the whole AGENTS.md inside the Codex budget and the Codex default', () => {
    expect(size).toBeLessThanOrEqual(Number(match[1]));
    expect(size).toBeLessThanOrEqual(CODEX_DEFAULT_BYTES);
  });

  it('keeps AGENTS.md inside the shared budget every agent loads in full', () => {
    expect(size).toBeLessThanOrEqual(SHARED_BUDGET_BYTES);
  });

  it('points only to skill files and sections that exist', () => {
    const text = fs.readFileSync(AGENTS, 'utf8');
    const refs = [...text.matchAll(/`(skills\/[\w-]+\/SKILL\.md)`(?: › "([^"]+)")?/g)];
    expect(refs.length).toBeGreaterThan(0);
    for (const [, file, section] of refs) {
      const skill = fs.readFileSync(path.join(ROOT, file), 'utf8');
      if (section) expect(skill).toMatch(new RegExp(`^## ${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'));
    }
  });
});
