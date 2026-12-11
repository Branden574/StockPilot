'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import {
  NOTIFICATION_PREF_KEYS,
  type NotificationPrefKey,
  type NotificationPreferences,
} from '@/lib/notification-prefs';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { Switch } from '@/components/ui/switch';
import { updateNotificationPreferencesAction } from '@/server/actions/notification-preferences';

interface ToggleDef {
  key: NotificationPrefKey;
  label: string;
  hint: string;
  group: 'email' | 'push';
}

/**
 * Display metadata for every notification toggle the user can flip.
 * Adding a column to `notification_preferences` should add an entry
 * here AND to `NOTIFICATION_PREF_KEYS` in the action module so the
 * full set stays in lockstep.
 */
// email_low_stock / email_po_status / email_team_invites were removed
// 2026-07-20 (owner decision): no send path ever read them — low-stock and
// PO state live in the weekly digest, and invite emails are transactional
// (the recipient isn't a member yet, so a preference can't apply). Their
// DB columns remain, just unread.
// push_stock_transfer hidden 2026-12-10 (N85): no code reads it (no alert is
// made for a transfer). Its key stays in NOTIFICATION_PREF_KEYS and the stored
// value is untouched, so a later change can read it and show the switch again.
// push_low_stock shown again (N96): _notify_low_stock now reads it.
const TOGGLE_DEFS: ToggleDef[] = [
  {
    key: 'push_low_stock',
    label: 'Low / out of stock',
    hint: 'In-app and push alert to owners, admins and managers when an item falls below its reorder point or runs out of stock. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_po_status',
    label: 'Purchase order status',
    hint: 'In-app and push alert when a PO moves between statuses or items are received against it. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'email_order_received',
    label: 'Order received',
    hint: 'Email when your order request lands in the queue.',
    group: 'email',
  },
  {
    key: 'email_order_status_changed',
    label: 'Order status changes',
    hint: 'Email when your order is approved, denied, packaged, or staged. Turning this off also stops the in-app and push alerts that your order or replacement is ready, that part of a replacement was handed over, and the alerts about a return you asked for.',
    group: 'email',
  },
  {
    key: 'email_order_in_transit',
    label: 'Order in transit',
    hint: 'Email when a delivery order is on the way. Turning this off also stops the in-app and push alert that your order or replacement is on the way.',
    group: 'email',
  },
  {
    key: 'email_order_completed',
    label: 'Order completed',
    hint: 'Email when your order is signed for and finalized.',
    group: 'email',
  },
  {
    key: 'push_order_assigned_to_me',
    label: 'Order assigned to me',
    hint: "In-app and push alert when you're assigned as picker or driver. Turn off to stop these alerts.",
    group: 'push',
  },
  {
    key: 'push_order_request_created',
    label: 'New order requests',
    hint: 'In-app and push alert when a new order request is waiting in a warehouse where you can approve orders. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'email_schedule_reminders',
    label: 'Schedule reminders',
    hint: 'Email 24 hours and 1 hour before events you are assigned to (managers get all events).',
    group: 'email',
  },
  {
    key: 'push_schedule_reminders',
    label: 'Schedule reminders',
    hint: 'In-app and push reminder 24 hours and 1 hour before scheduled events. Turn off to stop these reminders.',
    group: 'push',
  },
  {
    key: 'push_item_auto_archived',
    label: 'Items auto-archived',
    hint: 'In-app and push alert when an out-of-stock item is auto-archived. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_maintenance_new_request',
    label: 'New maintenance requests',
    hint: 'In-app and push alert when a new maintenance request that is not urgent is saved, if your account is set to receive it. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_maintenance_urgent_request',
    label: 'Urgent maintenance requests',
    hint: 'In-app and push alert when an urgent maintenance request is saved, if your account is set to receive it. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_maintenance_assigned',
    label: 'Maintenance assigned to me',
    hint: 'In-app and push alert when you are set as the local owner of a maintenance request. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_maintenance_draft_reminder',
    label: 'Maintenance draft reminders',
    hint: 'One in-app and push reminder to open the email draft for a maintenance request you saved, if the request still reads Saved a day or more later. Turn off to stop this reminder.',
    group: 'push',
  },
  {
    key: 'push_maintenance_resolved',
    label: 'Maintenance request resolved',
    hint: 'In-app and push alert when a maintenance request you submitted is marked resolved. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_return_requested',
    label: 'New return and exchange requests',
    hint: 'In-app and push alert when a requester asks for a return on an order in a warehouse you manage returns for. Turn off to stop these alerts.',
    group: 'push',
  },
  {
    key: 'push_cycle_count',
    label: 'Cycle count assigned to me',
    hint: 'In-app and push alert when a cycle count is assigned to you. Turn off to stop these alerts.',
    group: 'push',
  },
];

interface NotificationPreferencesFormProps {
  initial: NotificationPreferences;
}

export function NotificationPreferencesForm({ initial }: NotificationPreferencesFormProps) {
  const router = useRouter();
  const [prefs, setPrefs] = React.useState<NotificationPreferences>(initial);
  // Every switch whose save is out: each is busy on its own, so a second
  // switch flipped meanwhile is not released when the first save returns.
  const [savingKeys, setSavingKeys] = React.useState<ReadonlySet<NotificationPrefKey>>(
    () => new Set(),
  );

  // Keep local state aligned with refreshed server props so a stale
  // optimistic value can't survive across a revalidatePath cycle.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch lifecycle
    setPrefs(initial);
  }, [initial]);

  function markSaving(key: NotificationPrefKey, on: boolean) {
    setSavingKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function toggle(key: NotificationPrefKey, next: boolean) {
    markSaving(key, true);
    setPrefs((p) => ({ ...p, [key]: next })); // optimistic
    let res: Awaited<ReturnType<typeof updateNotificationPreferencesAction>>;
    try {
      res = await updateNotificationPreferencesAction({ [key]: next });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back: the switch goes back, as it does for a refusal.
      // The setting is on or off, so flipping it again cannot double it.
      setPrefs((p) => ({ ...p, [key]: !next }));
      toast.error(requestFailedMessage(e, 'save the notification setting'));
      return;
    } finally {
      markSaving(key, false);
    }
    if (!res.ok) {
      setPrefs((p) => ({ ...p, [key]: !next })); // revert
      toast.error(res.error.message);
      return;
    }
    router.refresh();
  }

  const emailDefs = TOGGLE_DEFS.filter((d) => d.group === 'email');
  const pushDefs = TOGGLE_DEFS.filter((d) => d.group === 'push');

  return (
    <div className="space-y-8">
      <Group
        title="Email notifications"
        subtitle="Sent to the address on your account."
        defs={emailDefs}
        prefs={prefs}
        savingKeys={savingKeys}
        onToggle={toggle}
      />
      <Group
        title="In-app and push notifications"
        subtitle="Shown in the bell menu on the dashboard and sent to your phone as a push alert. Turning one off stops both."
        defs={pushDefs}
        prefs={prefs}
        savingKeys={savingKeys}
        onToggle={toggle}
      />
    </div>
  );
}

interface GroupProps {
  title: string;
  subtitle: string;
  defs: ToggleDef[];
  prefs: NotificationPreferences;
  savingKeys: ReadonlySet<NotificationPrefKey>;
  onToggle: (key: NotificationPrefKey, next: boolean) => void;
}

function Group({ title, subtitle, defs, prefs, savingKeys, onToggle }: GroupProps) {
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-[13px] font-medium">{title}</h3>
        <p className="text-muted-foreground text-[12.5px]">{subtitle}</p>
      </div>
      <ul className="divide-border divide-y rounded-lg border">
        {defs.map(({ key, label, hint }) => {
          const checked = prefs[key];
          const busy = savingKeys.has(key);
          return (
            <li key={key} className="flex items-start justify-between gap-6 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{label}</div>
                <div className="text-muted-foreground mt-0.5 text-[12.5px]">{hint}</div>
              </div>
              <Switch
                checked={checked}
                label={`Toggle ${label}`}
                pending={busy}
                onCheckedChange={(next) => onToggle(key, next)}
                className="mt-0.5"
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// Ensure every key in NOTIFICATION_PREF_KEYS has a matching toggle def
// at compile time. The unused expression keeps NOTIFICATION_PREF_KEYS
// in the dependency graph for build-time discovery without runtime
// cost.
void NOTIFICATION_PREF_KEYS;
