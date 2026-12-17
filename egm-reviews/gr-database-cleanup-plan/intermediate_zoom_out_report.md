# Stage 8: Intermediate Zoom Out Review

Target: `docs/decisions/goods-receipt-database-cleanup-plan.md` (lines 1..64, not edited since Stage 5)
Date: 2026-12-10
Reviewer: `egm-zoom-out` with standard `zoom-out-standard`, in a fresh context.

What it read:
- the reports from Stages 5–7;
- the relevant entries in `WORKSTATUS.md`;
- `docs/deployment/docker.md:221-227`;
- `srv/common/sqliteFirstDeploy.js`;
- `test/integration/goodsReceiptDecommissioned.test.js`;
- the archived `posting-attempt-lifecycle.md`;
- `.git/logs/HEAD` and `.git/packed-refs`.

**Verdict: revise lightly, then approve.**
- Accept the index drop, with one checklist line confirming no old app is running.
- Run the inventory, including `<self-hosted-app-dir>` and the `queued` status.
- Export any rows, and **keep the table**.

The plan should end up the same length or shorter. It should not grow into a feature spec.

## Q1. Which direction: A (accept the index drop) or B (a frozen legacy entity)?
**Take A, and by default don't drop the table.**

Why A:
- The index protects nothing. No code writes to the table at HEAD (`goodsReceiptDecommissioned.test.js:96-119`), and dropping the index loses no rows.

Why not B:
- It would **fail the decommission guard test**, which expects no `PostingAttempt` entity (`goodsReceiptDecommissioned.test.js:56-61`).
- It puts dead model code back.
- `sqliteFirstDeploy` would create the table in every new SQLite database (`docker.md:221-222`), and HDI in every new container. That is the opposite of a cleanup.
- It adds one more deployment.

The only risk that B removes (design-1-4) is covered by one checklist line (F4).

## Q2. Is the double-post risk (design-1-4) real?
**In practice, no.**
- **The code is gone everywhere.** HEAD has no Goods Receipt code in `srv/`, `app/` or `server.js`, and the decommission test enforces that. `<self-hosted-app-dir>` runs a descendant of `v1-RoleRightFix` (`WORKSTATUS.md:28`, `:259`), so it has none either.
- **`<self-hosted-app-dir>` can't hit this risk.** It uses SQLite, not HDI, so no index is dropped there, and `sqliteFirstDeploy` never changes a database that already has tables (`docker.md:222-223`).
- **BTP/HANA:** there is no record that `cf deploy` was ever run.
  - The archives contain only "ready for `cf deploy`" (archive 2026-12-08:283) and "not deployed" (archive 2026-12-08:11) notes.
  - `WORKSTATUS.md:89` says "BTP checks BLOCKED (no `cf` access)".
  - So the risk would need both a HANA container that exists and an app older than `08a5f958` running there. Neither is shown.
- **Which environments ever posted through the table:** only local development, against <SAP_DEV_CLIENT> (archive 2026-10-22:10392; archive 2026-11-16:3608). The local table has 0 rows.

## Q3. Can the `<self-hosted-app-dir>` SQLite database have rows in this table?
**Possibly, but it is unlikely.**
- The standalone Docker stack first appears on 2026-11-23 (archive 2026-12-08:115-118, :2678), two days after the entity was removed.
- If the database was first created from an older branch, the table exists.
- `data/db.sqlite` is a verified copy of the old root `db.sqlite` (`WORKSTATUS.md:341`), so one check covers both files.
- **A single read-only command settles it:**

  ```sh
  sqlite3 data/db.sqlite "SELECT Status, COUNT(*) FROM saps4hana_wm_GoodsReceiptPostingAttempt GROUP BY Status"
  ```

  A "no such table" error closes the question.

## Findings

### F1. 🟡 Major: §2 leaves out `<self-hosted-app-dir>`, and the HANA rows assume the containers exist
- **Citation:** §2, lines 28–36; line 5.
- **Recommendation:**
  - Add a row: "`<self-hosted-app-dir>` `data/db.sqlite` (SQLite, never migrated by HDI): run the one-line check in Q3."
  - For HANA, add a step 0: "Is the app deployed in this space at all?" If not, that row is closed.

### F2. 🟡 Major (missed earlier): the filter for open attempts leaves out `queued`
- **Citation:** §2 header; step 1, line 45: `STATUS IN ('sending', 'unconfirmed')`.
- **Problem:** The archived lifecycle defines `OPEN_STATUSES = ['sending', 'unconfirmed', 'queued']` (`posting-attempt-lifecycle.md:85`, `:91`). A `queued` row is a goods receipt that was parked locally and will now never be sent. The plan's filter would miss it.
- **Recommendation:** filter on `STATUS NOT IN ('posted', 'rejected', 'not_posted')`, or list all three open statuses.

### F3. 🟡 Major: dropping the table has no stated reason; make "keep it" the default
- **Citation:** §3 step 5; §5.
- **Recommendation:**
  - Replace step 5 with: "The table is kept. Dropping it later means a permanent entry `src/gen/saps4hana.wm.GoodsReceiptPostingAttempt.hdbtable` in `db/undeploy.json`, added only after every environment has been inventoried."
  - Remove the `--undeploy` route and the "adjusted undeploy list" route (A2, A3).
  - Rewrite §5 as one line.

### F4. 🟡 Major: step 4 is in the wrong place
- **Citation:** line 22; step 4, line 49.
- **Recommendation:**
  - Move the approval into §1: "The first HANA deployment of `v1-RoleRightFix` drops the index wherever it exists. This is accepted, because no code writes to the table."
  - Add one checklist line: "Before that deployment, confirm no app built before `08a5f958` is running in the space." That is the whole fix for design-1-4.

### F5. 🟢 Nit: background, approver and branch
- Add one sentence of background: "the app's double-post guard for movement-101 postings, removed 2026-11-21".
- Name one approver.
- Use `v1-RoleRightFix` instead of `feature01`.
- (Covers C1, C4, C8 and A1.)

### F6. 🟢 Nit: export with `SELECT *`
The table already has `MATERIALDOCUMENT` and `MATERIALDOCYEAR` (`posting-attempt-lifecycle.md:124-125`), so C5 resolves with no extra work.

### F7. 🟢 Nit: ignore the old root `db.sqlite`
It is kept only "for a week of good backups" (`docker.md:227`), and `data/db.sqlite` holds the same rows. Check `data/` only.

### F8. 🟢 Nit: drop the step 6 table-count check
With no table drop it isn't needed. The usual `/health/ready` check is enough.

## Q4. Which earlier fixes to keep and which to skip

**Keep (essential, about one line each):**
- A2 and A3: remove the routes that can't be carried out.
- A4 and design-1-7: one sentence on why, or why not, to drop the table.
- design-1-2: as the `<self-hosted-app-dir>` row.
- design-1-4: as the checklist line in F4.
- C2: fix the broken reference.
- C1, C4 and C8: background, approver and branch.
- style-1-1 and style-1-2: honest wording.

**Skip (over-engineering for a 64-line runbook):**
- **The full feature-spec sections** (design-1-1, structural-1-1…9). A three-line "Decision: keep the table, accept the index drop, because …" covers Alternatives, Goals and Risks.
- **B2, the temporary admin endpoint.** It is new code that exposes business data. The block is `cf` access, not tooling, and there may be no container at all.
- **B3, the archive entity.** No retention requirement is stated. A CSV with a checksum is enough.
- **B1, the frozen legacy entity.** Rejected under Q1.
- **design-1-3, diffing `_SYS_DI` `LIST_DEPLOYED`.** At most one line: "Read the HDI deploy log for undeployed files after the first HANA deployment."
- **design-1-5, a pre-deploy check script.** `mta.yaml:167-168` already points deployers to this plan, and F4 is enough.
- **design-1-6, pinning `@sap/hdi-deploy`.** Write "`^5`; README read at 5.7.0".
- **A1's step 6 check of every table, and C6's rollback for the index and re-import.** Neither is needed once the table is kept.

## What earlier reviews missed
- The `queued` open status (F2).
- B1 would fail the decommission guard test.
- There is no evidence that any HANA container was ever deployed.
- The export columns already exist (F6).

## Not checked
- Git ancestry (no shell was available).
- Whether `<self-hosted-app-dir>`'s database was first created from a branch from before the removal. The `sqlite3` command in Q3 settles it.
- Whether any BTP space exists. The BTP cockpit settles it.
