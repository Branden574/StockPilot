import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLICY_PAGE_COPY, policyOwedBanner } from '@stockpilot/core';

import { POLICIES_CHANGED_EVENT, POLICY_MEMBER_PATH, policyMemberPath } from '@/lib/policies/policy-links';

const h = vi.hoisted(() => ({ pathname: '/dashboard' as string | null }));

vi.mock('next/navigation', () => ({ usePathname: () => h.pathname }));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});

import { POLICY_LIST_URL, PolicyOwedBanner, owedOf } from './policy-owed-banner';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

function answer(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const fetchMock = vi.fn();

beforeEach(() => {
  h.pathname = '/dashboard';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('owedOf', () => {
  it('counts the owed policies and names the first', () => {
    expect(
      owedOf({
        policies: [
          { policyId: ID_A, owed: false },
          { policyId: ID_B, owed: true },
          { policyId: 'p3', owed: true },
        ],
      }),
    ).toEqual({ count: 2, firstId: ID_B });
  });

  it('answers zero for a list with nothing owed', () => {
    expect(owedOf({ policies: [] })).toEqual({ count: 0, firstId: null });
    expect(owedOf({ policies: [{ policyId: ID_A, owed: false }] })).toEqual({ count: 0, firstId: null });
  });

  it('ignores rows that are not well formed', () => {
    expect(
      owedOf({ policies: [null, 7, 'x', { owed: true }, { policyId: 5, owed: true }, { policyId: ID_A, owed: 'yes' }] }),
    ).toEqual({ count: 0, firstId: null });
  });

  it.each([[null], [undefined], ['text'], [4], [{}], [{ policies: 'no' }], [{ policies: {} }]])(
    'answers null for %j, which is not an answer',
    (bad) => {
      expect(owedOf(bad)).toBeNull();
    },
  );
});

describe('PolicyOwedBanner: what is drawn', () => {
  it('reads the list from the route the phone reads', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(POLICY_LIST_URL);
  });

  it('links to the one owed policy', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    const words = policyOwedBanner(1);
    const link = await screen.findByRole('link', { name: words.action });
    expect(link.getAttribute('href')).toBe(policyMemberPath(ID_A));
    const note = screen.getByRole('status');
    expect(note.textContent).toContain(words.title);
    expect(note.textContent).toContain(words.body);
  });

  it('links to the list when several are owed', async () => {
    fetchMock.mockResolvedValue(
      answer({
        policies: [
          { policyId: ID_A, owed: true },
          { policyId: ID_B, owed: true },
        ],
      }),
    );
    render(<PolicyOwedBanner organizationId="org-1" />);
    const words = policyOwedBanner(2);
    const link = await screen.findByRole('link', { name: words.action });
    expect(link.getAttribute('href')).toBe(POLICY_MEMBER_PATH);
    expect(screen.getByRole('status').textContent).toContain(words.title);
  });

  it.each([
    ['nothing is owed', () => answer({ policies: [{ policyId: ID_A, owed: false }] })],
    ['the answer is a 403', () => answer({}, 403)],
    ['the answer is a 503', () => answer({}, 503)],
    ['the answer is not a list', () => answer({ nope: true })],
    ['the fetch fails', () => Promise.reject(new Error('offline'))],
  ])('draws nothing when %s', async (_name, make) => {
    fetchMock.mockImplementation(async () => make());
    render(<PolicyOwedBanner organizationId="org-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([POLICY_MEMBER_PATH, `${POLICY_MEMBER_PATH}/${ID_A}`])('is not drawn on %s', async (path) => {
    h.pathname = path;
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('is drawn on a path that only starts like the policies path', async () => {
    h.pathname = `${POLICY_MEMBER_PATH}-other`;
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('reads again when an acknowledgement is saved, and goes away when nothing is owed', async () => {
    fetchMock.mockResolvedValueOnce(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    await screen.findByRole('status');
    fetchMock.mockResolvedValueOnce(answer({ policies: [{ policyId: ID_A, owed: false }] }));
    await act(async () => {
      window.dispatchEvent(new Event(POLICIES_CHANGED_EVENT));
    });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('PolicyOwedBanner: Hide for now', () => {
  it('hides the banner and remembers it for this organization in sessionStorage', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: POLICY_PAGE_COPY.hideBanner }));
    expect(screen.queryByRole('status')).toBeNull();
    const keys = Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)!);
    const mine = keys.filter((k) => k.includes('org-1'));
    expect(mine).toHaveLength(1);
    expect(window.sessionStorage.getItem(mine[0]!)).toBe('1');
  });

  it('stays hidden on a fresh mount for the same organization', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    const first = render(<PolicyOwedBanner organizationId="org-1" />);
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: POLICY_PAGE_COPY.hideBanner }));
    first.unmount();
    render(<PolicyOwedBanner organizationId="org-1" />);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not hide the banner of another organization', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    const first = render(<PolicyOwedBanner organizationId="org-1" />);
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: POLICY_PAGE_COPY.hideBanner }));
    first.unmount();
    render(<PolicyOwedBanner organizationId="org-2" />);
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('still hides for now when the browser keeps nothing', async () => {
    fetchMock.mockResolvedValue(answer({ policies: [{ policyId: ID_A, owed: true }] }));
    render(<PolicyOwedBanner organizationId="org-1" />);
    await screen.findByRole('status');
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: POLICY_PAGE_COPY.hideBanner }));
    } finally {
      spy.mockRestore();
    }
    expect(screen.queryByRole('status')).toBeNull();
  });
});
