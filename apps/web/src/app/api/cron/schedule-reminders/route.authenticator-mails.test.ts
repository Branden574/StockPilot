/**
 * The authenticator change mails ride the schedule reminders job: after its
 * own work, behind its secret check, and nothing they do changes its answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  run: vi.fn(async (_o?: unknown): Promise<unknown> => ({})),
  report: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 'test-cron-secret', NEXT_PUBLIC_APP_URL: 'https://app.example.test' } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/security/authenticator-change-mails', () => ({ runAuthenticatorChangeMails: (o: unknown) => h.run(o) }));
vi.mock('@/server/services/notifications', () => ({ createNotification: vi.fn() }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn(async () => ({ ok: true })) }));
const empty = () => {
  const q: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'gte', 'lte', 'is', 'or', 'order', 'limit', 'in']) q[k] = () => q;
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok);
  return q;
};
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: () => empty() }) }));

import { GET } from './route';

const req = (auth?: string) =>
  new Request('https://test.local/api/cron/schedule-reminders', { headers: auth ? { authorization: auth } : {} });

beforeEach(() => {
  h.run.mockReset().mockResolvedValue({});
  h.report.mockClear();
});

describe('schedule reminders job and the authenticator change mails', () => {
  it('runs them once, after the secret check, with a bounded budget', async () => {
    const res = await GET(req('Bearer test-cron-secret'));
    expect(res.status).toBe(200);
    expect(h.run).toHaveBeenCalledTimes(1);
    const budget = (h.run.mock.calls[0]![0] as { budgetMs: number }).budgetMs;
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(40_000);
  });

  it('does not run them without the secret', async () => {
    const res = await GET(req('Bearer wrong'));
    expect(res.status).toBe(401);
    expect(h.run).not.toHaveBeenCalled();
  });

  it('a failure of theirs never changes the job answer', async () => {
    h.run.mockRejectedValue(new Error('boom'));
    const res = await GET(req('Bearer test-cron-secret'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, remindersSent: 0 });
    expect(h.report).toHaveBeenCalled();
  });
});
