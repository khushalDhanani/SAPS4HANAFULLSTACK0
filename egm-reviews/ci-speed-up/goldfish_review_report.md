# Goldfish Annotated Review Report

**Target:** [plan.md](plan.md) (full file, first version of 2026-12-22, before these edits; not committed)
**Review:** implementation plan only (EGM stage 9), three independent reviewers. Owner of all findings: repository owner.
**Status:** edits applied to the plan on 2026-12-22. The owner chose option A for R1.

| ID | Reviewer | Severity | Finding | Suggestion | Status |
| --- | --- | --- | --- | --- | --- |
| R1 | readiness, codebase-details, style | Major | One concurrency group per run on `main` lets an older deployment arrive after a newer one: it can cancel the newer one or overwrite the image kept for going back | ESCALATE | declined: option A, no change of the concurrency group |
| R2 | codebase-details | Major | The browser gate with `!cancelled()` could be skipped after a manual cancel, and a skipped required check counts as passed | PROPOSE FIX | fixed: `always()` |
| R3 | readiness, codebase-details | Major | `e2e-shard`: command, groups, `fail-fast` and job name missing | PROPOSE FIX | fixed |
| R4 | readiness, codebase-details | Major | `checks`: setup, order and time limit missing | PROPOSE FIX | fixed; both `npm ci` steps stay |
| R5 | readiness, codebase-details | Major | Existing test assertions that break are not listed; the "no SAP, no secrets" check would test only the small gate job | PROPOSE FIX | fixed |
| R6 | readiness, codebase-details, style | Major | The conditions of the two required jobs are not written out | PROPOSE FIX | fixed |
| R7 | all three | Major | Job count is 12, not 11 | PROPOSE FIX | fixed; the 21 minutes stay |
| R8 | style | Major | Wrong reason against more than two E2E groups | PROPOSE FIX | fixed |
| R9 | readiness, codebase-details | Nit | File list and places of the shard count missing | PROPOSE FIX | fixed |
| R10 | readiness, codebase-details | Nit | Estimate without basis; final browser job not counted; no action if the goal is missed | PROPOSE FIX | fixed |
| R11 | codebase-details | Nit | GitHub limit of parallel jobs not mentioned | PROPOSE FIX | fixed |
| R12 | readiness, codebase-details | Nit | `docs/sap-test-classification.md` and the missing password prompt suite in the coverage matrix | PROPOSE FIX | fixed |
| R13 | codebase-details | Nit | Confirm the names of the required checks | CONTEST | declined: read from the ruleset on 2026-12-22; only the two names in the plan are required |
| R14 | style | Nit | Unclear words and incomplete comparisons | PROPOSE FIX | fixed |
| R15 | codebase-details | Nit | `ci` has the same `!cancelled()` condition as in R2 today | DECLINE | open: exists before this plan, not part of it |
| R16 | readiness, codebase-details | Nit | `README.md` names `feature/**` as a CI trigger, which `ci.yml` does not have | DECLINE | open: exists before this plan, not part of it |

## Not checked

- Whether a job that waits for an approval already occupies its concurrency group on GitHub. Needed only for option B.
