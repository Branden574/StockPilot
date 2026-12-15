import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));

import { unstable_cache } from 'next/cache';

import {
  PDF_IMAGE_DATA_URI_KEY,
  PDF_LOGO_DATA_URI_KEY,
  PDF_RETRIED_IMAGE_DATA_URI_KEY,
  PDF_SIZED_IMAGE_DATA_URI_KEY,
} from './image-prefetch';

// unstable_cache ran for all four functions when the module loaded.
const CALLS = vi.mocked(unstable_cache).mock.calls as unknown as Array<
  [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }]
>;
const callFor = (key: string) => CALLS.find(([, keys]) => keys[0] === key);

const TWENTY_FIVE_DAYS = 25 * 24 * 60 * 60;

describe('image-prefetch.ts cached data-URI functions state their own keys', () => {
  it('the unsized image function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-v8');
    const call = callFor(PDF_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the sized image function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_SIZED_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-v6');
    const call = callFor(PDF_SIZED_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_SIZED_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_SIZED_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the retry function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_RETRIED_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-retry-v1');
    const call = callFor(PDF_RETRIED_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_RETRIED_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_RETRIED_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(10 * 60);
  });

  it('the logo function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_LOGO_DATA_URI_KEY).toBe('pdf-logo-data-uri-v3');
    const call = callFor(PDF_LOGO_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_LOGO_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_LOGO_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the four keys differ and are versioned names, and nothing else is cached here', () => {
    const keys = [
      PDF_IMAGE_DATA_URI_KEY,
      PDF_SIZED_IMAGE_DATA_URI_KEY,
      PDF_RETRIED_IMAGE_DATA_URI_KEY,
      PDF_LOGO_DATA_URI_KEY,
    ];
    expect(new Set(keys).size).toBe(4);
    for (const k of keys) expect(k).toMatch(/^[a-z]+(-[a-z0-9]+)*-v\d+$/);
    expect(CALLS).toHaveLength(4);
  });

  it('the callbacks and their keys are pinned: an edit asks, in the same commit, whether to bump a key', () => {
    // The keys no longer move with the compiled text, so a change to what a
    // function stores (or to how long an entry lives) must bump its constant
    // by hand. Update the pin with the bump, or with a note in the commit that
    // the answer is unchanged.
    const pin = declarationPin(path.resolve(__dirname, 'image-prefetch.ts'), [
      'DATA_URI_CACHE_TTL_SEC',
      'PDF_UNDECODABLE_REMEMBER_SEC',
      'PDF_IMAGE_DATA_URI_KEY',
      'PDF_SIZED_IMAGE_DATA_URI_KEY',
      'PDF_RETRIED_IMAGE_DATA_URI_KEY',
      'PDF_LOGO_DATA_URI_KEY',
      'fetchImageAsDataUri',
      'dataUriOrUndecodable',
      'fetchLogoAsDataUri',
      'getCachedImageDataUri',
      'getCachedSizedImageDataUri',
      'getRetriedImageDataUri',
      'getCachedLogoDataUri',
    ]);
    expect(pin).toBe(IMAGE_PREFETCH_PIN);
  });
});

const IMAGE_PREFETCH_PIN = '4909ca9fde2760d6f3d894576f1db8213724eb7f4b2978651e475bbb396915de';
