# Enterprise RBAC target architecture

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Decisions (CONFIRMED, from you):**

| Topic | Decision |
|---|---|
| Authority | Central application database |
| Administration | Centralized |
| Identity | Each user's own SAP user |
| Access model | Explicit application permissions |
| SAP PFCG | An independent backend boundary |
| IdP | Corporate IdP exists; product **UNKNOWN** |

- **Rule:** reuse the existing RBAC implementation. This document lists what stays, what changes and what is retired. It does not add a second RBAC.

## 1. Two boundaries

```mermaid
flowchart LR
  U[User] --> IDP[Corporate IdP<br/>authentication only]
  IDP --> EDGE[CAP edge<br/>validate OIDC token]
  EDGE --> MAP[IdentityMapping<br/>IdP subject → SAP user]
  MAP --> APP{App authorization<br/>DB authority}
  APP -->|allowed| ACT[CAP action]
  ACT -->|as the user's SAP identity| SAP{SAP PFCG}
  SAP -->|allowed| DOC[(SAP document)]
  SYNC[SAP user sync<br/>lock/expiry/delete feed] --> MAP
  SYNC --> APP
```

- **App authorization** answers: may this person use this app function, in this org scope, now?
- **PFCG** answers: may this SAP user execute this SAP operation?
- Both must allow the call.
- PFCG roles are never copied into app rights. The sync reads SAP lifecycle (lock, validity, deletion) and, optionally, the org-level values used to *propose* scopes. Proposed scopes need approval before they take effect.

## 2. Identity

### 2.1 Target

- Sign-in uses OIDC authorization code flow with PKCE against the corporate IdP.
  - CAP validates the IdP tokens using `@sap/xssec` / CAP's `jwt` auth with the IdP's JWKS. Compatibility for a non-XSUAA issuer is **Not verified**.
  - The fallback is a standard OIDC JWT middleware. That would be a new dependency, which must be justified at implementation time.
- A server-side session (database table) holds the token reference, not SAP credentials. The cookie stays HttpOnly `saps4_sid`.
- The **IdP is authentication only.** IdP groups do not grant app rights. This keeps "authority = app DB".
- **`IdentityMapping`** (evolves `PrincipalIdentityMap`, `db/auth/authorization-schema.cds:189`) holds IdP issuer + subject → SAP user name. Properties:
  - Unique and active-dated.
  - Changed only through four-eyes approval (G-10).
  - A mapping to a SAP user that is locked, expired or deleted in `SapUserDirectory` is ineffective.
- **Unmapped users get no access** (fail closed). This is today's `IDENTITY_NOT_MAPPED` in `database` mode (`capEnforcer.js:653-660`).

### 2.2 SAP identity propagation

See [SAP_INTEGRATION_TARGET_ARCHITECTURE.md §4](SAP_INTEGRATION_TARGET_ARCHITECTURE.md). Recommended: X.509 per user for both OData and SNC RFC. **BLOCKED** on SAP Basis feasibility for client 220.

### 2.3 Interim: hardened SAP-password login (until §2.2 is live)

| Change | Evidence today |
|---|---|
| Encryption key from its own file secret; not stored in the session record | `sapSessionStore.js:150-151`; audit F13 |
| Sessions persisted in the app DB (ciphertext only), so a restart does not log everyone out | `sapSessionStore.js:88` (Map) |
| Login throttle persisted in the app DB | `loginThrottle.js:45` |
| CSRF secret from a file secret | `csrf.js:23` |
| `isHttpsRequest` trusts `X-Forwarded-Proto` only when `trust proxy` is set | `sessionCookie.js:46-52` |

## 3. Keep / change / retire

| Mechanism | Evidence | Decision |
|---|---|---|
| Catalogue: Role, Module, Resource, Right, RoleRight, RightResource | `authorization-schema.cds:4-38` | **Keep.** This is the explicit permission model. |
| Seed and `CatalogueSeedLedger` | `catalogueSeed.js`, `:147` | **Keep** |
| UserRole, RoleScope, UserScope with validity, source and revoke trail | `:44-86` | **Keep.** Becomes the only source of a user's roles. |
| CDS `@requires` on services | `srv/*.cds` | **Keep** as a coarse first gate. Role names must exist in the DB catalogue (test). |
| `capEnforcer.authorizeCapRequest` (fail closed) | `server.js:182-196`, `capEnforcer.js:872-924` | **Keep** |
| Row scope enforcement | `capEnforcer.js:1028-1084` | **Keep.** **Change** `$count` (G-20). |
| Role source `mapped` / `hybrid` | `capEnforcer.js:62-80` | **Retire** after cutover (G-06). Use `hybrid` only as a shadow comparison during migration. |
| `roleMapping.js` XSUAA→DB allowlist | `roleMapping.js:39-54` | **Retire** with `mapped` |
| `xs-security.json` role templates and collections | `xs-security.json` | **Freeze** with BTP (ADR-0005) |
| `APP_ADMIN_USERS` / `APP_USER_ROLES` / `APP_USERS_FILE` env role grants | `appUsers.js:380-388` | **Retire.** Replace with a one-time bootstrap: the first SecurityAdmin is created by a CLI seed and recorded in the audit log. Audit F9. |
| `APP_ALLOW_ANY_SAP_USER` | `auth-service.js:298-315` | **Retire** (the mapping governs who can sign in) |
| SoD rules, BusinessAdmin delegation | `separationOfDuties.js:123-414` | **Keep** |
| Four-eyes classification and change requests | `sodGuard.js`, `changeApproval.js` | **Keep**, **change:** atomic claim-apply-audit plus `expiresAt` (G-09) |
| Identity mapping actions | `authorization-service.js:102-201` | **Change:** four-eyes plus no self-mapping (G-10) |
| Audit log | `authorizationAudit.js:93-131` | **Keep**, **change:** mandatory for denials and decisions (G-11) |
| Cache: 250 ms plus shared stamp | `authorizationCache.js:16`; `authorizationAudit.js:120-122` | **Keep.** On a single host the stamp could be dropped, but keeping it costs one read and keeps the design multi-instance-ready. |
| SAP user sync (lease, empty-snapshot abort, lifecycle revoke) | `sapSyncScheduler.js`, `userRoleSync.js` | **Keep**, **change:** lease fails closed and manual trigger takes the lease (G-12) |
| SAP-derived role grants (`source = SAP_SYNC`) | `userRoleSync.js` | **Change:** SAP sync may *propose* role/scope rows (status `PROPOSED`); they become effective only after approval. This keeps the DB as authority while using SAP as input. Your call; see §7. |
| UI permission model (`getPermissions()` → `auth>`) | `AuthService.js:194-217` | **Keep**; **retire** hard-coded lists (G-18) |

## 4. Capability matrix of the target

| Capability | Target design |
|---|---|
| Individual identity mapping | `IdentityMapping` (issuer, subject → SAP user), unique, validity-dated, four-eyes |
| Central role and permission catalogue | Existing catalogue; rights = (Resource × Operation) |
| User-role assignment | `UserRole` with `validFrom`/`validTo`, `source` (MANUAL, SAP_PROPOSED, BOOTSTRAP), `approvedBy` |
| Role-right relationship | `RoleRight` and `RightResource` (existing) |
| Organizational scope | `RoleScope` / `UserScope` on 12 dimensions (`capEnforcer.js:113-127`); per-role narrowing (existing) |
| Validity periods | Existing on every assignment; plus `expiresAt` on change requests |
| Delegated administration | BusinessAdmin on non-privileged roles (existing). Optional: delegation per module/plant by scope on admin roles. |
| Approval workflow | Change request → second SecurityAdmin → atomic apply. Expiry 7 days (proposal; your call). |
| Separation of duties | Existing rules. Business SoD rule set (e.g. create vs approve PO) only if the business adopts one (Stage 4 R2-5). |
| Audit history | `AuthorizationAuditLog`, mandatory, same transaction; retention 365 days (ADR-0002) |
| Revocation | (1) Admin revoke → effective on the next request (stamp). (2) SAP lock/expiry/delete via sync → `SapUserDirectory` blocks the mapping and destroys sessions. Sessions live in the DB, so this also works across a restart. |
| Cache invalidation | Version stamp on every governed write (existing) |
| Multi-instance enforcement | Not required now (single host). Preserved by: stamp, DB sessions, DB throttle, fail-closed lease. |
| Backend authorization | SAP PFCG via the user's own SAP identity; never bypassed by system credentials on user requests (G-03) |

## 5. Request flow (target)

```mermaid
sequenceDiagram
  participant B as Browser
  participant E as Edge (CAP)
  participant M as IdentityMapping
  participant D as SapUserDirectory
  participant A as capEnforcer
  participant S as Service handler
  B->>E: request + session cookie
  E->>E: session → IdP subject (token valid)
  E->>M: subject → SAP user (active?)
  M-->>E: SAP user | none → 403 IDENTITY_NOT_MAPPED
  E->>D: SAP user blocked? → 403
  E->>A: roles (DB, effective now) + scopes
  A->>A: right for (service, operation)? scope ok?
  A-->>S: allowed (or 403 + audit)
  S->>S: call SAP as that SAP user
```

## 6. Migration (summary; detail in roadmap M4/M5)

1. **Shadow.** Run with `hybrid` in a test environment. Log where `database` and `mapped` disagree. Build a comparison report for each user.
2. **Seed and approve.** Create `IdentityMapping` rows for every active user (four-eyes) and `UserRole` rows matching the current effective roles.
3. **Cutover.** Set `APP_USER_ROLE_SOURCE=database`. Rollback is the same variable set back to `mapped`; the code path is kept until the cutover is signed off.
4. **Retire.** Remove `mapped`/`hybrid`, `roleMapping.js`, the env role grants.
5. **IdP.** Switch sign-in to OIDC once SAP principal propagation is proven. The mapping table is already populated by step 2.

**User authorization impact.** No user should gain or lose rights at cutover. The comparison report in step 1 must be empty, or each difference must be explicitly approved.

## 7. Open decisions for you

| # | Question | Options | Recommendation |
|---|---|---|---|
| R-1 | Should SAP sync *grant* roles directly or only *propose* them? | Direct grant (today, dev mode) / Propose + approve | Propose + approve: it matches "authority = app DB, administration centralized" |
| R-2 | Change-request expiry | 7 / 30 days / none | 7 days |
| R-3 | First SecurityAdmin bootstrap | CLI seed / env var at first start only | CLI seed, audited |
