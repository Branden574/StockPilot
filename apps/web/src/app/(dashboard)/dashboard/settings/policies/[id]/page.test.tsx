import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_ACK_METHOD_LABELS,
  POLICY_ADMIN_COPY,
  POLICY_CHANGE_LABELS,
  POLICY_PAGE_COPY,
  policyAcknowledgedCount,
  policyAcknowledgedVersionLine,
  policyJoinedLine,
  policyPersonLabel,
  policyPublishWho,
  policyRemindedLine,
  policyRemindNowTooSoon,
  policyVersionLabel,
} from '@stockpilot/core';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';
import { policyDay, policyWhen } from '@/lib/policies/policy-dates';
import type {
  PolicyAdminDetail,
  PolicyDraftView,
  PolicyRecordRow,
  PolicyStatusView,
  PolicyTextView,
} from '@/server/services/policies';

const ID = '3f2b8c1e-5d4a-4e7b-9a6c-1d2e3f4a5b6c';
const TZ = 'UTC';

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  mfaRequired: false,
  mfaSatisfied: true,
  mfaEnrolled: false,
  seat: 'member' as 'member' | 'support' | 'unknown',
  detail: vi.fn(),
  versionText: vi.fn(),
  membersAsked: vi.fn(),
  constructed: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/components/dashboard/try-again-button', async () => {
  const React = await import('react');
  return { TryAgainButton: ({ children }: { children: React.ReactNode }) => React.createElement('button', null, children) };
});
vi.mock('@/components/auth/step-up-modal', () => ({ useStepUp: () => ({ ensure: vi.fn(), modal: null }) }));
vi.mock('@/server/actions/policies', () => ({
  savePolicyDraftAction: vi.fn(),
  publishPolicyAction: vi.fn(),
  discardPolicyDraftAction: vi.fn(),
  remindPolicyNowAction: vi.fn(),
  retirePolicyAction: vi.fn(),
  policyRecordCsvAction: vi.fn(),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({ timezone: 'UTC' })),
}));
vi.mock('@/server/services/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ...real,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'u1',
      role: h.role,
      mfaRequired: h.mfaRequired,
      mfaSatisfied: h.mfaSatisfied,
      mfaEnrolled: h.mfaEnrolled,
    })),
  };
});
vi.mock('@/server/services/policies', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/services/policies')>();
  return {
    ...real,
    PolicyAdminService: class {
      constructor(ctx: unknown) {
        h.constructed(ctx);
      }
      detail(id: string) {
        return h.detail(id);
      }
      versionText(id: string, v: number) {
        return h.versionText(id, v);
      }
      membersAskedByPublish(id: string) {
        return h.membersAsked(id);
      }
      async seat() {
        return h.seat;
      }
    },
  };
});

import { ServiceError } from '@/server/services/context';

import PolicyAdminPage from './page';

const HERE = `/dashboard/settings/policies/${ID}`;
const props = (search: Record<string, string | string[] | undefined> = {}, id = ID) => ({
  params: Promise.resolve({ id }),
  searchParams: Promise.resolve(search),
});

/* made-up people and words only */
const SCRIPT_BODY = '# Rules\n\nNever paste <script>alert(1)</script> into a form.\n\nSee [the guide](https://example.test/guide) first.';

const DRAFT: PolicyDraftView = {
  policyId: ID,
  organizationId: 'org-1',
  kind: 'acceptable_use',
  status: 'published',
  title: 'Laptop rules',
  draft: null,
  current: {
    versionId: 'v3',
    versionNumber: 3,
    kind: 'acceptable_use',
    title: 'Laptop rules',
    textHash: 'hash-3',
    needsAcknowledgement: false,
    acknowledgementRound: 2,
    publishedAt: '2026-11-10T18:00:00Z',
    publishedByName: 'Avery Example',
    publishedByDeleted: false,
  },
  versions: [
    {
      versionId: 'v3',
      versionNumber: 3,
      kind: 'acceptable_use',
      title: 'Laptop rules',
      textHash: 'hash-3',
      needsAcknowledgement: false,
      acknowledgementRound: 2,
      publishedAt: '2026-11-10T18:00:00Z',
      publishedByName: 'Avery Example',
      publishedByDeleted: false,
    },
    {
      versionId: 'v2',
      versionNumber: 2,
      kind: 'acceptable_use',
      title: 'Laptop rules (old)',
      textHash: 'hash-2',
      needsAcknowledgement: true,
      acknowledgementRound: 2,
      publishedAt: '2026-10-20T18:00:00Z',
      publishedByName: null,
      publishedByDeleted: false,
    },
  ],
};

const STATUS: PolicyStatusView = {
  currentVersionNumber: 3,
  nextRemindNowAt: null,
  lastRemindNowAt: null,
  counts: { members: 5, acknowledged: 2, notAcknowledged: 2, invited: 1 },
  acknowledged: [
    {
      userId: 'u-a',
      name: 'Avery Example',
      email: 'avery@example.test',
      role: 'staff',
      versionNumber: 2,
      correctedSince: true,
      method: 'web',
      acknowledgedAt: '2026-10-21T15:30:00Z',
    },
    {
      userId: 'u-b',
      name: 'Jordan Sample',
      email: 'jordan@example.test',
      role: 'manager',
      versionNumber: 3,
      correctedSince: false,
      method: 'phone',
      acknowledgedAt: '2026-11-11T09:05:00Z',
    },
  ],
  notAcknowledged: [
    {
      userId: 'u-c',
      name: 'Casey Placeholder',
      email: 'casey@example.test',
      role: 'staff',
      memberSince: '2026-09-01T00:00:00Z',
      owedSince: '2026-10-20T18:00:00Z',
      remindersSent: 1,
      remindNowCount: 1,
      lastRemindedAt: '2026-11-05T12:00:00Z',
    },
    {
      userId: 'u-d',
      name: null,
      email: 'robin@example.test',
      role: 'staff',
      memberSince: null,
      owedSince: '2026-10-20T18:00:00Z',
      remindersSent: 0,
      remindNowCount: 0,
      lastRemindedAt: null,
    },
  ],
  invited: [{ email: 'newcomer@example.test', role: 'staff', invitedAt: '2026-11-08T10:00:00Z', expiresAt: null }],
};

const REC = (over: Partial<PolicyRecordRow>): PolicyRecordRow => ({
  acknowledgementId: 'ack-1',
  versionId: 'v3',
  versionNumber: 3,
  acknowledgementRound: 2,
  versionTitle: 'Laptop rules',
  textHash: 'hash-3',
  userId: 'u-a',
  name: 'Avery Example',
  accountDeleted: false,
  currentMember: true,
  email: 'avery@example.test',
  memberSince: '2026-01-05T00:00:00Z',
  method: 'web',
  acknowledgedAt: '2026-11-11T09:05:00Z',
  currentVersionNumber: 3,
  sinceAcknowledged: 'unchanged',
  ...over,
});

const detailOf = (over: Partial<PolicyAdminDetail> = {}, draft: Partial<PolicyDraftView> = {}): PolicyAdminDetail => ({
  draft: { ...DRAFT, ...draft },
  status: { state: 'ok', value: STATUS },
  record: { state: 'ok', value: [REC({})] },
  ...over,
});

const textOf = (over: Partial<PolicyTextView> = {}): PolicyTextView => ({
  policyId: ID,
  organizationId: 'org-1',
  kind: 'acceptable_use',
  status: 'published',
  currentVersionNumber: 3,
  versionId: 'v3',
  versionNumber: 3,
  isCurrent: true,
  needsAcknowledgement: false,
  acknowledgementRound: 2,
  title: 'Laptop rules',
  body: '# Laptops\n\nKeep them locked.',
  textHash: 'hash-3',
  publishedAt: '2026-11-10T18:00:00Z',
  myAcknowledgement: null,
  acknowledgedInCurrentRound: false,
  acknowledgedVersionNumber: null,
  correctedSinceAcknowledged: false,
  lastCorrectedAt: null,
  owed: false,
  ...over,
});

const okDetail = (d = detailOf()) => ({ state: 'ok' as const, value: d });
const okText = (t = textOf()) => ({ state: 'ok' as const, value: t });


/** The table inside the scroll region the page labels with this name (the table itself carries no name). */
function tableNamed(name: string): HTMLElement {
  const region = screen.getAllByRole('region', { name }).find((r) => r.getAttribute('data-glass') === 'table-scroll');
  if (!region) throw new Error(`no table region named ${name}`);
  return within(region).getByRole('table');
}

/** Every control that writes: none may be on a read-only page. */
function expectNoWriteControls() {
  expect(screen.queryByLabelText('Title')).toBeNull();
  expect(screen.queryByLabelText('Policy text')).toBeNull();
  expect(screen.queryByLabelText('Kind')).toBeNull();
  for (const name of [
    POLICY_ADMIN_COPY.saveDraft,
    POLICY_ADMIN_COPY.publish,
    POLICY_ADMIN_COPY.discardDraft,
    POLICY_ADMIN_COPY.deletePolicy,
    POLICY_ADMIN_COPY.retire,
    POLICY_ADMIN_COPY.remindNow,
    POLICY_CHANGE_LABELS.new_version.label,
    POLICY_CHANGE_LABELS.correction.label,
  ]) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.queryByRole('link', { name: POLICY_ADMIN_COPY.newPolicy })).toBeNull();
}

beforeEach(() => {
  h.role = 'admin';
  h.mfaRequired = false;
  h.mfaSatisfied = true;
  h.mfaEnrolled = false;
  h.seat = 'member';
  h.detail.mockReset();
  h.detail.mockResolvedValue(okDetail());
  h.versionText.mockReset();
  h.versionText.mockResolvedValue(okText());
  h.membersAsked.mockReset();
  h.membersAsked.mockResolvedValue('unknown');
  h.constructed.mockReset();
});

describe('who may open the page', () => {
  it('an id that is not a uuid is Page not found, before anything is read', async () => {
    await expect(PolicyAdminPage(props({}, 'not-a-uuid'))).rejects.toThrow('NOT_FOUND');
    expect(h.constructed).not.toHaveBeenCalled();
  });

  it.each(['manager', 'staff', 'viewer'])('a %s is sent to Settings before anything is read', async (role) => {
    h.role = role;
    await expect(PolicyAdminPage(props())).rejects.toThrow('REDIRECT /dashboard/settings');
    expect(h.constructed).not.toHaveBeenCalled();
    expect(h.detail).not.toHaveBeenCalled();
  });

  it('an admin who owes an authenticator is sent to set-up', async () => {
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    await expect(PolicyAdminPage(props())).rejects.toThrow(`REDIRECT ${AUTHENTICATOR_SET_UP_URL}`);
    expect(h.constructed).not.toHaveBeenCalled();
  });

  it('an admin who must step up is sent to the code page, coming back to this policy', async () => {
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    h.mfaEnrolled = true;
    await expect(PolicyAdminPage(props())).rejects.toThrow(`REDIRECT /signin/mfa?redirect=${encodeURIComponent(HERE)}`);
    expect(h.detail).not.toHaveBeenCalled();
  });

  it('another organization\'s (or a missing) policy is Page not found', async () => {
    h.detail.mockRejectedValue(new ServiceError('not_found', 'x'));
    await expect(PolicyAdminPage(props())).rejects.toThrow('NOT_FOUND');
  });

  it.each([
    [undefined, '/dashboard/settings/policies'],
    ['mfa_required', AUTHENTICATOR_SET_UP_URL],
    ['aal2_required', `/signin/mfa?redirect=${encodeURIComponent(HERE)}`],
  ])('a refusal from the read (reason %s) goes to %s', async (reason, to) => {
    h.detail.mockRejectedValue(new ServiceError('forbidden', 'x', reason ? { reason } : undefined));
    await expect(PolicyAdminPage(props())).rejects.toThrow(`REDIRECT ${to}`);
  });

  it('any other failure is not caught', async () => {
    h.detail.mockRejectedValue(new ServiceError('internal_error', 'x'));
    await expect(PolicyAdminPage(props())).rejects.toMatchObject({ code: 'internal_error' });
  });

  it.each(['owner', 'admin'])('a %s sees the policy', async (role) => {
    h.role = role;
    render(await PolicyAdminPage(props()));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Laptop rules');
  });
});

describe('the header', () => {
  it('the title is in a bdi, and the subline gives kind, state and the version with its day', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({}, { title: 'مرحبا policy' })));
    render(await PolicyAdminPage(props()));
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.querySelector('bdi')).toHaveTextContent('مرحبا policy');
    expect(document.body).toHaveTextContent(`${policyVersionLabel(3, false)}, ${policyDay('2026-11-10T18:00:00Z', TZ)}`);
  });

  it('never published: says so in the subline', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({}, { status: 'draft', current: null, versions: [], draft: { versionId: 'd', kind: 'other', title: 'Fresh', body: 'Hi.', textHash: 'h', updatedAt: null } })),
    );
    render(await PolicyAdminPage(props()));
    expect(document.body).toHaveTextContent(POLICY_ADMIN_COPY.notPublished);
    // nothing to count, no record, no retire for a policy that was never published
    expect(screen.queryByText(POLICY_ADMIN_COPY.acknowledgedHeading)).toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.recordHeading)).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.retire })).toBeNull();
  });
});

describe('a support (act-as) seat is read-only', () => {
  it('shows the notice and the current text, and none of the controls that write', async () => {
    h.seat = 'support';
    render(await PolicyAdminPage(props()));
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_ADMIN_COPY.actAsReadOnly);
    expectNoWriteControls();
    expect(screen.getByText('Keep them locked.')).toBeInTheDocument();
    // the CSV is a read, so a support seat may download it
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.downloadRecord })).toBeInTheDocument();
  });

  it('with a saved draft: still no editor and no write controls', async () => {
    h.seat = 'support';
    h.detail.mockResolvedValue(
      okDetail(detailOf({}, { draft: { versionId: 'd', kind: 'acceptable_use', title: 'Draft title', body: 'Draft body.', textHash: 'dh', updatedAt: null } })),
    );
    render(await PolicyAdminPage(props()));
    expectNoWriteControls();
  });

  it('a seat that could not be read: its words, and no write controls either', async () => {
    h.seat = 'unknown';
    render(await PolicyAdminPage(props()));
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_PAGE_COPY.seatUnknown);
    expectNoWriteControls();
  });

  it('a member seat does get the editor, Retire and Remind now', async () => {
    render(await PolicyAdminPage(props()));
    expect(screen.getByLabelText('Title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.saveDraft })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow })).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('policy words are drawn as text only', () => {
  const check = (container: HTMLElement) => {
    const blocks = container.querySelectorAll('[data-policy-text]');
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of Array.from(blocks)) {
      expect(b.textContent).toContain('<script>alert(1)</script>');
      expect(b.textContent).toContain('[the guide](https://example.test/guide)');
      expect(b.querySelector('script')).toBeNull();
      expect(b.querySelector('a')).toBeNull();
      expect(b.querySelector('img')).toBeNull();
    }
  };

  it('the read-only current text (support seat)', async () => {
    h.seat = 'support';
    h.versionText.mockResolvedValue(okText(textOf({ body: SCRIPT_BODY })));
    const { container } = render(await PolicyAdminPage(props()));
    check(container);
  });

  it('a version read by ?version= (and the editor\'s own preview, from the current text)', async () => {
    h.versionText.mockResolvedValue(okText(textOf({ versionNumber: 2, isCurrent: false, needsAcknowledgement: true, body: SCRIPT_BODY })));
    const { container } = render(await PolicyAdminPage(props({ version: '2' })));
    expect(h.versionText).toHaveBeenCalledWith(ID, 2);
    check(container);
    expect(screen.getByRole('link', { name: POLICY_PAGE_COPY.readCurrent })).toHaveAttribute('href', HERE);
  });

  it('the editor\'s preview of a saved draft', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({}, { draft: { versionId: 'd', kind: 'acceptable_use', title: 'T', body: SCRIPT_BODY, textHash: 'dh', updatedAt: null } })),
    );
    const { container } = render(await PolicyAdminPage(props()));
    check(container);
  });

  it.each([['0'], ['abc'], ['1.5'], ['1234567'], ['-1'], [['1', '2']]])(
    'a ?version= of %j is ignored, not read',
    async (v) => {
      render(await PolicyAdminPage(props({ version: v })));
      expect(h.versionText).toHaveBeenCalledWith(ID, 3); // the current text, as with no version at all
    },
  );

  it('a version that is gone or in conflict shows nothing for it, not a crash', async () => {
    h.versionText.mockRejectedValue(new ServiceError('not_found', 'x'));
    render(await PolicyAdminPage(props({ version: '9' })));
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });
});

describe('who has acknowledged it', () => {
  it('the count line, from core, with the part before a correction and its explanation', async () => {
    render(await PolicyAdminPage(props()));
    // one of the two acknowledged rows is of the text before the correction
    expect(screen.getByText(policyAcknowledgedCount(2, 5, 1))).toBeInTheDocument();
    expect(screen.getByText(POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain)).toBeInTheDocument();
  });

  it('nobody before a correction: the plain count and no explanation', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          status: {
            state: 'ok',
            value: { ...STATUS, acknowledged: STATUS.acknowledged.map((a) => ({ ...a, correctedSince: false })) },
          },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    expect(screen.getByText(policyAcknowledgedCount(2, 5, 0))).toBeInTheDocument();
    expect(screen.queryByText(POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain)).toBeNull();
  });

  it('the table: names in bdi, when, web or phone, which version, and the later-correction words', async () => {
    render(await PolicyAdminPage(props()));
    const table = tableNamed(POLICY_ADMIN_COPY.acknowledgedHeading);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);

    const avery = within(rows[0]!).getAllByRole('cell');
    expect(avery[0]!.querySelector('bdi')).toHaveTextContent('Avery Example');
    expect(avery[0]).toHaveTextContent('avery@example.test');
    expect(avery[1]).toHaveTextContent(policyWhen('2026-10-21T15:30:00Z', TZ));
    expect(avery[2]).toHaveTextContent(POLICY_ACK_METHOD_LABELS.web);
    expect(avery[3]).toHaveTextContent(policyAcknowledgedVersionLine(2, 3, true));
    expect(avery[3]).toHaveTextContent('The current text is version 3, a correction of it.');

    const jordan = within(rows[1]!).getAllByRole('cell');
    expect(jordan[0]!.querySelector('bdi')).toHaveTextContent('Jordan Sample');
    expect(jordan[2]).toHaveTextContent(POLICY_ACK_METHOD_LABELS.phone);
    expect(jordan[3]).toHaveTextContent(policyAcknowledgedVersionLine(3, 3, false));
    expect(jordan[3]).not.toHaveTextContent('a correction of it');
  });

  it('every name and email in the status lists is inside a bdi', async () => {
    render(await PolicyAdminPage(props()));
    for (const t of ['Avery Example', 'Jordan Sample', 'Casey Placeholder', 'newcomer@example.test']) {
      expect(screen.getAllByText(t, { selector: 'bdi' }).length).toBeGreaterThan(0);
    }
  });

  it('nobody yet: says so', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({ status: { state: 'ok', value: { ...STATUS, acknowledged: [], counts: { ...STATUS.counts, acknowledged: 0 } } } })),
    );
    render(await PolicyAdminPage(props()));
    expect(screen.getByText(POLICY_PAGE_COPY.nobodyYet)).toBeInTheDocument();
  });

  it('a person with no name is named by core\'s no-name words', async () => {
    render(await PolicyAdminPage(props()));
    const row = screen.getByText('robin@example.test').closest('tr')!;
    expect(row).toHaveTextContent(policyPersonLabel({ name: null, accountDeleted: false }));
  });
});

describe('who has not acknowledged it yet', () => {
  it('current members in the table (with asked-since and reminders), invited people apart in their own list', async () => {
    render(await PolicyAdminPage(props()));
    const notYet = tableNamed(POLICY_ADMIN_COPY.notAcknowledgedHeading);
    const casey = within(notYet).getByText('Casey Placeholder').closest('tr')!;
    const cells = within(casey).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent(policyDay('2026-10-20T18:00:00Z', TZ));
    // reminders sent and "Remind now" presses count together
    expect(cells[2]).toHaveTextContent(policyRemindedLine(2, policyDay('2026-11-05T12:00:00Z', TZ)));
    const robin = within(notYet).getByText('robin@example.test').closest('tr')!;
    expect(robin).toHaveTextContent(policyRemindedLine(0, null));

    // the invited person is not in that table, and sits in the invited list with the day invited
    expect(within(notYet).queryByText('newcomer@example.test')).toBeNull();
    const invited = screen.getByText('newcomer@example.test').closest('li')!;
    expect(invited.closest('table')).toBeNull();
    expect(invited).toHaveTextContent(policyDay('2026-11-08T10:00:00Z', TZ));
    expect(screen.getByText(POLICY_ADMIN_COPY.invitedHeading)).toBeInTheDocument();
    expect(screen.getByText(POLICY_ADMIN_COPY.invitedExplain)).toBeInTheDocument();
    // and a current member is not in the invited list
    expect(screen.getByText('Casey Placeholder').closest('li')).toBeNull();
  });

  it('no invited people and nobody left to ask: the plain sentences', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          status: {
            state: 'ok',
            value: { ...STATUS, notAcknowledged: [], invited: [], counts: { ...STATUS.counts, notAcknowledged: 0, invited: 0 } },
          },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    expect(screen.getByText(POLICY_PAGE_COPY.everyoneAcknowledged)).toBeInTheDocument();
    expect(screen.getByText(POLICY_PAGE_COPY.invitedNone)).toBeInTheDocument();
  });
});

describe('Remind now', () => {
  const remind = () => screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow });

  it('allowed: enabled, with its explanation', async () => {
    render(await PolicyAdminPage(props()));
    expect(remind()).toBeEnabled();
    expect(screen.getByText(POLICY_ADMIN_COPY.remindNowExplain)).toBeInTheDocument();
  });

  it('nobody is owed: disabled, and the reason is shown', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          status: { state: 'ok', value: { ...STATUS, notAcknowledged: [], counts: { ...STATUS.counts, notAcknowledged: 0 } } },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    expect(remind()).toBeDisabled();
    expect(screen.getByText(POLICY_ADMIN_COPY.remindNowNobody)).toBeInTheDocument();
  });

  it('too soon: disabled, and the reason names the next time in the organization\'s zone', async () => {
    const next = '2099-03-04T17:30:00Z';
    h.detail.mockResolvedValue(okDetail(detailOf({ status: { state: 'ok', value: { ...STATUS, nextRemindNowAt: next } } })));
    render(await PolicyAdminPage(props()));
    expect(remind()).toBeDisabled();
    expect(screen.getByText(policyRemindNowTooSoon(policyWhen(next, TZ)))).toBeInTheDocument();
  });

  it('a next time that has already passed does not block it', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({ status: { state: 'ok', value: { ...STATUS, nextRemindNowAt: '2000-01-01T00:00:00Z' } } })),
    );
    render(await PolicyAdminPage(props()));
    expect(remind()).toBeEnabled();
  });

  it('a retired policy has no Remind now', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({}, { status: 'retired' })));
    render(await PolicyAdminPage(props()));
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.remindNow })).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_PAGE_COPY.retired);
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.retire })).toBeNull();
  });
});

describe('the versions and the full record', () => {
  it('lists the versions, each with who published it (or the no-name words), linking to ?version=', async () => {
    render(await PolicyAdminPage(props()));
    const link = screen.getByRole('link', { name: 'Laptop rules (old)' });
    expect(link).toHaveAttribute('href', `${HERE}?version=2`);
    const item = link.closest('li')!;
    expect(item).toHaveTextContent(policyVersionLabel(2, true));
    expect(item).toHaveTextContent(POLICY_ADMIN_COPY.noName);
    expect(screen.getByText('Avery Example', { selector: 'li bdi' })).toBeInTheDocument();
  });

  it('marks a publisher whose account was deleted, keeping the name', async () => {
    const d = detailOf();
    h.detail.mockResolvedValue(
      okDetail({
        ...d,
        draft: {
          ...d.draft,
          versions: d.draft.versions.map((v) =>
            v.versionNumber === 2 ? { ...v, publishedByName: 'Former Person', publishedByDeleted: true } : v,
          ),
        },
      }),
    );
    render(await PolicyAdminPage(props()));
    const item = screen.getByRole('link', { name: 'Laptop rules (old)' }).closest('li')!;
    expect(item).toHaveTextContent('Former Person (Deleted user)');
  });

  it('titles the editor panel with words true with or without a draft', async () => {
    render(await PolicyAdminPage(props()));
    expect(screen.getByRole('heading', { name: POLICY_ADMIN_COPY.editPolicy })).toBeInTheDocument();
  });

  it('record rows: version and title in a bdi, when, where, and what has happened since', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          record: {
            state: 'ok',
            value: [
              REC({ acknowledgementId: 'r1', sinceAcknowledged: 'unchanged' }),
              REC({ acknowledgementId: 'r2', userId: 'u-b', name: 'Jordan Sample', email: 'jordan@example.test', versionNumber: 2, versionTitle: 'Older title', method: 'phone', sinceAcknowledged: 'corrected' }),
              REC({ acknowledgementId: 'r3', userId: 'u-e', name: 'Sam Example', email: null, versionNumber: 1, versionTitle: 'First title', method: null, sinceAcknowledged: 'new_version' }),
            ],
          },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    const table = tableNamed(POLICY_PAGE_COPY.recordHeading);
    const rows = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell'));
    expect(rows[0]![1]).toHaveTextContent('3 · Laptop rules');
    expect(rows[0]![2]).toHaveTextContent(policyWhen('2026-11-11T09:05:00Z', TZ));
    expect(rows[0]![3]).toHaveTextContent(POLICY_ACK_METHOD_LABELS.web);
    expect(rows[0]![4]).toHaveTextContent(POLICY_PAGE_COPY.sinceUnchanged);
    expect(rows[1]![1]!.querySelector('bdi')).toHaveTextContent('Older title');
    expect(rows[1]![3]).toHaveTextContent(POLICY_ACK_METHOD_LABELS.phone);
    expect(rows[1]![4]).toHaveTextContent(policyAcknowledgedVersionLine(2, 3, true));
    expect(rows[2]![3]).toHaveTextContent('—');
    expect(rows[2]![4]).toHaveTextContent(POLICY_PAGE_COPY.sinceNewVersion);
  });

  it('a former member with no name uses the former-member words, with when they joined', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          record: {
            state: 'ok',
            value: [
              REC({
                acknowledgementId: 'f1',
                userId: null,
                name: POLICY_ADMIN_COPY.formerMemberNoName,
                accountDeleted: true,
                currentMember: false,
                email: null,
                memberSince: '2026-02-03T00:00:00Z',
              }),
            ],
          },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    const row = tableNamed(POLICY_PAGE_COPY.recordHeading).querySelectorAll('tbody tr')[0]!;
    expect(row).toHaveTextContent(policyPersonLabel({ name: POLICY_ADMIN_COPY.formerMemberNoName, accountDeleted: true }));
    expect(row).toHaveTextContent(POLICY_ADMIN_COPY.formerMemberNoNameExplain);
    expect(row).toHaveTextContent(policyJoinedLine(policyDay('2026-02-03T00:00:00Z', TZ)));
  });

  it('a deleted account that had a name shows the name with the deleted-user label and no former-member words', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf({
          record: {
            state: 'ok',
            value: [REC({ acknowledgementId: 'f2', userId: null, name: 'Taylor Placeholder', accountDeleted: true, currentMember: false, email: null })],
          },
        }),
      ),
    );
    render(await PolicyAdminPage(props()));
    const row = tableNamed(POLICY_PAGE_COPY.recordHeading).querySelectorAll('tbody tr')[0]!;
    expect(row).toHaveTextContent(policyPersonLabel({ name: 'Taylor Placeholder', accountDeleted: true }));
    expect(row).not.toHaveTextContent(POLICY_ADMIN_COPY.formerMemberNoNameExplain);
  });

  it('a living account that left the organization carries the not-a-member badge', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({ record: { state: 'ok', value: [REC({ acknowledgementId: 'l1', currentMember: false, email: null })] } })),
    );
    render(await PolicyAdminPage(props()));
    expect(screen.getByText(POLICY_PAGE_COPY.notCurrentMember)).toBeInTheDocument();
  });

  // Review 8-web S1: "Where" is the kind of sign-in the server saw.
  it('the record says what Where means beside the table', async () => {
    render(await PolicyAdminPage(props()));
    expect(document.body).toHaveTextContent(POLICY_PAGE_COPY.whereExplain);
  });

  it('an empty record says so', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ record: { state: 'ok', value: [] } })));
    render(await PolicyAdminPage(props()));
    expect(screen.getByText(POLICY_PAGE_COPY.recordEmpty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.downloadRecord })).toBeInTheDocument();
  });
});

describe('a part that could not be read says so in plain words, never "nobody"', () => {
  const COULD = { state: 'could_not_check' as const };

  it('the whole policy: one alert with Try again, and none of the page', async () => {
    h.detail.mockResolvedValue(COULD);
    render(await PolicyAdminPage(props()));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeInTheDocument();
    expectNoWriteControls();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('who has acknowledged: its panel says so, and the record still shows', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ status: COULD })));
    render(await PolicyAdminPage(props()));
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alerts[0]!).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeInTheDocument();
    expect(screen.queryByText(POLICY_PAGE_COPY.nobodyYet)).toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.everyoneAcknowledged)).toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.invitedNone)).toBeNull();
    expect(tableNamed(POLICY_PAGE_COPY.recordHeading)).toBeInTheDocument();
    // with the status unread the editor still opens, and its confirm counts are not guessed into view
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.remindNow })).toBeNull();
  });

  it('the record: its panel says so, never "nobody has acknowledged"', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ record: COULD })));
    render(await PolicyAdminPage(props()));
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(POLICY_PAGE_COPY.couldNotCheck);
    expect(screen.queryByText(POLICY_PAGE_COPY.recordEmpty)).toBeNull();
    expect(tableNamed(POLICY_ADMIN_COPY.acknowledgedHeading)).toBeInTheDocument();
  });

  it('status and record both: two alerts, one for each', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ status: COULD, record: COULD })));
    render(await PolicyAdminPage(props()));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });

  it('the text the editor starts from (no saved draft): an alert with Try again, no empty editor to overwrite it', async () => {
    h.versionText.mockResolvedValue(COULD);
    render(await PolicyAdminPage(props()));
    expect(screen.getAllByRole('alert').some((a) => a.textContent?.includes(POLICY_PAGE_COPY.couldNotCheck))).toBe(true);
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.saveDraft })).toBeNull();
  });
});

describe('the editor on this page', () => {
  it('opens on the saved draft when there is one, and does not read the current text for it', async () => {
    h.detail.mockResolvedValue(
      okDetail(detailOf({}, { draft: { versionId: 'd', kind: 'data_handling', title: 'Draft title', body: 'Draft body.', textHash: 'dh', updatedAt: null } })),
    );
    render(await PolicyAdminPage(props()));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Draft title');
    expect((screen.getByLabelText('Policy text') as HTMLTextAreaElement).value).toBe('Draft body.');
    expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe('data_handling');
    expect(h.versionText).not.toHaveBeenCalled();
    // a published policy with a saved draft offers the new-version and correction buttons
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label })).toBeInTheDocument();
  });

  it('opens on the current text when no draft is saved, with Save draft off until something changes', async () => {
    render(await PolicyAdminPage(props()));
    expect(h.versionText).toHaveBeenCalledWith(ID, 3);
    expect((screen.getByLabelText('Policy text') as HTMLTextAreaElement).value).toBe('# Laptops\n\nKeep them locked.');
  });
});

// Review 8-web M2: the confirm step is the control before a notice to every
// member. For a policy never published the status answers counts of 0 (its
// lists are built only once a version exists), so the confirm must not take
// its member count from there: it says the count of current members the
// admin list gives (the publish's own rule), or that every current member is
// asked, and never "No current member is asked yet".
describe('the first publish\'s confirm step says who is asked', () => {
  const NEVER_PUBLISHED: Partial<PolicyDraftView> = {
    status: 'draft',
    current: null,
    versions: [],
    draft: { versionId: 'd', kind: 'other', title: 'Fresh', body: 'Hi.', textHash: 'dh', updatedAt: null },
  };
  // What org_policy_status answers for a policy never published.
  const ZERO_STATUS: PolicyStatusView = {
    ...STATUS,
    currentVersionNumber: null,
    counts: { members: 0, acknowledged: 0, notAcknowledged: 0, invited: 2 },
    acknowledged: [],
    notAcknowledged: [],
  };

  async function openPublish() {
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    return within(await screen.findByRole('dialog'));
  }

  it('the admin list\'s count of current members, never the status\'s 0', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ status: { state: 'ok', value: ZERO_STATUS } }, NEVER_PUBLISHED)));
    h.membersAsked.mockResolvedValue(12);
    render(await PolicyAdminPage(props()));
    const dialog = await openPublish();
    expect(h.membersAsked).toHaveBeenCalledWith(ID);
    expect(
      dialog.getByText(policyPublishWho({ change: 'new_version', members: 12, invited: 2, acknowledged: 0 })),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('No current member');
  });

  it('no count known: every current member of the organization, and no number', async () => {
    h.detail.mockResolvedValue(okDetail(detailOf({ status: { state: 'ok', value: ZERO_STATUS } }, NEVER_PUBLISHED)));
    h.membersAsked.mockResolvedValue('unknown');
    render(await PolicyAdminPage(props()));
    const dialog = await openPublish();
    expect(
      dialog.getByText(policyPublishWho({ change: 'new_version', members: 'unknown', invited: 2, acknowledged: 0 })),
    ).toBeInTheDocument();
    expect(document.body).toHaveTextContent('Every current member of the organization will be asked.');
    expect(document.body).not.toHaveTextContent('No current member');
  });

  it('a status that could not be read: no number for a later version either', async () => {
    h.detail.mockResolvedValue(
      okDetail(
        detailOf(
          { status: { state: 'could_not_check' } },
          { draft: { versionId: 'd', kind: 'acceptable_use', title: 'Laptop rules', body: 'New words.', textHash: 'dh', updatedAt: null } },
        ),
      ),
    );
    render(await PolicyAdminPage(props()));
    fireEvent.click(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByText(policyPublishWho({ change: 'new_version', members: 'unknown', invited: 'unknown', acknowledged: 'unknown' })),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('No current member');
    // a published policy never asks the admin list for the first publish's count
    expect(h.membersAsked).not.toHaveBeenCalled();
  });

  it('a support seat sees no editor, and the admin list is not read for it', async () => {
    h.seat = 'support';
    h.detail.mockResolvedValue(okDetail(detailOf({ status: { state: 'ok', value: ZERO_STATUS } }, NEVER_PUBLISHED)));
    render(await PolicyAdminPage(props()));
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeNull();
    expect(h.membersAsked).not.toHaveBeenCalled();
  });
});
