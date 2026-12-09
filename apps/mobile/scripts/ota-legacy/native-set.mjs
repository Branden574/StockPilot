// The native surface of a phone binary, and whether this tree's JavaScript may
// be published to an older binary. Used by release-ota.sh (`pnpm release:ota`)
// before the legacy-runtime publish, and by src/lib/ota-legacy-runtime.test.ts.
//
// Why: runtimeVersion.policy is 'appVersion', so a phone update for runtime
// 1.4.0 runs on the 1.4.0 App Store binary (iOS build 54), whatever native
// code it was built with. JavaScript that imports a native module that binary
// lacks crashes those phones at launch (builds #31/#32 did exactly that). So
// the legacy publish goes ahead only when:
//   1. this tree's native surface equals the one recorded for that binary,
//      apart from differences someone reviewed and listed by hand
//      (runtime-<version>.json, "accepted"); a native module the binary lacks
//      is never accepted; and
//   2. no shipped JavaScript file (apps/mobile/app, apps/mobile/src, tests
//      excluded) changed since the commit the evidence covers ("provenThrough")
//      imports a module on the record's "jsGated" list: the accepted version
//      changes whose native API the app's JavaScript calls directly (the expo-*
//      native modules). Those differences are proven only for the JavaScript
//      that ran on the binary; new uses need a new proof (an ota-test update on
//      a build-54 binary), named with --proven-at, which changes no file.
//      react-native, expo and expo-router are on "jsNotGated" (decision
//      2026-12-06): their JavaScript ships inside the update itself and their
//      native differences are patch releases every 1.4.0 update since
//      2026-12-03 ran on. Every accepted version change is on exactly one of
//      the two lists, each with a reason, or the record is refused. The
//      exemption limits itself: a jsNotGated module whose difference from the
//      binary is more than a patch bump in the same major.minor refuses the
//      record. And whatever the package, a changed file that reaches native
//      code directly (NativeModules, TurboModuleRegistry,
//      requireNativeComponent, codegenNativeComponent, requireNativeModule,
//      requireOptionalNativeModule, or a deep import of expo/*) needs the
//      same proof.
//
// The native surface, iOS (Android is not released):
//   - modules:      every Expo module (`expo-modules-autolinking resolve`) and
//                   every React Native module with iOS code (`... react-native-config`),
//                   as name -> installed version, transitive ones included, and
//                   react-native itself;
//   - plugins:      every config plugin with its options (name -> options, {}
//                   when it has none);
//   - infoPlist:    the final Info.plist after every plugin ran
//                   (`expo config --type introspect`), less the two version keys
//                   (the runtime probe checks the version; EAS sets the build
//                   number);
//   - entitlements: the introspected entitlements;
//   - config:       scheme, ios.bundleIdentifier, ios.associatedDomains,
//                   updates and runtimeVersion.
// The tree is read as EAS builds from it: an ios/ or android/ folder that git
// does not track (a local `expo prebuild` or `pod install`) is not read, because
// `expo config --type introspect` would parse a local ios/<App>/Info.plist
// instead of the config's own result (collectNativeSet, withBuildTree).
// The config is evaluated with no SENTRY_*, EXPO_PUBLIC_*, OTA_LEGACY_RUNTIME or
// EAS_BUILD in the environment and with EXPO_NO_DOTENV=1 (`expo config` would
// otherwise load the app's .env files itself), so the surface depends on
// neither the shell nor a local .env.local (the Sentry plugin's organization
// and project come from the environment and only steer the build's source map
// upload).
//
// Commands:
//   node scripts/ota-legacy/native-set.mjs collect [appDir]
//     prints the native surface of the tree at appDir (default: apps/mobile)
//     as JSON; how runtime-1.4.0.json's "binary" was made.
//   node scripts/ota-legacy/native-set.mjs check <runtime> [--proven-at <commit>]
//     exit 0 when both conditions above hold; 3 when the native surface has an
//     unreviewed difference; 4 when changed JavaScript imports a jsGated module
//     since the proof (each one printed); anything else when the check itself
//     could not run.
//   node scripts/ota-legacy/native-set.mjs runtime
//     prints the runtime version app.config.ts resolves in this environment
//     (its `version`, as runtimeVersion.policy is 'appVersion').
//   node scripts/ota-legacy/native-set.mjs summarize <eas-update-json-file>
//     prints "<runtime> <group>" for each update group in `eas update --json`.
//   ... | node scripts/ota-legacy/native-set.mjs eas-env-check
//     reads one `eas env:list production` listing (project or account scope) on
//     stdin and stops when it names OTA_LEGACY_RUNTIME or
//     EXPO_PUBLIC_LIQUID_GLASS (server variables win over the shell in
//     `eas update --environment production`). A listing with no variables
//     passes; one it cannot read refuses. Names only: it never prints a value.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '../..');

/** Exit status of `check` when the native surface differs. */
export const NATIVE_MISMATCH_EXIT = 3;
/** Exit status of `check` when changed JavaScript is not proven on the binary. */
export const UNPROVEN_JS_EXIT = 4;

/** A version string the runtime file may name: three dot-separated numbers. */
const RUNTIME = /^\d+\.\d+\.\d+$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** Info.plist keys left out: the runtime probe checks the version, EAS sets the build number. */
const VERSION_KEYS = new Set(['CFBundleShortVersionString', 'CFBundleVersion']);

/** Server-side EAS variables that would override what the release script sets. */
const FORBIDDEN_SERVER_VARIABLES = ['OTA_LEGACY_RUNTIME', 'EXPO_PUBLIC_LIQUID_GLASS'];

const KINDS = /** @type {const} */ (['module', 'plugin', 'infoPlist', 'entitlements', 'config']);
const FIELD = { module: 'modules', plugin: 'plugins', infoPlist: 'infoPlist', entitlements: 'entitlements', config: 'config' };

/**
 * @typedef {{ modules: Record<string, string>, plugins: Record<string, unknown>, infoPlist: Record<string, unknown>, entitlements: Record<string, unknown>, config: Record<string, unknown> }} NativeSet
 * @typedef {{ kind: 'module' | 'plugin' | 'infoPlist' | 'entitlements' | 'config', name: string, binary: unknown, current: unknown }} NativeDifference
 * @typedef {NativeDifference & { reason: string }} AcceptedDifference
 * @typedef {{ name: string, reason: string }} GateEntry
 * @typedef {{ runtime: string, about?: string, binary: NativeSet & { build: string, easBuildId: string, commit: string, builtAt: string }, provenThrough: { commit: string, evidence: string }, accepted: AcceptedDifference[], jsGated: GateEntry[], jsNotGated: GateEntry[] }} RuntimeRecord
 */

/** Sorted copy of an object's keys, so two sets print and compare the same way. */
function sortKeys(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

/** The plugin name of an app.config plugins entry: 'name' or ['name', props]. */
export function pluginName(entry) {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0];
  throw new Error(`a plugins entry that is neither a name nor [name, props]: ${JSON.stringify(entry)}`);
}

/** Every plugin with its options: name -> options ({} when it has none). */
export function pluginEntries(plugins) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const entry of plugins) {
    const name = pluginName(entry);
    if (name in out) throw new Error(`plugin ${name} is listed twice`);
    out[name] = Array.isArray(entry) && entry[1] !== undefined ? entry[1] : {};
  }
  return sortKeys(out);
}

/** The non-module half of the native surface, from an (introspected) Expo config. */
export function nativeSurfaceFromConfig(exp) {
  const plist = Object.fromEntries(Object.entries(exp.ios?.infoPlist ?? {}).filter(([k]) => !VERSION_KEYS.has(k)));
  return {
    plugins: pluginEntries(exp.plugins ?? []),
    infoPlist: sortKeys(plist),
    entitlements: sortKeys(exp.ios?.entitlements ?? {}),
    config: {
      scheme: exp.scheme ?? null,
      'ios.bundleIdentifier': exp.ios?.bundleIdentifier ?? null,
      'ios.associatedDomains': exp.ios?.associatedDomains ?? null,
      updates: exp.updates ?? null,
      runtimeVersion: exp.runtimeVersion ?? null,
    },
  };
}

/** Deep equality for JSON values. */
function sameJson(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}

/**
 * Every difference between the binary's native surface and this tree's.
 * `binary`/`current` are null where the entry is absent on that side.
 * @param {NativeSet} binary
 * @param {NativeSet} current
 * @returns {NativeDifference[]}
 */
export function diffNativeSets(binary, current) {
  /** @type {NativeDifference[]} */
  const out = [];
  for (const kind of KINDS) {
    const a = binary[FIELD[kind]] ?? {};
    const b = current[FIELD[kind]] ?? {};
    for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const x = a[name] ?? null;
      const y = b[name] ?? null;
      if (!sameJson(x, y)) out.push({ kind, name, binary: x, current: y });
    }
  }
  return out;
}

/** One line for a difference, for the refusal message. */
export function describeDifference(d) {
  const show = (v) => (v === null ? 'absent' : typeof v === 'string' ? v : JSON.stringify(v));
  if (d.kind === 'module' && d.binary === null) {
    return `native module ${d.name}@${d.current} is not in the binary`;
  }
  return `${d.kind} ${d.name}: binary ${show(d.binary)}, this tree ${show(d.current)}`;
}

/**
 * Whether this tree's native surface may go to the binary.
 *
 * Equal surfaces pass. A difference passes only when `accepted` lists exactly
 * it (same kind, name, binary value and current value) with a reason. A native
 * module the binary does not contain NEVER passes, listed or not: that is the
 * launch crash this check exists to stop.
 *
 * @param {NativeSet} binary
 * @param {NativeSet} current
 * @param {AcceptedDifference[]} accepted
 * @returns {{ ok: boolean, unexpected: NativeDifference[], accepted: AcceptedDifference[] }}
 */
export function compareNativeSets(binary, current, accepted) {
  const diffs = diffNativeSets(binary, current);
  /** @type {NativeDifference[]} */
  const unexpected = [];
  /** @type {AcceptedDifference[]} */
  const used = [];
  for (const d of diffs) {
    const newModule = d.kind === 'module' && d.binary === null;
    const match = newModule
      ? undefined
      : accepted.find(
          (a) =>
            a.kind === d.kind &&
            a.name === d.name &&
            sameJson(a.binary, d.binary) &&
            sameJson(a.current, d.current) &&
            typeof a.reason === 'string' &&
            a.reason.trim() !== '',
        );
    if (match) used.push(match);
    else unexpected.push(d);
  }
  return { ok: unexpected.length === 0, unexpected, accepted: used };
}

/**
 * Reads and checks scripts/ota-legacy/runtime-<runtime>.json.
 * @param {string} runtime
 * @returns {RuntimeRecord}
 */
export function readRuntimeRecord(runtime, dir = HERE) {
  if (!RUNTIME.test(runtime)) throw new Error(`not a runtime version: '${runtime}'`);
  const file = path.join(dir, `runtime-${runtime}.json`);
  if (!existsSync(file)) throw new Error(`no native record for runtime ${runtime}: ${file}`);
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const name = path.basename(file);
  if (record.runtime !== runtime) throw new Error(`${name} records runtime '${record.runtime}', not '${runtime}'`);
  const b = record.binary;
  const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!b || !['modules', 'plugins', 'infoPlist', 'entitlements', 'config'].every((k) => isMap(b[k]))) {
    throw new Error(`${name} has no complete "binary" native set`);
  }
  if (!Array.isArray(record.accepted)) throw new Error(`${name} has no "accepted" list`);
  const proven = record.provenThrough;
  if (!proven || !/^[0-9a-f]{40}$/.test(proven.commit ?? '') || typeof proven.evidence !== 'string') {
    throw new Error(`${name} has no "provenThrough" { commit, evidence }`);
  }
  // Every accepted module version change is either gated (new JavaScript that
  // imports it needs a new proof) or not, by an explicit entry with a reason.
  const isGateList = (v) =>
    Array.isArray(v) && v.every((g) => g && typeof g.name === 'string' && typeof g.reason === 'string' && g.reason.trim() !== '');
  for (const field of ['jsGated', 'jsNotGated']) {
    if (!isGateList(record[field])) throw new Error(`${name} has no "${field}" list of { name, reason }`);
  }
  const changes = new Set(
    record.accepted.filter((a) => a.kind === 'module' && a.binary !== null && a.current !== null).map((a) => a.name),
  );
  const seen = new Set();
  for (const g of [...record.jsGated, ...record.jsNotGated]) {
    if (!changes.has(g.name)) throw new Error(`${name}: ${g.name} is gated or exempted but is not an accepted module version change`);
    if (seen.has(g.name)) throw new Error(`${name}: ${g.name} is listed twice in jsGated/jsNotGated`);
    seen.add(g.name);
  }
  for (const c of changes) {
    if (!seen.has(c)) throw new Error(`${name}: accepted module version change ${c} is in neither jsGated nor jsNotGated`);
  }
  // The exemption covers patch releases only: a bigger change re-arms the gate.
  for (const g of record.jsNotGated) {
    const a = record.accepted.find((x) => x.kind === 'module' && x.name === g.name);
    if (!isPatchBump(String(a?.binary), String(a?.current))) {
      throw new Error(
        `${name}: ${g.name} is exempt from the JavaScript proof (jsNotGated), but ${a?.binary} -> ${a?.current} is not a patch bump in the same major.minor; move it to jsGated`,
      );
    }
  }
  return record;
}

/** True when `to` is a later patch of `from`: same major.minor, plain x.y.z, higher patch. */
function isPatchBump(from, to) {
  const parse = (v) => (RUNTIME.test(v) ? v.split('.').map(Number) : null);
  const a = parse(from);
  const b = parse(to);
  return a !== null && b !== null && a[0] === b[0] && a[1] === b[1] && b[2] > a[2];
}

/** The modules whose new imports need a new proof on the binary (the record's jsGated list). */
export function jsGatedModules(record) {
  return new Set(record.jsGated.map((g) => g.name));
}

/**
 * Whether changed shipped files may run on the binary: status 0, or
 * UNPROVEN_JS_EXIT with each file that imports a jsGated module.
 * @param {RuntimeRecord} record
 * @param {{ file: string, text: string }[]} files
 */
export function jsProofStatus(record, files) {
  const gated = jsGatedModules(record);
  const unproven = [];
  for (const { file, text } of files) {
    const hits = [...importedPackages(text).filter((p) => gated.has(p)), ...nativeUsages(text)];
    if (hits.length > 0) unproven.push({ file, modules: hits });
  }
  return { status: unproven.length > 0 ? UNPROVEN_JS_EXIT : 0, unproven };
}

/** The package a bare import specifier names, or null for relative, alias and builtin ones. */
function packageOf(spec) {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('@/') || spec.startsWith('node:')) return null;
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The module specifiers a source file imports (import, export from, require, dynamic import). */
function importedSpecifiers(text) {
  const found = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) found.add(m[1]);
  }
  return [...found];
}

/** The packages a source file imports (import, export from, require, dynamic import). */
export function importedPackages(text) {
  const found = new Set();
  for (const spec of importedSpecifiers(text)) {
    const pkg = packageOf(spec);
    if (pkg) found.add(pkg);
  }
  return [...found].sort();
}

/** APIs that reach native code directly, whatever package they come from. */
const NATIVE_APIS = [
  'NativeModules',
  'TurboModuleRegistry',
  'requireNativeComponent',
  'codegenNativeComponent',
  'requireNativeModule',
  'requireOptionalNativeModule',
];

/**
 * The direct native uses in a source file: the NATIVE_APIS it names, and its
 * deep imports of expo/* (plain 'expo' is not one).
 */
export function nativeUsages(text) {
  const found = new Set();
  for (const api of NATIVE_APIS) {
    if (new RegExp(`\\b${api}\\b`).test(text)) found.add(api);
  }
  for (const spec of importedSpecifiers(text)) {
    if (spec.startsWith('expo/')) found.add(spec);
  }
  return [...found].sort();
}

/** Each file that imports one of `modules`, with those modules. */
export function unprovenImports(files, modules) {
  const out = [];
  for (const { file, text } of files) {
    const hits = importedPackages(text).filter((p) => modules.has(p));
    if (hits.length > 0) out.push({ file, modules: hits });
  }
  return out;
}

const SHIPPED = /\.(tsx?|jsx?|mjs|cjs)$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/**
 * The shipped JavaScript files under app/ and src/ of the app at mobileDir that
 * differ from commit `base`: committed since, uncommitted or untracked
 * (eas update bundles the working tree). Tests and deleted files are left out.
 * `base` must be a commit that is an ancestor of HEAD.
 */
export function changedShippedFiles(mobileDir, base) {
  const git = (...args) => execFileSync('git', args, { cwd: mobileDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (!COMMIT.test(base)) throw new Error(`'${base}' is not a commit id`);
  try {
    git('rev-parse', '--verify', '--quiet', `${base}^{commit}`);
  } catch {
    throw new Error(`${base} is not a commit in this repository`);
  }
  try {
    git('merge-base', '--is-ancestor', base, 'HEAD');
  } catch {
    throw new Error(`${base} is not an ancestor of HEAD: the proof is for another line of history`);
  }
  const root = git('rev-parse', '--show-toplevel').trim();
  const names = new Set([
    ...git('diff', '--name-only', '--diff-filter=d', base, '--', 'app', 'src').split('\n'),
    ...git('ls-files', '--others', '--exclude-standard', '--full-name', '--', 'app', 'src').split('\n'),
  ]);
  const out = [];
  for (const file of [...names].filter(Boolean).sort()) {
    if (!SHIPPED.test(file) || TEST_FILE.test(file)) continue;
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    out.push({ file, text: readFileSync(full, 'utf8') });
  }
  return out;
}

/**
 * The variable names in one `eas env:list` listing. A listing that says it has
 * no variables gives []; one with neither names nor that line throws.
 */
export function easEnvNames(text) {
  const names = [];
  let empty = false;
  for (const raw of text.replace(/\u001b\[[0-9;]*m/g, '').split('\n')) {
    const line = raw.trim();
    if (line === 'No variables found for this environment.') empty = true;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (m) names.push(m[1]);
  }
  if (names.length === 0 && !empty) {
    throw new Error('eas env:list printed no variable names (its output may have changed); refusing to publish without checking them');
  }
  return names;
}

/**
 * The environment the config is evaluated in: the shell's, less what would make
 * it vary, and with the app's .env files off (`expo config` loads them itself,
 * and the release Mac's .env.local sets SENTRY_ORG / SENTRY_PROJECT).
 */
function configEnv() {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => !k.startsWith('SENTRY_') && !k.startsWith('EXPO_PUBLIC_') && k !== 'OTA_LEGACY_RUNTIME' && k !== 'EAS_BUILD',
      ),
    ),
    EXPO_NO_DOTENV: '1',
  };
}

/** The app config of the tree at appDir, as expo evaluates it in this environment. */
function readAppConfig(appDir) {
  const requireFromApp = createRequire(path.join(appDir, 'package.json'));
  const { getConfig } = createRequire(requireFromApp.resolve('expo/package.json'))('@expo/config');
  return getConfig(appDir, { skipSDKVersionRequirement: true }).exp;
}

/** The runtime version a phone update published from appDir now would be for. */
export function resolvedRuntime(exp) {
  const policy = exp.runtimeVersion && typeof exp.runtimeVersion === 'object' ? exp.runtimeVersion.policy : undefined;
  if (policy !== 'appVersion') {
    throw new Error(`runtimeVersion is not { policy: 'appVersion' } (${JSON.stringify(exp.runtimeVersion)}); this script reads the runtime from the version`);
  }
  if (typeof exp.version !== 'string' || !RUNTIME.test(exp.version)) {
    throw new Error(`app.config.ts resolves version '${exp.version}', not a runtime version`);
  }
  return exp.version;
}

/** The prebuild folders a local `expo prebuild` or `pod install` leaves in the app directory. */
const PREBUILD_DIRS = ['ios', 'android'];

/**
 * Whether git tracks anything under `name` in the app at appDir. EAS builds
 * from the tracked tree, so a prebuild folder git does not track (it is in
 * .gitignore, and an app directory outside git has no tracked files) is not
 * part of any binary built there.
 */
function isTracked(appDir, name) {
  try {
    return execFileSync('git', ['ls-files', '--', name], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
  } catch {
    return false;
  }
}

/**
 * Runs `fn` on a directory that reads like the app EAS builds from. `expo
 * config --type introspect` parses ios/<App>/Info.plist when the file exists
 * and falls back to its own template when it does not, so an untracked local
 * ios/ folder (a prebuild from some earlier version) made the surface differ
 * from a clean checkout's with no change to the tree (the 2026-12-08 false
 * alarm on three Info.plist keys, N37). When appDir holds such a folder, `fn`
 * gets a throwaway directory that links to every entry of appDir except the
 * untracked prebuild folders; nothing in appDir is moved, changed or deleted.
 * With none, `fn` gets appDir itself.
 */
function withBuildTree(appDir, fn) {
  const untracked = PREBUILD_DIRS.filter((name) => existsSync(path.join(appDir, name)) && !isTracked(appDir, name));
  if (untracked.length === 0) return fn(appDir);
  const real = realpathSync(appDir);
  const mirror = mkdtempSync(path.join(os.tmpdir(), 'native-set-'));
  try {
    for (const entry of readdirSync(real)) {
      if (untracked.includes(entry)) continue;
      symlinkSync(path.join(real, entry), path.join(mirror, entry));
    }
    return fn(mirror);
  } finally {
    rmSync(mirror, { recursive: true, force: true });
  }
}

/**
 * The native surface of the tree at appDir, read from its installed
 * node_modules, as EAS would build it: an untracked local ios/ or android/
 * folder is not read.
 */
export function collectNativeSet(appDir = MOBILE) {
  return withBuildTree(appDir, collectFromTree);
}

function collectFromTree(appDir) {
  const bin = (name) => {
    const file = path.join(appDir, 'node_modules', '.bin', name);
    if (!existsSync(file)) throw new Error(`${name} is not installed in ${appDir} (run pnpm install)`);
    return file;
  };
  const run = (name, args) =>
    execFileSync(bin(name), args, { cwd: appDir, encoding: 'utf8', env: configEnv(), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });

  /** @type {Record<string, string>} */
  const modules = {};
  const expo = JSON.parse(run('expo-modules-autolinking', ['resolve', '--platform', 'apple', '--json']));
  for (const m of expo.modules ?? []) modules[m.packageName] = m.packageVersion;
  const rn = JSON.parse(run('expo-modules-autolinking', ['react-native-config', '--platform', 'ios', '--json']));
  for (const [name, dep] of Object.entries(rn.dependencies ?? {})) {
    if (!dep?.platforms?.ios) continue;
    const pkg = JSON.parse(readFileSync(path.join(dep.root, 'package.json'), 'utf8'));
    const seen = modules[name];
    if (seen && seen !== pkg.version) throw new Error(`${name} resolves to two versions: ${seen} and ${pkg.version}`);
    modules[name] = pkg.version;
  }
  // React Native itself is not autolinked, but its native core is in the
  // binary and its JavaScript must match it.
  const requireFromApp = createRequire(path.join(appDir, 'package.json'));
  modules['react-native'] = JSON.parse(readFileSync(requireFromApp.resolve('react-native/package.json'), 'utf8')).version;

  const introspected = JSON.parse(run('expo', ['config', '--type', 'introspect', '--json']));
  return { modules: sortKeys(modules), ...nativeSurfaceFromConfig(introspected) };
}

function check(runtime, provenAt) {
  const record = readRuntimeRecord(runtime ?? '');
  const native = compareNativeSets(record.binary, collectNativeSet(MOBILE), record.accepted);
  if (!native.ok) {
    console.error(`The native surface of this tree differs from the runtime ${runtime} binary (${record.binary.build}):`);
    for (const d of native.unexpected) console.error(`  - ${describeDifference(d)}`);
    return NATIVE_MISMATCH_EXIT;
  }
  const base = provenAt ?? record.provenThrough.commit;
  const js = jsProofStatus(record, changedShippedFiles(MOBILE, base));
  if (js.status !== 0) {
    console.error(
      `JavaScript changed since ${base} (the last proof on the runtime ${runtime} binary) imports native modules whose version differs from that binary's (jsGated in runtime-${runtime}.json) or reaches native code directly:`,
    );
    for (const u of js.unproven) console.error(`  - ${u.file} uses ${u.modules.join(', ')}`);
    return js.status;
  }
  console.log(
    `Native surface matches the ${runtime} binary (${record.binary.build}), with ${native.accepted.length} reviewed difference(s) from runtime-${runtime}.json; no changed JavaScript since ${base} imports a jsGated module (${record.jsGated.length} gated, ${record.jsNotGated.length} exempt) or reaches native code directly.`,
  );
  if (provenAt) {
    console.log(
      `Proof taken from --legacy-proven-at ${provenAt}; runtime-${runtime}.json still records ${record.provenThrough.commit}. Record the new proof there in a pull request.`,
    );
  }
  return 0;
}

function main(argv) {
  const [command, arg, ...rest] = argv;
  if (command === 'collect') {
    process.stdout.write(`${JSON.stringify(collectNativeSet(arg ? path.resolve(arg) : MOBILE), null, 2)}\n`);
    return 0;
  }
  if (command === 'check') {
    let provenAt;
    if (rest.length > 0) {
      if (rest.length !== 2 || rest[0] !== '--proven-at' || !COMMIT.test(rest[1])) {
        console.error('usage: native-set.mjs check <runtime> [--proven-at <commit>]');
        return 2;
      }
      provenAt = rest[1];
    }
    return check(arg, provenAt);
  }
  if (command === 'runtime') {
    console.log(resolvedRuntime(readAppConfig(MOBILE)));
    return 0;
  }
  if (command === 'summarize') {
    for (const line of summarizeUpdates(JSON.parse(readFileSync(arg, 'utf8')))) console.log(line);
    return 0;
  }
  if (command === 'eas-env-check') {
    const names = easEnvNames(readFileSync(0, 'utf8'));
    const set = FORBIDDEN_SERVER_VARIABLES.filter((n) => names.includes(n));
    for (const name of set) {
      console.error(
        `FATAL: the EAS production environment sets ${name}. Server variables win over the shell in eas update --environment production, so it would override what pnpm release:ota sets. Delete it there (eas env:delete). Nothing was published.`,
      );
    }
    return set.length > 0 ? 1 : 0;
  }
  console.error('usage: native-set.mjs collect [appDir] | check <runtime> [--proven-at <commit>] | runtime | summarize <eas-update-json> | eas-env-check');
  return 2;
}

/** "<runtime> <group>" per update group in the `eas update --json` output. */
export function summarizeUpdates(updates) {
  if (!Array.isArray(updates) || updates.length === 0) throw new Error('eas update printed no updates');
  const groups = new Map();
  for (const u of updates) {
    if (typeof u?.group !== 'string' || typeof u?.runtimeVersion !== 'string') {
      throw new Error('an update without a group or runtimeVersion');
    }
    const seen = groups.get(u.group);
    if (seen && seen !== u.runtimeVersion) throw new Error(`group ${u.group} has two runtime versions`);
    groups.set(u.group, u.runtimeVersion);
  }
  return [...groups].map(([group, runtime]) => `${runtime} ${group}`);
}

if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`FATAL: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
