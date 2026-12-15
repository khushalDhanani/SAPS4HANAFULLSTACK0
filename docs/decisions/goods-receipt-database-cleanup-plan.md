# Goods Receipt — database cleanup plan

Date: 2026-11-21, revised 2026-12-11 and 2026-12-15. Status: **PLAN ONLY. Nothing in this document has been executed.**
Approver for every step marked "approval": the repository owner. Record each approval and each result in `WORKSTATUS.md`.

**Background.** Until 2026-11-21 the app guarded movement-101 goods receipts against double posting with the table of
entity `saps4hana.wm.GoodsReceiptPostingAttempt`. The Goods Receipt feature was removed; the entity left the CAP model
in commit `08a5f958` (contained in `v1-RoleRightFix`, `main` and `development`). No code reads or writes the table any more
(`test/integration/goodsReceiptDecommissioned.test.js`).

**Decision (repository owner, 2026-12-11): keep the table, accept the index drop.** Export any rows for audit. The
table is not dropped by this plan; dropping it later is a separate, approved change (section 5).

**Scope since ADR-0005 (2026-12-11).** Self-hosted Docker with SQLite is the production target and BTP is frozen
([ADR-0005](ADR-0005-self-hosted-production-btp-frozen.md)). What is left to do is the SQLite check of environment 2. Section 1 and
the HANA steps apply only if an old BTP deployment turns out to exist, or if BTP is ever used again.

## 1. What the next HANA deployment would do (BTP, frozen)

Verified by compiling the model before the removal (`301434dd`) and after it (`npx cds compile db --to hana`); not
verified by a real deployment.

| Design-time file (before) | Database object | What the next HDI deployment does |
| --- | --- | --- |
| `saps4hana.wm.GoodsReceiptPostingAttempt.hdbtable` | Column table `SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT` | **Nothing.** The table and its rows stay. |
| `saps4hana.wm.GoodsReceiptPostingAttempt.referenceDocument.hdbindex` | Unique index on `ReferenceDocument` | **Drops the index.** |

Why: the deployer runs without `--auto-undeploy` and no `HDI_DEPLOY_OPTIONS` is set (`mta.yaml`,
`mta/extensions/*/*.mtaext`). With no project `db/undeploy.json`, `cds build` writes the default `gen/db/undeploy.json`,
whose `src/gen/**/*.hdbindex` entry matches the index file; nothing matches the table file. `@sap/hdi-deploy` `^5`
(README read at 5.7.0, "Delta Deployment and Undeploy Allowlist").

The index drop is **accepted**: it loses no rows and protects nothing, because no code writes to the table.
Gate: before the first HANA deployment of this branch to a space, confirm that no app built before `08a5f958` is
running there (step 0).

SQLite databases (local development, the self-hosted Docker stack) are never migrated by HDI; nothing changes there.

## 2. Environments, lowest first

| # | Environment | Database | Known state |
| --- | --- | --- | --- |
| 1 | Local development | `db.sqlite` (project root) | Table present, 0 rows (copy read 2026-11-21) |
| 2 | Self-hosted Docker (`/opt/sap`), **production target** | `data/db.sqlite` (SQLite; stack first set up 2026-11-23) | **UNKNOWN**: table exists only if the file was first created from an older branch |
| 3 | BTP dev space (frozen) | HANA HDI `saps4hana-db` | **UNKNOWN**: no record that `cf deploy` was ever run |
| 4 | BTP test space (frozen) | HANA HDI | **UNKNOWN** |
| 5 | BTP prod space (frozen) | HANA HDI | **UNKNOWN** |

Stop rule: if any check below gives a result other than the expected one, stop in that environment, record the
result in `WORKSTATUS.md`, tell the approver, and do not continue to the next environment until the approver decides.

## 3. Steps per environment

**Step 0 — precondition (no approval).** HANA: is the app deployed in this space at all (`cf apps`)? If not, the row is
closed. If it is, confirm its build contains `08a5f958`; an older build may still write to the table.

**Step 1 — read-only inventory (approval: database access).** Statements are not yet run against HANA; column names
are the upper-case CDS element names (archived `posting-attempt-lifecycle.md`, section 4).
- HANA: connect with the `saps4hana-db` service key of that space (HDI runtime user, so `CURRENT_SCHEMA` is the container).
  - `SELECT TABLE_NAME FROM SYS.TABLES WHERE SCHEMA_NAME = CURRENT_SCHEMA AND TABLE_NAME = 'SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT'`
  - `SELECT COLUMN_NAME FROM SYS.TABLE_COLUMNS WHERE SCHEMA_NAME = CURRENT_SCHEMA AND TABLE_NAME = 'SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT'` (older containers may have an older column set)
  - `SELECT STATUS, COUNT(*) FROM SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT GROUP BY STATUS`
- SQLite: `test -s data/db.sqlite && sqlite3 "file:data/db.sqlite?mode=ro" "SELECT Status, COUNT(*) FROM saps4hana_wm_GoodsReceiptPostingAttempt GROUP BY Status"`
  (run in `/opt/sap`). "no such table" closes the row. No output at all does not: the file is missing or empty, or the
  table has no rows; check which with `ls -l data/`. Without `mode=ro`, `sqlite3` creates a missing file and then reports "no such table".
- **Open rows:** `STATUS IS NULL OR STATUS NOT IN ('posted', 'rejected', 'not_posted', 'delivery_created')`. That covers
  the documented open statuses `sending`, `unconfirmed` and `queued` (lifecycle `OPEN_STATUSES`) and rows without a status.
  List them with `ID, STATUS, REFERENCEDOCUMENT, RESERVATIONNO (delivery number), RESERVATIONITEM, ISSUEQTY, MATERIALDOCUMENT, MATERIALDOCYEAR, DELIVERYNUMBER, CREATEDAT, LASTERROR`.
- Expected: the table is absent, or every status is one of the seven documented values. Any other value: stop.

**Step 2 — resolve open rows against SAP (approval; READ-ONLY in SAP).** For each open row, read SAP's material
documents with movement type 101 for its delivery and item (MATDOC; field names Not verified). Count a document as the
row's only if it is outside the row's `BASELINEDOCS`, was posted by an app logon user, and carries the row's quantity
(archived lifecycle, section 5). Record one outcome per row: *posted* (document / year), *to be posted manually*, or
*not needed*; the approver decides the last two. `delivery_created` rows are final but may still need VL02N follow-up in SAP.

**Step 3 — export (approval).** `SELECT *` ordered by `ID`, as CSV, with the step 2 outcomes added. Record the row
count (must equal step 1) and the SHA-256 checksum, and store the file where the repository owner keeps audit
evidence, never in Git.

**Step 4 — deploy (approval per space).** Deploy as usual; the index drop is accepted (section 1). Afterwards read the
HDI deploy log: the only undeployed file of this entity must be the `.hdbindex`. Check `/health/ready` answers 200.

## 4. What must not happen

- No `--auto-undeploy`: it would schedule every deleted file, not only this index.
- No deletion or re-creation of the HDI container `saps4hana-db`: it holds the authorization store, the PM notification
  audit and admin monitoring ([ADR-0002](ADR-0002-application-data-classes.md)); losing it locks every user out.
- No SQL `DROP TABLE` or `TRUNCATE` inside an HDI container: HDI owns its objects and would not know they are gone.
- No change to SAP material documents.

## 5. Dropping the table later, and rollback

Dropping the table is not part of this plan. If wanted later, it needs its own approved change after every environment
in section 2 is inventoried and exported: an entry `src/gen/saps4hana.wm.GoodsReceiptPostingAttempt.hdbtable` in a
project `db/undeploy.json` (path relative to `gen/db`). After a drop, the rows exist only in the step 3 export.

Rollback of the model, should the entity ever be needed again: restore `db/wm/goods-receipt-attempt.cds` **and** the
line `using from './wm/goods-receipt-attempt';` in `db/schema.cds` from commit `301434dd`, then check that
`npx cds compile db --to hana` lists the table before deploying. The decommission test
(`goodsReceiptDecommissioned.test.js`) would then fail and must be changed in the same commit.
