#!/bin/bash
# OTA release = publish + source-map upload, as ONE command (`pnpm release:ota`).
#
# Why both steps must travel together (2026-07-06 incident):
#  - `eas update` bundles EXPO_PUBLIC_* from the LOCAL env (.env.local →
#    ~/Developer/stockpilot-env/apps/mobile/.env.local), NOT from eas.json —
#    an update published without that file silently ships a Sentry no-op.
#  - The update's source maps only exist in ./dist on THIS machine right
#    after publishing; skip the upload and every crash from this update is
#    minified gibberish. (Store builds are separate: EAS builders upload
#    their own maps via the SENTRY_AUTH_TOKEN secret.)
#
# The Liquid Glass rollout, EXPO_PUBLIC_LIQUID_GLASS, is inlined into the
# bundle, so every update decides the look of every phone it reaches. It comes
# ONLY from the command that runs this script and must be named every time:
# off, opt-in or default; anything else, unset and empty included, is refused
# (scripts/liquid-glass-rollout.sh says why and how). An .env.local that names
# it is refused too, and the command's value, kept read-only, is exported
# again after .env.local is loaded, so nothing in that file can change what
# reaches `eas update` or what is printed.
#
# TWO RUNTIMES (owner decision 2026-12-06). runtimeVersion.policy is
# 'appVersion', so an update reaches only the binaries whose version equals the
# one app.config.ts resolves. From the 1.5.0 store build on, every update is
# published twice, with the same JavaScript, message, channel (production),
# Liquid Glass rollout and its own source map upload:
#   1. for the store runtime (STORE_VERSION in app.config.ts): the tree as is;
#   2. for LEGACY_RUNTIME (below): the same tree with OTA_LEGACY_RUNTIME set,
#      which makes app.config.ts resolve that version for this publish only.
# Before anything is published, both runtimes are read from app.config.ts as
# eas-cli will read them, and scripts/ota-legacy/native-set.mjs compares the
# tree's native surface (autolinked native modules, config plugins,
# Info.plist) with the legacy binary's, recorded in
# scripts/ota-legacy/runtime-<LEGACY_RUNTIME>.json. A difference not reviewed
# there refuses BOTH publishes, so nothing half-ships; a native module that
# binary lacks is never accepted. Only when the operator passes
#   --skip-legacy-on-native-change
# does a native difference publish for the store runtime alone (phones on the
# legacy runtime then keep their last update; the log says so). After each
# publish the runtime eas-cli reports is checked, and a wrong one stops the
# script. The log ends with both runtime versions and both update groups.
# OTA_LEGACY_RUNTIME comes only from this script: refused from the caller and
# from .env.local, and cleared after that file is loaded.
#
# RETIRING THE LEGACY LEG: once phones on that binary have upgraded (App Store
# Connect, or the runtime of recent launches in Sentry), set
#   readonly LEGACY_RUNTIME=""
# below. The script then publishes for the store runtime only, with no native
# check. The next store version that splits the audience again names its old
# runtime there and adds a runtime-<version>.json made with
# `node scripts/ota-legacy/native-set.mjs collect <checkout of its build commit>`.
#
# Usage: EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota
#          (message defaults to the git commit)
#        EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota -m "text"
#          (explicit update message)
#        ... pnpm release:ota --skip-legacy-on-native-change -m "text"
#          (store runtime only if the native surface differs; see above)
#   <rollout> is off, opt-in or default: the rollout phones have now (the
#   last production update printed it at the top of its log), unless this
#   update is the one meant to change it (docs/runbooks/mobile-ota.md).
set -euo pipefail
cd "$(dirname "$0")/.."

# The older runtime that still gets every update; "" retires it (see above).
readonly LEGACY_RUNTIME="1.4.0"

source scripts/liquid-glass-rollout.sh
# Taken from the caller BEFORE .env.local is loaded.
lg_rollout_take "pnpm release:ota"

if [[ -n "${OTA_LEGACY_RUNTIME+set}" ]]; then
  echo "FATAL: OTA_LEGACY_RUNTIME is set by the caller. Unset it: this script sets it for the runtime $LEGACY_RUNTIME publish only." >&2
  exit 1
fi

# This script's own flag; every other argument goes to both eas updates.
skip_legacy_on_native_change=0
eas_args=()
for arg in "$@"; do
  if [[ "$arg" == "--skip-legacy-on-native-change" ]]; then
    skip_legacy_on_native_change=1
  else
    eas_args+=("$arg")
  fi
done
if [[ ${#eas_args[@]} -eq 0 ]]; then
  eas_args=(--auto)
fi
# Read-only: a line in .env.local that changed them would change what publishes.
readonly skip_legacy_on_native_change eas_args

# The Liquid Glass scene illustrations ship only as the committed files the
# manifest pins: refused when one is missing or differs.
bash scripts/refuse-uncommitted-scene.sh

if [[ ! -f .env.local ]]; then
  echo "FATAL: apps/mobile/.env.local missing — the OTA would ship without the Sentry DSN." >&2
  exit 1
fi
lg_rollout_refuse_env_file "pnpm release:ota"
# The same line check for OTA_LEGACY_RUNTIME; nothing from the file is printed.
legacy_named=0
grep -Eq '^[^#]*(^|[^A-Za-z0-9_])OTA_LEGACY_RUNTIME([^A-Za-z0-9_]|$)' .env.local || legacy_named=$?
if [[ "$legacy_named" == "0" ]]; then
  echo "FATAL: apps/mobile/.env.local sets OTA_LEGACY_RUNTIME. Remove that line: only pnpm release:ota sets it, for the legacy publish." >&2
  exit 1
elif [[ "$legacy_named" != "1" ]]; then
  echo "FATAL: apps/mobile/.env.local could not be read to check it does not set OTA_LEGACY_RUNTIME." >&2
  exit 1
fi
set -a; source .env.local; set +a
: "${EXPO_PUBLIC_SENTRY_DSN:?FATAL: EXPO_PUBLIC_SENTRY_DSN not in .env.local — refusing to publish a Sentry-blind update}"
: "${SENTRY_AUTH_TOKEN:?FATAL: SENTRY_AUTH_TOKEN not in .env.local — source maps could not be uploaded}"
# Whatever the file did some other way, the store publish runs without it.
unset OTA_LEGACY_RUNTIME
# The caller's value, whatever .env.local did, exported and printed.
lg_rollout_export

# The runtime each publish will be for, read from app.config.ts as eas-cli
# reads it.
store_runtime="$(pnpm exec node scripts/ota-legacy/native-set.mjs runtime)"
legacy_leg=0
legacy_line=""
if [[ -n "$LEGACY_RUNTIME" ]]; then
  if [[ "$store_runtime" == "$LEGACY_RUNTIME" ]]; then
    echo "FATAL: the store runtime is $store_runtime, the same as the legacy runtime $LEGACY_RUNTIME. Nothing was published: check version in app.config.ts and LEGACY_RUNTIME in this script." >&2
    exit 1
  fi
  legacy_probe="$(OTA_LEGACY_RUNTIME="$LEGACY_RUNTIME" pnpm exec node scripts/ota-legacy/native-set.mjs runtime)"
  if [[ "$legacy_probe" != "$LEGACY_RUNTIME" ]]; then
    echo "FATAL: with OTA_LEGACY_RUNTIME=$LEGACY_RUNTIME, app.config.ts resolves runtime '$legacy_probe'. Nothing was published." >&2
    exit 1
  fi
  native_status=0
  pnpm exec node scripts/ota-legacy/native-set.mjs check "$LEGACY_RUNTIME" || native_status=$?
  if [[ "$native_status" == "0" ]]; then
    legacy_leg=1
  elif [[ "$native_status" == "3" && "$skip_legacy_on_native_change" == "1" ]]; then
    echo "WARNING: this tree's native surface differs from the runtime $LEGACY_RUNTIME binary (listed above), and --skip-legacy-on-native-change was given: publishing for runtime $store_runtime only. Phones on runtime $LEGACY_RUNTIME will NOT get this update." >&2
    legacy_line="Runtime $LEGACY_RUNTIME: not published (native surface differs)"
  elif [[ "$native_status" == "3" ]]; then
    echo "FATAL: this tree's native surface differs from the runtime $LEGACY_RUNTIME binary (listed above). Nothing was published. Its JavaScript could crash those phones at launch. If every difference is safe on that binary, list it under \"accepted\" in scripts/ota-legacy/runtime-$LEGACY_RUNTIME.json with the reason; to publish for runtime $store_runtime only, run again with --skip-legacy-on-native-change." >&2
    exit 1
  else
    echo "FATAL: the native check for runtime $LEGACY_RUNTIME could not run (exit $native_status). Nothing was published." >&2
    exit 1
  fi
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/release-ota.XXXXXX")"
readonly work
trap 'rm -rf "$work"' EXIT

upload_source_maps() {
  # Pinned: @sentry/cli 4.x does not recognise .hbc Hermes bundles as JS, so it refuses the upload.
  pnpm dlx @sentry/cli@3.8.2 sourcemaps upload \
    --org "${SENTRY_ORG:?}" --project "${SENTRY_PROJECT:?}" \
    dist/_expo/static/js
}

# Publishes once for runtime $1 (OTA_LEGACY_RUNTIME=$2 when $2 is not empty),
# checks the runtime eas-cli reports, uploads the source maps, and sets
# published_groups. Returns non-zero, having said why, on any failure.
#
# `--environment production` is REQUIRED, not decorative: eas-cli refuses to
# run `update` non-interactively without it, so omitting it fails the whole
# release rather than defaulting. It selects the same EAS environment the
# production BUILD profile uses (eas.json -> build.production.environment), so
# an OTA and a store build resolve server-side env vars identically. Publishing
# an update under a different environment than the binary was built with is how
# an OTA silently changes an API base URL underneath a shipped app.
published_groups=""
publish() {
  local runtime="$1" legacy="$2" out="$work/update-$1.json" summary line rt group groups=""
  if [[ -n "$legacy" ]]; then
    OTA_LEGACY_RUNTIME="$legacy" pnpm dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json "${eas_args[@]}" > "$out" || return 1
  else
    pnpm dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json "${eas_args[@]}" > "$out" || return 1
  fi
  summary="$(pnpm exec node scripts/ota-legacy/native-set.mjs summarize "$out")" || {
    echo "FATAL: could not read the update groups eas update printed for runtime $runtime." >&2
    return 1
  }
  while read -r rt group; do
    [[ -z "$rt" ]] && continue
    if [[ "$rt" != "$runtime" ]]; then
      echo "FATAL: eas update published for runtime $rt, not $runtime (update group $group). Stopped: nothing more is published." >&2
      return 1
    fi
    groups="${groups:+$groups }$group"
  done <<< "$summary"
  if [[ -z "$groups" ]]; then
    echo "FATAL: eas update printed no update group for runtime $runtime." >&2
    return 1
  fi
  published_groups="$groups"
  upload_source_maps || return 1
}

if ! publish "$store_runtime" ""; then
  echo "FATAL: the runtime $store_runtime publish did not complete (above).${LEGACY_RUNTIME:+ Nothing was published for runtime $LEGACY_RUNTIME.}" >&2
  exit 1
fi
store_groups="$published_groups"

legacy_groups=""
if [[ "$legacy_leg" == "1" ]]; then
  if ! publish "$LEGACY_RUNTIME" "$LEGACY_RUNTIME"; then
    echo "FATAL: runtime $store_runtime got update group $store_groups, but the runtime $LEGACY_RUNTIME publish failed (above). Phones on $LEGACY_RUNTIME do not have this update yet: fix the cause and run pnpm release:ota again (both runtimes are published again, with the same JavaScript)." >&2
    exit 1
  fi
  legacy_groups="$published_groups"
  legacy_line="Runtime $LEGACY_RUNTIME: update group $legacy_groups"
fi

echo "Published:"
echo "Runtime $store_runtime: update group $store_groups"
if [[ -n "$legacy_line" ]]; then
  echo "$legacy_line"
fi
if [[ "$legacy_leg" == "1" ]]; then
  echo "OTA published for runtimes $store_runtime and $LEGACY_RUNTIME + source maps uploaded."
else
  echo "OTA published for runtime $store_runtime + source maps uploaded."
fi
