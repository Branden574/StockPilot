import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { NOTIFICATION_PREF_KEYS, type NotificationPreferences } from '@/lib/notification-prefs';

import { NotificationPreferencesForm } from './notification-preferences-form';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/notification-preferences', () => ({
  updateNotificationPreferencesAction: vi.fn(async () => ({ ok: true, changed: 1 })),
}));

function allOnPrefs(): NotificationPreferences {
  return Object.fromEntries(
    NOTIFICATION_PREF_KEYS.map((k) => [k, true]),
  ) as NotificationPreferences;
}

/**
 * N85 (owner decision 2026-12-10): fix the WORDING, not the behavior.
 * Turning one of these switches off skips the notification row, and the
 * database trigger that sends the phone push runs only for a row that was
 * written, so one switch stops BOTH the in-app notice and the phone push.
 * Two older switches (low stock, stock transfers) are read by nothing at
 * all: they are not shown (hidden 2026-12-10, review of the first draft).
 * Two Email switches also decide in-app and push alerts: their words say so.
 */
describe('NotificationPreferencesForm wording (N85): each switch says what it stops', () => {
  const HINTS: Array<[string, string]> = [
    [
      'Low / out of stock',
      'In-app and push alert to owners, admins and managers when an item falls below its reorder point or runs out of stock. Turn off to stop these alerts.',
    ],
    [
      'Purchase order status',
      'In-app and push alert when a PO moves between statuses or items are received against it. Turn off to stop these alerts.',
    ],
    [
      'Order assigned to me',
      "In-app and push alert when you're assigned as picker or driver. Turn off to stop these alerts.",
    ],
    [
      'Items auto-archived',
      'In-app and push alert when an out-of-stock item is auto-archived. Turn off to stop these alerts.',
    ],
    [
      'New maintenance requests',
      'In-app and push alert when a new maintenance request that is not urgent is saved, if your account is set to receive it. Turn off to stop these alerts.',
    ],
    [
      'Urgent maintenance requests',
      'In-app and push alert when an urgent maintenance request is saved, if your account is set to receive it. Turn off to stop these alerts.',
    ],
    [
      'Maintenance assigned to me',
      'In-app and push alert when you are set as the local owner of a maintenance request. Turn off to stop these alerts.',
    ],
    [
      'Maintenance draft reminders',
      'One in-app and push reminder to open the email draft for a maintenance request you saved, if the request still reads Saved a day or more later. Turn off to stop this reminder.',
    ],
    [
      'Maintenance request resolved',
      'In-app and push alert when a maintenance request you submitted is marked resolved. Turn off to stop these alerts.',
    ],
    [
      'New return and exchange requests',
      'In-app and push alert when a requester asks for a return on an order in a warehouse you manage returns for. Turn off to stop these alerts.',
    ],
  ];

  it.each(HINTS)('%s', (label, hint) => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    const row = screen.getByText(label).closest('li');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent(hint);
  });

  it('Schedule reminders (in-app and push) says it stops both', () => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    expect(
      screen.getByText(
        'In-app and push reminder 24 hours and 1 hour before scheduled events. Turn off to stop these reminders.',
      ),
    ).toBeInTheDocument();
  });

  it('the group heading and subtitle name both the in-app notice and the phone push', () => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    expect(screen.getByText('In-app and push notifications')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Shown in the bell menu on the dashboard and sent to your phone as a push alert. Turning one off stops both.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('In-app notifications')).not.toBeInTheDocument();
  });

  it('no hint still promises an in-app-only notice', () => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    expect(screen.queryByText(/^In-app notification when/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^In-app alert when/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^One in-app reminder/)).not.toBeInTheDocument();
  });

  // Re-pinned by n96-low-stock-pref (2026-12-10): Low / out of stock is read again (0537), so it is shown.
  it('Low / out of stock is shown again; Stock transfers stays hidden', () => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    expect(screen.getByText('Low / out of stock')).toBeInTheDocument();
    expect(screen.queryByText('Stock transfers')).not.toBeInTheDocument();
    expect(screen.queryByText(/no effect today/)).not.toBeInTheDocument();
  });

  it('the two Email switches that also decide in-app and push alerts say so', () => {
    render(<NotificationPreferencesForm initial={allOnPrefs()} />);
    const status = screen.getByText('Order status changes').closest('li');
    expect(status).not.toBeNull();
    expect(status).toHaveTextContent(
      'Email when your order is approved, denied, packaged, or staged. Turning this off also stops the in-app and push alerts that your order or replacement is ready, that part of a replacement was handed over, and the alerts about a return you asked for.',
    );
    const transit = screen.getByText('Order in transit').closest('li');
    expect(transit).not.toBeNull();
    expect(transit).toHaveTextContent(
      'Email when a delivery order is on the way. Turning this off also stops the in-app and push alert that your order or replacement is on the way.',
    );
  });
});
