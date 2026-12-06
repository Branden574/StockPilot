# Phone app OTA (EAS Update) runbook

How to ship a JavaScript-only update to the StockPilot phone app without a new
store build, check what phones are served, and roll it back. For a native build
see [mobile-release.md](./mobile-release.md), and the native-safety rule below
for which one a change needs.

Every command here runs eas-cli 20.3.0 through `pnpm dlx eas-cli@20.3.0`, the
version the release scripts in `apps/mobile/package.json` pin. eas-cli is not a
dependency of the repository, so `pnpm exec eas-cli` does not work. Do not use
`npx eas-cli@latest` or a global `eas`: another version can bundle, upload or
resolve the environment differently from the one these steps were checked
against.

## Publish: `pnpm release:ota`

From the main checkout, on `main`, up to date and clean (see "Before you
publish"):

```bash
git switch main && git pull --ff-only
git status --short                 # must print nothing
pnpm install --frozen-lockfile     # whenever a merged PR changed pnpm-lock.yaml or patches/
cd apps/mobile
EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota -m "What changed, in one sentence"
```

`pnpm release:ota` with no arguments uses the last commit's message instead.

`EXPO_PUBLIC_LIQUID_GLASS` is the Liquid Glass rollout the update ships with,
and every publish must name it: `off` (classic for everyone), `opt-in`
(classic unless the person chose Liquid Glass) or `default` (Liquid Glass
unless the person chose Classic). Give the rollout phones have now: the
value the last production update printed ("Liquid Glass rollout in this
update: ..." at the top of its release log), unless this update is the one
meant to change it. It is inlined into the bundle, so an update without it
would turn every phone it reaches back to classic, and a wrong one changes the
look of every phone it reaches.

What it does (`apps/mobile/scripts/release-ota.sh`):

1. Stops unless `EXPO_PUBLIC_LIQUID_GLASS` from the command is `off`, `opt-in`
   or `default` (unset and empty are refused), and prints the value it
   publishes with. It stops too when `apps/mobile/.env.local` names it (that
   file would override the command), keeps the command's value read-only and
   sets it again after loading the file, so no line in that file can change
   what is published or printed (`scripts/liquid-glass-rollout.sh`). EAS server-side variables of the `production` environment
   win over the shell, so none may set it.
2. Stops unless `apps/mobile/.env.local` exists (a link to the real settings,
   kept outside the repository) and sets `EXPO_PUBLIC_SENTRY_DSN` and
   `SENTRY_AUTH_TOKEN`, then loads it into the shell, so its `EXPO_PUBLIC_*`
   values are bundled.
3. Checks, before anything is published:
   - `SENTRY_ORG` and `SENTRY_PROJECT` are set (the upload after the first
     publish needs them; a missing one used to stop the script between the
     two publishes);
   - the EAS `production` environment does not name `OTA_LEGACY_RUNTIME` or
     `EXPO_PUBLIC_LIQUID_GLASS` (`eas update --environment production` layers
     server variables over your shell). It lists both the project's variables
     (`eas env:list production`) and the account-wide ones
     (`--scope account`): `eas update` reads the app's variables for the
     environment (`environmentVariablesIncludingSensitive`), and checking both
     scopes covers whichever of them that includes. The check reads names
     only and prints no value. An environment with no variables passes; a
     listing that fails or cannot be read refuses. Limit: it checks names in
     the `production` environment as `eas env:list` shows them, so a variable
     the listing could not show would not be seen;
   - both runtimes. Every update goes to two runtimes until phones on the
     1.4.0 binary have upgraded (owner decision 2026-12-06): the store runtime
     (`STORE_VERSION` in `app.config.ts`, 1.5.0) and `LEGACY_RUNTIME` in the
     script (1.4.0). It reads both from `app.config.ts` as eas-cli will
     (`scripts/ota-legacy/native-set.mjs runtime`; `OTA_LEGACY_RUNTIME=1.4.0`
     makes the config resolve 1.4.0, and only the script sets it: it is
     refused from your shell and from `.env.local`);
   - the native surface: autolinked native modules with their versions, every
     config plugin with its options, the introspected Info.plist and
     entitlements (`expo config --type introspect`), scheme, bundle id,
     associated domains, `updates` and `runtimeVersion`, against the 1.4.0
     binary's in `scripts/ota-legacy/runtime-1.4.0.json` (iOS build 54, commit
     79e126619). A difference not listed under `accepted` there refuses; a
     native module that binary lacks is never accepted. The config is read
     with `EXPO_NO_DOTENV=1` and without `SENTRY_*` or `EXPO_PUBLIC_*`, so
     `.env.local` (which `expo config` would otherwise load itself, and which
     sets `SENTRY_ORG` / `SENTRY_PROJECT` on the release Mac) changes nothing;
   - the JavaScript: the accepted module version differences are proven only
     for the JavaScript that already ran on build 54 (`provenThrough` in the
     same file: the commit of the last production 1.4.0 update checked). A
     shipped file under `apps/mobile/app` or `apps/mobile/src` (tests excluded)
     changed since then, committed or not, that imports a module on the
     record's `jsGated` list refuses, with the list. Re-prove it (below) and
     pass `--legacy-proven-at <commit>`.
     `jsGated` is the accepted version changes whose native API the app's
     JavaScript calls directly: the `expo-*` native modules
     (`expo-notifications`, `expo-image-picker`, `expo-image-manipulator`,
     `expo-updates`, `expo-modules-core`, `expo-camera` and the rest), each
     with its reason. `jsNotGated` lists `react-native`, `expo` and
     `expo-router` (decision 2026-12-06, under the owner's delegation): their
     JavaScript ships inside the update itself, their native side differs from
     build 54 only by a patch release in the same minor, and every 1.4.0
     update since 2026-12-03 ran on build 54 with them. Every accepted module
     version change must be on exactly one of the two lists, or the check
     refuses to run; a new accepted module goes on `jsGated` unless there is a
     reason like those. The exemption limits itself: a `jsNotGated` module
     whose difference from build 54 is more than a patch bump in the same
     major.minor (for example `react-native` 0.86 to 0.87) refuses the check
     until it moves to `jsGated`. And whatever the package, a changed file
     that reaches native code directly refuses too: `NativeModules`,
     `TurboModuleRegistry`, `requireNativeComponent`,
     `codegenNativeComponent`, `requireNativeModule`,
     `requireOptionalNativeModule`, or a deep import of `expo/*` (such as
     `expo/fetch`; plain `expo` is not one). The match is by name, so a
     comment that names one of these counts too.
   A refusal stops both publishes. `--skip-legacy-if-refused` publishes for
   the store runtime only instead, and says that 1.4.0 phones will not get the
   update.
4. Publishes, twice, with the same arguments:
   `pnpm dlx eas-cli@20.3.0 update --channel production --environment production --non-interactive --json`
   with your `-m "..."`, or with `--auto` (the last commit's message) when you
   gave no arguments; first for the store runtime, then with
   `OTA_LEGACY_RUNTIME=1.4.0`. After each, the runtime eas-cli reports must be
   the one checked, or the script stops.
   - `--channel production` publishes on the branch the `production` channel
     points to (the `production` branch), the channel every store build
     listens to (`eas.json`).
   - `--environment production` is required; see the next section.
   - No `--platform` flag: with this Expo SDK, eas-cli 20.3.0 exports iOS and
     Android (never web), so one update group carries both.
5. After each publish, uploads that update's source maps from
   `dist/_expo/static/js` to Sentry (`@sentry/cli@3.8.2 sourcemaps upload`).
   The maps exist only in this checkout's `dist/`, right after the publish;
   without them every crash from the update is unreadable.

It ends with both runtimes and both update groups, then
`OTA published for runtimes 1.5.0 and 1.4.0 + source maps uploaded.`

When it stops after an `eas update` succeeded, that update is LIVE. The script
says so, lists every live runtime and update group (`LIVE: runtime ...,
update group ...`), keeps the eas output when the group could not be read
(with the `update:list` command to find it), prints the source map upload
command, and says what is left to publish. Do NOT run `pnpm release:ota` again
then: a second run publishes a second update group, and phones are offered a
second restart. If the 1.4.0 leg is what is left, publish it alone with the
command the script prints:

```bash
EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota --legacy-only -m "the same message"
```

`--legacy-only` runs every check and publishes only for 1.4.0. Only when the
first `eas update` itself failed was nothing published, and running again is
safe (the script says which).

### Re-prove the 1.4.0 leg (`--legacy-proven-at`)

When the check lists changed files that import a `jsGated` module (for example
a screen that now uses `expo-camera` in a new way), prove that JavaScript on build 54's native code before it reaches 1.4.0
phones:

1. A simulator build of commit 79e126619 (build 54's commit) on the `ota-test`
   channel, from a throwaway worktree of that commit (its `eas.json` predates
   the `simulator-ota-test` profile: add the profile there only).
2. From the commit under test, publish to that channel for runtime 1.4.0:
   `OTA_LEGACY_RUNTIME=1.4.0 EXPO_PUBLIC_LIQUID_GLASS=<rollout> bash scripts/release-ota-test.sh ota-test --message 'Proof <commit>'`.
3. Launch it, take the update, walk every listed file's screens; no crash, no
   red box.
4. Publish from that commit with
   `EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota --legacy-proven-at <commit> -m "..."`.
   The flag changes no file: it only tells the check to look for changes since
   `<commit>`. Then record the new `provenThrough` (commit and evidence) in
   `scripts/ota-legacy/runtime-1.4.0.json` in a pull request.

### Retiring the 1.4.0 leg

Retire it once 1.4.0 phones have upgraded: when iOS insights (EAS Insights or
App Store Connect, active devices by app version) show 1.5.0 as the large
majority. Set `readonly LEGACY_RUNTIME=""` in `scripts/release-ota.sh` (the
script header says how); the script then publishes for the store runtime only,
with no native check. Phones left on 1.4.0 keep their last update.

Never publish with a hand-typed `eas update` or the older
`eas update --branch production`: they skip the checks above and the source
map upload, and without `--environment production` the publish either stops or
bundles without the production environment.

### `--environment production` is required

- eas-cli 20.3.0 requires `--environment` for projects on Expo SDK 55 or newer
  (this app is on SDK 57). Without it a non-interactive `eas update` stops with
  "The `--environment` flag must be set when running in `--non-interactive`
  mode." (first hit 2026-08-14, fixed in the script by PR #133). With `--auto`
  it does not stop: it skips that check and bundles without the production
  environment, which is why the script passes the flag on both paths.
- It names the EAS environment whose server-side variables are added to the
  bundling environment: `production`, the one the store builds use
  (`eas.json`, `build.production.environment`), so an update gets the same
  server-side variables as the binary it lands on. Those variables win over
  the same names in your shell, and eas-cli then turns off Expo's own `.env`
  file loading for the export, which is why the script loads `.env.local` into
  the shell first. (`eas update` never reads a build profile's inline `env`
  in `eas.json`; `.env.local` supplies those values.)
- An update published under another environment, or none, is how a value such
  as the API base can change under a shipped app.
- No server-side variable of the `production` environment may set
  `OTA_LEGACY_RUNTIME` or `EXPO_PUBLIC_LIQUID_GLASS`: either would win over
  the script (`OTA_LEGACY_RUNTIME` would publish the store update for 1.4.0).
  `pnpm release:ota` checks the variable names before it publishes anything.

## Before you publish

1. The change is JavaScript and assets only (the native-safety rule below).
2. The main checkout, on `main`, after `git pull --ff-only`, with
   `git status --short` printing nothing. `eas update` does not require a
   commit here (`eas.json` sets no `requireCommit`): it bundles the working
   tree as it is, uncommitted edits and untracked files included. A worktree,
   an old branch or a dirty tree would publish whatever it holds to every
   phone on the channel.
3. `pnpm install --frozen-lockfile` in that checkout whenever a merged PR
   changed `pnpm-lock.yaml` or `patches/`. Metro bundles whatever
   `node_modules` holds: on 2026-09-25 the first export after a lockfile
   change still bundled the old, unpatched packages.
4. A fresh terminal, with no lab, local or other project settings loaded. An
   `EXPO_PUBLIC_*` variable that `.env.local` does not set is bundled as the
   shell holds it.
5. Record the rollback anchor, the group phones run now (the first group
   listed):

   ```bash
   cd apps/mobile
   pnpm dlx eas-cli@20.3.0 update:list --branch production --runtime-version 1.4.0 --json --non-interactive
   ```

   Note its group id, message and creation time, and its iOS launch hash (as
   in "Verify after publishing", step 2). Do it for `--runtime-version 1.5.0`
   too: each publish goes to both runtimes (`STORE_VERSION` in
   `apps/mobile/app.config.ts` and `LEGACY_RUNTIME` in
   `scripts/release-ota.sh`), and each has its own rollback anchor.

## Verify after publishing

1. `update:list` as above: the new group is first, for the expected runtime
   version, with iOS and Android.
2. What phones are served. Read the manifest the `production` channel serves
   for this runtime (read only, no credentials):

   ```bash
   curl -s https://u.expo.dev/68235e4f-fd32-4c8c-a2b5-9f9df663e6cc \
     -H 'expo-platform: ios' -H 'expo-runtime-version: 1.4.0' \
     -H 'expo-channel-name: production' -H 'expo-protocol-version: 1' \
     -H 'accept: multipart/mixed'
   ```

   The first part of the answer is JSON: `id` is the iOS update's id and
   `launchAsset.hash` the bundle's SHA-256, base64url without padding. It must
   equal the local export's, from `apps/mobile`:

   ```bash
   openssl dgst -sha256 -binary dist/_expo/static/js/ios/entry-*.hbc | openssl base64 -A | tr '+/' '-_' | tr -d '='
   ```

3. The bundle names no lab or local host. The authoritative check is the
   API address the served manifest carries, from the same request as step 2
   (the first JSON part of the answer):

   ```bash
   curl -s https://u.expo.dev/68235e4f-fd32-4c8c-a2b5-9f9df663e6cc \
     -H 'expo-platform: ios' -H 'expo-runtime-version: 1.4.0' \
     -H 'expo-channel-name: production' -H 'expo-protocol-version: 1' \
     -H 'accept: multipart/mixed' | python3 -I -c "import sys,json; t=sys.stdin.read(); m=json.JSONDecoder().raw_decode(t[t.index('{'):])[0]; print(m['extra']['expoClient']['extra']['apiUrl'])"
   ```

   It must print `https://stockpilotusa.com`. Anything else (a lab host,
   `localhost`, an address with a port) is a stop: publish a good update.

   Then count the host names in the local export, from `apps/mobile`. This
   Mac's `grep` is ugrep, and `-c` counts lines, not matches (a Hermes bundle
   has few lines), so count byte matches in python:

   ```bash
   python3 -I -c "import re,glob; b=open(glob.glob('dist/_expo/static/js/ios/entry-*.hbc')[0],'rb').read(); print('localhost:3000', len(re.findall(rb'localhost:3000(?![0-9])',b))); print('127.0.0.1:port', len(re.findall(rb'127\.0\.0\.1:[0-9]',b))); print('localhost:5xxxx', len(re.findall(rb'localhost:5[0-9]{4}(?![0-9])',b)))"
   ```

   It must print exactly `1`, `0`, `0`. The one `localhost:3000` is the
   development-only literal in `apps/mobile/src/lib/api-host.ts` (the
   `if (input.dev)` branch of `resolveApiUrl`; a release never returns it and
   falls back to `https://stockpilotusa.com`). More than one `localhost:3000`,
   or any `127.0.0.1:<port>` or `localhost:5xxxx`, is a stop. (A release
   bundle also contains library defaults such as `localhost:8081` and
   `localhost:30000`; these patterns leave those out. The updates published
   on 2026-11-21, 2026-11-23 and 2026-11-28 each carried the one literal and
   are healthy.)

4. On a phone: a real phone signed in to Demo Co. A simulator build has no
   channel and never receives production updates (to prove update behaviour
   on a simulator, use the test channel below). Quit the app completely and
   open it: it opens once, on the version it has, and expo-updates downloads
   the update in the background. A few seconds later it says "Update ready"
   (`apps/mobile/src/lib/ota-update-prompt.ts`). Restart now shows one dark
   restart screen and one launch animation, and Settings then shows the new
   `#id`. After Later, the next open from closed applies the update with one
   launch screen. The message waits while the person scans, counts, types,
   or has a sheet or a draft open. A phone still on a bundle from before this
   message existed (October 2026) restarts by itself once, the old way, when
   it loads the update.
5. `pnpm dlx eas-cli@20.3.0 update:insights <group id> --non-interactive`
   shows launches and crashes as phones pick it up.

## Roll back

A rollback republishes an update group that is already on EAS. Nothing is
bundled again, so phones get exactly the bundle and assets that group carried,
and no `--environment` is involved. Run it from `apps/mobile` in the main
checkout (eas-cli reads the project from `app.config.ts`). Never roll back by
running `eas update` or `pnpm release:ota` from an older checkout: that
bundles again, with whatever code, packages and environment that checkout and
shell hold.

**The bad group is still the latest on its branch for its runtime version:**

```bash
pnpm dlx eas-cli@20.3.0 update:rollback <bad group id> \
  --message "Roll back <bad group id>: <why>" --non-interactive
```

It republishes the group published before it; when there is none, it
publishes a roll back to the embedded update (the bundle built into the store
binary). The group id is required in non-interactive mode; without
`--message` the message is `Roll back to "<previous message>" (group: <id>)`.

**Any known-good group** (the anchor you recorded, or once a later group has
been published):

```bash
pnpm dlx eas-cli@20.3.0 update:republish --group <good group id> \
  --message "Republish <good group id>: <why>" --non-interactive
```

It republishes that group's iOS and Android updates as a new group at the head
of the same branch, for the same runtime version. `--message` is required in
non-interactive mode.

Then verify as after a publish: `update:list` shows the republished group
first, and the manifest's `launchAsset.hash` equals the anchor's recorded
hash. Phones download the republished group at their next open from closed,
or at a return to the app at least 30 minutes after the last check. They then
offer it with "Update ready", and it applies at Restart now or at the next
open from closed. Before going back across a change to how the app stores unsent
work (the offline queue and outbox code in `apps/mobile/src/lib`), check that
the older bundle reads what the newer one wrote.

## Channels, branches and runtime versions

- `eas.json`: the `production` build profile sets `channel: production` and
  `environment: production`; `preview` builds listen on `preview`. Simulator
  and development builds have no channel. The one exception is the
  `simulator-ota-test` profile: a simulator build that listens on the
  `ota-test` channel, only for the simulator proof below. Never add a channel
  to the plain `simulator` profile, or branch simulator builds would receive
  updates.
- The `production` channel points at the `production` branch;
  `pnpm release:ota` publishes there through `--channel production`.
- `runtimeVersion.policy` is `appVersion` (`app.config.ts`): an update reaches
  only installed builds whose app version equals `version` when it was
  published (1.5.0 now, `STORE_VERSION`). `pnpm release:ota` also publishes
  each update for the 1.4.0 binary (see "Publish"). Phones on any older app
  version keep receiving their own version's latest update.

## Prove phone-update behaviour on a simulator (test channel)

How the app downloads, offers and applies an update (the "Update ready"
message) can be proved on a simulator without touching production. Never
production:

- Build with the `simulator-ota-test` profile: the `simulator` profile on the
  `ota-test` channel (and its `ota-test` branch). No store or TestFlight build.
- Publish every test update with `scripts/release-ota-test.sh`, from
  `apps/mobile` in the worktree under test, naming the Liquid Glass rollout
  as for `pnpm release:ota` (`default` proves what phones get at G3; the
  `simulator-ota-test` build embeds `default`, and an update without the flag
  would turn it to classic):

  ```bash
  EXPO_PUBLIC_LIQUID_GLASS=default bash scripts/release-ota-test.sh ota-test --message 'Proof U1'
  ```

  It refuses an empty channel, `production` and `preview`, refuses a missing
  or unknown rollout and an `.env.local` that names it (the same checks as
  `pnpm release:ota`, in `scripts/liquid-glass-rollout.sh`), loads
  `.env.local` into the shell without printing it (with
  `--environment production`, eas-cli turns off Expo's own `.env` loading),
  publishes iOS only, runs the host check from "Verify after publishing"
  (step 3) on the bundle, and uploads no source maps. If the host check
  fails, only the test channel received the update: publish a good one there.

- Simulators never send Sentry events. Sign in to Demo Co only and change no
  data.

Steps:

1. Create the channel once:
   `pnpm dlx eas-cli@20.3.0 channel:create ota-test --non-interactive`
   (`channel:view ota-test --non-interactive` shows it when it exists).
2. Build: `pnpm dlx eas-cli@20.3.0 build --platform ios --profile simulator-ota-test --non-interactive --no-wait --json`,
   wait for `build:view <id> --json` to say `FINISHED`, download the
   artifact and unpack the `.app`.
3. Check the binary: `plutil -p <app>/Expo.plist` shows
   `EXUpdatesRequestHeaders` with `expo-channel-name` `ota-test`,
   `EXUpdatesRuntimeVersion` `1.4.0`, `EXUpdatesCheckOnLaunch` `ALWAYS` and
   `EXUpdatesLaunchWaitMs` `0`, and `strings <app>/main.jsbundle` contains
   the message "An update for StockPilot is ready. The app will restart to
   finish installing it."
4. Install it on a new simulator (dark appearance, so a white frame stands
   out). Read the expo-updates log in the app's data container
   (`Library/Application Support/dev.expo.modules.core.logging.expo-updates.txt`)
   and its database (`Library/Application Support/.expo-internal/expo-v11.db`,
   read only). Every check must find the lines it expects: a count of 0
   passes only when the same check also found its positive lines.
5. The phases, each with a screen recording:
   - Nothing published yet: the launch logs `startStartup`, `check`,
     `checkCompleteUnavailable`, `endStartup`; no download, no message.
   - Publish U1, then quit and open: one launch sequence and no white frame,
     then "Update ready"; the log shows the download with
     `isUpdatePending: true` and no `restart`.
   - Restart now: exactly one `restart`, one dark restart screen, one launch
     animation, the footer shows U1, and no message after it.
   - Publish U2, then go to the home screen and back: the return checks and
     downloads U2, and the message shows; Later; moving between tabs for a
     minute brings no message; the next return shows it again with no new
     check (the 30-minute gap).
   - The message waits for a scan, the new-count screen, a sheet, an alert
     (never confirm it), the software keyboard, a tour, a photo picker
     (cancel it) and a focused field with no keyboard, and shows within a few
     seconds once each is done.
   - At the largest Dynamic Type size the message is complete and both
     buttons can be reached; VoiceOver reads the title, the message, Later and
     Restart now.
   - Later, then quit and open: one launch sequence, no `restart`, the
     footer shows U2, and no message.
   - On an iPad, in the first session: the message is centred, in both
     orientations, and tapping Restart now restarts once. With a hardware
     keyboard, Escape chooses Later. On iOS 27 Return does not choose Restart
     now, although Restart now is the alert's preferred action: that is how
     iOS's own alert behaves, not a failure.
6. Clean up: delete the test simulators. Keep the profile and the channel for
   the next proof.

A local release build is not a substitute: it has no channel header, bundles
with local settings, and Xcode 27's iOS SDK crashes an SDK 57 app at launch.

## The native-safety rule (build #23 baseline)

An OTA can ONLY safely ship changes that are pure JS + bundled assets. The
runtime version is pinned by `app.config.ts` (`runtimeVersion.policy:
'appVersion'`), so an OTA is only delivered to installed builds whose runtime
matches. That keeps a JS bundle from loading against a native binary it wasn't
built for — but it does NOT stop YOU from shipping an OTA that _calls_ a native
API the installed build doesn't have.

If a change touches ANY of the following, it needs a NEW native build
(`pnpm release:ios`, see mobile-release.md), not an OTA:

- a new/removed/upgraded native module or Expo config plugin (`app.config.ts`
  `plugins`, or any dependency with native code)
- `app.config.ts` native fields: `ios.infoPlist`, entitlements, permissions,
  `runtimeVersion`, bundle identifier
- anything that changes the native runtime contract

When in doubt, build. A bad OTA reaches every device on the channel instantly.

### Bump the app version when a native build CHANGES the module set

The rule above covers "don't OTA a native API the build lacks." The **inverse**
bit us 2026-06-18 and is just as fatal: a NEW native build that _removes_ (or
adds/upgrades) a module while keeping the same `version` inherits the OLD
runtime's OTA history. Because `runtimeVersion.policy: 'appVersion'`, builds
#31/#32 (`expo-location`/`expo-task-manager` removed, still `version: '1.0.0'`)
shared runtime `1.0.0` with every prior `1.0.0` OTA — including bundles
published BEFORE the removal that `import` `expo-location`. expo-updates served
the latest `1.0.0` OTA (which touched the now-missing native module) to the new
binary → **crash on launch, every time** (the embedded bundle is fine; the
stale OTA overrides it on the second+ launch).

**Rule:** when a production build ADDS, REMOVES, or upgrades a native module /
config plugin / permission, **bump `version` in `app.config.ts` in the same
change** (e.g. `1.0.0 → 1.0.1`). The new binary then gets a fresh
`runtimeVersion` with no prior (incompatible) OTA history — it loads its own
embedded bundle and only ever receives OTAs published from matching code.

**Recovery if you already shipped the native build WITHOUT bumping** (as on
2026-06-18): publish a fresh OTA from the post-change code
(`EXPO_PUBLIC_LIQUID_GLASS=<rollout> pnpm release:ota` from an up-to-date,
clean `main`, with the rollout phones have now: see "Publish") so the latest
update for that runtime is compatible again; it supersedes the stale one. Already-installed copies that
cached the bad bundle must **delete + reinstall** (a fast crash can kill the
process before the corrected OTA finishes downloading in the background).

Build #23 is the known-good native baseline (see MEMORY:
`reference_mobile_items_perf_solved`). Do NOT reintroduce FlashList 1.7 or
Supabase server-side image transforms via OTA — both crashed builds previously.

## Gotchas we have actually hit

1. **The API base URL.** `app.config.ts` takes `extra.apiUrl` from
   `EXPO_PUBLIC_API_URL` at bundle time and falls back to
   `http://localhost:3000` when it is unset. On 2026-06-04 an `eas update` run
   without it baked localhost into the bundle and broke every API call on
   phones. `apps/mobile/src/lib/api.ts` now replaces a missing or localhost
   value with `https://stockpilotusa.com` in a release bundle, and
   `pnpm release:ota` loads the value with the rest of `.env.local`; the
   host check in "Verify after publishing" catches a lab or local host.

2. **`query-string@7.1.3` must stay a direct dependency of `apps/mobile`.**
   `expo-router` resolves `query-string` at runtime, and under pnpm's strict
   (non-hoisted) `node_modules` layout it is NOT visible transitively — it must
   be a direct entry in `apps/mobile/package.json` (it currently is, pinned to
   `7.1.3`). Removing it breaks routing on device. Do not "clean it up".

3. **Platforms.** Older eas-cli versions bundled web for `--platform all` and
   failed (the app has no `react-native-web`), hence the old advice to always
   pass `--platform ios`. eas-cli 20.3.0 exports iOS and Android only for
   `all` with this SDK, and the script publishes both.

4. **Stale `node_modules`** in the main checkout after a lockfile change
   (2026-09-25): see "Before you publish", step 3.

## Build number / versioning note

Do NOT hand-edit `ios.buildNumber` in `app.config.ts`. `eas.json`'s `production`
profile sets `autoIncrement: true` with `cli.appVersionSource: 'remote'`, so EAS
manages the real build number remotely and bumps it on each production build. The
`buildNumber: '1'` literal is only a local/dev fallback; editing it has no effect
on store builds and only creates drift.
