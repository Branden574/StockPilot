import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { audit } from '@/server/services/audit';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => {
  class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  }
  return {
    getWarehouseAccess: vi.fn(async () => ({
      readableIds: [],
      writableIds: [],
      hasAllAccess: true,
      primaryWarehouseId: null,
    })),
    assertWarehouseAccess: vi.fn(async () => undefined),
    forcedWarehouseId: vi.fn(async () => null),
    ForbiddenError,
  };
});
vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgTimezone: vi.fn(async () => 'America/Los_Angeles'),
}));
vi.mock('@/server/services/lib/count-read-scope', () => ({
  readCountScope: vi.fn(async () => ({ kind: 'all' })),
}));
vi.mock('@/lib/auth/count-read-scope', async (orig) => ({
  ...(await orig<object>()),
  mayReadCount: vi.fn(() => true),
}));
const admin = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin.client }));

// ═══════════════════════════════════════════════════════════════════════════
// WHAT THE PHONE'S "ADD A NOTE" IS ANSWERED, THROUGH THE REAL SERVICE.
//
// route.test.ts mocks CycleCountsService. This file runs the real route over
// the real CycleCountsService.addNote on stub clients and pins the status and
// body the phone's finished-count screen shows: api() throws the body's
// `message` and the screen shows it as it is; a success body is
// `{ ok: true, notes }`, the count's whole notes, which the screen shows in
// place of what it had.
// ═══════════════════════════════════════════════════════════════════════════

const CC = '11111111-1111-4111-8111-111111111111';
const HEADER = { id: CC, warehouse_id: 'wh-a', assigned_to: null, status: 'completed' };

function signedInAs(role: 'staff' | 'viewer', header: unknown = HEADER) {
  const stub = makeSupabaseStub({
    'cycle_counts.select': { data: header, error: null },
    'user_profiles.select': {
      data: { full_name: 'Sam Example', email: 'sam@example.test' },
      error: null,
    },
  });
  vi.mocked(withApiContext).mockResolvedValue(
    makeServiceContext(stub.client, {
      organizationId: 'org-1',
      userId: 'u-1',
      role,
      enabledModules: new Set<ModuleId>(['cycle_counts']),
    }) as never,
  );
}

async function add(text: unknown) {
  const res = await POST(
    new Request(`https://test.local/api/v1/cycle-counts/${CC}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    }) as unknown as Parameters<typeof POST>[0],
    { params: Promise.resolve({ id: CC }) },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    count: 1,
    resetAt: Date.now() + 60_000,
  });
  admin.client = makeSupabaseStub({
    'cycle_counts.select': {
      data: { notes: '[Nov 30, 2026 · Pat Example] Counted twice', updated_at: 'T1' },
      error: null,
    },
    'cycle_counts.update': { data: { id: CC }, error: null },
  }).client;
});

describe('POST /api/v1/cycle-counts/[id]/notes, as the phone finished-count screen reads it', () => {
  it('a staff member adds a note: 200 { ok, notes } with the earlier note kept and the new one stamped after it, one audit row', async () => {
    signedInAs('staff');
    const out = await add('Rack B was moved');
    expect(out.status).toBe(200);
    expect(Object.keys(out.body).sort()).toEqual(['notes', 'ok']);
    expect(out.body.ok).toBe(true);
    const notes = out.body.notes as string;
    expect(notes.startsWith('[Nov 30, 2026 · Pat Example] Counted twice\n\n[')).toBe(true);
    expect(notes).toMatch(/· Sam Example\] Rack B was moved$/);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('a viewer: 403 with plain words, nothing written', async () => {
    signedInAs('viewer');
    const out = await add('Hello');
    expect(out.status).toBe(403);
    expect(out.body.error).toBe('forbidden');
    expect(typeof out.body.message).toBe('string');
    expect(audit).not.toHaveBeenCalled();
  });

  it('a count still in progress: 409 with its own words', async () => {
    signedInAs('staff', { ...HEADER, status: 'in_progress' });
    const out = await add('Hello');
    expect(out).toEqual({
      status: 409,
      body: {
        error: 'conflict',
        message: 'Notes are added here once a count is completed or canceled.',
      },
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('a count the caller cannot find: 404 with plain words', async () => {
    signedInAs('staff', null);
    expect(await add('Hello')).toEqual({
      status: 404,
      body: { error: 'not_found', message: 'Cycle count not found.' },
    });
  });

  it('a note over 1000 characters: 400 with the sentence the screen shows', async () => {
    signedInAs('staff');
    expect(await add('a'.repeat(1001))).toEqual({
      status: 400,
      body: { error: 'validation_error', message: 'A note can be at most 1000 characters.' },
    });
  });

  it('a count whose notes are full: 400 with plain words', async () => {
    signedInAs('staff');
    admin.client = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: 'x'.repeat(7990), updated_at: 'T1' }, error: null },
    }).client;
    const out = await add('Another note that is long enough to pass the cap');
    expect(out.status).toBe(400);
    expect(out.body.message).toBe(
      'This count has too many notes to add another. Start a new count to keep going.',
    );
  });
});
