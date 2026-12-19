import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { unstable_cache } from 'next/cache';

import {
  ORDER_ATTACHMENT_FULL_SIGNED_KEY,
  ORDER_ATTACHMENT_THUMB_SIGNED_KEY,
} from './order-attachments';

// unstable_cache ran for both signers when the module loaded.
const CALLS = vi.mocked(unstable_cache).mock.calls as unknown as Array<
  [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }]
>;
const callFor = (key: string) => CALLS.find(([, keys]) => keys[0] === key);

describe('order-attachments.ts cached signers state their own keys', () => {
  it('the full-size signer answers its constant from toString, and the key part is that constant', () => {
    expect(ORDER_ATTACHMENT_FULL_SIGNED_KEY).toBe('order-attachment-full-signed-v2');
    const call = callFor(ORDER_ATTACHMENT_FULL_SIGNED_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ORDER_ATTACHMENT_FULL_SIGNED_KEY);
    expect(call![1]).toEqual([ORDER_ATTACHMENT_FULL_SIGNED_KEY]);
    expect(call![2].tags).toEqual(['order-attachment-signed-url']);
    expect(call![2].revalidate).toBe(25 * 24 * 60 * 60);
  });

  it('the thumbnail signer answers its constant from toString, and the key part is that constant', () => {
    expect(ORDER_ATTACHMENT_THUMB_SIGNED_KEY).toBe('order-attachment-thumb-signed-v3');
    const call = callFor(ORDER_ATTACHMENT_THUMB_SIGNED_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ORDER_ATTACHMENT_THUMB_SIGNED_KEY);
    expect(call![1]).toEqual([ORDER_ATTACHMENT_THUMB_SIGNED_KEY]);
    expect(call![2].tags).toEqual(['order-attachment-signed-url']);
    expect(call![2].revalidate).toBe(25 * 24 * 60 * 60);
  });

  it('the two signers hold two different keys, and nothing else is cached here', () => {
    expect(ORDER_ATTACHMENT_FULL_SIGNED_KEY).not.toBe(ORDER_ATTACHMENT_THUMB_SIGNED_KEY);
    expect(CALLS).toHaveLength(2);
  });

  it('the signers and their keys are pinned: an edit asks, in the same commit, whether to bump a key', () => {
    // The keys no longer move with the compiled text, so a change to what a
    // signer answers (or to how long its address lives) must bump its constant
    // by hand. Update the pin with the bump, or with a note in the commit that
    // the answer is unchanged.
    const pin = declarationPin(path.resolve(__dirname, 'order-attachments.ts'), [
      'BUCKET',
      'SIGNED_URL_TTL_SEC',
      'SIGNED_URL_CACHE_SEC',
      'ORDER_ATTACHMENT_FULL_SIGNED_KEY',
      'ORDER_ATTACHMENT_THUMB_SIGNED_KEY',
      'signAttachmentFull',
      'signAttachmentThumb',
    ]);
    expect(pin).toBe(ORDER_ATTACHMENTS_PIN);
  });
});

const ORDER_ATTACHMENTS_PIN = '8ff0eda271f918ba3b957a91de631deba6cbc20fa9f22e64bc89d2c027c3b4e7';
