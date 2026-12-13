import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/connectors/secret-store', () => ({
  deleteConnectionSecret: vi.fn(async () => undefined),
  putConnectionSecret: vi.fn(async () => 'vault-secret-id-1'),
}));
vi.mock('@/server/connectors/easypost/client', () => ({
  EasyPostApiError: class EasyPostApiError extends Error {},
  EasyPostClient: class EasyPostClient {
    validateKey() {
      return Promise.resolve();
    }
  },
}));
vi.mock('@/server/connectors/zendesk/client', () => ({
  ZendeskApiError: class ZendeskApiError extends Error {},
  ZendeskClient: class ZendeskClient {
    validateToken() {
      return Promise.resolve();
    }
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => ({ _admin: true })),
}));

import { audit } from '@/server/services/audit';
import { ConnectionsService } from './connections';
import { INTEGRATION_WRITE_REFUSED } from './integration-events';

import type { ModuleId } from '@stockpilot/core';

const BOTH = ['integrations', 'shipping'] as ModuleId[];
const CHANGED = 'This export changed while you pressed Replay. Try Replay again.';

/**
 * A replay that changed no row, with the second look at that row answering
 * what it answers. The service tells an owner or an admin that the export
 * changed (the row rule asks the same keys as the service's gate, so such a
 * caller is not refused by it) and a member below admin that the change was
 * not saved. Nothing is written or audited either way.
 */
const replayAs = (
  role: 'owner' | 'admin' | 'manager' | 'staff',
  permissions: string[],
  seen: { data: unknown; error: { message: string } | null },
) => {
  const stub = makeSupabaseStub({
    'connection_sync_log.update': { data: [], error: null },
    'connection_sync_log.select': seen,
  });
  const ctx = makeServiceContext(stub.client, {
    role,
    permissions: new Set(permissions),
    enabledModules: new Set<ModuleId>(BOTH),
  });
  return new ConnectionsService(ctx).replaySync('sync-1');
};

describe('ConnectionsService.replaySync: the answer for a replay that changed nothing', () => {
  beforeEach(() => {
    vi.mocked(audit).mockClear();
  });

  it.each([
    ['an owner', 'owner', ['integrations:manage', 'shipping:manage'], 'error'],
    ['an admin', 'admin', ['integrations:manage', 'shipping:manage'], 'dead'],
    ['an admin holding only Manage shipping', 'admin', ['shipping:manage'], 'error'],
  ] as const)('tells %s the export changed while they pressed', async (_label, role, keys, status) => {
    await expect(
      replayAs(role, [...keys], { data: [{ id: 'sync-1', status }], error: null }),
    ).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ['a manager', 'manager'],
    ['a staff member', 'staff'],
  ] as const)('tells %s below admin the change was not saved', async (_label, role) => {
    await expect(
      replayAs(role, ['shipping:manage'], { data: [{ id: 'sync-1', status: 'dead' }], error: null }),
    ).rejects.toMatchObject({ code: 'forbidden', message: INTEGRATION_WRITE_REFUSED });
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ['a sync that has since succeeded', { data: [{ id: 'sync-1', status: 'success' }], error: null }],
    ['a sync already pending', { data: [{ id: 'sync-1', status: 'pending' }], error: null }],
    ['a row not visible', { data: [], error: null }],
    ['a second look that fails', { data: null, error: { message: 'timeout' } }],
  ])('an admin is told "not found" for %s', async (_label, seen) => {
    await expect(replayAs('admin', ['integrations:manage'], seen)).rejects.toMatchObject({
      code: 'not_found',
      message: 'No replayable failed sync was found for that id.',
    });
    expect(audit).not.toHaveBeenCalled();
  });
});
