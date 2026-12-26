# EGM Lite checklist: clean-up after the AI removal

- **Baseline:** branch `chore/remove-ai`, commit `23ad8e14`, clean working tree before this file.
- **Goal:** `npm test` ends with exit code 0, and nothing in the repository sends a reader or another agent to the removed AI feature as if it still existed.
- **Rule:** no change to application behaviour, no SAP call, no change to an existing database, no commit without the owner's approval.

## A. Tests

- [x] [sdHandlersBatch5.test.js](../../test/unit/sd/sdHandlersBatch5.test.js), first lines of the `getInvoiceMetrics` test: make all invoice counts fail, not only the first one. Three requests now run on after the test, and Jest then ends with exit code 1 in a single-process run. The handler starts four counts at once ([customerInvoice.handler.js](../../srv/sd/customer-invoice/handlers/customerInvoice.handler.js), `getInvoiceMetrics`). Assertions stay the same.
- [x] [verifyRoleRightsScreens.e2e.js](../../test/e2e/admin/verifyRoleRightsScreens.e2e.js), line 99: wait up to 10 s for the SecurityAuditor notice strip, then check it. The suite failed once under load, because it looks only once. The check itself stays.
- [x] [roleDefinitions.test.js](../../test/unit/common/roleDefinitions.test.js), line 47: take "and AI" out of the test title.
- [x] [capEnforcementLive.test.js](../../test/integration/authorization/capEnforcementLive.test.js), line 5: take "Express streaming" out of the header; its test is gone.

## B. Instructions for agents

- [x] Delete `skills/sap-ai-integration-privacy/` and its links in `.agents/skills/`, `.claude/skills/` and `.opencode/skills/`. It describes only deleted files.
- [x] [AGENTS.md](../../AGENTS.md), line 96: remove the rule that points to that skill.
- [x] [skills/README.md](../../skills/README.md), line 47: remove its catalogue row.
- [x] [bank-integration](../../skills/bank-integration/SKILL.md), line 48: remove the link; keep the rule that bank data never goes to the browser or to an AI service.

## C. Plans and work log

- [x] Delete `egm-reviews/ai-agent-platform/` (one file, `concepts_brief.md`): plan for an agent that no longer exists. It stays in Git history.
- [x] [WORKSTATUS.md](../../WORKSTATUS.md), Current Status: remove the four lines about agent Phase 0, the Python sidecar, the purchase order agent and the AI request limit. Correct the AI removal line: it is committed (`fa44bcb6`, `23ad8e14`).
- [x] [WORKSTATUS.md](../../WORKSTATUS.md), Next Steps: close the agent platform, A1 and AI privacy items; take the AI parts out of the four mixed items (browser checks, code findings, F8-B, F5); keep their other parts.
- [x] [WORKSTATUS.md](../../WORKSTATUS.md), Changes Log: add one new entry that names every closed item and why. Old entries stay unchanged.

## D. Descriptions and comments

- [x] Viewer description: replace "plus AI and dashboard" with "plus dashboard" in [permissions.json](../../srv/auth/permissions.json) line 10 and [the role seed](../../srv/authorization/seed/saps4hana.authorization-Role.csv) line 13, and update the file digest in [permissionsMatchCds.test.js](../../test/unit/auth/permissionsMatchCds.test.js). No right changes.
- [x] [capEnforcer.js](../../srv/auth/authorization/capEnforcer.js), line 7: "streaming Express handlers" becomes "Express routes outside CAP". Comment only.
- [x] [agent-session.cds](../../db/ai/agent-session.cds), [schema.cds](../../db/schema.cds) line 36, [indexes.sql](../../db/postgres/indexes.sql) line 24: comments say that the tables belong to a removed feature, are unused, and stay only because CAP cannot drop a table. No field, table or index changes.

- [x] Found during exec: [permissionsMatchCds.test.js](../../test/unit/auth/permissionsMatchCds.test.js) still exempted actions named `askAI` and `chat` from the write check, and one Next Steps line named two deleted files. Both corrected.

## E. Documents

- [x] [sap-functional-gap-analysis-stage3.md](../../docs/architecture/sap-functional-gap-analysis-stage3.md), line 26, and [ARCHITECTURE_CURRENT_STATE.md](../../docs/architecture/transformation/ARCHITECTURE_CURRENT_STATE.md), line 67: mark AI as "removed 2026-12-26". The measured numbers stay.
- [x] Add one line at the top of these dated audits, "The AI feature was removed on 2026-12-26; its parts below are history": [SCAN_REPORT.md](../../docs/audits/SCAN_REPORT.md), [full-skill-scan-2026-12-25.md](../../docs/audits/full-skill-scan-2026-12-25.md), [f4-f8-scope-and-viewer-options-2026-12-08.md](../../docs/audits/f4-f8-scope-and-viewer-options-2026-12-08.md), [rbac-security-audit-2026-12-08.md](../../docs/audits/rbac-security-audit-2026-12-08.md). Findings stay unchanged.
- [x] [egm-reviews/README.md](../README.md): the same line, for the 2026-12 reviews that mention the AI provider.

## F. Validation

- [x] `npm test`: exit code 0. This is the single-process run that fails now.
- [x] `npm run test:coverage`: exit code 0. Unit-only line coverage above 98%.
- [x] `npm run lint`, `npm --prefix app/fiori-app run lint`, `npm run scan:secrets`, `git diff --check`.
- [x] `npm run test:e2e:sap-free`, all suites; the Roles & Rights suite three times, once beside another heavy run. Installed Chrome is used, because the Playwright browser is missing here.
- [x] Startup on a throwaway database filled by commit `6475eba2`: same grants, agent rows and tables before and after.
- [x] `git grep -n -i -w -E "AI|AIService|aiClient|AI_PROVIDER|AICORE|NVIDIA|AskAI|LangGraph|sidecar"` plus `git grep -n "PurchaseOrderAi"`: explain every match that remains.
- [x] Compare the MCP settings of all agents (`.mcp.json`, `.cursor/`, `.gemini/`, `.codex/`, `.agents/`, `opencode.json`): same servers and versions. They match today; no edit expected.

## Not in scope, agreed in the critique

- `docs/archive/`, old Changes Log entries and the text of dated audits and reviews: `AGENTS.md` forbids rewriting history.
- The three agent tables, their model file, their indexes and all rows. Dropping them needs a backup and the owner's written approval for each database.
- Secret-scan patterns for leaked AI keys in [scan-secrets.js](../../tools/scan-secrets.js).
- General AI texts in the copied SAP skills (`sap-fiori-guidelines`, `clean-core-general`).
- `.env`, `.env.backup`, Docker images, the running container, and the branches `main`, `development` and `stable`: the owner decides.

## Risks and open points

- The cause of the single Roles & Rights failure is not proven. After the added wait the suite passed four of four times beside a full test run.
- **Viewer text in existing databases:** startup replaces a role description only when it still equals the oldest shipped text ("Read-only access"). A database that already has the text with "AI" keeps it. A SecurityAdmin can edit it in the app.
- **Coverage margin is small** (98.03% against 98%). No production code is removed here, so it should not move.
- **Rollback:** revert the commit. No schema or data changes, so no backup is needed.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
