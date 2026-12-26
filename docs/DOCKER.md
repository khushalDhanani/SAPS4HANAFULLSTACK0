# Docker quick start

The full guide is [`docs/deployment/docker.md`](deployment/docker.md): TLS proxy, database, backups and updates.

## Self-hosted production

```bash
cp .env.docker.example .env      # then set the SAP connection; never commit this file
docker compose -f docker-compose.yml --profile tls up -d --build
docker compose -f docker-compose.yml ps
```

- `docker-compose.yml` always runs `NODE_ENV=production` with `CDS_ENV=selfhosted`; `.env` cannot change that.
  Never use `NODE_ENV=development` on a server: it enables development users.
- Port 4004 is open on the machine itself only. Users come in through the TLS proxy.
- The SAP connection user (`S4_USERNAME`) and its password (`S4_PASSWORD`) are refused on the login screen; users sign
  in with their own SAP user and password ([`sign-in-and-roles.md`](architecture/sign-in-and-roles.md)).

## Development with live reload

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

`./srv`, `./app` and `./db` are mounted into the container. For development on your own machine only.
Sign-in needs `ENABLE_DEV_TOKEN_ISSUER=true` and a random `LOCAL_AUTH_SECRET` of 32 characters or more in `.env`.
