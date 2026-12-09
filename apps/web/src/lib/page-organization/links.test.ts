// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPageOrganization,
  currentPageOrganization,
  installPageOrganizationLinks,
  type LinkHost,
  pausePageOrganization,
  setPageOrganization,
} from './client';
import { PAGE_ORGANIZATION_PARAM } from './header';

/**
 * A link or a window a dashboard page opens to the app's own /api routes (a
 * report file, an export, a print page) is loaded by the browser itself, not
 * through fetch, so it cannot carry the page organization header. The page
 * writes the organization it was drawn for into the address instead, at the
 * moment the link is used (pressed, opened in a new tab, copied, dragged) or
 * the window is opened, and the server compares it exactly as it compares the
 * header. Every other link and window is left as it is. Made-up ids.
 */

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

type OpenCall = {
  url: string | URL | undefined;
  target?: string;
  features?: string;
  self: unknown;
};

/** The real document, with a recording window.open, so nothing is opened. */
function fakeHost(): { host: LinkHost; opened: OpenCall[]; answer: object } {
  const opened: OpenCall[] = [];
  const answer = {};
  const host = {
    document,
    location: { origin: window.location.origin, href: window.location.href },
    open: function (this: unknown, url?: string | URL, target?: string, features?: string) {
      opened.push({ url, target, features, self: this });
      return answer as Window;
    } as typeof window.open,
  };
  return { host, opened, answer };
}

/** One link on the page; every press is stopped after the page's own listeners, so nothing navigates. */
function link(href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
  const a = document.createElement('a');
  a.setAttribute('href', href);
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  a.textContent = 'Download';
  document.body.appendChild(a);
  return a;
}

function press(el: Element, type = 'click'): void {
  const init = { bubbles: true, cancelable: true, button: type === 'auxclick' ? 1 : 0 };
  const event =
    type === 'pointerdown'
      ? new PointerEvent(type, init)
      : type === 'dragstart'
        ? new Event(type, init)
        : new MouseEvent(type, init);
  el.dispatchEvent(event);
}

const stop = (e: Event) => e.preventDefault();

let installed: ReturnType<typeof fakeHost>;

beforeEach(() => {
  document.body.replaceChildren();
  document.addEventListener('click', stop);
  document.addEventListener('auxclick', stop);
  installed = fakeHost();
  installPageOrganizationLinks(installed.host);
});

afterEach(() => {
  document.removeEventListener('click', stop);
  document.removeEventListener('auxclick', stop);
  clearPageOrganization(currentPageOrganization() ?? '');
});

describe('a link to an /api file', () => {
  it.each(['click', 'pointerdown', 'auxclick', 'contextmenu', 'dragstart'])(
    'names the page organization when it is used (%s), and keeps the rest of the address',
    (type) => {
      setPageOrganization(ORG_A);
      const a = link('/api/reports/dead-stock/csv?days=30');
      press(a, type);
      expect(a.getAttribute('href')).toBe(
        `/api/reports/dead-stock/csv?days=30&${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
      );
    },
  );

  it('a press on something inside the link counts as the link', () => {
    setPageOrganization(ORG_A);
    const a = link('/api/orders/export.csv?status=open');
    const icon = document.createElement('span');
    a.appendChild(icon);
    press(icon);
    expect(a.getAttribute('href')).toBe(
      `/api/orders/export.csv?status=open&${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });

  it('a link with no query, one with a hash, and an absolute one on this origin', () => {
    setPageOrganization(ORG_A);
    const plain = link('/api/reports/reorder-forecast/csv');
    const hashed = link('/api/purchase-orders/made-up/pdf#page=2');
    const absolute = link(`${window.location.origin}/api/orders/export.pdf?status=all`);
    for (const a of [plain, hashed, absolute]) press(a);
    expect(plain.getAttribute('href')).toBe(
      `/api/reports/reorder-forecast/csv?${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
    expect(hashed.getAttribute('href')).toBe(
      `/api/purchase-orders/made-up/pdf?${PAGE_ORGANIZATION_PARAM}=${ORG_A}#page=2`,
    );
    expect(absolute.getAttribute('href')).toBe(
      `/api/orders/export.pdf?status=all&${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });

  it('names the organization the page is drawn for NOW: a link used again after a redraw for another one follows it', () => {
    setPageOrganization(ORG_A);
    const a = link('/api/reports/shrinkage/csv?days=30');
    press(a);
    clearPageOrganization(ORG_A);
    setPageOrganization(ORG_B);
    press(a);
    expect(a.getAttribute('href')).toBe(
      `/api/reports/shrinkage/csv?days=30&${PAGE_ORGANIZATION_PARAM}=${ORG_B}`,
    );
  });

  it('with no page organization (outside the dashboard, or while switching) it names none, as before', () => {
    const untouched = link('/api/reports/dead-stock/csv?days=30');
    press(untouched);
    expect(untouched.getAttribute('href')).toBe('/api/reports/dead-stock/csv?days=30');

    setPageOrganization(ORG_A);
    const used = link('/api/reports/dead-stock/csv?days=30');
    press(used);
    const resume = pausePageOrganization();
    press(used);
    expect(used.getAttribute('href')).toBe('/api/reports/dead-stock/csv?days=30');
    resume();
  });

  it('every other link is left exactly as it is', () => {
    setPageOrganization(ORG_A);
    const others = [
      '/dashboard/reports/dead-stock?days=30',
      'https://files.example.test/api/made-up.csv',
      '/orders/sign/made-up-token',
      '/r/made-up-token',
      'mailto:someone@example.test',
      '#section',
      '/apiary',
    ].map((href) => link(href));
    for (const a of others) press(a);
    expect(others.map((a) => a.getAttribute('href'))).toEqual([
      '/dashboard/reports/dead-stock?days=30',
      'https://files.example.test/api/made-up.csv',
      '/orders/sign/made-up-token',
      '/r/made-up-token',
      'mailto:someone@example.test',
      '#section',
      '/apiary',
    ]);
  });

  it("a link the page's own click handler takes over still sees the address with the organization in it", () => {
    setPageOrganization(ORG_A);
    const a = link('/api/v1/reports/book-order-totals/export?format=csv', { download: '' });
    let seen: string | null = null;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      seen = (e.currentTarget as HTMLAnchorElement).getAttribute('href');
    });
    press(a);
    expect(seen).toBe(
      `/api/v1/reports/book-order-totals/export?format=csv&${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });
});

describe('a window the page opens to an /api file', () => {
  it('names the page organization, and keeps the target, the features and the answer', () => {
    setPageOrganization(ORG_A);
    const got = installed.host.open(
      '/api/orders/made-up/pick-slip.pdf',
      '_blank',
      'noopener,noreferrer',
    );
    expect(got).toBe(installed.answer);
    expect(installed.opened).toEqual([
      {
        url: `/api/orders/made-up/pick-slip.pdf?${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
        target: '_blank',
        features: 'noopener,noreferrer',
        self: installed.host,
      },
    ]);
  });

  it('an address given as a URL on this origin is named the same way', () => {
    setPageOrganization(ORG_A);
    installed.host.open(new URL('/api/cycle-counts/made-up/pdf', window.location.origin), '_blank');
    expect(installed.opened[0]?.url).toBe(
      `/api/cycle-counts/made-up/pdf?${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });

  it('every other window is opened exactly as asked', () => {
    setPageOrganization(ORG_A);
    const url = new URL('https://outlook.example.test/compose?to=x');
    installed.host.open('/orders/sign/made-up-token', '_blank', 'noopener');
    installed.host.open(url, '_blank');
    installed.host.open('blob:https://app.example.test/made-up#t=1', '_blank');
    installed.host.open('', '_blank');
    installed.host.open();
    expect(installed.opened.map((c) => c.url)).toEqual([
      '/orders/sign/made-up-token',
      url,
      'blob:https://app.example.test/made-up#t=1',
      '',
      undefined,
    ]);
  });

  it('with no page organization it opens the address as asked', () => {
    installed.host.open('/api/orders/made-up/pick-slip.pdf', '_blank');
    expect(installed.opened[0]?.url).toBe('/api/orders/made-up/pick-slip.pdf');
  });
});

describe('installing', () => {
  it('installed twice, a link is still named once and a window opened once', () => {
    installPageOrganizationLinks(installed.host);
    setPageOrganization(ORG_A);
    const a = link('/api/reports/dead-stock/csv');
    press(a);
    expect(a.getAttribute('href')).toBe(
      `/api/reports/dead-stock/csv?${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
    installed.host.open('/api/reports/dead-stock/pdf');
    expect(installed.opened).toHaveLength(1);
    expect(installed.opened[0]?.url).toBe(
      `/api/reports/dead-stock/pdf?${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });

  it('with no window (the server render of a client component) it does nothing and does not throw', () => {
    const spy = vi.fn();
    expect(() => installPageOrganizationLinks(undefined)).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
});
