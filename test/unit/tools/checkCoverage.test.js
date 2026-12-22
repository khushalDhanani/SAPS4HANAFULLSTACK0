'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const libCoverage = require('istanbul-lib-coverage');
const { mergeFiles, checkThresholds } = require('../../../tools/ci/check-coverage');

const ROOT = '/repo';
const loc = { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } };
// One file with `hits.length` statements; hits[i] is the run count of statement i.
const file = (rel, hits) => ({
    path: `${ROOT}/${rel}`,
    statementMap: Object.fromEntries(hits.map((_, i) => [i, loc])),
    fnMap: {}, branchMap: {}, f: {}, b: {},
    s: Object.fromEntries(hits.map((h, i) => [i, h]))
});
const mapOf = (...files) => libCoverage.createCoverageMap(Object.fromEntries(files.map((f) => [f.path, f])));

describe('tools/ci/check-coverage.js', () => {
    it('runs in CI with the package versions of the root lockfile', () => {
        const root = require('../../../package-lock.json').packages;
        const { '': _own, ...ci } = require('../../../tools/ci/package-lock.json').packages;
        expect(Object.keys(ci)).toContain('node_modules/istanbul-lib-coverage');
        // npm may nest a package where the project needs a second version of it.
        for (const [name, { version }] of Object.entries(ci)) {
            const versions = Object.keys(root).filter((k) => k.endsWith(name)).map((k) => root[k].version);
            expect([name, versions]).toEqual([name, expect.arrayContaining([version])]);
        }
    });

    it('merges shards so a statement run in any shard counts as covered', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
        const a = path.join(dir, 'a.json');
        const b = path.join(dir, 'b.json');
        fs.writeFileSync(a, JSON.stringify(mapOf(file('srv/x.js', [1, 0])).toJSON()));
        fs.writeFileSync(b, JSON.stringify(mapOf(file('srv/x.js', [0, 2])).toJSON()));
        const summary = mergeFiles([a, b]).fileCoverageFor(`${ROOT}/srv/x.js`).toSummary();
        expect(summary.statements.pct).toBe(100);
        fs.rmSync(dir, { recursive: true });
    });

    it('refuses a run with no shard coverage', () => {
        expect(() => mergeFiles([])).toThrow('no coverage-final.json');
    });

    it('takes path-group files out of global, as Jest does', () => {
        const map = mapOf(file('srv/auth/a.js', [0, 0]), file('srv/other.js', [1, 1]));
        expect(checkThresholds(map, { global: { statements: 90 }, './srv/auth/': { statements: 0 } }, ROOT)).toEqual([]);
        expect(checkThresholds(map, { global: { statements: 90 } }, ROOT)).toEqual(['Coverage for statements (50%) does not meet "global" threshold (90%)']);
    });

    it('keeps the trailing-slash rule: ./srv/auth/ is not srv/authorization/, ./srv/authorization is a plain prefix', () => {
        const map = mapOf(file('srv/auth/a.js', [1]), file('srv/authorization/b.js', [0]), file('srv/authorization-service.js', [0]));
        expect(checkThresholds(map, { './srv/auth/': { statements: 100 } }, ROOT)).toEqual([]);
        expect(checkThresholds(map, { './srv/authorization': { statements: 1 } }, ROOT)).toEqual(['Coverage for statements (0%) does not meet "./srv/authorization" threshold (1%)']);
    });

    it('fails a path key that matches no file, a glob key, and an uncovered-count limit', () => {
        const map = mapOf(file('srv/x.js', [1, 0, 0]));
        expect(checkThresholds(map, { './srv/missing/': { lines: 1 } }, ROOT)).toEqual(['Coverage data for ./srv/missing/ was not found.']);
        expect(checkThresholds(map, { './srv/**/*.js': { lines: 1 } }, ROOT)[0]).toMatch(/Glob threshold key/);
        expect(checkThresholds(map, { global: { statements: -1 } }, ROOT)).toEqual(['Uncovered count for statements (2) exceeds global threshold (1)']);
    });
});
