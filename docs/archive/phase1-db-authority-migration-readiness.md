> **Archived / Superseded (2026-12-17):** Historical 2026-12-09 readiness snapshot. Production now runs `APP_USER_ROLE_SOURCE=database` in `selfhosted` mode ([ADR-0005](../decisions/ADR-0005-self-hosted-production-btp-frozen.md), [sign-in-and-roles.md](../architecture/sign-in-and-roles.md)).

# Phase 1 — Database authority migration readiness

**Review date:** 2026-12-09  
**Status:** Repository preparation only — production remains in `mapped`; no assignment backfill, database write, SAP call, or deployment was performed.  
**Readiness:** **BLOCKED** for target migration until identity, assignment, scope, and database evidence is reviewed.

## Executive summary

The repository has a database authorization catalogue, a database enforcement path, identity mapping, grant/revoke history, and test coverage for the static policy. That proves the application has a migration target. It does not prove that the target database contains correct user assignments or that the configured SAP identity and scopes can be reconciled. Do not enable database authority in production based on repository role mappings alone.

The current source has these role modes in [capEnforcer.js](../../srv/auth/authorization/capEnforcer.js):

- `mapped`: role claims are mapped to active database catalogue roles; this remains the production default.
- `hybrid`: mapped and database roles are combined. This can broaden the role set and is not database authority.
- `database`: the database `UserRole` set is authoritative. An unresolved identity or unavailable authorization data fails closed; it does not fall back to mapped roles.

`APP_USER_ROLE_SOURCE` supports an explicit mode override. It was not changed during this review.

## Repository permission catalogue reconciliation

The six seed CSVs under [srv/authorization/seed](../../srv/authorization/seed) contain the following static definitions:

| Catalogue entity | Seed rows |
|---|---:|
| Module | 8 |
| Role | 14 |
| Resource | 59 |
| Right | 33 |
| RightResource | 64 |
| RoleRight | 122 |

The repository scan found zero duplicate keys in those seed files and zero orphaned `RoleRight` or `RightResource` links. This is a static seed check; it does not assert the contents of a deployed database.

The policy source is [permissions.json](../../srv/auth/permissions.json). Tests reconcile service/action permissions with CDS `@requires`, the database seed catalogue, the UI metadata, and the XSUAA templates. The database enforcement path evaluates database `RoleRight` → `Right` → `RightResource` records. Existing database contents may have administrator changes or audited revocations and must not be overwritten with seed defaults. [catalogueSeed.js](../../srv/authorization/catalogueSeed.js) documents and implements additive, ledger-aware catalogue seeding.

**Target catalogue status:** deployed rows, runtime grants/revocations, orphaned target links, and differences from these seed definitions are **UNKNOWN**. Do not auto-repair them as part of backfill.

## Local workspace SQLite snapshot — read-only

The repository config points the local SQLite profile to `db.sqlite` ([package.json](../../package.json)); that workspace file was opened using Node `DatabaseSync` with `readOnly: true`. The following are aggregate local-workspace counts only, not production, Linux-host, or SAP evidence. No principal IDs, SAP usernames, or row contents were emitted.

| Local data | Aggregate result |
|---|---:|
| `UserRole` — ACTIVE / MANUAL | 4 |
| `UserRole` — ACTIVE / SAP_SYNC | 366 |
| `UserRole` — REVOKED / MANUAL | 1 |
| `UserRole` — REVOKED / SAP_SYNC | 321 |
| Distinct principals with ACTIVE `UserRole` | 157 |
| Active principals with multiple roles | 106 |
| ACTIVE assignments effective by current validity dates | 370 / 370 |
| Duplicate effective assignment keys (principal, role, source, SAP system, client) | 0 |
| Active assignments referencing an unknown role | 0 |
| `PrincipalIdentityMap` rows | 0 |
| `RoleScope` rows | 0 |
| `UserScope` — ACTIVE / SAP_SYNC | 3,211 |
| `UserScope` — REVOKED / SAP_SYNC | 2,072 |
| Authorization audit rows | 1,810 |

Additional aggregate integrity checks on the same local file found:

- All 3,211 active `UserScope` rows are effective by their current validity windows and role-bound; none are global/unbound.
- There are zero duplicate effective `UserScope` keys, zero active scope rows with a missing active role assignment, and zero role-bound scope rows referencing an unknown role.
- Active `UserRole` and `UserScope` rows have no missing grant timestamp, grant actor, or grant reason.
- Of 322 revoked `UserRole` rows, one lacks `revokeReason`; all have revocation timestamp and actor. All 2,072 revoked `UserScope` rows have revocation timestamp, actor, and reason.

These counts show that the local database has active assignments and user scopes to investigate, but they do not validate those rows against live SAP or establish that this file is the target Linux server's database. The empty `PrincipalIdentityMap` does not establish a defect for the self-hosted SAP-session path, which can use the server-created SAP logon principal; an external identity subject would still need an approved active mapping before database mode could resolve it. Local `RoleScope` is empty, so verify whether the role-bound `UserScope` rows encode the intended scope policy before any local database-authority cutover. The scope resolver's per-role selection and clamping behavior is documented in [scopeResolver.js](../../srv/auth/authorization/scopeResolver.js). No row was changed.

## Identity, assignment, and scope evidence

The related [read-only assignment comparison](roles-rights-assignment-comparison.md) records the repository role map and scope snapshot and explicitly has no user-level target assignment list. Required evidence before generating any `UserRole` rows:

1. Deployed XSUAA role-collection memberships, with stable external subjects and environment identity.
2. SAP PFCG assignments with validity dates and the SAP system/client identified.
3. Effective self-hosted overrides (`APP_ADMIN_USERS`, `APP_USER_ROLES`, and mounted `APP_USERS_FILE`) reviewed through a secure path.
4. Current effective plant/warehouse scopes and the target database's existing `RoleScope` and `UserScope` rows.
5. An approved mapping from each verified source subject to one active `PrincipalIdentityMap` record and canonical `UserRole.principalId`.
6. A target database export of active, expired, revoked, and historical assignments, plus the database engine/version and migration constraints.

The current code requires exactly one active external identity mapping in database mode. It rejects unresolved/ambiguous identities and does not use email as a key. It also rejects duplicate active assignment keys while reading/upserting, but **there is no database-enforced race-safe uniqueness constraint**. Concurrent duplicate creation therefore remains a migration blocker; the target-specific constraint must preserve revoked history and be designed for the actual database engine.

No user-level identity or assignment is inferred from this aggregate. The local counts above are not a user-level migration manifest and are not compared with XSUAA, SAP PFCG, live environment overrides, or the Linux host. No row-level assignment or scope was inferred from a role template, SAP role name, test fixture, or aggregate count.

## Permission catalogue reconciliation procedure

After target exports are available, compare rather than replace:

1. Compare deployed `Module`, `Role`, `Resource`, and `Right` rows to the reviewed repository catalogue; flag unknown, duplicate, and missing codes.
2. Compare `RoleRight` and `RightResource` links separately. Preserve audited revocations and administrator-owned rows; do not reseed a populated catalogue as a reset mechanism.
3. Compare every permission resource and action to the current CAP service model and `@requires` policy. Treat missing mappings as deny and review any permission that would broaden existing access.
4. Check all referenced role/right/resource keys resolve and report duplicate active grants by principal, role, source, SAP system, and client.
5. Produce a row-level difference report for SecurityAdmin review. Apply corrections only through the approved migration transaction, with audit persistence required.

The static zero-orphan/zero-duplicate result above is not a substitute for this target comparison.

## Backfill, shadow, pilot, cutover, and rollback gates

### Backfill preparation — no writes

- Export and checksum target inputs through a controlled, read-only process; keep secrets and unnecessary employee data out of Git and reports.
- Resolve and review identities first. Exclude missing, unverified, inactive, or ambiguous principals.
- Derive least-privilege business roles from approved assignments. Do not copy `Admin` privileges into `SecurityAdmin`, and do not infer a database grant from an XSUAA template or an aggregate SAP count.
- Preserve `source`, SAP system/client, validity, grant/revoke metadata, and historical revoked rows. Generate a dry-run manifest with counts and per-principal differences for review.
- Validate duplicates and effective dates against the actual target DB design before applying any backfill.

### Shadow comparison — not currently running for migration

The repository contains `AuthorizationEngine` shadow mode and `createShadowMiddleware`, but repository search finds no production registration of that observer. The existing `CAP_SCOPE_ROW_MODE=shadow` path concerns missing organizational fields in result rows; it is not a comparison of mapped versus database user-role authority. No deployed migration shadow comparison or result set exists.

Before a pilot, wire a privacy-safe observer in a non-production environment and compare the same authenticated request against mapped and database decisions, including identity resolution, assignment validity, permissions, and scope. Record aggregate allow/deny/mismatch counts and a protected correlation reference; do not let the observer change the live decision. Review every unexpected allow/deny and resolve the cause before enforcement.

### Pilot and cutover — gated

1. Complete the identity, assignment, catalogue, scope, duplicate, and audit reconciliation above.
2. Run negative authorization tests and existing business-flow regressions on a non-production copy; confirm database failures deny and never fall back to mapped roles.
3. Choose a small, reviewed pilot cohort with known assignments and scopes. Capture a pre-change database backup and the current role-source configuration.
4. Start the pilot in `database` mode only after explicit deployment approval. Monitor denied requests, unresolved identities, database failures, audit persistence, and cross-instance revocation behavior.
5. Expand only after the pilot's business outcomes and audit records are reviewed and signed off.

No production cutover is authorized by this document.

### Rollback — prepared, not executed

If a pilot causes unexpected denials or authorization-data failures, restore the previously recorded production setting to `APP_USER_ROLE_SOURCE=mapped` through the normal deployment/configuration process and restart/roll back the application release as required. Preserve the database assignments and audit history for diagnosis; do not delete or reverse them automatically. Verify protected API behavior after rollback. No rollback or configuration change was performed during this review.

## Verification matrix

| Area | Repository evidence | Target status |
|---|---|---|
| Database role/permission catalogue | Six seed files and catalogue consistency tests; local `db.sqlite` counts match the seed counts | Linux/production target data **UNKNOWN** |
| Canonical identity | `PrincipalIdentityMap` model and exactly-one-active lookup; local table has zero rows | External identity mappings on target **UNKNOWN** |
| User-role assignments | Local `db.sqlite` has 370 ACTIVE and 322 REVOKED rows, 157 ACTIVE principals; no duplicate effective keys found | Linux/production per-user rows and SAP justification **UNKNOWN** |
| Scope | Local `RoleScope` is empty; `UserScope` has 3,211 ACTIVE and 2,072 REVOKED SAP_SYNC rows | Whether local/target scope matches current business policy **NOT VERIFIED** |
| Duplicate protection | Reader/upsert ambiguity checks | Concurrent database uniqueness **NOT IMPLEMENTED** |
| Cross-instance cache | Shared `AuthorizationPolicy` version stamp plus 250 ms fallback | Target database latency **NOT VERIFIED** |
| Audit | Read-only `AuditLogs`; successful authorization changes require durable audit | CAP API integration blocked by loopback `EPERM` in this sandbox |
| Migration shadow | Observer implementation and unit coverage | Not wired for production migration; no comparison run |

## Recommended next action

Obtain the Linux target database engine/version and read-only exports for identity mappings, assignments, catalogue, and scopes. Reconcile those exports separately from the local snapshot and design a history-safe uniqueness constraint for that engine. Review the local `UserScope` rows and missing `RoleScope` before any local database-mode test. Keep production `mapped` until the differences, shadow results, pilot, negative tests, and rollback readiness are reviewed.
