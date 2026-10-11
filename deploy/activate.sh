#!/usr/bin/env bash
# Runs on netcup1 as statusdeploy, called by the GitHub deploy:
#   bash /opt/platzeo-status/releases/<sha>/deploy/activate.sh <sha>
# Points `current` at the new release, restarts the service and waits until
# it reports that release. If it doesn't, `current` goes back to the old
# release and the deploy fails. Keeps the last five releases.
set -euo pipefail

REL="$1"
BASE=/opt/platzeo-status
cd "$BASE"
[ -d "releases/$REL" ] || { echo "no release $REL"; exit 1; }

printf 'STATUS_RELEASE=%s\n' "$REL" > "releases/$REL/release.env"
PREV="$(readlink current || true)"

switch_to() {
  ln -sfn "$1" current.new
  mv -Tf current.new current
  sudo /usr/bin/systemctl restart platzeo-status
}

healthy() {
  for _ in $(seq 1 20); do
    sleep 1
    if curl -fsS --max-time 2 http://127.0.0.1:3080/healthz 2>/dev/null | grep -q "ok $1"; then return 0; fi
  done
  return 1
}

switch_to "releases/$REL"
if healthy "$REL"; then
  echo "live: $REL"
else
  echo "release $REL did not come up"
  if [ -n "$PREV" ] && [ "$PREV" != "releases/$REL" ]; then
    switch_to "$PREV"
    echo "rolled back to $PREV"
  fi
  exit 1
fi

# Keep the five newest releases, never the live one.
ls -1dt releases/*/ | sed 's#/$##' | tail -n +6 | while read -r old; do
  [ "$old" = "releases/$REL" ] || rm -rf -- "$old"
done
