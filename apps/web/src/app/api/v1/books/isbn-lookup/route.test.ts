import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { lookupIsbn } from '@/lib/books/lookup';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/books/lookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/books/lookup')>()),
  lookupIsbn: vi.fn(),
}));

/**
 * GET /api/v1/books/isbn-lookup: the phone's not-in-inventory ISBN (S16). A
 * failed lookup still answers 200 with no metadata (the phone then offers a
 * blank add card), but its `error` used to be the failure's own text, a
 * failed request's address among them, and nothing was reported.
 */

const ISBN = '9780262033848';
const request = () =>
  new Request(`https://test.local/api/v1/books/isbn-lookup?isbn=${ISBN}`) as unknown as Parameters<
    typeof GET
  >[0];

describe('GET /api/v1/books/isbn-lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(withApiContext).mockResolvedValue({
      organizationId: 'org-1',
      userId: 'u-1',
      role: 'staff' as const,
      supabase: makeSupabaseStub({ 'inventory_items.select': { data: null, error: null } })
        .client as never,
      mfaRequired: false,
      mfaSatisfied: true,
      enabledModules: new Set<ModuleId>(),
    });
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      resetAt: Date.now() + 60_000,
    });
  });

  it('answers the metadata it found', async () => {
    vi.mocked(lookupIsbn).mockResolvedValueOnce({ title: 'A Book' } as never);
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      isbn: ISBN,
      existingItem: null,
      metadata: { title: 'A Book' },
    });
  });

  it('a failed lookup answers 200 with lookup_failed, never its own text, and is reported as a warning', async () => {
    const err = new Error(
      'request to https://books.example.test/volumes failed, reason: getaddrinfo ENOTFOUND',
    );
    vi.mocked(lookupIsbn).mockRejectedValueOnce(err);
    const res = await GET(request());
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      isbn: ISBN,
      existingItem: null,
      metadata: null,
      error: 'lookup_failed',
      message: 'Something went wrong. Please try again.',
    });
    expect(text).not.toMatch(/ENOTFOUND|example\.test/);
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.v1.books.isbn_lookup',
      organizationId: 'org-1',
      level: 'warning',
    });
  });
});

// The route asks the permission the Books page's scan lookup asks (items:read).
describe('GET /api/v1/books/isbn-lookup: only for a member who holds items:read', () => {
  function ctxOf(role: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer', withoutRead: boolean) {
    return {
      organizationId: 'org-1',
      userId: 'u-1',
      role,
      permissions: effectivePermissions(
        role,
        [],
        withoutRead ? [{ permission: 'items:read' as const, granted: false }] : [],
      ),
      supabase: makeSupabaseStub({ 'inventory_items.select': { data: null, error: null } })
        .client as never,
      mfaRequired: false,
      mfaSatisfied: true,
      enabledModules: new Set<ModuleId>(),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 });
  });

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without it gets 403 forbidden, and nothing is read or looked up',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, true));
      const res = await GET(request());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
      expect(lookupIsbn).not.toHaveBeenCalled();
    },
  );

  it.each(['owner', 'admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of the role gets the lookup',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, false));
      vi.mocked(lookupIsbn).mockResolvedValueOnce({ title: 'A Book' } as never);
      const res = await GET(request());
      expect(res.status).toBe(200);
    },
  );
  describe('the model answer behind the lookup is bounded', () => {
    /** The callback the route hands lookupIsbn, run the way lookupIsbn runs it. */
    async function modelMayRun(refuse?: string): Promise<boolean> {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf('staff', false));
      vi.mocked(lookupIsbn).mockResolvedValueOnce(null);
      await GET(request());
      const options = vi.mocked(lookupIsbn).mock.calls[0]?.[1];
      expect(options?.modelFallback).toBeTypeOf('function');
      const bound = options!.modelFallback as () => Promise<boolean>;
      vi.mocked(checkRateLimit).mockImplementation((async (key: string) => ({
        allowed: !(refuse && key.startsWith(refuse)),
        count: 1,
        resetAt: Date.now() + 60_000,
      })) as never);
      return bound();
    }

    it('asks the model when the member and the organization are under their limits', async () => {
      expect(await modelMayRun()).toBe(true);
    });

    it('does not ask the model once the organization daily cap is reached, and a miss is a normal not-found answer', async () => {
      expect(await modelMayRun('books-lookup-model-org:')).toBe(false);
      vi.mocked(lookupIsbn).mockResolvedValueOnce(null);
      vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 });
      const res = await GET(request());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ isbn: ISBN, existingItem: null, metadata: null });
    });

    it('does not ask the model once the member limit is reached', async () => {
      expect(await modelMayRun('books-lookup-model:user:')).toBe(false);
    });

    it('counts against the same organization key as the web lookup, closed, 5000 a day', async () => {
      await modelMayRun();
      const keys = vi.mocked(checkRateLimit).mock.calls.map((c) => c.slice(0, 4));
      expect(keys).toContainEqual(['books-lookup-model:user:u-1', 30, 60_000, 'closed']);
      expect(keys).toContainEqual(['books-lookup-model-org:org-1', 5000, 24 * 60 * 60 * 1000, 'closed']);
    });
  });
});
