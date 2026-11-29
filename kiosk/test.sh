#!/usr/bin/env bash
# Host-side tests for the kiosk's plain-Java logic (no Android imports, no JUnit). Needs JDK 17.
# Compiles BridgePolicy, PresenceDebouncer, DarkPolicy, PirPolicy, CrashPolicy and ConfigPolicy (once they exist) plus everything under test/,
# then runs app.homeboard.kiosk.AllTests. Exits non-zero if any check fails.
set -euo pipefail
cd "$(dirname "$0")"

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

SRC=()
for f in src/app/homeboard/kiosk/BridgePolicy.java src/app/homeboard/kiosk/PresenceDebouncer.java src/app/homeboard/kiosk/DarkPolicy.java src/app/homeboard/kiosk/PirPolicy.java src/app/homeboard/kiosk/CrashPolicy.java src/app/homeboard/kiosk/ConfigPolicy.java; do
  [ -f "$f" ] && SRC+=("$f")
done
while IFS= read -r f; do SRC+=("$f"); done < <(find test -name '*.java' | sort)

javac -nowarn --release 8 -d "$OUT" "${SRC[@]}"
RESULT="$(java -cp "$OUT" app.homeboard.kiosk.AllTests 2>&1)" || { echo "$RESULT"; exit 1; }
echo "$RESULT"
# With the policy sources present, a run that checked nothing is a failure.
if [ -f src/app/homeboard/kiosk/BridgePolicy.java ] && [ -f src/app/homeboard/kiosk/PresenceDebouncer.java ]; then
  case "$RESULT" in
    *"OK 0 checks"*) echo "FAIL: AllTests ran 0 checks" >&2; exit 1 ;;
  esac
fi
