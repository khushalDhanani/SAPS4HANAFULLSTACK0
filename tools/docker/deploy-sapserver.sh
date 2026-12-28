#!/usr/bin/env bash
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/sap}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
TARGET_SHA="${TARGET_SHA:?TARGET_SHA must be set}"

if [ ! -d "$DEPLOY_DIR/.git" ]; then
  echo "ERROR: $DEPLOY_DIR is not a git repository" >&2
  exit 1
fi

cd "$DEPLOY_DIR"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "ERROR: $DEPLOY_DIR has modified tracked files; aborting deploy" >&2
  git status --short
  exit 1
fi

# Before anything changes: a new version may upgrade the database schema when it starts.
echo "Backing up $DEPLOY_DIR..."
if ! BACKUP_ROOT="$PWD" ./backup.sh; then
  echo "ERROR: backup failed; nothing was deployed" >&2
  exit 1
fi

PREV_SHA="$(git rev-parse HEAD)"
PREV_BRANCH="$(git rev-parse --abbrev-ref HEAD || true)"
PREV_HEALTH="$(docker inspect --format '{{.State.Health.Status}}' saps4hana-backend 2>/dev/null || echo 'unknown')"
PREV_IMAGE=""
if [ "$PREV_HEALTH" = "healthy" ]; then
  PREV_IMAGE="$(docker inspect --format '{{.Image}}' saps4hana-backend 2>/dev/null || true)"
  if [ -n "$PREV_IMAGE" ]; then
    docker tag "$PREV_IMAGE" saps4hana-fullstack:before-update
  fi
fi

rollback() {
  echo "Deploy failed; rolling back $DEPLOY_DIR to $PREV_SHA..." >&2
  git reset --hard "$PREV_SHA" || true
  if [ -n "$PREV_BRANCH" ] && [ "$PREV_BRANCH" != "HEAD" ]; then
    git checkout "$PREV_BRANCH" || true
  fi
  if [ -n "$PREV_IMAGE" ]; then
    docker tag "$PREV_IMAGE" saps4hana-fullstack:latest || true
  fi
  docker compose -f docker-compose.yml --profile tls up -d --no-build --force-recreate backend proxy || true
  docker compose -f docker-compose.yml logs --tail 50 backend || true
  exit 1
}

echo "Deploying $TARGET_SHA ($DEPLOY_BRANCH) to $DEPLOY_DIR (previous: $PREV_SHA)..."
git fetch origin
git checkout "$DEPLOY_BRANCH"
git merge --ff-only "$TARGET_SHA"

if ! docker compose -f docker-compose.yml --profile tls up -d --build backend; then
  rollback
fi

READY_OK=0
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4004/health/ready | grep -q '"UP"'; then
    READY_OK=1
    break
  fi
  sleep 2
done

if [ "$READY_OK" -ne 1 ]; then
  echo "ERROR: backend /health/ready did not return UP within 60s" >&2
  rollback
fi

SERVER_NAME_VAL="$(grep -E '^SERVER_NAME=' .env | cut -d= -f2- || true)"
if [ -n "$SERVER_NAME_VAL" ]; then
  if ! docker run --rm -e SERVER_NAME="$SERVER_NAME_VAL" \
      -v "$PWD/docker/proxy/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -v "$PWD/certs:/run/certs:ro" \
      caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile; then
    echo "ERROR: Caddyfile validation failed" >&2
    rollback
  fi
  if ! docker compose -f docker-compose.yml --profile tls up -d --force-recreate --no-deps proxy; then
    rollback
  fi
  HTTPS_STATUS="000"
  for _ in $(seq 1 15); do
    HTTPS_STATUS="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$SERVER_NAME_VAL:443:127.0.0.1" "https://$SERVER_NAME_VAL/health" || true)"
    if [ "$HTTPS_STATUS" = "404" ]; then
      break
    fi
    sleep 1
  done
  if [ "$HTTPS_STATUS" != "404" ]; then
    echo "ERROR: expected HTTPS /health status 404, got $HTTPS_STATUS" >&2
    rollback
  fi
fi

docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
echo "Deploy complete: $DEPLOY_DIR is now at $(git rev-parse --short HEAD)."
