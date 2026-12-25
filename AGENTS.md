# SAP S/4HANA Full-Stack Engineering Instructions

These instructions apply to every agent and every change in this repository. The safety rules are in this file in full. The skills and documents it names are equally binding.

- System architecture: [ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md). All documents, their status and when to read them: [docs/INDEX.md](docs/INDEX.md).
- When this file says "read" a skill or document before some work, read it before that work. If two texts disagree, the stricter safety rule applies; report the conflict.

## Approval gates

- **Commit, push, deploy:** never commit, push, merge, force-push, delete a branch, open or merge a pull request, or deploy without the user's explicit approval for that action. Approval covers only the action named: approval to commit is not approval to push. A request to edit, fix or finish something is not approval.
- **SAP write "go":** never run any live write (BAPI, RFC, POST, DB write, SAP round-trip E2E, proof or test POST) without the user's explicit written "go" for that specific call, naming the target environment and data scope. A choice between options is not a "go". Without it, stop before sending and report that live proof is pending. Default is read-only; a read-only check never authorizes a write. State "READ-ONLY" or "WRITE" before every SAP call.
- **Data safety:** never drop, truncate, delete, or recreate existing data or tables without the user's explicit written approval for that operation and environment.
- **Stop rule:** when an unknown could change business behavior, security/privacy, an SAP contract or payload, production configuration, or cause a destructive/external side effect, **first try to find the information** (repository, tests, SAP metadata, safe read-only queries, tools/MCP servers, subagents, documentation). If it is still missing, **stop** before the action and ask with **Context, Doubt, Options and consequences, Recommendation** (maximum five questions). Never proceed past an unanswered BLOCKER.
- Give a brief plan before non-trivial changes. Wait for approval when scope is ambiguous, the change is destructive, or it causes an external side effect. A request to edit code or documentation does not authorize a live SAP write, deployment, or other external mutation.
- For clear, reversible work directly requested by the user, use established project patterns and proceed; do not ask about inconsequential details.

## Evidence and uncertainty

- **CONFIRMED** = from the user, this file, or evidence you inspected. **INFERRED** = from incomplete evidence. **UNKNOWN** = missing. Never present the last two as confirmed or turn them into code; if critical evidence stays unavailable, mark it **UNKNOWN/BLOCKED** and stop the dependent change.
- State every business, SAP, API, configuration, or integration assumption before implementation and list the open ones in the report. Say **Assumptions: none** only when every statement is proven.
- Never invent SAP configuration, T-codes, tables, fields, storage types, BAPI parameters, service contracts, or messages. Name one only if it appears in this repo (cite file:line) or in a user answer; otherwise write **Not verified**.
- Reject placeholder input. If a value looks like a sample (`___`, `xxxxx`, `"exact message"`, `"text"`), treat it as **NOT PROVIDED**, stop, and ask. Never analyze a template or example as if it were a live result.
- Do only the requested work. Report unrelated issues as findings; do not fix, clean up, or refactor them, even when they are obvious.

## Non-negotiable workflow

```text
Inspect → Plan → Change → Record → Test → Validate → Review → Report
```

Follow it for every task; completion requires evidence. **Status words:** **PASS** = implementation + applicable tests + integration verification + verified business result; **PARTIAL** = implemented, validation incomplete; **BLOCKED** = required evidence, environment, service, credential, or dependency unavailable; **FAIL** = observed failure; **NOT VERIFIED** = untested claim. A successful command alone does not prove business behavior. For a documentation-only change, the applicable tests are the documentation and hygiene suites.

## WORKSTATUS.md is mandatory

`WORKSTATUS.md` is the single source of truth for work history, current status, validation, unresolved issues, and next steps.

- **Before a change:** read its **Current Status** and **Next Steps**, and search the **Changes Log** for the affected area.
- **After a change, in the same session:** add a log entry (newest on top) with the time from `date`, change, affected files, reason, commands/tests with results, errors/blockers and the exact next action. Record the change first, then add the validation results. Keep Current Status and Next Steps current.
- Every independently reviewable change gets its own entry; do not bundle unrelated work. Mark incomplete work **In Progress** or **Blocked**.
- Never rewrite or delete a historical entry; correct it with a new entry. Never remove an issue without recording its resolution. Rotation moves old entries verbatim to `docs/archive/` (policy in `WORKSTATUS.md`).
- Never claim a test, build, deployment, or validation passed unless you ran and verified it. Never hide a failed test, error, warning, blocker, or skipped validation. The final response states the same facts and status as `WORKSTATUS.md`.

### Branch flow

`stable` (all work) → `development` → `main`, by PR, merge commits. Read `docs/deployment/docker.md` › "Branch flow" before any branch, merge or pull request work.

### 1. Inspect

No code is written until these are done and their result is stated in the plan:

- Read the request completely, this file and `WORKSTATUS.md` (as above).
- Check `git status`. Never overwrite, revert, or reformat unrelated work.
- Search all relevant files: existing implementations, installed dependencies, configuration, tests, documentation and call sites. Create something new only when they cannot satisfy the requirement.
- Trace and verify the complete affected round trip: UI → Controller → CAP → Backend → S/4 → SAP Result → Backend Response → UI, including persistence.
- Identify the affected tests and the unknowns. Do not guess about APIs, versions, configuration, contracts, authentication, or runtime behavior: get evidence from source, metadata, documentation, commands, or controlled tests.

### 2. Plan

- State the intended behavior, affected boundaries, files, dependencies, risks, and validation before editing any file.
- Make the smallest coherent change. No speculative abstractions, files, dependencies, services, or architecture. Check compatibility with the installed versions, configuration and runtime architecture before adding or upgrading a package.
- Reproduce a bug and find its root cause first. Never patch a symptom (a caller, a retry, a default, a try/catch, a UI guard) when the underlying boundary or contract is the failure: fix it once in the shared code, or report why that is out of scope.
- Do not modify a working configuration blindly; compare it with the current project state and validate every assumption.

### 3. Preserve architecture boundaries

| Area | Responsibility | Must not contain |
| --- | --- | --- |
| `app/fiori-app/` | SAPUI5/Fiori presentation, view models | Credentials, persistence, database access, S/4 calls, business workflows |
| `db/` | CDS model of the app's own data ([ADR-0002](docs/decisions/ADR-0002-application-data-classes.md)) | UI logic, HTTP calls, environment-specific configuration |
| `srv/` | CAP APIs, authorization, validation, orchestration | UI implementation, duplicate integration clients |
| `srv/integration/s4hana/` | The only S/4 clients, adapters, technical mappings | UI behavior, CAP business workflows |
| `config/` | Version-safe configuration templates | Secrets, production-only values |
| `mta/`, `mta.yaml` | BTP deployment (frozen) | Credentials, duplicate modules/resources |

- UI5 communicates only through defined HTTP/OData APIs. Business logic is not duplicated in UI controllers or adapters. Keep modules independently testable.
- **Before any UI5 form, dialog, Object Page or CAP/S4 adapter work, read [STANDARD.md](docs/architecture/STANDARD.md)** (value help, zero-stripping, names beside codes).

### 4. Repository file-placement standard (no ad-hoc root files)

- The root is reserved for `package.json`, `package-lock.json`, `server.js`, `Dockerfile*`, `docker-compose*.yml`, `compose*.yaml`, `.env*.example`, `backup.sh`, `healthcheck.sh`, `AGENTS.md`, `GEMINI.md`, `README.md`, `WORKSTATUS.md`, `mta.yaml`, `xs-security.json`, `eslint.config.js`, `jest.config.js`, `opencode.json`, and root dotfiles. Ask the user before creating another root file or top-level directory.
- **Before creating or moving any other file, read `docs/INDEX.md` › "Where new files go".** Scratch files and logs stay outside the repo; never commit `*.log`, `*.sqlite*` or temporary outputs.

EGM artifact directory: egm-reviews

### 5. Whole-boundary & zero-miss standard

- **Siblings:** update all callers, modules, views, and fragments with the same pattern inside the requested boundary together; record out-of-scope siblings in `WORKSTATUS.md`.
- **Same diff:** update the matching `docs/` spec, `docs/INDEX.md` (document added, moved or removed), both `i18n*.properties` bundles (UI text), and `docs/e2e-coverage-matrix.md` (routes). Remove the code, keys and tests the change supersedes once they are proven unused.
- **Dead code:** check the affected scope on every change; it is a candidate until reachability is proven. Before removing code or adding a dependency, read `skills/sap-test-validation/SKILL.md` › "Dead-code and unused-code review".

## Agent skills and MCP servers

- This file is the only project policy. IDE instruction files stay short pointers to it. Skills are written once at `skills/<name>/SKILL.md`; read `skills/README.md` before adding or editing skills, discovery links or MCP server configuration.
- Read `skills/sap-cap/SKILL.md` before CDS or CAP work and `skills/sap-ui5/SKILL.md` before UI5 work. Use cds-mcp and ui5-mcp first; if one fails, say so, use the fallback in the skill, and stop a change whose material behavior stays unverified.
- These servers never define S/4HANA service contracts.
- Read `skills/sap-ai-integration-privacy/SKILL.md` before changing the AI flow.

## Security and environment rules

- Never hardcode or commit usernames, passwords, client secrets, OAuth tokens, API keys, certificates, private keys, URLs, SAP clients, or environment-specific values.
- Treat `.env`, `.env.*`, credential files, service keys, and local configuration as secrets. Never display their values in logs, test output, reports, commits, or documentation, and never expose credentials or destination details to the browser.
- Local development and the self-hosted Docker production stack read environment variables kept outside Git ([ADR-0005](docs/decisions/ADR-0005-self-hosted-production-btp-frozen.md)). BTP Destination, Connectivity, XSUAA bindings and `mta/extensions/<env>/` apply only to the frozen BTP setup. SMTP settings come from environment variables everywhere (user's choice, 2026-11-05).
- Do not bypass certificate validation, authorization checks, CSRF protection, or destination/connectivity mechanisms merely to make a request work.

## Database and production-data safety

- Before any persistence change, inspect the CDS model under `db/`, `db/postgres/indexes.sql`, and `srv/common/databaseDeploy.js`.
- Change the PostgreSQL schema only through the CDS model and `db/postgres/indexes.sql`, applied by the startup deployment, which stops on a change that would lose data. Never edit a server database by hand, and never run `cds deploy` against it: it drops and recreates the tables.
- Before a risky change (schema change, data fix, deployment, configuration switch), state the backup taken or required ("Backups and restore drill" in `docs/deployment/docker.md`) and the rollback steps, and record both in `WORKSTATUS.md`.
- Base evidence for SAP, deployment, security, and failing-test results on complete, unfiltered command output.

## SAP API Discovery — Non-Negotiable Protocol

- **Before any SAP create/update/post/delete change, read `skills/sap-s4hana-api-discovery/SKILL.md`** and meet its Definition of Done. **Before changing S/4 integration code or its configuration, read `skills/sap-s4hana-integration/SKILL.md`** and document its five points.

```text
Inspect SAP → Verify Metadata → Verify Operation → Test Live SAP → Implement → Validate
```

- Never assume a capability from a service name, GET support, an active service, or a GET `$expand`; verify the exact service, `$metadata`, entity set, entity type, navigation property and operation. No code from assumed names or payloads.
- A create is proven only by a minimal real POST (with the user's "go"), the SAP document number, and a read-back from SAP; multi-step objects confirm every step. Local or mock persistence and faked success never count.
- Classify SAP errors by layer (404/405/501/403/500) before changing code. Protect working READ flows. No second S/4 client.
- If the capability cannot be proven, STOP and report what is missing.
- `docs/sap-metadata-reference/creatable-services.xlsx` is generated: never hand-edit it; regenerate it when findings change (steps in the discovery skill).

## Change and test rules

- Prefer a focused, reviewable diff without unrelated renames, formatting, or generated files.
- **No test = no completion.** Missing tests are never silently treated as not applicable. Every change states exactly one test decision in the plan and in the report. Without it the change is **PARTIAL** at best; `TEST NOT POSSIBLE` names the missing prerequisite and is never **PASS**:

  ```text
  TEST ADDED
  TEST UPDATED
  EXISTING TEST SUFFICIENT — name the test
  TEST NOT POSSIBLE — reason
  ```

- Add or update tests before or with behavior changes. Every new or modified `srv/` service, handler, or adapter has direct unit tests for its handlers, auth/scope guards, and error paths. Unit test files stay `<= 500` lines.
- Unit-only line coverage stays above 98%: `skills/sap-test-validation/SKILL.md` › "Unit coverage gate".
- Mocks and demo data never count as real SAP functionality or persistence.
- Read errors, warnings, and stack traces completely before changing implementation.
- **Before writing tests, validating or reporting, read `skills/sap-test-validation/SKILL.md`** and run its › "Pre-report gate" and the checks for each changed area. Never invent commands. If a prerequisite is missing, run what exists, name the gap, and do not claim that layer.

### Business E2E coverage

Read `skills/sap-test-validation/SKILL.md` › "Business E2E coverage" before a user-facing change. A feature without an executed E2E run is at most **PARTIAL**, unless its matrix row is **N/A** with a reason. A dry run is UI proof only.

## Final review and report

1. Inspect `git diff`, `git diff --check`, and `git status`: scope, boundaries, configuration, secrets, dependencies, dead code.
2. Verify the business result, including SAP read-back where required.
3. Report **CHANGED**, **TEST DECISION**, **TESTED**, **VERIFIED**, **NOT VERIFIED**, **BLOCKED**, **ASSUMPTIONS**, **REGRESSION**, and **FINAL STATUS** (PASS/PARTIAL/BLOCKED/FAIL), with files, exact commands and outcomes, skipped checks with reasons, and the next action. No secrets.

Never describe a change as complete, working, deployed, secure, or production-ready when relevant validation has not passed.
