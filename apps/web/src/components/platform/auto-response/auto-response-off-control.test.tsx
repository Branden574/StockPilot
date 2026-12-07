import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_ALL_OFF_EVENT,
  AUTO_RESPONSE_OFF_CLIENT_WAIT_MS,
  AUTO_RESPONSE_OFF_HEADER,
  AUTO_RESPONSE_OFF_ROUTE,
  AUTO_RESPONSE_WORDS as W,
} from '@stockpilot/core';

/**
 * "Turn all automatic response off" (review M1). Pinned: one press, no dialog
 * and no code; a plain request to its own route with its header (never a
 * Server Action, so never queued behind a read); its answer shown at once and
 * announced to the section; and when no answer comes, the console stops
 * waiting after AUTO_RESPONSE_OFF_CLIENT_WAIT_MS, says the runbook's words
 * and can be pressed again.
 */

const h = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: h.toast }));

import { AutoResponseOffControl } from './auto-response-off-control';

const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  for (const t of Object.values(h.toast)) t.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the off switch', () => {
  it('is one press with no dialog and no code: a plain request to its own route', async () => {
    fetchMock.mockResolvedValue(json({ ok: true, changed: true, message: W.turnAllOffDone }));
    const heard = vi.fn();
    window.addEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, heard);
    render(<AutoResponseOffControl />);
    const button = screen.getByRole('button', { name: W.turnAllOff });
    expect(button).toHaveAttribute('data-needs-code', 'no');
    await userEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.turnAllOffDone));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(AUTO_RESPONSE_OFF_ROUTE);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)[AUTO_RESPONSE_OFF_HEADER]).toBe('1');
    expect(init.body).toBeUndefined();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, heard);
  });

  it('already off is said, and announced', async () => {
    fetchMock.mockResolvedValue(json({ ok: true, changed: false, message: W.turnAllOffAlready }));
    render(<AutoResponseOffControl />);
    await userEvent.click(screen.getByRole('button', { name: W.turnAllOff }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.turnAllOffAlready));
  });

  it('a refusal says what to do', async () => {
    fetchMock.mockResolvedValue(json({ ok: false, reason: 'refused', message: W.offRefused }));
    const heard = vi.fn();
    window.addEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, heard);
    render(<AutoResponseOffControl />);
    await userEvent.click(screen.getByRole('button', { name: W.turnAllOff }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.offRefused));
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, heard);
  });

  it("an answer it cannot read, an error page or no network is the runbook's words", async () => {
    render(<AutoResponseOffControl />);
    for (const answer of [
      () => Promise.resolve(json({ ok: true, changed: true, message: 'Something else' })),
      () => Promise.resolve(new Response('<html>', { status: 500 })),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ]) {
      fetchMock.mockImplementationOnce(answer);
      await userEvent.click(screen.getByRole('button', { name: W.turnAllOff }));
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(W.failedOff));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: W.turnAllOff })).not.toBeDisabled(),
      );
    }
  });

  it("no answer: it stops waiting, says the runbook's words, and can be pressed again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    render(<AutoResponseOffControl />);
    const button = screen.getByRole('button', { name: W.turnAllOff });
    act(() => button.click());
    expect(button).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_OFF_CLIENT_WAIT_MS);
    });
    expect(screen.getByRole('status')).toHaveTextContent(W.failedOff);
    expect(button).not.toBeDisabled();
    expect(h.toast.error).toHaveBeenCalledWith(W.failedOff);
  });

  it('a second press while one is waiting sends nothing more', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    render(<AutoResponseOffControl />);
    const button = screen.getByRole('button', { name: W.turnAllOff });
    act(() => button.click());
    act(() => button.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
