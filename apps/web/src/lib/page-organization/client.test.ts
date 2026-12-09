import { ACTION_HEADER } from 'next/dist/client/components/app-router-headers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearPageOrganization,
  currentPageOrganization,
  installPageOrganizationFetch,
  pausePageOrganization,
  setPageOrganization,
  SERVER_ACTION_HEADER,
} from './client';
import { PAGE_ORGANIZATION_HEADER } from './header';

/**
 * The page tells the server which organization it was drawn for, on its
 * Server Action calls and its calls to the app's own /api routes, and on
 * nothing else. Made-up organizations and addresses.
 */

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://app.example.test';

type Call = { input: RequestInfo | URL; init: RequestInit | undefined; self: unknown };

/** A window with a recording fetch that answers one fixed Response. */
function fakeWindow() {
  const calls: Call[] = [];
  const answer = new Response('ok');
  const target = {
    location: { origin: ORIGIN, href: `${ORIGIN}/dashboard/locations` },
    fetch: function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      calls.push({ input, init, self: this });
      return Promise.resolve(answer);
    } as typeof fetch,
  };
  return { target, calls, answer };
}

/** The request that left, as fetch would build it (a relative address is read against the page's). */
function sentRequest(call: Call): Request {
  if (call.input instanceof Request) return new Request(call.input, call.init);
  return new Request(new URL(String(call.input), `${ORIGIN}/dashboard/locations`), call.init);
}

/** The header as the request that left would carry it. */
function sentHeader(call: Call, name = PAGE_ORGANIZATION_HEADER): string | null {
  return sentRequest(call).headers.get(name);
}

afterEach(() => {
  clearPageOrganization(currentPageOrganization() ?? '');
});

describe('installPageOrganizationFetch', () => {
  it("reads Server Action calls by the header Next's client sends them with", () => {
    // Next's own name for it. If an upgrade renames it, this fails first.
    expect(SERVER_ACTION_HEADER).toBe(ACTION_HEADER);
  });

  it('adds the header to a Server Action call, and keeps everything else of the call', async () => {
    const { target, calls, answer } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);

    const body = '["made-up"]';
    const res = await target.fetch('/dashboard/locations', {
      method: 'POST',
      headers: { Accept: 'text/x-component', [ACTION_HEADER]: 'action-id' },
      body,
    });

    expect(res).toBe(answer);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(sentHeader(call)).toBe(ORG_A);
    expect(sentHeader(call, ACTION_HEADER)).toBe('action-id');
    expect(sentHeader(call, 'accept')).toBe('text/x-component');
    expect(call.input).toBe('/dashboard/locations');
    expect(call.init?.method).toBe('POST');
    expect(call.init?.body).toBe(body);
    // window.fetch refuses any other `this`.
    expect(call.self).toBe(target);
  });

  it.each([
    ['a relative path', '/api/v1/locations?page=2'],
    ['an absolute same-origin address', `${ORIGIN}/api/v1/locations`],
    ['a URL object', new URL(`${ORIGIN}/api/inventory/export.csv`)],
  ])("adds the header to a call to the app's own /api (%s)", async (_label, input) => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    await target.fetch(input);
    expect(sentHeader(calls[0]!)).toBe(ORG_A);
    expect(calls[0]!.input).toBe(input);
  });

  it('a Request keeps its method, body and headers, with the header added', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const request = new Request(`${ORIGIN}/api/v1/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-made-up': '1' },
      body: '{"name":"Made-up item"}',
    });
    await target.fetch(request);
    const sent = sentRequest(calls[0]!);
    expect(sent.method).toBe('POST');
    expect(sent.headers.get('content-type')).toBe('application/json');
    expect(sent.headers.get('x-made-up')).toBe('1');
    expect(sent.headers.get(PAGE_ORGANIZATION_HEADER)).toBe(ORG_A);
    expect(await sent.text()).toBe('{"name":"Made-up item"}');
    // The caller's own Request is not changed.
    expect(request.headers.get(PAGE_ORGANIZATION_HEADER)).toBeNull();
  });

  it("the caller's own headers object is not changed", async () => {
    const { target } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const headers = { 'x-made-up': '1' };
    const init = { headers };
    await target.fetch('/api/v1/locations', init);
    expect(headers).toEqual({ 'x-made-up': '1' });
    expect(init.headers).toBe(headers);
  });

  it.each([
    ['another origin (the database)', 'https://db.example.test/rest/v1/locations'],
    ['another origin (an upload)', 'https://files.example.test/storage/v1/object/sign/a.png'],
    ['a look-alike origin', 'https://app.example.test.elsewhere.test/api/v1/locations'],
    ['another port of this host', 'https://app.example.test:8443/api/v1/locations'],
    ['a protocol-relative address', '//elsewhere.example.test/api/v1/locations'],
    ['a page read (navigation, prefetch, refresh)', '/dashboard/locations?_rsc=abc'],
    ['a file of the app', '/_next/static/chunks/main.js'],
    ['a path that only starts like /api', '/apiary'],
    ['the telemetry path', '/ingest/e'],
  ])('leaves %s exactly as it was sent', async (_label, input) => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const init = { headers: { 'x-made-up': '1' } };
    await target.fetch(input, init);
    expect(calls[0]!.input).toBe(input);
    expect(calls[0]!.init).toBe(init);
    expect(sentHeader(calls[0]!)).toBeNull();
  });

  it('a Server Action call to another origin is left as it was sent', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const init = { method: 'POST', headers: { [ACTION_HEADER]: 'action-id' } };
    await target.fetch('https://elsewhere.example.test/dashboard', init);
    expect(calls[0]!.init).toBe(init);
  });

  it('with no page organization (outside the dashboard) every call is left as it was sent', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    const init = { method: 'POST', headers: { [ACTION_HEADER]: 'action-id' } };
    await target.fetch('/dashboard/locations', init);
    await target.fetch('/api/v1/locations');
    expect(calls[0]!.init).toBe(init);
    expect(calls[1]!.init).toBeUndefined();
    expect(sentHeader(calls[0]!)).toBeNull();
    expect(sentHeader(calls[1]!)).toBeNull();
  });

  it('mounted twice it wraps once', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    const once = target.fetch;
    installPageOrganizationFetch(target);
    installPageOrganizationFetch(target);
    expect(target.fetch).toBe(once);
    setPageOrganization(ORG_A);
    await target.fetch('/api/v1/locations');
    expect(calls).toHaveLength(1);
    expect(sentHeader(calls[0]!)).toBe(ORG_A);
  });

  it('wrapped again over another wrapper, the request still leaves once with one value', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    const ours = target.fetch;
    // Something else wraps fetch after us (an error reporter, for example).
    target.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      ours.call(target, input, init)) as typeof fetch;
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    await target.fetch('/api/v1/locations');
    expect(calls).toHaveLength(1);
    expect(sentHeader(calls[0]!)).toBe(ORG_A);
  });

  it('a value it cannot read never stops the request: it leaves as the caller sent it', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const init = { headers: { 'not a header name': '1' } };
    await target.fetch('/api/v1/locations', init);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init).toBe(init);
    await target.fetch('http://[not-an-address', undefined);
    expect(calls).toHaveLength(2);
  });

  it('a streamed answer is handed back untouched', async () => {
    const { target, answer } = fakeWindow();
    const stream = new Response(new ReadableStream({ start: (c) => c.close() }));
    target.fetch = (() => Promise.resolve(stream)) as typeof fetch;
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const res = await target.fetch('/api/ai/chat', { method: 'POST', body: '{}' });
    expect(res).toBe(stream);
    expect(res).not.toBe(answer);
    expect(res.bodyUsed).toBe(false);
  });
});

describe('the page organization', () => {
  it('is the organization the layout was last drawn for', () => {
    expect(currentPageOrganization()).toBeNull();
    setPageOrganization(ORG_A);
    expect(currentPageOrganization()).toBe(ORG_A);
    setPageOrganization(ORG_B);
    expect(currentPageOrganization()).toBe(ORG_B);
  });

  it('a layout that goes away clears only its own organization', () => {
    setPageOrganization(ORG_A);
    setPageOrganization(ORG_B);
    // The layout drawn for A is removed after the one drawn for B is in place.
    clearPageOrganization(ORG_A);
    expect(currentPageOrganization()).toBe(ORG_B);
    clearPageOrganization(ORG_B);
    expect(currentPageOrganization()).toBeNull();
  });
});

describe('pausePageOrganization: the switcher is leaving this organization', () => {
  it('the switch call itself names no organization, so a tab left on another one can still switch', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const resume = pausePageOrganization();
    await target.fetch('/dashboard', { method: 'POST', headers: { [ACTION_HEADER]: 'switch' } });
    expect(sentHeader(calls[0]!)).toBeNull();
    resume();
  });

  it('once the call has settled, the page names the organization it was drawn for again, until it is drawn for the new one', async () => {
    const { target, calls } = fakeWindow();
    installPageOrganizationFetch(target);
    setPageOrganization(ORG_A);
    const resume = pausePageOrganization();
    expect(currentPageOrganization()).toBeNull();
    resume();
    expect(currentPageOrganization()).toBe(ORG_A);
    await target.fetch('/api/v1/locations');
    expect(sentHeader(calls[0]!)).toBe(ORG_A);
    // The layout is drawn again for the organization switched to.
    setPageOrganization(ORG_B);
    await target.fetch('/api/v1/locations');
    expect(sentHeader(calls[1]!)).toBe(ORG_B);
  });

  it('a layout drawn meanwhile wins over a late resume', () => {
    setPageOrganization(ORG_A);
    const resume = pausePageOrganization();
    setPageOrganization(ORG_B);
    resume();
    expect(currentPageOrganization()).toBe(ORG_B);
  });

  it('resuming twice changes nothing', () => {
    setPageOrganization(ORG_A);
    const resume = pausePageOrganization();
    resume();
    clearPageOrganization(ORG_A);
    setPageOrganization(ORG_B);
    resume();
    expect(currentPageOrganization()).toBe(ORG_B);
  });
});

describe('with no window (the server render of a client component)', () => {
  it('installing does nothing and does not throw', () => {
    vi.stubGlobal('window', undefined);
    try {
      expect(() => installPageOrganizationFetch()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
