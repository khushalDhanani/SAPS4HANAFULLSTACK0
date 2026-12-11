# Stage 6: Comprehension Test

Target: `docs/decisions/goods-receipt-database-cleanup-plan.md`
FeatureRange: lines 1..37. DetailedRange: lines 38..64.
Date: 2026-12-10
Reviewer: `egm-comprehension`, run directly in a fresh context, with no document standard and no context files. It read only the target.

## What this proposes

The document is a plan only, and each step needs its own approval. It covers cleaning up the database objects left behind after the `GoodsReceiptPostingAttempt` entity was removed from the CAP model. The plan runs once per environment, lowest environment first:

1. Run read-only queries to see whether the table exists and to count its rows by status.
2. Check each "open" attempt against SAP to see whether a receipt was actually posted.
3. Export all rows as audit evidence, with a row count and checksum.
4. Approve the automatic index drop.
5. Only with written approval for that named environment, drop the table through HDI. Either list the table file in an undeploy list for one deployment, or use the deployer's `--undeploy` option. Plain SQL `DROP TABLE` is not used.
6. Confirm the table is gone and the application is healthy.

The document forbids `--auto-undeploy`, deleting the HDI container, and any change to SAP material documents. Rollback means restoring the `.cds` file from `301434dd`. After the drop, the export is the only copy of the data.

## How the existing system works, per this document

The database is deployed by the HDI deployer. It runs without `--auto-undeploy`, so a deleted design-time file is undeployed only if it matches a pattern in the generated `gen/db/undeploy.json`. That file covers `*.hdbindex` but not ordinary `.hdbtable` files.

So the next deployment of this branch will silently drop the attempt table's unique index on `ReferenceDocument`, and leave the table and its rows in place.

The local SQLite database has the table, with 0 rows. Whether the table and its rows exist in the HANA dev, test and prod containers is unknown, and so is which version was last deployed there. The same HDI container also holds seven admin monitoring tables (user-lock and password-expiry state), which must survive.

## Findings

### C1. 🟡 Major: the document never says what the removed entity was for
- **Citation:** the Scope line, "the removed entity `saps4hana.wm.GoodsReceiptPostingAttempt`"; the §2 header "Open attempts (`sending`, `unconfirmed`)".
- **Problem:**
  - The reader isn't told what a "posting attempt" recorded, or why it was removed.
  - `sending` and `unconfirmed` are not defined.
  - Without that background, the reader can't judge what step 2 is protecting against.

### C2. 🟡 Major: step 4 points to something that doesn't exist, and its timing is unclear
- **Citation:** §3 step 4: "Approve the index drop that step 1 of the table above describes".
- **Problem:**
  - The §1 table has no "step 1".
  - §1 says *any* deployment of the branch drops the index, so the approval gates every deployment. Placing it as step 4, after the inventory and export, suggests it can wait.
  - The reader can't tell whether deployments of the branch are frozen until steps 1–3 are done. Stage 5 raised the same issue in B1.

### C3. 🟡 Major: "adjusted undeploy list" isn't connected to the generated file
- **Citation:** step 4, "deploy with an adjusted undeploy list instead"; step 5, "a project `db/undeploy.json`"; §1, `gen/db/undeploy.json`.
- **Problem:** It doesn't say how a project file relates to the generated one: does it replace it, get merged into it, or get ignored? "Adjusted" isn't defined, so the alternative can't be carried out. Stage 5 (A2) showed that it can't work at all.

### C4. 🟡 Major: nobody is named as an approver
- **Citation:** title "(requires explicit approval)"; step 2, "the business owner decides"; step 5, "explicit written approval naming the environment".
- **Problem:** The document doesn't say who approves, who the business owner is, or where written approval is recorded.

### C5. 🟡 Major: step 3 asks for data that step 1 doesn't produce
- **Citation:** step 3: "Export all rows … with the SAP material document number and year".
- **Problem:** The columns in step 1 have no document number or year. It is unclear whether they come from the SAP lookup in step 2, and whether they apply only to open rows.

### C6. 🟡 Major: the rollback section is incomplete
- **Citation:** §5.
- **Problem:**
  - It doesn't cover reversing the index drop.
  - It doesn't say how to re-import the export.
  - `db/wm/goods-receipt-attempt.cds` appears only here, with no link to the entity named in Scope.

### C7. 🟢 Nit: "101 documents" isn't explained
- **Citation:** step 2.
- **Problem:** 101 is presumably the goods-receipt movement type. Also, `RESERVATIONNO` is labelled "(delivery)" without explanation.

### C8. 🟢 Nit: which branch?
- **Citation:** Scope ("`feature01`") against §1 ("this branch").

### C9. 🟢 Nit: "old column set" isn't defined
- **Citation:** §2, the local `db.sqlite` row.

### C10. 🟢 Nit: "lowest first" and "stop at the first surprise" are vague
- **Citation:** §3 intro.
- **Problem:** The order of environments, and what counts as a surprise, are not stated.

### C11. 🟢 Nit: it doesn't say which access step 1 needs
- **Citation:** step 1, "needs database access".
- **Problem:** It doesn't name the HDI user or role. §2 says no one has access from the development machine.

### C12. 🟢 Nit: why the admin tables matter is only explained later
- **Citation:** §1, "not affected".
- **Problem:** The reason appears only in §4.

## Verdict
The document mostly explains itself, and §1 clearly explains why the deployer drops the index but keeps the table. The gaps are:
- background on the entity;
- step 4's broken reference and its timing;
- an undeploy alternative that can't be carried out;
- no named approvers.

**Not checked:** this reviewer read only the target, so none of its factual claims were verified. Stage 5 verified the deployer claims.
