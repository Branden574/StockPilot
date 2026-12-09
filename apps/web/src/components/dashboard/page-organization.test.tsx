import { render } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clearPageOrganization, currentPageOrganization } from '@/lib/page-organization/client';
import { PAGE_ORGANIZATION_HEADER, PAGE_ORGANIZATION_PARAM } from '@/lib/page-organization/header';

import { PageOrganization } from './page-organization';

/**
 * The dashboard layout mounts this once: from then on the tab's Server Action
 * calls and its calls to the app's own /api name the organization the layout
 * was drawn for. Made-up organizations.
 */

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

let sent: Array<{ url: string; organization: string | null }>;
let original: typeof fetch;

beforeEach(() => {
  sent = [];
  original = window.fetch;
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      organization: new Headers(init?.headers).get(PAGE_ORGANIZATION_HEADER),
    });
    return Promise.resolve(new Response('ok'));
  }) as typeof fetch;
});

afterEach(() => {
  window.fetch = original;
  clearPageOrganization(currentPageOrganization() ?? '');
});

describe('PageOrganization', () => {
  it('draws nothing', () => {
    const { container } = render(<PageOrganization organizationId={ORG_A} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('once mounted, a call to /api names the organization the layout was drawn for', async () => {
    render(<PageOrganization organizationId={ORG_A} />);
    expect(currentPageOrganization()).toBe(ORG_A);
    await window.fetch('/api/v1/locations');
    expect(sent).toEqual([{ url: '/api/v1/locations', organization: ORG_A }]);
  });

  it('once mounted, a report file link names the organization when it is pressed', () => {
    render(
      <>
        <PageOrganization organizationId={ORG_A} />
        <a href="/api/reports/dead-stock/csv?days=30">CSV</a>
      </>,
    );
    const a = document.querySelector('a')!;
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener('click', stop);
    try {
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    } finally {
      document.removeEventListener('click', stop);
    }
    expect(a.getAttribute('href')).toBe(
      `/api/reports/dead-stock/csv?days=30&${PAGE_ORGANIZATION_PARAM}=${ORG_A}`,
    );
  });

  it('is in place before any effect of the page below it runs, so a request sent on mount carries it', async () => {
    function SendsOnMount({ how }: { how: 'layout' | 'passive' }) {
      const useAnEffect = how === 'layout' ? React.useLayoutEffect : React.useEffect;
      useAnEffect(() => {
        void window.fetch(`/api/v1/made-up?sent=${how}`);
      }, []);
      return null;
    }
    render(
      <>
        {/* Earlier in the tree than the layout's own element, and deeper. */}
        <div>
          <SendsOnMount how="layout" />
          <SendsOnMount how="passive" />
        </div>
        <PageOrganization organizationId={ORG_A} />
        <SendsOnMount how="layout" />
      </>,
    );
    await Promise.resolve();
    expect(sent).toHaveLength(3);
    expect(sent.every((s) => s.organization === ORG_A)).toBe(true);
  });

  it('drawn again for another organization (after a switch), calls name the new one', async () => {
    const { rerender } = render(<PageOrganization organizationId={ORG_A} />);
    rerender(<PageOrganization organizationId={ORG_B} />);
    expect(currentPageOrganization()).toBe(ORG_B);
    await window.fetch('/api/v1/locations');
    expect(sent.at(-1)?.organization).toBe(ORG_B);
  });

  it('once the dashboard is left, calls name no organization', async () => {
    const { unmount } = render(<PageOrganization organizationId={ORG_A} />);
    unmount();
    expect(currentPageOrganization()).toBeNull();
    await window.fetch('/api/v1/locations');
    expect(sent.at(-1)?.organization).toBeNull();
  });

  it('mounted twice, fetch is wrapped once and a request leaves once', async () => {
    const first = render(<PageOrganization organizationId={ORG_A} />);
    const wrapped = window.fetch;
    const second = render(<PageOrganization organizationId={ORG_A} />);
    expect(window.fetch).toBe(wrapped);
    await window.fetch('/api/v1/locations');
    expect(sent).toHaveLength(1);
    first.unmount();
    second.unmount();
  });

  it('a request to another origin is not touched', async () => {
    render(<PageOrganization organizationId={ORG_A} />);
    await window.fetch('https://db.example.test/rest/v1/locations', {
      headers: { apikey: 'made-up' },
    });
    expect(sent).toEqual([
      { url: 'https://db.example.test/rest/v1/locations', organization: null },
    ]);
  });
});
