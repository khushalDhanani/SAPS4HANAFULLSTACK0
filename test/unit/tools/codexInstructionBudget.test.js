'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');

// Codex cuts AGENTS.md off at `project_doc_max_bytes` (32 KiB by default) without failing the session.
describe('Codex project instruction budget', () => {
  const config = fs.readFileSync(path.join(ROOT, '.codex/config.toml'), 'utf8');
  const match = config.match(/^project_doc_max_bytes\s*=\s*(\d+)\s*$/m);

  it('sets project_doc_max_bytes at the top level of .codex/config.toml', () => {
    expect(match).not.toBeNull();
    const firstTable = config.search(/^\[/m);
    expect(firstTable === -1 || match.index < firstTable).toBe(true);
  });

  it('fits the whole AGENTS.md inside that budget', () => {
    const size = fs.statSync(path.join(ROOT, 'AGENTS.md')).size;
    expect(size).toBeLessThanOrEqual(Number(match[1]));
  });
});
