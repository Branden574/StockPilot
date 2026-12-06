#!/bin/bash
# Measurements: image size and timings, native platform or PLATFORM=linux/amd64 (emulated on arm64).
set -euo pipefail
cd "$(dirname "$0")/.."
P="${PLATFORM:-}"
STAMP="${DB_STAMP:-$(date -u +%F)}"
TAG="${P//\//-}"; TAG="${TAG:-local}"
PF=(); [ -n "$P" ] && PF=(--platform "$P")
docker build ${PF[@]+"${PF[@]}"} --build-arg "DB_STAMP=$STAMP" -t "scanner:$TAG" .
docker build ${PF[@]+"${PF[@]}"} --build-arg "BASE=scanner:$TAG" -t "scanner-test:$TAG" -f Dockerfile.test .
docker image inspect "scanner:$TAG" --format 'image size on disk: {{.Size}} bytes ({{.Architecture}})'
docker run --rm ${PF[@]+"${PF[@]}"} --memory 2g "scanner-test:$TAG" python3 -W ignore::ResourceWarning -m tests.measure
