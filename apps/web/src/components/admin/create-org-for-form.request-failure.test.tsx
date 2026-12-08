import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 9: the platform staff form that creates an organization and
// sends its first invite awaited the action in a transition with no catch, so
// a call that got no answer (offline, a dropped connection) went to the error
// page and said nothing of its own. The organization may have been created,
// and a second press may create a second one, so the form says to check the
// list of organizations first, keeps what was typed and goes nowhere.

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push, refresh }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/platform-admin', () => ({ createOrgForCustomerAction: vi.fn() }));

import { toast } from 'sonner';

import { createOrgForCustomerAction } from '@/server/actions/platform-admin';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { CreateOrgForForm, ORGANIZATION_UNCONFIRMED_COPY } from './create-org-for-form';

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const submitButton = () => screen.getByRole('button', { name: 'Create org + send invite' });

function fillAndSubmit() {
  render(<CreateOrgForForm />);
  fireEvent.change(field('Customer email'), { target: { value: 'founder@example.test' } });
  fireEvent.change(field('Organization name'), { target: { value: 'Example Schools' } });
  fireEvent.submit(submitButton().closest('form')!);
}

/** The form is still there with what was typed, free again, and went nowhere. */
async function expectFormKept() {
  await waitFor(() => expect(submitButton()).toBeEnabled());
  expect(field('Customer email')).toHaveValue('founder@example.test');
  expect(field('Organization name')).toHaveValue('Example Schools');
  expect(toast.success).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

/** A timer turn, so a rejection nobody handled has been reported. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the create-organization form when the request gets no answer', () => {
  it('says the owner’s sentence, word for word', () => {
    expect(ORGANIZATION_UNCONFIRMED_COPY).toBe(
      "We couldn't confirm that the organization was created. Check the list of organizations before trying again.",
    );
  });

  it('says to check the list of organizations, keeps the form, and goes nowhere', async () => {
    vi.mocked(createOrgForCustomerAction).mockRejectedValueOnce(offline());
    fillAndSubmit();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the organization was created. Check the list of organizations before trying again.",
      ),
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    await expectFormKept();
    await settle();
    expect(escaped).toEqual([]);
  });

  it('on a page older than the server: says nothing was changed and to reload', async () => {
    vi.mocked(createOrgForCustomerAction).mockRejectedValueOnce(outOfDate());
    fillAndSubmit();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
      ),
    );
    await expectFormKept();
  });

  it('on the way to sign-in: says nothing, and nothing escapes', async () => {
    vi.mocked(createOrgForCustomerAction).mockRejectedValueOnce(signInRedirect());
    fillAndSubmit();
    await waitFor(() => expect(createOrgForCustomerAction).toHaveBeenCalled());
    await expectFormKept();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });

  it('a refused request still shows the server’s words', async () => {
    vi.mocked(createOrgForCustomerAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'Not authorized.' },
    } as never);
    fillAndSubmit();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not authorized.'));
    await expectFormKept();
  });
});
