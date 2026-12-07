import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * releaseRateLimitClaim gives back a one-holder claim by deleting its bucket,
 * and never throws: a release that fails leaves the claim to expire.
 */

const h = vi.hoisted(() => ({
  deleted: [] as Array<[string, string]>,
  answer: { error: null as { message: string } | null },
  throws: false,
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.throws) throw new Error('made-up client failure');
    return {
      from: (table: string) => ({
        delete: () => ({
          eq: async (column: string, value: string) => {
            h.deleted.push([table, `${column}=${value}`]);
            return h.answer;
          },
        }),
      }),
    };
  },
}));

import { releaseRateLimitClaim } from './rate-limit';

beforeEach(() => {
  h.deleted = [];
  h.answer = { error: null };
  h.throws = false;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('releaseRateLimitClaim', () => {
  it("deletes exactly that key's bucket", async () => {
    await expect(releaseRateLimitClaim('maintenance:finalize-upload:org/req/u')).resolves.toBe(
      true,
    );
    expect(h.deleted).toEqual([
      ['rate_limit_buckets', 'key=maintenance:finalize-upload:org/req/u'],
    ]);
  });

  it('answers false, never throws, when the delete fails or the client throws', async () => {
    h.answer = { error: { message: 'made-up' } };
    await expect(releaseRateLimitClaim('k')).resolves.toBe(false);
    h.throws = true;
    await expect(releaseRateLimitClaim('k')).resolves.toBe(false);
  });
});
