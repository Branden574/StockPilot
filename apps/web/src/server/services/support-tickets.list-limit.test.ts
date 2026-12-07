import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  callArgs,
  countedLikePostgrest,
  makeSupabaseStub,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * B55: the two ticket lists stop at a limit (500 for triage, 50 for a
 * member's own tickets) and their pages said nothing when a list was cut.
 * Each list now reads ONE row past its limit, so its page can tell a list
 * that was cut from one that happens to hold exactly the limit, and names the
 * limit in an exported constant the page prints.
 */

vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
const adminHandle = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHandle.client }));

import {
  MY_TICKETS_LIMIT,
  SUPPORT_TICKETS_LIMIT,
  countSupportTickets,
  listMyTickets,
  listSupportTickets,
} from './support-tickets';

function dbRow(n: number): Record<string, unknown> {
  return {
    id: `ticket-${n}`,
    organization_id: 'org-1',
    submitted_by: 'member-1',
    name: 'Test Member',
    email: 'member@example.com',
    category: 'bug',
    priority: 'normal',
    subject: `Made-up ticket ${n}`,
    message: 'Made-up details.',
    status: 'open',
    created_at: '2026-10-06T02:30:00.000Z',
    updated_at: '2026-10-06T02:30:00.000Z',
  };
}

/** Answers the list read with `held` rows, cut at the read's own `.limit()`. */
function withTickets(held: number) {
  const selects: MockCall[] = [];
  const stub = makeSupabaseStub({
    'support_tickets.select': (call: MockCall) => {
      selects.push(call);
      const limit = Number(callArgs(call, 'limit')?.[0]);
      const rows = Array.from({ length: Math.min(held, limit) }, (_, i) => dbRow(i));
      return { data: rows, error: null };
    },
  });
  adminHandle.client = stub.client;
  return { selects };
}

beforeEach(() => {
  adminHandle.client = null;
});

describe('the ticket lists read one row past their limit', () => {
  it('names the limits the pages print', () => {
    expect(SUPPORT_TICKETS_LIMIT).toBe(500);
    expect(MY_TICKETS_LIMIT).toBe(50);
  });

  it('triage: asks for 501 and hands back the extra row when there are more', async () => {
    const { selects } = withTickets(700);
    const rows = await listSupportTickets();
    expect(callArgs(selects[0]!, 'limit')).toEqual([SUPPORT_TICKETS_LIMIT + 1]);
    expect(rows).toHaveLength(SUPPORT_TICKETS_LIMIT + 1);
  });

  it('triage: exactly 500 tickets come back as 500', async () => {
    withTickets(500);
    expect(await listSupportTickets()).toHaveLength(500);
  });

  it('a member: asks for 51 and hands back the extra row when there are more', async () => {
    const { selects } = withTickets(80);
    const rows = await listMyTickets({ userId: 'member-1', organizationId: 'org-1' });
    expect(callArgs(selects[0]!, 'limit')).toEqual([MY_TICKETS_LIMIT + 1]);
    expect(rows).toHaveLength(MY_TICKETS_LIMIT + 1);
    // Both owner filters stay on the read.
    const call = selects[0]!;
    const eqs = call.methods.flatMap((m, i) => (m === 'eq' ? [call.args[i]] : []));
    expect(eqs).toEqual([
      ['submitted_by', 'member-1'],
      ['organization_id', 'org-1'],
    ]);
  });

  it('a member: exactly 50 tickets come back as 50', async () => {
    withTickets(50);
    expect(await listMyTickets({ userId: 'member-1', organizationId: 'org-1' })).toHaveLength(50);
  });
});

/**
 * B55, the header: past the limit the triage pages printed the number of
 * tickets they were showing ("500 total") beside "Showing the first 500
 * support tickets." countSupportTickets counts every ticket, and every ticket
 * that is open or in progress, without reading a row, so a cut list's header
 * can say the real numbers.
 */
describe('countSupportTickets', () => {
  function withStatuses(statuses: string[]) {
    const selects: MockCall[] = [];
    const answer = countedLikePostgrest(statuses.map((status, i) => ({ ...dbRow(i), status })));
    const stub = makeSupabaseStub({
      'support_tickets.select': (call: MockCall) => {
        selects.push(call);
        return answer(call);
      },
    });
    adminHandle.client = stub.client;
    return { selects };
  }

  it('counts every ticket, and the open and in-progress ones, past the list limit', async () => {
    const statuses = [
      ...Array.from({ length: 400 }, () => 'open'),
      ...Array.from({ length: 150 }, () => 'in_progress'),
      ...Array.from({ length: 200 }, () => 'resolved'),
      ...Array.from({ length: 50 }, () => 'closed'),
    ];
    const { selects } = withStatuses(statuses);
    expect(await countSupportTickets()).toEqual({ total: 800, open: 550 });
    // Two counts and no rows: neither read asks for a row or sets a limit.
    expect(selects).toHaveLength(2);
    for (const call of selects) {
      expect(callArgs(call, 'select')?.[1]).toEqual({ count: 'exact', head: true });
      expect(call.methods).not.toContain('limit');
    }
  });

  it('no tickets counts as zero', async () => {
    withStatuses([]);
    expect(await countSupportTickets()).toEqual({ total: 0, open: 0 });
  });

  it('a count that fails, or comes back without a number, is thrown and never shown as 0', async () => {
    adminHandle.client = makeSupabaseStub({
      'support_tickets.select': () => ({
        data: null,
        error: { message: 'made-up failure' },
        count: null,
      }),
    }).client;
    await expect(countSupportTickets()).rejects.toThrow('support_tickets count');

    adminHandle.client = makeSupabaseStub({
      'support_tickets.select': () => ({ data: null, error: null, count: null }),
    }).client;
    await expect(countSupportTickets()).rejects.toThrow('support_tickets count');
  });
});
