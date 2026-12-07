import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_ADMIN_COPY,
  POLICY_KIND_LABELS,
  POLICY_PAGE_COPY,
  POLICY_STARTERS,
  POLICY_STATUS_LABELS,
  policyAcknowledgedCount,
  policyVersionLabel,
} from '@stockpilot/core';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import type { AdminPolicyRow } from '@/server/services/policies';

/**
 * The admin's policies list: owners and admins only, asked in the order the
 * sign-in alerts page asks it (authenticator step, then role) before anything
 * is read; a support seat reads and gets no writing control.
 */

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  mfaRequired: false,
  mfaSatisfied: true,
  mfaEnrolled: false,
  seat: 'member' as 'member' | 'support' | 'unknown',
  list: vi.fn(),
  seatCall: vi.fn(),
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
      list() {
        return h.list();
      }
      async seat() {
        h.seatCall();
        return h.seat;
      }
    },
  };
});

import { ServiceError } from '@/server/services/context';

import PoliciesSettingsPage from './page';

const ROW: AdminPolicyRow = {
  policyId: '11111111-1111-4111-8111-111111111111',
  kind: 'acceptable_use',
  status: 'published',
  title: 'Laptop rules',
  currentVersionId: 'v3',
  currentVersionNumber: 3,
  currentNeedsAcknowledgement: true,
  currentPublishedAt: '2026-11-10T18:00:00Z',
  currentPublishedByName: 'Avery Example',
  roundVersionNumber: 3,
  roundPublishedAt: '2026-11-10T18:00:00Z',
  firstPublishedAt: '2026-10-01T18:00:00Z',
  retiredAt: null,
  hasDraft: false,
  draftTitle: null,
  draftUpdatedAt: null,
  lastRemindNowAt: null,
  nextRemindNowAt: null,
  members: 15,
  acknowledged: 12,
  acknowledgedBeforeCorrection: 0,
  notAcknowledged: 3,
};

const ok = (value: AdminPolicyRow[]) => ({ state: 'ok' as const, value });

beforeEach(() => {
  h.role = 'admin';
  h.mfaRequired = false;
  h.mfaSatisfied = true;
  h.mfaEnrolled = false;
  h.seat = 'member';
  h.list.mockReset();
  h.list.mockResolvedValue(ok([]));
  h.seatCall.mockReset();
  h.constructed.mockReset();
});

describe('who may open the page', () => {
  it.each(['manager', 'staff', 'viewer'])('a %s is sent to Settings before anything is read', async (role) => {
    h.role = role;
    await expect(PoliciesSettingsPage()).rejects.toThrow('REDIRECT /dashboard/settings');
    expect(h.constructed).not.toHaveBeenCalled();
    expect(h.list).not.toHaveBeenCalled();
  });

  it.each(['manager', 'staff', 'admin', 'owner'])(
    'a %s who owes an authenticator is sent to set-up before anything is read',
    async (role) => {
      h.role = role;
      h.mfaRequired = true;
      h.mfaSatisfied = false;
      await expect(PoliciesSettingsPage()).rejects.toThrow(`REDIRECT ${AUTHENTICATOR_SET_UP_URL}`);
      expect(h.constructed).not.toHaveBeenCalled();
    },
  );

  it.each(['admin', 'owner'])('a %s whose session must step up is sent to the code page, coming back here', async (role) => {
    h.role = role;
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    h.mfaEnrolled = true;
    await expect(PoliciesSettingsPage()).rejects.toThrow(
      `REDIRECT /signin/mfa?redirect=${encodeURIComponent('/dashboard/settings/policies')}`,
    );
    expect(h.constructed).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, '/dashboard/settings/security'],
    ['mfa_required', AUTHENTICATOR_SET_UP_URL],
    ['aal2_required', `/signin/mfa?redirect=${encodeURIComponent('/dashboard/settings/policies')}`],
  ])('a refusal from the read itself (reason %s) goes to %s', async (reason, to) => {
    h.list.mockRejectedValueOnce(new ServiceError('forbidden', 'refused', reason ? { reason } : undefined));
    await expect(PoliciesSettingsPage()).rejects.toThrow(`REDIRECT ${to}`);
  });

  it('any other failure is not caught', async () => {
    h.list.mockRejectedValueOnce(new ServiceError('internal_error', 'x'));
    await expect(PoliciesSettingsPage()).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('an access that could not be checked is thrown on to the dashboard card, not redirected', async () => {
    h.list.mockRejectedValueOnce(new OrganizationRowUnavailableError());
    await expect(PoliciesSettingsPage()).rejects.toBeInstanceOf(OrganizationRowUnavailableError);
  });

  it.each(['owner', 'admin'])('a %s sees the page', async (role) => {
    h.role = role;
    render(await PoliciesSettingsPage());
    expect(screen.getByRole('heading', { level: 1, name: POLICY_ADMIN_COPY.pageTitle })).toBeInTheDocument();
  });
});

describe('the new-policy controls', () => {
  it('a member seat: a blank page and the two starters, each marked as a starting point, not legal advice', async () => {
    render(await PoliciesSettingsPage());
    expect(screen.getByRole('link', { name: POLICY_PAGE_COPY.blank })).toHaveAttribute(
      'href',
      '/dashboard/settings/policies/new',
    );
    expect(POLICY_STARTERS).toHaveLength(2);
    for (const s of POLICY_STARTERS) {
      const link = screen.getByRole('link', { name: `${POLICY_PAGE_COPY.starterPick}: ${s.title}` });
      expect(link).toHaveAttribute('href', `/dashboard/settings/policies/new?starter=${s.kind}`);
      expect(link.parentElement!).toHaveTextContent(POLICY_PAGE_COPY.starterBadge);
    }
    expect(screen.getAllByText(POLICY_PAGE_COPY.starterBadge)).toHaveLength(POLICY_STARTERS.length);
  });

  it('a support (act-as) seat: the read-only notice, and no way to start a policy', async () => {
    h.seat = 'support';
    h.list.mockResolvedValue(ok([ROW]));
    render(await PoliciesSettingsPage());
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_ADMIN_COPY.actAsReadOnly);
    expect(screen.queryByRole('link', { name: POLICY_PAGE_COPY.blank })).toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.starterBadge)).toBeNull();
    expect(screen.queryByText(POLICY_ADMIN_COPY.newPolicy)).toBeNull();
    // it still reads: the policy is listed
    expect(screen.getByRole('link', { name: 'Laptop rules' })).toBeInTheDocument();
  });

  it('a seat that could not be read: its own words, and no way to start a policy', async () => {
    h.seat = 'unknown';
    render(await PoliciesSettingsPage());
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_PAGE_COPY.seatUnknown);
    expect(screen.queryByRole('link', { name: POLICY_PAGE_COPY.blank })).toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.starterBadge)).toBeNull();
  });
});

describe('the list', () => {
  it('a policy: title in a bdi linked to its page, kind, state, version and day, and the count line', async () => {
    h.list.mockResolvedValue(ok([ROW]));
    render(await PoliciesSettingsPage());
    const head = screen.getAllByRole('columnheader').map((c) => c.textContent);
    expect(head).toEqual(['Policy', 'Kind', 'State', 'Version', 'Acknowledged']);
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell');
    const link = within(cells[0]!).getByRole('link');
    expect(link).toHaveAttribute('href', `/dashboard/settings/policies/${ROW.policyId}`);
    expect(link.querySelector('bdi')).toHaveTextContent('Laptop rules');
    expect(cells[1]).toHaveTextContent(POLICY_KIND_LABELS.acceptable_use);
    expect(cells[2]).toHaveTextContent(POLICY_STATUS_LABELS.published);
    expect(cells[3]).toHaveTextContent(policyVersionLabel(3, true));
    expect(cells[3]).toHaveTextContent('Nov 10, 2026');
    expect(cells[4]).toHaveTextContent(policyAcknowledgedCount(12, 15, 0));
    expect(cells[4]).not.toHaveTextContent(POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain);
  });

  it('some acknowledgements predate a correction: the count carries that part and the explanation', async () => {
    h.list.mockResolvedValue(ok([{ ...ROW, currentNeedsAcknowledgement: false, acknowledgedBeforeCorrection: 4 }]));
    render(await PoliciesSettingsPage());
    const cell = within(screen.getAllByRole('row')[1]!).getAllByRole('cell')[4]!;
    expect(cell).toHaveTextContent(policyAcknowledgedCount(12, 15, 4));
    expect(cell).toHaveTextContent(POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain);
    expect(within(screen.getAllByRole('row')[1]!).getAllByRole('cell')[3]).toHaveTextContent(
      policyVersionLabel(3, false),
    );
  });

  it('one member: the singular count words', async () => {
    h.list.mockResolvedValue(ok([{ ...ROW, members: 1, acknowledged: 1 }]));
    render(await PoliciesSettingsPage());
    expect(screen.getByText(policyAcknowledgedCount(1, 1, 0))).toBeInTheDocument();
  });

  it('a draft that was never published: Draft state, no version, and "not published" in place of a count', async () => {
    h.list.mockResolvedValue(
      ok([
        {
          ...ROW,
          status: 'draft',
          currentVersionId: null,
          currentVersionNumber: null,
          currentNeedsAcknowledgement: null,
          currentPublishedAt: null,
          hasDraft: true,
          members: 15,
          acknowledged: 0,
        },
      ]),
    );
    render(await PoliciesSettingsPage());
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells[2]).toHaveTextContent(POLICY_STATUS_LABELS.draft);
    expect(cells[3]).toHaveTextContent('—');
    expect(cells[4]).toHaveTextContent(POLICY_ADMIN_COPY.notPublished);
    expect(cells[4]).not.toHaveTextContent('of 15');
  });

  it('a published policy with a newer saved draft carries a Draft badge beside its state', async () => {
    h.list.mockResolvedValue(ok([{ ...ROW, hasDraft: true }]));
    render(await PoliciesSettingsPage());
    const cell = within(screen.getAllByRole('row')[1]!).getAllByRole('cell')[2]!;
    expect(cell).toHaveTextContent(POLICY_STATUS_LABELS.published);
    expect(cell).toHaveTextContent(POLICY_PAGE_COPY.draftBadge);
  });

  it('a retired policy shows its state', async () => {
    h.list.mockResolvedValue(ok([{ ...ROW, status: 'retired', retiredAt: '2026-11-20T00:00:00Z' }]));
    render(await PoliciesSettingsPage());
    expect(within(screen.getAllByRole('row')[1]!).getAllByRole('cell')[2]).toHaveTextContent(
      POLICY_STATUS_LABELS.retired,
    );
  });

  it('a title is drawn as text only', async () => {
    h.list.mockResolvedValue(ok([{ ...ROW, title: '<b>Bold</b> [x](https://example.test)' }]));
    render(await PoliciesSettingsPage());
    const link = screen.getByRole('link', { name: '<b>Bold</b> [x](https://example.test)' });
    expect(link.querySelector('b')).toBeNull();
  });

  it('nothing yet: the empty-state words, no table, and the new-policy controls still there', async () => {
    h.list.mockResolvedValue(ok([]));
    render(await PoliciesSettingsPage());
    expect(screen.getByText(POLICY_PAGE_COPY.noPoliciesAdmin)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('link', { name: POLICY_PAGE_COPY.blank })).toBeInTheDocument();
  });

  it('a list that could not be read says so with Try again, never "no policies"', async () => {
    h.list.mockResolvedValue({ state: 'could_not_check' });
    render(await PoliciesSettingsPage());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeInTheDocument();
    expect(screen.queryByText(POLICY_PAGE_COPY.noPoliciesAdmin)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('the page explains what an acknowledgement records and the automatic reminders', async () => {
    render(await PoliciesSettingsPage());
    expect(screen.getByText(POLICY_ADMIN_COPY.whatItRecords)).toBeInTheDocument();
    expect(screen.getByText(POLICY_ADMIN_COPY.automaticReminders)).toBeInTheDocument();
  });
});
