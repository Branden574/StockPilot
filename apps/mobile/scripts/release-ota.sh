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
# Before anything is published:
#   - SENTRY_ORG and SENTRY_PROJECT must be set (an upload that cannot run
#     would otherwise stop the script between the two publishes);
#   - the EAS production environment must not name OTA_LEGACY_RUNTIME or
#     EXPO_PUBLIC_LIQUID_GLASS, among its project variables or its account-wide
#     ones: `eas update --environment production` layers its server variables
#     OVER the local environment, so either would override this script (names
#     only are read; no value is printed; an environment with no variables
#     passes, a listing that fails or cannot be read refuses);
#   - both runtimes are read from app.config.ts as eas-cli will read them;
#   - scripts/ota-legacy/native-set.mjs check compares the tree's native
#     surface (autolinked native modules, config plugins with their options,
#     the introspected Info.plist and entitlements, scheme, updates) with the
#     legacy binary's, recorded in scripts/ota-legacy/runtime-<LEGACY_RUNTIME>.json,
#     and refuses when a shipped JavaScript file changed since that record's
#     provenThrough commit imports a module on its jsGated list (the native
#     modules whose version differs from the binary's and whose native API the
#     JavaScript calls) or reaches native code directly (NativeModules,
#     requireNativeModule, expo/* deep imports and the like). Either refusal stops BOTH publishes, so nothing half-ships.
# Flags (every other argument goes to both eas updates):
#   --skip-legacy-if-refused  when the check refuses, publish for the store
#                             runtime only; the log says legacy phones will not
#                             get this update.
#   --legacy-proven-at <commit>
#                             the JavaScript at <commit> was proven on the
#                             legacy binary (an ota-test update on a build-54
#                             binary, docs/runbooks/mobile-ota.md); the check
#                             looks for changes since <commit> instead of the
#                             record's provenThrough. It changes no file: record
#                             the proof in runtime-<LEGACY_RUNTIME>.json in a PR.
#   --legacy-only             publish for LEGACY_RUNTIME only, after every check:
#                             for when the store runtime's publish of the same
#                             change is already live and only this leg is left.
# After each publish the runtime eas-cli reports is checked. When anything
# fails after an `eas update` succeeded, the update is LIVE: the script says so,
# names every live update group, keeps the eas output, prints the source map
# upload command and what (if anything) is left to publish, and tells you NOT
# to run it again (a second run publishes a second group and a second restart
# prompt). The log ends with both runtime versions and both update groups.
# OTA_LEGACY_RUNTIME comes only from this script: refused from the caller and
# from .env.local, and cleared after that file is loaded.
#
# RETIRING THE LEGACY LEG: once phones on that binary have upgraded (iOS
# insights, EAS Insights or App Store Connect, show 1.5.0 as the large majority
# of active devices), set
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
#        ... pnpm release:ota --legacy-only -m "text"
#          (the legacy leg alone, when the store runtime's is already live)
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

# This script's own flags; every other argument goes to both eas updates.
skip_legacy_if_refused=0
legacy_only=0
legacy_proven_at=""
proven_given=0
eas_args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-legacy-if-refused) skip_legacy_if_refused=1 ;;
    --legacy-only) legacy_only=1 ;;
    --legacy-proven-at)
      proven_given=1
      if [[ $# -ge 2 ]]; then legacy_proven_at="$2"; shift; fi
      ;;
    --legacy-proven-at=*)
      proven_given=1
      legacy_proven_at="${1#--legacy-proven-at=}"
      ;;
    *) eas_args+=("$1") ;;
  esac
  shift
done
if [[ ${#eas_args[@]} -eq 0 ]]; then
  eas_args=(--auto)
fi
if [[ "$proven_given" == "1" && ! "$legacy_proven_at" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "FATAL: --legacy-proven-at needs a commit id (7 to 40 lowercase hex characters): the commit whose JavaScript you proved on the runtime $LEGACY_RUNTIME binary." >&2
  exit 1
fi
if [[ "$legacy_only" == "1" && "$skip_legacy_if_refused" == "1" ]]; then
  echo "FATAL: --legacy-only and --skip-legacy-if-refused cannot be used together: the first publishes only the legacy runtime, the second may skip it." >&2
  exit 1
fi
if [[ "$legacy_only" == "1" && -z "$LEGACY_RUNTIME" ]]; then
  echo "FATAL: --legacy-only, but the legacy leg is retired (LEGACY_RUNTIME is empty). Nothing was published." >&2
  exit 1
fi
# Read-only: a line in .env.local that changed them would change what publishes.
readonly skip_legacy_if_refused legacy_only legacy_proven_at proven_given eas_args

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
# Checked here, before any publish: the upload after the first publish needs them.
: "${SENTRY_ORG:?FATAL: SENTRY_ORG not in .env.local — source maps could not be uploaded; nothing was published}"
: "${SENTRY_PROJECT:?FATAL: SENTRY_PROJECT not in .env.local — source maps could not be uploaded; nothing was published}"
# Whatever the file did some other way, the store publish runs without it.
unset OTA_LEGACY_RUNTIME
# The caller's value, whatever .env.local did, exported and printed.
lg_rollout_export

# Server variables of the EAS production environment are layered over this
# shell by `eas update --environment production`: none may set what this script
# controls. The listing is held in memory only, handed to the check (which
# reads names only and prints no value) and dropped.
# Both scopes: the project's variables and the account-wide ones (eas update
# reads the app's variables for the environment; checking both covers either).
env_ok=1
for env_scope in project account; do
  env_listing=""
  if [[ "$env_scope" == "account" ]]; then
    env_listing="$(pnpm dlx eas-cli@20.3.0 env:list production --scope account --format short)" || env_ok=0
  else
    env_listing="$(pnpm dlx eas-cli@20.3.0 env:list production --format short)" || env_ok=0
  fi
  if [[ "$env_ok" == "1" ]]; then
    printf '%s\n' "$env_listing" | pnpm exec node scripts/ota-legacy/native-set.mjs eas-env-check || env_ok=0
  fi
  unset env_listing
  [[ "$env_ok" == "1" ]] || break
done
unset env_scope
if [[ "$env_ok" != "1" ]]; then
  echo "FATAL: the EAS production environment could not be checked for OTA_LEGACY_RUNTIME and EXPO_PUBLIC_LIQUID_GLASS (above). Nothing was published." >&2
  exit 1
fi

# The runtime each publish will be for, read from app.config.ts as eas-cli
# reads it.
store_runtime="$(pnpm exec node scripts/ota-legacy/native-set.mjs runtime)"
store_leg=1
legacy_leg=0
legacy_line=""
if [[ "$legacy_only" == "1" ]]; then
  store_leg=0
fi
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
  if [[ -n "$legacy_proven_at" ]]; then
    pnpm exec node scripts/ota-legacy/native-set.mjs check "$LEGACY_RUNTIME" --proven-at "$legacy_proven_at" || native_status=$?
  else
    pnpm exec node scripts/ota-legacy/native-set.mjs check "$LEGACY_RUNTIME" || native_status=$?
  fi
  case "$native_status" in
    0) legacy_leg=1 ;;
    3 | 4)
      if [[ "$native_status" == "3" ]]; then
        why="this tree's native surface differs from the runtime $LEGACY_RUNTIME binary (listed above). Its JavaScript could crash those phones at launch. If every difference is safe on that binary, list it under \"accepted\" in scripts/ota-legacy/runtime-$LEGACY_RUNTIME.json with the reason."
      else
        why="JavaScript changed since the last proof on the runtime $LEGACY_RUNTIME binary imports native modules whose version differs from that binary's (jsGated) or reaches native code directly (listed above). Prove this tree on that binary (an ota-test update on a build-54 binary, docs/runbooks/mobile-ota.md), then run again with --legacy-proven-at <that commit>."
      fi
      if [[ "$skip_legacy_if_refused" == "1" ]]; then
        echo "WARNING: $why --skip-legacy-if-refused was given: publishing for runtime $store_runtime only. Phones on runtime $LEGACY_RUNTIME will NOT get this update." >&2
        legacy_line="Runtime $LEGACY_RUNTIME: not published (refused by the native check)"
      else
        if [[ "$store_leg" == "1" ]]; then
          why="$why Nothing was published. To publish for runtime $store_runtime only, run again with --skip-legacy-if-refused."
        else
          why="$why Nothing was published."
        fi
        echo "FATAL: $why" >&2
        exit 1
      fi
      ;;
    *)
      echo "FATAL: the native check for runtime $LEGACY_RUNTIME could not run (exit $native_status). Nothing was published." >&2
      exit 1
      ;;
  esac
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/release-ota.XXXXXX")"
readonly work
keep_work=0
trap 'if [[ "$keep_work" != "1" ]]; then rm -rf "$work"; fi' EXIT

upload_source_maps() {
  # Pinned: @sentry/cli 4.x does not recognise .hbc Hermes bundles as JS, so it refuses the upload.
  pnpm dlx @sentry/cli@3.8.2 sourcemaps upload \
    --org "$SENTRY_ORG" --project "$SENTRY_PROJECT" \
    dist/_expo/static/js
}

# One argument as the shell would need it typed.
shell_quote() {
  if [[ "$1" =~ ^[A-Za-z0-9_./:=@%+,-]+$ ]]; then
    printf '%s' "$1"
  else
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
  fi
}

# The command that publishes the legacy runtime alone, with this run's arguments.
legacy_only_command() {
  local cmd="EXPO_PUBLIC_LIQUID_GLASS=$LG_ROLLOUT_FROM_COMMAND pnpm release:ota --legacy-only" arg
  if [[ -n "$legacy_proven_at" ]]; then
    cmd="$cmd --legacy-proven-at $legacy_proven_at"
  fi
  for arg in "${eas_args[@]}"; do
    cmd="$cmd $(shell_quote "$arg")"
  done
  printf '%s' "$cmd"
}

# Every update group that is live after this run, one line each.
live_report=""
# How far the last publish got: eas (nothing live), summary, runtime, maps, done.
publish_stage=""
publish_out=""

# Publishes once for runtime $1 (OTA_LEGACY_RUNTIME=$2 when $2 is not empty),
# checks the runtime eas-cli reports, uploads the source maps, and sets
# published_groups. Returns non-zero on any failure, with publish_stage saying
# how far it got.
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
  local runtime="$1" legacy="$2" summary rt group groups="" wrong=""
  publish_out="$work/update-$runtime.json"
  publish_stage="eas"
  if [[ -n "$legacy" ]]; then
    OTA_LEGACY_RUNTIME="$legacy" pnpm dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json "${eas_args[@]}" > "$publish_out" || return 1
  else
    pnpm dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json "${eas_args[@]}" > "$publish_out" || return 1
  fi
  # From here on the update is LIVE.
  publish_stage="summary"
  summary="$(pnpm exec node scripts/ota-legacy/native-set.mjs summarize "$publish_out")" || return 1
  while read -r rt group; do
    [[ -z "$rt" ]] && continue
    live_report="${live_report}LIVE: runtime $rt, update group $group"$'\n'
    if [[ "$rt" != "$runtime" ]]; then
      wrong="$rt"
    fi
    groups="${groups:+$groups }$group"
  done <<< "$summary"
  if [[ -z "$groups" ]]; then
    return 1
  fi
  if [[ -n "$wrong" ]]; then
    publish_stage="runtime"
    echo "FATAL: eas update published for runtime $wrong, not $runtime (update group $groups)." >&2
    return 1
  fi
  published_groups="$groups"
  publish_stage="maps"
  upload_source_maps || return 1
  publish_stage="done"
}

# Says what is live and what is left after publish "$1" failed; $2 is 1 when
# the legacy leg was still to come.
report_failure() {
  local runtime="$1" pending="$2"
  case "$publish_stage" in
    eas)
      if [[ -z "$live_report" ]]; then
        if [[ "$legacy_only" == "1" ]]; then
          echo "FATAL: eas update for runtime $runtime failed (above); nothing was published. Run $(legacy_only_command) again once the cause is fixed." >&2
        else
          echo "FATAL: eas update for runtime $runtime failed (above); nothing was published. Run pnpm release:ota again once the cause is fixed." >&2
        fi
        return
      fi
      echo "FATAL: eas update for runtime $runtime failed (above); nothing was published for runtime $runtime." >&2
      ;;
    summary)
      echo "FATAL: the runtime $runtime update is LIVE; only reading its update group failed. eas update output kept at $publish_out. To find the group: pnpm dlx eas-cli@20.3.0 update:list --branch production --runtime-version $runtime --json --non-interactive" >&2
      ;;
    maps)
      echo "FATAL: the runtime $runtime update is LIVE; only its source map upload failed." >&2
      ;;
    runtime) ;;
  esac
  keep_work=1
  if [[ -n "$live_report" ]]; then
    printf '%s' "$live_report" >&2
  fi
  if [[ "$publish_stage" == "eas" ]]; then
    # The store runtime is live, this legacy leg is not.
    echo "Do not run the full release again (runtime $store_runtime would get a second update group). Publish runtime $LEGACY_RUNTIME alone: $(legacy_only_command)" >&2
    return
  fi
  echo "Do NOT run pnpm release:ota again: that would publish a second update group, and phones would be offered a second restart." >&2
  if [[ "$publish_stage" == "summary" || "$publish_stage" == "maps" ]]; then
    echo "Upload the source maps from apps/mobile, with .env.local loaded, before anything changes dist/: pnpm dlx @sentry/cli@3.8.2 sourcemaps upload --org \"\$SENTRY_ORG\" --project \"\$SENTRY_PROJECT\" dist/_expo/static/js" >&2
  fi
  if [[ "$publish_stage" == "runtime" ]]; then
    echo "Find out why before publishing anything else." >&2
  elif [[ "$pending" == "1" ]]; then
    echo "Runtime $LEGACY_RUNTIME was NOT published. Once the above is done, publish it alone: $(legacy_only_command)" >&2
  fi
}

store_groups=""
if [[ "$store_leg" == "1" ]]; then
  if ! publish "$store_runtime" ""; then
    report_failure "$store_runtime" "$legacy_leg"
    exit 1
  fi
  store_groups="$published_groups"
fi

if [[ "$legacy_leg" == "1" ]]; then
  if ! publish "$LEGACY_RUNTIME" "$LEGACY_RUNTIME"; then
    report_failure "$LEGACY_RUNTIME" 0
    exit 1
  fi
  legacy_line="Runtime $LEGACY_RUNTIME: update group $published_groups"
fi

echo "Published:"
if [[ "$store_leg" == "1" ]]; then
  echo "Runtime $store_runtime: update group $store_groups"
fi
if [[ -n "$legacy_line" ]]; then
  echo "$legacy_line"
fi
if [[ "$store_leg" == "1" && "$legacy_leg" == "1" ]]; then
  echo "OTA published for runtimes $store_runtime and $LEGACY_RUNTIME + source maps uploaded."
elif [[ "$store_leg" == "1" ]]; then
  echo "OTA published for runtime $store_runtime + source maps uploaded."
else
  echo "OTA published for runtime $LEGACY_RUNTIME + source maps uploaded."
fi
