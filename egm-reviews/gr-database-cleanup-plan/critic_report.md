# Stage 7: Critic Review (round 1)

Target: `docs/decisions/goods-receipt-database-cleanup-plan.md`, FeatureRange lines 1..37. Lines 38..64 were read for context only.
Date: 2026-12-10
GoldfishContext: none.

| Reviewer | Standard | Status |
| --- | --- | --- |
| `egm-design` | `feature-spec-standard` | completed |
| `egm-structural` | `feature-spec-standard` | completed |
| `egm-style` | none | completed |

The design reviewer confirmed these claims in the repo:
- the template start command (`@sap/cds-dk/.../hana/template/package.json:11`);
- the template undeploy list (`.../template/undeploy.json:2-6`: `*.hdbindex`, with no general `.hdbtable` entry);
- no `HDI_DEPLOY_OPTIONS` or `--auto-undeploy` in `mta.yaml` or the 3 mtaext files;
- no `db/wm/` folder and no project `db/undeploy.json`;
- exactly 7 `saps4hana.admin` entities.

It could not check `gen/db/` (not built), `@sap/hdi-deploy` (not installed), the old `.cds` file at `301434dd`, or the row count in `db.sqlite`.

**Verdict:** the feature range fails the standard, with 2 Blockers.

## 🔴 Blockers

### design-1-1 / structural-1-1: no Alternatives section
- **Citation:** lines 1–37. Options appear only in the steps (line 49, "adjusted undeploy list"; line 50, "Two ways, to be chosen then"), with no reasons for rejecting them.
- **Options to compare:**
  - (a) drop the table after export;
  - (b) keep the table forever;
  - (c) keep the entity in the model as a frozen legacy entity, so deployments change nothing until the cleanup is approved;
  - (d) accept the automatic index drop, or prevent it.

  Stage 5 raised the same gap (A4, B1).

### design-1-2: the inventory leaves out the live self-hosted server
- **Citation:** §2, lines 28–34; line 5, "in each database".
- **Problem:**
  - `WORKSTATUS.md:27` says `<self-hosted-app-dir>` runs `v1-RoleRightFix` on a persistent SQLite database in `./data`. It also keeps the old root `db.sqlite` for rollback, plus backups.
  - `WORKSTATUS.md:128` treats `<self-hosted-app-dir>` SQLite as a production-like database.
  - If Goods Receipt was ever used there, these files may hold real open attempts.
  - Every step in §3 is specific to HANA/HDI, so this environment has no cleanup path at all.
- **Fix:** add `<self-hosted-app-dir>` (the live `./data` database, the kept `db.sqlite` and the backups) as its own row, with its own SQLite inventory and export steps.

## 🟡 Majors

### design-1-3: "what the next deployment does" assumes every container was last deployed from `301434dd`
- **Citation:** §1, lines 9–14; line 22.
- **Problem:**
  - HDI undeploys based on what is actually deployed in each container, and line 36 says that is UNKNOWN.
  - Any other `.hdbview`, `.hdbindex`, `.hdbconstraint` or `_drafts.hdbtable` deleted since a container's last deployment is also undeployed silently. ADR-0001 line 42 says Goods Issue and its dispatch queue were decommissioned, so other deleted files are likely.
  - The branch also adds 15+ `saps4hana.authorization.*` entities and `pm.NotificationAudit`.
  - Line 5 names `feature01`, but the branch being deployed is `v1-RoleRightFix`. Stage 5 raised the same point (A1).
- **Fix:**
  - Make §1 per environment.
  - Before deploying, read the container's list of deployed files (for example `_SYS_DI` `LIST_DEPLOYED`) and compare it with the new build.
  - Stop if anything other than the attempt index would be undeployed.

### design-1-4: dropping the index removes the double-post guard while an old app may still be running
- **Citation:** lines 14 and 22 ("No row is lost").
- **Problem:**
  - The unique index on `ReferenceDocument` was the guard against double posting (`docs/data-lineage-audit.md:18`).
  - In an MTA deployment, the `hdb` module usually runs before the app modules are updated. If the deployment fails partway, or uses blue-green, the **old** app keeps posting Goods Receipts with no unique guard. That could create duplicate 101 postings in SAP.
- **Fix:** before deploying, confirm per environment that no old version that posts Goods Receipts is running. Otherwise, update the app first, or keep the index until steps 1–3 are done.

### design-1-5 / Stage 5 B1: nothing mechanically stops an unrelated deployment from dropping the index
- **Citation:** line 22: "Consequence to approve before any deployment of this branch".
- **Problem:** The approval is enforced only by prose. `npm run build:mta` (`package.json:34`) plus `cf deploy` of any later work on this branch, including the authorization fixes, drops the index before the inventory and export have run.
- **Fix:** add a pre-deploy check or a release-checklist item, or keep back the index removal (option c).

### design-1-6: the `@sap/hdi-deploy` version floats, and the generated file isn't there
- **Citation:** lines 19–20.
- **Problem:**
  - "5.7.0" is cited, but the template pins `^5` (`template/package.json:5`), and the package isn't installed.
  - `gen/db/undeploy.json` does not exist right now.
- **Fix:**
  - Say that the version floats, or pin it.
  - Cite the template path that was actually checked.
  - Note that adding a project `undeploy.json` changes the generated list.

### design-1-7 / structural-1-3: no Problem Statement or Goals / Non-Goals
- **Citation:** lines 3–5.
- **Problem:** The scope says what objects are covered but not **why** a cleanup is needed: audit duty, storage, tidiness, or the risk of open attempts being misread. A reader can't judge whether an irreversible drop is worth it (line 64). The non-goals appear only in §4. Stage 5 raised the same point (A4).

### design-1-8 / structural-1-2: no Risks & Mitigations section
- **Citation:** lines 1–37.
- **Problem:** The risks are scattered (line 22, lines 32–36, §4–5) and none is paired with its mitigation. The export in step 3, which protects against the biggest risk, appears only in the steps.

### style-1-1: "Verified" claims more than was checked
- **Citation:** line 9: "Verified by compiling the model before the removal (`301434dd`) and after it (`npx cds compile db --to hana`)".
- **Problem:** Compiling the model can't show what the deployer will do. Line 22 itself says "Not verified by an actual deployment". The two brackets also aren't parallel (a commit in one, a command in the other).
- **Rewrite:** "The first three columns come from `npx cds compile db --to hana` at `301434dd` and after `08a5f958`. The last column is worked out from the deployer configuration; no deployment was run to confirm it."

### style-1-2: lines 13, 14 and 22 are unconditional, but line 36 says each container's state is unknown
- **Citation:** line 22: "the first deployment removes the unique index of the attempt table automatically".
- **Rewrite:** "In each container that still has the index, the first deployment of this branch drops it". Add "(where present)" to the table.

## 🟢 Nits

| Id | Citation | Issue |
| --- | --- | --- |
| design-1-9 | line 14 | The index definition can't be reproduced: quote `@assert.unique`, or give the "before" compile command. |
| design-1-10 | line 24 | "not affected" covers only the 7 admin tables. The container also holds authorization and PM tables. `mta.yaml:110`, `rollback-and-reconciliation.md:16,149` and `data-lineage-audit.md:18` also describe the container's contents in an out-of-date way. |
| structural-1-4 | §1 | The standard's "Proposed Architecture" heading is missing, but §1 does that job. |
| structural-1-5 | lines 3, 5 | Date, Status and Scope are written as prose. A metadata list would be easier to scan. |
| structural-1-6 | line 22 | The main approval gate is a bold lead-in; make it an H3 or put it under Risks. |
| structural-1-7 | lines 11–14, 28–34 | The index has no physical name, and "n/a" and "UNKNOWN" are mixed. |
| structural-1-8 | line 49 (context) | "step 1 of the table above" should be "row 2 of the table in §1" (same as Stage 6 C2). |
| structural-1-9 | lines 5, 9, 18–20 | Commits, branch and README are not linked. `gen/db/*` needs `cds build` before anyone can check it. |
| style-1-3 | line 3 | "not done" is said twice. |
| style-1-4 | line 5 | "in each database" → "in each database listed in section 2". |
| style-1-5 | line 24 | No source is given for "not affected". |
| style-1-6 | line 30 | "old column set" → "column set from before `08a5f958`". |
| style-1-7 | line 31 | The "Test" row label can be confused with "HANA, test space". |
| style-1-8 | lines 32–34 | A reason for UNKNOWN is given only for the dev row. |

## Not checked by the reviewers
- Git history: the old `.cds` at `301434dd`, the `08a5f958` commit, and whether Goods Receipt was ever used on `<self-hosted-app-dir>`.
- The binary `db.sqlite`.
- How `@sap/hdi-deploy` actually behaves.

## New since earlier stages
- **design-1-2:** the live `<self-hosted-app-dir>` SQLite database is missing from the inventory.
- **design-1-3:** other deleted files may also be undeployed silently.
- **design-1-4:** if an old app keeps running, dropping the index means it posts Goods Receipts without the double-post guard.
