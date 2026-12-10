# Stage 7: Critic Review (round 1)

Target: `docs/decisions/ADR-0001-s4-centric-integration-facade.md`, FeatureRange lines 1..66
Date: 2026-12-10
GoldfishContext: none.

| Reviewer | Standard | Status |
| --- | --- | --- |
| `egm-design` | `feature-spec-standard` | completed |
| `egm-structural` | `feature-spec-standard` | completed |
| `egm-style` | none | completed |

The design and structural reviewers checked claims against `db/schema.cds`, `db/auth`, `db/pm`, `mta.yaml`, `package.json` and `docs/decisions/*`. The style reviewer read only the ADR. When reviewers raised the same issue, it is listed once with all their ids.

**Verdict: fails.** 3 Blockers. Several other files treat this ADR as the source of truth, including `db/schema.cds`, `ARCHITECTURE.md` and the `db/*.cds` headers. Yet it gets wrong what the app stores in its database today.

## 🔴 Blockers

### design-1-1 / structural-1-7: the database holds much more than "monitoring state"
- **Citation:** line 55, "the HDI container holds monitoring state only"; line 59, "remaining purpose is administrator monitoring state"; line 66.
- **What the repo shows:** `db/schema.cds:28-31` also loads two more models:
  - `db/pm/maintenance-notification.cds` (`NotificationAudit`);
  - `db/auth/authorization-schema.cds`, about 15 tables. They include `UserRole`, `RoleScope`, `UserScope`, `AuthorizationPolicy`, `AuthorizationChangeRequest` (a four-eyes approval queue), `AuthorizationAuditLog`, `SapUserDirectory`, `PrincipalIdentityMap`, `SapSyncState`, `SapSyncRun` and `CatalogueSeedLedger`.
- **Problem:**
  - The authorization tables drive access decisions at runtime (`capEnforcer.js`, `scopeResolver.js`, `dbScopeContext.js`, `userRoleSync.js`).
  - No addendum records them. So the most security-relevant decision on this branch has no recorded decision, alternatives or risks.
  - A reader would conclude the container can be removed once the lock and password tables move to SAP (line 66, and `sap-only-persistence-migration.md:10`). That is false.
- **Fix:** add a new ADR or an addendum that:
  - lists every group of tables;
  - explains why the authorization state and the PM audit are stored locally;
  - updates the exit condition in line 66.

### design-1-2: "nothing is cached or shadowed locally" is false
- **Citation:** line 45. Also line 19, "zero local database persistence", and line 26.
- **Problem:** these are exactly the "shadow entities" that Option A claims to remove:
  - `SapUserDirectory` copies SAP's user master (USR02/USERSERVICE: name, email, lock and validity data).
  - `UserRole` rows with `source = SAP_SYNC` copy PFCG role assignments.
  - `NotificationAudit` stores the number, description, plant and equipment of SAP documents.
- **Fix:** narrow the claim, for example "no business documents are held locally as the master copy". Otherwise, formally record a partial move toward Option B.

### structural-1-5: the addenda are out of date order, and the status hides the changes
- **Citation:** lines 39, 55 and 64; Status, lines 3–4.
- **Problem:**
  - The addenda run 09-14 (updated 11-20), then 11-21, then 11-05.
  - The 09-14 addendum's title and its H3 sections still describe Goods Receipt attempts and a queue as current. Only a sentence at line 61 calls it historical.
  - The Status still reads only "Accepted (2026-09-05)".
  - The 09-14 addendum's "Updated 2026-11-20" already lists the lock tables that the 11-05 addendum introduces.

  A reader cannot tell which decision is in force. Stage 6 raised the same issue as C1, and style-1-9 also points it out.

## 🟡 Majors

### design-1-3 / structural-1-8 / style-1-1…4: the original decision is never marked as superseded
- **Citation:**
  - line 1, "Pure"; line 4, Status;
  - line 19, "zero local database persistence";
  - line 27, the cost argument: "optimization … directly reducing operational expenditure";
  - line 28, "no `saps4hana-db-deployer` … required";
  - line 37, the Compliance list.
- **Problem:** `mta.yaml:111-117` and `169-173` define `saps4hana-db-deployer` and `saps4hana-db`. Only line 50 quietly withdraws the cost argument.
- **Fix:**
  - Status: "Accepted (2026-09-05); amended 2026-09-14, 2026-11-05, 2026-11-21".
  - Title: "S/4HANA-Centric Integration Façade".
  - Strike through or annotate lines 19, 27–28 and 37, and bring Compliance in line with `mta.yaml`.

### design-1-4 / structural-1-4: alternatives are weak
- **Citation:** lines 11–17 and 39–66.
- **Problem:**
  - Option B is rejected only by implication.
  - The HDI addendum has no Alternatives section. The options actually weighed (an SAP Z table, in-memory state, SAP reads) appear only in `sap-only-persistence-migration.md:50-52`.
  - Line 66 gives only "The user chose…", with no link to an issue or PR and no technical trade-off.
  - Line 33 mentions middleware but never evaluates it.

### design-1-5 / structural-1-5b: no real Risks & Mitigations section
- **Citation:** lines 31–33 and 49–53.
- **Problem:**
  - Backend availability has no mitigation: no timeouts, retries, circuit breaker or degraded UI.
  - **Authorization now depends on the database,** and nothing says whether access fails closed or open when HANA is down or the container is not bound. The only behaviour described for an unavailable database (line 52) is for a queue that no longer exists.
  - Nothing covers privacy or retention, although the database holds personal data (names and emails in `SapUserDirectory`, principal ids in the audit logs) and an audit log that only grows.
  - With 2 instances, the authorization cache (`authorizationCache.js`) and the sync lease (`SapSyncState.claimOwner`) raise questions about one instance working with older data than the other. These are not addressed.

### structural-1-1 / 1-2 / 1-3: no Problem Statement, Goals / Non-Goals or Proposed Architecture
- **Citation:** Context (lines 6–9) only says the schema file "was empty". Scope is scattered (line 33, line 59). Line 37 lists modules under Compliance.

### design-1-6: "No physical table was dropped" hides a destructive side effect
- **Citation:** line 60.
- **Problem:** `goods-receipt-database-cleanup-plan.md:14,20-22` shows that the next HDI deployment **drops the unique index** of `SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT`, because the generated `undeploy.json` matches `*.hdbindex`.
- **Fix:** state that the index is dropped and link the cleanup plan.

### design-1-7: "no longer persists posting attempts" is too broad
- **Citation:** line 57.
- **Problem:** this is true only for goods movements. `NotificationAudit` (statuses PENDING, CREATED, UNCERTAIN_TIMEOUT, FAILED and ROLLED_BACK) is in effect a store of PM posting attempts. It raises the same migration and reconciliation concerns as the removed table.

### structural-1-6: the addenda are built inconsistently
- **Citation:** lines 55–66.
- **Problem:** the first addendum uses H3 Context, Decision and Consequences; the others are flat text.

### structural-1-9: references to removed code
- **Citation:** line 52.
- **Problem:** `getQueueSummary` and `StoreAvailable` no longer exist anywhere under `srv/`, but read as current behaviour. design-1-10 and style-1-8 raise the same point.

### style-1-5: line 66 is vague and contradicts line 59
- **Citation:** "The user chose to keep lock notification state … for now. … They must move with the rest when the application database is removed".
- **Problem:** "the user", "for now" and "the rest" are undefined. Line 66 says the database will be removed, while line 59 says the container is kept.

### style-1-6: line 12 uses buzzwords
- **Citation:** "intelligent integration and orchestration layer".
- **Rewrite:** "The CAP application exposes OData services that forward reads and writes to S/4HANA."

## 🟢 Nits

| Id | Citation | Issue |
| --- | --- | --- |
| design-1-8 | lines 7, 9 | The scope still says "Purchase Order", and `db/schema.cds` is no longer empty. |
| design-1-9 | line 47 | "in-memory SQLite" is wrong for development, which uses the file `db.sqlite` (`package.json:66-76`). Only `[test]` uses `:memory:`. |
| design-1-11 / style-1-7 | line 50 | The claim that "marginal cost is nil" has no evidence, and ignores audit logs that grow without limit. |
| structural-1-10 | lines 25, 31 | Headings end with ":". |
| structural-1-11 | line 39 | Two dates in the heading, and the 11-20 change is not marked in the body. |
| structural-1-12 | line 53 | "(AGENTS.md)" is cited without a section. |
| structural-1-13 | lines 11–14 | The list style differs from the rest of the file. |
| structural-1-14 | line 66 | The migration doc is plain text, not a link. |
| style-1-10 | line 29 | "Eliminates stale data issues" claims too much. |
| style-1-11 | line 33 | "specific middleware services if needed in future phases" is a speculative hedge. |
| style-1-12 | line 60 | It does not say who approves the cleanup. |
| style-1-13 | line 7 | "modern" is marketing language. |
| style-1-14 | line 42 | "durable application-level transactional integrity" is abstract. |
| style-1-15 | lines 9, 36, 42 | Filler: "it was noted that", "clearly reflect", "completely decommissioned". |
| style-1-16 | line 12 | "solely … system of record" is redundant. |

## Not checked by the reviewers
- What the authorization engine actually does when the database is down. So the risk that access fails open is **not verified**.
- The HANA environments themselves.
- Whether references to ADR-0001 in `docs/runbooks/` and `docs/archive/` are consistent.

## Agreement with earlier stages
This round confirms Stage 5 (A1, B1) and Stage 6 (C1–C3). It adds three new points:
- the next deployment drops the GR index (design-1-6);
- `NotificationAudit` is in effect a store of posting attempts (design-1-7);
- it is not known whether authorization fails open or closed when the database is down (design-1-5).
