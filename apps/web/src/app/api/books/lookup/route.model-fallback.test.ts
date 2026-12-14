import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The model answer behind the lookup (the fifth source, used only when the
 * four free catalogues find nothing) is bounded for this route: a limit per
 * member and a cap per organization per day, both closed. When either is
 * reached the person still gets the free sources' answer (here: "No metadata
 * found"), never an error; only the model is skipped.
 */

const hoisted = vi.hoisted(() => ({
  limits: new Map<string, boolean>(),
  calls: [] as Array<{ key: string; limit: number; windowMs: number; mode: unknown }>,
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string, limit: number, windowMs: number, mode?: unknown) => {
    hoisted.calls.push({ key, limit, windowMs, mode });
    const refused = [...hoisted.limits.entries()].some(([prefix, no]) => no && key.startsWith(prefix));
    return { allowed: !refused, count: 1, resetAt: Date.now() + 1000 };
  }),
}));
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/books/lookup-gemini', () => ({ fetchGeminiBookMetadata: vi.fn() }));

import { withApiContext } from '@/lib/auth/api-context';
import { fetchGeminiBookMetadata } from '@/lib/books/lookup-gemini';

import { GET } from './route';

const ISBN_URL = 'https://test.local/api/books/lookup?isbn=9780131103627';

function ctx() {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'viewer',
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<string>(),
  } as never;
}

const ORIGINAL_FETCH = global.fetch;

describe('GET /api/books/lookup: the model answer is bounded', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.limits.clear();
    hoisted.calls.length = 0;
    vi.mocked(withApiContext).mockResolvedValue(ctx());
    // Every free source finds nothing.
    global.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as Response) as never;
    vi.mocked(fetchGeminiBookMetadata).mockResolvedValue({
      isbn: '9780131103627',
      title: 'A Made-Up Title',
      authors: [],
      publisher: null,
      publishedDate: null,
      description: null,
      pageCount: null,
      thumbnailUrl: null,
      grade: null,
      source: 'gemini',
    } as never);
  });

  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
  });

  it('asks the model when the free sources find nothing and both limits allow', async () => {
    const res = await GET(new Request(ISBN_URL));
    expect(fetchGeminiBookMetadata).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });

  it('bounds the model by a per-member limit and a per-organization daily cap, both closed', async () => {
    await GET(new Request(ISBN_URL));
    const member = hoisted.calls.find((c) => c.key === 'books-lookup-model:user:u-1');
    const org = hoisted.calls.find((c) => c.key === 'books-lookup-model-org:org-1');
    expect(member).toMatchObject({ limit: 30, windowMs: 60_000, mode: 'closed' });
    expect(org).toMatchObject({ limit: 5000, windowMs: 24 * 60 * 60 * 1000, mode: 'closed' });
  });

  it('does not ask the model once the member limit is reached, and answers from the free sources', async () => {
    hoisted.limits.set('books-lookup-model:user:', true);
    const res = await GET(new Request(ISBN_URL));
    expect(fetchGeminiBookMetadata).not.toHaveBeenCalled();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'No metadata found for this ISBN' });
  });

  it("does not ask the model once the organization's daily cap is reached, and answers from the free sources", async () => {
    hoisted.limits.set('books-lookup-model-org:', true);
    const res = await GET(new Request(ISBN_URL));
    expect(fetchGeminiBookMetadata).not.toHaveBeenCalled();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'No metadata found for this ISBN' });
  });

  it('spends no model allowance when a free source answers', async () => {
    global.fetch = vi.fn(async (input: unknown) => {
      const url = String(input);
      return url.includes('googleapis.com/books')
        ? ({ ok: true, status: 200, json: async () => ({ items: [{ volumeInfo: { title: 'Hello' } }] }) } as Response)
        : ({ ok: false, status: 404, json: async () => ({}) } as Response);
    }) as never;
    const res = await GET(new Request(ISBN_URL));
    expect(res.status).toBe(200);
    expect(fetchGeminiBookMetadata).not.toHaveBeenCalled();
    expect(hoisted.calls.some((c) => c.key.startsWith('books-lookup-model'))).toBe(false);
  });
});
