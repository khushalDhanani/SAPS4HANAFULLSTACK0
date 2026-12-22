# EGM Lite checklist: Jest distribution by duration (option B)

Date: 2026-12-22. Evidence: [alternatives.md](alternatives.md). The owner said `exec` on 2026-12-22 after an independent
review (0 blockers, 9 findings, all accepted and included below).

**Review baseline:** commit `dd3029b4` in `stable`; uncommitted: `WORKSTATUS.md`, `alternatives.md`, this file.

## Part 1: measure the split that is already committed

- [x] Merge `origin/stable` into `stable` (4 merge commits, no conflict in a trial merge), commit the documents of this
      round, push `stable`, and open a pull request into `development`. Reason: `dd3029b4` has never run on GitHub, and it
      holds the fix for the test that stopped the last release. **Approved with `exec`: two commits on `stable` and the merge
      of `origin/stable`, two pushes, one pull request into `development` (one more if it is merged before Part 4), and up to
      6 manual CI runs on `stable`. Not approved: a merge into `development` or `main`, a deployment, any SAP access.**
- [x] Measure at least three separate runs: the pull request run and manual runs on `stable`, with both manual options
      off. As done: the first two runs of each version overlapped, only the third ran alone. No re-runs: a re-run seems to delete the stored results of the first attempt. If a check fails,
      stop and report.

## Part 2: distribution by duration

- [x] New [`tools/ci/jest-sequencer.js`](../../tools/ci/): extends `@jest/test-sequencer` and replaces only `shard()`. Longest
      file first, always into the shard with the least time so far; equal times are ordered by path (by code unit), equal
      shards by number. Keys are paths relative to the project. Only finite numbers of 0 or more count. A file without a
      timing gets the median. No usable timing: a warning and Jest's own method. It prints how many files had a timing. Reason: Jest calls
      `shard()` itself, so no planning job is needed. `package.json` stays unchanged (a change there would start a
      production deployment); a `shortcut:` comment names the package that comes with Jest.
- [x] [`jest.config.js`](../../jest.config.js): `testSequencer` points to it. Runs without `--shard` do not change.
- [x] New `tools/ci/jest-timings.json`: seconds per test file, median of three green runs. Written by the command in Part 3.
- [x] [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml): the number of shards stands once, in the matrix. `--shard`
      uses `strategy.job-total`, and the coverage job gets the expected number of files as an output of `jest-shard`. An
      empty or different number fails the job. The job name uses `strategy.job-total` too and shows the same text. Stays:
      `fail-fast: false`, all steps, all conditions.
- [x] The coverage job also compares the test files in the shard results with Jest's own list: a missing or doubled file
      fails the job. Reason: a coverage file alone does not prove that a shard ran all its tests.
- [x] Number of shards: 5, fixed for this round. 3 and 8 are tested locally only.

## Part 3: report

- [x] New `tools/ci/ci-timings.js <run id>...`: reads runs through the `gh` command and prints, per run, the total time, and per
      job the queue, installation and run time (of the latest attempt), the machine seconds and the billed minutes; for several runs also the
      median. `--write-jest-timings` writes `jest-timings.json` from the test results GitHub stores with the runs, and stops when a
      shard result is missing. It only reads from GitHub. Reason: GitHub keeps the history, so parallel runs cannot damage it.

## Part 4: tests, documents, measurement

- [x] TEST ADDED `test/unit/tools/jestSequencer.test.js`: with 3, 5 and 8 shards every file runs exactly once; the same input in
      another order gives the same result; shards are even; new file, deleted file, missing and damaged timing file, valid JSON with wrong content, paths from another machine.
- [x] TEST ADDED `test/unit/tools/ciTimings.test.js`: calculation from saved job data; skipped and unfinished jobs; a second
      attempt. "Missing results" was ticked here by mistake; that code is removed (Part 5).
- [x] TEST UPDATED [`e2eRunner.test.js`](../../test/unit/tools/e2eRunner.test.js): the number of shards comes from one place, and the
      coverage job checks it.
- [x] Full Jest run with 3, 5 and 8 shards, each shard with its own `--coverageDirectory` and `--outputFile` outside the project:
      each file runs once, and the merged totals are the same up to 0.1 points. Then run the real `run:` block of `ci.yml` with
      all files, with one file missing, and with an empty number: exit codes 0, 1, 1.
- [x] Check `ci.yml` with `actionlint` (syntax and expressions), started from its Docker image. This downloads the image
      `rhysd/actionlint:1.7.12` (fixed version); no new package in the project.
- [x] Both browser groups, ESLint, secret scan, dependency audit, `git diff --check`.
- [x] Documents: `docs/deployment/docker.md` (how to refresh the timings and read the report), `WORKSTATUS.md`.
- [x] Second commit and push to the same pull request; measure at least three runs; compare old workflow, `dd3029b4` and
      option B. Report gains and losses as measured.

## Measured result

| Version | Three runs | Median | Slowest shard | Fastest to slowest shard | Machine time | Billed minutes |
| --- | --- | --- | --- | --- | --- | --- |
| Old workflow, 3 shards | 187, 199, 186 s | 187 s | not compared | not compared | 683 s | 15 |
| `dd3029b4`, 5 shards by file name | 138, 168, 136 s | 138 s | 93, 131, 109 s | 21, 59, 42 s apart | 895 s | 22 |
| `0a9fc794`, 5 shards by duration | 138, 139, 146 s | 139 s | 104, 103, 106 s | 15, 11, 19 s apart | 942 s | 22 |

The distribution by duration made the shards even but did not shorten the median run. The simulated gain of 14 to 17
seconds did not appear. Reason: two paths take about the same time, the browser tests and Jest plus `Build, Test &
Validate`. Both median runs ended with the browser tests (`role-matrix` 130 and 132 s), so shorter shards could not help
there. The other four runs ended with `Build, Test & Validate`. A shorter run needs both paths to become faster.

The two follow-ups that depended on Part 1 stay open and are not planned: a fourth role matrix suite (this group was the
slowest job in one of three runs) and a coverage job without the full `npm ci` (this path ended last in two of three).

## Part 5: after the diff review (0 blockers, 7 findings, all accepted; owner: `exec remove`, 2026-12-22)

- [x] Remove the distribution by duration: `jest-sequencer.js`, `jest-timings.json`, `jestSequencer.test.js`, `testSequencer` and
      `--write-jest-timings`. Reason: over 600 lines and a manual refresh without a measurable gain.
- [x] Keep: the check that every test file ran once, the number of shards in one place, the run time report.
- [x] TEST ADDED: real exit codes of `check-test-files.js` for complete, missing and unreadable input.
- [x] Correct this file, `alternatives.md`, `docker.md` and `WORKSTATUS.md`.

## Not in this checklist

- Planning job and an automatic number of shards (option B, chosen by the owner).
- UI5/MTA, Docker and deployment: no change. They are not on the slowest path today.
- Browser suites: a fourth role matrix suite only if Part 1 shows that this group is the slowest.
- Coverage job without the full `npm ci`: only if Part 1 shows it is still on the slowest path; then a separate proposal.
- Merge into `development` or `main`, and any deployment.

## Open points

- Proven on GitHub (three runs): `strategy.job-total` works in the job name, in `--shard` and as a job output.
- `[⏳ ACK]` The times on GitHub differ by up to 25 percent between equal runs: at least three runs per version.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly
  scheduled.
