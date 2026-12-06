import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { STORE_VERSION, resolveAppVersion } from '../../app.config';
import {
  NATIVE_MISMATCH_EXIT,
  compareNativeSets,
  describeDifference,
  diffNativeSets,
  pluginName,
  readRuntimeRecord,
  resolvedRuntime,
  summarizeUpdates,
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
  plugins: string[];
  infoPlist: Record<string, unknown>;
}
const BINARY: FictionalSet = {
  modules: { expo: '57.0.12', 'expo-camera': '57.0.3', 'react-native': '0.86.2', 'react-native-fictional-old': '1.0.0' },
  plugins: ['expo-camera', 'expo-router'],
  infoPlist: { NSCameraUsageDescription: 'Fictional camera reason', LSApplicationQueriesSchemes: ['ms-outlook'] },
};
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('compareNativeSets: equal, or every difference reviewed', () => {
  it('passes an identical native surface', () => {
    const result = compareNativeSets(BINARY, clone(BINARY), []);
    expect(result).toEqual({ ok: true, unexpected: [], accepted: [] });
  });

  it('ignores plugin and Info.plist key order', () => {
    const current = clone(BINARY);
    current.plugins.reverse();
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

  it('refuses a plugin added or removed, and an Info.plist value changed', () => {
    const plugin = clone(BINARY);
    plugin.plugins.push('expo-fictional-plugin');
    expect(diffNativeSets(BINARY, plugin)).toEqual([
      { kind: 'plugin', name: 'expo-fictional-plugin', binary: null, current: 'expo-fictional-plugin' },
    ]);
    expect(compareNativeSets(BINARY, plugin, []).ok).toBe(false);

    const plist = clone(BINARY);
    plist.infoPlist.LSApplicationQueriesSchemes = ['ms-outlook', 'fictional-scheme'];
    expect(compareNativeSets(BINARY, plist, []).unexpected.map((d) => d.name)).toEqual(['LSApplicationQueriesSchemes']);

    const added = clone(BINARY);
    added.infoPlist.NSMicrophoneUsageDescription = 'Fictional';
    expect(compareNativeSets(BINARY, added, []).unexpected.map(describeDifference)).toEqual([
      'infoPlist NSMicrophoneUsageDescription: binary absent, this tree Fictional',
    ]);
  });

  it('reads plugin names from both entry shapes', () => {
    expect(pluginName('expo-router')).toBe('expo-router');
    expect(pluginName(['expo-camera', { microphonePermission: false }])).toBe('expo-camera');
    expect(() => pluginName({ name: 'x' })).toThrow();
  });

  it('exits 3 on a mismatch, a status the release script tells apart from a failed check', () => {
    expect(NATIVE_MISMATCH_EXIT).toBe(3);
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
    expect(record.binary.plugins).toContain('react-native-document-scanner-plugin');
    expect(record.binary.infoPlist).toMatchObject({ LSApplicationQueriesSchemes: ['ms-outlook'] });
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
