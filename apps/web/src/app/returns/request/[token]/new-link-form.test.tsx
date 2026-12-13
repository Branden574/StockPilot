// @vitest-environment happy-dom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NewLinkForm } from './new-link-form';

// A placeholder for the return link's code: a valid v4 UUID with low entropy.
const LINK_ID = '22222222-2222-4222-8222-222222222222';
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const reply = (status: number) =>
  new Response(JSON.stringify({ ok: status < 300 }), { status, headers: { 'content-type': 'application/json' } });

describe('Email me a new link', () => {
  it('posts the page\'s code in the BODY of one request, and says what happens whatever the code is', async () => {
    fetchMock.mockResolvedValue(reply(202));
    render(<NewLinkForm token={LINK_ID} />);
    await userEvent.click(screen.getByRole('button', { name: 'Email me a new link' }));
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/public/returns/new-link');
    expect(url).not.toContain(LINK_ID);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ token: LINK_ID });
    expect(screen.getByRole('status').textContent).toMatch(/If this link belongs to a return request/);
    expect(screen.queryByRole('button', { name: 'Email me a new link' })).toBeNull();
  });

  it('a refusal for rate says to wait, and the button stays', async () => {
    fetchMock.mockResolvedValue(reply(429));
    render(<NewLinkForm token={LINK_ID} />);
    await userEvent.click(screen.getByRole('button', { name: 'Email me a new link' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Too many requests/));
    expect(screen.getByRole('button', { name: 'Email me a new link' })).toBeEnabled();
  });

  it('a failed request says to try again, and the button stays', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    render(<NewLinkForm token={LINK_ID} />);
    await userEvent.click(screen.getByRole('button', { name: 'Email me a new link' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/did not go through/));
    expect(screen.getByRole('button', { name: 'Email me a new link' })).toBeEnabled();
  });
});
