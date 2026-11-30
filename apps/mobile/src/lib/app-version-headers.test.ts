import { beforeEach, describe, expect, it, vi } from 'vitest';

import { appVersionHeaders, resetAppVersionHeadersForTests } from './app-version-headers';

/**
 * Stage 6c-1a: the three app headers (version, native build, OTA update id)
 * every call to our API carries, for the server's counts only. Built from
 * expo-constants alone (it ships in every build); a value that is missing,
 * long or not plain is left out, and nothing throws.
 */

const constants = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('expo-constants', () => ({
  default: new Proxy(
    {},
    {
      get: (_t, key: string) => {
        if (constants.value.__throw === key) throw new Error('native module missing');
        return constants.value[key];
      },
    },
  ),
}));

beforeEach(() => {
  resetAppVersionHeadersForTests();
});

describe('appVersionHeaders', () => {
  it('an iPhone running an over-the-air update: all three', () => {
    constants.value = {
      expoConfig: { version: '1.4.0' },
      platform: { ios: { buildNumber: '57' } },
      manifest2: { id: '0d000000-0000-4000-8000-000000000004' },
    };
    expect(appVersionHeaders()).toEqual({
      'X-App-Version': '1.4.0',
      'X-App-Build': '57',
      'X-App-Update': '0d000000-0000-4000-8000-000000000004',
    });
  });

  it("the store build's own bundle has no update id: that header is left out", () => {
    constants.value = { expoConfig: { version: '1.4.0' }, platform: { ios: { buildNumber: '57' } }, manifest2: null };
    expect(appVersionHeaders()).toEqual({ 'X-App-Version': '1.4.0', 'X-App-Build': '57' });
  });

  it("Android's build number is a number: sent as its digits", () => {
    constants.value = { expoConfig: { version: '1.4.0' }, platform: { android: { versionCode: 12 } } };
    expect(appVersionHeaders()).toEqual({ 'X-App-Version': '1.4.0', 'X-App-Build': '12' });
  });

  it.each([
    ['a space', '1.4.0 beta'],
    ['a line break', '1.4.0\r\nX-Injected: 1'],
    ['a quote', '1.4"0'],
    ['other script', 'версия'],
    ['too long', '1'.repeat(65)],
    ['empty', ''],
    ['not text', { major: 1 }],
  ])('a version with %s is left out, never sent', (_what, version) => {
    constants.value = { expoConfig: { version }, platform: { ios: { buildNumber: '57' } } };
    expect(appVersionHeaders()).toEqual({ 'X-App-Build': '57' });
  });

  it('constants that cannot be read: no headers, and no throw', () => {
    constants.value = { __throw: 'expoConfig' };
    expect(() => appVersionHeaders()).not.toThrow();
    expect(appVersionHeaders()).toEqual({});
  });

  it('read once: a caller cannot change what later calls send', () => {
    constants.value = { expoConfig: { version: '1.4.0' } };
    const first = appVersionHeaders();
    first['X-App-Version'] = 'changed';
    constants.value = { expoConfig: { version: '9.9.9' } };
    expect(appVersionHeaders()).toEqual({ 'X-App-Version': '1.4.0' });
  });
});
