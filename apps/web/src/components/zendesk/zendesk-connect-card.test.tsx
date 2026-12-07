/**
 * The Zendesk card's Disconnect removes the saved connection, so it asks
 * first; the action itself is unchanged.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/zendesk', () => ({
  connectZendeskAction: vi.fn(),
  disconnectZendeskAction: vi.fn(),
}));

import { disconnectZendeskAction } from '@/server/actions/zendesk';

import { ZendeskConnectCard } from './zendesk-connect-card';

describe('Zendesk Disconnect asks first', () => {
  beforeEach(() => {
    vi.mocked(disconnectZendeskAction).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(<ZendeskConnectCard status="active" subdomain="acme" />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and runs nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Disconnect Zendesk?')).toBeInTheDocument();
    expect(within(dialog).getByText('Zendesk stays disconnected until you connect it again.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep connected' })).toBeInTheDocument();
    expect(disconnectZendeskAction).not.toHaveBeenCalled();
  });

  it('Keep connected closes the question and disconnects nothing', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep connected' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(disconnectZendeskAction).not.toHaveBeenCalled();
  });

  it('Disconnect in the question runs the same action once and closes', async () => {
    vi.mocked(disconnectZendeskAction).mockResolvedValue({ ok: true, data: undefined } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Zendesk disconnected.'));
    expect(disconnectZendeskAction).toHaveBeenCalledTimes(1);
    expect(disconnectZendeskAction).toHaveBeenCalledWith();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(disconnectZendeskAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

// B40: Connect and Disconnect run in a transition with no catch. A call that
// got no answer (offline, a server failure, a deploy) was a rejection nothing
// caught: the button came back and nothing was said.
describe('the Zendesk card when the request gets no answer', () => {
  beforeEach(() => {
    vi.mocked(disconnectZendeskAction).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it('Disconnect says to try again inside the question, which stays open', async () => {
    vi.mocked(disconnectZendeskAction).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ZendeskConnectCard status="active" subdomain="acme" />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "We couldn't disconnect Zendesk. Check your connection and try again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Connect says to try again and keeps what was typed', async () => {
    const { connectZendeskAction } = await import('@/server/actions/zendesk');
    vi.mocked(connectZendeskAction).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { container } = render(<ZendeskConnectCard status="disconnected" subdomain={null} />);
    const form = container.querySelector('form')!;
    const first = form.querySelector('input')!;
    fireEvent.change(first, { target: { value: 'sampleorg' } });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't connect Zendesk. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(first.value).toBe('sampleorg');
  });
});
