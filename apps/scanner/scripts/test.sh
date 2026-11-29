#!/bin/bash
# Build the image and run every test: the pure unit tests on the host (no Docker), then the
# integration tests inside the test image. The whole container output is checked for leaks.
# DB_STAMP (default: today, UTC) is the library build date passed to the image build.
set -euo pipefail
cd "$(dirname "$0")/.."
STAMP="${DB_STAMP:-$(date -u +%F)}"

python3 -m unittest discover -s tests -p 'test_unit.py' -v
python3 -m unittest discover -s tests -p 'test_walker.py' -v

docker build --build-arg "DB_STAMP=$STAMP" -t scanner:local .
docker build -t scanner-test:local -f Dockerfile.test .
OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT
NAME="scanner-test-$$"
docker run --rm --name "$NAME" --memory 2g scanner-test:local >"$OUT" 2>&1 || { cat "$OUT"; exit 1; }
cat "$OUT"
for token in PATHSECRET QUERYSECRET; do
  if python3 -c 'import sys; sys.exit(0 if sys.argv[1] in open(sys.argv[2], errors="replace").read().replace("\n","") else 1)' "$token" "$OUT"; then
    echo "LEAK: $token appears in the container output" >&2; exit 1
  fi
done
echo "container output holds no test URL parts"
