// The native surface of a phone binary, and whether this tree's JavaScript may
// be published to an older binary. Used by release-ota.sh (`pnpm release:ota`)
// before the legacy-runtime publish, and by native-set.test.ts.
//
// Why: runtimeVersion.policy is 'appVersion', so a phone update for runtime
// 1.4.0 runs on the 1.4.0 App Store binary (iOS build 54), whatever native
// modules it was built with. JavaScript that imports a native module that
// binary lacks crashes those phones at launch (builds #31/#32 did exactly
// that). So the legacy publish goes ahead only when this tree's native surface
// equals the one recorded for that binary, apart from differences someone has
// reviewed and listed by hand (runtime-<version>.json, "accepted").
//
// The native surface is what autolinking puts in an iOS build:
//   - modules:   every Expo module (`expo-modules-autolinking resolve`) and
//                every React Native module with iOS code (`... react-native-config`),
//                as name -> installed version, transitive ones included, and
//                react-native itself;
//   - plugins:   the config plugin names in app.config.ts;
//   - infoPlist: ios.infoPlist as app.config.ts writes it.
//
// Commands:
//   node scripts/ota-legacy/native-set.mjs collect [appDir]
//     prints the native surface of the tree at appDir (default: apps/mobile)
//     as JSON; how runtime-1.4.0.json's "binary" was made.
//   node scripts/ota-legacy/native-set.mjs check <runtime>
//     compares this tree with scripts/ota-legacy/runtime-<runtime>.json; exit 0
//     when every difference is an accepted one, 3 when not (each one printed),
//     anything else when the check itself could not run.
//   node scripts/ota-legacy/native-set.mjs runtime
//     prints the runtime version app.config.ts resolves in this environment
//     (its `version`, as runtimeVersion.policy is 'appVersion'), so the
//     release script can check each publish before it happens.
//   node scripts/ota-legacy/native-set.mjs summarize <eas-update-json-file>
//     prints "<runtime> <group>" for each update group in `eas update --json`.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '../..');

/** Exit status of `check` when the native surface differs. */
export const NATIVE_MISMATCH_EXIT = 3;

/** A version string the runtime file may name: three dot-separated numbers. */
const RUNTIME = /^\d+\.\d+\.\d+$/;

/**
 * @typedef {{ modules: Record<string, string>, plugins: string[], infoPlist: Record<string, unknown> }} NativeSet
 * @typedef {{ kind: 'module' | 'plugin' | 'infoPlist', name: string, binary: unknown, current: unknown }} NativeDifference
 * @typedef {NativeDifference & { reason: string }} AcceptedDifference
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

/** Deep equality for JSON values (the infoPlist entries). */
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
  const names = new Set([...Object.keys(binary.modules), ...Object.keys(current.modules)]);
  for (const name of [...names].sort()) {
    const b = binary.modules[name] ?? null;
    const c = current.modules[name] ?? null;
    if (b !== c) out.push({ kind: 'module', name, binary: b, current: c });
  }
  const bPlugins = new Set(binary.plugins);
  const cPlugins = new Set(current.plugins);
  for (const name of [...new Set([...bPlugins, ...cPlugins])].sort()) {
    const b = bPlugins.has(name);
    const c = cPlugins.has(name);
    if (b !== c) out.push({ kind: 'plugin', name, binary: b ? name : null, current: c ? name : null });
  }
  const keys = new Set([...Object.keys(binary.infoPlist), ...Object.keys(current.infoPlist)]);
  for (const name of [...keys].sort()) {
    const b = name in binary.infoPlist ? binary.infoPlist[name] : null;
    const c = name in current.infoPlist ? current.infoPlist[name] : null;
    if (!sameJson(b, c)) out.push({ kind: 'infoPlist', name, binary: b, current: c });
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
 * Whether this tree's JavaScript may go to the binary.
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

/** Reads and checks scripts/ota-legacy/runtime-<runtime>.json. */
export function readRuntimeRecord(runtime, dir = HERE) {
  if (!RUNTIME.test(runtime)) throw new Error(`not a runtime version: '${runtime}'`);
  const file = path.join(dir, `runtime-${runtime}.json`);
  if (!existsSync(file)) throw new Error(`no native record for runtime ${runtime}: ${file}`);
  const record = JSON.parse(readFileSync(file, 'utf8'));
  if (record.runtime !== runtime) {
    throw new Error(`${path.basename(file)} records runtime '${record.runtime}', not '${runtime}'`);
  }
  const b = record.binary;
  if (!b || typeof b.modules !== 'object' || !Array.isArray(b.plugins) || typeof b.infoPlist !== 'object') {
    throw new Error(`${path.basename(file)} has no complete "binary" native set`);
  }
  if (!Array.isArray(record.accepted)) throw new Error(`${path.basename(file)} has no "accepted" list`);
  return record;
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

/** The native surface of the tree at appDir, read from its installed node_modules. */
export function collectNativeSet(appDir = MOBILE) {
  const bin = path.join(appDir, 'node_modules', '.bin', 'expo-modules-autolinking');
  if (!existsSync(bin)) throw new Error(`expo-modules-autolinking is not installed in ${appDir} (run pnpm install)`);
  const run = (args) =>
    JSON.parse(
      execFileSync(bin, args, { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }),
    );

  /** @type {Record<string, string>} */
  const modules = {};
  const expo = run(['resolve', '--platform', 'apple', '--json']);
  for (const m of expo.modules ?? []) modules[m.packageName] = m.packageVersion;
  const rn = run(['react-native-config', '--platform', 'ios', '--json']);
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

  const exp = readAppConfig(appDir);
  const plugins = [...new Set((exp.plugins ?? []).map(pluginName))].sort();
  const infoPlist = sortKeys(exp.ios?.infoPlist ?? {});
  return { modules: sortKeys(modules), plugins, infoPlist };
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

function main(argv) {
  const [command, arg] = argv;
  if (command === 'collect') {
    process.stdout.write(`${JSON.stringify(collectNativeSet(arg ? path.resolve(arg) : MOBILE), null, 2)}\n`);
    return 0;
  }
  if (command === 'check') {
    const record = readRuntimeRecord(arg ?? '');
    const result = compareNativeSets(record.binary, collectNativeSet(MOBILE), record.accepted);
    if (result.ok) {
      console.log(
        `Native surface matches the ${arg} binary (${record.binary.build}), with ${result.accepted.length} reviewed difference(s) from runtime-${arg}.json.`,
      );
      return 0;
    }
    console.error(`The native surface of this tree differs from the runtime ${arg} binary (${record.binary.build}):`);
    for (const d of result.unexpected) console.error(`  - ${describeDifference(d)}`);
    return NATIVE_MISMATCH_EXIT;
  }
  if (command === 'runtime') {
    console.log(resolvedRuntime(readAppConfig(MOBILE)));
    return 0;
  }
  if (command === 'summarize') {
    for (const line of summarizeUpdates(JSON.parse(readFileSync(arg, 'utf8')))) console.log(line);
    return 0;
  }
  console.error('usage: native-set.mjs collect [appDir] | check <runtime> | runtime | summarize <eas-update-json>');
  return 2;
}

if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`FATAL: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
