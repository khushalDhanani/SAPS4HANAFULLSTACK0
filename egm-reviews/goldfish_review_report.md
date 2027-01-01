# Goldfish Annotated Review Report

Status: resolved (proposed fixes accepted by the repository owner on 2026-12-31 and applied to the plan; F10 and the phases part of F11 declined). The loop was halted by the owner after round 1.

**Target:** `egm-reviews/created_by_lists_plan.md` (full file, uncommitted, base commit `83573274`), round 1

Reviewers: `implementation_readiness` completed, `codebase_details` completed. After merging duplicates: 0 Blocker, 5 Major, 6 Nit. Owner: implementer.

## Prioritized Findings & AI Suggestions

### [F1] [`implementation_readiness`, `codebase_details`] - Severity: Major
*   **Affected Scope:** Steps, item 4; Tests
*   **Discrepancy Description:** The creator check accepts "—" when the model value is empty. If SAP or the service sent no creator at all, every row would match and the test would pass.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add: "FAIL when no row of a list has a creator."

### [F2] [`implementation_readiness`; Nit in `codebase_details`] - Severity: Major
*   **Affected Scope:** Steps, item 4
*   **Discrepancy Description:** The plan does not say where the new check goes, how the width is set, or what the result steps are called. Changing only the hash in an open session may not reload the list.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add a function `verifyCreatedBy(baseUrl)` in `verifyPmScreens.e2e.js`. It opens a new `openSession` per width with `contextOptions: { viewport }`, checks `pmMaintOrdersTable` (`createdByUser`) and `pmMaintNotifsTable` (`createdBy`), and returns `{ errors, details }`, which `verifyPmScreens` adds to its result. Step name: `Created By <list> <width>px`.

### [F3] [`implementation_readiness`] - Severity: Major
*   **Affected Scope:** Steps, item 4
*   **Discrepancy Description:** `getCells()[5].getText()` returns the same text in a column and in the pop-in, so it proves neither.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Check the rendered DOM. At 1440 px the header element of column 5 is visible and the cell is inside the main row. At 768 and 375 px the header is not a visible column, and the row's pop-in contains the label "Created By" and a visible cell. Confirm the pop-in element in the running UI5 version first.

### [F4] [`implementation_readiness`, `codebase_details`] - Severity: Major
*   **Affected Scope:** Tests
*   **Discrepancy Description:** The unit coverage gate of `skills/sap-test-validation/SKILL.md` and the UI5 build are missing.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add `npx jest test/unit --coverage --coverageThreshold='{}'`, `npm run test:coverage` and `npm --prefix app/fiori-app run build`.

### [F5] [`codebase_details`] - Severity: Major
*   **Affected Scope:** Files
*   **Discrepancy Description:** The table does not mark files as Create, Modify or Delete.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add: "All files exist and are modified; none is created or deleted."

### [F6] [`implementation_readiness`, `codebase_details`] - Severity: Nit
*   **Discrepancy Description:** Both views have the comment "Main Responsive Table: 6 Key Fields Only", which becomes wrong.
*   ***AI Suggestion:*** PROPOSE FIX: change 6 to 7 in both.

### [F7] [`implementation_readiness`, `codebase_details`] - Severity: Nit
*   **Discrepancy Description:** The test says "6" in four strings (lines 37, 42, 43, 44); the plan names only some. The header comment mentions only orders.
*   ***AI Suggestion:*** PROPOSE FIX: name all four strings and the header comment.

### [F8] [`implementation_readiness`] - Severity: Nit
*   **Discrepancy Description:** No start and run command for the E2E test. Port 4004 may serve another version.
*   ***AI Suggestion:*** PROPOSE FIX: start this working tree on a free port and pass it as `TARGET_URL`.

### [F9] [`implementation_readiness`, `codebase_details`] - Severity: Nit
*   **Discrepancy Description:** No step covers the coverage matrix and `WORKSTATUS.md`. The notifications row does not cite `verifyPmScreens.e2e.js` today.
*   ***AI Suggestion:*** PROPOSE FIX: add the step; status icons stay unchanged.

### [F10] [`codebase_details`] - Severity: Nit
*   **Discrepancy Description:** The text "Created By" already exists under other keys, so a new key needs a reason.
*   ***AI Suggestion:*** DECLINE. The task asks for a new key, and both lists already share the `pmCol*` keys.

### [F11] [`implementation_readiness`, `codebase_details`] - Severity: Nit
*   **Discrepancy Description:** No checkpoint between phases and one shortened path. Also: notification search finds a creator, order search does not (`MaintenanceNotificationAdapter.js:547`, `MaintenanceOrderAdapter.js:234`).
*   ***AI Suggestion:*** PROPOSE FIX for the search difference (record it as a known limit). DECLINE the rest; the change is too small for phases.
