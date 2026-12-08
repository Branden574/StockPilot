import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 9: the public support form (Send ticket) set its busy state,
// awaited the action with no catch and cleared the state only when the action
// answered. A send that got no answer (offline, a dropped connection) left the
// button on "Sending…" for good and said nothing. The ticket may have been
// sent, a second send makes a second ticket, and a visitor has nowhere to
// look, so the form says the owner's sentence and keeps what was typed.

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/support-tickets', () => ({ createSupportTicketAction: vi.fn() }));

import { toast } from 'sonner';

import { createSupportTicketAction } from '@/server/actions/support-tickets';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { SUPPORT_TICKET_UNCONFIRMED_COPY, SupportForm } from './support-form';

const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

function fillAndSend() {
  render(<SupportForm />);
  fireEvent.change(field(/^Name/u), { target: { value: 'Sam Example' } });
  fireEvent.change(field(/^Email/u), { target: { value: 'sam@example.test' } });
  fireEvent.change(field(/^Subject/u), { target: { value: 'Cannot print a label' } });
  fireEvent.change(field(/^Details/u), { target: { value: 'The label page stays empty.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send ticket' }));
}

/** The form is still there with what was typed, and Send ticket is free. */
async function expectFormKept() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send ticket' })).toBeEnabled());
  expect(field(/^Name/u)).toHaveValue('Sam Example');
  expect(field(/^Email/u)).toHaveValue('sam@example.test');
  expect(field(/^Subject/u)).toHaveValue('Cannot print a label');
  expect(field(/^Details/u)).toHaveValue('The label page stays empty.');
  expect(screen.queryByText('Ticket received')).toBeNull();
}

/** A timer turn, so a rejection nobody handled has been reported. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe('the public support form when the send gets no answer', () => {
  it('says the owner’s sentence, word for word', () => {
    expect(SUPPORT_TICKET_UNCONFIRMED_COPY).toBe(
      "We couldn't confirm that your ticket was sent. If you don't hear from us in 2 business days, send it again.",
    );
  });

  it('says the ticket could not be confirmed, keeps what was typed, and can be sent again', async () => {
    vi.mocked(createSupportTicketAction).mockRejectedValueOnce(offline());
    fillAndSend();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that your ticket was sent. If you don't hear from us in 2 business days, send it again.",
      ),
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    await expectFormKept();
    await settle();
    expect(escaped).toEqual([]);
  });

  it('on a page older than the server: says nothing was changed and to reload', async () => {
    vi.mocked(createSupportTicketAction).mockRejectedValueOnce(outOfDate());
    fillAndSend();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
      ),
    );
    await expectFormKept();
  });

  it('on a redirect: says nothing, and the button is free', async () => {
    vi.mocked(createSupportTicketAction).mockRejectedValueOnce(signInRedirect());
    fillAndSend();
    await waitFor(() => expect(createSupportTicketAction).toHaveBeenCalled());
    await expectFormKept();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });

  it('a refused send still shows the server’s words', async () => {
    vi.mocked(createSupportTicketAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'validation_error', message: 'Enter a valid email.' },
    } as never);
    fillAndSend();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Enter a valid email.'));
    await expectFormKept();
  });
});
