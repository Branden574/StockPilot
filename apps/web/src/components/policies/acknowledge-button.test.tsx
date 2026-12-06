import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLICY_MEMBER_COPY, POLICY_PAGE_COPY, policyConfirmLine } from '@stockpilot/core';

import { POLICIES_CHANGED_EVENT } from '@/lib/policies/policy-links';

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  action: vi.fn(),
  ensure: vi.fn(),
}));

vi.mock('next/navigation', async (importOriginal) => {
  const real = await importOriginal<typeof import('next/navigation')>();
  return { ...real, useRouter: () => ({ refresh: h.refresh }) };
});
vi.mock('@/server/actions/policies', () => ({
  acknowledgePolicyAction: (...args: unknown[]) => h.action(...args),
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));

import { AcknowledgeButton } from './acknowledge-button';

const PROPS = {
  policyId: '11111111-1111-4111-8111-111111111111',
  versionId: '22222222-2222-4222-8222-222222222222',
  versionNumber: 3,
  textHash: 'abc123hash',
  title: 'Sample house rules',
};
const PAYLOAD = { policyId: PROPS.policyId, versionId: PROPS.versionId, textHash: PROPS.textHash };

const OK = { ok: true, data: { already: false } };
const fail = (message: string, details?: Record<string, unknown>) => ({
  ok: false,
  error: { code: 'x', message, ...(details ? { details } : {}) },
});

function openConfirm() {
  render(<AcknowledgeButton {...PROPS} />);
  fireEvent.click(screen.getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
  return screen.getByRole('dialog');
}

beforeEach(() => {
  h.refresh.mockReset();
  h.action.mockReset();
  h.ensure.mockReset();
});
afterEach(() => cleanup());

describe('AcknowledgeButton', () => {
  it('says what the record is and sends nothing on the first press, then names the version', () => {
    render(<AcknowledgeButton {...PROPS} />);
    expect(screen.getByText(POLICY_PAGE_COPY.whatItRecordsMember)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(POLICY_PAGE_COPY.confirmTitle)).toBeTruthy();
    expect(within(dialog).getByText(policyConfirmLine(PROPS.title, PROPS.versionNumber))).toBeTruthy();
    expect(h.action).not.toHaveBeenCalled();
  });

  it('cancel sends nothing and closes the step', async () => {
    const dialog = openConfirm();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.confirmCancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.action).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('confirming sends policyId, versionId and textHash, then says it was saved', async () => {
    h.action.mockResolvedValue(OK);
    const changed = vi.fn();
    window.addEventListener(POLICIES_CHANGED_EVENT, changed);
    try {
      const dialog = openConfirm();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
      });
      expect(h.action).toHaveBeenCalledTimes(1);
      expect(h.action).toHaveBeenCalledWith(PAYLOAD);
      expect(h.ensure).not.toHaveBeenCalled();
      expect(await screen.findByRole('status')).toHaveProperty('textContent', POLICY_PAGE_COPY.confirmDone);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(h.refresh).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect((screen.getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    } finally {
      window.removeEventListener(POLICIES_CHANGED_EVENT, changed);
    }
  });

  it('is busy while it sends', async () => {
    let release!: (v: unknown) => void;
    h.action.mockImplementation(() => new Promise((r) => (release = r)));
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    const busy = within(screen.getByRole('dialog')).getByRole('button', { name: POLICY_MEMBER_COPY.agreeing });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release(OK);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks for the step-up on aal2_required, then sends the same request once more', async () => {
    h.action.mockResolvedValueOnce(fail('second step', { reason: 'aal2_required' })).mockResolvedValueOnce(OK);
    h.ensure.mockResolvedValue(true);
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.action).toHaveBeenCalledTimes(2);
    expect(h.action.mock.calls[0]![0]).toEqual(PAYLOAD);
    expect(h.action.mock.calls[1]![0]).toEqual(PAYLOAD);
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('sends nothing more when the step-up is dismissed', async () => {
    h.action.mockResolvedValueOnce(fail('second step', { reason: 'aal2_required' }));
    h.ensure.mockResolvedValue(false);
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    expect(h.action).toHaveBeenCalledTimes(1);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('retries only once: a second aal2_required is shown, not looped', async () => {
    h.action.mockResolvedValue(fail('Still needs a second step.', { reason: 'aal2_required' }));
    h.ensure.mockResolvedValue(true);
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    expect(h.action).toHaveBeenCalledTimes(2);
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole('alert')).getByText('Still needs a second step.')).toBeTruthy();
  });

  it('shows the action message on an error and offers no reload for an ordinary one', async () => {
    h.action.mockResolvedValue(fail('That did not save.'));
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('That did not save.');
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('offers to read the current text when the policy changed (details.reload)', async () => {
    h.action.mockResolvedValue(fail(POLICY_MEMBER_COPY.textChanged, { reload: true }));
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(POLICY_MEMBER_COPY.textChanged);
    fireEvent.click(within(alert).getByRole('button', { name: POLICY_PAGE_COPY.readCurrent }));
    expect(h.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says the failed words when the request throws', async () => {
    h.action.mockRejectedValue(new Error('network down'));
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    expect(screen.getByRole('alert').textContent).toContain(POLICY_MEMBER_COPY.failed);
  });

  it('clears an earlier error when the step is opened again', async () => {
    h.action.mockResolvedValueOnce(fail('First failure.')).mockResolvedValueOnce(OK);
    const dialog = openConfirm();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: POLICY_PAGE_COPY.confirmCancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: POLICY_MEMBER_COPY.agreeButton }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
