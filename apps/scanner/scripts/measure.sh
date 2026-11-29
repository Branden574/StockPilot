#!/bin/bash
# Measurements: image size and timings, native platform or PLATFORM=linux/amd64 (emulated on arm64).
set -euo pipefail
cd "$(dirname "$0")/.."
P="${PLATFORM:-}"
TAG="${P//\//-}"; TAG="${TAG:-native}"
PF=(--label measure=1); [ -n "$P" ] && PF=(--platform "$P")
docker build "${PF[@]}" -t "scanner:$TAG" .
docker build "${PF[@]}" --build-arg "BASE=scanner:$TAG" -t "scanner-test:$TAG" -f Dockerfile.test .
docker image inspect "scanner:$TAG" --format 'image size on disk: {{.Size}} bytes ({{.Architecture}})'
docker run --rm "${PF[@]}" --memory 2g scanner-test:$TAG python3 -W ignore::ResourceWarning -m tests.measure
