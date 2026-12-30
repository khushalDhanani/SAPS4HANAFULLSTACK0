#!/bin/bash
# Smoke test of the self-hosted production image (ADR-0005), without SAP and without secrets: the S/4 host is a
# reserved .invalid name, so no SAP call can leave the container. Used by CI (.github/workflows/ci.yml, job docker-image)
# and by hand after a build: tools/docker/smoke-selfhosted.sh saps4hana-fullstack:latest
set -uo pipefail
image=${1:?usage: smoke-selfhosted.sh <image>}
name=smoke-selfhosted-$$
fails=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails + 1)); fi; }
cleanup() { docker rm -f "$name" "$name-dev" "$name-db" >/dev/null 2>&1; docker network rm "$name" >/dev/null 2>&1; }
trap cleanup EXIT

docker network create "$name" >/dev/null
db_password=smoke$RANDOM$RANDOM
docker run -d --name "$name-db" --network "$name" --network-alias postgres --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=saps4hana -e POSTGRES_DB=saps4hana -e POSTGRES_PASSWORD="$db_password" postgres:18 >/dev/null
for _ in $(seq 1 60); do docker exec "$name-db" pg_isready -q -h 127.0.0.1 -U saps4hana && break; sleep 1; done

docker run -d --name "$name" --network "$name" -e CDS_REQUIRES_DB_CREDENTIALS_PASSWORD="$db_password" --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1::4004 \
  -e S4_DESTINATION_URL=https://s4.example.invalid:443 -e S4_CLIENT=100 -e LOCK_POLL_INTERVAL_SEC=0 "$image" >/dev/null
port=$(docker port "$name" 4004/tcp | head -1 | sed 's/.*://')
base=http://127.0.0.1:$port
for _ in $(seq 1 60); do curl -fs -o /dev/null "$base/health" && break; sleep 1; done

check "health" "$(curl -s -o /dev/null -w '%{http_code}' "$base/health")" 200
check "database ready, schema created" "$(curl -s -o /dev/null -w '%{http_code}' "$base/health/ready")" 200
check "app page" "$(curl -s -o /dev/null -w '%{http_code}' "$base/fiori-app/webapp/index.html")" 200
commit=$(curl -s "$base/version" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
check "UI bundle knows the commit it was built from" "$(curl -s "$base/fiori-app/webapp/Component-preload.js" | grep -c "[\"']${commit:-no commit}[\"']")" 1
check "CSP header (report-only)" "$(curl -s -D - -o /dev/null "$base/fiori-app/webapp/index.html" | grep -ci '^content-security-policy-report-only:')" 1
check "API refuses anonymous" "$(curl -s -o /dev/null -w '%{http_code}' "$base/odata/v4/purchase-order/")" 401
check "API refuses forged Basic" "$(curl -s -o /dev/null -w '%{http_code}' -u admin:admin "$base/odata/v4/purchase-order/")" 401
check "runs as node" "$(docker exec "$name" id -un)" node
check "self-hosted profile" "$(docker exec "$name" sh -c 'echo $NODE_ENV/$CDS_ENV')" production/selfhosted
check "SAP-session auth" "$(docker logs "$name" 2>&1 | grep -c "impl: 'srv/auth/selfHostedAuth.js'")" 1
check "operator CLI lists read-only" "$(docker exec "$name" node tools/reconcile-tx-attempts.js --status UNCERTAIN --limit 1 | grep -c '"count": 0')" 1
docker stop -t 40 "$name" >/dev/null
check "graceful stop exit code" "$(docker inspect -f '{{.State.ExitCode}}' "$name")" 0

docker run --name "$name-dev" -e S4_DESTINATION_URL=https://s4.example.invalid:443 -e S4_CLIENT=100 \
  -e ENABLE_DEV_TOKEN_ISSUER=true "$image" >/dev/null 2>&1
check "refuses ENABLE_DEV_TOKEN_ISSUER" "$(docker inspect -f '{{.State.ExitCode}}' "$name-dev")" 1

[ "$fails" -eq 0 ] && echo "smoke-selfhosted: all checks passed" || echo "smoke-selfhosted: $fails check(s) failed"
exit "$fails"
