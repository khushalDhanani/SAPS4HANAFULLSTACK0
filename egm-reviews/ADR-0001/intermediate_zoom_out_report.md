# Stage 8: Intermediate Zoom Out Review

Target: `docs/decisions/ADR-0001-s4-centric-integration-facade.md` (lines 1..66, not edited since Stage 5)
Date: 2026-12-10
Reviewer: `egm-zoom-out` with standard `zoom-out-standard`, in a fresh context.
- **It read:** the reports from Stages 5–7 and the Stage 8 report on ARCHITECTURE.
- **It checked them against:** the authorization code, `server.js`, `TtlCache.js`, `health.js`, `db/schema.cds`, `mta.yaml`, the GR cleanup plan, the migration doc and the cds-dk HANA build template.

**Verdict: ADR-0001 fails as a record of how the system works today, and the earlier fix plan is too large.**
- Don't rewrite ADR-0001; add one line that says it has been superseded.
- Write a one-page ADR-0002.
- Reject the circuit breaker, the caching policy, and the feature-spec sections.
- **Code check:** authorization fails **closed** when the database is down. The real risk is availability, which the documents say nothing about, plus an out-of-date copy of SAP's user directory.

## 1. Edit ADR-0001, or freeze it?

### Z1. 🟡 Major: the earlier reviews disagree; freeze it
- **Citation:**
  - A2: strike out or footnote the withdrawn bullets.
  - design-1-3: retitle, strike lines 19, 27–28 and 37, rewrite Compliance.
  - A6: delete the queue text.
  - A4 and B4: freeze and supersede.
- **Problem:** Rewriting an accepted record repeats the in-place rewrite of 2026-11-20 that A4 objects to.
- **Recommendation:** change only the status line:

  `**Accepted** (2026-09-05). Superseded in part by ADR-0002 (<date>) on application data storage; the addenda below are historical.`

  That makes these fixes unnecessary: A2's edits to ADR-0001, A6–A8, design-1-3, design-1-8, design-1-9, structural-1-6, structural-1-10…14, every style item, C5 and C8–C13.

### Z2. The minimum ADR-0002 needs (about one page)
1. **Context, about 3 sentences:** the HDI container exists and is bound (`mta.yaml:111-117`, `169-173`), so "zero local persistence" no longer holds. Link `db/schema.cds` instead of listing entities.
2. **Decision: three classes of data.** Name the groups of tables, not every entity.
   - (a) SAP business documents are never stored locally. Short-lived in-memory read caches are allowed; stored copies are not.
   - (b) Operational data owned by the app: the authorization catalog and assignments, the four-eyes queue, the authorization audit log, PM `NotificationAudit`, and admin monitoring.
   - (c) Copies of SAP data (`SapUserDirectory`, and `UserRole`/`UserScope` rows marked `SAP_SYNC`): each needs a sync source and a stated behaviour when the copy is too old (Z5).
3. **The database is a required runtime dependency, and authorization fails closed without it:** one sentence, citing `capEnforcer.js:888-906`.
4. **Exit plan:** either keep the database permanently (simpler) and mark `sap-only-persistence-migration.md` as superseded, or list every table that blocks removing it. Pick one.
5. **Consequences:**
   - the database becomes a second single point of failure, next to S/4;
   - one line on how long personal data is kept (names and emails in `SapUserDirectory`, principal ids in the audit log);
   - a link to the GR cleanup plan.
6. **Alternatives, one line each:** live PFCG plus XSUAA only; SAP Z tables. **The author must supply why each was rejected.** That reasoning isn't recorded anywhere.

### Z3. Which earlier fixes to apply

**Essential (put in ADR-0002):**
- A1, design-1-1 and design-1-2: the real scope of the database.
- B1: the three data classes.
- A5 and ARCHITECTURE Z6: the exit plan.
- design-1-5: the fact that authorization fails closed and the database is a single point of failure (settled in Z4).
- A3: the scope principle, as one sentence.

**Over-engineering, reject:**
- **B3 (circuit breaker, a rule for uncertain writes):** a new design with no evidence it is needed. Track the PO-activation risk as a code issue.
- **B2 (caching policy):** the TTL values are implementation details. Class (a) already holds the one rule that matters.
- **structural-1-1…3 (Problem, Goals, Architecture sections):** that is the feature-spec standard applied to an ADR.
- **design-1-5, inconsistent caches across instances:** the code already handles it:
  - each request reads the shared version stamp without caching (`capEnforcer.js:636`, `463-467`);
  - that invalidates the local cache (`authorizationCache.js:106-114`);
  - entries expire after 250 ms (`authorizationCache.js:16`).
- **C12 (who owns the cleanup):** this belongs in the cleanup plan.

## 2. Does authorization fail closed or open when the database is down?

### Z4. 🔴 Blocker: it fails closed, so the app is unusable without its database, which contradicts ADR line 52 and `db/schema.cds:30`
- **Where the check runs:** `server.js:182-195` puts `authorizeCapRequest` in front of every `ApplicationService`.

| Case | Result | Evidence |
| --- | --- | --- |
| No `cds.db` | 403 | `capEnforcer.js:888-891` |
| Any error from the database or the evaluation | 403 | `capEnforcer.js:893-906` |
| Express routes | same behaviour | `capEnforcer.js:1092-1096`, `1108-1112` |
| Dashboard `readableResources` | empty set | `capEnforcer.js:690`, `702-705` |
| Role middleware in `database`/`hybrid` mode, on database failure | user gets no roles | `capEnforcer.js:1177`, `1241-1244` |

- **No window where old cached data is served:**
  - the version stamp is read on every request without caching (`capEnforcer.js:636`);
  - `TtlCache.getOrSet` never serves old values after an error (`TtlCache.js:125-151`);
  - rights always come from the database, even in `mapped` mode (`capEnforcer.js:747-751`).
- **The only exception:** `AuthService` (`capEnforcer.js:50`). Users can sign in, but every other service returns 403. `/health/ready` returns 503 (`health.js:9`, `32`).
- **What the documents say instead:** ADR line 52 describes a deployment without the container as degraded but working, and `db/schema.cds:30` says "runtime authorization remains XSUAA/CAP-driven". **Both are false:** a deployment without the container blocks every user.
- **Recommendation:** state this in ADR-0002. In the same change, fix the `db/schema.cds` header (lines 1–17 and 30), which still says "Pure … Façade".

### Z5. 🟡 Major: an out-of-date copy of SAP's user directory can still let a blocked user in (not caused by an outage)
- **Citation:** `userRoleSync.js:149-161`. `isSapUserLifecycleBlocked` returns `false` when there is no row (line 150).
- **Problem:** `SapUserDirectory` can only block a user, never admit one. A user who is locked in SAP, or has no row yet, keeps app access until the next successful sync. In production, RFC calls run as the technical user (ARCHITECTURE Z3), so SAP won't reject that user either.
- **Recommendation:** for class (c), ADR-0002 states the maximum age of the copy and what happens when the sync fails, for example "deny access when the last sync is older than N". Whether to change the code is a separate decision.

## 3. Does the next HDI deploy drop the GR unique index?

### Z6. 🟢 Nit: yes, according to the build setup, but only where the index was ever deployed
- **Evidence:**
  - There is no project `db/undeploy.json`, so `cds build` writes the template one, which contains `"src/gen/**/*.hdbindex"` (`@sap/cds-dk/lib/build/plugins/hana/template/undeploy.json:3`; merge logic in `.../hana/index.js:494-520`).
  - The deployer runs without `--auto-undeploy`, and `mta.yaml:111-117` sets no `HDI_DEPLOY_OPTIONS`.
  - So the removed `.hdbindex` is undeployed, and the `.hdbtable` stays.
- **Caveats:**
  - The plan itself says this has not been checked against a real deployment (`goods-receipt-database-cleanup-plan.md:22`).
  - It is UNKNOWN whether any container ever had the index.
  - No rows are lost, and nothing writes to the table any more, so the risk is low.
- **Recommendation:** one line in ADR-0002, linking the plan. The approval step stays in the plan.

## 4. What the earlier reviews missed

### Z7. 🟡 Major: removing the database now means everyone gets 403
- **Citation:** `sap-only-persistence-migration.md:3`, `15`: "The user confirmed removing the application database".
- **Problem:** Because of Z4, removing the database without replacing the authorization store first would lock every user out. It would not degrade gracefully.
- **Recommendation:** ADR-0002 supersedes or rescopes that goal. Point the migration doc's status line to ADR-0002.

### Z8. 🟢 Nit: correct all the false claims in one change
- **Citation:** `db/schema.cds:1-17` and `30`; `README.md:14`; the migration doc's status line.
- **Recommendation:** in one change, write ADR-0002, add the ADR-0001 status line, and fix those three places with links. Do not copy any lists.

## Not checked
- Whether any HANA deployment has run since 2026-11-21. WORKSTATUS has no record, so the index may already be gone.
- Which role source production runs with.
- The installed version of `@sap/hdi-deploy`.

**Risk:** if anyone follows the migration doc and removes the database before ADR-0002 exists, every user gets 403.
