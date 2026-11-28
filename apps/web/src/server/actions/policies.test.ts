// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Policy sign-off server actions (server/actions/policies.ts). Each action:
 * validates its input (zod, strict), calls withContext, calls the service,
 * refreshes the pages, and maps a ServiceError through actionErrorResult. The
 * service holds every rule; the service is a recording stub here.
 */

const h = vi.hoisted(() => ({
  ctx: { userId: 'u', organizationId: 'org-test' } as Record<string, unknown>,
  withContext: vi.fn(),
  revalidate: vi.fn(),
  report: vi.fn(async (..._a: unknown[]) => undefined),
  member: { acknowledge: vi.fn() },
  admin: {
    saveDraft: vi.fn(),
    discardDraft: vi.fn(),
    publish: vi.fn(),
    retire: vi.fn(),
    remindNow: vi.fn(),
    record: vi.fn(),
  },
  ctxSeen: [] as unknown[],
}));

vi.mock('next/cache', () => ({ revalidatePath: (p: string) => h.revalidate(p) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/services/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ...real,
    withContext: async () => {
      h.withContext();
      return h.ctx;
    },
  };
});
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: class {
    constructor(ctx: unknown) {
      h.ctxSeen.push(ctx);
    }
    acknowledge(i: unknown) {
      return h.member.acknowledge(i);
    }
  },
  PolicyAdminService: class {
    constructor(ctx: unknown) {
      h.ctxSeen.push(ctx);
    }
    saveDraft(i: unknown) {
      return h.admin.saveDraft(i);
    }
    discardDraft(i: unknown) {
      return h.admin.discardDraft(i);
    }
    publish(i: unknown) {
      return h.admin.publish(i);
    }
    retire(i: unknown) {
      return h.admin.retire(i);
    }
    remindNow(i: unknown) {
      return h.admin.remindNow(i);
    }
    record(i: unknown) {
      return h.admin.record(i);
    }
  },
}));

import { ServiceError } from '@/server/services/context';

import {
  acknowledgePolicyAction,
  discardPolicyDraftAction,
  policyRecordCsvAction,
  publishPolicyAction,
  remindPolicyNowAction,
  retirePolicyAction,
  savePolicyDraftAction,
} from './policies';

const POLICY = 'b0000000-0000-4000-8000-000000000001';
const VERSION = 'c0000000-0000-4000-8000-000000000002';
const HASH = 'ab'.repeat(32);

const ADMIN_PAGE = '/dashboard/settings/policies';
const MEMBER_PAGE = '/dashboard/policies';

const paths = () => h.revalidate.mock.calls.map((c) => c[0]);

beforeEach(() => {
  vi.clearAllMocks();
  h.ctxSeen = [];
  h.member.acknowledge.mockResolvedValue({ acknowledgementId: 'a', policyId: POLICY, already: false, method: 'web' });
  h.admin.saveDraft.mockResolvedValue({ policyId: POLICY, draftVersionId: VERSION, textHash: HASH, updatedAt: null, created: true });
  h.admin.discardDraft.mockResolvedValue('draft');
  h.admin.publish.mockResolvedValue({ policyId: POLICY, versionNumber: 2, change: 'new_version', asked: 3, noticesSent: 3 });
  h.admin.retire.mockResolvedValue({ retiredAt: '2026-11-23T08:00:00Z', already: false });
  h.admin.remindNow.mockResolvedValue({ reminded: false, reason: 'nobody_owed' });
  h.admin.record.mockResolvedValue({
    draft: { title: 'Example Use Policy' },
    rows: [],
  });
});

describe('acknowledgePolicyAction', () => {
  const input = { policyId: POLICY, versionId: VERSION, textHash: HASH };

  it('always passes method web, whatever the caller posted', async () => {
    const res = await acknowledgePolicyAction({ ...input, method: 'phone' } as never).catch(() => null);
    // The schema is strict: a posted method is refused, never trusted.
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.member.acknowledge).not.toHaveBeenCalled();

    const ok = await acknowledgePolicyAction(input);
    expect(ok).toMatchObject({ ok: true });
    expect(h.member.acknowledge).toHaveBeenCalledWith({ ...input, method: 'web' });
    expect(h.withContext).toHaveBeenCalledTimes(1);
    expect(h.ctxSeen).toEqual([h.ctx]);
  });

  it('refreshes the member list and the policy page', async () => {
    await acknowledgePolicyAction(input);
    expect(paths()).toEqual([MEMBER_PAGE, `${MEMBER_PAGE}/${POLICY}`]);
  });

  it.each([
    ['a policy id that is not a uuid', { ...input, policyId: 'nope' }],
    ['a version id that is not a uuid', { ...input, versionId: '123' }],
    ['a hash of upper-case hex', { ...input, textHash: 'AB'.repeat(32) }],
    ['a short hash', { ...input, textHash: 'ab' }],
    ['a missing hash', { policyId: POLICY, versionId: VERSION }],
    ['an extra field', { ...input, extra: 1 }],
  ])('%s is refused before the context or the service', async (_n, bad) => {
    const res = await acknowledgePolicyAction(bad as never);
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.withContext).not.toHaveBeenCalled();
    expect(h.member.acknowledge).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('a refused step-up surfaces reason aal2_required', async () => {
    h.member.acknowledge.mockRejectedValue(
      new ServiceError('forbidden', 'Verify with your authenticator first.', { reason: 'aal2_required' }),
    );
    const res = await acknowledgePolicyAction(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden', details: { reason: 'aal2_required' } } });
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('a reload conflict keeps its details for the page', async () => {
    h.member.acknowledge.mockRejectedValue(
      new ServiceError('conflict', 'This policy changed.', { refusal: 'policy_version_not_current', reload: true }),
    );
    const res = await acknowledgePolicyAction(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'conflict', details: { reload: true } } });
  });

  it('an unexpected error is one fixed sentence, never the error\'s own text, and is reported', async () => {
    h.member.acknowledge.mockRejectedValue(new Error('relation "org_policy_acknowledgements" does not exist'));
    const res = await acknowledgePolicyAction(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'internal_error' } });
    expect(JSON.stringify(res)).not.toContain('org_policy_acknowledgements');
    expect(h.report).toHaveBeenCalled();
  });

  it('a context that cannot be built is answered, not thrown', async () => {
    h.withContext.mockImplementationOnce(() => {
      throw new ServiceError('unauthenticated', 'Sign in.');
    });
    const res = await acknowledgePolicyAction(input);
    expect(res).toMatchObject({ ok: false, error: { code: 'unauthenticated' } });
    expect(h.member.acknowledge).not.toHaveBeenCalled();
  });
});

describe('savePolicyDraftAction', () => {
  const input = { policyId: null as string | null, kind: 'acceptable_use', title: 'Example Use Policy', body: 'Text.' };

  it('passes the posted text to the service untouched (the service prepares it)', async () => {
    const raw = { ...input, title: '  Example  ', body: 'á' };
    const res = await savePolicyDraftAction(raw);
    expect(res).toMatchObject({ ok: true, data: { policyId: POLICY } });
    expect(h.admin.saveDraft).toHaveBeenCalledWith(raw);
  });

  it('a kind that is any string reaches the service (the service refuses a wrong kind)', async () => {
    await savePolicyDraftAction({ ...input, kind: 'whatever' });
    expect(h.admin.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'whatever' }));
  });

  it('an existing policy id is allowed', async () => {
    await savePolicyDraftAction({ ...input, policyId: POLICY });
    expect(h.admin.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ policyId: POLICY }));
  });

  it('refreshes the admin list, the policy the service answered, and the member list', async () => {
    await savePolicyDraftAction(input);
    expect(paths()).toEqual([ADMIN_PAGE, `${ADMIN_PAGE}/${POLICY}`, MEMBER_PAGE]);
  });

  it.each([
    ['a policy id that is not a uuid', { ...input, policyId: 'x' }],
    ['a title that is not a string', { ...input, title: 5 }],
    ['a body that is missing', { policyId: null, kind: 'other', title: 'T' }],
    ['an unknown field', { ...input, status: 'published' }],
    ['an undefined policy id', { ...input, policyId: undefined }],
  ])('%s is refused before the service', async (_n, bad) => {
    const res = await savePolicyDraftAction(bad as never);
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(h.withContext).not.toHaveBeenCalled();
    expect(h.admin.saveDraft).not.toHaveBeenCalled();
  });

  it('the service\'s text refusal is the answer with its field and problem', async () => {
    h.admin.saveDraft.mockRejectedValue(
      new ServiceError('validation_error', 'This cannot be empty.', {
        refusal: 'policy_body_invalid',
        field: 'body',
        problem: 'empty',
      }),
    );
    const res = await savePolicyDraftAction(input);
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'validation_error', message: 'This cannot be empty.', details: { field: 'body', problem: 'empty' } },
    });
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('a refused step-up surfaces reason aal2_required', async () => {
    h.admin.saveDraft.mockRejectedValue(new ServiceError('forbidden', 'Step up.', { reason: 'aal2_required' }));
    await expect(savePolicyDraftAction(input)).resolves.toMatchObject({
      ok: false,
      error: { details: { reason: 'aal2_required' } },
    });
  });
});

describe('discardPolicyDraftAction', () => {
  it('calls the service and answers what was discarded', async () => {
    const res = await discardPolicyDraftAction({ policyId: POLICY });
    expect(res).toEqual({ ok: true, data: { discarded: 'draft' } });
    expect(h.admin.discardDraft).toHaveBeenCalledWith(POLICY);
    expect(paths()).toEqual([ADMIN_PAGE, `${ADMIN_PAGE}/${POLICY}`, MEMBER_PAGE]);
  });

  it('refuses a bad id and an extra field', async () => {
    await expect(discardPolicyDraftAction({ policyId: 'x' })).resolves.toMatchObject({ ok: false });
    await expect(discardPolicyDraftAction({ policyId: POLICY, force: true } as never)).resolves.toMatchObject({
      ok: false,
    });
    expect(h.admin.discardDraft).not.toHaveBeenCalled();
  });

  it('a support seat\'s refusal is the answer', async () => {
    h.admin.discardDraft.mockRejectedValue(new ServiceError('forbidden', 'Read only.', { reason: 'policy_act_as_read_only' }));
    await expect(discardPolicyDraftAction({ policyId: POLICY })).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden', details: { reason: 'policy_act_as_read_only' } },
    });
  });
});

describe('publishPolicyAction', () => {
  it.each(['new_version', 'correction'] as const)('%s reaches the service with the hash', async (change) => {
    const res = await publishPolicyAction({ policyId: POLICY, change, textHash: HASH });
    expect(res).toMatchObject({ ok: true, data: { versionNumber: 2 } });
    expect(h.admin.publish).toHaveBeenCalledWith({ policyId: POLICY, change, textHash: HASH });
    expect(paths()).toEqual([ADMIN_PAGE, `${ADMIN_PAGE}/${POLICY}`, MEMBER_PAGE]);
  });

  it.each([
    ['a change that is not one of the two', { policyId: POLICY, change: 'rewrite', textHash: HASH }],
    ['a bad hash', { policyId: POLICY, change: 'new_version', textHash: 'zz' }],
    ['a bad id', { policyId: '1', change: 'new_version', textHash: HASH }],
    ['a missing change', { policyId: POLICY, textHash: HASH }],
  ])('%s is refused', async (_n, bad) => {
    await expect(publishPolicyAction(bad as never)).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation_error' },
    });
    expect(h.admin.publish).not.toHaveBeenCalled();
    expect(h.withContext).not.toHaveBeenCalled();
  });

  it('a refused step-up surfaces reason aal2_required and refreshes nothing', async () => {
    h.admin.publish.mockRejectedValue(new ServiceError('forbidden', 'Step up.', { reason: 'aal2_required' }));
    const res = await publishPolicyAction({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden', details: { reason: 'aal2_required' } } });
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('a busy answer keeps retryable', async () => {
    h.admin.publish.mockRejectedValue(new ServiceError('conflict', 'Busy.', { reason: 'busy', retryable: true }));
    await expect(
      publishPolicyAction({ policyId: POLICY, change: 'new_version', textHash: HASH }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'busy', retryable: true } } });
  });
});

describe('retirePolicyAction', () => {
  it('calls the service and refreshes', async () => {
    const res = await retirePolicyAction({ policyId: POLICY });
    expect(res).toEqual({ ok: true, data: { retiredAt: '2026-11-23T08:00:00Z', already: false } });
    expect(h.admin.retire).toHaveBeenCalledWith(POLICY);
    expect(paths()).toContain(`${ADMIN_PAGE}/${POLICY}`);
  });

  it('refuses a bad id', async () => {
    await expect(retirePolicyAction({ policyId: 'nope' })).resolves.toMatchObject({ ok: false });
    expect(h.admin.retire).not.toHaveBeenCalled();
  });

  it('maps a not-found refusal', async () => {
    h.admin.retire.mockRejectedValue(new ServiceError('not_found', 'Not here.', { reason: 'policy_not_allowed' }));
    await expect(retirePolicyAction({ policyId: POLICY })).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });
});

describe('remindPolicyNowAction', () => {
  it('calls the service and answers its result', async () => {
    const res = await remindPolicyNowAction({ policyId: POLICY });
    expect(res).toEqual({ ok: true, data: { reminded: false, reason: 'nobody_owed' } });
    expect(h.admin.remindNow).toHaveBeenCalledWith(POLICY);
    expect(paths()).toEqual([ADMIN_PAGE, `${ADMIN_PAGE}/${POLICY}`, MEMBER_PAGE]);
  });

  it('refuses a bad id', async () => {
    await expect(remindPolicyNowAction({ policyId: '' })).resolves.toMatchObject({ ok: false });
    expect(h.admin.remindNow).not.toHaveBeenCalled();
  });

  it('a refused step-up surfaces reason aal2_required', async () => {
    h.admin.remindNow.mockRejectedValue(new ServiceError('forbidden', 'Step up.', { reason: 'aal2_required' }));
    await expect(remindPolicyNowAction({ policyId: POLICY })).resolves.toMatchObject({
      error: { details: { reason: 'aal2_required' } },
    });
  });
});

describe('policyRecordCsvAction', () => {
  it('answers a file name and the CSV, and refreshes nothing', async () => {
    const res = await policyRecordCsvAction({ policyId: POLICY });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.filename).toMatch(/^policy-record-example-use-policy-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.data.csv.split('\n')[0]).toContain('# Policy: Example Use Policy');
    expect(res.data.csv).toContain('acknowledged_at,person');
    expect(h.admin.record).toHaveBeenCalledWith(POLICY);
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('refuses a bad id before the service', async () => {
    await expect(policyRecordCsvAction({ policyId: 'x' })).resolves.toMatchObject({ ok: false });
    expect(h.admin.record).not.toHaveBeenCalled();
  });

  it('the service\'s could_not_check is the answer, never an empty file', async () => {
    h.admin.record.mockRejectedValue(
      new ServiceError('conflict', 'Could not check.', { reason: 'could_not_check', retryable: true }),
    );
    await expect(policyRecordCsvAction({ policyId: POLICY })).resolves.toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'could_not_check' } },
    });
  });
});
