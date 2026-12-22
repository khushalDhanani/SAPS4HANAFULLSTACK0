# Plan: fix the three open code scanning alerts

Date: 2026-12-22. Branch: `stable`. Status: approved by the owner on 2026-12-22 with option A.

Approved with it: a new production package `express-rate-limit`; a limit of 10 requests per minute per user; a
deployment when this is merged into `main`.

## Goal

GitHub code scanning (CodeQL default setup) shows three open alerts on `main`. This change is intended to close
all three by a real fix. GitHub confirms it only after it scans the change. If an alert stays open, it is reported and
not dismissed without the owner's decision. Diagnostics and alert email behave as before in normal use.

| Alert | Rule | Place | Assessment |
| --- | --- | --- | --- |
| 11 | `js/missing-rate-limiting` | `srv/common/health.js:226`, `GET /admin/diagnostics/sap` | Real, limited: only an Admin gets past the check |
| 12 | `js/missing-rate-limiting` | `srv/common/health.js:227`, `GET /health/diagnostic` | Same handler, same problem |
| 15 | `js/shell-command-injection-from-environment` | `test/unit/tools/runWithAlert.test.js:14` | No real risk: test code, fixed commands, never runs on the server |

Why alerts 11 and 12 matter: each run sends several requests to SAP, as the signed-in Admin, or as the technical user for
OData with `includeServices=true`. Without a limit, one Admin session can start runs without end through these routes.

**Not covered (option A):** the CAP function `runIntegrationDiagnostics` (`srv/admin/service.cds`, Admin only) starts the
same diagnostics and stays without a limit. It is recorded in `WORKSTATUS.md`.

## Implementation Plan

### Step 1: limit the diagnostics routes

- Add the production dependency `express-rate-limit` (`^8`, MIT) with `npm install express-rate-limit`. Keep only the
  lines of this package and its dependencies in the `package-lock.json` diff.
- In `srv/common/health.js`, inside `if (includeDiagnostics)`, create **one** limiter and put it in front of the
  handler on both routes, so both routes share one count. Import: `const { rateLimit, ipKeyGenerator } =
  require('express-rate-limit');`

  ```js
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

- The count is per signed-in user; anonymous requests count per address (`req.ip`), so they cannot use up an Admin's
  limit. It is kept in memory: a restart clears it. A user's own 403 answers count. The 11th request in a minute gets
  HTTP 429 with `Retry-After`.
- `/health`, `/health/live`, `/health/ready` and `/health/dependencies` are **not** limited: Docker and monitoring call
  them, and their checks are already cached for 15 seconds.

### Step 2: remove the absolute path from the test command

- In `test/unit/tools/runWithAlert.test.js`, start the script by its path relative to the repository, with `cwd` set to
  the repository root: `spawnSync('bash', ['tools/docker/run-with-alert.sh', 'job', 'bash', '-c', command], { cwd: REPO_ROOT, ... })`. `REPO_ROOT` replaces the constant `SCRIPT`.
- The script itself is not changed. When it runs, it first changes its working directory to
  `BACKUP_ROOT`.

### Step 3: tests

- TEST ADDED in `test/integration/integrationDiagnosticsEndpoint.test.js`, on its own app: 10 Admin requests
  over both routes get 200, the 11th gets 429 with `Retry-After` and the runner was called 10 times; then a viewer still
  gets 403, an anonymous call 401 and `/health/live` 200.
- TEST UPDATED: the fake `app.get(path, handler)` in `healthHelpers.test.js`, `batch18EdgeCases.test.js` and
  `batch26EdgeCases.test.js` must take the last function, because the routes now have two.
- TEST UPDATED: `runWithAlert.test.js` (step 2), same assertions.
- Run: the full Jest suites, SAP-free E2E, ESLint, secret scan, `npm run scan:dependencies`, `npm ci --dry-run`, `git diff --check`.

### Step 4: documentation

- `docs/architecture/sign-in-and-roles.md`: one sentence on the limit where the two routes are described.
- `WORKSTATUS.md`: log entry, status and next step.

## Alternatives not chosen

- **Own limiter, like `srv/auth/loginThrottle.js`:** no new package, but that class counts failed sign-ins, and
  CodeQL recognises known packages, so the alerts would stay open and need a dismissal.
- **Dismiss all three alerts:** no code, but the missing limit is real.

## Risks and rollback

- A merge into `main` starts a deployment, which waits for the approval in GitHub. The app is not available for about
  one minute. Afterwards each user enters the SAP password once.
- A user who sends more than 10 requests in a minute must wait.
- Rollback: revert the commit through the normal branch flow; this deploys again. No schema or data change.

## Not verified before release

- That CodeQL closes the alerts: it can be seen only after GitHub scans the change. CodeQL is not installed locally.
