# SAP S/4HANA Full-Stack Platform

A SAPUI5/Fiori application and SAP CAP service layer for business workflows that integrate
with SAP S/4HANA through adapters in `srv/integration/s4hana/`. The repository includes
MM, WM, LE, SD, PM, and AI service areas, automated tests, and deployment files.

**Production target: self-hosted Docker. SAP BTP is frozen**, its files are kept for reference only
([ADR-0005](docs/decisions/ADR-0005-self-hosted-production-btp-frozen.md)).

## Project at a glance

| Area | Location | Purpose |
| --- | --- | --- |
| Fiori application | `app/fiori-app/` | SAPUI5 views, controllers, routing, and user experience |
| CAP services | `srv/` | HTTP/OData APIs, authorization, validation, and orchestration |
| S/4HANA integration | `srv/integration/s4hana/` | Technical clients, adapters, and SAP payload mappings |
| Persistence | `db/` | App data: authorization store, PM notification audit, admin monitoring ([ADR-0002](docs/decisions/ADR-0002-application-data-classes.md)); [PostgreSQL](docs/deployment/postgresql.md) (HANA HDI only on the frozen BTP setup) |
| Deployment | `docker-compose.yml`, `Dockerfile`, `docker/` | Self-hosted Docker stack (production target) |
| App configuration | `config/role-map.json`, `config/role-scope.json`, `config/schema/` | Viewer role overrides with their plants and warehouses, and purchase order rules; used in production |
| BTP configuration (frozen) | `config/connectivity/`, `config/destinations/`, `mta/`, `mta.yaml`, `xs-security.json` | Destination/Connectivity templates, deployment topology, and XSUAA roles |
| Tests | `test/` | Unit, integration, and end-to-end tests with controlled fixtures |

## Business areas

- **Materials Management:** Purchase order worklist, value helps, draft creation, and activation.
- **Warehouse Management:** Handling units, packing instructions, quarantine labels, and MIB labels.
- **Logistics Execution:** Outbound delivery workflows.
- **Sales and Distribution:** Sales inquiries, sales orders, customer invoices, and returns.
- **Financial Accounting:** no separate service; customer invoices show their accounting transfer and journal entry number (SD).
- **AI assistance:** CAP chat actions and streaming backed by the configured AI provider.

These describe application areas in the repository. They do not establish that a particular
SAP service is active or supports a write operation. Before implementing SAP transactions,
follow the [SAP API discovery rules](AGENTS.md#sap-api-discovery--non-negotiable-protocol).

## Architecture

```mermaid
flowchart LR
    UI["SAPUI5 / Fiori<br/>app/fiori-app"] -->|HTTP / OData| CAP["CAP APIs and workflows<br/>srv/"]
    CAP --> ADAPTER["S/4HANA adapters<br/>srv/integration/s4hana/"]
    ADAPTER -->|OData / RFC| SAP["SAP S/4HANA"]
    CAP --> DB["CAP persistence<br/>db/: authorization store, PM audit, monitoring"]
    CAP --> AI["AI provider client<br/>SAP AI Core or configured provider"]
```

Keep presentation, business orchestration, persistence, and S/4HANA technical calls within
their repository boundaries. The detailed rules are in [AGENTS.md](AGENTS.md).

## Requirements

- Node.js 22 or later, as declared in `package.json` and used by CI.
- npm.
- For the production stack: Docker with Compose; for RFC-based functions also the licensed SAP NW RFC SDK on the host.
- Only for the frozen BTP setup: the Cloud MTA Build Tool (`mbt`) and the relevant Cloud
  Foundry tooling and access.
- For SAP-backed workflows: valid SAP connection settings in the local or server environment file.

## Local setup

Install dependencies from both lockfiles:

```sh
npm ci
npm --prefix app/fiori-app ci
```

For local SAP connections, review `.env.example` and create `.env.local` with only the values
needed for your environment. The local server loads `.env.local` when present. Keep credentials
out of source control; the self-hosted server reads its values from a `.env` file that exists only there.

Start the database (Docker; set the two password lines described in `.env.example` first), then the CAP application and
UI5 development integration:

```sh
docker compose -f docker-compose.yml up -d postgres
npm run watch
```

The local Fiori app is served at `http://localhost:4004/fiori-app/webapp/index.html`. The health
endpoint is `http://localhost:4004/health` (also `/health/live`, `/health/ready` and `/health/dependencies`). SAP-backed operations require working connection
configuration and appropriate authorization.

To run the UI5 development server separately:

```sh
npm --prefix app/fiori-app start
```

## Tests and checks

Docker must be running: Jest and the browser tests start a throwaway PostgreSQL container. Use the scripts defined in
`package.json` and `app/fiori-app/package.json`:

| Command | Check |
| --- | --- |
| `npm test` | Full Jest suite |
| `npm run test:unit` | Unit tests |
| `npm run test:integration` | Integration tests |
| `npm run test:e2e` | Playwright browser E2E suites (needs a running server; coverage in `docs/e2e-coverage-matrix.md`) |
| `npm run lint` | Root ESLint |
| `npm --prefix app/fiori-app run lint` | UI5 lint |
| `npm --prefix app/fiori-app run build` | UI5 production build |
| `npm run validate:mta` | Validate the base MTA descriptor |

The configured [GitHub Actions workflow](.github/workflows/ci.yml) runs root and UI5 lint,
the Jest suite, the UI5 build, and base MTA validation. It runs on pushes to `main`,
pull requests targeting `main`, `development` or `feature01`, and manual dispatch. Check the latest workflow
run for current validation results.

## SAP integration and security

- S/4HANA communication belongs in `srv/integration/s4hana/`; UI code calls CAP APIs only.
- Do not infer create capability from a service name, activation, or successful GET. Verify
  the actual system's metadata and operation, and prove persistence as required by
  [AGENTS.md](AGENTS.md#sap-api-discovery--non-negotiable-protocol).
- Never commit credentials, service keys, tokens, or environment-specific connection values.
- Self-hosted: users sign in with their SAP login; connection settings come from the server's `.env`.
- BTP (frozen): configuration uses Destination, Connectivity, and XSUAA bindings. Environment
  extensions are under `mta/extensions/dev/`, `test/`, and `prod/`.
- `docs/sap-metadata-reference/creatable-services.xlsx` is generated. Follow the regeneration steps in `skills/sap-s4hana-api-discovery/SKILL.md`; do not
  edit the workbook manually.

## Deployment

Self-hosted Docker (production target): follow the "Standalone stack" section of [`docs/deployment/docker.md`](docs/deployment/docker.md) for the server's
`.env`, certificates, RFC SDK, TLS proxy and database backup. The stack is defined in `docker-compose.yml`.

### BTP build (frozen)

```sh
npm run validate:mta
npm run build:mta
```

The build uses `mta.yaml` and packages the CAP service, Fiori application, and HDI artifacts.
Review the appropriate environment extension before preparing a deployment. MTA validation
does not verify live SAP connectivity, destination credentials, or backend transaction support.

## Repository guide

| Path | Contents |
| --- | --- |
| `srv/mm/`, `srv/wm/`, `srv/le/`, `srv/sd/`, `srv/pm/`, `srv/ai/` | CAP domain services and handlers |
| `srv/integration/s4hana/` | S/4HANA clients and adapters |
| `db/` | CDS model of the app's own data: authorization, sessions, audit, SAP write attempts, supplier drawings, monitoring ([ADR-0002](docs/decisions/ADR-0002-application-data-classes.md)) |
| `app/fiori-app/webapp/modules/` | Fiori business-area modules |
| `test/unit/`, `test/integration/`, `test/e2e/` | Automated test suites |
| `docs/` | Architecture, SAP discovery evidence, decisions, and runbooks |
| `skills/` | Project agent skills; see [the skill catalog](skills/README.md) |
| `WORKSTATUS.md` | Work history, validation results, blockers, and next steps |
