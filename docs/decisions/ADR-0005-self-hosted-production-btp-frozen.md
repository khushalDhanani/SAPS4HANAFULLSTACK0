# ADR-0005: Self-hosted Docker is the production target; BTP frozen

## Status
**Accepted** (2026-12-11) by the repository owner. It was proposed in [ARCHITECTURAL_DECISION_RECORDS.md](../architecture/transformation/ARCHITECTURAL_DECISION_RECORDS.md#adr-0005-self-hosted-docker-is-the-production-target-btp-frozen).

## Context
The repository has two production topologies:

- **SAP BTP:** XSUAA, the Destination service and HANA (`mta.yaml`).
- **Self-hosted Docker:** the stated production platform.

Under `NODE_ENV=production`, CAP required XSUAA JWT and HANA, so the self-hosted stack could only run the development profile. That profile carries mocked users and the dev token issuer (gap G-01). BTP has no NW RFC SDK, and every RFC-based flow needs it.

## Decision
- **Self-hosted Docker is the production target.** It runs with `NODE_ENV=production` plus the CAP profile `selfhosted` (`CDS_ENV=selfhosted`).
- **`srv/common/runtimeMode.js` names the four modes:** `btp`, `selfhosted`, `development` and `test`.
- **Production hardening applies whenever `NODE_ENV=production`.** Checks that exist only because of BTP ask `isBtp()`.
- **BTP is frozen.** `mta.yaml`, `xs-security.json` and `app/router/` stay as they are, for reference. They get no new features and are not a supported production target.

## Consequences
In the `selfhosted` profile (`package.json` `cds.requires`):

- **Auth:** `kind: custom`, implemented in `srv/auth/selfHostedAuth.js`. Only a valid SAP session cookie signs a user in; everything else is anonymous.
- **Database:** PostgreSQL 18 in the same Compose stack (repository owner, 2026-12-17: remove SQLite completely). It replaced
  SQLite at `/home/node/data/db.sqlite`; `sapserver` completed the cutover on `2026-12-17` via [`postgresql.md`](../deployment/postgresql.md).
- **Roles:** come from the app database (`APP_USER_ROLE_SOURCE` defaults to `database`).
- **SAP connection:** comes from local settings (`S4_DESTINATION_URL`, `S4_CLIENT`) and the RFC settings.
- **`LOCAL_AUTH_SECRET`:** optional; strength-checked when set.
- **`ENABLE_DEV_TOKEN_ISSUER` and the other dev flags:** still refused.

Follow-up changes (checked 2026-12-25):

- **AGENTS.md: done.** "Security and environment rules" names the self-hosted Docker stack; BTP bindings apply only to the frozen setup.
- **Compose file and image: open.** `docker-compose.yml` and `Dockerfile` run the self-hosted production stack. A single compose file and image is not reached: `compose.yaml`, `compose.sap-dev.yaml`, `docker-compose.dev.yml` and the other Dockerfiles still exist.

## Rejected
- **Support both topologies equally:** this doubles the configuration surface, which has already drifted.
- **BTP primary:** this contradicts the stated production platform, and BTP has no RFC SDK.
