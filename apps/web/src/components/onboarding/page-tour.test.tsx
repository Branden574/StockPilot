/**
 * The tour state is read once per browser session per user (2026-09-22).
 *
 * Every <PageTour> used to call getTourStateAction on mount, so every page
 * view paid a Server Action (3x get_request_context + auth/v1/user +
 * user_onboarding) just to decide whether to show a "take a tour?" card,
 * while calls from our servers to Supabase stall 1-8 s at its entry point on
 * 3-5% of weekday-daytime calls. These tests pin the cache's contract:
 * one read per user, updated locally only after the server confirms an
 * outcome, never shared across users, and never keeping a failed read.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TourStateRead, TourOutcomeResult } from '@/lib/onboarding/actions';
import { DASHBOARD_TOUR } from '@/lib/onboarding/tours';
import type { TourDefinition } from '@/lib/onboarding/types';

const h = vi.hoisted(() => ({
  getTourState: vi.fn(),
  recordOutcome: vi.fn(),
}));

vi.mock('@/lib/onboarding/actions', () => ({
  getTourStateAction: () => h.getTourState(),
  recordTourOutcomeAction: (input: unknown) => h.recordOutcome(input),
}));

vi.mock('@/lib/analytics', () => ({ capture: vi.fn() }));

import { SessionUserProvider } from '@/components/dashboard/session-user';
import { forgetTourState } from '@/lib/onboarding/tour-state-cache';

import { PageTour } from './page-tour';

const TOUR: TourDefinition = {
  id: 'items-page',
  version: 2,
  name: 'Items',
  steps: [{ title: 'Welcome', body: 'Hello' }],
};

const OFFER = 'New here? Take a quick tour.';

function readFor(userId: string, over: Partial<TourStateRead> = {}): TourStateRead {
  return { ok: true, userId, completed: {}, dismissed: {}, ...over } as TourStateRead;
}

const FAILED: TourStateRead = { ok: false, userId: null, completed: {}, dismissed: {} };

/** Mounts one page view, lets the read settle, and reports whether it offered. */
async function pageView(userId: string | null): Promise<{ offered: boolean; unmount: () => void }> {
  const ui = <PageTour tour={TOUR} />;
  const view = render(userId ? <SessionUserProvider userId={userId}>{ui}</SessionUserProvider> : ui);
  await act(async () => {});
  return { offered: screen.queryByText(OFFER) !== null, unmount: view.unmount };
}

beforeEach(() => {
  forgetTourState();
  h.getTourState.mockReset();
  h.recordOutcome.mockReset();
  h.getTourState.mockImplementation(async () => readFor('user-a'));
  h.recordOutcome.mockImplementation(
    async (): Promise<TourOutcomeResult> => ({ ok: true, userId: 'user-a' }),
  );
});

describe('PageTour tour-state reads', () => {
  it('5 page views by the same person make ONE server read', async () => {
    for (let i = 0; i < 5; i++) {
      const view = await pageView('user-a');
      expect(view.offered).toBe(true);
      view.unmount();
    }
    expect(h.getTourState).toHaveBeenCalledTimes(1);
  });

  it('an outcome the server confirmed is seen by later page views without a re-read', async () => {
    const first = await pageView('user-a');
    expect(first.offered).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    await act(async () => {});
    expect(h.recordOutcome).toHaveBeenCalledWith({
      tourId: 'items-page',
      version: 2,
      outcome: 'dismissed',
    });
    first.unmount();

    const later = await pageView('user-a');
    expect(later.offered).toBe(false);
    expect(h.getTourState).toHaveBeenCalledTimes(1);
  });

  it('an outcome the server did NOT record is not applied locally (the tour is offered again)', async () => {
    h.recordOutcome.mockImplementation(async (): Promise<TourOutcomeResult> => ({ ok: false }));
    const first = await pageView('user-a');
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    await act(async () => {});
    first.unmount();

    const later = await pageView('user-a');
    expect(later.offered).toBe(true);
    expect(h.getTourState).toHaveBeenCalledTimes(1);
  });

  it('a different user reads their own state (never the previous person\'s)', async () => {
    h.getTourState.mockImplementationOnce(async () =>
      readFor('user-a', { dismissed: { 'items-page': { v: 2 } } }),
    );
    const a = await pageView('user-a');
    expect(a.offered).toBe(false);
    a.unmount();

    h.getTourState.mockImplementationOnce(async () => readFor('user-b'));
    const b = await pageView('user-b');
    expect(b.offered).toBe(true);
    b.unmount();

    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });

  it('a read the server made for a DIFFERENT user than the key is not kept', async () => {
    // Someone signed in as user-b in another tab; this tab still renders
    // user-a. Nothing may be filed under user-a from that answer.
    h.getTourState.mockImplementationOnce(async () => readFor('user-b'));
    const first = await pageView('user-a');
    expect(first.offered).toBe(false);
    first.unmount();

    await pageView('user-a');
    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });

  it('a failed read offers nothing, is not kept, and is retried on the next page view', async () => {
    h.getTourState.mockImplementationOnce(async () => FAILED);
    const first = await pageView('user-a');
    expect(first.offered).toBe(false);
    first.unmount();

    const second = await pageView('user-a');
    expect(second.offered).toBe(true);
    expect(h.getTourState).toHaveBeenCalledTimes(2);

    // Now that a read worked, it is kept.
    second.unmount();
    await pageView('user-a');
    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });

  it('a REJECTED read (network, a tab one deployment behind) is observed, not kept, and retried', async () => {
    h.getTourState.mockImplementationOnce(async () => {
      throw new Error('Failed to find Server Action');
    });
    const first = await pageView('user-a');
    expect(first.offered).toBe(false);
    first.unmount();

    const second = await pageView('user-a');
    expect(second.offered).toBe(true);
    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });

  it('sign-out (forgetTourState) makes the next page view read again', async () => {
    const first = await pageView('user-a');
    first.unmount();
    forgetTourState();
    await pageView('user-a');
    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });

  it('outside the dashboard shell (no user to key by) nothing is cached', async () => {
    const first = await pageView(null);
    expect(first.offered).toBe(true);
    first.unmount();
    await pageView(null);
    expect(h.getTourState).toHaveBeenCalledTimes(2);
  });
});

/**
 * A step spotlights its target in the PAGE when the shell has a match too.
 * The sidebar and the top bar come before `main` in the document, so the first
 * match alone could be a shell control. Review of 2026-10-18: the Navigation
 * tour's "Hide what you do not use" step (`button[aria-label^="Hide "], …`,
 * lib/onboarding/tours.ts) spotlit the top bar's "Hide sidebar" instead of
 * the editor's eye toggles.
 */
describe('PageTour step targets', () => {
  /** Starts a one-step tour from its pill and returns where the spotlight was cut out. */
  async function spotlight(target: string, shell: React.ReactNode, page: React.ReactNode) {
    const tour: TourDefinition = {
      id: 'nav-settings',
      version: 1,
      name: 'Navigation & labels',
      steps: [{ target, title: 'Hide what you do not use', body: 'The eye toggle.' }],
    };
    render(
      <SessionUserProvider userId="user-a">
        {shell}
        <main>{page}</main>
        <PageTour tour={tour} />
      </SessionUserProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Start the Navigation & labels tour' }));
    await act(async () => {});
    const hole = document.querySelector<HTMLElement>(
      '[data-tour-open][aria-live] > div[aria-hidden]',
    );
    if (!hole) throw new Error('no spotlight');
    return hole;
  }

  /** Gives an element a box, so the spotlight's position says which one it is. */
  function placed(el: HTMLElement | null, top: number) {
    if (!el) return;
    el.getBoundingClientRect = () =>
      ({
        top,
        left: 40,
        width: 32,
        height: 32,
        bottom: top + 32,
        right: 72,
        x: 40,
        y: top,
      }) as DOMRect;
    el.scrollIntoView = vi.fn();
  }

  it("prefers the page's match over the top bar's (the Navigation tour's eye toggle)", async () => {
    let bar: HTMLElement | null = null;
    let eye: HTMLElement | null = null;
    const hole = await spotlight(
      'button[aria-label^="Hide "], button[aria-label^="Show "]',
      <header>
        <button
          type="button"
          aria-label="Hide sidebar"
          ref={(el) => {
            bar = el;
            placed(el, 10);
          }}
        />
      </header>,
      <button
        type="button"
        aria-label="Hide Items"
        ref={(el) => {
          eye = el;
          placed(el, 300);
        }}
      />,
    );
    expect(hole.style.top).toBe('294px'); // the eye toggle's top, less the 6px margin
    expect(eye!.scrollIntoView).toHaveBeenCalled();
    expect(bar!.scrollIntoView).not.toHaveBeenCalled();
  });

  it("a target only the shell has is still found (the Overview tour's sidebar steps)", async () => {
    let items: HTMLElement | null = null;
    const hole = await spotlight(
      '#dashboard-sidebar nav a[href="/dashboard/inventory"]',
      <aside id="dashboard-sidebar">
        <nav>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a fixture the tour selector matches; nothing follows it */}
          <a
            href="/dashboard/inventory"
            ref={(el) => {
              items = el;
              placed(el, 120);
            }}
          >
            Items
          </a>
        </nav>
      </aside>,
      <h1>Overview</h1>,
    );
    expect(hole.style.top).toBe('114px');
    expect(items!.scrollIntoView).toHaveBeenCalled();
  });
});

describe('PageTour at phone width (the sidebar is not drawn)', () => {
  /** A hidden element has an empty box (display: none), as the closed sidebar has at 390 px. */
  function boxed(el: HTMLElement | null, drawn: boolean) {
    if (!el) return;
    const w = drawn ? 120 : 0;
    el.getBoundingClientRect = () =>
      ({ top: 20, left: 20, width: w, height: w, bottom: 20 + w, right: 20 + w, x: 20, y: 20 }) as DOMRect;
    el.scrollIntoView = vi.fn();
  }

  async function runDashboardTour(sidebarDrawn: boolean) {
    render(
      <SessionUserProvider userId="user-a">
        <aside id="dashboard-sidebar" ref={(el) => boxed(el, sidebarDrawn)}>
          <nav>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a fixture the tour selector matches; nothing follows it */}
            <a href="/dashboard/inventory" ref={(el) => boxed(el, sidebarDrawn)}>
              Items
            </a>
          </nav>
        </aside>
        <main>
          <h1>Overview</h1>
        </main>
        <PageTour tour={DASHBOARD_TOUR} />
      </SessionUserProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Start the Dashboard tour' }));
    await act(async () => {});
  }

  async function next() {
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });
  }

  it('skips the sidebar steps when the sidebar has no box', async () => {
    await runDashboardTour(false);
    expect(screen.getByText('Your home base')).toBeInTheDocument();
    await next();
    expect(screen.queryByText('Everything lives here')).toBeNull();
    expect(screen.queryByText('Items', { selector: 'h2, h3, p, div' })).toBeNull();
    expect(screen.getByText('Tours everywhere')).toBeInTheDocument();
  });

  it('still shows the sidebar steps when the sidebar is drawn', async () => {
    await runDashboardTour(true);
    await next();
    expect(screen.getByText('Everything lives here')).toBeInTheDocument();
  });
});

/**
 * THE TOUR TRIGGER IS THE SHARED GHOST BUTTON (DESIGN-SPEC 6.21 draws "Tour"
 * as a ghost button; P2.6 review). It sits in the page header's tour slot
 * beside 32 px actions, and as a hand-drawn 28 px button it had no 44 px
 * target where a finger is the pointer. As the small ghost Button it gets the
 * Button's invisible 44 x 44 hit area below sm and on coarse pointers, and it
 * keeps its words, its name and what it does.
 */
describe('the Tour trigger', () => {
  async function mountTour() {
    render(
      <SessionUserProvider userId="user-a">
        <PageTour tour={TOUR} />
      </SessionUserProvider>,
    );
    await act(async () => {});
    return screen.getByRole('button', { name: 'Start the Items tour' });
  }
  const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

  // Mutation caught: the trigger drawn by hand again (no touch target), or a
  // different Button size or variant.
  it('is the small ghost Button, with the 44 px touch target below sm and on coarse pointers', async () => {
    const trigger = await mountTour();
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('type', 'button');
    expect(trigger).toHaveTextContent(/^Tour$/);
    expect(classesOf(trigger)).toEqual(
      expect.arrayContaining([
        // size sm and the ghost variant's hover
        'h-7',
        'px-2.5',
        'hover:bg-muted',
        // the Button's hit area: 44 x 44, present below sm and on coarse pointers
        'before:min-h-11',
        'before:min-w-11',
        "max-sm:before:content-['']",
        "pointer-coarse:before:content-['']",
        // the quiet look the tour slot drew: muted words at 400, a 14 px glyph
        'text-muted-foreground',
        'font-normal',
        '[&_svg]:size-3.5',
      ]),
    );
    expect(classesOf(trigger)).not.toContain('font-medium');
    expect(classesOf(trigger)).not.toContain('[&_svg]:size-4');
  });

  it('still starts the tour from its first step', async () => {
    const trigger = await mountTour();
    fireEvent.click(trigger);
    await act(async () => {});
    expect(screen.getByRole('dialog', { name: 'Welcome' })).toBeInTheDocument();
  });

  // The offer and the step card float over the page; P2.2's floating surfaces
  // draw the stronger hairline (in dark the structural one is about 1.13:1
  // against a card). Mutation caught: either card back on the plain border.
  it('the offer and the step card draw the stronger hairline of a floating surface', async () => {
    const trigger = await mountTour();
    const offer = screen.getByRole('dialog', { name: 'Items tour offer' });
    expect(classesOf(offer)).toEqual(expect.arrayContaining(['border', 'border-line-strong']));
    fireEvent.click(trigger);
    await act(async () => {});
    const card = screen.getByRole('dialog', { name: 'Welcome' });
    expect(classesOf(card)).toEqual(expect.arrayContaining(['border', 'border-line-strong']));
  });
});
