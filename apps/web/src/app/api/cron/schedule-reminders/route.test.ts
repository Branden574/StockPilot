import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, type MockCall, type QueryResult } from '@/test/supabase-mock';

/**
 * Schedule-reminders cron wiring — the es-template swap must NOT change
 * the guarded behaviors:
 *   - crash-safe dedupe: reminded_*_at is stamped BEFORE sending and the
 *     send is skipped when another run won the stamp,
 *   - the 24h notice never follows a 1h notice (owner-reported duplicate,
 *     2026-07-11),
 *   - recipients = assignee + owner/admin/manager, deduped, pref-gated
 *     fail-open; the assignee only while an accepted, non-act-as member of
 *     the event's org (0384 review),
 *   - emails now render via the es schedule family: schedule@ sender,
 *     registry subject (byte-identical to the legacy subject), pref
 *     footer, List-Unsubscribe header.
 */

vi.mock('@/lib/env', () => ({
  env: {
    CRON_SECRET: 'test-cron-secret',
    NEXT_PUBLIC_APP_URL: 'https://stockpilotusa.com',
  },
}));

vi.mock('@/lib/error-reporter', () => ({
  reportError: vi.fn(),
}));

const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => adminHolder.client),
}));

const createNotificationMock = vi.fn(async (_args: unknown) => undefined);
vi.mock('@/server/services/notifications', () => ({
  createNotification: (args: unknown) => createNotificationMock(args),
}));

interface SendEmailArgs {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  headers?: Record<string, string>;
}
const sendEmailMock = vi.fn(async (_args: SendEmailArgs) => ({ ok: true }));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: (args: SendEmailArgs) => sendEmailMock(args),
}));

vi.mock('@/server/security/authenticator-change-mails', () => ({
  runAuthenticatorChangeMails: vi.fn(async () => ({})),
}));

import { GET } from './route';
import { env } from '@/lib/env';
import { mintMemberUnsubscribeToken } from '@/lib/email/member-unsubscribe';

function buildRequest(authHeader?: string) {
  return new Request('https://test.local/api/cron/schedule-reminders', {
    method: 'GET',
    headers: authHeader ? { authorization: authHeader } : {},
  });
}

function eventIn(hoursFromNow: number, overrides: Record<string, unknown> = {}) {
  return {
    id: 'ev-1',
    organization_id: 'org-1',
    title: 'Cycle count — Aisle 4',
    starts_at: new Date(Date.now() + hoursFromNow * 60 * 60 * 1000).toISOString(),
    ends_at: null,
    all_day: false,
    location_text: 'WHA — Ashton',
    details: 'Full count of bin locations A4-01 through A4-36.',
    warehouse_id: null,
    assigned_user_id: 'user-assignee',
    reminded_24h_at: null,
    reminded_1h_at: null,
    ...overrides,
  };
}

interface MemberRow {
  user_id: string;
  role: string;
  accepted_at: string | null;
  impersonation_expires_at: string | null;
}

/** Every org's members unless a test says otherwise: the manager, and the
 *  assignee as an accepted staff member. */
const MANAGER: MemberRow = {
  user_id: 'user-manager',
  role: 'manager',
  accepted_at: '2026-01-01T00:00:00Z',
  impersonation_expires_at: null,
};
const ASSIGNEE: MemberRow = {
  user_id: 'user-assignee',
  role: 'staff',
  accepted_at: '2026-01-01T00:00:00Z',
  impersonation_expires_at: null,
};

/**
 * organization_members answered the way PostgREST would for the cron's reads:
 * the query's own eq / in / is / not-is-null filters are applied to the
 * members of the org it names (its organization_id filter), so a read that
 * forgets a filter gets rows it should not, and a test fails. Any other
 * method throws.
 */
function membersServed(membersOf: (orgId: string) => MemberRow[] = () => [MANAGER, ASSIGNEE]) {
  return (call: MockCall): QueryResult => {
    const orgAt = call.methods.findIndex(
      (m, i) => m === 'eq' && call.args[i]?.[0] === 'organization_id',
    );
    const org = orgAt === -1 ? null : (call.args[orgAt]![1] as string);
    let rows: Array<Record<string, unknown>> =
      org === null ? [] : membersOf(org).map((m) => ({ ...m, organization_id: org }));
    call.methods.forEach((method, i) => {
      const [col, a, b] = (call.args[i] ?? []) as [string, unknown, unknown];
      const get = (r: Record<string, unknown>) => r[col] ?? null;
      switch (method) {
        case 'select':
          break;
        case 'eq':
          rows = rows.filter((r) => get(r) === a);
          break;
        case 'in':
          rows = rows.filter((r) => (a as unknown[]).includes(get(r)));
          break;
        case 'is':
          rows = rows.filter((r) => get(r) === a);
          break;
        case 'not':
          if (a !== 'is' || b !== null) {
            throw new Error(`membersServed cannot evaluate .not(${col}, ${String(a)}, ${String(b)})`);
          }
          rows = rows.filter((r) => get(r) !== null);
          break;
        default:
          throw new Error(`membersServed cannot evaluate .${method}()`);
      }
    });
    return { data: rows.map((r) => ({ user_id: r.user_id })), error: null };
  };
}

function stubFor(
  events: unknown[],
  extra: Record<string, QueryResult | ((call: MockCall) => QueryResult)> = {},
) {
  return makeSupabaseStub({
    'schedule_events.select': { data: events, error: null },
    // The stamp-guard update: returning a row means we won the write.
    'schedule_events.update': { data: [{ id: 'ev-1' }], error: null },
    'organization_members.select': membersServed(),
    'user_profiles.select': {
      data: [
        { id: 'user-assignee', email: 'assignee@ace.example', full_name: 'Theo Marsh' },
        { id: 'user-manager', email: 'manager@ace.example', full_name: 'Sam Taylor' },
      ],
      error: null,
    },
    'notification_preferences.select': { data: [], error: null },
    ...extra,
  });
}

// The clock is FROZEN at the exact moment the owner reported (2026-08-24
// 13:20 PT), and only Date is faked — faking setTimeout too would hang any
// awaited delay inside the route.
//
// Freezing is not decoration. `eventIn(20)` is 20 real hours ahead, which lands
// on TOMORROW for most of the day and on TODAY for a run between midnight and
// 04:00 PT. Before the day word was computed, "tomorrow" was hardcoded and that
// difference was invisible; now that the route renders the real day, a live
// clock would make these assertions pass or fail by the hour of the CI run.
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-08-24T20:20:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/cron/schedule-reminders', () => {
  it('returns 401 without the cron secret (fail-closed)', async () => {
    adminHolder.client = stubFor([]).client;
    expect((await GET(buildRequest())).status).toBe(401);
    expect((await GET(buildRequest('Bearer wrong'))).status).toBe(401);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('sends the 1h reminder via the es sched-hour template to assignee + managers', async () => {
    const stub = stubFor([eventIn(0.5)]);
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });

    // Dedupe stamp direction unchanged: update FIRST, guarded on null.
    const updateChain = stub.chains.get('schedule_events.update');
    expect(updateChain).toContain('update');
    expect(updateChain).toContain('is');
    const updateArgs = stub.chainArgs.get('schedule_events.update') ?? [];
    expect(updateArgs[0]?.[0]).toEqual({ reminded_1h_at: expect.any(String) });
    expect(updateArgs[updateChain!.indexOf('is')]).toEqual(['reminded_1h_at', null]);

    // Both recipients, deduped.
    expect(sendEmailMock).toHaveBeenCalledTimes(2);
    const sends = sendEmailMock.mock.calls.map((c) => c[0]);
    expect(new Set(sends.map((s) => s.to))).toEqual(
      new Set(['assignee@ace.example', 'manager@ace.example']),
    );
    for (const s of sends) {
      // Subject byte-identical to the legacy `Reminder: ${title} — in 1 hour`.
      expect(s.subject).toBe('Reminder: Cycle count — Aisle 4 — in 1 hour');
      expect(s.from).toBe('StockPilot <schedule@stockpilotusa.com>');
      expect(s.headers).toEqual({
        'List-Unsubscribe': '<https://stockpilotusa.com/dashboard/settings/notifications>',
      });
      // es template, not the old one-line <p><strong> body.
      expect(s.html).toContain('<!doctype html>');
      expect(s.html).toContain('class="warnpill"');
      expect(s.html).toContain('clock@2x.gif');
      expect(s.html).toContain('Manage email preferences');
      expect(s.html).toContain('https://stockpilotusa.com/dashboard/schedule/ev-1');
      expect(s.html).not.toContain('<p><strong>');
    }
    // "Assigned to you" only for the assignee.
    const assigneeSend = sends.find((s) => s.to === 'assignee@ace.example')!;
    const managerSend = sends.find((s) => s.to === 'manager@ace.example')!;
    expect(assigneeSend.html).toContain('Assigned to you');
    expect(managerSend.html).not.toContain('Assigned to you');
    // Personal greeting from full_name.
    expect(assigneeSend.html).toContain('Hi Theo &mdash;');
    expect(managerSend.html).toContain('Hi Sam &mdash;');

    // In-app notification wording unchanged.
    expect(createNotificationMock).toHaveBeenCalledTimes(2);
  });

  it('sends the 24h reminder via the es sched-tmrw template', async () => {
    const stub = stubFor([eventIn(20)]);
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });

    const updateArgs = stub.chainArgs.get('schedule_events.update') ?? [];
    expect(updateArgs[0]?.[0]).toEqual({ reminded_24h_at: expect.any(String) });

    const s = sendEmailMock.mock.calls[0]![0];
    expect(s.subject).toBe('Reminder: Cycle count — Aisle 4 — tomorrow');
    expect(s.html).toContain('class="infopill"');
    expect(s.html).toContain('calendar@2x.gif');
    // Full (non-compact) event card renders the details row.
    expect(s.html).toContain('Full count of bin locations A4-01 through A4-36.');
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE DAY WORD — owner-reported 2026-08-24
  //
  // "why does it say tomorrow when the 24th is today?" SO-000088 was a 2:30 PM
  // delivery; the cron fired at 1:20 PM the SAME afternoon and titled it
  // "tomorrow". The query window is now..now+24h, which is a DURATION, and it
  // spans two calendar days for all but one instant of the day. The word was
  // hardcoded to the name of the far edge, so every same-day event more than an
  // hour out was mislabelled — and "tomorrow" for something happening in seventy
  // minutes is not a cosmetic wording bug, it is an instruction to stop looking
  // for it today.
  //
  // Both surfaces are asserted every time. The push title and the email subject
  // are built from two different expressions in two different files; fixing one
  // and leaving the other is the failure mode these tests exist to catch.
  // ═════════════════════════════════════════════════════════════════════════

  it('says TODAY for an event later the same day (the reported bug)', async () => {
    // 13:20 PT + 70min = 14:30 PT — past the 1h window, so it takes the
    // day-ahead path, which is exactly how SO-000088 got labelled "tomorrow".
    const stub = stubFor([eventIn(70 / 60)]);
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    // It went down the day-ahead path, not the 1h one — otherwise this test
    // would be proving nothing about the day word at all.
    const updateArgs = stub.chainArgs.get('schedule_events.update') ?? [];
    expect(updateArgs[0]?.[0]).toEqual({ reminded_24h_at: expect.any(String) });

    const push = createNotificationMock.mock.calls[0]![0] as { title: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — today');
    expect(push.title).not.toMatch(/tomorrow/i);

    const s = sendEmailMock.mock.calls[0]![0];
    expect(s.subject).toBe('Reminder: Cycle count — Aisle 4 — today');
    expect(s.html).not.toMatch(/tomorrow/i);
    expect(s.text).not.toMatch(/tomorrow/i);
    // The word reaches the badge and the headline, not just the subject line.
    expect(s.html).toContain('Today');
    expect(s.html).toContain('Today, 2:30');
  });

  it('says TOMORROW for the next calendar day', async () => {
    // 13:20 PT + 20h = 09:20 PT on the 25th.
    const stub = stubFor([eventIn(20)]);
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    const push = createNotificationMock.mock.calls[0]![0] as { title: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — tomorrow');
    expect(sendEmailMock.mock.calls[0]![0].subject).toBe(
      'Reminder: Cycle count — Aisle 4 — tomorrow',
    );
  });

  it('counts CALENDAR days, not elapsed hours', async () => {
    // 23 hours ahead is "tomorrow" from 13:20 (12:20 PT on the 25th) and would
    // be "today" from 00:30. Hours-from-now cannot tell those apart; only the
    // date key in the display zone can. This is also the case a naive
    // `diff < 24h ? 'today' : 'tomorrow'` gets backwards.
    const stub = stubFor([eventIn(23)]);
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));
    const push = createNotificationMock.mock.calls[0]![0] as { title: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — tomorrow');
  });

  it('still says "in 1 hour" on the 1h path, whatever day it falls on', async () => {
    // The 1h notice never carried the bug and must not acquire a day word now.
    const stub = stubFor([eventIn(0.5)]);
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));
    const push = createNotificationMock.mock.calls[0]![0] as { title: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — in 1 hour');
  });

  it('never sends a late 24h notice after the 1h notice (two-horizon guard)', async () => {
    const stub = stubFor([eventIn(20, { reminded_1h_at: '2026-07-19T00:00:00Z' })]);
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 0 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it('skips the send when another run won the dedupe stamp', async () => {
    const stub = stubFor([eventIn(0.5)], {
      'schedule_events.update': { data: null, error: null },
    });
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 0 });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  // The run reads its events first and stamps each one later, after the
  // emails for the events before it. A needed-by change (revise_order_needed_by)
  // or a Schedule edit can move an event, or close it, in between; both clear
  // the stamps so the NEW time is reminded. A stamp written from the stale
  // read would send one reminder naming the old time and then suppress the
  // day-ahead reminder for the new one (isDayAhead needs both stamps null).
  describe('an event moved or closed after the run read it', () => {
    const readStart = () => eventIn(3).starts_at;
    function database(row: { starts_at: string; status: string }) {
      // The update matches a row only when every filter still holds for it.
      return (call: MockCall): QueryResult => {
        const eqs = call.methods
          .map((m, i) => [m, call.args[i]] as const)
          .filter(([m]) => m === 'eq')
          .map(([, a]) => a as [string, unknown]);
        const holds = eqs.every(([col, v]) =>
          col === 'starts_at' ? v === row.starts_at : col === 'status' ? v === row.status : true,
        );
        return holds ? { data: { id: 'ev-1' }, error: null } : { data: null, error: null };
      };
    }

    it('is neither stamped nor reminded this run when it moved (the next run reads it fresh)', async () => {
      const moved = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
      const stub = stubFor([eventIn(3)], {
        'schedule_events.update': database({ starts_at: moved, status: 'scheduled' }),
      });
      adminHolder.client = stub.client;
      const res = await GET(buildRequest('Bearer test-cron-secret'));
      expect(await res.json()).toMatchObject({ ok: true, remindersSent: 0 });
      expect(sendEmailMock).not.toHaveBeenCalled();
      expect(createNotificationMock).not.toHaveBeenCalled();
      // The stamp is guarded on the start and the status it was read with.
      expect(stub.chainArgs.get('schedule_events.update')).toEqual(
        expect.arrayContaining([
          ['starts_at', readStart()],
          ['status', 'scheduled'],
        ]),
      );
    });

    it('is neither stamped nor reminded when it was cancelled or completed', async () => {
      for (const status of ['cancelled', 'completed']) {
        vi.clearAllMocks();
        const stub = stubFor([eventIn(3)], {
          'schedule_events.update': database({ starts_at: readStart(), status }),
        });
        adminHolder.client = stub.client;
        const res = await GET(buildRequest('Bearer test-cron-secret'));
        expect(await res.json(), status).toMatchObject({ ok: true, remindersSent: 0 });
        expect(sendEmailMock, status).not.toHaveBeenCalled();
      }
    });

    it('an event still as it was read is stamped and reminded as before', async () => {
      const stub = stubFor([eventIn(3)], {
        'schedule_events.update': database({ starts_at: readStart(), status: 'scheduled' }),
      });
      adminHolder.client = stub.client;
      const res = await GET(buildRequest('Bearer test-cron-secret'));
      expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });
    });
  });

  it('sends neither push nor email to a disabled recipient, but still reaches an active one on the same event', async () => {
    // The account-disable program (migs 0308-0311) blocks reads via RLS,
    // but this cron runs as service-role and previously ignored
    // disabled_at entirely — a disabled manager kept getting the reminder
    // push AND the reminder email for every upcoming event in the org.
    const stub = stubFor([eventIn(0.5)], {
      'user_profiles.select': {
        data: [
          {
            id: 'user-assignee',
            email: 'assignee@ace.example',
            full_name: 'Theo Marsh',
            disabled_at: null,
          },
          {
            id: 'user-manager',
            email: 'manager@ace.example',
            full_name: 'Sam Taylor',
            disabled_at: '2026-07-30T00:00:00Z',
          },
        ],
        error: null,
      },
    });
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    expect(createNotificationMock).toHaveBeenCalledTimes(1);
    expect(createNotificationMock.mock.calls[0]![0]).toMatchObject({ userId: 'user-assignee' });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock.mock.calls[0]![0].to).toBe('assignee@ace.example');
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ACT-AS GRANTS ARE NOT RECIPIENTS (SP-141)
  //
  // Platform "act as" inserts a REAL organization_members row (role owner,
  // accepted_at stamped, impersonation_expires_at set — see
  // server/services/platform/impersonation.ts). This recipient query matched
  // it exactly, so for the life of the grant every 10-minute run emailed and
  // pushed that org's reminders to the platform admin's personal account.
  // Ten sibling queries (daily-briefing, auto-reorder, recurring-pos, …)
  // already filter it; this one did not.
  // ═════════════════════════════════════════════════════════════════════════
  it('excludes act-as impersonation memberships from the recipient query', async () => {
    const stub = stubFor([eventIn(0.5)]);
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    // Every membership read (the managers', and the assignee's since 0384).
    const chains = stub.chainsAll.get('organization_members.select')!;
    const argsAll = stub.chainArgsAll.get('organization_members.select')!;
    expect(chains.length).toBeGreaterThanOrEqual(1);
    chains.forEach((chain, k) => {
      const i = chain.indexOf('is');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(argsAll[k]![i]).toEqual(['impersonation_expires_at', null]);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE ASSIGNEE IS REMINDED ONLY WHILE A MEMBER OF THE EVENT'S ORG (0384
  // review, A1)
  //
  // assigned_user_id is the order's driver, copied by autoScheduleFromOrder and
  // assignDelivery. A manager or an approver could write ANY user id as an
  // order's driver straight through PostgREST (only assignDelivery checks
  // membership; the table does not), and a driver can leave the org after
  // being named. This cron is the one place that contacts the assignee, and it
  // sent them the event's title and description, and a push, whatever their
  // org. The managers were always read as accepted, non-act-as members of the
  // event's org; the assignee now is too.
  // ═════════════════════════════════════════════════════════════════════════
  describe('the assignee', () => {
    it('is not reminded when they are not a member of the event\'s org (another org\'s user named as the driver)', async () => {
      const stub = stubFor([eventIn(0.5)], {
        'organization_members.select': membersServed(() => [MANAGER]),
      });
      adminHolder.client = stub.client;

      const res = await GET(buildRequest('Bearer test-cron-secret'));
      expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });

      expect(createNotificationMock).toHaveBeenCalledTimes(1);
      expect(createNotificationMock.mock.calls[0]![0]).toMatchObject({ userId: 'user-manager' });
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock.mock.calls[0]![0].to).toBe('manager@ace.example');
      // Their profile is not even read for this event.
      const profileIds = (stub.chainArgsAll.get('user_profiles.select') ?? []).flatMap(
        (args) => (args.find((a) => a[0] === 'id')?.[1] as string[] | undefined) ?? [],
      );
      expect(profileIds).not.toContain('user-assignee');
    });

    it.each([
      ['whose invitation is still pending', { ...ASSIGNEE, accepted_at: null }],
      ['whose membership is an act-as grant', { ...ASSIGNEE, role: 'owner', impersonation_expires_at: '2026-08-25T00:00:00Z' }],
    ])('is not reminded %s', async (_label, assigneeRow) => {
      const stub = stubFor([eventIn(0.5)], {
        'organization_members.select': membersServed(() => [MANAGER, assigneeRow]),
      });
      adminHolder.client = stub.client;

      await GET(buildRequest('Bearer test-cron-secret'));

      expect(createNotificationMock.mock.calls.map((c) => (c[0] as { userId: string }).userId)).toEqual([
        'user-manager',
      ]);
      expect(sendEmailMock.mock.calls.map((c) => c[0].to)).toEqual(['manager@ace.example']);
    });

    it('a member is still reminded, "Assigned to you", after a read of THIS event\'s org, accepted and not act-as', async () => {
      const stub = stubFor([eventIn(0.5)]);
      adminHolder.client = stub.client;

      await GET(buildRequest('Bearer test-cron-secret'));

      const assigneeSend = sendEmailMock.mock.calls.map((c) => c[0]).find((s) => s.to === 'assignee@ace.example');
      expect(assigneeSend?.html).toContain('Assigned to you');
      expect(createNotificationMock.mock.calls.map((c) => (c[0] as { userId: string }).userId).sort()).toEqual([
        'user-assignee',
        'user-manager',
      ]);
      // The assignee's membership read names the event's org and the assignee.
      const chains = stub.chainsAll.get('organization_members.select')!;
      const argsAll = stub.chainArgsAll.get('organization_members.select')!;
      const k = chains.findIndex((chain, n) =>
        chain.some((m, i) => m === 'eq' && argsAll[n]![i]![0] === 'user_id'),
      );
      expect(k).toBeGreaterThanOrEqual(0);
      const calls = chains[k]!.map((m, i) => [m, ...argsAll[k]![i]!]);
      expect(calls).toEqual(
        expect.arrayContaining([
          ['eq', 'organization_id', 'org-1'],
          ['eq', 'user_id', 'user-assignee'],
          ['not', 'accepted_at', 'is', null],
          ['is', 'impersonation_expires_at', null],
        ]),
      );
    });

    it('a failed membership read skips the assignee (fails closed), is reported, and still reaches the managers', async () => {
      const { reportError } = await import('@/lib/error-reporter');
      const managersOnly = membersServed(() => [MANAGER]);
      const stub = stubFor([eventIn(0.5)], {
        'organization_members.select': ((call: MockCall) =>
          call.methods.some((m, i) => m === 'eq' && call.args[i]?.[0] === 'user_id')
            ? { data: null, error: { message: 'fetch failed' } }
            : managersOnly(call)) as never,
      });
      adminHolder.client = stub.client;

      const res = await GET(buildRequest('Bearer test-cron-secret'));

      expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });
      expect(createNotificationMock.mock.calls.map((c) => (c[0] as { userId: string }).userId)).toEqual([
        'user-manager',
      ]);
      expect(sendEmailMock.mock.calls.map((c) => c[0].to)).toEqual(['manager@ace.example']);
      expect(vi.mocked(reportError)).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ tag: 'cron.schedule-reminders.assignee' }),
      );
    });

    it('an assignee who is also a manager is reached once, with no second membership read', async () => {
      const stub = stubFor([eventIn(0.5, { assigned_user_id: 'user-manager' })]);
      adminHolder.client = stub.client;

      await GET(buildRequest('Bearer test-cron-secret'));

      expect(stub.chainsAll.get('organization_members.select')).toHaveLength(1);
      expect(createNotificationMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock.mock.calls[0]![0].html).toContain('Assigned to you');
    });
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE ORG'S TIMEZONE, NOT PACIFIC (SP-035)
  //
  // The day word and the printed time were both built from a hard-coded
  // America/Los_Angeles. organizations.timezone has existed since 0001 and is
  // owner/admin-editable in Settings, so an East-coast org got a reminder that
  // named the wrong DAY as well as the wrong hour: an event at 00:30 ET on the
  // 25th is 21:30 PT on the 24th, i.e. "today, 9:30 PM" for a delivery that is
  // tomorrow at half past midnight.
  // ═════════════════════════════════════════════════════════════════════════
  it('renders the day word and the time in the ORG timezone, not Pacific', async () => {
    const stub = stubFor(
      [eventIn(0, { starts_at: '2026-08-25T04:30:00.000Z' })],
      {
        'organizations.select': {
          data: [{ id: 'org-1', timezone: 'America/New_York' }],
          error: null,
        },
      },
    );
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    // 00:30 ET on the 25th = tomorrow; in PT it is 21:30 on the 24th = today.
    const push = createNotificationMock.mock.calls[0]![0] as { title: string; body: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — tomorrow');
    expect(push.body.startsWith('Tue, Aug 25, 12:30 AM')).toBe(true);

    const s = sendEmailMock.mock.calls[0]![0];
    expect(s.subject).toBe('Reminder: Cycle count — Aisle 4 — tomorrow');
    // The day word and the printed time must come from the SAME zone — that
    // disagreement is how "tomorrow" ends up over a time that reads today.
    expect(s.html).toContain('Tomorrow, 12:30 AM');
    expect(s.html).not.toContain('9:30 PM');
  });

  it('falls back to the documented default zone when the org row is missing', async () => {
    // Read fails closed: no organizations row (RLS denial, deleted org, failed
    // query) must degrade to resolveOrgTimezone's default, never throw.
    const stub = stubFor([eventIn(0, { starts_at: '2026-08-25T04:30:00.000Z' })]);
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });
    const push = createNotificationMock.mock.calls[0]![0] as { title: string };
    expect(push.title).toBe('Reminder: Cycle count — Aisle 4 — today');
  });

  it('respects an explicit email opt-out but keeps push (pref gating unchanged)', async () => {
    const stub = stubFor([eventIn(0.5)], {
      'notification_preferences.select': {
        data: [
          {
            user_id: 'user-assignee',
            email_schedule_reminders: false,
            push_schedule_reminders: true,
          },
        ],
        error: null,
      },
    });
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));
    // Assignee gets push only; manager (no pref row = fail-open) gets both.
    expect(createNotificationMock).toHaveBeenCalledTimes(2);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock.mock.calls[0]![0].to).toBe('manager@ace.example');
  });
});

/**
 * B15: each recipient's email carries their own signed one-click link, for
 * the event's organization and dated with the run's UTC day, in
 * List-Unsubscribe (with List-Unsubscribe-Post), the footer's Unsubscribe and
 * the text part. The signing value is a dull one
 * under a neutral name (src/test/secret-shaped-fixtures.guard.test.ts);
 * without one the email keeps the settings page (the tests above).
 */
describe('GET /api/cron/schedule-reminders — one-click unsubscribe', () => {
  const REMINDERS_SIGNING_VALUE = 'reminders-' + 'v'.repeat(24);
  const ORG_ID = '00000000-0000-4000-8000-00000000c0c0';
  const ASSIGNEE_ID = '00000000-0000-4000-8000-0000000000a1';
  const MANAGER_ID = '00000000-0000-4000-8000-0000000000b2';
  const signable = env as Record<string, string | undefined>;

  beforeEach(() => {
    signable.UNSUBSCRIBE_SECRET = REMINDERS_SIGNING_VALUE;
  });
  afterEach(() => {
    delete signable.UNSUBSCRIBE_SECRET;
  });

  it("gives each recipient their own signed link for the event's organization", async () => {
    const stub = stubFor(
      [eventIn(0.5, { organization_id: ORG_ID, assigned_user_id: ASSIGNEE_ID })],
      {
        'organization_members.select': membersServed(() => [
          { ...MANAGER, user_id: MANAGER_ID },
          { ...ASSIGNEE, user_id: ASSIGNEE_ID },
        ]),
        'user_profiles.select': {
          data: [
            { id: ASSIGNEE_ID, email: 'assignee@example.test', full_name: 'Assignee' },
            { id: MANAGER_ID, email: 'manager@example.test', full_name: 'Manager' },
          ],
          error: null,
        },
      },
    );
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    expect(sendEmailMock).toHaveBeenCalledTimes(2);
    const sends = sendEmailMock.mock.calls.map((c) => c[0]);
    for (const [userId, to] of [
      [ASSIGNEE_ID, 'assignee@example.test'],
      [MANAGER_ID, 'manager@example.test'],
    ] as const) {
      const send = sends.find((s) => s.to === to)!;
      // Dated with the run's UTC day (the clock is frozen at 2026-08-24
      // 20:20 UTC above): the link works for 90 days.
      const link = mintMemberUnsubscribeToken(
        { userId, organizationId: ORG_ID, kind: 'schedule_reminders' },
        new Date('2026-08-24T20:20:00.000Z'),
      );
      expect(link).toContain(`.${ORG_ID}.20260824.`);
      const url = `https://stockpilotusa.com/unsubscribe?m=${link}`;
      expect(send.headers).toEqual({
        'List-Unsubscribe': `<${url}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
      expect(send.html).toContain(`href="${url}"`);
      expect(send.text).toContain(`Unsubscribe: ${url}`);
      // Manage stays the settings page.
      expect(send.html).toContain(
        'href="https://stockpilotusa.com/dashboard/settings/notifications"',
      );
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════
// LONG ID LISTS
//
// A run carries up to 500 events across many orgs, and an event's recipients
// are every owner, admin and manager of its org. Each list went into one
// `.in()`: past ~215 ids the local gateway answers 414 and past ~395
// production fails after ~7 s of retries. The timezone read was reported and
// the two recipient reads were ignored. All three now go 100 ids per request.
// ═════════════════════════════════════════════════════════════════════════
describe('GET /api/cron/schedule-reminders — long id lists', () => {
  const inList = (call: { methods: string[]; args: unknown[][] }, column: string) => {
    const i = call.methods.findIndex((m, k) => m === 'in' && call.args[k]?.[0] === column);
    return (i === -1 ? [] : call.args[i]![1]) as string[];
  };

  it('150 orgs: timezones read in batches of 100, and an org in the second batch gets its zone', async () => {
    const events = Array.from({ length: 150 }, (_, i) =>
      eventIn(0, {
        id: `ev-${i}`,
        organization_id: `org-${i}`,
        starts_at: '2026-08-25T04:30:00.000Z',
      }),
    );
    const orgLists: string[][] = [];
    const stub = stubFor(events, {
      'schedule_events.update': { data: [{ id: 'stamped' }], error: null },
      'organizations.select': ((call: { methods: string[]; args: unknown[][] }) => {
        const ids = inList(call, 'id');
        orgLists.push(ids);
        return {
          data: ids.map((id) => ({
            id,
            timezone: id === 'org-149' ? 'America/New_York' : null,
          })),
          error: null,
        };
      }) as never,
    });
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    expect(orgLists.map((l) => l.length)).toEqual([100, 50]);
    const pushFor = (eventId: string) =>
      createNotificationMock.mock.calls
        .map((c) => c[0] as { title: string; metadata: { scheduleEventId: string } })
        .find((p) => p.metadata.scheduleEventId === eventId)!;
    // 00:30 ET on the 25th is tomorrow; in the default Pacific zone it is today.
    expect(pushFor('ev-149').title).toContain('tomorrow');
    expect(pushFor('ev-0').title).toContain('today');
  });

  it('150 managers: profiles and preferences read in batches of 100, and the last manager is emailed', async () => {
    const managers = Array.from({ length: 150 }, (_, i) => ({ user_id: `mgr-${String(i).padStart(3, '0')}` }));
    const profileLists: string[][] = [];
    const prefLists: string[][] = [];
    const stub = stubFor([eventIn(0.5, { assigned_user_id: null })], {
      'organization_members.select': { data: managers, error: null },
      'user_profiles.select': ((call: { methods: string[]; args: unknown[][] }) => {
        const ids = inList(call, 'id');
        profileLists.push(ids);
        return {
          data: ids.map((id) => ({ id, email: `${id}@ace.example`, full_name: null, disabled_at: null })),
          error: null,
        };
      }) as never,
      'notification_preferences.select': ((call: { methods: string[]; args: unknown[][] }) => {
        prefLists.push(inList(call, 'user_id'));
        return { data: [], error: null };
      }) as never,
    });
    adminHolder.client = stub.client;

    await GET(buildRequest('Bearer test-cron-secret'));

    expect(profileLists.map((l) => l.length)).toEqual([100, 50]);
    expect(prefLists.map((l) => l.length)).toEqual([100, 50]);
    const emailed = sendEmailMock.mock.calls.map((c) => c[0].to);
    expect(emailed).toContain('mgr-149@ace.example');
    expect(emailed).toHaveLength(150);
  });

  it('a failed profile batch still sends the push, skips the email, and is reported', async () => {
    const { reportError } = await import('@/lib/error-reporter');
    const stub = stubFor([eventIn(0.5)], {
      'user_profiles.select': { data: null, error: { message: 'fetch failed' } } as never,
    });
    adminHolder.client = stub.client;

    const res = await GET(buildRequest('Bearer test-cron-secret'));

    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 1 });
    expect(createNotificationMock).toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'cron.schedule-reminders.profiles' }),
    );
  });
});
