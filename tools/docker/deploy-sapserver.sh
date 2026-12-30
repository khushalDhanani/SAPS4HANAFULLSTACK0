#!/usr/bin/env bash
# Deploys a tested commit beside the running version, then points the proxy to it (docs/deployment/docker.md).
# Until the state is recorded, every fault, also an interruption, leaves the old version in charge.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/stack.sh"

DEPLOY_DIR="${DEPLOY_DIR:-/opt/sap}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
TARGET_SHA="${TARGET_SHA:?TARGET_SHA must be set}"
MEMINFO="${MEMINFO:-/proc/meminfo}"
MIN_MEMORY_KB=1500000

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

read_state
if [ -z "$SERVER_NAME_VAL" ]; then
  echo "ERROR: SERVER_NAME is not set in .env: users change to the new version through the HTTPS proxy; nothing was deployed" >&2
  exit 1
fi

# Both versions run side by side for a while.
if [ -r "$MEMINFO" ]; then
  available_kb="$(awk '/^MemAvailable:/ {print $2}' "$MEMINFO")"
  if [ "${available_kb:-0}" -lt "$MIN_MEMORY_KB" ]; then
    echo "ERROR: only $((${available_kb:-0} / 1000)) MB of memory available, $((MIN_MEMORY_KB / 1000)) MB needed for the second backend; nothing was deployed" >&2
    exit 1
  fi
fi

if ! mkdir -p "$STATE_DIR" || [ ! -w "$STATE_DIR" ]; then
  echo "ERROR: $DEPLOY_DIR/$STATE_DIR is not writable for $(id -un); nothing was deployed" >&2
  exit 1
fi

lock_stack
read_state # again: a run that has just ended may have changed it

PREV_SHA="$(git rev-parse HEAD)"
PREV_BRANCH="$(git rev-parse --abbrev-ref HEAD || true)"
STAGE=unchanged # then: changed, switched, done
CHILD=""

# In the background, because bash handles a signal only after a command in the foreground has ended: a cancelled job
# would be killed before it could clean up. Only for programs: a function's own child would go on after the kill.
run() {
  "$@" &
  CHILD=$!
  local status=0
  wait "$CHILD" || status=$?
  CHILD=""
  return "$status"
}

# shellcheck disable=SC2034 # used in stack.sh
RUNNER=run

go_back() {
  echo "Deploy failed; going back to $PREV_SHA..." >&2
  # By id: on the first run the old commit's docker-compose.yml does not know this place.
  local new
  new="$(docker compose ps -aq "$FREE" 2>/dev/null)"
  [ -z "$new" ] || docker logs --tail 50 "$new" >&2 || true
  # It has served nobody: no reason to wait for it. After the switch it is stopped last, so its requests finish.
  if [ "$STAGE" = changed ] && [ -n "$new" ]; then docker rm -f "$new" >&2 || true; fi
  git reset --hard "$PREV_SHA" || true
  if [ -n "$PREV_BRANCH" ] && [ "$PREV_BRANCH" != HEAD ]; then git checkout "$PREV_BRANCH" || true; fi

  # Going back to a commit from before the two places: the old proxy and its settings belong to it. The files tell, not
  # a missing state file: that can also be a first run that was killed after the new commit was checked out.
  local one_place=""
  [[ $'\n'"$(docker compose config --services 2>/dev/null)"$'\n' == *$'\nbackend-2\n'* ]] || one_place=1

  local reached=1
  # Only when it was down already before this run.
  if ! wait_ready "$ACTIVE"; then
    start_place "$ACTIVE" "$ACTIVE_TAG" || true
    wait_ready "$ACTIVE" || reached=""
  fi
  if [ "$STAGE" = switched ] && [ -n "$reached" ]; then
    if [ -n "$one_place" ]; then docker compose up -d --no-deps proxy || true; else switch_to "$ACTIVE" || true; fi
  fi
  if [ -z "$reached" ]; then
    echo "ERROR: went back to $PREV_SHA, but its backend ($ACTIVE) is not ready: the app is DOWN, or the failed version still answers" >&2
  elif ! serves "$ACTIVE"; then
    echo "ERROR: went back to $PREV_SHA, but HTTPS does not reach it: users cannot reach the app" >&2
  else
    echo "Rolled back: $PREV_SHA is running and ready." >&2
    if [ "$STAGE" = switched ] && [ -n "$new" ]; then docker stop -t 90 "$new" >&2; docker rm -f "$new" >&2 || true; fi
    if [ -n "$one_place" ]; then rm -f "$STATE_DIR"/upstream.caddy "$STATE_DIR"/candidate.caddy; fi
  fi
}

on_exit() {
  local status=$?
  trap '' INT TERM HUP
  set +e
  [ -z "$CHILD" ] || kill "$CHILD" 2>/dev/null
  case "$STAGE" in changed | switched) go_back; [ "$status" -ne 0 ] || status=1;; esac
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT TERM HUP

settle

# Before anything changes: a new version may upgrade the database schema when it starts.
echo "Backing up $DEPLOY_DIR..."
if ! BACKUP_ROOT="$PWD" run ./backup.sh; then
  echo "ERROR: backup failed; nothing was deployed" >&2
  exit 1
fi

# What runs is what a rollback has to start, whatever the tag has pointed to since.
running_image="$(docker inspect --format '{{.Image}}' "$(docker compose ps -aq "$ACTIVE" | head -1)" 2>/dev/null | grep . || true)"
if [ -n "$running_image" ]; then docker tag "$running_image" "$IMAGE:$ACTIVE_TAG"; fi

echo "Deploying $TARGET_SHA ($DEPLOY_BRANCH) to $DEPLOY_DIR (previous: $PREV_SHA)..."
run git fetch origin
STAGE=changed
git checkout "$DEPLOY_BRANCH"
git merge --ff-only "$TARGET_SHA"
RELEASE="$(new_release)"

start_session_store
if ! check_proxy "$FREE"; then
  echo "ERROR: the proxy configuration is not valid" >&2
  exit 1
fi
build_release "$FREE" "$RELEASE"
start_place "$FREE" "$RELEASE"
if ! wait_ready "$FREE"; then
  echo "ERROR: the new version was not ready within 60 s" >&2
  exit 1
fi

STAGE=switched
if ! switch_to "$FREE"; then
  echo "ERROR: HTTPS does not answer with the new version" >&2
  exit 1
fi
OLD=$ACTIVE
# Not to be interrupted: the state file and STAGE have to change together.
trap '' INT TERM HUP
write_state "$FREE" "$RELEASE" "$ACTIVE_TAG"
STAGE="done"
trap 'exit 130' INT TERM HUP

remove_place "$OLD" || echo "WARNING: the old backend ($OLD) could not be removed; the next deployment tries again" >&2
remove_old_images
echo "Deploy complete: $DEPLOY_DIR is now at $(git rev-parse --short HEAD), release $RELEASE in $ACTIVE."
