'use strict';

/**
 * Splits the Jest test files into shards of about equal duration (jest.config.js testSequencer; used only with --shard).
 * Every shard calculates the same split from tools/ci/jest-timings.json, so no planning job is needed. Old timings make
 * the shards uneven, never incomplete; the `ci` job in ci.yml proves that every file ran once.
 * Refresh the timings: node tools/ci/ci-timings.js --write-jest-timings <run id>...
 */

const fs = require('node:fs');
const path = require('node:path');
const Sequencer = require('@jest/test-sequencer').default; // shortcut: comes with jest, add as devDependency if jest ever drops it

const TIMINGS = path.join(__dirname, 'jest-timings.json');

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The usable timings: finite seconds of 0 or more, by file path relative to the project. Throws when the file cannot be read. */
function readTimings(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data).filter(([, seconds]) => Number.isFinite(seconds) && seconds >= 0));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Longest file first, each into the shard with the least time so far. A file without a timing counts as the median. */
function splitByDuration(files, timings, shardCount) {
  const known = files.filter((f) => Object.hasOwn(timings, f)).map((f) => timings[f]);
  if (!known.length) return null;
  const typical = median(known);
  const seconds = (f) => (Object.hasOwn(timings, f) ? timings[f] : typical);
  const shards = Array.from({ length: shardCount }, () => ({ files: [], total: 0 }));
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a) || byCodeUnit(a, b))) {
    const shard = shards.reduce((least, s) => (s.total < least.total ? s : least));
    shard.files.push(file);
    shard.total += seconds(file);
  }
  return shards.map((s) => s.files);
}

class DurationSequencer extends Sequencer {
  timingsFile = TIMINGS;

  shard(tests, options) {
    const say = (text) => process.stderr.write(`[jest-sequencer] ${text}\n`);
    const nameOf = (test) => path.relative(test.context.config.rootDir, test.path).split(path.sep).join('/');
    const byName = new Map(tests.map((test) => [nameOf(test), test]));
    let timings = {};
    try {
      timings = readTimings(this.timingsFile);
    } catch (err) {
      say(`timings cannot be read: ${err.message}`);
    }
    const files = [...byName.keys()];
    const shards = splitByDuration(files, timings, options.shardCount);
    if (!shards) {
      say('WARNING: no usable timings, Jest splits by file name.');
      return super.shard(tests, options);
    }
    say(`${files.filter((f) => Object.hasOwn(timings, f)).length} of ${files.length} test files have a timing.`);
    return shards[options.shardIndex - 1].map((name) => byName.get(name));
  }
}

module.exports = DurationSequencer;
