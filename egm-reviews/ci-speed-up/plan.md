# Plan: shorten the GitHub CI runs

Date: 2026-12-22. Branch: `stable`. Status: approved by the owner on 2026-12-22 with option A.

## Goal

A CI run (`.github/workflows/ci.yml`) takes 161 to 199 seconds until its last check is green. The goal is about 130
seconds or less, with every test and check that runs today still running on every pull request and push, and with the
same rules for merging.

## Where the time goes

Measured in three green runs (`50982446774`, `50982653974`, `50983351185`), in seconds:

| Job | Time | Largest part |
| --- | --- | --- |
| Browser E2E, SAP-free suites | 160 to 197 | the suites, 123 to 157; setup about 30 |
| Jest shards 1 to 3 | 113 to 154 | the tests, 72 to 108; setup about 30; shard 2 also runs performance and smoke tests, 22 to 27 |
| Build, Test & Validate (starts after the shards) | 27 to 33 | `npm ci`, 10 to 12 |
| UI5 Lint/Build & MTA Archive | 61 to 112 | MTA archive, 28 to 47 |
| Self-hosted image build and smoke test | 39 to 43 | |

Two paths decide the total: the browser E2E job alone, and the slowest Jest shard plus `Build, Test & Validate`
(about 161 to 184). Waiting for a runner takes 1 to 3 seconds.

On `main`, the whole workflow has one concurrency group. While one run waits for the deployment approval, the next run
cannot start its checks. This plan does not change that (see "Decision for the owner"). Run `50983351185` was created at 05:42:15 UTC and its jobs started at 05:45:12, when the
deployment of the run before it had finished.

## Decision for the owner

Should a run on `main` start its checks while an older run still waits for the deployment approval?

- **A (suggested): no change.** Deployments stay in order. Approve or reject each deployment soon after its checks pass;
  then nothing waits.
- **B: one concurrency group per run on `main`.** The checks start at once, but an older deployment can then arrive after
  a newer one. It could cancel the newer deployment, or overwrite the image kept for going back
  (`saps4hana-fullstack:before-update`). B therefore also needs a guard in `tools/docker/deploy-sapserver.sh` with its own
  test, and a new check of the approval process.

The steps below are for A.

## Implementation Plan

Each group or shard below is one job on its own GitHub machine. Steps 1 to 4 go into one commit.

| File | Change |
| --- | --- |
| `.github/workflows/ci.yml` | Modify: steps 1 and 2 |
| `test/unit/tools/e2eRunner.test.js` | Modify: step 3 |
| `docs/deployment/docker.md`, `docs/e2e-coverage-matrix.md`, `docs/sap-test-classification.md`, `WORKSTATUS.md` | Modify: step 4 |

### Step 1: browser E2E in two groups

- New job `e2e-shard`, named `Browser E2E ${{ matrix.group }}`, with the setup steps, machine type and time limit of
  today's `browser-e2e-sap-free` job, and `fail-fast: false`, so one failed group does not stop the other.

  ```yaml
  matrix:
    include:
      - group: role-matrix
        only: negative/verifyRoleMatrix
      - group: other
        only: negative/verifyNegativeUi,negative/verifyAdministrationMenu,admin/verifyRoleRightsScreens,negative/verifyPurchaseOrderAskAI,shell/verifySapPasswordPrompt,negative/verifyWriteAuthorization,wm/verifyQuarantineLabels,wm/verifyMibLabels
  # run: npm run test:e2e:sap-free -- --only=${{ matrix.only }}
  ```

- `role-matrix` is one file that runs as three parallel suites; `other` has eight suites. Together these are today's 11.
- The evidence artifact is named `browser-e2e-sap-free-evidence-${{ matrix.group }}`.
- `browser-e2e-sap-free` keeps its name, `Browser E2E, SAP-free suites (PR gate)`, because the branch ruleset requires
  it. It becomes a small job without checkout: `needs: e2e-shard`, `if: ${{ always() }}`, a time limit of 5 minutes, and
  one step that ends with an error when `needs.e2e-shard.result != 'success'`. A skipped required check counts as passed,
  so this job runs even when a group failed or was cancelled.

### Step 2: Jest in five shards, other checks in their own job

- `jest-shard`: five shards instead of three. It runs only the Jest suites with coverage and keeps both `npm ci` steps.
  The number changes in the job name, the matrix, `--shard`, the expected number of coverage files, and the comments.
- New job `checks`, named `Static checks, performance & smoke tests`: the same setup, both `npm ci` steps, a time limit of
  15 minutes, then in this order: secret scan, dependency audit, root ESLint, performance tests, post-deployment smoke
  test. The commands do not change. No other step runs at the same time as the performance tests.
- `ci` (`Build, Test & Validate`): `needs: [jest-shard, checks]`. As today, it always runs unless the run is cancelled. Its
  first step ends with an error when `needs.jest-shard.result != 'success' || needs.checks.result != 'success'`. The branch
  flow check and the coverage limits on the merged result do not change.
- `deploy-sapserver` needs no change: both required jobs fail when a job they need fails.

### Step 3: tests

TEST UPDATED in `test/unit/tools/e2eRunner.test.js`:

| Today | New |
| --- | --- |
| `browser-e2e-sap-free` has no `if`, no `needs`, and runs the suites | it needs `e2e-shard`, has `always()`, and fails unless `e2e-shard` passed |
| no SAP environment or secrets in `browser-e2e-sap-free` | the same check on `e2e-shard`, which now runs the suites |
| list of the jobs that start at once | with `e2e-shard` and `checks` instead of `browser-e2e-sap-free` |
| performance tests are in `jest-shard` | performance, smoke, secret scan, audit and ESLint are in `checks` |
| `ci` needs only `jest-shard` | `ci` needs `jest-shard` and `checks`, and fails unless both passed |
| (new) | each suite marked `sapFree` is in exactly one group, tested with the real `selectSuites`, so a new suite cannot be left out unnoticed |

Run locally: the five Jest shards with the merged coverage check, both E2E groups, ESLint, secret scan, `git diff --check`.

### Step 4: documentation

- `docs/deployment/docker.md`, `docs/e2e-coverage-matrix.md` and `docs/sap-test-classification.md`: the job names and the two
  groups. The coverage matrix also gets the SAP password prompt suite, which is missing in its list.
- `WORKSTATUS.md`: log entry with the measured times.

### Step 5: measure on GitHub

Compare the first run with the table above. If it takes longer than 130 seconds, report the slowest job to the owner
before any further change.

## Expected result

Estimated, not measured on GitHub: browser E2E 110 to 125 seconds with its final job; Jest shards about 95 seconds plus 30
for `Build, Test & Validate`. The whole run is then about 125 seconds.

On the developer's Mac both groups pass: `role-matrix` in 45 seconds, `other` in 32. In a GitHub run with all 11 suites
together, the three role matrix suites took 69 to 79 seconds each, and the other eight together 200 seconds of work for four
parallel workers.

## Alternatives not chosen

- **Keep the Jest cache between runs:** a filled cache saves 5 of 38 seconds for one shard on the developer's Mac, and
  loading its 50 MB costs part of that.
- **`npm ci` without install scripts:** no measurable gain (5 seconds with the scripts, 6 without).
- **V8 coverage:** measured on 2026-12-18, about three times slower than the coverage method in use.
- **Skip tests when only documents change:** documents are input of some tests, and a required check that does not
  report blocks the merge.
- **No run on a push to `development`:** the pull request already tested the same content. It would save whole runs,
  but it removes a check that runs today.
- **More than two E2E machines:** no gain, because the Jest path would still take about 125 seconds.

## Risks and rollback

- A pull request run uses 12 jobs instead of 7 and about 21 billed minutes instead of 15 (each job rounded up). That is free
  while the repository is public. In a private repository these minutes count against the plan's monthly limit.
- Two runs at the same time need 24 machines. If the GitHub plan allows only 20 jobs at once, some wait a little.
- The change does not touch the app, SAP or the database, and does not start a deployment on its own.
- Rollback: revert the commit.

## Can only be checked after the push

- The real times and the required checks on GitHub: visible only after the change is pushed and a pull request runs.
