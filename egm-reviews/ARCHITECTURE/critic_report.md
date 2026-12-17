# Stage 7: Critic Review (round 1)

Target: `docs/architecture/ARCHITECTURE.md`, FeatureRange lines 1..90
Date: 2026-12-10
GoldfishContext: `docs/decisions/ADR-0001-s4-centric-integration-facade.md`.

| Reviewer | Standard | Status |
| --- | --- | --- |
| `egm-design` | `feature-spec-standard` | completed |
| `egm-structural` | `feature-spec-standard` | completed |
| `egm-style` | none | completed |

The design and structural reviewers checked claims against `mta.yaml`, `xs-security.json`, `app/router/xs-app.json`, `db/` and `srv/`. The style reviewer read only the document. When reviewers raised the same issue, it is listed once with all their ids.

**Verdict:** fails the feature-spec standard. It has 5 Blockers. The list of 5 MTA modules (lines 71–75) and the HANA `hdi-shared` resource (line 82) match `mta.yaml`.

## 🔴 Blockers

### design-1-1 / structural-1-1: no Alternatives Considered section
- **Citation:** the whole file. Line 7 only links ADR-0001.
- **Problem:** ADR-0001 compares only Option A (façade) and Option B (full domain app). Its main reason for Option A, "Eliminates the need to provision... an HDI container" (ADR line 27), was withdrawn by its own addendum (ADR line 50).
- **Choices in use today that no document justifies:**
  - the HDI container and the local authorization tables;
  - RFC alongside OData;
  - Cloud Connector versus direct HTTPS (line 42 shows both);
  - the external LLM provider;
  - a standalone versus a managed Approuter.

### design-1-2 / structural-1-2: no Risks & Mitigations section
- **Citation:** the file ends at §5, which lists only controls.
- **Problem:** neither of ADR-0001's own risks is repeated: S/4 availability, and no offline caching. Risks the code shows but the document leaves out:
  - the S/4 Gateway is a single point of failure;
  - every RFC function returns 503 when the NW RFC SDK cannot load (`srv/common/health.js:128`);
  - without a bound database, the authorization and monitoring tables are unavailable;
  - the CSRF token or session can expire partway through draft create → activate;
  - the leftover `SAPS4HANA_WM_GOODSRECEIPTPOSTINGATTEMPT` table (ADR line 60).

### design-1-3 / structural-1-6 / style-1-2: the stated scope is purchase orders only
- **Citation:** line 5, "querying and creating Purchase Orders". Line 58, "communicates only with CAP via `/odata/v4/purchase-order/`".
- **Problem:** `srv/` exposes about 20 services:
  - sales-order, sales-inquiry, customer-invoice, customer-return;
  - outbound-delivery;
  - handling-unit, mib-label, quarantine-label, packing-instruction;
  - maintenance, maintenance-order, notification;
  - user-management, sap-logs, authorization, dashboard, ai.

  Stage 5 raised the same issue in A1, and Stage 6 in C2.

### design-1-4 / structural-1-7 / style-1-1: the description of stored data is wrong
- **Citation:** line 62: "administrator monitoring state (user lock and password expiry tables)". Lines 75 and 82 say the same. Line 7: "persistence … owned by the SAP S/4HANA backend".
- **Problem:** `db/schema.cds` also includes two more models:
  - `db/auth/authorization-schema.cds`, about 17 entities: Role, Right, RoleRight, UserRole, RoleScope, UserScope, AuthorizationPolicy, AuthorizationChangeRequest, AuthorizationAuditLog, SapUserDirectory, PrincipalIdentityMap, SapSyncState/Run and others;
  - `db/pm/maintenance-notification.cds` (NotificationAudit).

  This is security-relevant data that drives authorization decisions, and the latest ADR-0001 addenda do not approve it. Stage 5 raised the same issue in A2 and B1, and Stage 6 in C1.

### design-1-5: §5 does not say which identity S/4 calls run under
- **Citation:** §5, lines 86–90.
- **Problem:** The document never says whether S/4 calls run as the end user or as a shared technical user. That is a major trust-boundary decision, and the document must state it, justify it and say how its risks are reduced:
  - `docs/architecture/sign-in-and-roles.md` describes a shared SAP connection user (`S4_USERNAME`/`S4_PASSWORD`).
  - With a shared user, the app's own role checks and row scoping are the only access control.
  - SAP's change logs then record the technical user, not the real person.

  Stage 6 raised this as C4.
- **Reviewer's note (orchestrator):** earlier in this session, `srv/integration/s4hana/SapRequestContext.js:51` showed that user HTTP requests send the signed-in user's own SAP credentials, and never fall back to `S4_USERNAME`/`S4_PASSWORD`. So `sign-in-and-roles.md` may itself be out of date. Either way, the architecture document must state which identity is used.

## 🟡 Majors

### structural-1-3: no Problem Statement or Goals / Non-Goals
- **Citation:** §1, lines 3–7.

### design-1-6 / structural-1-11: the routes in the diagram don't match `xs-app.json`
- **Citation:** lines 27–28, `/auth/*`.
- **Problem:** There is no `/auth/*` route. The real routes are `/ai/chat/stream`, `/health`, `/odata/v4/*`, `/sap/bc/lrep/*` and the catch-all. Two of them matter for security and are not mentioned:
  - `/health` needs no login (`authenticationType: none`);
  - `/sap/bc/lrep/*` has `csrfProtection: false`.

### design-1-7 / structural-1-12: the S/4 link is shown as OData only
- **Citation:** lines 46–47 and line 61.
- **Problem:** RFC/BAPI calls go through `RfcClient.js`, used by `sapRoleMapper.js`, `SapAuthorizationReader`, `UserManagementAdapter`, `SystemLogAdapter` and others. They need the native SAP NW RFC SDK in Cloud Foundry (`docs/deployment/cf-native-rfc-runtime-proof.md`).

### design-1-8: the "exclusive location" rule may have an exception
- **Citation:** line 61: "Exclusive location for S/4 technical HTTP and OData communication".
- **Problem:** `srv/authorization/userRoleSync.js:1310` has its own HTTP fallback.
- **Fix:** Check whether it reaches S/4 directly. Then either restate the rule or list the exception.

### design-1-9 / structural-1-8 / style-1-5: the role list is wrong, and the heading doesn't match the content
- **Citation:** line 90, the "Tenant Isolation" bullet.
- **Problems:**
  - `FinanceViewer` does not exist.
  - The list leaves out SalesRepresentativeNoBilling, SapLogsReader, MaintenanceUser, MaintenanceViewer, SecurityAdmin, SecurityAuditor and BusinessAdmin.
  - "One scope per role" is false. Admin has 11 scopes, and SalesManager, WarehouseManager and SecurityAdmin have 2 each.
  - The `Plant` and `WarehouseNumber` attributes are missing.
  - The bullet is about how roles are laid out, not tenancy (`tenant-mode: dedicated` means single-tenant).

### design-1-10: the external LLM is not mentioned
- **Citation:** the topology and §5.
- **Problem:** `srv/ai/service.js` and `srv/common/aiClient.js` send user prompts, and possibly SAP business data, to an external model provider. This means data leaves the boundary, and it has cost and quota implications.

### design-1-11: no description of how SAP sessions are kept apart
- **Citation:** line 89: "manages CSRF tokens and SAP session cookies".
- **Problem:** The document doesn't say how sessions are kept separate between users, or between the two production instances. A test, `test/unit/auth/sapSessionIsolation.test.js`, exists.

### design-1-12 / structural-1-9: line 7 treats ADR-0001 as current
- **Citation:** line 7.
- **Problem:**
  - Three addenda have overtaken the ADR's decision of "zero local database persistence" (ADR line 19) and its rule of no db module (ADR line 37).
  - The ADR's planned move away from the app database (`sap-only-persistence-migration.md`) is not mentioned.
  - The link text leaves "Architecture" out of the ADR's title.

### style-1-3: the Approuter is called stateless, but the diagram says it manages sessions
- **Citation:** line 59, "Stateless proxy"; line 24, "Session Management & Security".
- **Fix:** "Holds the user session; forwards requests only to registered destinations and the HTML5 repository."

### style-1-4: the absolute claim "Zero Hardcoded Secrets" has no evidence
- **Citation:** line 88.
- **Problem:** No secret scan is named. Locally, `S4_USERNAME`/`S4_PASSWORD` come from environment variables, not the Destination service (design-1-13).
- **Fix:** Rename it "Externalized Credentials", name the check that enforces it, and say where the values live in production and how they are rotated.

## 🟢 Nits

| Id | Citation | Issue |
| --- | --- | --- |
| design-1-14 | lines 34–35 | "Value Help Deduplication" and "Draft Lifecycle Mgmt" are PO-specific, but are shown as platform architecture. |
| design-1-15 | line 42 | No rule for choosing Cloud Connector or direct HTTPS. |
| structural-1-4 | whole file | No status, owner or last-updated date. |
| structural-1-5 | lines 70, 77 | The H3 headings are not numbered 4.1 / 4.2. |
| structural-1-10 | line 62 | A cell is missing its period, and a dated change note sits in the table. |
| style-1-6 | line 78 | XSUAA "enforcing role templates": XSUAA issues the tokens, CAP enforces them. |
| style-1-7 | line 5 | "modern" is marketing language. |
| style-1-8 | lines 73, 80 | "optimized" and "secure" are unqualified praise. |
| style-1-9 | line 7 | "Option A" and "pure" mean nothing without the ADR. |
| style-1-10 | line 72 | "business orchestration" is vague. |
| style-1-11 | lines 24–25, 34–35 | "Security" and "Mgmt" in the diagram labels. |
| style-1-12 | line 89 | "dynamically" and "multiple sequential" are filler, and line scheduling is missing from the sequence. |
| style-1-13 | line 60 | "strictly via" → "only through". |

## Not checked by the reviewers
- The module adapters in depth, and the Fiori app structure.
- `docs/architecture/sap-user-role-sync.md`.
- Whether the HTTP fallback in `userRoleSync.js` reaches S/4 directly.
- The style reviewer did not compare the document with the code.
