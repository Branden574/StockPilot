import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_ADMIN_COPY,
  POLICY_PAGE_COPY,
  policyRemindNowTooSoon,
  policyRemindOutcomeLine,
} from '@stockpilot/core';

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  ensure: vi.fn(),
  remind: vi.fn(),
  retire: vi.fn(),
  csv: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn() }) }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/policies', () => ({
  remindPolicyNowAction: (...a: unknown[]) => h.remind(...a),
  retirePolicyAction: (...a: unknown[]) => h.retire(...a),
  policyRecordCsvAction: (...a: unknown[]) => h.csv(...a),
}));

import { policyWhen } from '@/lib/policies/policy-dates';

import { DownloadRecordButton, RemindNowButton, RetirePolicyButton } from './policy-admin-controls';

const ID = '3f2b8c1e-5d4a-4e7b-9a6c-1d2e3f4a5b6c';
const AAL2 = { ok: false, error: { code: 'forbidden', message: 'step up', details: { reason: 'aal2_required' } } };

beforeEach(() => {
  vi.clearAllMocks();
  h.ensure.mockResolvedValue(true);
});

describe('RemindNowButton', () => {
  it('blocked: disabled, and the reason is shown as text and tied to the button', () => {
    const reason = policyRemindNowTooSoon('Nov 28, 2026, 9:00 AM UTC');
    render(<RemindNowButton policyId={ID} blockedReason={reason} timeZone="America/Los_Angeles" />);
    const btn = screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow });
    expect(btn).toBeDisabled();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(btn.getAttribute('aria-describedby')).toBe(screen.getByText(reason).id);
    fireEvent.click(btn);
    expect(h.remind).not.toHaveBeenCalled();
  });

  it('nobody owed: the reason is the nobody-to-remind words', () => {
    render(<RemindNowButton policyId={ID} blockedReason={POLICY_ADMIN_COPY.remindNowNobody} timeZone="America/Los_Angeles" />);
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow })).toBeDisabled();
    expect(screen.getByText(POLICY_ADMIN_COPY.remindNowNobody)).toBeInTheDocument();
  });

  it('allowed: enabled, explains itself, and says how many the reminder reached', async () => {
    h.remind.mockResolvedValue({
      ok: true,
      data: { reminded: true, recipients: 4, sent: 3, failed: 1, pending: 0, nextAllowedAt: null },
    });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    expect(screen.getByText(POLICY_ADMIN_COPY.remindNowExplain)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    expect(
      await screen.findByText(policyRemindOutcomeLine({ recipients: 4, sent: 3, failed: 1, pending: 0 })),
    ).toBeInTheDocument();
    expect(h.remind).toHaveBeenCalledWith({ policyId: ID });
    expect(h.refresh).toHaveBeenCalled();
  });

  it('the server says nobody is owed: those words, not a success line', async () => {
    h.remind.mockResolvedValue({ ok: true, data: { reminded: false, reason: 'nobody_owed' } });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(POLICY_ADMIN_COPY.remindNowNobody);
  });

  it('the server says too soon: the too-soon words', async () => {
    h.remind.mockResolvedValue({
      ok: true,
      data: { reminded: false, reason: 'too_soon', nextAllowedAt: '2099-01-01T00:00:00Z' },
    });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    const status = await screen.findByRole('status');
    // The organization's time zone, the same words as the page's own reason.
    expect(status).toHaveTextContent(
      policyRemindNowTooSoon(policyWhen('2099-01-01T00:00:00Z', 'America/Los_Angeles')),
    );
    expect(status).toHaveTextContent('Dec 31, 2098');
  });

  it('a refusal is shown as an alert in the server words', async () => {
    h.remind.mockResolvedValue({ ok: false, error: { code: 'forbidden', message: 'Not allowed here.' } });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed here.');
  });

  it('a step-up answer asks for the code, then sends the same request again', async () => {
    h.remind
      .mockResolvedValueOnce(AAL2)
      .mockResolvedValueOnce({
        ok: true,
        data: { reminded: true, recipients: 1, sent: 1, failed: 0, pending: 0, nextAllowedAt: null },
      });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    expect(
      await screen.findByText(policyRemindOutcomeLine({ recipients: 1, sent: 1, failed: 0, pending: 0 })),
    ).toBeInTheDocument();
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.remind).toHaveBeenCalledTimes(2);
  });

  it('a step-up that is cancelled sends nothing more and says nothing', async () => {
    h.ensure.mockResolvedValue(false);
    h.remind.mockResolvedValue(AAL2);
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    await waitFor(() => expect(h.ensure).toHaveBeenCalled());
    expect(h.remind).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Review 8-web S2: the reminders may have gone out before the answer was lost.
  it('a request that never got an answer says it cannot tell, never that nothing was saved', async () => {
    h.remind.mockRejectedValue(new Error('network'));
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(POLICY_PAGE_COPY.answerLost);
    expect(alert).not.toHaveTextContent(POLICY_PAGE_COPY.nothingSaved);
  });

  it('reminders still being sent after the answer: says so', async () => {
    h.remind.mockResolvedValue({
      ok: true,
      data: { reminded: true, recipients: 40, sent: 8, failed: 0, pending: 32, nextAllowedAt: null },
    });
    render(<RemindNowButton policyId={ID} blockedReason={null} timeZone="America/Los_Angeles" />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.remindNow }));
    expect(await screen.findByText('Reminders are still being sent.')).toBeInTheDocument();
  });
});

describe('RetirePolicyButton', () => {
  it('has a confirm step: nothing is sent until the confirm button is pressed', async () => {
    h.retire.mockResolvedValue({ ok: true, data: {} });
    render(<RetirePolicyButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(POLICY_PAGE_COPY.retireConfirmTitle)).toBeInTheDocument();
    expect(within(dialog).getByText(POLICY_ADMIN_COPY.retireExplain)).toBeInTheDocument();
    expect(h.retire).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.retireConfirmButton }));
    await waitFor(() => expect(h.retire).toHaveBeenCalledWith({ policyId: ID }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Cancel closes the confirm and sends nothing', async () => {
    render(<RetirePolicyButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.confirmCancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.retire).not.toHaveBeenCalled();
  });

  it('a refusal stays in the confirm, in the server words, and the page is not refreshed', async () => {
    h.retire.mockResolvedValue({ ok: false, error: { code: 'conflict', message: 'Already retired.' } });
    render(<RetirePolicyButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.retireConfirmButton }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Already retired.');
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a retire whose answer never arrived says it cannot tell, never that nothing was saved', async () => {
    h.retire.mockRejectedValue(new Error('network'));
    render(<RetirePolicyButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.retireConfirmButton }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(POLICY_PAGE_COPY.answerLost);
  });

  it('a step-up answer asks for the code, then retires', async () => {
    h.retire.mockResolvedValueOnce(AAL2).mockResolvedValueOnce({ ok: true, data: {} });
    render(<RetirePolicyButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.retire }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.retireConfirmButton }));
    await waitFor(() => expect(h.retire).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
  });
});

describe('DownloadRecordButton', () => {
  it('calls the action and offers the file it answered, under the name it answered', async () => {
    h.csv.mockResolvedValue({ ok: true, data: { filename: 'laptop-rules-record.csv', csv: 'who,when\nAvery Example,now\n' } });
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:test-1';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    render(<DownloadRecordButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.downloadRecord }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(h.csv).toHaveBeenCalledWith({ policyId: ID });
    expect(clicked[0]!.download).toBe('laptop-rules-record.csv');
    expect(clicked[0]!.href).toBe('blob:test-1');
    expect(created).toHaveLength(1);
    expect(created[0]!.type).toContain('text/csv');
    expect(await created[0]!.text()).toBe('who,when\nAvery Example,now\n');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-1');
    // the temporary link does not stay on the page
    expect(document.querySelector('a[download]')).toBeNull();
    click.mockRestore();
  });

  it('a refusal offers no file and says why', async () => {
    h.csv.mockResolvedValue({ ok: false, error: { code: 'forbidden', message: 'Only owners and admins.' } });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<DownloadRecordButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.downloadRecord }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only owners and admins.');
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('a request that never got an answer says the record could not be checked', async () => {
    h.csv.mockRejectedValue(new Error('network'));
    render(<DownloadRecordButton policyId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.downloadRecord }));
    expect(await screen.findByRole('alert')).toHaveTextContent(POLICY_PAGE_COPY.couldNotCheck);
  });
});
