# Stage 5: Initial Zoom Out Review

Target: `docs/decisions/goods-receipt-database-cleanup-plan.md` (lines 1..64, full file)
Split: FeatureRange 1..37, DetailedRange 38..64 ("## 3. Steps, each needing its own approval"; the user confirmed this split).
Date: 2026-12-10
GoldfishContext: none. The target has no Markdown links.
Reviewers, run in parallel, each in a fresh context, reading the repo read-only:
- `egm-zoom-out` (standard `zoom-out-standard`)
- `egm-inventive-catalyst` (Mode: REVIEW)

**Verdict (zoom-out): revise before approval.** The plan is clear, and honest about what it hasn't verified. But its picture of the database is out of date, and two of the routes it offers can't be carried out the way it describes.

## Claims checked against the repo (zoom-out reviewer)

| Claim | Result |
| --- | --- |
| Deployer start command, and `src/gen/**/*.hdbindex` (with no general `.hdbtable` entry) in the template undeploy list | **Confirmed** (`node_modules/@sap/cds-dk/lib/build/plugins/hana/template/`). `gen/db` is not built right now. |
| No `HDI_DEPLOY_OPTIONS` or `--auto-undeploy` | **Confirmed** (`mta.yaml:111-117`, and all three mtaext files). |
| No project `db/undeploy.json` and no `db/wm/` | **Confirmed.** |
| `@sap/hdi-deploy` 5.7.0 and its README section | **Not verified.** The package isn't installed, and the template only pins `^5`. |
| `/health/ready` exists | **Confirmed** (`server.js`). |

## Part A: Zoom-out reviewer

### A1. 🟡 Major: the picture of the database is out of date
- **Citation:** §1: "The seven administrator monitoring tables … are not affected"; §3 step 6; §4.
- **Problem:**
  - Since 2026-11-21, `db/schema.cds` also loads `db/auth/authorization-schema.cds` (17 entities) and `db/pm/maintenance-notification.cds`. The container now holds about 25 tables, not 7.
  - The check in step 6 would pass even if authorization tables were missing.
  - §4 understates what recreating the container would destroy: the authorization catalog and the audit log.
  - The approval talks about "the first deployment of this branch" (`feature01`), but the next deployment comes from `v1-RoleRightFix`, which carries many other schema changes (for example the widening of `UserRole.externalRoleName`). So the index-drop approval gets folded into a much larger deployment.
- **Recommendation:**
  - Re-date the plan.
  - Make step 6 check every table in the current `cds compile db --to hana` output.
  - In §4, name the authorization catalog and the audit log as data that must be protected.
  - Say which branch or release carries the index drop.

### A2. 🟡 Major: the alternative "adjusted undeploy list" in step 4 can't keep the index
- **Citation:** §3 step 4: "or decide to deploy with an adjusted undeploy list instead".
- **Problem:** `cds build` always merges the template entries into the project `db/undeploy.json` (`@sap/cds-dk/lib/build/plugins/hana/index.js:503-512`). A project file can add patterns but can't remove `src/gen/**/*.hdbindex`.
  - Keeping the index would mean editing `gen/db/undeploy.json` by hand after every build.
  - It isn't worth it: the index belongs to a table nothing writes to.
- **Recommendation:** Remove that alternative. Step 4 becomes a plain acknowledgement that the index drop is accepted.

### A3. 🟡 Major: the undeploy-list route in step 5 conflicts with "per environment, lowest first"
- **Citation:** §3 intro: "Run per environment, lowest first". Step 5, first bullet: "for one deployment, then remove the entry again".
- **Problem:**
  - A `db/undeploy.json` entry is built into the mtar, and the same mtar goes to dev, test and prod. The entry can't be limited to one environment, so "written approval naming the environment" has nothing to enforce it.
  - Removing the entry after one deployment leaves the table orphaned for good in any environment deployed later.
  - The `--undeploy` route has no way to pass the flag in this MTA setup.
- **Recommendation:**
  - Use one route: a project `db/undeploy.json` entry.
  - Add it only after steps 1–3 are done and approved in **every** environment.
  - Leave it in place permanently.
  - Drop the `--undeploy` option.

### A4. 🟡 Major: the plan never says why the table must be dropped
- **Citation:** title and scope; §3 step 5.
- **Problem:**
  - Keeping the table costs almost nothing: HDI keeps it, nothing reads it, and the index is dropped anyway.
  - The steps that matter, 1–3 (inventory, resolving open attempts, export), are needed whether or not the table is dropped.
- **Recommendation:**
  - Add a short "Why drop" line.
  - List "keep the table, read-only, after the export" as an option.
  - If no reason is given, do steps 1–3, accept the index drop, and postpone dropping the table.

### A5. 🟢 Nit: no shortcut when the table is missing or empty
- **Citation:** §3 steps 1–3.
- **Recommendation:** add "If the table is absent or has 0 rows, skip 2–3 and record that result."

### A6. 🟢 Nit: the deployer version can't be checked here
- **Citation:** §1: "`@sap/hdi-deploy` 5.7.0 documents …".
- **Recommendation:** mark it "Not verified locally", or point to the lockfile or deploy log.

### A7. 🟢 Nit: an unclear column name
- **Citation:** §3 step 1: "`RESERVATIONNO` (delivery)".
- **Recommendation:** say "column names taken from `db/wm/goods-receipt-attempt.cds` at `301434dd`".

### Areas with no findings
- Over-engineering: none.
- Rebuilding what HDI or CAP already provide: none.
- The SQL in step 1 is at the right level of detail for a runbook.

**Not checked by this reviewer:**
- whether commit `08a5f958` is an ancestor of `v1-RoleRightFix` (it had no git access);
- the actual `@sap/hdi-deploy` README.

## Part B: Inventive catalyst reviewer (Major/Nit only in REVIEW mode)

### B1. 🟡 Major: every deployment of the branch is tied to approving the cleanup
- **Citation:** §1: "Consequence to approve before any deployment of this branch: the first deployment removes the unique index…"; §3 step 4.
- **Problem:**
  - Any deployment, even for unrelated authorization fixes, drops the index **before** the inventory in step 1 and the export in step 3 have run in that environment.
  - The rule "stop at the first surprise" can't be enforced, because the deployment does step 4 before step 1.
- **Proposed fix (expand/contract):**
  - Put back a legacy entity that only holds the table, `GoodsReceiptPostingAttempt` with its unique index, not exposed by any service. The next deployment then changes nothing in the database.
  - Do the real removal later, after approval, as one separate deployment that drops the table and the index together after the export.
  - This also makes step 4 unnecessary.
- **Trade-offs:**
  - Dead model code stays in `db/` until cleanup, and needs a "do not use" marker and an owner.
  - It adds one more deployment.

### B2. 🟡 Major: the inventory waits on database access nobody has
- **Citation:** §2: "UNKNOWN — no access from the development machine"; §3 step 1: "Statements are Not verified against a HANA container".
- **Problem:** The deployed app already connects to the same container with its HDI runtime user.
- **Proposed fix:** a temporary, read-only check that the app runs against its own container: a protected admin endpoint, or a startup log line. It runs the step 1 queries through `cds.db.run` and reports:
  - whether the table exists;
  - rows per status;
  - open attempts.

  Step 6 can reuse it.
- **Trade-offs:**
  - It is temporary code that reads a table outside the model, so the "table missing" case must be handled.
  - It must sit behind admin authorization, because it exposes business data (reference documents, quantities, `LASTERROR`).
  - It must be removed after the cleanup.

### B3. 🟢 Nit: after the drop, the only fallback is a flat export
- **Citation:** §5: "After the drop, the rows exist only in the export of step 3."
- **Proposed fix:** copy the rows into a small read-only archive entity, or keep the B1 legacy entity as the archive. That way they stay queryable and are covered by normal backups.
- **Trade-off:** one more table to own and protect, with retention rules to decide.

**Not checked by this reviewer:** it did not test anything on HANA or run `cds build`.

## Highest risk
As written, deploying `v1-RoleRightFix` anywhere, for any reason, drops the index before the inventory and export have run in that environment (B1, A1).

## Note on approaches
A1–A4 (accept the index drop, one permanent undeploy entry, and maybe never drop the table) and B1 (a legacy entity, so that deployments change nothing until cleanup) are two different answers to the same problem. Stage 8 should choose between them.
