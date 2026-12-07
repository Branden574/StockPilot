/**
 * Settings > Dashboard: Reset to default asks first (B54). The answer runs the
 * same action the button ran before; a refusal shows inside the question.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/dashboard-settings', () => ({
  setDashboardLayoutAction: vi.fn(),
}));

import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { setDashboardLayoutAction } from '@/server/actions/dashboard-settings';

import { DashboardCustomizer } from './dashboard-customizer';

const WIDGETS = [
  { id: 'made-up-a', title: 'Made-up widget A' },
  { id: 'made-up-b', title: 'Made-up widget B' },
];

describe('Reset to default asks first', () => {
  beforeEach(() => {
    vi.mocked(setDashboardLayoutAction).mockReset();
    vi.mocked(setDashboardLayoutAction).mockResolvedValue({ ok: true, data: undefined } as never);
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(
      <DashboardCustomizer
        widgets={WIDGETS as never}
        initialLayout={{ v: 1, widgets: [{ id: 'made-up-b' }, { id: 'made-up-a' }] } as never}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and resets nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Reset the dashboard to default?')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Your saved layout is replaced with the standard one.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Reset' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep my layout' })).toBeInTheDocument();
    expect(setDashboardLayoutAction).not.toHaveBeenCalled();
  });

  it('Keep my layout closes the question and resets nothing', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep my layout' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(setDashboardLayoutAction).not.toHaveBeenCalled();
  });

  it('Reset in the question sends null once and closes', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Dashboard reset to default.'));
    expect(setDashboardLayoutAction).toHaveBeenCalledTimes(1);
    expect(setDashboardLayoutAction).toHaveBeenCalledWith(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(setDashboardLayoutAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a request that got no answer says so inside the question, which can be answered again', async () => {
    vi.mocked(setDashboardLayoutAction).mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_COPY);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Reset' })).toBeEnabled());
    expect(toast.success).not.toHaveBeenCalled();
  });
});
