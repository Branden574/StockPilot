import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { POLICY_ADMIN_COPY, POLICY_PAGE_COPY, POLICY_STARTERS } from '@stockpilot/core';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  mfaRequired: false,
  mfaSatisfied: true,
  mfaEnrolled: false,
  seat: 'member' as 'member' | 'support' | 'unknown',
  constructed: vi.fn(),
  seatCall: vi.fn(),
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
vi.mock('@/components/auth/step-up-modal', () => ({ useStepUp: () => ({ ensure: vi.fn(), modal: null }) }));
vi.mock('@/server/actions/policies', () => ({
  savePolicyDraftAction: vi.fn(),
  publishPolicyAction: vi.fn(),
  discardPolicyDraftAction: vi.fn(),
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
      async seat() {
        h.seatCall();
        return h.seat;
      }
    },
  };
});

import NewPolicyPage from './page';

const sp = (v: Record<string, string | string[] | undefined> = {}) => ({ searchParams: Promise.resolve(v) });

beforeEach(() => {
  h.role = 'admin';
  h.mfaRequired = false;
  h.mfaSatisfied = true;
  h.mfaEnrolled = false;
  h.seat = 'member';
  h.constructed.mockReset();
  h.seatCall.mockReset();
});

describe('who may open the page', () => {
  it.each(['manager', 'staff', 'viewer'])('a %s is sent to Settings before anything is read', async (role) => {
    h.role = role;
    await expect(NewPolicyPage(sp())).rejects.toThrow('REDIRECT /dashboard/settings');
    expect(h.constructed).not.toHaveBeenCalled();
  });

  it('an admin who owes an authenticator is sent to set-up', async () => {
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    await expect(NewPolicyPage(sp())).rejects.toThrow(`REDIRECT ${AUTHENTICATOR_SET_UP_URL}`);
    expect(h.constructed).not.toHaveBeenCalled();
  });

  it('an admin who must step up is sent to the code page, coming back to this page', async () => {
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    h.mfaEnrolled = true;
    await expect(NewPolicyPage(sp())).rejects.toThrow(
      `REDIRECT /signin/mfa?redirect=${encodeURIComponent('/dashboard/settings/policies/new')}`,
    );
  });

  it.each(['owner', 'admin'])('a %s sees the editor', async (role) => {
    h.role = role;
    render(await NewPolicyPage(sp()));
    expect(screen.getByRole('heading', { level: 1, name: POLICY_ADMIN_COPY.newPolicy })).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toBeInTheDocument();
  });
});

describe('what the editor starts with', () => {
  it('from a blank page: empty title and text, kind Other, and no starter badge', async () => {
    render(await NewPolicyPage(sp()));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Policy text') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe('other');
    expect(screen.queryByText(POLICY_PAGE_COPY.starterBadge)).toBeNull();
    expect(screen.getByText(POLICY_PAGE_COPY.previewEmpty)).toBeInTheDocument();
  });

  it.each(POLICY_STARTERS.map((s) => [s.kind, s] as const))(
    'from the %s starter: its title, text and kind, marked as a starting point, not legal advice',
    async (_kind, starter) => {
      render(await NewPolicyPage(sp({ starter: starter.kind })));
      expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(starter.title);
      expect((screen.getByLabelText('Policy text') as HTMLTextAreaElement).value).toBe(starter.body);
      expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe(starter.kind);
      // in the page's subline and as the editor's badge for the note still in the text
      expect(screen.getAllByText(POLICY_PAGE_COPY.starterBadge).length).toBeGreaterThanOrEqual(2);
    },
  );

  it.each([['nonsense'], ['__proto__'], [['acceptable_use', 'data_handling']], [undefined]])(
    'a starter that is not one of the two (%j) is a blank page',
    async (value) => {
      render(await NewPolicyPage(sp({ starter: value })));
      expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
      expect(screen.queryByText(POLICY_PAGE_COPY.starterBadge)).toBeNull();
    },
  );

  it('nothing is saved by opening it: no Publish, Discard, or Delete before the first save', async () => {
    render(await NewPolicyPage(sp()));
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.saveDraft })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.discardDraft })).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.deletePolicy })).toBeNull();
  });
});

describe('a seat that may not write', () => {
  it('a support (act-as) seat: the read-only notice and no editor, no Save', async () => {
    h.seat = 'support';
    render(await NewPolicyPage(sp({ starter: POLICY_STARTERS[0]!.kind })));
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_ADMIN_COPY.actAsReadOnly);
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByLabelText('Policy text')).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.saveDraft })).toBeNull();
  });

  it('a seat that could not be read: its own words and no editor', async () => {
    h.seat = 'unknown';
    render(await NewPolicyPage(sp()));
    expect(screen.getByRole('note')).toHaveTextContent(POLICY_PAGE_COPY.seatUnknown);
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.saveDraft })).toBeNull();
  });
});
