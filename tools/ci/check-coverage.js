#!/usr/bin/env node
'use strict';

/**
 * Merges the coverage-final.json files of the Jest CI shards and checks jest.config.js coverageThreshold on the
 * merged map, with Jest 30's own rules (@jest/reporters CoverageReporter._checkThreshold): a path key takes the files
 * under that prefix, those files leave `global`, and a path key that matches no file is an error. Glob keys are refused
 * (Jest handles them per file; this config has none). Writes the merged report (text-summary, json-summary, lcov).
 *
 * Usage: node tools/ci/check-coverage.js <outDir> <coverage-final.json>...
 */

const fs = require('node:fs');
const path = require('node:path');
const libCoverage = require('istanbul-lib-coverage');
const libReport = require('istanbul-lib-report');
const reports = require('istanbul-reports');

const KEYS = ['statements', 'branches', 'lines', 'functions'];

function mergeFiles(files) {
    if (!files.length) throw new Error('no coverage-final.json given');
    const map = libCoverage.createCoverageMap({});
    for (const f of files) map.merge(JSON.parse(fs.readFileSync(f, 'utf8')));
    if (!map.files().length) throw new Error('merged coverage map is empty');
    return map;
}

function check(name, thresholds, summary) {
    return KEYS.flatMap((key) => {
        const t = thresholds[key];
        if (t === undefined) return [];
        const { pct, total, covered } = summary[key];
        if (t < 0) return -t < total - covered ? [`Uncovered count for ${key} (${total - covered}) exceeds ${name} threshold (${-t})`] : [];
        return pct < t ? [`Coverage for ${key} (${pct}%) does not meet "${name}" threshold (${t}%)`] : [];
    });
}

/** Errors (empty = pass) for `thresholds` (jest.config.js coverageThreshold) on `map`; keys resolve against rootDir. */
function checkThresholds(map, thresholds, rootDir) {
    const groups = Object.keys(thresholds).filter((g) => g !== 'global');
    const refused = groups.filter((g) => /[*?[\]{}!]/.test(g));
    if (refused.length) return refused.map((g) => `Glob threshold key "${g}" is not supported by tools/ci/check-coverage.js`);
    const prefix = Object.fromEntries(groups.map((g) => {
        const abs = path.resolve(rootDir, g);
        return [g, g.endsWith('/') && !abs.endsWith(path.sep) ? abs + path.sep : abs];
    }));
    const files = map.files();
    const inGroup = Object.fromEntries(groups.map((g) => [g, files.filter((f) => f.startsWith(prefix[g]))]));
    const grouped = new Set(Object.values(inGroup).flat());
    const summaryOf = (list) => {
        const s = libCoverage.createCoverageSummary();
        list.forEach((f) => s.merge(map.fileCoverageFor(f).toSummary()));
        return s;
    };
    const errors = [];
    for (const g of groups) {
        if (!inGroup[g].length) errors.push(`Coverage data for ${g} was not found.`);
        else errors.push(...check(g, thresholds[g], summaryOf(inGroup[g])));
    }
    if (thresholds.global) {
        const rest = files.filter((f) => !grouped.has(f));
        errors.push(...check('global', thresholds.global, summaryOf(rest.length ? rest : files)));
    }
    return errors;
}

function writeReports(map, outDir) {
    const context = libReport.createContext({ dir: outDir, coverageMap: map });
    for (const name of ['text-summary', 'json-summary', 'lcov']) reports.create(name).execute(context);
}

if (require.main === module) {
    const [outDir, ...inputs] = process.argv.slice(2);
    const root = path.resolve(__dirname, '../..');
    try {
        const map = mergeFiles(inputs);
        writeReports(map, outDir);
        const errors = checkThresholds(map, require(path.join(root, 'jest.config.js')).coverageThreshold, root);
        errors.forEach((e) => console.error(`Jest: ${e}`));
        console.log(errors.length ? `Coverage thresholds FAILED (${errors.length})` : `Coverage thresholds PASS (${map.files().length} files from ${inputs.length} shards)`);
        process.exit(errors.length ? 1 : 0);
    } catch (err) {
        console.error(`check-coverage: ${err.message}`);
        process.exit(1);
    }
}

module.exports = { mergeFiles, checkThresholds };
