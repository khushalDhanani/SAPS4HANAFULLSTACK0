# SAPSERVER: checklist for the next update

Prepared 2026-12-15 from the files in this repository only; **the server was not contacted**. It adds what is special about
this update to the general steps in [`docker.md`](docker.md), "Updating the stack on the server" (called "runbook" here).
Every step on the server needs the owner's go. Steps marked READ change nothing.

| | Last recorded state (2026-12-09, `WORKSTATUS.md`) | This update |
| --- | --- | --- |
| Running code | `86906388` (checkout `44d76f83`) | the pushed `v1-RoleRightFix` commit whose CI run is green |
| Size | | over 120 commits; fast-forward from the checkout |
| Mode | `NODE_ENV=development` in `.env` | always `NODE_ENV=production`, `CDS_ENV=selfhosted` (ADR-0005); `.env` cannot change it |
| New tables | | `TransactionAttempt`, `SupplierDrawing`, `SupplierDrawingAudit`: created at start, existing tables are not changed |

**This checklist is for the SQLite version (`v1-RoleRightFix`).** To deploy a version that contains the PostgreSQL change, use
sections 1 to 3 and 5 here, and replace sections 4 and 6 with [`postgresql.md`](postgresql.md), "Moving an existing server from SQLite".

## 1. Before the day

- [ ] CI is green on the exact commit to deploy. Write the commit here: `________`
- [ ] Choose a quiet time: the restart signs everybody out and the image build takes a while.
- [ ] **Backups:** the new `backup.sh` encrypts with `age` and **stops with an error** until `age` is installed and
      `/opt/sap/backup-recipients.txt` holds the public key. Set both up first (`docker.md`, "Backups and restore drill"). The private key stays off the server.
- [ ] Warn users about the changes in section 5.

## 2. READ checks on the server

```sh
cd /opt/sap
git status --short && git log --oneline -1            # no local changes; which commit is checked out
docker compose -f docker-compose.yml --profile tls ps # backend and proxy healthy
df -h /opt/sap                                        # room for a new image and the backups
grep -cE '^ENABLE_DEV_TOKEN_ISSUER=true' .env         # expected after clean-up: 0
grep -cE '^S4_RFC_POOL_ENABLED=true' .env             # expected: 0, see section 3
grep -cE '^S4_DESTINATION_URL=https://' .env          # expected: 1
grep -E '^(APP_USER_ROLE_SOURCE|CAP_SCOPE_ROW_MODE)=' .env  # expected: nothing, or database / enforce
# Old Goods Receipt table (docs/decisions/goods-receipt-database-cleanup-plan.md, environment 2):
sqlite3 "file:data/db.sqlite?mode=ro" "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%GoodsReceipt%'"
```

- No output from the last command closes that item. If it prints a table, continue with step 1 of the cleanup plan (it only reads).
- If `git status` shows changes or another commit than expected, stop and compare first.

## 3. Settings in `.env`

- [ ] Run the name comparison from runbook step 2 and review every name it prints.
- [ ] Keep `S4_RFC_POOL_ENABLED` off. The pool makes sign-in faster, but idle connections have not been tested over hours.
- [ ] `APP_USER_ROLE_SOURCE` and `CAP_SCOPE_ROW_MODE`: leave both unset. With any value other than `database` and `enforce` the server refuses to start.
- [ ] Leave `QUAR_LABEL_SAP_PDF_ENABLED` and `CSP_ENFORCE` unset (off) for this update.

## 4. Update

- [ ] Keep the running image for going back:
      `docker tag saps4hana-fullstack:latest saps4hana-fullstack:before-update`
- [ ] Back up with the backend stopped. The database is already in `data/`, so **skip runbook step 4** and copy from there:

```sh
docker compose -f docker-compose.yml stop backend
ls data/                                              # no db.sqlite-wal after a clean stop; if there is one, copy it too
cp -p data/db.sqlite backups/db-before-update-2.sqlite && cp -p .env backups/env-before-update-2
chmod 600 backups/db-before-update-2.sqlite backups/env-before-update-2
sqlite3 "file:backups/db-before-update-2.sqlite?mode=ro" "PRAGMA integrity_check"   # must print: ok
```

- [ ] `git pull --ff-only`, then check that `git log --oneline -1` shows the commit from section 1.
- [ ] Build, start and recreate the proxy: runbook step 5. The Caddyfile changed, so the proxy recreate is required.
- [ ] Check: runbook step 6. The backend log must also show `Added missing tables:` with the three tables above.

## 5. Check with real users

- [ ] Users whose role has no plant or warehouse limit are now refused instead of seeing all plants. On the local copy of 2026-12-15 these were 4 holders of SAP role `ZPP_PMREQ` (maintenance) and 3 of `Z_WM_STOCK_ENGG` (pages they had only through Viewer). Fix the org levels of both roles in SAP first, then run the sync.
- [ ] A normal user signs in with the SAP user and password. The local development login no longer exists.
- [ ] A user limited to one plant sees only that plant's rows, and is refused when releasing an order of another plant.
- [ ] A user who lost apps has the right SAP roles: `SAP_REQUIRE_S_SERVICE_FOR_SYNC=enforce` removes app roles when the SAP role lacks the Gateway services.
- [ ] Create Sales Inquiry is hidden on purpose.
- [ ] Open one label, one purchase order and one maintenance order (display only).
- [ ] The next morning: new `db-*.sqlite.age` and `config-*.tgz.age` files are in `backups/`.

Creating or completing documents to test is a real change in SAP and needs its own go.

## 6. Going back

1. `docker compose -f docker-compose.yml stop backend`
2. `git checkout 44d76f83` (or the commit noted in section 2) and restore `.env` from `backups/env-before-update-2`.
3. `docker tag saps4hana-fullstack:before-update saps4hana-fullstack:latest`
4. `docker compose -f docker-compose.yml --profile tls up -d --no-build --force-recreate`

Keep `data/db.sqlite`: the old version ignores the three new tables. Restore the backup only if the database is damaged,
because that loses everything written since the update. Going back has never been rehearsed on the server.
