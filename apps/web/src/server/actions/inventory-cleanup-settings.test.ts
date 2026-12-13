import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

// Session state per test, as the auto-archive action's test does it.
const sessionState = {
  role: 'owner' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  /** Permissions granted on top of the role's defaults (matrix overrides). */
  granted: [] as string[],
};

const readSpy = vi.fn();
const updateSpy = vi.fn();

function makeClient() {
  return {
    from: vi.fn((table: string) => {
      if (table !== 'organization_modules') throw new Error(`unexpected table ${table}`);
      return {
        select: () => {
          readSpy();
          return {
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: { settings: {} }, error: null }) }),
            }),
          };
        },
        update: (payload: unknown) => {
          updateSpy(payload);
          return {
            eq: () => ({
              eq: () => ({
                select: () => ({
                  maybeSingle: async () => ({ data: { organization_id: 'org-1' }, error: null }),
                }),
              }),
            }),
          };
        },
      };
    }),
  };
}

vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));

vi.mock('@/server/services/context', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/context')>(
    '@/server/services/context',
  );
  const { ROLE_PERMISSIONS } = await vi.importActual<typeof import('@stockpilot/core')>(
    '@stockpilot/core',
  );
  return {
    ...actual,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'user-1',
      role: sessionState.role,
      permissions: new Set([...ROLE_PERMISSIONS[sessionState.role], ...sessionState.granted]),
      supabase: makeClient(),
      mfaRequired: false,
      mfaSatisfied: true,
      enabledModules: new Set(['inventory']),
    })),
  };
});

import { audit } from '@/server/services/audit';

import { ADMIN_ONLY_SETTING_COPY } from '@stockpilot/core';

import { setAutoDeleteArchivedSettingsAction } from './inventory-cleanup-settings';

const VALID = { enabled: true, days: 90 };

describe('setAutoDeleteArchivedSettingsAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionState.role = 'owner';
    sessionState.granted = [];
  });

  it('refuses a manager granted items:delete with the admin-only sentence, before any read or write', async () => {
    sessionState.role = 'manager';
    sessionState.granted = ['items:delete'];
    const r = await setAutoDeleteArchivedSettingsAction(VALID);
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: ADMIN_ONLY_SETTING_COPY },
    });
    expect(readSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses a manager without items:delete with the permission sentence', async () => {
    sessionState.role = 'manager';
    const r = await setAutoDeleteArchivedSettingsAction(VALID);
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'You do not have permission to configure item deletion.' },
    });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('allows an admin who holds items:delete', async () => {
    sessionState.role = 'admin';
    const r = await setAutoDeleteArchivedSettingsAction(VALID);
    expect(r.ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });
});
