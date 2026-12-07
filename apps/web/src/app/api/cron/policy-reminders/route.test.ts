import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { policyCorrectionNotice, policyNotice } from '@stockpilot/core';

/**
 * The daily policy reminders job (policy sign-off, part 8). The harness
 * answers each claim function from its own queue (an empty queue answers "no
 * rows, no more") and records every claim and every send in one order log.
 */

const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret-for-tests' as string | undefined },
  claims: { org_policy_reminders_claim: [] as unknown[], org_policy_correction_notices_claim: [] as unknown[] },
  order: [] as string[],
  rpc: vi.fn(),
  notify: vi.fn(),
  report: vi.fn(async () => undefined),
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: h.rpc }),
}));
vi.mock('@/server/services/notifications', () => ({
  createNotification: (args: unknown) => h.notify(args),
}));

import { policyCorrectionNoticeFor } from '@/server/services/policies';

import { GET } from './route';

const AUTH = { authorization: 'Bearer cron-secret-for-tests' };
const req = (headers: Record<string, string> = AUTH) =>
  new Request('https://app.example.com/api/cron/policy-reminders', { headers });

const REM = 'org_policy_reminders_claim';
const COR = 'org_policy_correction_notices_claim';

function reminder(n: number, over: Record<string, unknown> = {}) {
  return {
    organization_id: `org-${n}`,
    policy_id: `policy-${n}`,
    title: `Test Policy ${n}`,
    version_id: `version-${n}`,
    version_number: 2,
    user_id: `user-${n}`,
    reminder_number: 1,
    ...over,
  };
}
function correction(n: number, over: Record<string, unknown> = {}) {
  return {
    organization_id: `org-c${n}`,
    policy_id: `policy-c${n}`,
    title: `Corrected Policy ${n}`,
    version_id: `version-c${n}`,
    version_number: 3,
    user_id: `user-c${n}`,
    corrected_at: '2026-02-01T00:00:00Z',
    acknowledged_version_number: 2,
    ...over,
  };
}
const answer = (claimed: unknown[], more = false, busy = false) => ({
  data: { busy, claimed, more, claimed_at: '2026-02-01T19:00:00Z' },
  error: null,
});
const queue = (fn: typeof REM | typeof COR, ...answers: unknown[]) => {
  h.claims[fn].push(...answers);
};
const claimCalls = (fn: string) => h.rpc.mock.calls.filter((c) => c[0] === fn).length;
const sent = () => h.notify.mock.calls.map((c) => c[0] as Record<string, unknown>);

beforeEach(() => {
  h.env.CRON_SECRET = 'cron-secret-for-tests';
  h.claims[REM] = [];
  h.claims[COR] = [];
  h.order.length = 0;
  h.rpc.mockReset();
  h.notify.mockReset();
  h.report.mockClear();
  h.rpc.mockImplementation(async (fn: typeof REM | typeof COR) => {
    h.order.push(`claim:${fn}`);
    return h.claims[fn].length > 0 ? h.claims[fn].shift() : answer([]);
  });
  h.notify.mockImplementation(async (args: { userId: string }) => {
    h.order.push(`send:${args.userId}`);
    return 'notification-id';
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('policy reminders cron: the secret', () => {
  it('answers 401 and claims nothing when CRON_SECRET is unset', async () => {
    h.env.CRON_SECRET = undefined;
    const res = await GET(req());
    expect(res.status).toBe(401);
    // Fail closed: with no secret set, no header can match, not even the
    // words an unset secret would make in a template.
    for (const authorization of ['Bearer undefined', 'Bearer ', 'Bearer null']) {
      expect((await GET(req({ authorization }))).status).toBe(401);
    }
    h.env.CRON_SECRET = '';
    expect((await GET(req({ authorization: 'Bearer ' }))).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('answers 401 and claims nothing for a wrong bearer', async () => {
    const res = await GET(req({ authorization: 'Bearer wrong-secret-value-123' }));
    expect(res.status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('answers 401 with no authorization header or a bare secret', async () => {
    expect((await GET(req({}))).status).toBe(401);
    expect((await GET(req({ authorization: 'cron-secret-for-tests' }))).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('policy reminders cron: reminders', () => {
  it('claims BEFORE any send, with the claim limit', async () => {
    queue(REM, answer([reminder(1), reminder(2)]));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(h.order[0]).toBe(`claim:${REM}`);
    const firstSend = h.order.findIndex((e) => e.startsWith('send:'));
    expect(firstSend).toBeGreaterThan(0);
    expect(h.order.slice(0, firstSend)).toEqual([`claim:${REM}`]);
    expect(h.rpc).toHaveBeenCalledWith(REM, { p_limit: 200 });
  });

  it('sends exactly one policy.reminder per claimed row, to that member, with the policy link', async () => {
    queue(REM, answer([reminder(1), reminder(2)]));
    const res = await GET(req());
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.reminders).toMatchObject({ claimed: 2, sent: 2, notSent: 0, stoppedBy: 'done' });
    const calls = sent();
    expect(calls).toHaveLength(2);
    for (const n of [1, 2]) {
      const c = calls.find((x) => x.userId === `user-${n}`)!;
      expect(c).toMatchObject({
        organizationId: `org-${n}`,
        userId: `user-${n}`,
        type: 'policy.reminder',
        link: `/dashboard/policies/policy-${n}`,
      });
      const words = policyNotice(`Test Policy ${n}`, 'reminder');
      expect(c.title).toBe(words.title);
      expect(c.body).toBe(words.body);
      expect(c.metadata).toMatchObject({ policy_id: `policy-${n}`, version_id: `version-${n}`, reminder_number: 1 });
    }
  });

  it('counts a send that throws or answers null as notSent and still sends the others', async () => {
    queue(REM, answer([reminder(1), reminder(2), reminder(3)]));
    h.notify.mockImplementation(async (args: { userId: string }) => {
      h.order.push(`send:${args.userId}`);
      if (args.userId === 'user-1') throw new Error('push provider down');
      if (args.userId === 'user-2') return null;
      return 'notification-id';
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.reminders).toMatchObject({ claimed: 3, sent: 1, notSent: 2 });
    expect(h.notify).toHaveBeenCalledTimes(3);
    expect(h.report).toHaveBeenCalled();
  });

  it('never claims or sends a failed row again in the run', async () => {
    queue(REM, answer([reminder(1)], true), answer([reminder(2)], false));
    h.notify.mockImplementation(async (args: { userId: string }) => {
      if (args.userId === 'user-1') throw new Error('push provider down');
      return 'notification-id';
    });
    await GET(req());
    const byUser = (u: string) => sent().filter((c) => c.userId === u).length;
    expect(byUser('user-1')).toBe(1);
    expect(byUser('user-2')).toBe(1);
    expect(h.notify).toHaveBeenCalledTimes(2);
  });

  it('counts a claimed entry that is not a usable row as notSent without sending', async () => {
    queue(REM, answer([reminder(1), { organization_id: 'org-x' }, null, 'junk']));
    const res = await GET(req());
    const body = await res.json();
    expect(body.reminders).toMatchObject({ claimed: 4, sent: 1, notSent: 3 });
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it('stops claiming reminders on busy: true and answers 200', async () => {
    queue(REM, answer([], false, true));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.reminders.stoppedBy).toBe('busy');
    expect(claimCalls(REM)).toBe(1);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('says partial: true when the run stopped early, partial: false when it finished', async () => {
    queue(REM, answer([reminder(1)]));
    const done = await (await GET(req())).json();
    expect(done.partial).toBe(false);
    for (let i = 0; i < 30; i++) queue(REM, answer([reminder(i + 1)], true));
    const early = await (await GET(req())).json();
    expect(early.reminders.stoppedBy).toBe('claims');
    expect(early.partial).toBe(true);
  });

  it('busy on reminders does not stop the correction notices', async () => {
    queue(REM, answer([], false, true));
    queue(COR, answer([correction(1)]));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(claimCalls(COR)).toBe(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it('claims again while more is true, and stops when it is false', async () => {
    queue(REM, answer([reminder(1)], true), answer([reminder(2)], true), answer([reminder(3)], false));
    const res = await GET(req());
    const body = await res.json();
    expect(claimCalls(REM)).toBe(3);
    expect(body.reminders).toMatchObject({ claimed: 3, sent: 3, stoppedBy: 'done' });
    expect(h.order.filter((e) => e.startsWith('send:'))).toEqual(['send:user-1', 'send:user-2', 'send:user-3']);
    // Each batch is sent before the next claim.
    expect(h.order.indexOf('send:user-1')).toBeLessThan(h.order.lastIndexOf(`claim:${REM}`));
  });

  it('bounds the claims at 25 of each kind when more stays true', async () => {
    for (let i = 0; i < 40; i++) queue(REM, answer([], true));
    for (let i = 0; i < 40; i++) queue(COR, answer([], true));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(claimCalls(REM)).toBe(25);
    expect(claimCalls(COR)).toBe(25);
    expect(body.reminders.stoppedBy).toBe('claims');
    expect(body.corrections.stoppedBy).toBe('claims');
    expect(h.report).toHaveBeenCalled();
  });

  it('answers 500 on a reminders claim error but still runs the correction claim and sends', async () => {
    queue(REM, { data: null, error: { code: '42883' } });
    queue(COR, answer([correction(1)]));
    const res = await GET(req());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.reminders.stoppedBy).toBe('claim_failed');
    expect(body.corrections).toMatchObject({ sent: 1, stoppedBy: 'done' });
    expect(claimCalls(COR)).toBe(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalled();
  });

  it('treats a claim that throws, or an answer without a claimed list, as a claim error', async () => {
    h.rpc.mockImplementationOnce(async () => {
      throw new Error('network down');
    });
    queue(COR, { data: { busy: false, more: false }, error: null });
    const res = await GET(req());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.reminders.stoppedBy).toBe('claim_failed');
    expect(body.corrections.stoppedBy).toBe('claim_failed');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('answers 500 on a correction claim error after the reminders were sent', async () => {
    queue(REM, answer([reminder(1)]));
    queue(COR, { data: null, error: { code: 'XX000' } });
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });
});

describe('policy reminders cron: the deadline', () => {
  it('claims nothing new past the deadline, and sends the first batch in full', async () => {
    const real = Date.now();
    let now = real;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    h.rpc.mockImplementation(async (fn: typeof REM | typeof COR) => {
      h.order.push(`claim:${fn}`);
      // The first claim returns, then the clock is past the 240 s deadline.
      now = real + 300_000;
      return h.claims[fn].length > 0 ? h.claims[fn].shift() : answer([]);
    });
    queue(REM, answer([reminder(1), reminder(2), reminder(3)], true));
    queue(REM, answer([reminder(9)], true));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(claimCalls(REM)).toBe(1);
    expect(claimCalls(COR)).toBe(0);
    expect(body.reminders).toMatchObject({ claimed: 3, sent: 3, notSent: 0, stoppedBy: 'deadline' });
    expect(body.corrections).toMatchObject({ claimed: 0, stoppedBy: 'deadline' });
    expect(sent().map((c) => c.userId)).toEqual(['user-1', 'user-2', 'user-3']);
    expect(h.report).toHaveBeenCalled();
  });
});

describe('policy reminders cron: correction notices', () => {
  it('sends one policy.corrected per claimed row with core words, never a reminder', async () => {
    queue(COR, answer([correction(1), correction(2)]));
    const res = await GET(req());
    const body = await res.json();
    expect(body.corrections).toMatchObject({ claimed: 2, sent: 2, notSent: 0, stoppedBy: 'done' });
    const calls = sent();
    expect(calls).toHaveLength(2);
    for (const n of [1, 2]) {
      const c = calls.find((x) => x.userId === `user-c${n}`)!;
      const expected = policyCorrectionNoticeFor(`policy-c${n}`, `Corrected Policy ${n}`);
      const core = policyCorrectionNotice(`Corrected Policy ${n}`);
      expect(c).toMatchObject({
        organizationId: `org-c${n}`,
        userId: `user-c${n}`,
        type: 'policy.corrected',
        link: `/dashboard/policies/policy-c${n}`,
        title: expected.title,
        body: expected.body,
      });
      expect(c.title).toBe(core.title);
      expect(c.body).toBe(core.body);
      expect(c.type).not.toBe('policy.reminder');
      expect(String(c.title)).not.toContain('Reminder');
      expect(c.metadata).toMatchObject({
        policy_id: `policy-c${n}`,
        corrected_at: '2026-02-01T00:00:00Z',
        acknowledged_version_number: 2,
      });
    }
  });

  it('runs the correction claim after the reminders are sent', async () => {
    queue(REM, answer([reminder(1)]));
    queue(COR, answer([correction(1)]));
    await GET(req());
    expect(h.order).toEqual([
      `claim:${REM}`,
      'send:user-1',
      `claim:${COR}`,
      'send:user-c1',
    ]);
  });

  it('a send that fails is counted notSent and the other notices still go', async () => {
    queue(COR, answer([correction(1), correction(2)]));
    h.notify.mockImplementation(async (args: { userId: string }) => {
      if (args.userId === 'user-c1') throw new Error('boom');
      return 'notification-id';
    });
    const body = await (await GET(req())).json();
    expect(body.corrections).toMatchObject({ claimed: 2, sent: 1, notSent: 1 });
    expect(h.notify).toHaveBeenCalledTimes(2);
  });

  it('two runs at once (the second claim answers busy) send each row once', async () => {
    // The database hands a row to the first claimer only; the second sees busy.
    let held = false;
    h.rpc.mockImplementation(async (fn: typeof REM | typeof COR) => {
      h.order.push(`claim:${fn}`);
      if (held) return answer([], false, true);
      held = true;
      await Promise.resolve();
      return fn === REM ? answer([reminder(1)]) : answer([correction(1)]);
    });
    const [a, b] = await Promise.all([GET(req()), GET(req())]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const users = sent().map((c) => c.userId);
    expect(users.filter((u) => u === 'user-1')).toHaveLength(1);
    expect(users.filter((u) => u === 'user-c1')).toHaveLength(0);
    const bodies = [await a.json(), await b.json()];
    expect(bodies.some((x) => x.reminders.stoppedBy === 'busy')).toBe(true);
  });
});
