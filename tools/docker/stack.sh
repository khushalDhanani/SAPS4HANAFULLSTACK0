#!/usr/bin/env bash
# Runs the self-hosted stack (docker-compose.yml): one of two backend places behind the proxy.
#   tools/docker/stack.sh start      start everything that is not running, build an image when there is none
#   tools/docker/stack.sh stop       stop everything (data stays)
#   tools/docker/stack.sh status     active backend, releases, containers
#   tools/docker/stack.sh back       replace the running release by the previous one, without an outage
#   tools/docker/stack.sh container  name of the active backend container, for docker exec
# deploy-sapserver.sh uses the functions of this file. State: docker/state/ (not in Git).
set -euo pipefail

IMAGE=saps4hana-fullstack
STATE_DIR=docker/state
RUNNER="" # deploy-sapserver.sh: a function that lets a long command be interrupted
export COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
# The places and the proxy have profiles; every "up" below names its services.
export COMPOSE_PROFILES='*'

# Without a state file: a server from before the two places, or a new one.
read_state() {
  ACTIVE=backend ACTIVE_TAG=latest PREVIOUS_TAG=""
  if [ -f "$STATE_DIR/stack.env" ]; then
    ACTIVE="$(sed -n 's/^ACTIVE=//p' "$STATE_DIR/stack.env")"
    ACTIVE_TAG="$(sed -n 's/^ACTIVE_TAG=//p' "$STATE_DIR/stack.env")"
    PREVIOUS_TAG="$(sed -n 's/^PREVIOUS_TAG=//p' "$STATE_DIR/stack.env")"
  fi
  case "$ACTIVE" in
    backend) FREE=backend-2;;
    backend-2) FREE=backend;;
    *) echo "ERROR: $STATE_DIR/stack.env names no backend" >&2; exit 1;;
  esac
  # As Compose reads it: without quotes and line-end characters of Windows.
  SERVER_NAME_VAL="$(sed -n 's/^SERVER_NAME=//p' .env | tail -1 | tr -d '\r' | sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/")"
}

# One run at a time: a second one would remove the version the first is starting. The lock is on the folder itself (a
# lock file of root would keep the runner's user out) and ends with the process.
lock_stack() {
  command -v flock >/dev/null || return 0
  mkdir -p "$STATE_DIR"
  exec 9<"$STATE_DIR"
  if ! flock -n 9; then
    echo "ERROR: a deployment or another stack.sh is running; try again when it has ended" >&2
    exit 1
  fi
}

# Written to a new file and renamed, so that nobody reads half a file. Joined with &&: inside "if" and "||" bash ignores
# set -e, and a full disk would put an empty file in place, with which Caddy answers everything with an empty page.
write_file() {
  mkdir -p "$STATE_DIR" &&
  chmod 755 "$STATE_DIR" &&
  cat > "$STATE_DIR/.$1.new" &&
  chmod 644 "$STATE_DIR/.$1.new" &&
  mv -f "$STATE_DIR/.$1.new" "$STATE_DIR/$1"
}

write_state() { # <active place> <its tag> <previous tag>
  printf 'ACTIVE=%s\nACTIVE_TAG=%s\nPREVIOUS_TAG=%s\n' "$1" "$2" "$3" | write_file stack.env &&
  ACTIVE=$1 ACTIVE_TAG=$2 PREVIOUS_TAG=$3
}

write_upstream() { printf 'reverse_proxy %s:4004\n' "$1" | write_file upstream.caddy; }

exists() { [ -n "$(docker compose ps -aq "$1" 2>/dev/null)" ]; }
address() { docker compose port "$1" "$2" 2>/dev/null | head -1; }
release_of() { sed -n 's/.*"release":"\([^"]*\)".*/\1/p'; }

# No answer within 60 s: not ready.
wait_ready() { # <place> [tries]
  local at
  for _ in $(seq 1 "${2:-30}"); do
    at="$(address "$1" 4004)"
    if [ -n "$at" ] && [[ "$(curl -fsS --max-time 10 "http://$at/health/ready" 2>/dev/null || true)" == *'"UP"'* ]]; then return 0; fi
    sleep 2
  done
  return 1
}

# Asks through the proxy, as a user does. The proxy answers /health itself, so that would prove nothing.
https_get() { # <path> [curl options]
  local port path=$1
  shift
  port="$(address proxy 443)" && port="${port##*:}"
  curl -sk --max-time 10 --resolve "$SERVER_NAME_VAL:${port:-443}:127.0.0.1" "$@" "https://$SERVER_NAME_VAL:${port:-443}$path"
}

# Whether users reach this place. Versions before 2026-12-30 have no /version: then HTTPS must not know it either, or
# another version answers, and the app page has to be there.
serves() {
  local expected
  expected="$(curl -s --max-time 10 "http://$(address "$1" 4004)/version" | release_of || true)"
  for _ in $(seq 1 15); do
    if [ "$(https_get /version | release_of || true)" != "$expected" ]; then :
    elif [ -n "$expected" ]; then return 0
    elif [ "$(https_get /fiori-app/webapp/index.html -o /dev/null -w '%{http_code}' || true)" = 200 ]; then return 0
    fi
    sleep 1
  done
  return 1
}

# The proxy configuration of the current files with this place, tried in a container of its own.
check_proxy() {
  printf 'reverse_proxy %s:4004\n' "$1" | write_file candidate.caddy &&
  docker compose run --rm --no-deps -T -v "$PWD/$STATE_DIR/candidate.caddy:/tmp/upstream.caddy:ro" proxy \
    sh -c 'mkdir -p /tmp/c && sed "s#/etc/caddy-state/upstream.caddy#/tmp/upstream.caddy#" /etc/caddy/Caddyfile > /tmp/c/Caddyfile && caddy validate --config /tmp/c/Caddyfile --adapter caddyfile' </dev/null
}

# Points the proxy to this place. "up" recreates it only when its own settings have changed; USR1 makes the running one
# read its files again: requests in progress finish where they are. Not with "docker kill": after any signal from outside
# Docker takes the container for stopped by hand and does not start it after a reboot.
switch_to() {
  write_upstream "$1" &&
  docker compose up -d --no-deps proxy && docker compose exec -T proxy kill -USR1 1 </dev/null && serves "$1"
}

start_place() { # <place> <tag>
  BACKEND_TAG=$2 docker compose up -d --no-deps --no-build "$1"
}

# Stops within stop_grace_period: running requests finish.
remove_place() { docker compose stop "$1" && docker compose rm -f "$1"; }

# After a run that was killed both places can exist, and the proxy can point to either: go by the state file.
settle() {
  if ! exists "$FREE"; then return 0; fi
  echo "Removing $FREE, left over from an interrupted run; $ACTIVE is the active one."
  # First of all $ACTIVE has to run: until then $FREE may be the one users are on.
  if ! wait_ready "$ACTIVE" 5 && ! { start_place "$ACTIVE" "$ACTIVE_TAG" && wait_ready "$ACTIVE"; }; then
    echo "ERROR: the active backend ($ACTIVE) does not start; $FREE was left running" >&2
    return 1
  fi
  if [ -n "$SERVER_NAME_VAL" ] && ! switch_to "$ACTIVE"; then
    echo "ERROR: the proxy does not reach the active backend ($ACTIVE); $FREE was left running" >&2
    return 1
  fi
  remove_place "$FREE"
}

# Before the backend, which connects to it when it starts. A running one with unchanged settings is left alone, so the
# passwords in its memory stay. The app also works without it: users are then asked for their SAP password.
start_session_store() {
  if grep -Eq '^SESSION_PASSWORD_KEY=.' .env && grep -Eq '^SESSION_STORE_PASSWORD=.' .env; then
    if ! docker compose up -d session-store; then
      echo "WARNING: the session store did not start; users are asked for their SAP password after a restart" >&2
    fi
  fi
}

new_release() { echo "$(git rev-parse --short=12 HEAD)-$(date +%Y%m%d%H%M%S)"; }
build_release() { # <place> <tag>
  BACKEND_TAG=$2 $RUNNER docker compose build --build-arg "APP_COMMIT=$(git rev-parse HEAD)" "$1"
}

# Images of releases that are neither running nor the previous one. Other tags are not touched.
remove_old_images() {
  docker image ls "$IMAGE" --format '{{.Tag}}' | grep -E '^[0-9a-f]{12}-[0-9]{14}$' | while read -r tag; do
    if [ "$tag" != "$ACTIVE_TAG" ] && [ "$tag" != "$PREVIOUS_TAG" ]; then docker image rm "$IMAGE:$tag" >/dev/null || true; fi
  done || true
  docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
}

cmd_start() {
  docker compose up -d --wait postgres
  start_session_store
  if ! docker image inspect "$IMAGE:$ACTIVE_TAG" >/dev/null 2>&1; then
    local release
    release="$(new_release)"
    build_release "$ACTIVE" "$release"
    write_state "$ACTIVE" "$release" "$PREVIOUS_TAG"
  fi
  start_place "$ACTIVE" "$ACTIVE_TAG"
  if ! wait_ready "$ACTIVE"; then
    echo "ERROR: $ACTIVE is not ready after 60 s: docker compose logs $ACTIVE" >&2
    return 1
  fi
  write_state "$ACTIVE" "$ACTIVE_TAG" "$PREVIOUS_TAG"
  if [ -n "$SERVER_NAME_VAL" ] && ! switch_to "$ACTIVE"; then
    echo "ERROR: $ACTIVE runs, but HTTPS does not reach it: docker compose logs proxy" >&2
    return 1
  fi
  # Left over from an interrupted run. Only now: until here it may have been the one users are on.
  if exists "$FREE"; then remove_place "$FREE"; fi
  if [ -z "$SERVER_NAME_VAL" ]; then
    echo "$ACTIVE runs on http://$(address "$ACTIVE" 4004). No SERVER_NAME in .env: the HTTPS proxy was not started."
  else
    echo "$ACTIVE ($ACTIVE_TAG) runs and answers at https://$SERVER_NAME_VAL"
  fi
}

cmd_back() {
  if [ -z "$PREVIOUS_TAG" ] || ! docker image inspect "$IMAGE:$PREVIOUS_TAG" >/dev/null 2>&1; then
    echo "ERROR: there is no previous release to go back to" >&2
    return 1
  fi
  settle
  start_place "$FREE" "$PREVIOUS_TAG"
  if ! wait_ready "$FREE" || ! switch_to "$FREE"; then
    echo "ERROR: $PREVIOUS_TAG does not run; going on with $ACTIVE_TAG" >&2
    if ! switch_to "$ACTIVE"; then
      echo "ERROR: HTTPS does not reach $ACTIVE either: users cannot reach the app; $FREE was left running" >&2
      return 1
    fi
    remove_place "$FREE"
    return 1
  fi
  local old=$ACTIVE
  write_state "$FREE" "$PREVIOUS_TAG" "$ACTIVE_TAG"
  remove_place "$old"
  echo "$ACTIVE_TAG runs again. Later deployments go on from the branch main."
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  cd "$(dirname "$0")/../.."
  case "${1:-}" in start | stop | back) lock_stack;; esac
  read_state
  case "${1:-}" in
    start) cmd_start;;
    stop) docker compose stop;;
    status)
      echo "active: $ACTIVE ($ACTIVE_TAG), previous: ${PREVIOUS_TAG:-none}"
      docker compose ps -a;;
    back) cmd_back;;
    container) docker compose ps -a --format '{{.Name}}' "$ACTIVE";;
    *) sed -n '2,8p' "$0" >&2; exit 2;;
  esac
fi
