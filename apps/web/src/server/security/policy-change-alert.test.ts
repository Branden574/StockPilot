/**
 * Any change of an organization's sign-in policy is recorded by the database
 * (0467); one made outside the app's own action has no app alert. The hourly
 * audit check sends the same security.mfa_policy_changed event for such a lowering, once, and never
 * for a change the app already sent the event for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  dispatch: vi.fn(async (..._args: unknown[]) => {}),
  reportError: vi.fn(async () => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/server/services/integration-events', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/integration-events')>(
    '@/server/services/integration-events',
  );
  return { ...actual, dispatchEvent: h.dispatch };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { makeSupabaseStub, type QueryResult } from '@/test/supabase-mock';

import { deliveryIdFor, isKeyedDeliveryId } from '@/server/services/integration-events';

import { alertOnPolicyLoweredOutsideTheApp } from './policy-change-alert';

const NOW = new Date('2030-01-01T12:00:00Z');
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();

function auditRow(id: string, org: string, minutesAgo: number, before: string, after: string) {
  return {
    id,
    organization_id: org,
    user_id: 'user-1',
    created_at: at(minutesAgo),
    metadata: { source: 'database', made_as: 'authenticated', before: { mfa_policy: before }, after: { mfa_policy: after } },
  };
}
function delivery(id: string, org: string, endpoint: string, minutesAgo: number, from: string, to: string) {
  return { id, organization_id: org, endpoint_id: endpoint, created_at: at(minutesAgo), payload: { from, to } };
}

function run(audit: QueryResult, deliveries: QueryResult = { data: [], error: null }) {
  const stub = makeSupabaseStub({
    'audit_logs.select': audit,
    'integration_deliveries.select': deliveries,
  });
  return alertOnPolicyLoweredOutsideTheApp(stub.client, NOW).then((r) => ({ r, stub }));
}

beforeEach(() => vi.clearAllMocks());

describe('alertOnPolicyLoweredOutsideTheApp', () => {
  it('sends the alert once for a lowering the app sent nothing for', async () => {
    const { r } = await run({ data: [auditRow('row-1', 'org-1', 30, 'all_required', 'optional')], error: null });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch).toHaveBeenCalledWith(
      'org-1',
      'security.mfa_policy_changed',
      { from: 'all_required', to: 'optional' },
      { deliveryKey: 'mfa-policy-change:row-1' },
    );
    expect(r).toEqual({ scanned: 1, alerted: 1 });
  });

  it('sends nothing for a change the app already sent the event for (any of its endpoints)', async () => {
    await run(
      { data: [auditRow('row-1', 'org-1', 30, 'all_required', 'optional')], error: null },
      {
        data: [
          delivery('d-1', 'org-1', 'ep-1', 29.9, 'all_required', 'optional'),
          delivery('d-2', 'org-1', 'ep-2', 29.9, 'all_required', 'optional'),
        ],
        error: null,
      },
    );
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('sends nothing for a tightening or a change of another kind', async () => {
    await run({
      data: [
        auditRow('row-1', 'org-1', 30, 'optional', 'all_required'),
        auditRow('row-2', 'org-1', 40, 'admins_required', 'admins_required'),
        { ...auditRow('row-3', 'org-1', 50, 'all_required', 'optional'), metadata: { source: 'app' } },
      ],
      error: null,
    });
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('does not take another organization or another direction as the app\'s alert', async () => {
    await run(
      { data: [auditRow('row-1', 'org-1', 30, 'all_required', 'optional')], error: null },
      {
        data: [
          delivery('d-1', 'org-2', 'ep-1', 29.9, 'all_required', 'optional'),
          delivery('d-2', 'org-1', 'ep-1', 29.9, 'all_required', 'admins_required'),
          delivery('d-3', 'org-1', 'ep-1', 5, 'all_required', 'optional'),
        ],
        error: null,
      },
    );
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });

  it('counts one app alert for one change: two identical changes, one app alert, one alert sent', async () => {
    await run(
      {
        data: [
          auditRow('row-1', 'org-1', 60, 'all_required', 'optional'),
          auditRow('row-2', 'org-1', 40, 'all_required', 'optional'),
        ],
        error: null,
      },
      {
        data: [
          delivery('d-1', 'org-1', 'ep-1', 59.9, 'all_required', 'optional'),
          delivery('d-2', 'org-1', 'ep-2', 59.9, 'all_required', 'optional'),
        ],
        error: null,
      },
    );
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch.mock.calls[0]).toEqual([
      'org-1',
      'security.mfa_policy_changed',
      { from: 'all_required', to: 'optional' },
      { deliveryKey: 'mfa-policy-change:row-2' },
    ]);
  });

  it('does not take its own earlier alert (a keyed delivery) as the app\'s', async () => {
    const own = deliveryIdFor('mfa-policy-change:row-1', 'ep-1');
    await run(
      {
        data: [
          auditRow('row-1', 'org-1', 120, 'all_required', 'optional'),
          auditRow('row-2', 'org-1', 112, 'all_required', 'optional'),
        ],
        error: null,
      },
      { data: [delivery(own, 'org-1', 'ep-1', 104, 'all_required', 'optional')], error: null },
    );
    // Both rows are still sent (the keyed ids make the repeat of row-1 a no-op in the outbox).
    expect(h.dispatch.mock.calls.map((c) => (c[3] as { deliveryKey: string }).deliveryKey)).toEqual([
      'mfa-policy-change:row-1',
      'mfa-policy-change:row-2',
    ]);
  });

  it('does not take the keyed alert of a row that has aged out of the scan as the app\'s', async () => {
    const aged = deliveryIdFor('mfa-policy-change:row-0', 'ep-1');
    expect(isKeyedDeliveryId(aged)).toBe(true);
    await run(
      { data: [auditRow('row-2', 'org-1', 30, 'all_required', 'optional')], error: null },
      { data: [delivery(aged, 'org-1', 'ep-1', 29, 'all_required', 'optional')], error: null },
    );
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });

  describe('the platform feed', () => {
    const reports = () =>
      h.reportError.mock.calls.filter(
        (c) => (c as unknown as [unknown, { tag: string }])[1]?.tag === 'cron.audit-anomaly',
      ) as unknown as Array<[Error, { level: string; extra: Record<string, unknown> }]>;

    it('a lowering not recorded as second-step is reported, also when the organization has no endpoint', async () => {
      const row = auditRow('row-1', 'org-1', 30, 'all_required', 'optional');
      (row.metadata as Record<string, unknown>).aal = 'aal1';
      await run({ data: [row], error: null });
      expect(h.dispatch).toHaveBeenCalledTimes(1);
      expect(reports()).toHaveLength(1);
      const [err, ctx] = reports()[0]!;
      expect(err.message).toBe('Security anomaly: sign-in policy lowered with no app event');
      expect(ctx.level).toBe('warning');
      expect(ctx.extra).toEqual({
        kind: 'mfa_policy_lowered_no_app_event',
        organizationId: 'org-1',
        from: 'all_required',
        to: 'optional',
        madeAs: 'authenticated',
        aal: 'aal1',
        auditRowId: 'row-1',
      });
    });

    it('a lowering recorded as second-step is not reported to the platform, its event still goes', async () => {
      const row = auditRow('row-1', 'org-1', 30, 'all_required', 'optional');
      (row.metadata as Record<string, unknown>).aal = 'aal2';
      await run({ data: [row], error: null });
      expect(h.dispatch).toHaveBeenCalledTimes(1);
      expect(reports()).toHaveLength(0);
    });

    it('a lowering recorded with no account is reported', async () => {
      const row = auditRow('row-1', 'org-1', 30, 'all_required', 'optional');
      Object.assign(row.metadata, { made_as: 'service_role', aal: null });
      await run({ data: [row], error: null });
      expect(h.dispatch).toHaveBeenCalledTimes(1);
      expect(reports()).toHaveLength(1);
    });

    it('a row with no made_as is reported', async () => {
      const row = auditRow('row-1', 'org-1', 30, 'all_required', 'optional');
      delete (row.metadata as Record<string, unknown>).made_as;
      await run({ data: [row], error: null });
      expect(h.dispatch).toHaveBeenCalledTimes(1);
      expect(reports()).toHaveLength(1);
    });

    it('does not report a row the app\'s event matches', async () => {
      await run(
        { data: [auditRow('row-1', 'org-1', 30, 'all_required', 'optional')], error: null },
        { data: [delivery('d-1', 'org-1', 'ep-1', 29.9, 'all_required', 'optional')], error: null },
      );
      expect(reports()).toHaveLength(0);
    });

    it('does not report a tightening', async () => {
      await run({ data: [auditRow('row-1', 'org-1', 30, 'optional', 'all_required')], error: null });
      expect(reports()).toHaveLength(0);
    });

    it('does not report again on the second sight of a row (older than 80 minutes) but still sends the keyed alert', async () => {
      await run({ data: [auditRow('row-1', 'org-1', 100, 'all_required', 'optional')], error: null });
      expect(reports()).toHaveLength(0);
      expect(h.dispatch).toHaveBeenCalledTimes(1);
    });
  });

  it('reads the deliveries of more than 100 organizations in two batches, each still gets its alert', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => auditRow(`row-${i}`, `org-${i}`, 30, 'all_required', 'optional'));
    const { stub } = await run({ data: rows, error: null });
    const reads = stub.chainArgsAll.get('integration_deliveries.select') ?? [];
    expect(reads).toHaveLength(2);
    expect(h.dispatch).toHaveBeenCalledTimes(150);
  });

  it('reads only database-recorded policy rows between 135 and 15 minutes old', async () => {
    const { stub } = await run({ data: [], error: null });
    const args = stub.chainArgsAll.get('audit_logs.select')?.[0] ?? [];
    const flat = JSON.stringify(args);
    expect(flat).toContain('organization.mfa_policy.changed');
    expect(flat).toContain('metadata->>source');
    expect(flat).toContain(at(135));
    expect(flat).toContain(at(15));
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('never throws: a failed read is reported and nothing is sent', async () => {
    const { r } = await run({ data: null, error: { message: 'boom' } });
    expect(r).toEqual({ scanned: 0, alerted: 0 });
    expect(h.reportError).toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('never throws: a failed read of the deliveries sends nothing (no way to tell)', async () => {
    const { r } = await run(
      { data: [auditRow('row-1', 'org-1', 30, 'all_required', 'optional')], error: null },
      { data: null, error: { message: 'boom' } },
    );
    expect(r.alerted).toBe(0);
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(h.reportError).toHaveBeenCalled();
  });
});
