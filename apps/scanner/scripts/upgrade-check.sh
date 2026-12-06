#!/bin/bash
# The check a new engine version must pass before its image may serve: build both images and run
# every test (scripts/test.sh), then run the probe families kept in PROBES_DIR against their
# recorded baseline (tests/probe_run.py) and the differential fuzz in PROBES_DIR (difffuzz.py,
# with its readers in PROBES_DIR/oracle_libs) for each seed. PROBES_DIR is kept outside the
# repository. Any failure stops the script with a non-zero status.
#
#   scripts/upgrade-check.sh PROBES_DIR CASES_PER_SEED SEED [SEED ...]
#
# Results go to OUT_DIR (default: a new temporary directory, printed at the end).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$#" -lt 3 ]; then
  echo "usage: $0 PROBES_DIR CASES_PER_SEED SEED [SEED ...]" >&2
  exit 2
fi
PROBES="$(cd "$1" && pwd)"
CASES="$2"
shift 2
OUT="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$OUT"

bash scripts/test.sh > "$OUT/test.txt" 2>&1 || { tail -40 "$OUT/test.txt"; echo "tests failed; see $OUT/test.txt" >&2; exit 1; }
echo "tests: passed"

NAME="scanner-upgrade-probes-$$"
if ! docker run --rm --name "$NAME" --memory 2g -v "$PROBES":/probes:ro scanner-test:local \
    python3 /app/tests/probe_run.py /probes > "$OUT/probes.jsonl" 2> "$OUT/probes.err"; then
  tail -1 "$OUT/probes.jsonl"
  echo "probe families failed; see $OUT/probes.jsonl" >&2
  exit 1
fi
echo "probe families: $(tail -1 "$OUT/probes.jsonl" | python3 -c 'import json,sys; s=json.load(sys.stdin); print(s["cases"], "cases,", len(s["changes"]), "changed answers, none newly clean")')"

for SEED in "$@"; do
  NAME="scanner-upgrade-fuzz-$SEED-$$"
  docker run --rm --name "$NAME" --memory 2g -v "$PROBES":/fuzz:ro -v "$PROBES/oracle_libs":/fuzz_libs:ro \
    scanner-test:local python3 /fuzz/difffuzz.py "$CASES" "$SEED" > "$OUT/fuzz_$SEED.json" 2> "$OUT/fuzz_$SEED.err"
  python3 - "$OUT/fuzz_$SEED.json" <<'EOF'
import json, sys
d = json.load(open(sys.argv[1]))
print("fuzz seed %s: %d cases, %d failures, %d engine stops" % (d["seed"], d["cases"], d["failures"], d["engine_deaths"]))
sys.exit(1 if d["failures"] or d["engine_deaths"] else 0)
EOF
done
echo "all checks passed; results in $OUT"
