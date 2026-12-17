Status: closed with open items / accepted risks (consolidated open-items tracker: [EGM_OPEN_FINDINGS_2026-12-15.md](EGM_OPEN_FINDINGS_2026-12-15.md))

# Goldfish Annotated Review Report

**Mode:** `/egm:egm-resolve` "Fix All", run 2026-12-11 after the review of 7 docs. "Fix All" was taken as **auto accept**:
every PROPOSE FIX is applied; CONTEST, ESCALATE and DECLINE items are not (except where clarifying doc edits are noted).

**Targets (full file each):**
1. [`docs/abap/zmm_af_017_4x6-spec.md`](../docs/abap/zmm_af_017_4x6-spec.md), findings in `egm-reviews/zmm_af_017_4x6-spec/`
2. [`docs/architecture/ARCHITECTURE.md`](../docs/architecture/ARCHITECTURE.md), findings in `egm-reviews/ARCHITECTURE/`
3. [`docs/decisions/ADR-0001-s4-centric-integration-facade.md`](../docs/decisions/ADR-0001-s4-centric-integration-facade.md), findings in `egm-reviews/ADR-0001/`
4. [`docs/decisions/goods-receipt-database-cleanup-plan.md`](../docs/decisions/goods-receipt-database-cleanup-plan.md), findings in `egm-reviews/gr-database-cleanup-plan/`

Docs 5–7 were archived in commit `7b819812` and their internal references were updated in commit `4fdb3080`:
5. [`docs/archive/zquar-4x6-design.md`](../docs/archive/zquar-4x6-design.md), findings in `egm-reviews/zquar-4x6-design/`
6. [`docs/archive/sap-inquiry-service-extension-spec.md`](../docs/archive/sap-inquiry-service-extension-spec.md), findings in `egm-reviews/sap-inquiry-service-extension-spec/`
7. [`docs/archive/zquaran-fiori-implementation-plan.md`](../docs/archive/zquaran-fiori-implementation-plan.md), findings in `egm-reviews/zquaran-fiori-implementation-plan/`

Code defects reported for docs 5–7, status on 2026-12-15 (the stage reports keep their original text):

| Source ID | Finding | Severity | Status | Owner | Fixing Commit / Note |
| --- | --- | --- | --- | --- | --- |
| `D2` | Commit timeout loses the document number (inquiry, customer return, PM notification) | Blocker | fixed | Repository owner | `cf74aabc` |
| `P1`, `P2` | First item's delivery used for every item; MCH1 read by batch number only | Blocker | fixed | Repository owner | `1cfec3c4` |
| `D-R2` | SAP label PDF reachable before its render is proven | Blocker | fixed | Repository owner | `680715ef` (off by default) |
| `P3`, `D-R3` | MKPF/QALS read errors hidden | Major | fixed | Repository owner | Fixed 2026-12-15 (`b5e88c46`, warning on the screen) |
| `M5` | No CAP-level test of the label service | Major | fixed | Repository owner | Fixed 2026-12-15 (`test/integration/quarantineLabelService.test.js`) |
| `Z2` | `AUSP-DATE_FROM` may not be the real date | Major | declined (not a defect) | Repository owner | Checked in SAP 2026-12-15 (single batch check) |
| `P4`, `D-Y2` | "INW. No" and "Prepared by" differ from the recorded decision | Major | fixed | Repository owner | Resolved 2026-12-15: user keeps SAP values, decision updated |
| `D1` | Inquiry screen defaults to ZIN, which the app cannot create | Major | fixed | Repository owner | `25c903ee`, `b7d5d003` (2026-12-15): ZIN creation not needed; no default type, button hidden |
| `D-B2`, `D-Y2` | `LTAP` fallback lacks `LGNUM`/plant filter and ignores the year | **High (Security)** | **fixed (scope); accepted risk (year parity)** | Repository owner | `QuarantineLabelDataReader.js` filters `LTAP` by `MSEG.LGNUM` and `authorizedPlants` (`LTAP.WERKS`, + `LTAP_ROWS_FILTERED` warning); owner decided to leave `MSEG` restricted to the year (`zquar-4x6-same-label.md`) |

**Docs 5–7 Stage 8 Dispositions (reconciliation):**
- `P5` (`zquar-4x6-design` Stage 8: `MARA` read only feeds a 404) and `D-Y1`, `D-Y3`–`D-Y6` (`zquaran-fiori-implementation-plan` Stage 8: N+1 RFC calls, batch cap, route A 4x6, double render, 4x memory copies): **accepted risk / archived** with Docs 5 and 7 (`7b819812`); `D-Y1`–`D-Y6` remain applicable only if high-volume batch label generation is expanded.
- `D1` (`TVAP`/`TVUVF` ZIN item category) and `Z1` (`SalesInquiryValidator.js` notice, `sap-inquiry-service-extension-spec` Stage 8): **superseded** by `25c903ee` / `b7d5d003` (Create Sales Inquiry hidden).
- `F7` (`gr-database-cleanup-plan` Stage 8: ignore old root `db.sqlite`): **accepted risk** (documented in `docs/deployment/sapserver-update-checklist.md`).
- Sibling-doc edits requested in Stage 8 (`docs/zquaran-pdf-wrapper.md`, `docs/e2e-coverage-matrix.md`, `docs/label/zquar-4x6-same-label.md`): applied in `4fdb3080`.


**Method.** Each doc's Stage 8 report triaged every Stage 5–7 finding into "essential" and "over-engineering". That
triage is the FindingsList used here; each Stage 8 item below names the earlier ids it covers. Stage 9 items are listed
where Stage 9 ran (doc 4).

**User decisions taken before applying (2026-12-11):**
- 4 x 6 label: **browser label only**; shelve the SAP form-copy spec.
- App database: **keep it permanently**; record that in ADR-0002 and supersede the removal plan.
- GR table: **keep it**, export rows, accept the index drop.
- Approver of the GR cleanup steps: **the repository owner**.

## Counts

| | Accepted fixes | Contested | Escalated | Declined |
| --- | --- | --- | --- | --- |
| Doc 1 | 1 | 0 | 0 | 8 |
| Doc 2 | 11 | 1 (+1 accepted risk) | 0 | 4 |
| Doc 3 | 6 | 0 | 1 (+1 accepted risk, 2 open) | 2 |
| Doc 4 | 15 | 0 | 0 | 3 |
| Docs 5–7 (code defects above) | 8 fixed (incl. `D-B2` scope) | 0 | 0 | 1 (`Z2`) + 1 accepted risk (`LTAP` year parity) |

---

## Doc 1 — `docs/abap/zmm_af_017_4x6-spec.md`

### [Issue 1] [`egm-zoom-out` Z1; A1] - Severity: Blocker
*   **Affected Scope:** [Lines 12-35](../docs/abap/zmm_af_017_4x6-spec.md#L12-L35) (Decisions and limits)
*   **Discrepancy Description:** The SAP form copy and the browser 4 x 6 renderer compete; the spec's decision predates the browser renderer.
*   **Rationale:** Every other fix depends on which path wins.
*   ***AI Suggestion:*** PROPOSE FIX (after the user's decision)
*   ***Justification:*** The user chose "browser only". The spec is shelved, not rewritten.
*   ***Proposed Edit:***
    *   Location: below the H1.
    *   Change: "Shelved 2026-12-11" banner: browser label only, do not build the copy, what stays useful (section 1, the section 3 coordinates `tools/check-label-pdf.py` cites), and the dead settings code to remove separately. One line in `docs/zquaran-pdf-wrapper.md` says `IV_FORM` is not needed. **Applied.**

### [Issues 2-9] [`egm-design`, `egm-structural`, `egm-style`; design-1-1, Z2–Z9] - Severity: Major / Nit
*   **Affected Scope:** whole spec.
*   **Discrepancy Description:** Alternatives (Z2), settings store (Z3), never-cut rule (Z4), Code 128 subset C (Z5), print path (Z6), risks section (Z7), problem statement (Z8), cross-reference and text-conflict fixes (Z9) and the style nits.
*   **Rationale:** They improve a spec for building the SAP copy.
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** The spec is shelved, so none of these changes a build. They become relevant only if the SAP copy is revived.
*   ***Proposed Edit:*** none.

---

## Doc 2 — [`docs/architecture/ARCHITECTURE.md`](../docs/architecture/ARCHITECTURE.md)

Rewritten as Stage 8 prescribed: under 150 lines (126 at 2026-12-11 review; **129 lines** after 2026-12-15 ADR-0005 and `TransactionAttempt` updates), structure and ownership, links instead of copied lists (Z1).

| # | Finding (ids) | Severity | Suggestion | Edit (applied) |
| --- | --- | --- | --- | --- |
| 1 | Z1 remediation must not duplicate other files | Blocker | PROPOSE FIX | Rewrite rule applied; roles, services and routes are links. |
| 2 | Scope is PO only (A1, design-1-3, C2) | Blocker | PROPOSE FIX | §1 lists the areas and links `docs/service-map.md`. |
| 3 | Stored data wrong (A2, design-1-4, C1, C7) | Blocker | PROPOSE FIX | §4: three groups at 2026-12-11 review; updated 2026-12-15 to **four groups** (adding `SAP write attempts` / `TransactionAttempt`), required dependency, fails closed. |
| 4 | "Pure façade" claim and link text (A3, design-1-12, A9) | Major | PROPOSE FIX | §1 sentence on system of record vs CAP ownership; links ADR-0001 and ADR-0002. |
| 5 | RFC and AI provider missing (A4, design-1-7, design-1-10) | Major | PROPOSE FIX | Both in the diagram and in §7 risks. |
| 6 | Identity used for S/4 calls (Z3, design-1-5, C4) | Blocker | PROPOSE FIX | §6.1 three-row table at review; updated 2026-12-15 (ADR-0005) to **four-row table** (2 Self-hosted Docker/local + 2 frozen BTP rows). Checked in `SapRequestContext.js`, `RfcClient.js`, `destination-service.json`. |
| 7 | Role list wrong, "tenant isolation" (A5, design-1-9) | Major | PROPOSE FIX | §6.2: updated 2026-12-15 (ADR-0005) to lead with self-hosted Docker auth (`selfHostedAuth.js`, `APP_USER_ROLE_SOURCE` = `database`) before frozen BTP (`tenant-mode: dedicated`). |
| 8 | Routes: `/auth/*` doesn't exist (A6, design-1-6) | Major | PROPOSE FIX | §6.3 names `/health` (no login) and `/sap/bc/lrep/*` (no CSRF), checked in `xs-app.json` (BTP frozen per ADR-0005). |
| 9 | Dated change note in the table (A8, C15) | Nit | PROPOSE FIX | Removed. |
| 10 | Risks, status line (design-1-2, structural-1-4) | Major | PROPOSE FIX | §7 risks (updated 2026-12-15 to document `srv/common/transactionAttempt.js` for PO create); status / date / owner line. |
| 11 | README makes the same false claim (Z4) | Major | PROPOSE FIX | `README.md` persistence row, diagram node and "Journal entry verification" line corrected (no FI service exists; invoice shows its journal entry). |
| 12 | "Exclusive location" exception (design-1-8, Z8) | Major | **CONTEST** (clarifying edit applied) | The HTTP fallback of the role sync is `readAllUsersAndRolesViaHttp` in `srv/integration/s4hana/admin/SapAuthorizationReader.js:652` (JSDoc `:647`), inside the integration folder; `userRoleSync.js:1299-1313` delegates (`:1302`) and throws (`:1310`, `:1312`). The rule holds; §3 now names the fallback. |
| 13 | PO activation with no answer (B3, Z5) | Major | **ACCEPTED RISK** (reclassified 2026-12-15 from `CONTEST`) | `PurchaseOrderAdapter.activateDraft` wraps the call in `unansweredWrite` (`504 SAP_WRITE_NOT_CONFIRMED`); `createDraft` updated 2026-12-15 to also apply `unansweredWrite`. `TransactionAttempt` (`Idempotency-Key`) guards PO create (`28f8b6df`), though `Idempotency-Key` remains optional with a warning and non-PO create flows do not yet use `TransactionAttempt`. |
| 14 | Circuit breaker, per-destination timeouts, cache rules (B2) | Major | DECLINE (reopen `TtlCache` policy) | `S4HttpClient` timeout enforced (`57fdad8e`); `TtlCache` governance reopened under Doc 3 #10. |
| 15 | One diagram box per module (B4) | Major | DECLINE | Would be a second service map; one OData box links service-map. |
| 16 | Below-overview detail (C3, C9–C11, C13–C14) | Nit | DECLINE | PO-specific labels removed instead. |
| 17 | Remaining style nits | Nit | DECLINE | Only those the rewrite touched were applied. |

---

## Doc 3 — [`docs/decisions/ADR-0001-s4-centric-integration-facade.md`](../docs/decisions/ADR-0001-s4-centric-integration-facade.md)

Stage 8: freeze ADR-0001, write a one-page [`ADR-0002`](../docs/decisions/ADR-0002-application-data-classes.md), fix the other false claims in the same change (Z1, Z2, Z8). Note: BTP/HANA items below reflect the pre-ADR-0005 target; self-hosted Docker + SQLite is now the active production target (`ADR-0005`).

| # | Finding (ids) | Severity | Suggestion | Edit (applied) |
| --- | --- | --- | --- | --- |
| 1 | Freeze instead of rewrite (Z1; A2, design-1-3, A6) | Major | PROPOSE FIX | Status line: "Superseded in part by ADR-0002 (2026-12-11)"; body unchanged. |
| 2 | Real scope of the database, three data classes, exit plan (A1, B1, design-1-1, design-1-2, A5, ARCH Z6) | Blocker | PROPOSE FIX | New `docs/decisions/ADR-0002-application-data-classes.md`; user decision "keep the database". |
| 3 | Fails closed without the database (Z4, design-1-5) | Blocker | PROPOSE FIX | ADR-0002 Consequences, citing `capEnforcer.js` `authorizeCapRequest` (checked: no `db` → 403, lookup error → 403, `AuthService` exempt). |
| 4 | `db/schema.cds` header false ("Pure … Façade", "remains XSUAA/CAP-driven") (Z4, Z8) | Blocker | PROPOSE FIX | Header comment and the auth `using` comment rewritten; `cds compile` passes. |
| 5 | Migration doc still plans removal (Z7, Z8) | Major | PROPOSE FIX | `sap-only-persistence-migration.md` status: superseded by ADR-0002. |
| 6 | Index drop on next deploy (Z6, design-1-6) | Nit | PROPOSE FIX | One line in ADR-0002 linking the GR plan. |
| 7 | Out-of-date SAP user directory admits blocked users (Z5) | Major | **accepted risk** (resolved 2026-12-11; recorded in ADR-0002) | `isSapUserLifecycleBlocked` returns false without a row (accepted to avoid locking out users during transient sync outages). Operator visibility relies on `/health/dependencies` (`sapSync` STALE/NEVER_SUCCEEDED); any max-age cutoff remains an ADR-0002 open item. |
| 8 | Why the alternatives were rejected (Z2 item 6, design-1-4) | Major | **ESCALATE → partly resolved 2026-12-11** (user: live PFCG + XSUAA cannot express row scope or four-eyes; Z-table reason not known, closed 2026-12-15) | The reasons are recorded nowhere. ADR-0002 lists the two alternatives and states "the reasons are not recorded". |
| 9 | Circuit breaker, rule for uncertain writes (B3) | Major | **fixed** (2026-12-15 / `b4d0c87d`) | `TransactionAttempt` + `Idempotency-Key` rolled out to PO, Sales Order, Outbound Delivery, and PM Order creates (PM Notification uses `NotificationAudit`), with separate-transaction commits (`b4d0c87d`). | Repository owner |
| 10 | Caching policy (B2) | Major | **open** (reopened 2026-12-15) | `TtlCache` TTLs and invalidation rules across adapters should be documented in `ADR-0002`. |
| 11 | Problem / Goals / Architecture sections (structural-1-1…3) | Major | DECLINE | Feature-spec standard applied to an ADR (Stage 8). |
| 12 | Edits inside ADR-0001 and style nits (A6–A8, design-1-8/9, structural-1-6/10…14, style-*) | Nit–Major | DECLINE | Made unnecessary by freezing it (Z1). |

---

## Doc 4 — [`docs/decisions/goods-receipt-database-cleanup-plan.md`](../docs/decisions/goods-receipt-database-cleanup-plan.md)

Rewritten for the user's decision "keep the table": the drop step became a pointer to a later, separate change. (Note: HANA HDI checks below apply only to frozen BTP environments per `ADR-0005`; active self-hosted SQLite check is in `docs/deployment/sapserver-update-checklist.md`.)

| # | Finding (ids) | Severity | Suggestion | Edit (applied) |
| --- | --- | --- | --- | --- |
| 1 | Open filter misses `queued` and NULL (Stage 9 B1, Stage 8 F2) | Blocker | PROPOSE FIX | `STATUS IS NULL OR STATUS NOT IN ('posted','rejected','not_posted','delivery_created')`; stop on any undocumented value; `delivery_created` VL02N note. |
| 2 | Rollback misses the `using` line (B2) | Blocker | PROPOSE FIX | §5 restores the file **and** the `using` line from `301434dd`, checks `cds compile`, and notes the decommission test. |
| 3 | Drop method left open (B3, F3) | Blocker | PROPOSE FIX | No drop in this plan; a later drop is one named route (`db/undeploy.json` entry) under its own approval. `--undeploy` route removed. |
| 4 | Index drop not tied to deployment (B4, F4) | Blocker | PROPOSE FIX | §1 accepts the drop and gates the first HANA deploy on step 0; broken "step 1 of the table" reference gone. |
| 5 | No connection per environment, no SQLite (B5, F1) | Blocker | PROPOSE FIX | §2 ordered environment table incl. `<self-hosted-app-dir>` `data/db.sqlite`; HANA service key / HDI user; SQLite command. |
| 6 | Approvals: no role, no record (M1, F5) | Major | PROPOSE FIX | Repository owner approves; recorded in `WORKSTATUS.md`; each step names its gate. |
| 7 | "Stop at the first surprise" undefined (M2) | Major | PROPOSE FIX | Stop rule with expected results and who to tell. |
| 8 | Open-row query was prose (M3) | Major | PROPOSE FIX | Full column list; `TABLE_COLUMNS` check first. |
| 9 | No SAP lookup or outcomes (M4) | Major | PROPOSE FIX | MATDOC movement 101 by delivery item (field names Not verified), matching rule from the archived lifecycle, three outcomes. |
| 10 | Export choices open (M5, F6) | Major | PROPOSE FIX | `SELECT *` by `ID`, CSV, SHA-256, count equals step 1, stored outside Git. |
| 11 | Step 6 checks too little; container contents understated (M6, F8) | Major | PROPOSE FIX | Deploy-log check for the index plus `/health/ready`; §4 names everything the container holds. |
| 12 | No step 0 (M7, F4) | Major | PROPOSE FIX | Step 0: is the app deployed; does its build contain `08a5f958`. |
| 13 | Background, branch (F5) | Nit | PROPOSE FIX | Background paragraph; `feature01` replaced by the branches that contain `08a5f958` (checked with `git branch --contains`). |
| 14 | No reason given to drop the table (F3) | Major | PROPOSE FIX | Decision line: keep the table, accept the index drop. |
| 15 | `SYS.TABLES`, relative `src/gen` path, no `TRUNCATE`, active voice (style nits) | Nit | PROPOSE FIX | Applied. |
| 16 | Full feature-spec sections (design-1-1, structural-1-1…3) | Major | DECLINE | Over-engineering for a runbook (Stage 8; `structural-1-4…9` are nits). |
| 17 | Temporary admin endpoint, archive entity, frozen legacy entity (B1–B3 of Stage 5) | Major | DECLINE | New code or a failing guard test (Stage 8). |
| 18 | `LIST_DEPLOYED` diff, pre-deploy script, pinning `hdi-deploy` (design-1-3/5/6) | Nit | DECLINE | Replaced by one deploy-log line and "`^5`, README read at 5.7.0". |

---

## Not Checked / Pending Verification (carried forward from Stage 5–9 reports)

| Item | Origin | Owner | Next Step |
| --- | --- | --- | --- |
| Self-hosted server RFC SDK mount & warehouse user roles | `zquaran-fiori-implementation-plan` Stage 8 | Repository owner | Verify during next self-hosted server deployment (`docs/deployment/sapserver-update-checklist.md`) |
| `FP_JOB_CLOSE` (`GETPDF`) `TSP01`/`NAST` side effects | `zquaran-fiori-implementation-plan` Stage 8 | Repository owner | Check SAP spool/NAST only if `QUAR_LABEL_SAP_PDF_ENABLED=true` is ever enabled |
| `S_TABU_NAM` authorizations for quarantine-label tables | `zquar-4x6-design` Stage 7 | Repository owner | Verify in SAP if RFC user scope is tightened |
| `MATDOC` movement 101 field names for GR cleanup | Doc 4 #9 (`goldfish_review_report.md:145`) | Repository owner | Verify via DD03L (READ-ONLY) before any GR table export/cleanup execution |
| HANA/BTP `GoodsReceiptPostingAttempt` existence | `gr-database-cleanup-plan` Stage 8 | Repository owner | Frozen per ADR-0005; check only if BTP HANA is ever unfrozen |

---

## Remaining unaddressed (handed to the user)

- ESCALATE doc 3 #8 (rest), why SAP Z tables were not chosen: closed 2026-12-15, the reason is not known (repository owner).
- Retention: decided 2026-12-11, recorded in ADR-0002 and enforced at each full sync: a deleted SAP user's personal data is cleared (the row stays so the user stays blocked); audit rows older than 1 year are deleted.
- Code follow-up from doc 1 (remove `labelOutput.js`, `resolveOutput` branches and `quarantineLabelOutput.test.js`): **fixed 2026-12-11** (`WORKSTATUS.md:1021-1033`).
