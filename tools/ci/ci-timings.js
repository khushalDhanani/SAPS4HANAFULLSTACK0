#!/usr/bin/env node
'use strict';

/**
 * Reports how long CI runs take, from what GitHub stores about them (read only, through the `gh` command): whole run, and
 * per job the queue, installation and run time, plus machine time and billed minutes. The deployment job is left out: it
 * waits for an approval and runs on our own machine.
 *
 *   node tools/ci/ci-timings.js <run id>...                        report; several runs also give the median
 *   node tools/ci/ci-timings.js --write-jest-timings <run id>...   writes tools/ci/jest-timings.json (median of the runs)
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TIMINGS = path.join(__dirname, 'jest-timings.json');
const DEPLOY = /sapserver/;

const seconds = (from, to) => Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** `run` and `jobs` as the GitHub API returns them. Skipped and unfinished jobs do not count. */
function summarize(run, jobs) {
  const done = jobs.filter((j) => j.status === 'completed' && j.conclusion !== 'skipped' && !DEPLOY.test(j.name));
  if (!done.length) throw new Error(`run ${run.id} has no finished job`);
  const rows = done.map((j) => ({
    name: j.name,
    result: j.conclusion,
    queue: seconds(j.created_at, j.started_at),
    install: (j.steps || []).filter((s) => /^Install .*dependencies/.test(s.name) && s.started_at && s.completed_at)
      .reduce((sum, s) => sum + seconds(s.started_at, s.completed_at), 0),
    run: seconds(j.started_at, j.completed_at)
  }));
  return {
    id: run.id,
    // run_started_at belongs to the latest attempt; created_at stays at the first one.
    total: Math.max(...done.map((j) => seconds(run.run_started_at, j.completed_at))),
    machine: rows.reduce((sum, r) => sum + r.run, 0),
    billedMinutes: rows.reduce((sum, r) => sum + Math.ceil(r.run / 60), 0),
    jobs: rows
  };
}

/** Median seconds per test file. `runs`: per run its Jest JSON results; paths become relative to the project. */
function jestTimings(runs) {
  const perFile = {};
  for (const results of runs) {
    for (const t of results.flatMap((r) => r.testResults)) {
      const at = t.name.lastIndexOf('/test/');
      if (at < 0) throw new Error(`unexpected test path: ${t.name}`);
      (perFile[t.name.slice(at + 1)] ??= []).push((t.endTime - t.startTime) / 1000);
    }
  }
  return Object.fromEntries(Object.keys(perFile).sort().map((f) => [f, Math.round(median(perFile[f]) * 10) / 10]));
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const api = (route) => JSON.parse(gh('api', `repos/{owner}/{repo}/actions/runs/${route}`));

function jestResults(id) {
  const shards = api(`${id}/jobs?per_page=100`).jobs.filter((j) => /^Jest shard/.test(j.name));
  if (!shards.length || shards.some((j) => j.conclusion !== 'success')) throw new Error(`run ${id}: not every Jest shard passed`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-timings-'));
  try {
    gh('run', 'download', id, '--pattern', 'jest-shard-*', '--dir', dir);
    const files = fs.readdirSync(dir, { recursive: true }).filter((f) => /jest-results-\d+\.json$/.test(f));
    if (files.length !== shards.length) throw new Error(`run ${id}: ${files.length} of ${shards.length} shard results are stored`);
    return files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

function main(args) {
  const write = args.includes('--write-jest-timings');
  const ids = args.filter((a) => a !== '--write-jest-timings');
  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) throw new Error('usage: ci-timings.js [--write-jest-timings] <run id>...');
  if (write) {
    const timings = jestTimings(ids.map(jestResults));
    fs.writeFileSync(TIMINGS, `${JSON.stringify(timings, null, 1)}\n`);
    console.log(`${Object.keys(timings).length} test files written to ${path.relative(process.cwd(), TIMINGS)}`);
    return;
  }
  const runs = ids.map((id) => summarize(api(id), api(`${id}/jobs?per_page=100`).jobs));
  const line = (r) => `${Math.round(r.total)} s, machine time ${Math.round(r.machine)} s, ${r.billedMinutes} billed minutes`;
  for (const run of runs) {
    console.log(`\nRun ${run.id}: ${line(run)}`);
    console.table(run.jobs.map((j) => ({ job: j.name, result: j.result, 'queue s': j.queue, 'install s': j.install, 'run s': j.run })));
  }
  if (runs.length > 1) {
    const mid = (key) => median(runs.map((r) => r[key]));
    console.log(`\nMedian of ${runs.length} runs: ${line({ total: mid('total'), machine: mid('machine'), billedMinutes: mid('billedMinutes') })}`);
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`ci-timings: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { summarize, jestTimings };
