import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { STORE_VERSION, resolveAppVersion } from '../../app.config';
import {
  NATIVE_MISMATCH_EXIT,
  UNPROVEN_JS_EXIT,
  changedShippedFiles,
  collectNativeSet,
  compareNativeSets,
  describeDifference,
  diffNativeSets,
  easEnvNames,
  importedPackages,
  jsGatedModules,
  jsProofStatus,
  nativeSurfaceFromConfig,
  pluginEntries,
  pluginName,
  readRuntimeRecord,
  resolvedRuntime,
  summarizeUpdates,
  unprovenImports,
} from '../../scripts/ota-legacy/native-set.mjs';

/**
 * The two halves of publishing one phone update for two runtimes
 * (scripts/release-ota.sh; owner decision 2026-12-06):
 *   - app.config.ts resolves `version` to STORE_VERSION, or to an older
 *     runtime only while OTA_LEGACY_RUNTIME names one, never in an EAS build;
 *   - scripts/ota-legacy/native-set.mjs lets the 1.4.0 publish go ahead only
 *     when the tree's native surface equals the 1.4.0 binary's, apart from the
 *     reviewed differences in runtime-1.4.0.json, and never when the tree has
 *     a native module that binary lacks.
 * The script's own behaviour is pinned in appearance/release-ota-flag.test.ts.
 */

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('resolveAppVersion: the store version, or the legacy runtime for one publish', () => {
  it('is the store version 1.5.0 when OTA_LEGACY_RUNTIME is not set', () => {
    expect(STORE_VERSION).toBe('1.5.0');
    expect(resolveAppVersion({})).toBe('1.5.0');
    expect(resolveAppVersion({ EXPO_PUBLIC_LIQUID_GLASS: 'opt-in' })).toBe('1.5.0');
  });

  it('is the legacy runtime while OTA_LEGACY_RUNTIME names an older one', () => {
    expect(resolveAppVersion({ OTA_LEGACY_RUNTIME: '1.4.0' })).toBe('1.4.0');
    expect(resolveAppVersion({ OTA_LEGACY_RUNTIME: '1.3.9' })).toBe('1.3.9');
    expect(resolveAppVersion({ OTA_LEGACY_RUNTIME: '0.9.12' })).toBe('0.9.12');
  });

  it('refuses it in an EAS build: a store binary always carries the store version', () => {
    for (const EAS_BUILD of ['true', '1']) {
      expect(() => resolveAppVersion({ OTA_LEGACY_RUNTIME: '1.4.0', EAS_BUILD })).toThrow(
        'OTA_LEGACY_RUNTIME is set in an EAS build',
      );
    }
    expect(resolveAppVersion({ EAS_BUILD: 'true' })).toBe('1.5.0');
  });

  it.each([
    ['empty', ''],
    ['a v prefix', 'v1.4.0'],
    ['two parts', '1.4'],
    ['a pre-release', '1.4.0-beta'],
    ['a space', ' 1.4.0'],
  ])('refuses a value that is not a plain runtime version (%s)', (_name, value) => {
    expect(() => resolveAppVersion({ OTA_LEGACY_RUNTIME: value })).toThrow('must be a runtime version');
  });

  it.each(['1.5.0', '1.5.1', '1.6.0', '2.0.0'])('refuses %s: not older than the store version', (value) => {
    expect(() => resolveAppVersion({ OTA_LEGACY_RUNTIME: value })).toThrow('is not older than the store version 1.5.0');
  });
});

describe('resolvedRuntime: what the release script reads from the evaluated config', () => {
  it('is the version under the appVersion policy', () => {
    expect(resolvedRuntime({ version: '1.4.0', runtimeVersion: { policy: 'appVersion' } })).toBe('1.4.0');
  });

  it('refuses any other policy or a missing version', () => {
    expect(() => resolvedRuntime({ version: '1.5.0', runtimeVersion: '1.5.0' })).toThrow('appVersion');
    expect(() => resolvedRuntime({ version: '1.5.0', runtimeVersion: { policy: 'fingerprint' } })).toThrow('appVersion');
    expect(() => resolvedRuntime({ runtimeVersion: { policy: 'appVersion' } })).toThrow('not a runtime version');
  });
});

interface FictionalSet {
  modules: Record<string, string>;
  plugins: Record<string, unknown>;
  infoPlist: Record<string, unknown>;
  entitlements: Record<string, unknown>;
  config: Record<string, unknown>;
}
const BINARY: FictionalSet = {
  modules: { expo: '57.0.12', 'expo-camera': '57.0.3', 'react-native': '0.86.2', 'react-native-fictional-old': '1.0.0' },
  plugins: {
    'expo-camera': { microphonePermission: false },
    'expo-router': {},
    'expo-splash-screen': { image: './assets/fictional-old.png', backgroundColor: '#000000' },
  },
  infoPlist: { NSCameraUsageDescription: 'Fictional camera reason', LSApplicationQueriesSchemes: ['ms-outlook'] },
  entitlements: { 'aps-environment': 'development' },
  config: {
    scheme: 'fictionalapp',
    'ios.bundleIdentifier': 'app.fictional.mobile',
    'ios.associatedDomains': null,
    updates: { url: 'https://u.expo.dev/fictional' },
    runtimeVersion: { policy: 'appVersion' },
  },
};
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('compareNativeSets: equal, or every difference reviewed', () => {
  it('passes an identical native surface', () => {
    const result = compareNativeSets(BINARY, clone(BINARY), []);
    expect(result).toEqual({ ok: true, unexpected: [], accepted: [] });
  });

  it('ignores key order in plugin options, Info.plist and entitlements', () => {
    const current = clone(BINARY);
    current.plugins = {
      'expo-splash-screen': { backgroundColor: '#000000', image: './assets/fictional-old.png' },
      'expo-router': {},
      'expo-camera': { microphonePermission: false },
    };
    current.infoPlist = { LSApplicationQueriesSchemes: ['ms-outlook'], NSCameraUsageDescription: 'Fictional camera reason' };
    expect(compareNativeSets(BINARY, current, []).ok).toBe(true);
  });

  it('refuses a version change nobody listed, and passes it once listed exactly, with a reason', () => {
    const current = clone(BINARY);
    current.modules['expo-camera'] = '57.0.5';
    const refused = compareNativeSets(BINARY, current, []);
    expect(refused.ok).toBe(false);
    expect(refused.unexpected).toEqual([{ kind: 'module', name: 'expo-camera', binary: '57.0.3', current: '57.0.5' }]);
    expect(describeDifference(refused.unexpected[0]!)).toBe('module expo-camera: binary 57.0.3, this tree 57.0.5');

    const entry = { kind: 'module', name: 'expo-camera', binary: '57.0.3', current: '57.0.5', reason: 'Fictional: proven on the binary' } as const;
    expect(compareNativeSets(BINARY, current, [entry])).toEqual({ ok: true, unexpected: [], accepted: [entry] });
    // A listed change that is not the one in the tree does not count.
    expect(compareNativeSets(BINARY, current, [{ ...entry, current: '57.0.4' }]).ok).toBe(false);
    // Nor does one without a reason.
    expect(compareNativeSets(BINARY, current, [{ ...entry, reason: ' ' }]).ok).toBe(false);
  });

  it('NEVER passes a native module the binary lacks, listed or not', () => {
    const current = clone(BINARY);
    current.modules['react-native-fictional-new'] = '2.0.0';
    const entry = { kind: 'module', name: 'react-native-fictional-new', binary: null, current: '2.0.0', reason: 'Fictional' } as const;
    for (const accepted of [[], [entry]]) {
      const result = compareNativeSets(BINARY, current, accepted);
      expect(result.ok).toBe(false);
      expect(result.unexpected.map(describeDifference)).toEqual([
        'native module react-native-fictional-new@2.0.0 is not in the binary',
      ]);
    }
  });

  it('a module the tree dropped needs listing too (it is still in the binary, harmlessly)', () => {
    const current = clone(BINARY);
    delete current.modules['react-native-fictional-old'];
    expect(compareNativeSets(BINARY, current, []).ok).toBe(false);
    const entry = { kind: 'module', name: 'react-native-fictional-old', binary: '1.0.0', current: null, reason: 'Fictional: removed' } as const;
    expect(compareNativeSets(BINARY, current, [entry]).ok).toBe(true);
  });

  it('compares plugin OPTIONS, not only names: a changed option is a difference', () => {
    // The B150 case: same plugin, new options, a different launch screen.
    const current = clone(BINARY);
    current.plugins['expo-splash-screen'] = { image: './assets/fictional-new.png', backgroundColor: '#111111' };
    expect(diffNativeSets(BINARY, current)).toEqual([
      {
        kind: 'plugin',
        name: 'expo-splash-screen',
        binary: { image: './assets/fictional-old.png', backgroundColor: '#000000' },
        current: { image: './assets/fictional-new.png', backgroundColor: '#111111' },
      },
    ]);
    expect(compareNativeSets(BINARY, current, []).ok).toBe(false);
    const entry = { ...diffNativeSets(BINARY, current)[0]!, reason: 'Fictional: launch screen only' };
    expect(compareNativeSets(BINARY, current, [entry]).ok).toBe(true);
  });

  it('refuses a plugin added or removed', () => {
    const added = clone(BINARY);
    added.plugins['expo-fictional-plugin'] = {};
    expect(diffNativeSets(BINARY, added)).toEqual([
      { kind: 'plugin', name: 'expo-fictional-plugin', binary: null, current: {} },
    ]);
    const removed = clone(BINARY);
    delete removed.plugins['expo-router'];
    expect(compareNativeSets(BINARY, removed, []).unexpected.map(describeDifference)).toEqual([
      'plugin expo-router: binary {}, this tree absent',
    ]);
  });

  it('refuses an Info.plist or entitlements value changed or added', () => {
    const plist = clone(BINARY);
    plist.infoPlist.LSApplicationQueriesSchemes = ['ms-outlook', 'fictional-scheme'];
    expect(compareNativeSets(BINARY, plist, []).unexpected.map((d) => d.name)).toEqual(['LSApplicationQueriesSchemes']);

    const added = clone(BINARY);
    added.infoPlist.NSMicrophoneUsageDescription = 'Fictional';
    expect(compareNativeSets(BINARY, added, []).unexpected.map(describeDifference)).toEqual([
      'infoPlist NSMicrophoneUsageDescription: binary absent, this tree Fictional',
    ]);

    const ent = clone(BINARY);
    ent.entitlements['com.apple.developer.associated-domains'] = ['applinks:fictional.example'];
    expect(compareNativeSets(BINARY, ent, []).unexpected).toEqual([
      { kind: 'entitlements', name: 'com.apple.developer.associated-domains', binary: null, current: ['applinks:fictional.example'] },
    ]);
  });

  it.each([
    ['scheme', 'otherfictional'],
    ['ios.bundleIdentifier', 'app.fictional.other'],
    ['ios.associatedDomains', ['applinks:fictional.example']],
    ['updates', { url: 'https://u.expo.dev/fictional', checkAutomatically: 'NEVER' }],
    ['runtimeVersion', { policy: 'fingerprint' }],
  ])('refuses a change to the native config field %s', (field, value) => {
    const current = clone(BINARY);
    current.config[field] = value;
    expect(compareNativeSets(BINARY, current, []).unexpected).toEqual([
      { kind: 'config', name: field, binary: BINARY.config[field], current: value },
    ]);
  });

  it('reads plugin entries in both shapes, options included', () => {
    expect(pluginName('expo-router')).toBe('expo-router');
    expect(pluginName(['expo-camera', { microphonePermission: false }])).toBe('expo-camera');
    expect(() => pluginName({ name: 'x' })).toThrow();
    expect(pluginEntries(['expo-router', ['expo-camera', { microphonePermission: false }], ['expo-image']])).toEqual({
      'expo-router': {},
      'expo-camera': { microphonePermission: false },
      'expo-image': {},
    });
    expect(() => pluginEntries(['expo-router', ['expo-router', { a: 1 }]])).toThrow('twice');
  });

  it('reads the native surface from an introspected config, leaving out the version keys the runtime check covers', () => {
    const set = nativeSurfaceFromConfig({
      scheme: 'fictionalapp',
      version: '1.5.0',
      updates: { url: 'https://u.expo.dev/fictional' },
      runtimeVersion: { policy: 'appVersion' },
      plugins: ['expo-router', ['expo-splash-screen', { backgroundColor: '#000000' }]],
      ios: {
        bundleIdentifier: 'app.fictional.mobile',
        infoPlist: { CFBundleShortVersionString: '1.5.0', CFBundleVersion: '1', NSCameraUsageDescription: 'Fictional' },
        entitlements: { 'aps-environment': 'development' },
      },
    });
    expect(set).toEqual({
      plugins: { 'expo-router': {}, 'expo-splash-screen': { backgroundColor: '#000000' } },
      infoPlist: { NSCameraUsageDescription: 'Fictional' },
      entitlements: { 'aps-environment': 'development' },
      config: {
        scheme: 'fictionalapp',
        'ios.bundleIdentifier': 'app.fictional.mobile',
        'ios.associatedDomains': null,
        updates: { url: 'https://u.expo.dev/fictional' },
        runtimeVersion: { policy: 'appVersion' },
      },
    });
  });

  it('exits 3 on a native mismatch and 4 on JavaScript not proven on the binary', () => {
    expect(NATIVE_MISMATCH_EXIT).toBe(3);
    expect(UNPROVEN_JS_EXIT).toBe(4);
  });
});

describe('runtime-1.4.0.json: the 1.4.0 App Store binary and the reviewed differences', () => {
  const record = readRuntimeRecord('1.4.0');

  it('records the binary that is on the App Store: iOS build 54 from 79e126619', () => {
    expect(record.binary.build).toBe('iOS 1.4.0 build 54');
    expect(record.binary.commit).toBe('79e1266194041df635c1c7c88ca3467421fa6226');
    expect(record.binary.easBuildId).toBe('876b8cf4-3a6a-475c-ab2f-66c66863232e');
    // A collected set, not a hand-typed one: the SDK 57 core and the modules
    // that only that build had.
    expect(record.binary.modules).toMatchObject({
      expo: '57.0.12',
      'react-native': '0.86.2',
      'expo-glass-effect': '57.0.1',
      'react-native-vision-camera': '5.2.3',
    });
    expect(Object.keys(record.binary.modules).length).toBeGreaterThan(40);
    // Collected by introspection: plugin options and the final Info.plist.
    expect(record.binary.plugins['expo-splash-screen']).toEqual({
      image: './assets/icon.png',
      resizeMode: 'contain',
      backgroundColor: '#0a0f1f',
      enableFullScreenImage_legacy: true,
    });
    expect(record.binary.plugins['react-native-document-scanner-plugin']).toEqual(expect.any(Object));
    expect(record.binary.infoPlist).toMatchObject({
      LSApplicationQueriesSchemes: ['ms-outlook'],
      UILaunchStoryboardName: 'SplashScreen',
    });
    expect(record.binary.infoPlist).not.toHaveProperty('CFBundleShortVersionString');
    expect(record.binary.entitlements).toEqual({ 'aps-environment': 'development' });
    // Collected with no .env file loaded: the Sentry plugin has only its url
    // (organization and project come from SENTRY_ORG / SENTRY_PROJECT).
    expect(record.binary.plugins['@sentry/react-native']).toEqual({ url: 'https://sentry.io/' });
    expect(record.binary.config).toMatchObject({ scheme: 'stockpilot', runtimeVersion: { policy: 'appVersion' } });
  });

  it('lists the B150 launch screen change as a reviewed, accepted difference', () => {
    const splash = record.accepted.find((a) => a.kind === 'plugin' && a.name === 'expo-splash-screen');
    expect(splash).toBeDefined();
    expect(splash!.binary).toEqual(record.binary.plugins['expo-splash-screen']);
    expect(splash!.current).toEqual({ image: './assets/launch-clear.png', imageWidth: 1, backgroundColor: '#0c0d0a' });
    expect(splash!.reason).toMatch(/B150/);
  });

  it('records the commit the evidence for the accepted module versions covers', () => {
    expect(record.provenThrough).toEqual({
      commit: '9900d0e80e53d8a0045281404c3507cd647020ea',
      evidence: expect.stringContaining('10e05b6b'),
    });
  });

  it('accepts no native module the binary lacks, and gives every accepted difference a reason', () => {
    for (const a of record.accepted) {
      expect(a.reason.trim().length, a.name).toBeGreaterThan(20);
      if (a.kind === 'module') expect(a.binary, a.name).not.toBeNull();
    }
  });

  it('refuses a record for another runtime or a bad name', () => {
    expect(() => readRuntimeRecord('1.4')).toThrow('not a runtime version');
    expect(() => readRuntimeRecord('1.3.0')).toThrow('no native record for runtime 1.3.0');
  });

  it('the record and the app config agree that 1.4.0 is older than the store version', () => {
    expect(resolveAppVersion({ OTA_LEGACY_RUNTIME: record.runtime })).toBe('1.4.0');
  });

  it('the tree the record was checked against lists only patch-level and removal differences', () => {
    // Every accepted version change stays inside the major.minor the binary
    // has (Expo SDK 57 / React Native 0.86 patches), except expo-modules-jsi,
    // whose 57.1.0 came with expo 57.0.22.
    for (const a of record.accepted) {
      if (a.kind !== 'module' || a.current === null || a.name === 'expo-modules-jsi') continue;
      const minor = (v: unknown) => String(v).split('.').slice(0, 2).join('.');
      expect(minor(a.current), a.name).toBe(minor(a.binary));
    }
  });
});

describe('summarizeUpdates: the groups `eas update --json` printed', () => {
  it('gives one line per group with its runtime', () => {
    expect(
      summarizeUpdates([
        { id: 'a', group: 'group-one', runtimeVersion: '1.4.0', platform: 'ios' },
        { id: 'b', group: 'group-one', runtimeVersion: '1.4.0', platform: 'android' },
      ]),
    ).toEqual(['1.4.0 group-one']);
  });

  it('refuses an empty answer, a missing field and a group with two runtimes', () => {
    expect(() => summarizeUpdates([])).toThrow('no updates');
    expect(() => summarizeUpdates({})).toThrow('no updates');
    expect(() => summarizeUpdates([{ group: 'g' }])).toThrow('without a group or runtimeVersion');
    expect(() =>
      summarizeUpdates([
        { group: 'g', runtimeVersion: '1.4.0' },
        { group: 'g', runtimeVersion: '1.5.0' },
      ]),
    ).toThrow('two runtime versions');
  });
});

it('the record file is formatted JSON (two-space indent, final newline)', () => {
  const text = readFileSync(path.join(MOBILE, 'scripts', 'ota-legacy', 'runtime-1.4.0.json'), 'utf8');
  expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
});

describe('importedPackages: the packages a source file imports', () => {
  it('reads every import form and reduces subpaths to the package', () => {
    const text = [
      "import { Camera } from 'expo-camera';",
      'import * as Router from "expo-router/build/fictional";',
      "import type { Fictional } from '@expo/ui/swift-ui';",
      "import 'react-native-gesture-handler';",
      "export { thing } from 'expo-image';",
      "export * from 'expo-blur';",
      "const lazy = await import('expo-print');",
      "const old = require('expo-sqlite');",
      "import {\n  View,\n  Text,\n} from 'react-native';",
    ].join('\n');
    expect(importedPackages(text).sort()).toEqual(
      ['@expo/ui', 'expo-blur', 'expo-camera', 'expo-image', 'expo-print', 'expo-router', 'expo-sqlite', 'react-native', 'react-native-gesture-handler'].sort(),
    );
  });

  it('ignores relative paths, the @/ alias and node: builtins', () => {
    const text = "import a from './a';\nimport b from '../b';\nimport c from '@/lib/c';\nimport d from 'node:fs';";
    expect(importedPackages(text)).toEqual([]);
  });
});

describe('jsGated: the modules whose native API the JavaScript calls, version-changed since build 54', () => {
  const record = readRuntimeRecord('1.4.0');
  const versionChanges = record.accepted
    .filter((a) => a.kind === 'module' && a.binary !== null && a.current !== null)
    .map((a) => a.name)
    .sort();

  it('classifies every accepted module version change exactly once, each with a reason', () => {
    const gated = record.jsGated.map((g) => g.name);
    const notGated = record.jsNotGated.map((g) => g.name);
    expect([...gated, ...notGated].sort()).toEqual(versionChanges);
    for (const g of [...record.jsGated, ...record.jsNotGated]) expect(g.reason.trim().length, g.name).toBeGreaterThan(20);
  });

  it('records the decision: react-native, expo and expo-router are not gated; the expo native modules are', () => {
    expect(record.jsNotGated.map((g) => g.name).sort()).toEqual(['expo', 'expo-router', 'react-native']);
    const gated = jsGatedModules(record);
    for (const name of ['expo-notifications', 'expo-image-picker', 'expo-image-manipulator', 'expo-updates', 'expo-modules-core', 'expo-camera']) {
      expect(gated.has(name), name).toBe(true);
    }
    for (const name of ['react-native', 'expo', 'expo-router', 'react-native-vision-camera']) expect(gated.has(name), name).toBe(false);
  });

  it('react-native, expo and expo-router imports in a changed file pass (0); an expo-notifications import refuses (4)', () => {
    const plain = [
      {
        file: 'apps/mobile/app/fictional.tsx',
        text: "import { View, Text } from 'react-native';\nimport { Link } from 'expo-router';\nimport { registerRootComponent } from 'expo';",
      },
    ];
    expect(jsProofStatus(record, plain)).toEqual({ status: 0, unproven: [] });
    const notifications = [...plain, { file: 'apps/mobile/src/lib/fictional-push.ts', text: "import * as Notifications from 'expo-notifications';" }];
    expect(jsProofStatus(record, notifications)).toEqual({
      status: UNPROVEN_JS_EXIT,
      unproven: [{ file: 'apps/mobile/src/lib/fictional-push.ts', modules: ['expo-notifications'] }],
    });
  });

  it.each([
    ['NativeModules', "import { NativeModules, View } from 'react-native';\nexport const m = NativeModules.FictionalModule;"],
    ['TurboModuleRegistry', "import { TurboModuleRegistry } from 'react-native';\nexport const m = TurboModuleRegistry.get('Fictional');"],
    ['requireNativeComponent', "import { requireNativeComponent } from 'react-native';\nexport const V = requireNativeComponent('FictionalView');"],
    ['codegenNativeComponent', "import codegenNativeComponent from 'react-native/Libraries/Utilities/codegenNativeComponent';\nexport default codegenNativeComponent('Fictional');"],
    ['requireNativeModule', "import { requireNativeModule } from 'expo';\nexport const m = requireNativeModule('Fictional');"],
    ['requireOptionalNativeModule', "import { requireOptionalNativeModule } from 'expo';\nexport const m = requireOptionalNativeModule('Fictional');"],
    ['expo/fetch', "import { fetch } from 'expo/fetch';\nexport const f = fetch;"],
    ['expo/dom', "import 'expo/dom';"],
  ])('a changed file using %s directly refuses (4), even through an exempt package', (what, text) => {
    const r = jsProofStatus(record, [{ file: 'apps/mobile/src/lib/fictional-native.ts', text }]);
    expect(r.status).toBe(UNPROVEN_JS_EXIT);
    expect(r.unproven).toEqual([{ file: 'apps/mobile/src/lib/fictional-native.ts', modules: expect.arrayContaining([what]) }]);
  });

  it('refuses a record that exempts a module whose difference from build 54 is more than a patch bump', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ota-legacy-record-'));
    try {
      const raw = JSON.parse(readFileSync(path.join(MOBILE, 'scripts', 'ota-legacy', 'runtime-1.4.0.json'), 'utf8'));
      const withRn = (binary: string, current: string) => ({
        ...raw,
        accepted: raw.accepted.map((a: { kind: string; name: string }) =>
          a.kind === 'module' && a.name === 'react-native' ? { ...a, binary, current } : a,
        ),
      });
      const write = (r: unknown) => writeFileSync(path.join(dir, 'runtime-1.4.0.json'), JSON.stringify(r));
      write(withRn('0.86.2', '0.86.9'));
      expect(() => readRuntimeRecord('1.4.0', dir)).not.toThrow();
      write(withRn('0.86.2', '0.87.0'));
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow(/react-native.*0\.86\.2.*0\.87\.0/);
      write(withRn('0.86.2', '1.86.2'));
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('react-native');
      write(withRn('0.86.3', '0.86.2'));
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('react-native');
      write(withRn('0.86.2', '0.86.3-rc.1'));
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('react-native');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a record whose jsGated list is missing, names an unchanged module, or leaves a version change unclassified', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ota-legacy-record-'));
    try {
      const raw = JSON.parse(readFileSync(path.join(MOBILE, 'scripts', 'ota-legacy', 'runtime-1.4.0.json'), 'utf8'));
      const write = (r: unknown) => writeFileSync(path.join(dir, 'runtime-1.4.0.json'), JSON.stringify(r));
      write({ ...raw, jsGated: undefined });
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('"jsGated"');
      write({ ...raw, jsGated: [...raw.jsGated, { name: 'fictional-unchanged-module', reason: 'a fictional entry for this test only' }] });
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('fictional-unchanged-module');
      write({ ...raw, jsGated: raw.jsGated.filter((g: { name: string }) => g.name !== 'expo-notifications') });
      expect(() => readRuntimeRecord('1.4.0', dir)).toThrow('expo-notifications');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('collectNativeSet ignores the project\'s .env files (expo config loads them itself)', () => {
  // A throwaway project beside a fake .env.local (made-up values), using this
  // app's installed packages. Its config reads SENTRY_ORG / SENTRY_PROJECT the
  // way app.config.ts does, and an EXPO_PUBLIC_* value into the Info.plist.
  function project() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ota-legacy-dotenv-'));
    symlinkSync(path.join(MOBILE, 'node_modules'), path.join(dir, 'node_modules'));
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fictional-probe', version: '1.0.0', private: true, dependencies: { expo: '*', 'react-native': '*', '@sentry/react-native': '*' } }),
    );
    writeFileSync(
      path.join(dir, 'app.config.js'),
      [
        'module.exports = () => ({',
        "  name: 'fictional-probe', slug: 'fictional-probe', version: '9.9.9',",
        "  ios: { bundleIdentifier: 'com.example.fictionalprobe', infoPlist: { FictionalPublicValue: process.env.EXPO_PUBLIC_FICTIONAL_VALUE ?? 'unset' } },",
        "  plugins: [['@sentry/react-native', { organization: process.env.SENTRY_ORG, project: process.env.SENTRY_PROJECT, url: 'https://sentry.example.test/' }]],",
        '});',
        '',
      ].join('\n'),
    );
    // .env.local as on the release Mac, and .env too: expo reads .env.local
    // only outside NODE_ENV=test (vitest sets it), .env in every mode.
    for (const name of ['.env.local', '.env']) {
      writeFileSync(
        path.join(dir, name),
        'SENTRY_ORG=fictional-org\nSENTRY_PROJECT=fictional-project\nEXPO_PUBLIC_FICTIONAL_VALUE=from-dotenv\n',
      );
    }
    return dir;
  }

  it('the fixture bites: plain `expo config` picks up the fake .env.local', () => {
    const dir = project();
    try {
      // Expo's types require NODE_ENV in ProcessEnv; vitest sets it.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('SENTRY_') && !k.startsWith('EXPO_PUBLIC_') && k !== 'EXPO_NO_DOTENV'),
      );
      const exp = JSON.parse(
        execFileSync(path.join(dir, 'node_modules', '.bin', 'expo'), ['config', '--type', 'introspect', '--json'], { cwd: dir, encoding: 'utf8', env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] }),
      );
      expect(nativeSurfaceFromConfig(exp).plugins['@sentry/react-native']).toMatchObject({ organization: 'fictional-org' });
      expect(exp.ios.infoPlist.FictionalPublicValue).toBe('from-dotenv');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('collect: the Sentry plugin keeps only its url, and no EXPO_PUBLIC_* value from .env.local reaches the Info.plist', () => {
    const dir = project();
    try {
      const set = collectNativeSet(dir);
      expect(set.plugins['@sentry/react-native']).toEqual({ url: 'https://sentry.example.test/' });
      expect(set.infoPlist.FictionalPublicValue).toBe('unset');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('collectNativeSet reads what EAS builds from: a local ios/ folder that git does not track is not read (N37)', () => {
  // A throwaway project with a prebuilt-looking ios/ folder holding an Info.plist
  // key no plugin writes (made-up). `expo config --type introspect` parses that
  // file when it exists and falls back to a built-in template when it does not,
  // so a local prebuild made the surface differ with no change to the tree.
  function project() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ota-legacy-ios-'));
    symlinkSync(path.join(MOBILE, 'node_modules'), path.join(dir, 'node_modules'));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fictional-probe', version: '1.0.0', private: true, dependencies: { expo: '*', 'react-native': '*' } }));
    writeFileSync(
      path.join(dir, 'app.config.js'),
      "module.exports = () => ({ name: 'fictional-probe', slug: 'fictional-probe', version: '9.9.9', ios: { bundleIdentifier: 'com.example.fictionalprobe' } });\n",
    );
    const app = path.join(dir, 'ios', 'fictionalprobe');
    mkdirSync(app, { recursive: true });
    mkdirSync(path.join(dir, 'ios', 'fictionalprobe.xcodeproj'), { recursive: true });
    writeFileSync(path.join(dir, 'ios', 'fictionalprobe.xcodeproj', 'project.pbxproj'), '// fictional\n');
    writeFileSync(
      path.join(app, 'Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>FictionalLocalPrebuildKey</key><string>from-local-ios-folder</string></dict></plist>\n',
    );
    return dir;
  }

  it('the fixture bites: plain `expo config` reads the local ios/ Info.plist', () => {
    const dir = project();
    try {
      const exp = JSON.parse(
        execFileSync(path.join(dir, 'node_modules', '.bin', 'expo'), ['config', '--type', 'introspect', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, EXPO_NO_DOTENV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }),
      );
      expect(exp.ios.infoPlist.FictionalLocalPrebuildKey).toBe('from-local-ios-folder');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('collect: an untracked ios/ folder changes nothing, and the folder is left as it was', () => {
    const dir = project();
    try {
      const set = collectNativeSet(dir);
      expect(set.infoPlist.FictionalLocalPrebuildKey).toBeUndefined();
      expect(readFileSync(path.join(dir, 'ios', 'fictionalprobe', 'Info.plist'), 'utf8')).toContain('from-local-ios-folder');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('collect: an ios/ folder that git tracks is what EAS builds from, so it is read', () => {
    const dir = project();
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
      git('init', '-q');
      git('add', 'ios');
      git('-c', 'user.name=Fictional', '-c', 'user.email=fictional@example.test', 'commit', '-q', '-m', 'ios');
      expect(collectNativeSet(dir).infoPlist.FictionalLocalPrebuildKey).toBe('from-local-ios-folder');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('unprovenImports: shipped files changed since the proof that import a module whose version differs from the binary', () => {
  const modules = new Set(['expo-camera', 'react-native']);

  it('lists each file with the accepted-difference modules it imports', () => {
    expect(
      unprovenImports(
        [
          { file: 'apps/mobile/app/fictional.tsx', text: "import { View } from 'react-native';\nimport x from './x';" },
          { file: 'apps/mobile/src/lib/fictional.ts', text: "import { useRouter } from 'expo-router';" },
          { file: 'apps/mobile/src/lib/scan.ts', text: "import { CameraView } from 'expo-camera';\nimport { Text } from 'react-native';" },
        ],
        modules,
      ),
    ).toEqual([
      { file: 'apps/mobile/app/fictional.tsx', modules: ['react-native'] },
      { file: 'apps/mobile/src/lib/scan.ts', modules: ['expo-camera', 'react-native'] },
    ]);
  });

  it('the modules watched are the record\'s jsGated list (not removals, not the exempt three)', () => {
    const watched = jsGatedModules(readRuntimeRecord('1.4.0'));
    expect(watched.has('react-native')).toBe(false);
    expect(watched.has('expo-camera')).toBe(true);
    expect(watched.has('react-native-vision-camera')).toBe(false);
  });
});

describe('changedShippedFiles: what changed in app/ and src/ since a commit (a throwaway git repo)', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Fictional', GIT_AUTHOR_EMAIL: 'fictional@example.test', GIT_COMMITTER_NAME: 'Fictional', GIT_COMMITTER_EMAIL: 'fictional@example.test' } }).trim();

  function repo() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ota-legacy-git-'));
    roots.push(root);
    const mobile = path.join(root, 'apps', 'mobile');
    for (const dir of ['app', 'src/lib', 'scripts']) mkdirSync(path.join(mobile, dir), { recursive: true });
    writeFileSync(path.join(mobile, 'app', 'home.tsx'), "import { View } from 'react-native';\n");
    writeFileSync(path.join(mobile, 'src', 'lib', 'plain.ts'), 'export const x = 1;\n');
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    return { root, mobile, base: git(root, 'rev-parse', 'HEAD') };
  }

  it('finds committed, uncommitted and untracked changes, skipping tests, deletions and other folders', () => {
    const { root, mobile, base } = repo();
    writeFileSync(path.join(mobile, 'src', 'lib', 'plain.ts'), "import { CameraView } from 'expo-camera';\n");
    git(root, 'commit', '-q', '-am', 'committed change');
    writeFileSync(path.join(mobile, 'app', 'home.tsx'), "import { View, Text } from 'react-native';\n");
    writeFileSync(path.join(mobile, 'src', 'lib', 'new-file.ts'), "import { Image } from 'expo-image';\n");
    writeFileSync(path.join(mobile, 'src', 'lib', 'new-file.test.ts'), "import { Image } from 'expo-camera';\n");
    writeFileSync(path.join(mobile, 'scripts', 'tool.mjs'), "import x from 'expo-camera';\n");
    expect(changedShippedFiles(mobile, base).map((f) => f.file).sort()).toEqual([
      'apps/mobile/app/home.tsx',
      'apps/mobile/src/lib/new-file.ts',
      'apps/mobile/src/lib/plain.ts',
    ]);
    rmSync(path.join(mobile, 'src', 'lib', 'plain.ts'));
    expect(changedShippedFiles(mobile, base).map((f) => f.file)).not.toContain('apps/mobile/src/lib/plain.ts');
  });

  it('nothing changed since the proof: an empty list', () => {
    const { mobile, base } = repo();
    expect(changedShippedFiles(mobile, base)).toEqual([]);
  });

  it('refuses a proof commit that does not exist or is not an ancestor of HEAD', () => {
    const { root, mobile, base } = repo();
    expect(() => changedShippedFiles(mobile, '0123456789abcdef0123456789abcdef01234567')).toThrow('not a commit');
    git(root, 'checkout', '-q', '-b', 'side');
    writeFileSync(path.join(mobile, 'src', 'lib', 'side.ts'), 'export const y = 2;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'side');
    const side = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', base);
    expect(() => changedShippedFiles(mobile, side)).toThrow('not an ancestor of HEAD');
  });
});

describe('easEnvNames: names only from `eas env:list`, never values', () => {
  const listing = [
    'Environment: production',
    'EXPO_PUBLIC_FICTIONAL_URL=https://fictional.example.test',
    'FICTIONAL_TOKEN=fictional-secret-value',
    '',
  ].join('\n');

  it('reads the names', () => {
    expect(easEnvNames(listing)).toEqual(['EXPO_PUBLIC_FICTIONAL_URL', 'FICTIONAL_TOKEN']);
  });

  it('a successful empty listing names nothing (no forbidden names), and bold names are read', () => {
    expect(easEnvNames('Environment: production\nNo variables found for this environment.\n')).toEqual([]);
    expect(easEnvNames('\u001b[1mEnvironment: production\u001b[22m\n\u001b[1mFICTIONAL_NAME\u001b[22m=x\n')).toEqual(['FICTIONAL_NAME']);
  });

  it('refuses an answer it cannot read rather than passing it', () => {
    expect(() => easEnvNames('')).toThrow('no variable names');
    expect(() => easEnvNames('Something changed in the format\n')).toThrow('no variable names');
  });
});
