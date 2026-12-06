import { describe, expect, it } from 'vitest';

import {
  APP_BUILD_MAX_CHARS,
  APP_UPDATE_MAX_CHARS,
  APP_VERSION_MAX_CHARS,
  readAppVersionHeaders,
} from './app-version-headers';

/**
 * Stage 6c-1a: the phone app's version headers, read for COUNTING ONLY.
 * The phone chooses these words, so anything that is not a short, plain value
 * reads as null, and nothing here ever throws.
 */

const UPDATE_ID = '0d000000-0000-4000-8000-000000000004';

describe('readAppVersionHeaders', () => {
  it('reads the three headers a phone sends, whatever their case', () => {
    const headers = new Headers({ 'X-App-Version': '1.4.0', 'x-app-build': '57', 'X-APP-UPDATE': UPDATE_ID });
    expect(readAppVersionHeaders(headers)).toEqual({ version: '1.4.0', build: '57', update: UPDATE_ID });
  });

  it('a request with none of them (the website, an older phone build): all null', () => {
    expect(readAppVersionHeaders(new Headers())).toEqual({ version: null, build: null, update: null });
    expect(readAppVersionHeaders(null)).toEqual({ version: null, build: null, update: null });
    expect(readAppVersionHeaders(undefined)).toEqual({ version: null, build: null, update: null });
  });

  it('trims the spaces around a value', () => {
    expect(readAppVersionHeaders(new Headers({ 'x-app-version': '  1.4.0  ' })).version).toBe('1.4.0');
  });

  it.each([
    ['a space inside', '1.4.0 beta'],
    ['a semicolon', '1.4.0;drop'],
    ['a quote', '1.4"0'],
    ['angle brackets', '<b>1</b>'],
    ['a slash', '1.4/0'],
    ['a percent sign', '1.4%0A'],
    ['letters of another script', 'versión'],
    ['only spaces', '   '],
    ['empty', ''],
  ])('a value with %s reads as null', (_what, value) => {
    const headers = new Headers({ 'x-app-version': value, 'x-app-build': value, 'x-app-update': value });
    expect(readAppVersionHeaders(headers)).toEqual({ version: null, build: null, update: null });
  });

  it('a value one character past its cap reads as null; at the cap it is kept', () => {
    const at = (n: number) => '1'.repeat(n);
    expect(
      readAppVersionHeaders(
        new Headers({
          'x-app-version': at(APP_VERSION_MAX_CHARS),
          'x-app-build': at(APP_BUILD_MAX_CHARS),
          'x-app-update': at(APP_UPDATE_MAX_CHARS),
        }),
      ),
    ).toEqual({
      version: at(APP_VERSION_MAX_CHARS),
      build: at(APP_BUILD_MAX_CHARS),
      update: at(APP_UPDATE_MAX_CHARS),
    });
    expect(
      readAppVersionHeaders(
        new Headers({
          'x-app-version': at(APP_VERSION_MAX_CHARS + 1),
          'x-app-build': at(APP_BUILD_MAX_CHARS + 1),
          'x-app-update': at(APP_UPDATE_MAX_CHARS + 1),
        }),
      ),
    ).toEqual({ version: null, build: null, update: null });
  });

  it('a header reader that throws, or answers something that is not text: null, never a throw', () => {
    const throwing = {
      get(): string | null {
        throw new Error('headers unreadable');
      },
    };
    expect(readAppVersionHeaders(throwing)).toEqual({ version: null, build: null, update: null });
    const odd = { get: () => ({ toString: () => '1.4.0' }) as unknown as string };
    expect(readAppVersionHeaders(odd)).toEqual({ version: null, build: null, update: null });
  });
});
