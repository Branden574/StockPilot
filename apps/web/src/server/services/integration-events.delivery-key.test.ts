/**
 * A caller that must queue one event for one cause exactly once (the hourly
 * check that alerts on a sign-in policy change the app did not make) passes a
 * key. The delivery ids are then made from the key and the endpoint, not drawn
 * at random, and are inserted with ON CONFLICT (id) DO NOTHING (as always), so
 * a second dispatch for the same key queues nothing new.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));

import { makeSupabaseStub } from '@/test/supabase-mock';

import { deliveryIdFor, dispatchEvent, isKeyedDeliveryId } from './integration-events';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ENDPOINTS = [
  { id: 'ep-1', organization_id: 'org-1', type: 'webhook', url: 'https://hooks.example.com/a', secret: null },
  { id: 'ep-2', organization_id: 'org-1', type: 'webhook', url: 'https://hooks.example.com/b', secret: null },
];

async function dispatchOnce(key?: string) {
  const stub = makeSupabaseStub({
    'integration_endpoints.select': { data: ENDPOINTS, error: null },
    'integration_deliveries.insert': { data: [], error: null },
  });
  adminHolder.client = stub.client;
  await dispatchEvent('org-1', 'security.mfa_policy_changed', { from: 'all_required', to: 'optional' }, key ? { deliveryKey: key } : undefined);
  const rows = stub.chainArgsAll.get('integration_deliveries.insert')?.[0]?.[0]?.[0] as Array<{ id: string; endpoint_id: string }>;
  return rows;
}

beforeEach(() => vi.clearAllMocks());

describe('dispatchEvent with a delivery key', () => {
  it('makes the same delivery ids every time for the same key and endpoint', async () => {
    const a = await dispatchOnce('key-1');
    const b = await dispatchOnce('key-1');
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
    expect(a[0]!.id).toBe(deliveryIdFor('key-1', 'ep-1'));
    expect(a[0]!.id).toMatch(V8);
    expect(isKeyedDeliveryId(a[0]!.id)).toBe(true);
    expect(new Set(a.map((r) => r.id)).size).toBe(2);
  });

  it('makes different ids for a different key', async () => {
    const a = await dispatchOnce('key-1');
    const c = await dispatchOnce('key-2');
    expect(a[0]!.id).not.toBe(c[0]!.id);
  });

  it('without a key the ids are still drawn at random', async () => {
    const a = await dispatchOnce();
    const b = await dispatchOnce();
    expect(a[0]!.id).not.toBe(b[0]!.id);
    expect(a[0]!.id).toMatch(V4);
    expect(isKeyedDeliveryId(a[0]!.id)).toBe(false);
  });
});
