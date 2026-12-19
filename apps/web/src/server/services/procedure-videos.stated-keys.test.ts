import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { unstable_cache } from 'next/cache';

import { PROCEDURE_VIDEO_SIGNED_KEY } from './procedure-videos';

// unstable_cache ran for the one signer when the module loaded.
const CALLS = vi.mocked(unstable_cache).mock.calls as unknown as Array<
  [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }]
>;

describe('procedure-videos.ts cached signer states its own key', () => {
  it('the signer answers its constant from toString, and the key part is that constant', () => {
    expect(PROCEDURE_VIDEO_SIGNED_KEY).toBe('procedure-video-signed-v2');
    expect(CALLS).toHaveLength(1);
    const call = CALLS[0]!;
    expect(String(call[0])).toBe(PROCEDURE_VIDEO_SIGNED_KEY);
    expect(call[1]).toEqual([PROCEDURE_VIDEO_SIGNED_KEY]);
    expect(call[2].tags).toEqual(['procedure-video-signed-url']);
    expect(call[2].revalidate).toBe(6 * 24 * 60 * 60);
  });

  it('the signer and its key are pinned: an edit asks, in the same commit, whether to bump the key', () => {
    // The key no longer moves with the compiled text, so a change to what the
    // signer answers (or to how long its address lives) must bump the constant
    // by hand. Update the pin with the bump, or with a note in the commit that
    // the answer is unchanged.
    const pin = declarationPin(path.resolve(__dirname, 'procedure-videos.ts'), [
      'SIGNED_URL_TTL_SEC',
      'SIGNED_URL_CACHE_SEC',
      'PROCEDURE_VIDEO_SIGNED_KEY',
      'signProcedureVideoPath',
    ]);
    expect(pin).toBe(PROCEDURE_VIDEOS_PIN);
  });
});

const PROCEDURE_VIDEOS_PIN = '09111c28d36a4b5ff2292e1208a954961a8278d056932119efe3a7cb78521d78';
