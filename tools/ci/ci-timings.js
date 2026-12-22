#!/usr/bin/env node
'use strict';

/**
 * Reports how long CI runs take, from what GitHub stores about them (read only, through the `gh` command): whole run, and
 * per job the queue, installation and run time, plus machine time and billed minutes. The deployment job is left out: it
 * waits for an approval and runs on our own machine.
 *
 *   node tools/ci/ci-timings.js <run id>...   several runs also give the median
 */

const { execFileSync } = require('node:child_process');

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

const api = (route) => JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/actions/runs/${route}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

function main(ids) {
  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) throw new Error('usage: ci-timings.js <run id>...');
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

module.exports = { summarize };
