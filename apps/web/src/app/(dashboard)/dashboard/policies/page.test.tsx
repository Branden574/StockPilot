import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_KIND_LABELS,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  POLICY_STATUS_LABELS,
} from '@stockpilot/core';

import { policyMemberPath } from '@/lib/policies/policy-links';
import type { MemberPolicyRow, PolicyRead, PolicySeat } from '@/server/services/policies';

const h = vi.hoisted(() => ({
  list: null as unknown,
  seat: 'member' as string,
  timezone: 'UTC' as string | null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
      React.createElement('a', { href, className }, children),
  };
});
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({ timezone: h.timezone })),
}));
vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(async () => ({ organizationId: 'org-1', userId: 'u1', role: 'staff' })),
}));
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: class {
    list() {
      return Promise.resolve(h.list);
    }
    seat() {
      return Promise.resolve(h.seat);
    }
  },
}));

import PoliciesPage from './page';

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function row(over: Partial<MemberPolicyRow> & { policyId: string }): MemberPolicyRow {
  return {
    kind: 'acceptable_use',
    status: 'published',
    title: 'Sample house rules',
    versionId: 'v-1',
    versionNumber: 1,
    needsAcknowledgement: true,
    publishedAt: '2026-11-03T12:00:00Z',
    roundPublishedAt: '2026-11-03T12:00:00Z',
    textHash: 'hash',
    acknowledged: false,
    owed: false,
    acknowledgedAt: null,
    acknowledgedVersionNumber: null,
    acknowledgedMethod: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    myAcknowledgements: [],
    ...over,
  };
}

const ok = (value: MemberPolicyRow[]): PolicyRead<MemberPolicyRow[]> => ({ state: 'ok', value });

async function draw(list: PolicyRead<MemberPolicyRow[]>, seat: PolicySeat = 'member') {
  h.list = list;
  h.seat = seat;
  render(await PoliciesPage());
}

beforeEach(() => {
  h.list = ok([]);
  h.seat = 'member';
  h.timezone = 'UTC';
});
afterEach(() => cleanup());

describe('policies list: could not check', () => {
  it('says so with a Try again button, never "no policies"', async () => {
    await draw({ state: 'could_not_check' });
    expect(screen.getByRole('heading', { level: 1, name: POLICY_MEMBER_COPY.pageTitle })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeTruthy();
    expect(screen.queryByText(POLICY_MEMBER_COPY.noPolicies)).toBeNull();
  });
});

describe('policies list: states', () => {
  it('says there are no policies for an empty list', async () => {
    await draw(ok([]));
    expect(screen.getByText(POLICY_MEMBER_COPY.noPolicies)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('groups owed policies first, with the owed badge', async () => {
    await draw(
      ok([
        row({
          policyId: ID(1),
          title: 'Done policy',
          acknowledged: true,
          acknowledgedAt: '2026-11-05T12:00:00Z',
          acknowledgedMethod: 'web',
          acknowledgedVersionNumber: 1,
        }),
        row({ policyId: ID(2), title: 'Owed policy', owed: true }),
      ]),
    );
    const headings = screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent);
    expect(headings.indexOf(POLICY_PAGE_COPY.listHeadingOwed)).toBe(0);
    expect(headings).toContain(POLICY_PAGE_COPY.listHeadingDone);
    const items = screen.getAllByRole('listitem');
    expect(items[0]!.textContent).toContain('Owed policy');
    expect(items[1]!.textContent).toContain('Done policy');
    expect(within(items[0]!).getByText(POLICY_MEMBER_COPY.owedBadge)).toBeTruthy();
    expect(within(items[0]!).getByText(POLICY_PAGE_COPY.notAcknowledgedYet)).toBeTruthy();
    expect(within(items[1]!).getByText(POLICY_PAGE_COPY.acknowledgedBadge)).toBeTruthy();
    expect(within(items[1]!).queryByText(POLICY_MEMBER_COPY.owedBadge)).toBeNull();
  });

  it('links each policy to its own page and shows its kind and version', async () => {
    await draw(ok([row({ policyId: ID(1), title: 'Owed policy', owed: true, kind: 'data_handling', versionNumber: 4 })]));
    const link = screen.getByRole('link', { name: 'Owed policy' });
    expect(link.getAttribute('href')).toBe(policyMemberPath(ID(1)));
    const item = screen.getByRole('listitem');
    expect(item.textContent).toContain(POLICY_KIND_LABELS.data_handling);
    expect(item.textContent).toContain('Version 4, published Nov 3, 2026.');
  });

  it('shows titles inside bdi, as text only', async () => {
    const title = '<script>alert(1)</script> [x](https://example.com)';
    await draw(ok([row({ policyId: ID(1), title, owed: true })]));
    const link = screen.getByRole('link');
    const bdi = link.querySelector('bdi');
    expect(bdi).not.toBeNull();
    expect(bdi!.textContent).toBe(title);
    expect(document.querySelector('script, img')).toBeNull();
  });

  it('tells a member with everything acknowledged so', async () => {
    await draw(
      ok([
        row({
          policyId: ID(1),
          acknowledged: true,
          acknowledgedAt: '2026-11-05T12:00:00Z',
          acknowledgedMethod: 'phone',
          acknowledgedVersionNumber: 1,
        }),
      ]),
    );
    expect(screen.getByText(POLICY_MEMBER_COPY.noneOwed)).toBeTruthy();
    expect(screen.getByRole('listitem').textContent).toContain('You acknowledged this on Nov 5, 2026, in the phone app.');
  });

  it('shows the corrected badge, the date and the agreed version', async () => {
    await draw(
      ok([
        row({
          policyId: ID(1),
          acknowledged: true,
          acknowledgedAt: '2026-11-05T12:00:00Z',
          acknowledgedMethod: 'web',
          acknowledgedVersionNumber: 2,
          correctedSinceAcknowledged: true,
          lastCorrectedAt: '2026-11-08T12:00:00Z',
        }),
      ]),
    );
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(POLICY_PAGE_COPY.correctedBadge)).toBeTruthy();
    expect(item.textContent).toContain('You acknowledged version 2.');
    expect(item.textContent).toContain('Corrected on Nov 8, 2026.');
  });

  it('puts retired policies in their own group with the retired note', async () => {
    await draw(ok([row({ policyId: ID(1), title: 'Old policy', status: 'retired', acknowledged: true })]));
    expect(screen.getByRole('heading', { level: 2, name: POLICY_PAGE_COPY.listHeadingRetired })).toBeTruthy();
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(POLICY_PAGE_COPY.retiredBadge)).toBeTruthy();
    expect(within(item).getByText(POLICY_MEMBER_COPY.retiredNote)).toBeTruthy();
  });

  it('puts a published policy that is neither owed nor acknowledged under "Published"', async () => {
    await draw(ok([row({ policyId: ID(1), title: 'Plain policy' })]), 'support');
    expect(screen.getByRole('heading', { level: 2, name: POLICY_STATUS_LABELS.published })).toBeTruthy();
    expect(screen.queryByText(POLICY_MEMBER_COPY.noneOwed)).toBeNull();
  });
});

describe('policies list: seat', () => {
  it('shows a support seat the note that it cannot acknowledge', async () => {
    await draw(ok([row({ policyId: ID(1), owed: false })]), 'support');
    expect(screen.getByRole('note').textContent).toBe(POLICY_PAGE_COPY.supportCannotAcknowledge);
  });

  it.each(['member', 'unknown'] as const)('shows no support note to a %s seat', async (seat) => {
    await draw(ok([row({ policyId: ID(1), owed: true })]), seat);
    expect(screen.queryByText(POLICY_PAGE_COPY.supportCannotAcknowledge)).toBeNull();
  });
});

describe('policies list: dates', () => {
  it('says dates in the organization time zone', async () => {
    h.timezone = 'Pacific/Auckland';
    await draw(ok([row({ policyId: ID(1), owed: true, publishedAt: '2026-11-03T12:00:00Z' })]));
    // 12:00 UTC on Nov 3 is Nov 4 in Auckland.
    expect(screen.getByRole('listitem').textContent).toContain('published Nov 4, 2026');
  });
});
