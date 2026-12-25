# Self-hosted deployment architecture

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Target:** one Linux host, Docker Compose, short downtime acceptable (CONFIRMED by you).

## 1. Current problems (evidence)

| Problem | Evidence | Gap |
|---|---|---|
| Image and compose default to `production`, which the standalone stack cannot run; operators switch to `development` (mocked auth, local login) | `Dockerfile:33-36`, `docker-compose.yml:29-32`, `docs/deployment/docker.md:249` | G-01 |
| Two topologies, 3 compose files, 5 Dockerfiles, 2 Docker guides | `compose.yaml`, `docker-compose.yml`, `docker-compose.dev.yml`, `compose.sap-dev.yaml`; `Dockerfile`, `Dockerfile.dev`, `docker/cap/Dockerfile`, `docker/approuter/Dockerfile`, `app/router/Dockerfile`; `docs/DOCKER.md`, `docs/deployment/docker.md` | G-13 |
| `app/router/Dockerfile` cannot build from a clean checkout (`npm ci`, lockfile ignored) | `app/router/Dockerfile:12-13`, `.gitignore:3` | G-13 |
| No CSP; HSTS only at Caddy | `server.js:108-125`, `docker/proxy/Caddyfile:15` | G-13 |
| No SIGTERM handling in `server.js` (only dumb-init in the root image) | `Dockerfile:73` | G-13 |
| Backup tars `.env` and certs unencrypted, path hard-coded | `backup.sh` | G-13 |
| In-memory session, CSRF and throttle state | `sapSessionStore.js:88`, `csrf.js:23`, `loginThrottle.js:45` | G-02 |
| No Docker build in CI | `.github/workflows/ci.yml` | G-23 |

**What is already good and stays:**
- Non-root user.
- `cap_drop: [ALL]`, `no-new-privileges`, `read_only` + tmpfs (`compose.yaml`).
- Log rotation.
- `restart: unless-stopped`.
- The NW RFC SDK is mounted, not baked in (`.dockerignore:25-27`).
- Caddy blocks `/health*` from outside (`docker/proxy/Caddyfile:24-27`).

## 2. Target topology

```mermaid
flowchart LR
  inet((Users / LAN)) -->|443| caddy
  subgraph host[Linux host]
    subgraph net_edge[network: edge]
      caddy[caddy:2<br/>TLS certs · HSTS · CSP · /health* blocked<br/>request size + rate limits]
    end
    subgraph net_app[network: app internal]
      cap[cap: one image<br/>CAP srv + built UI5 static<br/>non-root · read_only · cap_drop ALL]
      bkp[backup: host cron<br/>pg_dump → age encrypt → off-host]
    end
    caddy --> cap
    cap --- data[(PostgreSQL 18<br/>volume: postgres-data)]
    bkp --- data
    cap --- sdk[/ro bind: NW RFC SDK + SAP CommonCryptoLib for SNC/]
    cap --- sec[/ro: /run/secrets/*/]
  end
  cap -->|HTTPS OData| s4[S/4HANA client 220]
  cap -->|RFC / SNC| s4
  idp[Corporate IdP] -. OIDC .- cap
```

## 3. Components

| Concern | Target |
|---|---|
| Reverse proxy | Caddy (keep `docker/proxy/Caddyfile`). TLS with company certificates or ACME. Adds HSTS, a CSP (UI5 CDN allowlist or self-hosted UI5), `X-Frame-Options`, request-body limit, basic rate limit. Compression off for the SSE AI stream (as today). |
| HTTPS | Terminated at Caddy. CAP sees the proxy only (`TRUST_PROXY_HOPS=1`). `isHttpsRequest` honours `X-Forwarded-Proto` only when trust proxy is set. |
| CAP isolation | CAP port not published on the host. Internal network only. No approuter: the approuter is an XSUAA component, and the target uses OIDC validated in CAP. |
| Fiori hosting | The built UI5 app (`app/fiori-app/dist`) is served as static files by CAP from the same image. The UI5 runtime comes from the CDN (today, `index.html:10`) or is vendored for offline hosts; your call. |
| Runtime profile | CAP profile `[selfhosted]` (`NODE_ENV=production`, `CDS_ENV=selfhosted`):<br/>- `db: postgres` (`saps4hana-postgres`, volume `postgres-data`)<br/>- `auth`: OIDC (target), or hardened SAP login (interim)<br/>- Production guards on, dev issuer off, mocked users off. |
| Environment management | One `.env` (non-secret settings), from `.env.docker.example`. Secrets only as files. |
| Secrets | Docker secrets or files in `/run/secrets`, mode 0400. Contents: session/encryption key, CSRF secret, OIDC client secret, technical-user credentials, SMTP (AGENTS.md exception), SNC PSE. No secret in env vars where the library accepts a file. |
| Persistent volume | `postgres-data`, a named volume for PostgreSQL 18. Nothing else writable except tmpfs. |
| Database backup | See [persistence §4](PERSISTENCE_OWNERSHIP_ARCHITECTURE.md): encrypted, off-host, restore drill. |
| SAP RFC SDK | Mounted read-only (`SAPNWRFC_HOME`); version pinned in docs. Licence prevents baking it into the image (INFERRED from the current `.dockerignore` choice). Add CommonCryptoLib for SNC when principal propagation is enabled. |
| SAP connectivity | Direct from the host network to S/4 (no Cloud Connector). Outbound only. Firewall rule for Gateway HTTPS and RFC ports (**Not verified**). |
| Health checks | Container healthcheck on `/health/live`. Readiness `/health/ready` (DB). `/health/dependencies` internal only. |
| Container security | Keep the `compose.yaml` hardening. Pin base image by digest. Image scan in CI (Trivy or Grype; new tool, needs justification). SBOM. |
| Logging | JSON logs (`cds.log` format `json`); Docker `json-file` rotation (kept) or shipping to the company log stack. Credentials masked (`srv/common/logger.js`, kept). |
| Monitoring | `/metrics` (Prometheus format) on the internal network: request rate, latency, SAP call latency by channel, `TransactionAttempt` outcomes, UNCERTAIN count, sync lag. New dependency (`prom-client`) needs justification at implementation time. |
| Restart and recovery | `restart: unless-stopped`. SIGTERM handler closes RFC pools and finishes in-flight requests (deadline 20 s). On start: schema deploy. UNCERTAIN attempts stay for an operator to reconcile by hand (`docs/runbooks/rollback-and-reconciliation.md` §6.7); the background reconciler is deferred. |
| Upgrades (rolling) | Not required (single host). Procedure:<br/>1. Pull the new tag.<br/>2. Take a backup.<br/>3. `docker compose up -d`, which recreates CAP.<br/>4. Run a smoke test.<br/>Expected downtime: seconds to a minute. |
| Rollback | Re-deploy the previous image tag. Restore the backup only if the schema changed in a non-additive way (§5 of the persistence doc keeps changes additive within a release). |

## 4. Files: target vs. today

| Today | Target |
|---|---|
| `docker-compose.yml` (standalone) | **Becomes** the production `compose.yaml` (caddy + cap + backup) |
| `compose.yaml` (BTP-like with bindings) | Retire for production. Keep its hardening settings in the new file. |
| `docker-compose.dev.yml`, `compose.sap-dev.yaml`, `Dockerfile.dev` | One `compose.dev.yaml` override |
| `Dockerfile`, `docker/cap/Dockerfile` | One `Dockerfile` (multi-stage; dumb-init; healthcheck) |
| `docker/approuter/*`, `app/router/Dockerfile` | Retire for self-hosted (approuter only for BTP, which is frozen) |
| `docs/DOCKER.md`, `docs/deployment/docker.md` | One guide (`docs/deployment/docker.md`) |
| `backup.sh`, `healthcheck.sh` | A backup job in compose; the healthcheck lives in the Dockerfile |

## 5. BTP (ADR-0005)

**Facts:**
- The BTP path is maintained in CI (`mbt build`).
- It cannot run RFC (the SDK buildpack is commented out, `mta.yaml:18-25`).
- It sends RFC as the technical user, which contradicts your identity decision.
- Maintaining two production topologies has already caused drift (approuter variants, db kinds, auth kinds).

**Recommendation:** freeze BTP.
- Keep `mta.yaml`, `xs-security.json` and `app/router/` unchanged for reference.
- Remove `mbt build` from the PR gate once the self-hosted image build is in CI.
- AGENTS.md "Security and environment rules" must be amended by you to name the self-hosted secret mechanism instead of BTP bindings. This document does not change AGENTS.md.

If BTP is needed again, it becomes a separate deployment profile with its own ADR. It must not be mixed into the self-hosted configuration.

## 6. Complexity and risk

| Change | Complexity | Risk |
|---|---|---|
| Self-hosted production profile + guard | M | M: sign-in changes for users (interim login stays available) |
| Consolidate compose/Dockerfiles | M | L |
| CSP | S | M: UI5 needs `unsafe-eval` unless CSP-ready modules are used. Must be tested with the full E2E suite. |
| SIGTERM, backup, CI image build | S | L |
