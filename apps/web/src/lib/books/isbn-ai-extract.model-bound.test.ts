import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The extraction checks its low-confidence guesses against the lookup. The
 * model answer behind that lookup is bounded by the organization's daily cap
 * only (not the per-member limit: one file may hold many codes); a guess the
 * lookup could not confirm is dropped, as for a free-source miss.
 */

vi.mock('server-only', () => ({}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/ai/provider', () => ({ resolveAiProvider: () => 'claude' }));
vi.mock('@/lib/ai/claude', () => ({
  claudeGenerateJsonString: vi.fn(async () =>
    JSON.stringify({
      candidates: [{ isbn: '9780140449136', title: 'A Made-Up Title', author: null, confidence: 'low' }],
    }),
  ),
}));
vi.mock('@/lib/env', () => ({ env: { ANTHROPIC_API_KEY: 'test-key' } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('./lookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lookup')>()),
  lookupIsbn: vi.fn(),
}));

import { checkRateLimit } from '@/lib/rate-limit';

import { aiExtractIsbns } from './isbn-ai-extract';
import { lookupIsbn } from './lookup';

describe('aiExtractIsbns: the model answer behind the verification is bounded by the organization day', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(lookupIsbn).mockImplementation((async (_isbn: string, o: { modelFallback: () => Promise<boolean> }) =>
      (await o.modelFallback()) ? { title: 'A Made-Up Title' } : null) as never);
  });

  it('keeps a guess the lookup confirms while the organization is under its cap', async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() } as never);
    const res = await aiExtractIsbns('no codes here', { organizationId: 'org-1' });
    expect(res.isbns).toEqual(['9780140449136']);
    expect(vi.mocked(checkRateLimit).mock.calls.map((c) => c[0])).toEqual(['books-lookup-model-org:org-1']);
    expect(vi.mocked(checkRateLimit).mock.calls[0]!.slice(1)).toEqual([5000, 24 * 60 * 60 * 1000, 'closed']);
  });

  it('drops the guess as a miss once the organization daily cap is reached', async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false, count: 5001, resetAt: Date.now() } as never);
    const res = await aiExtractIsbns('no codes here', { organizationId: 'org-1' });
    expect(res.isbns).toEqual([]);
  });
});
