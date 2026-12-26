# ADR-0005: Self-hosted Docker is the only production target

## Status
**Accepted** (2026-12-11) by the repository owner. On 2026-12-26 the owner decided to delete the SAP BTP setup, which
this decision had first kept as frozen files. It exists only in the Git history.

## Context
The repository had two production topologies: SAP BTP and self-hosted Docker, the stated production platform. BTP has no
SAP NW RFC SDK, and every RFC-based flow needs it. Keeping both had already let their settings drift apart.

## Decision
- **Self-hosted Docker is the only production target.** It runs with `NODE_ENV=production` plus the CAP profile
  `selfhosted` (`CDS_ENV=selfhosted`). The server refuses to start in production without that profile.
- **`srv/common/runtimeMode.js` names the three modes:** `selfhosted`, `development` and `test`.
- **Production hardening applies whenever `NODE_ENV=production`.**

## Consequences
In the `selfhosted` profile (`package.json` `cds.requires`):

- **Auth:** `kind: custom`, implemented in `srv/auth/selfHostedAuth.js`. Only a valid SAP session cookie signs a user in; everything else is anonymous.
- **Database:** PostgreSQL 18 in the same Compose stack ([`postgresql.md`](../deployment/postgresql.md)).
- **Roles:** come from the app database (`APP_USER_ROLE_SOURCE` defaults to `database`).
- **SAP connection:** comes from environment settings (`S4_DESTINATION_URL`, `S4_CLIENT`) and the RFC settings.
- **`LOCAL_AUTH_SECRET`:** optional; strength-checked when set.
- **`ENABLE_DEV_TOKEN_ISSUER` and the other development flags:** refused.

## Rejected
- **Support both topologies equally:** this doubles the configuration surface, which has already drifted.
- **BTP primary:** this contradicts the stated production platform, and BTP has no RFC SDK.
