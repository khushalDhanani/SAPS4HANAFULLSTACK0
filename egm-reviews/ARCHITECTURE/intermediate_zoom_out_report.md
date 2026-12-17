# Stage 8: Intermediate Zoom Out Review

Target: `docs/architecture/ARCHITECTURE.md` (lines 1..90, not edited since Stage 5)
Date: 2026-12-10
Reviewer: `egm-zoom-out` with standard `zoom-out-standard`, in a fresh context.
- **It read:** the target, ADR-0001, and the reports from Stages 5, 6 and 7.
- **It checked them against:** `SapRequestContext.js`, `RfcClient.js`, `sign-in-and-roles.md`, `README.md` and `config/destinations/destination-service.json`.

**Verdict: the document fails the zoom-out standard, and so does the full remediation plan.**
- The document is wrong about the scope, stored data, roles and routes, and it says nothing about which identity calls S/4.
- Applying all of the roughly 60 earlier fixes would replace wrong statements with duplication. The 90-line overview would grow to 400–600 lines that copy at least seven files already kept up to date elsewhere.
- **Simplest direction:** make the document shorter and link to the sources of truth.

## Findings

### Z1. 🔴 Blocker: the remediation plan adds duplication, with no size limit
- **Citation:** design-1-1, design-1-2, structural-1-3, structural-1-4; A5, B1–B4; C3, C7, C9–C14.
- **Problem:** Together these fixes turn an overview into a spec, a security model, a runbook and a role catalogue. They would copy files that already exist and are kept up to date:
  - `xs-security.json` and `srv/auth/permissions.json`;
  - `sign-in-and-roles.md` (295 lines; its role registry is checked by `roleRegistry.test.js`) and `sap-user-role-sync.md`;
  - `docs/service-map.md`;
  - `app/router/xs-app.json`;
  - `mta.yaml`;
  - the ADRs;
  - `rfc-production-readiness.md`.

  Every current error in the document is a copied list that went out of date.
- **Recommendation:** Set a rule: one screen per section; describe structure, boundaries and ownership; no list that already exists in a tested or generated file. Keep the document under about 150 lines.

### Z2. Which earlier fixes to apply, and in what form

**Essential: apply these.** Each one is a false or missing architectural fact.

| Earlier ids | Fix | Form |
| --- | --- | --- |
| A1 / design-1-3 / C2 | Scope | One sentence listing the areas (MM, SD, LE, WM, PM, Admin, AI) and a link to `docs/service-map.md`. No list of services. |
| A2 / design-1-4 / C1 / C7 | Stored data | Three groups, one line each: the authorization store and its audit log, PM `NotificationAudit`, admin monitoring. No list of entities. |
| A3 / design-1-12 / A9 | The "pure façade" claim | "S/4 is the system of record for business documents; CAP owns orchestration, authorization enforcement and application state." Fix the link text. |
| A4 / design-1-7 / design-1-10 | Missing connections | Add RFC (`node-rfc`) and the AI provider to the diagram, with one sentence on each risk. |
| design-1-5 / C4 | Identity used to call S/4 | See Z3. This is the most important missing fact. |
| A5 / design-1-9 | Role list | Delete it. Write one sentence on the model (XSUAA scopes, `Plant`/`WarehouseNumber`, roles derived from SAP, enforced by CAP `@requires` and row scope) and link to the role registry and `sign-in-and-roles.md`. Retitle the bullet "Single-tenant (dedicated) XSUAA". |
| A6 / design-1-6 | Routes | Remove `/auth/*`. Name only `/health` (no login needed) and `/sap/bc/lrep/*` (`csrfProtection: false`), and link to `xs-app.json`. |
| A8 / C15 | Change note in the table | Delete it. |

**Keep, but only as a link or one line:**
- **Data classes (B1):** one line per class in this document. The reasoning goes in an ADR (Z6).
- **Risks (design-1-2):** at most five one-line bullets, each linking to its runbook or issue:
  - S/4 Gateway is a single point of failure;
  - the RFC SDK may not load;
  - no bound database;
  - the external LLM;
  - a PO activation that gets no answer.
- **Alternatives (design-1-1):** link to the ADRs. Don't write alternatives after the fact for the Approuter or Cloud Connector choices.
- **Status and last-updated date (structural-1-4):** one line.

**Over-engineering: reject, or move out of this document:**
- **B2 (circuit breaker, per-destination timeouts, rules for cached data):** these are new design proposals, and nothing shows they are needed. Raise them separately if wanted.
- **B3 (a log to recover from failed draft activations):** a real code risk (Z5), but a design change. One risk bullet is enough here.
- **B4 (one diagram entry per module):** that would be a second service map. Use one "S/4HANA OData (per module, see service-map)" box and one RFC box.
- **C3, C9–C11, C13–C14:** below the level of an overview. Remove the PO-specific diagram labels instead of explaining them (design-1-14).
- **design-1-11 (keeping sessions apart):** one sentence, linking to `currentCacheScope` and `sapSessionIsolation.test.js`.
- **Style nits:** apply only the ones the rewrite touches anyway.

### Z3. 🔴 Blocker: which identity S/4 calls run under, settled from the code
- **Citation:** design-1-5 and its orchestrator note; C4.
- **Correction:** the Stage 7 orchestrator note said `sign-in-and-roles.md` "may itself be out of date". That was **wrong**. The page covers only the non-production sign-in screen (lines 3–5):
  - Role lookup runs as the technical connection user (line 34).
  - "Every later SAP call runs with the user's own credentials" (line 287).

  The code agrees with it.
- **The three identities, by runtime:**

| Runtime and path | Identity S/4 sees | Evidence |
| --- | --- | --- |
| Standalone or local, user request (OData and RFC) | The signed-in user's own SAP login (Basic auth from `sapSessionStore`). Without a session the call returns 401; it never falls back to `S4_USERNAME`/`S4_PASSWORD`. | `SapRequestContext.js` lines 92–111 |
| Production (XSUAA), user request over OData | The `userJwt` is forwarded to the Destination service. That is the end user **only if** the destination uses `PrincipalPropagation`. The repo template says so, but the 2026-12-08 RBAC audit recorded `BasicAuthentication`, and `WORKSTATUS.md:678` lists the cutover as **NOT VERIFIED**. | `SapRequestContext.js` lines 87–90; `S4DestinationResolver.js:31,51`; `config/destinations/destination-service.json:12` |
| Production RFC; background jobs; SAP sync; deriving roles at sign-in; PM `AUTHORITY_CHECK` | **The technical user.** In production, `userJwt` mode produces no `sessionOverride`, so RFC uses the RFC destination's own credentials. | `RfcClient.resolveConnectionParams` lines 127–151 |

- **New finding (none of the earlier reviews found it):** in production, every RFC/BAPI call made for a user, for example user management and SAP logs, runs as the technical user. The app's own role checks are then the only access control, and SAP's change logs record the technical user.
- **Recommendation:** add a short "Identity to S/4" subsection to §5 containing this three-row table, with the PrincipalPropagation cutover marked as not verified.

### Z4. 🟡 Major (missed earlier): README makes the same false claim about stored data
- **Citation:** `README.md:14`: "CAP data model for administrator monitoring state only". The README diagram also has a node "HANA HDI monitoring state".
- **Problem:**
  - Fixing only ARCHITECTURE.md leaves two documents that disagree.
  - README also lists "Financial Accounting: Journal entry verification", but there is no FI service under `srv/`. This was not confirmed.
- **Recommendation:** fix README line 14 in the same change, and keep one diagram, not two.

### Z5. 🟡 Major: a code risk is being treated as a documentation fix
- **Citation:** B3.
- **Problem:** A PO activation that gets no answer leaves no record and no discarded draft, and a retry can create a duplicate PO. That is a defect in the code. Describing it in the overview does not fix it.
- **Recommendation:**
  - Add one risk bullet to the document.
  - Track the code fix separately.
  - Check whether PM's `NotificationAudit` pattern can be reused before building a new shared log.

### Z6. 🟡 Major: the ADR comes first
- **Citation:** A2, B1, design-1-12. ADR-0001 lines 19, 27–28, 37 and 45 ("nothing is cached or shadowed locally"). `sap-only-persistence-migration.md` (status: complete removal BLOCKED).
- **Problem:**
  - ADR-0001 contradicts itself.
  - The migration doc still plans to remove the database, which would break the authorization store.
- **Recommendation:** write one short ADR-0002 that replaces ADR-0001's decision on stored data. It should cover:
  - the three data classes;
  - the rules for the copies of SAP data;
  - the migration plan, dropped or rescoped;
  - the 2026-11-05 addendum's line "must move with the rest when the application database is removed".

  ARCHITECTURE.md then just links to it.

### Z7. 🟢 Nit: the critic's standard doesn't fit this document
- **Citation:** design-1-1 and design-1-2, both raised as Blockers.
- **Problem:** Alternatives and Risks are gates for proposals. Applying them to a description of an existing system is what drives the growth.
- **Recommendation:** downgrade both to "link to the ADRs, plus a five-line risk list".

### Z8. 🟢 Nit: the "exclusive location" question is still open
- **Citation:** §3 S/4 Integration row; `userRoleSync.js:1310`.
- **Recommendation:** check whether the HTTP fallback reaches S/4 outside `srv/integration/s4hana/`. If it does, fix the code to keep the rule; don't weaken the rule in the doc. This reviewer did not check it.

## Recommended path
1. Write ADR-0002: the data classes, replacing the decision on stored data.
2. Rewrite ARCHITECTURE.md to under about 150 lines:
   - the correct scope sentence;
   - a diagram that includes RFC, the AI provider and the HDI container;
   - a three-group description of stored data;
   - the identity table from Z3;
   - a five-line list of risks;
   - links in place of every list of roles, services and routes.
3. Fix README line 14 in the same change.
4. Reject B2, B3 and B4 as documentation work, and track B3 as a code issue.

## Not checked
- What the `userRoleSync.js:1310` fallback reaches.
- Which destination is actually deployed (PrincipalPropagation or not).
- What README's "journal entry" area refers to.

**Risk:** until the PrincipalPropagation cutover is verified, production OData calls may also run as the technical user. App-side authorization would then be the only access control for every S/4 call, not just RFC.
