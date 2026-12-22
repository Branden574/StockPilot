import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

// Mutable session state so per-test role / MFA overrides work (the
// auto-archive-settings.test.ts pattern).
const sessionState = {
  role: 'admin' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  mfaRequired: false,
  mfaSatisfied: true,
  mfaEnrolled: false,
  /** Permissions granted on top of the role's defaults (matrix overrides). */
  granted: [] as string[],
};

const dbState: {
  existingRouting: unknown;
  updatePayload: unknown;
  updateRowExists: boolean;
} = {
  existingRouting: null,
  updatePayload: undefined,
  updateRowExists: true,
};
const updateSpy = vi.fn();

function makeClient() {
  return {
    from: vi.fn((table: string) => {
      if (table !== 'organizations') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { email_routing: dbState.existingRouting },
              error: null,
            }),
          }),
        }),
        update: (payload: unknown) => {
          updateSpy(payload);
          dbState.updatePayload = payload;
          return {
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: dbState.updateRowExists ? { id: 'org-1' } : null,
                  error: null,
                }),
              }),
            }),
          };
        },
      };
    }),
  };
}

const auditSpy = vi.fn(async () => undefined);
vi.mock('@/server/services/audit', () => ({ audit: (...a: unknown[]) => auditSpy(...(a as [])) }));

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
      mfaRequired: sessionState.mfaRequired,
      mfaSatisfied: sessionState.mfaSatisfied,
      mfaEnrolled: sessionState.mfaEnrolled,
      enabledModules: new Set(['orders']),
    })),
  };
});

import { reportError } from '@/lib/error-reporter';

import { ADMIN_ONLY_SETTING_COPY } from '@stockpilot/core';

import { setOrgEmailRoutingAction } from './email-routing-settings';

beforeEach(() => {
  vi.clearAllMocks();
  sessionState.role = 'admin';
  sessionState.mfaRequired = false;
  sessionState.mfaSatisfied = true;
  sessionState.mfaEnrolled = false;
  sessionState.granted = [];
  dbState.existingRouting = null;
  dbState.updatePayload = undefined;
  dbState.updateRowExists = true;
});

const VALID_RECIPIENTS = {
  to: 'intake@example-tenant.invalid',
  cc: 'copy@example-tenant.invalid',
  toName: 'Intake Desk',
  ccName: 'Ops Manager',
};

describe('setOrgEmailRoutingAction — validation runs THE READER-SIDE guards', () => {
  it('saves a factory-passing value under its feature key', async () => {
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({ ok: true });
    expect(dbState.updatePayload).toEqual({
      email_routing: { delivery_request: VALID_RECIPIENTS },
    });
    // The audit row is what makes a silent reroute reconstructable after the
    // fact, so its SHAPE is the contract, not merely the fact of a call: the
    // event name dashboards/queries key on, the entity, and an `after` that
    // names the feature and the exact recipients written.
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).toHaveBeenCalledWith({
      event: 'email_routing.updated',
      entityType: 'organization',
      entityId: 'org-1',
      after: { feature: 'delivery_request', recipients: VALID_RECIPIENTS },
    });
  });

  it('a CLEAR audits the same event with recipients: null, so the reroute-to-nothing is reconstructable too', async () => {
    dbState.existingRouting = { delivery_request: { to: 'a@b.invalid', cc: 'c@d.invalid' } };
    const res = await setOrgEmailRoutingAction({ feature: 'delivery_request', recipients: null });
    expect(res).toMatchObject({ ok: true });
    expect(auditSpy).toHaveBeenCalledWith({
      event: 'email_routing.updated',
      entityType: 'organization',
      entityId: 'org-1',
      after: { feature: 'delivery_request', recipients: null },
    });
  });

  it('REFUSES to save what the read path would reject — the guard message verbatim, no write, no audit', async () => {
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: { to: 'intake@ok.invalid', cc: 'a?cc=attacker@evil.test' },
    });
    expect(res).toMatchObject({
      ok: false,
      error: {
        code: 'validation_error',
        message:
          'Email recipient "cc" must be exactly one plain email address with no display name, separator or whitespace.',
      },
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('refuses an unsafe display name (the silent-CC-drop class) before any I/O', async () => {
    const res = await setOrgEmailRoutingAction({
      feature: 'maintenance_request',
      recipients: { to: 'intake@ok.invalid', cc: 'copy@ok.invalid', ccName: 'Ops, Manager' },
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect((res as { error: { message: string } }).error.message).toMatch(/RFC 5322 specials/);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('trims fields and drops empty display names instead of storing ""', async () => {
    await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: { to: '  intake@ok.invalid  ', cc: ' copy@ok.invalid ', toName: '   ' },
    });
    expect(dbState.updatePayload).toEqual({
      email_routing: { delivery_request: { to: 'intake@ok.invalid', cc: 'copy@ok.invalid' } },
    });
  });
});

describe('setOrgEmailRoutingAction — merge semantics', () => {
  it('never clobbers the SIBLING feature key', async () => {
    dbState.existingRouting = {
      maintenance_request: { to: 'facilities@ok.invalid', cc: 'copy@ok.invalid' },
    };
    await setOrgEmailRoutingAction({ feature: 'delivery_request', recipients: VALID_RECIPIENTS });
    expect(dbState.updatePayload).toEqual({
      email_routing: {
        maintenance_request: { to: 'facilities@ok.invalid', cc: 'copy@ok.invalid' },
        delivery_request: VALID_RECIPIENTS,
      },
    });
  });

  it('recipients: null clears ONLY that feature key; the last cleared key nulls the column', async () => {
    dbState.existingRouting = {
      delivery_request: { to: 'a@b.invalid', cc: 'c@d.invalid' },
      maintenance_request: { to: 'e@f.invalid', cc: 'g@h.invalid' },
    };
    await setOrgEmailRoutingAction({ feature: 'delivery_request', recipients: null });
    expect(dbState.updatePayload).toEqual({
      email_routing: { maintenance_request: { to: 'e@f.invalid', cc: 'g@h.invalid' } },
    });

    dbState.existingRouting = { delivery_request: { to: 'a@b.invalid', cc: 'c@d.invalid' } };
    await setOrgEmailRoutingAction({ feature: 'delivery_request', recipients: null });
    expect(dbState.updatePayload).toEqual({ email_routing: null });
  });
});

describe('setOrgEmailRoutingAction — gates fail closed', () => {
  it('MFA required-but-unsatisfied refuses before any read or write', async () => {
    sessionState.mfaRequired = true;
    sessionState.mfaSatisfied = false;
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("an ENROLLED user at AAL1 gets details.reason 'aal2_required' — the shape the panel's step-up modal retries on", async () => {
    sessionState.mfaRequired = true;
    sessionState.mfaSatisfied = false;
    sessionState.mfaEnrolled = true;
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'forbidden', details: { reason: 'aal2_required' } },
    });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('a role without organization:update is refused (manager)', async () => {
    sessionState.role = 'manager';
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('a manager granted organization:update is refused with the admin-only sentence, before any read', async () => {
    sessionState.role = 'manager';
    sessionState.granted = ['organization:update'];
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: ADMIN_ONLY_SETTING_COPY },
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('a 0-row update fails CLOSED (pattern #22: RLS "success" with no row is not a write)', async () => {
    dbState.updateRowExists = false;
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('an unknown feature never reaches the database', async () => {
    const res = await setOrgEmailRoutingAction({
      feature: 'purchasing' as unknown as 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

// S31: the last catch answered an unexpected error's own text, and only logged
// it. It says the fixed sentence now and reports it; a refusal still carries
// only details.reason (the panel's step-up modal reads it).
describe('setOrgEmailRoutingAction — what a failure says (S31)', () => {
  it("an unexpected failure answers the fixed sentence, never the error's text, and is reported", async () => {
    const e = new Error('insert or update on table "audit_logs" violates foreign key constraint');
    auditSpy.mockRejectedValueOnce(e as never);
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res).toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'Something went wrong. Please try again.' },
    });
    expect(reportError).toHaveBeenCalledWith(e, {
      tag: 'actions.email_routing_settings.set_org_email_routing',
    });
  });

  it('a step-up refusal keeps details.reason and nothing else', async () => {
    sessionState.mfaRequired = true;
    sessionState.mfaSatisfied = false;
    sessionState.mfaEnrolled = true;
    const res = await setOrgEmailRoutingAction({
      feature: 'delivery_request',
      recipients: VALID_RECIPIENTS,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.details).toEqual({ reason: 'aal2_required' });
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('setOrgEmailRoutingAction: a malformed call is a validation refusal, not a throw', () => {
  const call = setOrgEmailRoutingAction as unknown as (input: unknown) => ReturnType<
    typeof setOrgEmailRoutingAction
  >;

  it.each([
    ['no argument', undefined],
    ['null', null],
  ])('%s', async (_label, input) => {
    const res = await call(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
  });
});
