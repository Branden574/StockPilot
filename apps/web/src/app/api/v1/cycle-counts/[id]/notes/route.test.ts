import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { ServiceError } from '@/server/services/context';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({ CycleCountsService: vi.fn() }));

/** POST /api/v1/cycle-counts/[id]/notes: the phone's Add a note on a finished count. */

const CC = '11111111-1111-4111-8111-111111111111';

function ctx() {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'staff' as const,
    supabase: makeSupabaseStub({}).client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['cycle_counts']),
  };
}

function request(body: unknown = { text: 'Rack B was moved' }, id = CC, raw = false) {
  return {
    req: new Request(`https://test.local/api/v1/cycle-counts/${id}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw ? (body as string) : JSON.stringify(body),
    }) as unknown as Parameters<typeof POST>[0],
    params: { params: Promise.resolve({ id }) },
  };
}

function mockService(impl: (id: string, text: string) => Promise<unknown>) {
  const addNote = vi.fn(impl);
  vi.mocked(CycleCountsService).mockImplementation(function () {
    return { addNote } as unknown as InstanceType<typeof CycleCountsService>;
  });
  return addNote;
}

describe('POST /api/v1/cycle-counts/[id]/notes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(withApiContext).mockResolvedValue(ctx());
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      resetAt: Date.now() + 60_000,
    });
  });

  it('answers 401 without a signed-in caller, before anything else', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const add = mockService(async () => ({ notes: 'x' }));
    const { req, params } = request();
    const res = await POST(req, params);
    expect(res.status).toBe(401);
    expect(add).not.toHaveBeenCalled();
  });

  it('rejects an id that is not a uuid before the service', async () => {
    const add = mockService(async () => ({ notes: 'x' }));
    const { req, params } = request({ text: 'Hello' }, 'not-a-uuid');
    expect((await POST(req, params)).status).toBe(400);
    expect(add).not.toHaveBeenCalled();
  });

  it('adds the note through the service and answers the whole notes text', async () => {
    const add = mockService(async () => ({
      notes: 'Earlier\n\n[Dec 1 · Sam Roe] Rack B was moved',
    }));
    const { req, params } = request({ text: '  Rack B was moved  ' });
    const res = await POST(req, params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      notes: 'Earlier\n\n[Dec 1 · Sam Roe] Rack B was moved',
    });
    expect(add).toHaveBeenCalledWith(CC, 'Rack B was moved');
    expect(checkRateLimit).toHaveBeenCalledWith('cycle-count-note:u-1', 30, 60_000);
  });

  it.each([
    ['a blank note', { text: '   ' }, 'Write a note first.'],
    ['no text', {}, 'Write a note first.'],
    [
      'a note over 1000 characters',
      { text: 'a'.repeat(1001) },
      'A note can be at most 1000 characters.',
    ],
  ])('refuses %s with 400 and plain words, before the service', async (_n, body, message) => {
    const add = mockService(async () => ({ notes: 'x' }));
    const { req, params } = request(body);
    const res = await POST(req, params);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'validation_error', message });
    expect(add).not.toHaveBeenCalled();
  });

  it('refuses a body that is not JSON with 400', async () => {
    const add = mockService(async () => ({ notes: 'x' }));
    const { req, params } = request('{nope', CC, true);
    const res = await POST(req, params);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
    expect(add).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After when the caller is over the limit', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      count: 31,
      resetAt: Date.now() + 10_000,
    });
    const add = mockService(async () => ({ notes: 'x' }));
    const { req, params } = request();
    const res = await POST(req, params);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  it.each([
    ['forbidden', 403],
    ['module_disabled', 403],
    ['not_found', 404],
    ['conflict', 409],
    ['validation_error', 400],
  ] as const)('a %s refusal keeps its code and its words at %i', async (code, status) => {
    mockService(async () => {
      throw new ServiceError(code, 'Plain sentence.');
    });
    const { req, params } = request();
    const res = await POST(req, params);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, message: 'Plain sentence.' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a warehouse refusal is 403 with its words; an unreadable access check is the retryable 503', async () => {
    mockService(async () => {
      throw new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page.");
    });
    const a = request();
    const refused = await POST(a.req, a.params);
    expect(refused.status).toBe(403);
    // Plain words: the service's text names the warehouse by its id.
    const refusedBody = await refused.json();
    expect(refusedBody).toEqual({
      error: 'forbidden',
      message: "You don't have access to this warehouse, so you can't add a note to this count.",
    });
    expect(JSON.stringify(refusedBody)).not.toContain('w-1');

    mockService(async () => {
      throw new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page.", {
        accessUnreadable: true,
      });
    });
    const b = request();
    const unread = await POST(b.req, b.params);
    expect(unread.status).toBe(503);
    expect(unread.headers.get('Retry-After')).toBe('5');
    expect(await unread.json()).toEqual({
      error: 'check_failed',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
    });
  });

  it('anything else is the fixed sentence at 500, reported, never the raw text', async () => {
    mockService(async () => {
      throw new Error('relation "cycle_counts" exploded');
    });
    const { req, params } = request();
    const res = await POST(req, params);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('exploded');
    expect(reportError).toHaveBeenCalled();
  });
});
