#!/bin/bash
# Runs a cron job and emails LOCK_NOTIFY_TO when it fails: run-with-alert.sh <name> <command...>
# A job fails when it exits non-zero or prints anything. One email when the problem starts or changes, one a day while it
# lasts, one when it ends. Mail goes out with curl and the SMTP settings in .env, so it works while the app is down.
# The job's output still goes to stdout, for the log file in the crontab (docs/deployment/docker.md).
set -uo pipefail
umask 077
cd "${BACKUP_ROOT:-/opt/sap}" || exit 1
name=$1; shift
state="backups/.alert-$name"

output=$("$@" 2>&1); code=$?
[ -z "$output" ] || printf '%s\n' "$output"

# Same problem, same text: the leading time of healthcheck.sh lines is not part of it.
problem=$(sed -E 's/^[0-9-]+ [0-9:]+ //' <<<"$output")
[ "$code" -eq 0 ] || problem="exit code $code"$'\n'"$problem"

if [ -z "$problem" ]; then
  [ -e "$state" ] || exit 0
  subject="[SAP server] OK again: $name"
elif [ "$problem" = "$(cat "$state" 2>/dev/null)" ] && [ -z "$(find "$state" -mmin +1380)" ]; then
  exit "$code"
else
  subject="[SAP server] FAILED: $name"
fi

# The value of a .env line as Docker Compose reads it: the last one wins, without surrounding quotes.
setting() { sed -nE "s/^$1=//p" .env | tail -1 | tr -d '\r' | sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/"; }
address() { sed -E 's/.*<([^>]*)>.*/\1/; s/[[:space:]]//g' <<<"$1"; }
quoted() { sed 's/[\\"]/\\&/g' <<<"$1"; }

host=$(setting SMTP_HOST); port=$(setting SMTP_PORT); port=${port:-587}
user=$(setting SMTP_USER); from=$(setting MAIL_FROM); to=$(setting LOCK_NOTIFY_TO)
scheme=smtp; [ "$port" != 465 ] || scheme=smtps
message=$(printf 'From: %s\nTo: %s\nSubject: %s\nDate: %s\nContent-Type: text/plain; charset=utf-8\n\n%s\n\nServer: %s\nTime: %s\n' \
  "$from" "$to" "$subject" "$(date -R)" "${problem:-The last run finished without a problem.}" "$(hostname)" "$(date '+%F %T %Z')")

# The password goes to curl on a file descriptor, never on the command line, where other users could read it.
if printf '%s\n' "$message" | curl -sS --crlf --ssl-reqd --max-time 60 -T - -K <(
  echo "url = \"$scheme://$host:$port\""
  [ -z "$user" ] || echo "user = \"$(quoted "$user:$(setting SMTP_PASS)")\""
  echo "mail-from = \"$(address "$from")\""
  tr ',;' '\n\n' <<<"$to" | while read -r one; do [ -z "$one" ] || echo "mail-rcpt = \"$(address "$one")\""; done
); then
  if [ -n "$problem" ]; then printf '%s\n' "$problem" > "$state"; else rm -f "$state"; fi
else
  echo "$(date '+%F %T') ALERT EMAIL NOT SENT for $name"  # no state saved: the next run tries again
fi
exit "$code"
