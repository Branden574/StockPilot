import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_KIND_LABELS,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  policyAgreedVersionNote,
  policyCorrectedOnLine,
  policyYouAcknowledgedVersion,
} from '@stockpilot/core';

import { policyMemberPath } from '@/lib/policies/policy-links';
import type { MemberPolicyRow, PolicySeat, PolicyTextView } from '@/server/services/policies';

const h = vi.hoisted(() => ({
  text: null as unknown,
  list: null as unknown,
  seat: 'member' as string,
  textCalls: [] as unknown[][],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({ timezone: 'UTC' })),
}));
vi.mock('@/components/policies/acknowledge-button', async () => {
  const React = await import('react');
  const { POLICY_MEMBER_COPY: copy } = await import('@stockpilot/core');
  return {
    AcknowledgeButton: (props: Record<string, unknown>) =>
      React.createElement('button', { type: 'button', 'data-ack-props': JSON.stringify(props) }, copy.agreeButton),
  };
});
vi.mock('@/server/services/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ServiceError: real.ServiceError,
    withContext: vi.fn(async () => ({ organizationId: 'org-1', userId: 'u1', role: 'staff' })),
  };
});
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: class {
    async text(...args: unknown[]) {
      h.textCalls.push(args);
      if (h.text instanceof Error) throw h.text;
      return h.text;
    }
    list() {
      return Promise.resolve(h.list);
    }
    seat() {
      return Promise.resolve(h.seat);
    }
  },
}));

import { ServiceError } from '@/server/services/context';

import PolicyPage from './page';

const POLICY_ID = '00000000-0000-4000-8000-000000000001';
const MARKS_31 = '͸'.repeat(31);
const MARKS_30 = '͸'.repeat(30);

function text(over: Partial<PolicyTextView> = {}): PolicyTextView {
  return {
    policyId: POLICY_ID,
    organizationId: 'org-1',
    kind: 'acceptable_use',
    status: 'published',
    currentVersionNumber: 2,
    versionId: 'version-id-2',
    versionNumber: 2,
    isCurrent: true,
    needsAcknowledgement: true,
    acknowledgementRound: 1,
    title: 'Sample house rules',
    body: '# Rules\nBe kind.\n\n- one\n- two',
    textHash: 'hash-2',
    publishedAt: '2026-11-03T12:00:00Z',
    myAcknowledgement: null,
    acknowledgedInCurrentRound: false,
    acknowledgedVersionNumber: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    owed: true,
    ...over,
  };
}

function listRow(over: Partial<MemberPolicyRow> = {}): MemberPolicyRow {
  return {
    policyId: POLICY_ID,
    kind: 'acceptable_use',
    status: 'published',
    title: 'Sample house rules',
    versionId: 'version-id-2',
    versionNumber: 2,
    needsAcknowledgement: true,
    publishedAt: '2026-11-03T12:00:00Z',
    roundPublishedAt: '2026-11-03T12:00:00Z',
    textHash: 'hash-2',
    acknowledged: false,
    owed: true,
    acknowledgedAt: null,
    acknowledgedVersionNumber: null,
    acknowledgedMethod: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    myAcknowledgements: [],
    ...over,
  };
}

async function draw(opts: {
  text?: PolicyTextView | 'could_not_check' | Error;
  list?: MemberPolicyRow[] | 'could_not_check';
  seat?: PolicySeat;
  version?: string | string[];
  id?: string;
}) {
  const t = opts.text ?? text();
  h.text =
    t instanceof Error ? t : t === 'could_not_check' ? { state: 'could_not_check' } : { state: 'ok', value: t };
  const l = opts.list ?? [listRow()];
  h.list = l === 'could_not_check' ? { state: 'could_not_check' } : { state: 'ok', value: l };
  h.seat = opts.seat ?? 'member';
  const ui = await PolicyPage({
    params: Promise.resolve({ id: opts.id ?? POLICY_ID }),
    searchParams: Promise.resolve(opts.version === undefined ? {} : { version: opts.version }),
  });
  return render(ui);
}

const button = () => screen.queryByRole('button', { name: POLICY_MEMBER_COPY.agreeButton });

beforeEach(() => {
  h.textCalls = [];
});
afterEach(() => cleanup());

describe('policy page: the words', () => {
  it('shows the title, the kind and version, and the body as headings, lists and paragraphs', async () => {
    await draw({});
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sample house rules');
    expect(screen.getByText(new RegExp(`${POLICY_KIND_LABELS.acceptable_use} · Version 2 · Nov 3, 2026`))).toBeTruthy();
    const article = screen.getByRole('article');
    expect(within(article).getByRole('heading', { level: 2, name: 'Rules' })).toBeTruthy();
    expect(within(article).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['one', 'two']);
    expect(within(article).getByText('Be kind.')).toBeTruthy();
    expect(screen.getByRole('link', { name: new RegExp(POLICY_PAGE_COPY.backToPolicies) })).toBeTruthy();
  });

  it('draws a hostile body as text only: no anchor, script or image in the article', async () => {
    const body = '<script>alert(1)</script>\n[click](https://example.com)\njavascript:alert(1)\n<img src=x onerror=alert(1)>';
    await draw({ text: text({ body }) });
    const article = screen.getByRole('article');
    for (const literal of body.split('\n')) expect(article.textContent).toContain(literal);
    expect(article.querySelector('a, script, img')).toBeNull();
  });

  it('shows the title inside bdi', async () => {
    await draw({ text: text({ title: 'Right-to-left <b>title</b>' }) });
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.querySelector('bdi')?.textContent).toBe('Right-to-left <b>title</b>');
    expect(heading.querySelector('b')).toBeNull();
  });

  it('asks the service for the current text without ?version, and a version number with it', async () => {
    await draw({});
    expect(h.textCalls[0]).toEqual([POLICY_ID, null]);
    await draw({ version: '3' });
    expect(h.textCalls[1]).toEqual([POLICY_ID, 3]);
  });

  it.each(['0', '-1', 'x', '1.5', '1234567', ['2', '3']])('reads ?version=%j as the current text', async (version) => {
    await draw({ version });
    expect(h.textCalls[0]).toEqual([POLICY_ID, null]);
  });
});

describe('policy page: acknowledging', () => {
  it('offers the button to an owed member, with the version and hash of what is shown', async () => {
    await draw({});
    const b = button();
    expect(b).not.toBeNull();
    expect(JSON.parse(b!.getAttribute('data-ack-props')!)).toEqual({
      policyId: POLICY_ID,
      versionId: 'version-id-2',
      versionNumber: 2,
      textHash: 'hash-2',
      title: 'Sample house rules',
    });
  });

  it('shows the acknowledged line and no button to a member who acknowledged', async () => {
    await draw({
      text: text({
        owed: false,
        acknowledgedInCurrentRound: true,
        acknowledgedVersionNumber: 2,
        myAcknowledgement: { acknowledgedAt: '2026-11-05T12:00:00Z', method: 'web' },
      }),
      list: [listRow({ owed: false, acknowledged: true })],
    });
    expect(button()).toBeNull();
    const line = screen.getByRole('region', { name: POLICY_MEMBER_COPY.agreeButton });
    expect(line.textContent).toContain('You acknowledged this on Nov 5, 2026, on the website.');
    expect(line.textContent).toContain(policyYouAcknowledgedVersion(2));
  });

  it('tells a support seat it cannot acknowledge and draws no button', async () => {
    await draw({ seat: 'support' });
    expect(button()).toBeNull();
    expect(screen.getByText(POLICY_PAGE_COPY.supportCannotAcknowledge)).toBeTruthy();
  });

  it('says it could not check when the seat could not be read, with Try again, and no button', async () => {
    await draw({ seat: 'unknown' });
    expect(button()).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeTruthy();
  });

  it('offers no button for a version that is not the current one', async () => {
    await draw({ text: text({ isCurrent: false, owed: true }) });
    expect(button()).toBeNull();
    expect(screen.getByText(POLICY_MEMBER_COPY.notCurrent)).toBeTruthy();
  });
});

describe('policy page: corrections, agreed versions, retired', () => {
  const corrected = text({
    owed: false,
    acknowledgedInCurrentRound: true,
    acknowledgedVersionNumber: 1,
    correctedSinceAcknowledged: true,
    lastCorrectedAt: '2026-11-08T12:00:00Z',
    versionNumber: 2,
    needsAcknowledgement: false,
  });

  it('shows the correction note, its date and a link to the version the member agreed to', async () => {
    await draw({
      text: corrected,
      list: [listRow({ owed: false, acknowledged: true, acknowledgedVersionNumber: 1, acknowledgedAt: '2026-11-05T12:00:00Z', acknowledgedMethod: 'web' })],
    });
    expect(screen.getByText(POLICY_MEMBER_COPY.correctedSince)).toBeTruthy();
    expect(screen.getByText(policyCorrectedOnLine('Nov 8, 2026'))).toBeTruthy();
    const link = screen.getByRole('link', { name: POLICY_MEMBER_COPY.readAgain });
    expect(link.getAttribute('href')).toBe(`${policyMemberPath(POLICY_ID)}?version=1`);
    expect(button()).toBeNull();
  });

  it('shows the agreed-version note and a link to the current text when ?version shows the agreed version', async () => {
    await draw({
      version: '1',
      text: text({
        versionNumber: 1,
        isCurrent: false,
        owed: false,
        acknowledgedInCurrentRound: true,
        acknowledgedVersionNumber: 1,
        correctedSinceAcknowledged: true,
        lastCorrectedAt: '2026-11-08T12:00:00Z',
        myAcknowledgement: { acknowledgedAt: '2026-11-05T12:00:00Z', method: 'phone' },
      }),
    });
    expect(screen.getByText(policyAgreedVersionNote(1))).toBeTruthy();
    const link = screen.getByRole('link', { name: POLICY_PAGE_COPY.readCurrent });
    expect(link.getAttribute('href')).toBe(policyMemberPath(POLICY_ID));
    // The correction note is for the current text, not for the words the member agreed to.
    expect(screen.queryByText(POLICY_MEMBER_COPY.correctedSince)).toBeNull();
    expect(button()).toBeNull();
    expect(screen.getByRole('region', { name: POLICY_MEMBER_COPY.agreeButton }).textContent).toContain(
      'You acknowledged this on Nov 5, 2026, in the phone app.',
    );
  });

  it('shows the retired note, without a link to a current text', async () => {
    await draw({
      text: text({
        status: 'retired',
        owed: false,
        myAcknowledgement: { acknowledgedAt: '2026-11-05T12:00:00Z', method: 'web' },
        acknowledgedVersionNumber: 2,
      }),
      list: [listRow({ status: 'retired', owed: false, acknowledged: true })],
    });
    expect(screen.getAllByText(POLICY_MEMBER_COPY.retiredNote).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: POLICY_PAGE_COPY.readCurrent })).toBeNull();
    expect(button()).toBeNull();
  });

  it('shows no button on a retired policy even when it is owed', async () => {
    await draw({ text: text({ status: 'retired', owed: true }) });
    expect(button()).toBeNull();
    expect(screen.getAllByText(POLICY_MEMBER_COPY.retiredNote).length).toBeGreaterThan(0);
  });
});

describe('policy page: failures', () => {
  it('is Page not found for a service not_found', async () => {
    h.text = new ServiceError('not_found', 'gone');
    h.list = { state: 'ok', value: [] };
    await expect(
      PolicyPage({ params: Promise.resolve({ id: POLICY_ID }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NOT_FOUND');
  });

  it('does not hide other failures', async () => {
    h.text = new ServiceError('internal_error', 'boom');
    h.list = { state: 'ok', value: [] };
    await expect(
      PolicyPage({ params: Promise.resolve({ id: POLICY_ID }), searchParams: Promise.resolve({}) }),
    ).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('is Page not found for an id that is not a uuid, before reading anything', async () => {
    h.text = { state: 'ok', value: text() };
    h.list = { state: 'ok', value: [] };
    await expect(
      PolicyPage({ params: Promise.resolve({ id: 'not-a-uuid' }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NOT_FOUND');
    expect(h.textCalls).toHaveLength(0);
  });

  it('says it could not check, with Try again, when the text could not be read', async () => {
    await draw({ text: 'could_not_check' });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(POLICY_PAGE_COPY.couldNotCheck);
    expect(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.tryAgain })).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    expect(button()).toBeNull();
  });

  it('still shows the policy when only the list could not be read', async () => {
    await draw({ list: 'could_not_check' });
    expect(screen.getByRole('article')).toBeTruthy();
    expect(button()).not.toBeNull();
  });
});

describe('policy page: text this page cannot show in full (review S2)', () => {
  it('offers no button and says why when the body holds a run of 31 marks', async () => {
    await draw({ text: text({ body: `Before ${MARKS_31} after` }) });
    expect(button()).toBeNull();
    expect(screen.getByText(POLICY_PAGE_COPY.cannotShowAllWeb)).toBeTruthy();
  });

  it('offers no button and says why when the title holds a run of 31 marks', async () => {
    await draw({ text: text({ title: `Rules ${MARKS_31}` }) });
    expect(button()).toBeNull();
    expect(screen.getByText(POLICY_PAGE_COPY.cannotShowAllWeb)).toBeTruthy();
  });

  it('offers the button with a run of 30 marks', async () => {
    await draw({ text: text({ body: `Before ${MARKS_30} after` }) });
    expect(button()).not.toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.cannotShowAllWeb)).toBeNull();
  });

  it('offers the button with 30 marks in the title', async () => {
    await draw({ text: text({ title: `Rules ${MARKS_30}` }) });
    expect(button()).not.toBeNull();
    expect(screen.queryByText(POLICY_PAGE_COPY.cannotShowAllWeb)).toBeNull();
  });

  it('does not add the note for a member who has already acknowledged', async () => {
    await draw({
      text: text({
        body: MARKS_31,
        owed: false,
        acknowledgedInCurrentRound: true,
        acknowledgedVersionNumber: 2,
        myAcknowledgement: { acknowledgedAt: '2026-11-05T12:00:00Z', method: 'web' },
      }),
    });
    expect(screen.queryByText(POLICY_PAGE_COPY.cannotShowAllWeb)).toBeNull();
  });
});
