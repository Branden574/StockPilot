import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The page that says a return link is not active offers "Email me a new link"
 * (docket S24), the same button and the same words for every closed door.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers({ 'x-real-ip': '203.0.113.9' })) }));
const limit = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: limit.allowed, count: 1, resetAt: Date.now() + 1000 })),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ tag: 'admin' }) }));
const loadSheet = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown> => null));
vi.mock('@/server/services/returns-requester', () => ({ loadRequesterReturnSheet: loadSheet }));
vi.mock('@/lib/returns/exchange-switch', () => ({ exchangeCreateEnabled: () => true }));

import RequesterReturnPage from './page';

const UNKNOWN = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  limit.allowed = true;
  loadSheet.mockClear();
});

describe('the dead-end page', () => {
  it('offers the button for a code the page cannot open, with the 90-day rule in plain words', async () => {
    render(await RequesterReturnPage({ params: Promise.resolve({ token: UNKNOWN }) }));
    expect(screen.getByRole('heading', { level: 1, name: "This return link isn't active" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a new link' })).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/opens for 90 days after it is sent/);
  });

  it('the page gives no sign of whether the code exists: a stored-but-expired code and an unknown one read the same', async () => {
    // Both reach the page as "no sheet" (the lookup answers null for each).
    const first = render(await RequesterReturnPage({ params: Promise.resolve({ token: UNKNOWN }) }));
    const a = first.container.innerHTML;
    first.unmount();
    const second = render(await RequesterReturnPage({ params: Promise.resolve({ token: '44444444-4444-4444-8444-444444444444' }) }));
    expect(second.container.innerHTML).toBe(a);
  });

  it('a live sheet has no such button', async () => {
    loadSheet.mockResolvedValueOnce({
      orderNumber: 'SO-000103', requesterName: 'Dana Smith', exchangesEnabled: false, lines: [], tracking: [],
    });
    render(await RequesterReturnPage({ params: Promise.resolve({ token: UNKNOWN }) }));
    expect(screen.queryByRole('button', { name: 'Email me a new link' })).toBeNull();
  });
});
