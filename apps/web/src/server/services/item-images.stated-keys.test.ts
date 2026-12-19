import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { unstable_cache } from 'next/cache';

import {
  ITEM_IMAGE_MASTER_SIGNED_KEY,
  ITEM_IMAGE_TRANSFORM_SIGNED_KEY,
} from './item-images';

// unstable_cache ran for both signers when the module loaded.
const CALLS = vi.mocked(unstable_cache).mock.calls as unknown as Array<
  [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }]
>;
const callFor = (key: string) => CALLS.find(([, keys]) => keys[0] === key);

describe('item-images.ts cached signers state their own keys', () => {
  it('the master signer answers its constant from toString, and the key part is that constant', () => {
    expect(ITEM_IMAGE_MASTER_SIGNED_KEY).toBe('item-image-master-signed-v5');
    const call = callFor(ITEM_IMAGE_MASTER_SIGNED_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ITEM_IMAGE_MASTER_SIGNED_KEY);
    expect(call![1]).toEqual([ITEM_IMAGE_MASTER_SIGNED_KEY]);
    expect(call![2].tags).toEqual(['item-image-signed-url']);
    expect(call![2].revalidate).toBe(25 * 24 * 60 * 60);
  });

  it('the transformed signer answers its constant from toString, and the key part is that constant', () => {
    expect(ITEM_IMAGE_TRANSFORM_SIGNED_KEY).toBe('item-image-transform-signed-v4');
    const call = callFor(ITEM_IMAGE_TRANSFORM_SIGNED_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ITEM_IMAGE_TRANSFORM_SIGNED_KEY);
    expect(call![1]).toEqual([ITEM_IMAGE_TRANSFORM_SIGNED_KEY]);
    expect(call![2].tags).toEqual(['item-image-signed-url']);
    expect(call![2].revalidate).toBe(25 * 24 * 60 * 60);
  });

  it('the two signers hold two different keys, and nothing else is cached here', () => {
    expect(ITEM_IMAGE_MASTER_SIGNED_KEY).not.toBe(ITEM_IMAGE_TRANSFORM_SIGNED_KEY);
    expect(CALLS).toHaveLength(2);
  });

  it('the signers and their keys are pinned: an edit asks, in the same commit, whether to bump a key', () => {
    // The keys no longer move with the compiled text, so a change to what a
    // signer answers (or to how long its address lives) must bump its constant
    // by hand. Update the pin with the bump, or with a note in the commit that
    // the answer is unchanged.
    const pin = declarationPin(path.resolve(__dirname, 'item-images.ts'), [
      'SIGNED_URL_CACHE_SEC',
      'pendingBatchSigns',
      'ITEM_IMAGE_MASTER_SIGNED_KEY',
      'ITEM_IMAGE_TRANSFORM_SIGNED_KEY',
      'signItemImageMaster',
      'signItemImageTransformed',
    ]);
    expect(pin).toBe(ITEM_IMAGES_PIN);
  });
});

const ITEM_IMAGES_PIN = '035909b7041fd2b187177b28d9fa7f6dfd442de6a3deff67dd36c2f4291a46b1';
