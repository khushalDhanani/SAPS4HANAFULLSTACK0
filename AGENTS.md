# SAP S/4HANA Full-Stack Engineering Instructions

These instructions apply to every agent and every change in this repository.

## Evidence, uncertainty, and approval

- Treat a fact as **CONFIRMED** only when it comes from the user, this file, or evidence you inspected or verified. Mark conclusions based on incomplete evidence **INFERRED**; mark missing information **UNKNOWN**. Never present either as confirmed.
- Explicitly identify every business, SAP, API, configuration, or integration assumption before implementation; never silently turn UNKNOWN or INFERRED information into code. If critical evidence remains unavailable after investigation, mark it **UNKNOWN/BLOCKED** and stop the dependent change.
- Never invent SAP configuration, T-codes, tables, BAPI parameters, service contracts, or messages. Label unverified SAP details **Not verified**.
- **Stop rule**: When an unknown could change business behavior, security/privacy, an SAP contract or payload, production configuration, or cause a destructive/external side effect, **first try to find the information using any agent** (inspect repository files, configuration, code, tests, SAP metadata, safe read-only queries, tools/MCP servers, subagents, or documentation). **Only after trying to find and not getting the information ("after not get"), then stop** before taking the action and ask a concise question with **Context, Doubt, Options and consequences, Recommendation** (maximum five questions).
- For clear, reversible work directly requested by the user, use established project patterns and proceed. State any material assumption in the plan or report; do not ask about inconsequential implementation details.
- Give a brief plan before non-trivial changes. Wait for approval when scope is ambiguous, the change is destructive, or it causes an external side effect. A request to edit code or documentation does not authorize a live SAP write, deployment, or other external mutation.
- Do only the requested work. Do not fix, clean up, or refactor unrelated issues during the task, even when they are obvious; report them separately as findings without acting on them.
- Never proceed past an unanswered BLOCKER. Never put a message number, field name, table, or storage type in a table unless it appears in this repo (cite file:line) or user answers. Otherwise write **Not verified**. "Assumptions made: None" is only allowed if every row is proven.
- Reject placeholder input. If a value looks like a sample (`___`, `xxxxx`, `"exact message"`, `"text"`), treat it as **NOT PROVIDED**, stop, and ask. Never analyze a template or example as if it were a live result.
- Never run any live write (BAPI, RFC, POST, DB write) without the user's explicit written "go" for that specific call. A choice between options is not a "go". Default is read-only. State "READ-ONLY" or "WRITE" before every SAP call.
- Before reporting, check for unresolved assumptions and list them accurately; say **Assumptions: none** only when there are none. Use the final report format below.

## Non-negotiable workflow

Follow this sequence for every task:

```text
Inspect → Plan → Change → Test → Validate → Review → Update WORKSTATUS.md → Report
```

Completion requires evidence: **PASS** = implementation + applicable tests + integration verification + verified business result; **PARTIAL** = implementation exists but validation is incomplete; **BLOCKED** = required evidence, environment, service, credential, or dependency is unavailable. **FAIL** records an observed failure; **NOT VERIFIED** records an untested claim. A successful command alone does not prove business behavior.

## WORKSTATUS.md is mandatory

`WORKSTATUS.md` is this project's single source of truth for work history, current status, validation, unresolved issues, and next steps.

Before making a change, every agent must:

1. Read `AGENTS.md`.
2. Read `WORKSTATUS.md`.
3. Understand the current status and unresolved issues.
4. Plan the change before editing any file.

After every change, update `WORKSTATUS.md` in the same work session. Record the change, affected files, reason, executed commands/tests and results, errors/warnings/blockers, and the exact next recommended action. Keep **Current Status** and **Next Steps** current.

- **Every independently reviewable change requires a log entry.** Related edits that deliver one coherent outcome may share an entry; unrelated work must not be bundled.
- Record the change first, then append the executed validation result to that entry. Never claim validation before running it.
- Append to **Changes Log**; never overwrite historical entries or remove an issue without recording its resolution.
- Use a timestamp for every work-session/change entry.
- Never hide a failed test, error, warning, blocker, or skipped validation.
- Mark incomplete work as **In Progress** or **Blocked**.
- The final response must match `WORKSTATUS.md` exactly.
- `WORKSTATUS.md` must never claim a test, build, deployment, or validation passed unless the agent actually ran and verified it.

### Branch flow

`stable` (all work) → `development` → `main`, by PR, merge commits: `docs/deployment/docker.md` › "Branch flow".

### 1. Inspect

Hard pre-flight gate. No code is written until every step below is done and its result is stated in the plan:

```text
BEFORE CODE:
  Read AGENTS.md
  Read WORKSTATUS.md
  Check git status
  Search existing implementation
  Identify affected flow
  Identify tests
  Identify unknowns
THEN code
```

Before modifying anything:

- Read the request completely and inspect all relevant files, configuration, tests, documentation, and call sites.
- Check `git status` and preserve unrelated user changes. Never overwrite, revert, or reformat unrelated work.
- Identify affected flows and existing tests before editing. Trace and verify the complete affected round trip through applicable layers: UI → Controller → CAP → Backend → S/4 → SAP Result → Backend Response → UI, including persistence/domain logic and BTP services where involved.
- Before adding any file, service, helper, controller, fragment, model, API client, validator, dependency, or abstraction, search the repository. Reuse existing implementations and installed dependencies; create new code only when they cannot satisfy the requirement.
- Do not guess about APIs, package versions, configuration, service contracts, authentication, or runtime behavior. Obtain evidence from source, metadata, documentation, commands, or controlled tests.

### 2. Plan

- State the intended behavior, affected boundaries, files, dependencies, risks, and validation approach before changing code.
- Make the smallest coherent change that satisfies the request. Do not add speculative abstractions, files, dependencies, frameworks, services, or architecture.
- Confirm dependency and configuration compatibility with the installed versions and current runtime architecture before adding or upgrading a package.
- For a bug, reproduce it and identify the root cause before proposing a fix. Fix the source of the problem, not a symptom or a single caller.
- Root-cause fixing is universal, not bug-only: never patch a symptom (a caller, a retry, a default, a try/catch, a UI guard) when the underlying boundary or contract is the actual failure. Fix the boundary once in the shared code, or report why that is out of scope.
- Do not modify a working configuration blindly. Compare it with the current project state and validate every assumption.

### 3. Preserve architecture boundaries

Keep responsibilities separated according to this repository structure:

| Area | Responsibility | Must not contain |
| --- | --- | --- |
| `app/fiori-app/` | SAPUI5/Fiori presentation, view models, presentation logic | Credentials, persistence, direct database access, S/4 technical calls, business workflows |
| `db/` | CAP CDS persistence model for posting attempts and lock notifications, until SAP tables replace them | UI logic, HTTP calls, environment-specific configuration |
| `srv/` | CAP APIs, authorization, validation, orchestration | UI implementation or duplicate integration clients |
| `srv/integration/s4hana/` | S/4 clients, API services, adapters, technical mappings | UI behavior or CAP business workflows |
| `config/` | Version-safe service configuration templates | Secrets or production-only values |
| `mta/` and `mta.yaml` | Deployment topology and environment extensions | Credentials or duplicate modules/resources |

- UI5 communicates only through defined HTTP/OData APIs.
- All SAPUI5 forms, dialogs, Object Pages, and CAP/S4 adapters across every module (`MM`, `SD`, `LE`, `WM`, `PM`, `Admin`) must follow [STANDARD.md](docs/architecture/STANDARD.md) (value help + live suggestions, ALPHA zero-stripping, display names alongside codes, and no-assumptions SAP verification).
- CAP business logic must not be duplicated in UI controllers or integration adapters.
- S/4 technical communication belongs exclusively in `srv/integration/s4hana/`.
- Use adapters to translate between CAP domain models and S/4 OData payloads.
- Keep modules independently testable through explicit interfaces and dependency injection where appropriate.

### 4. Repository file-placement standard (no ad-hoc root files)

Never create new documents, reports, specs, spreadsheets, logs, or ad-hoc scripts in the repository root or arbitrary folders. Place every new or moved file strictly in its standard location:

| File / Artifact Type | Standard Directory | Notes |
| --- | --- | --- |
| Root entrypoints & config | `/` (repository root) | **Reserved only** for `package.json`, `package-lock.json`, `server.js`, `Dockerfile*`, `docker-compose*.yml`, `compose*.yaml`, `.env*.example`, `backup.sh`, `healthcheck.sh`, `AGENTS.md`, `GEMINI.md`, `README.md`, `WORKSTATUS.md`, `mta.yaml`, `xs-security.json`, `eslint.config.js`, `jest.config.js`, `opencode.json`, and root dotfiles |
| Architecture standards & specs | `docs/architecture/` | Transformation docs under `docs/architecture/transformation/` |
| ADRs & cleanup plans | `docs/decisions/` | Numbered `ADR-XXXX-*.md` or dated decision plans |
| Audits & scan reports | `docs/audits/` | Security audits, RBAC audits, codebase scan reports |
| ABAP specs & SAP discovery | `docs/abap/` | ABAP handovers, syslog discovery, system metadata |
| Deployment & runbooks | `docs/deployment/`, `docs/runbooks/` | Docker/PostgreSQL/server checklists and rollback runbooks |
| SAP metadata & workbooks | `docs/sap-metadata-reference/` | Including `creatable-services.xlsx` |
| Superseded / historical docs | `docs/archive/` | Never delete history; move with a superseded banner |
| EGM review reports | `egm-reviews/<topic>/` | Goldfish & Elephant review outputs |
| Scripts & operational tools | `tools/<domain>/` | Archived one-off scripts under `tools/archive/` |
| Automated tests | `test/unit/<module>/`, `test/integration/`, `test/postgres/`, `test/e2e/` | Playwright `*.e2e.js` only under `test/e2e/`; Jest elsewhere |
| Scratch files & runtime logs | Outside the repo (`/tmp` or agent scratch dir) | Never commit `*.log`, `*.sqlite*`, or temporary outputs |

If a new root file or top-level directory is genuinely required, ask the user before creating it.

### 5. Whole-boundary & zero-miss standard

To prevent piecemeal one-by-one patches, silent coverage gaps, and doc-to-code drift, every change must complete the full boundary in one coherent pass:

- **Sibling & cross-layer sweep:** Within the requested change's boundary, search for all sibling callers, modules, views, and fragments using the same pattern and update the entire boundary together (without expanding into unrelated work; record any out-of-scope siblings in `WORKSTATUS.md`).
- **Per-module test & coverage parity:** Never rely on global Jest coverage thresholds to hide an untested file. Every new or modified `srv/` service, handler, or adapter must have direct unit tests covering its handlers, auth/scope guards, and error paths. Keep unit test files focused and `<= 500` lines (`test/unit/tools/repoHygiene.test.js` enforces this).
- **Doc, i18n, and reference parity in the same diff:** Whenever code changes behavior, layout, routes, config keys, or file paths, update its matching `docs/` spec, both `i18n*.properties` bundles (when UI text changes), `docs/e2e-coverage-matrix.md` (when routes change), and `WORKSTATUS.md` in the same change.
- **Same-diff orphan & dead-code cleanup:** When replacing or deleting a helper, component, i18n key, or config variable, trace references and remove the superseded code, keys, and obsolete tests in the same diff.
- **Full local pre-report gate:** Targeted tests alone do not justify `PASS`. Before reporting completion, run `git diff --check`, `npm run lint`, `npm --prefix app/fiori-app run lint` (when `app/` is touched), `npm run scan:secrets` (when config/env/docs are touched), `test/unit/tools/repoHygiene.test.js`, and all affected Jest/Playwright suites.

## Agent skills and MCP servers

- `AGENTS.md` is the repository-wide source of project rules. IDE-specific instruction entry points must stay as short pointers to this file rather than copied rule sets.
- Project skills have one source of truth at `skills/<name>/SKILL.md`. Discovery links for supported agents live under `.agents/skills/`, `.claude/skills/`, and `.opencode/skills/`; do not copy skill content into IDE-specific directories.
- Read `skills/README.md` for the supported IDE/agent setup matrix and conventions before adding or editing skills or adapters. Validate every discovery link resolves to its canonical skill.
- MCP servers `cds-mcp` (`@cap-js/mcp-server@0.0.8`) and `ui5-mcp` (`@ui5/mcp-server@0.3.2`) are configured per agent in the files listed in `skills/README.md`; keep these native configurations in sync when changing server definitions.
- Use cds-mcp first for CDS definitions and CAP guidance when available, following `skills/sap-cap/SKILL.md`. If it is unavailable or fails, say so, fall back to project `*.cds` files or version-matched CAP documentation, and stop a dependent change whose material CAP behavior stays unverified.
- Detailed procedures live in skills: when this file names a `skills/<name>/SKILL.md`, read it before that work (any agent can open it by path).
- These servers cover CAP and UI5 framework knowledge only. S/4HANA service contracts are never taken from them; follow the SAP API Discovery protocol below.

## Security and environment rules

- Never hardcode or commit usernames, passwords, client secrets, OAuth tokens, API keys, certificates, private keys, URLs, SAP clients, or environment-specific values.
- Treat `.env`, `.env.*`, credential files, service keys, and local configuration as secrets. Do not display their values in logs, test output, error reports, commits, or documentation.
- Use local `.env` / environment variables (outside Git) for local development and the self-hosted Docker production stack ([ADR-0005](docs/decisions/ADR-0005-self-hosted-production-btp-frozen.md)). BTP Destination, Connectivity, and XSUAA service bindings apply only to the frozen BTP setup.
  Recorded exception (user's choice, 2026-11-05): SMTP settings for lock notification email come from env variables in every environment; in deployed BTP systems they were set with `cf set-env`, outside Git.
- Place BTP-specific deployment configuration (frozen) under `mta/extensions/dev/`, `mta/extensions/test/`, or `mta/extensions/prod/`; production secrets must remain outside Git.
- Do not bypass certificate validation, authorization checks, CSRF protection, or destination/connectivity mechanisms merely to make a request work.

## Database and production-data safety

- Inspect the current CDS model under `db/`, `db/postgres/indexes.sql`, and the startup schema deployment in `srv/common/databaseDeploy.js` before any persistence change.
- Change the PostgreSQL schema only through the CDS model and `db/postgres/indexes.sql`, applied by that startup deployment, which applies only the difference and stops on a change that would lose data. Never edit a server database by hand, and never run `cds deploy` against it: it drops and recreates the tables (`docs/runbooks/rollback-and-reconciliation.md`).
- Never drop, truncate, delete, or recreate existing data or tables without the user's explicit written approval for that operation and environment.
- Before a risky change (schema change, data fix, deployment, configuration switch), state the backup taken or required ("Backups and restore drill" in `docs/deployment/docker.md`) and the rollback steps, and record both in `WORKSTATUS.md`.
- Base evidence for SAP, deployment, security, and failing-test results on complete, unfiltered command output.

## SAP S/4HANA integration discipline

Before changing S/4 integration code or its configuration, verify and document the five points in `skills/sap-s4hana-integration/SKILL.md` (service and contract, auth, destination/Connectivity/XSUAA, CAP mapping, timeout/error/retry). Do not implement integration code from assumed entity names or payloads. Do not expose destination credentials to the browser. Do not introduce a second S/4 client outside `srv/integration/s4hana/`. A real SAP write (including a proof/test POST) requires explicit user authorization for the target environment and data scope; without it, stop before sending the write and report that live proof remains pending. Read-only metadata and connectivity checks do not authorize writes.

## SAP API Discovery — Non-Negotiable Protocol

Before implementing or modifying ANY SAP create/update/post/delete transaction, read and follow the full protocol and its 13-point Definition of Done in `skills/sap-s4hana-api-discovery/SKILL.md`. Its mandatory core:

```text
Inspect SAP → Verify Metadata → Verify Operation → Test Live SAP → Implement → Validate
```

- Never assume a capability from a service name, GET support, an active service, or a GET `$expand`; verify the exact service, `$metadata`, EntitySet, EntityType, NavigationProperty and operation support. Invent nothing.
- Prove a create only after explicit authorization: minimal real POST, SAP document number, read-back from SAP; multi-step objects confirm every step. Local/mock persistence or faked success never counts.
- Classify SAP errors by layer (404/405/501/403/500) before changing code. Protect working READ flows.
- The placeholder rule and write-gate above apply to every SAP call. If the capability cannot be proven, STOP and report what is missing.

## Change and test rules

- Prefer a focused, reviewable diff. Avoid unnecessary renames, formatting churn, generated files, and unrelated refactors.
- **No test = no completion.** Missing tests are never silently treated as not applicable. Every meaningful change states exactly one test impact decision in the plan and in the report:

  ```text
  TEST ADDED
  TEST UPDATED
  EXISTING TEST SUFFICIENT — name the test
  TEST NOT POSSIBLE — reason
  ```

  Without a stated decision the change is **PARTIAL** at best; `TEST NOT POSSIBLE` must give the concrete missing prerequisite and the change cannot be reported as **PASS**.
- Add or update tests before or with behavior changes. For every meaningful change, run applicable static validation, unit, integration, regression, negative/error-path and E2E tests, plus real SAP verification for SAP functionality. Protect existing READ/list/detail flows when adding CREATE/UPDATE behavior; report each untested required layer without claiming PASS.
- Unit tests cover isolated domain, handler, formatter, adapter, and validation behavior.
- Unit-only line coverage stays >98%: `skills/sap-test-validation/SKILL.md` › "Unit coverage gate".
- Integration tests cover CAP-to-S/4 boundaries with controlled fixtures/mocks; never depend on mutable production data.
- E2E tests verify the applicable complete round trip and actual business result. A working UI, passing build/unit test, HTTP 200, or successful mock is insufficient. Mocks/demo data are allowed only in explicitly appropriate test/demo environments and must never masquerade as real SAP functionality or persistence.
- Read errors, warnings, and stack traces completely. Investigate the failing boundary and root cause before changing implementation.
- If a prerequisite tool, service, credential, or environment is unavailable, do not claim success. Report the exact unavailable validation and its reason.

### Business E2E coverage

Full rules: `skills/sap-test-validation/SKILL.md` › "Business E2E coverage". Mandatory core:

- A UI5 route change updates `docs/e2e-coverage-matrix.md` in the same change (enforced by `test/unit/tools/e2eCoverageMatrix.test.js` and CI).
- Playwright `*.e2e.js` under `test/e2e/` is the only browser E2E framework; no Jest there.
- A user-facing feature without an executed E2E run is at most **PARTIAL** (unless its matrix row is **N/A** with a reason).
- An SAP round-trip E2E is a live write needing the user's written "go" per call; dry-run Tier C is UI proof only.

## Dead-code and unused-code review

Check the affected scope for duplicates and unreachable code, and never leave a superseded implementation behind: prove safe removal or report the unresolved use as a blocker. Findings are **candidates** until reachability is proven; remove code only with evidence, within scope, with passing focused tests and lint/build; prove every added dependency is required. Checklist: `skills/sap-test-validation/SKILL.md`.

## Required validation

Run applicable commands after each meaningful layer and before completion; never invent commands (inspect `package.json`, `ui5.yaml`, CI, tooling). Every change runs `git diff --check`, targeted and regression tests, and `git status`; per-area checks are in `skills/sap-test-validation/SKILL.md`. If a command or prerequisite is missing, validate what exists, name the gap, and do not mark that layer validated.

## Final review and report

Before finishing:

1. Inspect `git diff`, `git diff --check`, and `git status`; confirm scope, architecture boundaries, configuration compatibility, secret handling, and dependency necessity.
2. Review dead-code/duplicates and run applicable tests, build/lint/type checks, integration and regression validation. Verify the business result, including SAP persistence/read-back where required; never bypass the SAP write-gate.
3. Verify `WORKSTATUS.md` records only executed validation and actual outcomes; implementation alone never warrants completion.
4. Report **CHANGED**, **TEST DECISION** (ADDED / UPDATED / EXISTING SUFFICIENT / NOT POSSIBLE with reason), **TESTED**, **VERIFIED**, **NOT VERIFIED**, **BLOCKED**, **ASSUMPTIONS**, **REGRESSION**, and **FINAL STATUS** (PASS/PARTIAL/BLOCKED/FAIL). Include affected files/behavior, exact commands and outcomes, S/4/BTP checks without secrets, skipped checks and reasons, unresolved failures, and next action. Explain non-applicable checks; every result must match inspected evidence or actual execution.

Never describe a change as complete, working, deployed, secure, or production-ready when relevant validation has not passed.

## Creatable-services workbook (`docs/sap-metadata-reference/creatable-services.xlsx`)

The single, generated reference for creatable SAP OData services — never hand-edit it. When findings change, regenerate it with the steps in `skills/sap-s4hana-api-discovery/SKILL.md` (live re-scan is GET only, opt-in `--allow-live-sap`).
