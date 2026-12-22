#!/usr/bin/env node
'use strict';

/**
 * Proves that the Jest shards together ran every test file exactly once. A coverage file alone does not: a shard that
 * lost tests still writes one.
 *
 * Usage: node tools/ci/check-test-files.js <list.json from jest --listTests --json> <jest-results.json>...
 */

const fs = require('node:fs');

/** Errors (empty = pass). Paths are absolute, so the list and the results must come from the same checkout path. */
function checkTestFiles(expected, results) {
  if (!expected.length) return ['Jest lists no test files.'];
  const runs = new Map(expected.map((file) => [file, 0]));
  const unknown = [];
  for (const file of results.flatMap((r) => r.testResults.map((t) => t.name))) {
    if (runs.has(file)) runs.set(file, runs.get(file) + 1);
    else unknown.push(file);
  }
  return [
    ...[...runs].filter(([, n]) => n === 0).map(([file]) => `Not run by any shard: ${file}`),
    ...[...runs].filter(([, n]) => n > 1).map(([file, n]) => `Run ${n} times: ${file}`),
    ...unknown.map((file) => `Not in Jest's list: ${file}`)
  ];
}

if (require.main === module) {
  try {
    const [expected, ...results] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const errors = checkTestFiles(expected, results);
    errors.forEach((e) => console.error(e));
    console.log(errors.length ? `Test file check FAILED (${errors.length})` : `Test file check PASS (${expected.length} files, each run once in ${results.length} shards)`);
    process.exit(errors.length ? 1 : 0);
  } catch (err) {
    console.error(`check-test-files: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { checkTestFiles };
