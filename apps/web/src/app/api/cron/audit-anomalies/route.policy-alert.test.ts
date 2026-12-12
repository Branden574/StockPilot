import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The hourly run also sends the sign-in policy alert for a lowering made outside the app. */
const h = vi.hoisted(() => ({ alert: vi.fn(async () => ({ scanned: 0, alerted: 0 })), secret: 'route-test-value' }));

vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: h.secret } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/security/passkey-detector', () => ({ runPasskeyDetector: async () => {} }));
vi.mock('@/server/security/policy-change-alert', () => ({ alertOnPolicyLoweredOutsideTheApp: h.alert }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'gte', 'order']) chain[m] = () => chain;
      chain.range = async () => ({ data: [], error: null });
      return chain;
    },
  }),
}));

import { GET } from './route';

beforeEach(() => vi.clearAllMocks());

describe('GET /api/cron/audit-anomalies: policy lowered outside the app', () => {
  it('runs the check after the secret is accepted, and not before', async () => {
    const refused = await GET(new Request('https://app.example.com/x'));
    expect(refused.status).toBe(401);
    expect(h.alert).not.toHaveBeenCalled();
    const ok = await GET(new Request('https://app.example.com/x', { headers: { authorization: `Bearer ${h.secret}` } }));
    expect(ok.status).toBe(200);
    expect(h.alert).toHaveBeenCalledTimes(1);
  });
});
