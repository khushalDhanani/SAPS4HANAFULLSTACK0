# Goldfish Annotated Review Report

**Target:** [plan.md](plan.md) (full file, first version of 2026-12-22, before these edits)
**Review:** implementation plan only (EGM stage 9), three independent reviewers. Owner of all findings: repository owner.
**Status:** resolved 2026-12-22. The owner chose "auto accept" and option A for R2.

| ID | Reviewer | Severity | Finding | Suggestion | Status |
| --- | --- | --- | --- | --- | --- |
| R1 | codebase-details | Blocker | Wrong SAP user named | PROPOSE FIX | fixed |
| R2 | codebase-details | Major | A third way to start diagnostics stays unlimited | ESCALATE | accepted risk (option A) |
| R3 | readiness, codebase-details, style | Major | Counting per address lets others use up an Admin's limit | PROPOSE FIX | fixed |
| R4 | codebase-details | Major | `npm run scan:dependencies` missing | PROPOSE FIX | fixed |
| R5 | style | Major | Goal says the alerts "are closed", which is not yet proven | PROPOSE FIX | fixed |
| R6 | style | Major | What the owner accepts is spread over the text | PROPOSE FIX | fixed |
| R7 | style | Major | Deployment effect unclear | PROPOSE FIX | fixed |
| R8 | readiness, codebase-details | Nit | Import and `ROOT` missing in the snippets | PROPOSE FIX | fixed |
| R9 | codebase-details | Nit | The 429 answer lacks `Cache-Control: no-store` | PROPOSE FIX | fixed |
| R10 | readiness | Nit | Test cannot tell a count per user from a count per address | PROPOSE FIX | fixed |
| R11 | style | Nit | "It moves to `BACKUP_ROOT`" and the rollback step can be misread | PROPOSE FIX | fixed |

## Decision for the owner

### R2: `runIntegrationDiagnostics` in the admin service

The CAP function in `srv/admin/service.cds` (Admin only) starts the same diagnostics through
`srv/admin/AdminUserQueryHandler.js`. The planned limit does not cover it, and CodeQL does not report it. No screen
in `app/fiori-app/webapp` calls it by that name.

- **A (suggested):** limit only the two reported routes, say so in the plan, and record the function in `WORKSTATUS.md`.
- **B:** limit the function too, inside its handler, with its own test. A larger change than the alerts ask for.

## Proposed edits

- **R1, "Why alerts 11 and 12 matter" and the code comment.** Checked in `srv/common/health.js` and
  `srv/integration/s4hana/SapRequestContext.js`. New text: "Each run sends several requests to SAP, as the signed-in
  Admin, or as the technical user for OData with `includeServices=true`."
- **R3, R8, R9, Step 1.** Count per signed-in user; anonymous requests per address. Tried outside the project with
  version 8.7.6: 10 answers with 200, the 11th with 429 and `Retry-After`, another user still gets 200.

  ```js
  const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

  // Each run sends several requests to SAP: one user must not start runs without end. Anonymous calls count per
  // address, so they cannot use up an Admin's limit.
  const diagnosticsLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const user = extractUser(req);
      return user ? `user:${user.id}` : `ip:${ipKeyGenerator(req.ip)}`;
    },
    handler: (_req, res) => send(res, 429, {
      error: 'TOO_MANY_REQUESTS',
      message: 'Too many SAP diagnostics requests. Wait one minute and try again.'
    })
  });
  ```

- **R4, Step 3.** Add `npm run scan:dependencies`. Give the reason for the new package in `WORKSTATUS.md`.
- **R5, Goal.** "This change is intended to close all three. GitHub confirms it only after it scans the change. If an
  alert stays open, it is reported and not dismissed without the owner's decision."
- **R6, top of the plan.** "By approving, you accept: a new production package `express-rate-limit`; a limit of 10
  requests per minute per user; a deployment when this is merged into `main`."
- **R7, Risks.** "A merge into `main` starts a deployment, which waits for the approval in GitHub. The app is not
  available for about one minute. Afterwards each user enters the SAP password once."
- **R8, Step 2.** Replace `SCRIPT` with `const REPO_ROOT = path.join(__dirname, '../../..');` and use `cwd: REPO_ROOT`.
- **R10, Step 3.** The new test starts its own app: 10 Admin requests over both routes get 200, the 11th gets 429 and
  the runner was called 10 times; then a viewer still gets 403, an anonymous call 401 and `/health/live` 200.
- **R11.** "When it runs, the script first changes its working directory to `BACKUP_ROOT`." Rollback: "Revert the
  commit through the normal branch flow; this deploys again."

## Not checked

- Whether CodeQL closes the alerts: visible only after GitHub scans the change. Next step: read the alerts after the
  merge.
