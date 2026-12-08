import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

// Mutable session state so per-test role / AAL / module-enabled overrides
// work (mirrors auto-archive-settings.test.ts / recurring-pos.test.ts).
const sessionState = {
  role: 'owner' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  mfaRequired: false,
  mfaSatisfied: true,
  portalEnabled: true,
};

// The organization's b2b_portal row as the service's read-then-merge-then-
// write sees it (`row: null` = the organization has no such row), and the
// billing columns the plan check reads (`org: null` = the read gave nothing).
const dbState: {
  existingSettings: Record<string, unknown>;
  row: { enabled: boolean } | null;
  org: Record<string, unknown> | null;
  updateResult: { data: unknown; error: { message: string } | null } | null;
} = { existingSettings: {}, row: { enabled: true }, org: { plan: 'business' }, updateResult: null };
// The old write. Nothing sends it any more: every test that expects no write
// also expects this one stayed unused.
const upsertSpy = vi.fn();
// The write the service sends now: (values, filters, returned columns).
const updateSpy = vi.fn();
const insertSpy = vi.fn();
const fromSpy = vi.fn();

function expectNoWrite() {
  expect(upsertSpy).not.toHaveBeenCalled();
  expect(updateSpy).not.toHaveBeenCalled();
  expect(insertSpy).not.toHaveBeenCalled();
}

function makeClient() {
  return {
    from: vi.fn((table: string) => {
      fromSpy(table);
      if (table === 'organizations') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: dbState.org, error: null }) }),
          }),
        };
      }
      if (table !== 'organization_modules') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: dbState.row
                  ? { settings: dbState.existingSettings, enabled: dbState.row.enabled }
                  : null,
                error: null,
              }),
            }),
          }),
        }),
        upsert: (payload: unknown, options: unknown) => {
          upsertSpy(payload, options);
          return Promise.resolve({ data: null, error: null });
        },
        insert: (payload: unknown) => {
          insertSpy(payload);
          return Promise.resolve({ data: null, error: null });
        },
        update: (values: unknown) => {
          const filters: Record<string, unknown> = {};
          const chain = {
            eq: (column: string, value: unknown) => {
              filters[column] = value;
              return chain;
            },
            select: (columns: string) => ({
              maybeSingle: async () => {
                updateSpy(values, { ...filters }, columns);
                if (dbState.updateResult) return dbState.updateResult;
                // As the table answers: a row is changed, and returned, only
                // where one matches every filter.
                const matches =
                  dbState.row !== null &&
                  (!('enabled' in filters) || filters.enabled === dbState.row.enabled);
                return { data: matches ? { module_id: 'b2b_portal' } : null, error: null };
              },
            }),
          };
          return chain;
        },
      };
    }),
  };
}

// permissionSpy wraps the REAL assertPermission by default (set inside the
// vi.mock factory below, once `actual` is available) so every test exercises
// real gating unless it explicitly overrides the implementation for one call.
// vi.hoisted: the vi.mock() factory below is itself hoisted above normal
// top-level `const`s, so a plain `const permissionSpy = vi.fn()` referenced
// directly in the factory body would hit the TDZ.
const { permissionSpy, auditSpy } = vi.hoisted(() => ({
  permissionSpy: vi.fn(),
  auditSpy: vi.fn(async () => {}),
}));

vi.mock('@/server/services/audit', () => ({ audit: auditSpy }));

vi.mock('@/server/services/context', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/context')>(
    '@/server/services/context',
  );
  permissionSpy.mockImplementation(actual.assertPermission);
  return {
    ...actual,
    assertPermission: permissionSpy,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'user-1',
      role: sessionState.role,
      supabase: makeClient(),
      mfaRequired: sessionState.mfaRequired,
      mfaSatisfied: sessionState.mfaSatisfied,
      enabledModules: new Set(sessionState.portalEnabled ? ['b2b_portal'] : []),
    })),
  };
});

import { ServiceError } from '@/server/services/context';

import { setPortalPricingModeAction, updateCustomerAction } from './customers';

describe('setPortalPricingModeAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionState.role = 'owner';
    sessionState.mfaRequired = false;
    sessionState.mfaSatisfied = true;
    sessionState.portalEnabled = true;
    dbState.existingSettings = {};
    dbState.row = { enabled: true };
    dbState.org = { plan: 'business' };
    dbState.updateResult = null;
  });

  it('rejects a value outside the two modes', async () => {
    const res = await setPortalPricingModeAction('free' as never);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('validation_error');
    expectNoWrite();
  });

  it('accepts no_charge and priced', async () => {
    expect((await setPortalPricingModeAction('no_charge')).ok).toBe(true);
    expect((await setPortalPricingModeAction('priced')).ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('MERGES into the existing settings jsonb rather than replacing it', async () => {
    // existing settings on the b2b_portal row: { someOtherFlag: true }
    dbState.existingSettings = { someOtherFlag: true };
    const res = await setPortalPricingModeAction('priced');
    expect(res.ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: { someOtherFlag: true, pricingMode: 'priced' },
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('surfaces a permission failure rather than writing', async () => {
    permissionSpy.mockImplementationOnce(() => {
      throw new ServiceError('forbidden', 'Missing permission');
    });
    const res = await setPortalPricingModeAction('priced');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('forbidden');
    expectNoWrite();
  });

  it('rejects when the b2b_portal module is not enabled — forbidden, no write', async () => {
    sessionState.portalEnabled = false;
    const res = await setPortalPricingModeAction('priced');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('module_disabled');
    expectNoWrite();
  });

  it('rejects an AAL1 session when the org requires MFA — forbidden, no write (fail closed)', async () => {
    sessionState.mfaRequired = true;
    sessionState.mfaSatisfied = false;
    const res = await setPortalPricingModeAction('priced');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('forbidden');
    expectNoWrite();
  });

  // Writing organization_modules is has_org_role(..., 'admin') at the RLS layer
  // (mig 0219). customers:manage is manager-and-above, so gating only on it let
  // a manager reach the write and get a raw Postgres RLS error back in a toast.
  // The gate now sits at the altitude the database enforces.
  it.each(['manager', 'staff', 'viewer'] as const)(
    'refuses a %s — the RLS floor on organization_modules is admin',
    async (role) => {
      sessionState.role = role;
      const res = await setPortalPricingModeAction('priced');
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('forbidden');
      expectNoWrite();
    },
  );

  it.each(['owner', 'admin'] as const)('allows an %s to save', async (role) => {
    sessionState.role = role;
    expect((await setPortalPricingModeAction('priced')).ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('audits the change with before and after', async () => {
    dbState.existingSettings = { pricingMode: 'no_charge' };
    const res = await setPortalPricingModeAction('priced');
    expect(res.ok).toBe(true);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'portal_pricing_mode.updated',
        entityType: 'organization_module',
        entityId: 'b2b_portal',
        before: { pricingMode: 'no_charge' },
        after: { pricingMode: 'priced' },
      }),
      expect.anything(),
    );
  });

  it('does not audit a change that was refused', async () => {
    sessionState.role = 'manager';
    await setPortalPricingModeAction('priced');
    expect(auditSpy).not.toHaveBeenCalled();
  });
});

// The save used to send an insert-or-update that named only the settings. The
// table's `tier` column must be filled on every inserted row and has no
// default, so the database refused the statement for every organization and
// the person read the internal-error sentence. The save now changes the
// settings of the row that is already there and on, and nothing else.
describe('setPortalPricingModeAction: what the save writes, and when it writes nothing', () => {
  const PLAN_SENTENCE =
    'B2B customer accounts requires the business plan or higher. Upgrade to enable it.';
  const OFF_SENTENCE = 'B2B customer accounts are turned off for this organization.';

  beforeEach(() => {
    vi.clearAllMocks();
    sessionState.role = 'admin';
    sessionState.mfaRequired = false;
    sessionState.mfaSatisfied = true;
    sessionState.portalEnabled = true;
    dbState.existingSettings = {};
    dbState.row = { enabled: true };
    dbState.org = { plan: 'business' };
    dbState.updateResult = null;
  });

  it('on Business with the portal on: updates the settings of the row that is on, and audits', async () => {
    dbState.existingSettings = { pricingMode: 'no_charge', someOtherFlag: true };

    const res = await setPortalPricingModeAction('priced');

    expect(res).toEqual({ ok: true, data: undefined });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const [values, filters, returned] = updateSpy.mock.calls[0]!;
    // The settings and nothing else: the row's `enabled` and `tier` are not
    // named, so they stay as they are.
    expect(values).toEqual({ settings: { pricingMode: 'priced', someOtherFlag: true } });
    expect(filters).toEqual({ organization_id: 'org-1', module_id: 'b2b_portal', enabled: true });
    expect(returned).toBe('module_id');
    // No statement that could add a row.
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'portal_pricing_mode.updated',
        before: { pricingMode: 'no_charge' },
        after: { pricingMode: 'priced' },
      }),
      expect.anything(),
    );
  });

  it.each([
    ['enterprise', { plan: 'enterprise' }],
    ['a business tier set for the organization', { plan: 'free', access_tier: 'business' }],
    ['a running trial', { plan: 'free', trial_ends_at: '2999-01-01T00:00:00Z' }],
    ['every module included', { plan: 'free', all_modules_comp: true }],
  ] as const)('saves with %s, as the module switch would switch on', async (_label, org) => {
    dbState.org = org;
    expect((await setPortalPricingModeAction('priced')).ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['free', { plan: 'free' }],
    ['pro', { plan: 'pro' }],
    ['an unreadable organization row', null],
    [
      'a business trial that has ended',
      { plan: 'free', trial_tier: 'business', trial_ends_at: '2020-01-01T00:00:00Z' },
    ],
    [
      'a lower tier set over a business subscription',
      { plan: 'business', stripe_subscription_id: 'sub_made_up', access_tier: 'free' },
    ],
  ] as const)('below Business (%s): the plan sentence, and nothing is written', async (_label, org) => {
    dbState.org = org;

    const res = await setPortalPricingModeAction('priced');

    expect(res).toEqual({ ok: false, error: { code: 'forbidden', message: PLAN_SENTENCE } });
    expectNoWrite();
    expect(auditSpy).not.toHaveBeenCalled();
    // Refused on the plan alone: the module row is not even read.
    expect(fromSpy.mock.calls.map((c) => c[0])).toEqual(['organizations']);
  });

  it.each([
    ['has no portal row', null],
    ['has the portal row off', { enabled: false }],
  ] as const)(
    'an organization with every module included that %s: the turned-off sentence, and the portal is not switched on',
    async (_label, row) => {
      // The session counts the portal as on for such an organization whatever
      // its row says, so the save gets as far as the row.
      dbState.org = { plan: 'business', all_modules_comp: true };
      dbState.row = row;

      const res = await setPortalPricingModeAction('priced');

      expect(res).toEqual({ ok: false, error: { code: 'module_disabled', message: OFF_SENTENCE } });
      // Nothing that could add a row or turn one on: the one statement sent
      // is the update of a row that is already on, which matches none here.
      expect(upsertSpy).not.toHaveBeenCalled();
      expect(insertSpy).not.toHaveBeenCalled();
      expect(updateSpy).toHaveBeenCalledTimes(1);
      const [values, filters] = updateSpy.mock.calls[0]!;
      expect(Object.keys(values as object)).toEqual(['settings']);
      expect(filters).toMatchObject({ module_id: 'b2b_portal', enabled: true });
      expect(auditSpy).not.toHaveBeenCalled();
    },
  );

  it('the portal switched off between the read and the write: the turned-off sentence, no audit', async () => {
    dbState.updateResult = { data: null, error: null };

    const res = await setPortalPricingModeAction('priced');

    expect(res).toEqual({ ok: false, error: { code: 'module_disabled', message: OFF_SENTENCE } });
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('a write the database refuses is the internal-error sentence, and is not audited', async () => {
    dbState.updateResult = { data: null, error: { message: 'made-up database refusal' } };

    const res = await setPortalPricingModeAction('priced');

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('internal_error');
      expect(res.error.message).toBe('An internal error occurred. Please try again.');
    }
    expect(auditSpy).not.toHaveBeenCalled();
  });
});

describe('updateCustomerAction: a malformed call is a validation refusal, not a throw', () => {
  const call = updateCustomerAction as unknown as (input: unknown) => ReturnType<
    typeof updateCustomerAction
  >;

  it.each([
    ['no argument', undefined],
    ['null', null],
  ])('%s', async (_label, input) => {
    const res = await call(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expectNoWrite();
  });
});
