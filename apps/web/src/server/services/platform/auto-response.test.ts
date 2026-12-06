// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
} from '@stockpilot/core';

/**
 * The console's read of automatic response: the list as core reads it, the
 * host setting read now, and the names of the people on the page by their
 * full name only (never an email or anything shaped like one). A read that
 * fails is "could not load", never an empty record.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  rpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  profiles: vi.fn<() => Promise<Answer>>(),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  armed: vi.fn(() => false),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/security/auto-response/armed', () => ({ isArmed: h.armed }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (name: string, args: unknown) => ({ abortSignal: () => h.rpc(name, args) }),
    from: () => ({
      select: () => ({ in: () => ({ order: () => ({ range: () => h.profiles() }) }) }),
    }),
  }),
}));

import { readAutoResponseConsole } from './auto-response';

const PERSON = '0c000000-0000-4000-8000-000000000001';
type Loose = Record<string, unknown> & { responses: Array<Record<string, unknown>> };
const ADMIN = '0c000000-0000-4000-8000-000000000002';

function listAnswer() {
  return {
    refused: null,
    generated_at: '2026-11-28T12:00:00.000Z',
    cluster_epoch: '7000000000000000001:1',
    state: {
      all_off: false,
      all_off_at: null,
      all_off_by: ADMIN,
      all_off_via: 'console',
      all_off_released_at: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      last_sweep_at: null,
      last_sweep: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((kind) => ({
      kind,
      mode: 'off',
      mode_changed_at: null,
      mode_changed_by: null,
      mode_epoch: null,
      review_ref: null,
      record_only_since: null,
      record_only_days: null,
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
      in_force: 0,
    })),
    evidence: [],
    responses: [
      {
        id: '0d000000-0000-4000-8000-000000000001',
        decided_at: '2026-11-27T12:00:00.000Z',
        origin: 'automatic',
        kind: 'require_code_after_not_me',
        signal_reason: 'sign_in_not_me',
        target_kind: 'account',
        target_user_id: PERSON,
        target_org_id: null,
        organization_name: null,
        target_object_id: null,
        source: null,
        family: null,
        params: {},
        outcome: 'would_have',
        why_not: 'record_only',
        mode_at_decision: 'record_only',
        armed_at_decision: false,
        expires_at: '2026-12-04T12:00:00.000Z',
        in_force: false,
        applied_at: null,
        apply_failures: 0,
        undone_at: null,
        undone_by: null,
        lapsed_at: null,
      },
    ],
    responses_truncated: false,
    changes: [],
    changes_truncated: false,
    latest_changes: [],
  };
}

beforeEach(() => {
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({ data: listAnswer(), error: null });
  h.profiles.mockReset();
  h.profiles.mockResolvedValue({
    data: [
      { id: PERSON, full_name: 'Pat Example' },
      { id: ADMIN, full_name: 'admin@example.test' },
    ],
    error: null,
  });
  h.report.mockClear();
  h.armed.mockReset();
  h.armed.mockReturnValue(false);
});

describe('readAutoResponseConsole', () => {
  it('reads the list with its filters, the host setting now, and names only', async () => {
    const read = await readAutoResponseConsole({
      kind: 'pause_auto_delete',
      outcome: null,
      limit: 500,
    });
    expect(h.rpc).toHaveBeenCalledWith('platform_auto_response_list', {
      p_limit: 200,
      p_kind: 'pause_auto_delete',
      p_outcome: null,
      p_changes: 50,
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.view.hostArmed).toBe(false);
    // A name shaped like an address is never shown.
    expect(read.view.names).toEqual({ [PERSON]: 'Pat Example' });
  });

  it('says armed when the host setting is', async () => {
    h.armed.mockReturnValue(true);
    const read = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
    expect(read.ok && read.view.hostArmed).toBe(true);
  });

  it('a list that fails, or that it cannot read, is not ok and is reported', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
    expect(await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 })).toEqual({
      ok: false,
    });
    h.rpc.mockResolvedValue({ data: { refused: 'no_state' }, error: null });
    expect(await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 })).toEqual({
      ok: false,
    });
    expect(h.report).toHaveBeenCalledTimes(2);
  });

  it("cleans an organization's name and a member's name of hidden and direction characters", async () => {
    const answer = listAnswer() as unknown as Loose;
    const row = answer.responses[0]!;
    answer.responses = [
      {
        ...row,
        kind: 'hold_invites_after_not_me',
        target_kind: 'invite_set',
        target_org_id: '0e000000-0000-4000-8000-000000000001',
        organization_name: 'Example‮ Supplies​\n\nCo',
      },
    ];
    h.rpc.mockResolvedValue({ data: answer, error: null });
    h.profiles.mockResolvedValue({
      data: [{ id: PERSON, full_name: 'Pat⁦ Example‏' }],
      error: null,
    });
    const read = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.view.list.responses[0]).toMatchObject({ organizationName: 'Example Supplies Co' });
    expect(read.view.names).toEqual({ [PERSON]: 'Pat Example' });
  });

  it('an organization name of 150 emoji and a row of an unexpected field: the list still reads', async () => {
    const answer = listAnswer() as unknown as Loose;
    const row = answer.responses[0]!;
    const emoji = '\u{1F600}'.repeat(150);
    answer.responses = [
      {
        ...row,
        id: '0d000000-0000-4000-8000-000000000002',
        kind: 'hold_invites_after_not_me',
        target_kind: 'invite_set',
        target_org_id: '0e000000-0000-4000-8000-000000000001',
        organization_name: emoji,
      },
      { ...row, id: '0d000000-0000-4000-8000-000000000003', outcome: 'exploded' },
      row,
    ];
    h.rpc.mockResolvedValue({ data: answer, error: null });
    const read = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const [named, bad, good] = read.view.list.responses;
    // Shown cut to the vendor-risk cleaner's length, by characters.
    expect(Array.from((named as { organizationName: string }).organizationName)).toHaveLength(120);
    expect(bad).toEqual({ unreadable: true, id: '0d000000-0000-4000-8000-000000000003' });
    expect(good).toMatchObject({ id: row.id as string });
    expect(h.report).not.toHaveBeenCalled();
  });

  it('names that cannot be read are left out; the list still shows', async () => {
    h.profiles.mockRejectedValue(new Error('down'));
    const read = await readAutoResponseConsole({ kind: null, outcome: null, limit: 50 });
    expect(read.ok && read.view.names).toEqual({});
  });
});
