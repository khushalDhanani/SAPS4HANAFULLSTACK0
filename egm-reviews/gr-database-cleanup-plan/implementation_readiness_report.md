# Stage 9 — Implementation Readiness Test

**Document:** `docs/decisions/goods-receipt-database-cleanup-plan.md`
**Range reviewed:** lines 38–64 (section 3 "Steps…", section 4, rollback), with lines 1–37 as context
**Round:** 1
**Reviewers:** egm-implementation-readiness, egm-codebase-details (both against `implementation-readiness-standard`), egm-style. Two of them stopped on a usage limit and were resumed once; both then finished.

## Verdict: not ready

Someone new to the project could not run steps 1–6 safely without guessing. The gaps are not about wording. Two of them could lose data: open rows dropped without being resolved, and a rollback that does nothing.

## Facts checked by the main session (read-only git and file reads)

| Claim | Result |
|---|---|
| `301434dd` and `08a5f958` exist; `08a5f958` is an ancestor of `HEAD` | CONFIRMED (`git cat-file`, `git merge-base --is-ancestor`) |
| `08a5f958` removed the entity, store and recheck timer; no database object was dropped | CONFIRMED (commit message) |
| At `301434dd`, `db/schema.cds:22` has `using from './wm/goods-receipt-attempt';` | CONFIRMED (`git show 301434dd:db/schema.cds`) |
| `OPEN_STATUSES = ['sending','unconfirmed','queued']` | CONFIRMED (`docs/archive/goods-receipt-decommissioned-2026-11-21/posting-attempt-lifecycle.md:91`) |
| `db/undeploy.json` does not exist yet | CONFIRMED |
| cds-dk merges `db/undeploy.json` into `gen/db/undeploy.json` | INFERRED (codebase reviewer cites `node_modules/@sap/cds-dk/lib/build/plugins/hana/index.js:496-520`; not re-read here) |
| `--undeploy` option of `@sap/hdi-deploy` | Not verified (package not installed) |
| Whether any `queued` row was ever written for movement 101 | UNKNOWN |

## 🔴 Blockers

**B1. The "open" filter misses `queued`, and also NULL (lines 30, 45, 47).** Agreed by both the readiness and codebase reviewers.
- The archived contract lists `queued` as open (lifecycle.md:91). `Status` is nullable.
- Under the current filter, such rows skip step 2 and are destroyed in step 5.
- Fix: define open as `STATUS IS NULL OR STATUS NOT IN ('posted','rejected','not_posted','delivery_created')`. Stop the run if any status falls outside the seven documented values. Also say what to do with `delivery_created` rows: they are final, but may still need VL02N follow-up.

**B2. The rollback forgets the `using` line (line 64).**
- Restoring only `db/wm/goods-receipt-attempt.cds` leaves the entity out of the model. The deploy then recreates nothing, and nothing reports it.
- Fix: restore the file **and** line 22 of `db/schema.cds` from `301434dd`. Check `npx cds compile db --to hana` for the table before deploying.
- After the drop, write down a real restore-from-export procedure (target table, import command, who runs it), or state plainly that none exists.

**B3. Step 5 leaves the drop method to the operator (lines 50–53).**
- This breaks the zero-decision rule, and neither option comes with commands.
- Recommended: the `db/undeploy.json` route, which cds-dk merges (INFERRED, see above). Give:
  - the exact JSON entry;
  - `npx cds build --production`;
  - a check that `gen/db/undeploy.json` contains the entry;
  - the build/deploy command for each environment;
  - the follow-up commit that removes the entry again.
- Drop the `--undeploy` option, or mark it Not verified.

**B4. Index drop not tied to the deploy schedule (lines 22, 49).**
- Any ordinary deploy of this branch drops the index before steps 1–4 have run in that environment.
- Fix: add an explicit gate: "do not deploy this branch to environment X until step 4 is approved there".
- Fix the reference "step 1 of the table above", which should point to section 1, `.hdbindex` row.

**B5. No way to connect, per environment (lines 40–46).**
- Missing for each environment:
  - the CF org and space;
  - the `saps4hana-db` service key or binding;
  - the HDI runtime user (needed for `CURRENT_SCHEMA` to resolve).
- SQLite environments are not covered at all. The steps use HANA's `TABLES` view, but local `db.sqlite` and the <SELF_HOSTED_SERVER> file under `<self-hosted-app-dir>/data` are SQLite (`WORKSTATUS.md:28`).
- Fix: add SQLite variants of steps 1, 3, 5 and 6, using `sqlite_master`, a backup and an explicit `DROP TABLE`. List <SELF_HOSTED_SERVER> as its own environment, and write "lowest first" out as an ordered list.

## 🟡 Major

- **M1. Approvals: no role named, nowhere recorded (lines 38, 42, 47, 50).**
  - The heading says every step needs approval, but step 1 says it does not, and steps 2, 3 and 6 say nothing.
  - Fix: open each step with its gate and approver, and say where approvals are recorded.
- **M2. "Stop at the first surprise" is undefined (line 40).**
  - Fix: list the expected results: table exists or not, column set, row count stable from step 1 to step 3, status values within the known set.
  - Say who to tell, and whether stopping halts only this environment or the remaining ones too.
- **M3. Step 1's open-attempt query is prose, not SQL (line 45).**
  - Fix: write the full `SELECT`, including `ID`, `MATERIALDOCUMENT`, `MATERIALDOCYEAR` and `DELIVERYNUMBER`.
  - Check `TABLE_COLUMNS` first, because older containers may have the old column set.
- **M4. Step 2 gives no way to look up the receipt in SAP and no outcomes (line 47).**
  - Fix: name the lookup (MB51 / `MATDOC` by delivery and item). Name the matching rule: baseline, posting user and quantity (lifecycle.md:173).
  - Give the recorded outcomes: already posted (document/year), to be posted manually, or not needed.
- **M5. Step 3 export leaves the choices open (line 48).**
  - Fix:
    - CSV with an explicit column list, ordered by `ID`;
    - one tool;
    - SHA-256;
    - a named storage location and owner;
    - merge in the document numbers found in step 2;
    - check that the row count matches step 1 before step 5.
- **M6. Step 6 checks too little (lines 54, 59).**
  - `/health/ready` reads only `UserLockMonitor`, cached for 15 s (`srv/common/health.js:30-37,133,150`).
  - The container also holds `saps4hana.pm.NotificationAudit` and 15 `saps4hana.authorization.*` tables (`db/schema.cds:28-31`). Line 59 understates what deleting the container would lose.
  - Fix: a `TABLES` query with the expected table list and row counts before and after, a check that the index is gone, and the app-start command.
- **M7. No step 0 (precondition).**
  - Fix: confirm that the app deployed in the space already contains `08a5f958`. Otherwise an old instance may still write to and lease the table during the export and drop.

## 🟢 Nits (style)

- Line 40: "surprise" is subjective (covered by M2).
- Line 46: move the "statements have not been run against HANA" caveat to the top of step 1, and cite lifecycle.md:109-136 for the column names.
- Line 47: write "material documents with movement type 101", not "101 documents".
- Line 50: "to be chosen then" goes away once B3 is fixed.
- Line 53: move the no-SQL-`DROP TABLE`-in-HDI warning to section 4 and give the reason. Add `TRUNCATE` to it.
- Line 45: "`RESERVATIONNO` (holds the delivery number)".
- Lines 43, 51: use `SYS.TABLES`, and say the `src/gen/...` path is relative to `gen/db`.
- Line 64: write the rollback in active voice.

## Not checked

- `@sap/hdi-deploy` behaviour (not installed).
- Contents of `gen/db/` (not built).
- Whether the <SELF_HOSTED_SERVER> SQLite file contains the table.
- Whether `queued` was ever written for movement 101.

## Summary

The decision (drop the table, accept the index drop) still stands from Stage 8. The steps are what is not ready. Fix B1–B5 before anyone runs step 1 in any environment.
