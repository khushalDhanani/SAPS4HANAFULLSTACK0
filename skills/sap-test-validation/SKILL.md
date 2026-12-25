---
name: sap-test-validation
description: >
  Select and report validation for changes in this SAP CAP, SAPUI5, S/4HANA, and BTP
  project. Use when planning tests, diagnosing CI failures, preparing a change review,
  or updating WORKSTATUS.md with commands actually run. Holds the per-area required
  validation table, the full Business E2E coverage rules, and the dead-code review checklist
  that AGENTS.md summarizes.
paths:
  - "test/**"
  - ".github/workflows/**"
  - "package.json"
  - "app/fiori-app/package.json"
  - "WORKSTATUS.md"
---

# Project Test and Validation Workflow

Choose validation from the changed boundary and the commands defined by the repository.
Never report a test, build, deployment, or live SAP check as passed unless it was run and
its result was inspected. Follow `AGENTS.md` and maintain `WORKSTATUS.md`.

## Workflow

1. **Inspect the validation surface.** Read the relevant package scripts, test files, and
   `.github/workflows/ci.yml`. Do not invent commands. Preserve unrelated work.
2. **Map changes to checks.** Pick targeted unit and integration tests first, then relevant
   regression checks. Use the per-area table in "Required validation per change area" below
   for CAP, UI5, integration, and deployment changes.
3. **Run and inspect each command.** Capture its exit status and review failures, warnings,
   and stack traces. Fix or report the actual failure; do not hide it or claim success from
   partial output.
4. **Run the "Pre-report gate"** below. Confirm scripts in `package.json` before relying on them.
   For SAP writes, automated mocks do not replace the live persistence proof required by `AGENTS.md`.
5. **Record truthful results** in `WORKSTATUS.md`, as `AGENTS.md` › "WORKSTATUS.md is mandatory" says.

## Result language

The status words are defined in `AGENTS.md` › "Non-negotiable workflow". For a single command, **PASS** means
it completed successfully and its result was checked; use **NOT RUN** with the reason when it was unavailable or inapplicable. Keep live SAP, BTP, build, and test evidence distinct; one does
not prove another.

## Required validation per change area (moved from AGENTS.md)

Run applicable commands after each meaningful layer and again before completion. Do not invent commands: inspect `package.json`, `ui5.yaml`, CI workflows, and installed tooling first.

| Change area | Required validation when available |
| --- | --- |
| All changes | `git diff --check`, targeted tests, relevant regression tests, `git status` |
| CAP model/service/handlers | `cds --version`, CDS compile/serve/test commands defined by the project, CAP unit and integration tests |
| UI5/Fiori | `npm --prefix app/fiori-app ci`, configured UI5 lint/test/build commands, relevant UI5 unit/integration tests, the affected Playwright E2E flow (`npm run test:e2e`) and its row in `docs/e2e-coverage-matrix.md` |
| S/4 integration | Safe connectivity/authentication/metadata checks, adapter and service integration tests with controlled inputs |
| MTA or BTP resources | `mbt validate`, validate module/resource references and the relevant environment extension |
| Dependencies | lockfile consistency, package compatibility, build and affected tests |
| Deployment/CI | configured build, test, MTA validation, and dry-run-safe deployment checks |

The current project may not yet define every command or provision every service. In that case, validate everything that exists, identify the missing command or prerequisite precisely, and do not mark the related layer validated.

## Business E2E coverage (moved from AGENTS.md)

- `docs/e2e-coverage-matrix.md` maps every UI5 route in `app/fiori-app/webapp/manifest.json` to its CAP service, browser E2E status, and SAP round-trip status. `test/unit/tools/e2eCoverageMatrix.test.js` enforces it; adding, renaming, or removing a route requires updating the matrix in the same change.
- Playwright under `test/e2e/` (`*.e2e.js`, run by `npm run test:e2e`) is the only browser E2E framework. Jest stays for unit, integration, CAP/API, adapter, and domain tests and must not be placed under `test/e2e/`.
- Every user-facing feature change identifies its E2E flow in the plan: existing suite sufficient → run it; otherwise add or update the suite, run it, and record the result in `WORKSTATUS.md`. Without an executed E2E run, a user-facing feature is at most **PARTIAL**, unless its matrix row is **N/A** with a stated reason.
- A transactional SAP flow's E2E proves Browser → route → controller → CAP → S/4 → SAP result → UI, including reading the SAP result back. Displaying a previously posted document does not count as a round trip. Running it is a live SAP write and needs the user's written "go" per call.
- When a write flow gets its E2E suite, cover the applicable negative paths: unauthorized user, invalid input, missing mandatory SAP data, SAP 4xx/5xx surfaced in the UI, duplicate submission, timeout/backend failure, stale data, reload/navigation during submit, and session expiry.
- Update the matrix status whenever E2E evidence changes; never mark 🟢/🟡 without citing an existing suite.
- CI enforces the matrix: no route may lose browser E2E (🔴), and every route with an SAP write cites a `roundTrip*.e2e.js` Tier C suite or a dated `Tier C pending (YYYY-MM-DD): reason`.
- Browser suites run behind the write guard (`test/e2e/support/writeGuard.js`). Tier C suites run via `npm run test:e2e:sap`, in dry-run by default (write action stubbed — UI proof only, never SAP proof); live mode is refused unless `test/e2e/support/liveWriteGate.js` is satisfied, and still needs the user's written go per call.

## Dead-code and unused-code review (moved from AGENTS.md)

Check the affected scope for duplicate services, helpers, controllers, fragments, models, dependencies, mocks, debug code, and unreachable code. Do not leave a superseded implementation behind when replacing it: prove safe removal or report unresolved use as a blocker to replacement.

Treat dead-code findings as **candidates** until reachability and runtime use are checked. Before removing code, trace static references and relevant dynamic entry points, including CAP service/handler registration, CDS definitions, UI5 routes and manifests, fragments, configuration/environment keys, scripts/jobs, dependency injection or reflection, generated files, extension points, and tests. Check whether the code is intentionally dormant behind a feature flag or used by an external SAP/platform integration.

Dependency cleanup is part of this review:

- If a dependency is added, prove why it is required: name the requirement no installed dependency or existing code satisfies, and record that evidence in the plan and `WORKSTATUS.md`.
- If code is removed, check whether its dependencies (packages, config keys, scripts, fixtures, mocks) are now unused and can also be removed under the same reachability rules; report any that remain and why.

Lint warnings or a text search alone do not prove code is safe to remove. Use existing project tooling; do not add a dead-code package unless the user asks. Remove code only when evidence shows it is unreachable, removal is within the requested scope, and focused tests plus relevant lint/build validation pass. If dynamic or external use cannot be ruled out, leave the candidate in place and report the evidence and uncertainty.

## Unit coverage gate (mandatory, set 2026-12-18)

Every change to code or tests, and every coverage task, must keep these rules. A documentation-only change needs the documentation and hygiene suites instead. A missed coverage gate (rule 1 or 2) is **FAIL**; missing another rule makes the change **PARTIAL** at best.

1. **Gate.** Unit-only line coverage stays **above 98%**. Measure it with
   `npx jest test/unit --coverage --coverageThreshold='{}'` (unit tests alone; the full suite also counts
   integration, performance and a11y tests and reads higher). Baseline: 98.02% lines on 2026-12-18.
   A change that drops it to 98% or below is **FAIL** until tests bring it back.
2. **Full suite too.** `npm run test:coverage` (as in CI) with the repo thresholds in `jest.config.js` must exit 0.
3. **Report every metric.** State lines, statements, branches and functions with their numbers, and name
   each one below 98%. Never present line coverage as overall coverage.
4. **Tests only.** Raise coverage by adding tests under `test/`. Never edit `srv/`, `server.js` or config to
   raise it; never lower a threshold, add `istanbul ignore` comments, or shrink `collectCoverageFrom`.
5. **Assert behavior.** Each test checks an outcome (status, message, call arguments, returned data), not
   only that lines ran.
6. **No SAP, no network.** Fake adapters, `executeHttpRequest`, `getDestination` and node-rfc loaders. Use
   placeholder values only (`*.example.invalid`, `placeholder-not-a-secret`). Database tests use only the
   throwaway PostgreSQL database from `test/support/database.js`.
7. **Keep the original mock.** When code under test wraps a mocked function (for example a service that
   replaces `dbc.query`), keep a reference to the mock before the wrap and assert on that reference.
8. **Parallel writers.** Check `git status` and `git log` before writing; others may commit in this folder at
   the same time. Add new files with distinct names under `test/unit/<module>/`, at most 500 lines each.
   Never edit or stage another writer's in-progress file.
9. **Unreachable code.** A line no input can reach is a dead-code candidate. Record it in `WORKSTATUS.md`
   with file:line and do not remove it; follow "Dead-code and unused-code review" above.
10. **True timestamps.** Take each `WORKSTATUS.md` entry time from `date` when writing it. Never invent or
    future-date a time. If other entries are dated ahead of the clock, record the mismatch; do not rewrite them.
11. **Pre-report gate.** Run "Pre-report gate" below and record the coverage numbers in `WORKSTATUS.md`.

## Test layers (moved from AGENTS.md)

- **Unit:** isolated domain, handler, formatter, adapter, and validation behavior. Never rely on the global Jest thresholds to hide an untested file.
- **Integration:** CAP-to-S/4 boundaries with controlled fixtures and mocks; never mutable production data.
- **E2E:** the applicable complete round trip and the actual business result. A working UI, a passing build or unit test, HTTP 200, or a successful mock is insufficient. Mocks and demo data are allowed only in explicitly appropriate test or demo environments.
- For every meaningful change run the applicable static, unit, integration, regression, negative/error-path and E2E tests, plus real SAP verification for SAP functionality (a write needs the user's "go"). Protect existing READ, list and detail flows when adding CREATE or UPDATE. Report each untested required layer without claiming PASS.

## Pre-report gate (moved from AGENTS.md)

Targeted tests alone do not justify `PASS`. Before reporting completion run:

1. `git diff --check`, `git diff` and `git status`; look for unrelated or unexpected files.
2. `npm run lint`, and `npm --prefix app/fiori-app run lint` when `app/` is touched.
3. `npm run scan:secrets` when config, env or docs are touched (never through RTK).
4. `npx jest test/unit/tools/repoHygiene.test.js`; for docs, rules or skills also `docsIndex`, `codexInstructionBudget` and `skillLinks` in the same folder.
5. All affected Jest and Playwright suites, and the checks of "Required validation per change area".
