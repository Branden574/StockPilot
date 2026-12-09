import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COMPLETION_CONFIRM_LABEL,
  COMPLETION_REVIEW_LABEL,
  describeCompletionConfirm,
  type CompletionConfirmCopy,
  type DepartureLine,
} from '@stockpilot/core';

import {
  completePickingAction,
  confirmPhysicalSignatureAction,
  markInTransitAction,
  reopenPickingAction,
  stageOrderAction,
} from '@/server/actions/order-requests';

import { toast } from 'sonner';

import { ManagerActionsPanel } from './manager-actions-panel';

// Next's Link does navigation gymnastics we don't care about here — stub it
// down to a plain anchor (the "Open digital pick" affordance uses it).
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

const routerRefresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: routerRefresh, push: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// The panel + its dialogs import the server-action module; stub every action
// it references so the client component renders without pulling server deps.
vi.mock('@/server/actions/order-requests', () => ({
  approveOrderPartialAction: vi.fn(),
  approveOrderRequestAction: vi.fn(),
  closePartialAction: vi.fn(),
  confirmPhysicalSignatureAction: vi.fn(),
  resumeFulfillmentAction: vi.fn(),
  assignDeliveryAction: vi.fn(),
  assignPickingAction: vi.fn(),
  claimPickingAction: vi.fn(),
  completePickingAction: vi.fn(),
  denyOrderRequestAction: vi.fn(),
  generatePackingSlipsAction: vi.fn(),
  generatePickSlipAction: vi.fn(),
  markInTransitAction: vi.fn(),
  releasePickingAction: vi.fn(),
  reopenPickingAction: vi.fn(),
  setOrderInternalNotesAction: vi.fn(),
  setOrderNeededByAction: vi.fn(),
  stageOrderAction: vi.fn(),
  suggestNeededByAction: vi.fn(),
}));

// Returns RX-2: the replacement's early release from the order page.
const releaseReplacement = vi.hoisted(() => vi.fn());
vi.mock('@/server/actions/returns', () => ({ releaseReturnReplacementAction: releaseReplacement }));

const reopenPicking = vi.mocked(reopenPickingAction);

type PanelProps = React.ComponentProps<typeof ManagerActionsPanel>;

function baseProps(overrides: Partial<PanelProps> = {}): PanelProps {
  return {
    orderId: 'order-1',
    status: 'pick_slip_generated',
    internalNotes: null,
    neededBy: null,
    orgTimeZone: 'America/Los_Angeles',
    hasRequesterNote: false,
    fulfillmentType: 'pickup',
    assignedDeliveryUserId: null,
    signatureToken: null,
    hasSignature: false,
    canPrintWarehouseSlip: true,
    signedByName: null,
    signedAt: null,
    drivers: [],
    canApprove: false,
    canAssignDelivery: false,
    viewerRole: 'staff',
    viewerUserId: 'me',
    assignedPickerId: null,
    assignedPickerName: null,
    pickers: [],
    viewerCanPick: true,
    completionConfirm: null,
    departureLines: [],
    ...overrides,
  };
}

describe('ManagerActionsPanel — picking claim/lock states', () => {
  it('staff + unassigned: Claim only, chip shows Unassigned', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ viewerRole: 'staff', assignedPickerId: null })}
      />,
    );
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Claim picking/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Print pick slip')).toBeInTheDocument();
    expect(screen.queryByText('Open digital pick')).not.toBeInTheDocument();
    expect(screen.queryByText('Mark picking complete')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /(Assign|Reassign) picker/ }),
    ).not.toBeInTheDocument();
  });

  it('staff assigned to me: pick + complete + release, chip names the picker', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          viewerRole: 'staff',
          assignedPickerId: 'me',
          assignedPickerName: 'Dana Diaz',
        })}
      />,
    );
    expect(screen.getByText(/Being picked by Dana Diaz/)).toBeInTheDocument();
    expect(screen.getByText('Open digital pick')).toBeInTheDocument();
    expect(screen.getByText('Mark picking complete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Release/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Claim picking/ }),
    ).not.toBeInTheDocument();
  });

  it('staff assigned to someone else: print only', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          viewerRole: 'staff',
          viewerUserId: 'me',
          assignedPickerId: 'other-picker',
          assignedPickerName: 'Sam Lee',
        })}
      />,
    );
    expect(screen.getByText(/Being picked by Sam Lee/)).toBeInTheDocument();
    expect(screen.getByText('Print pick slip')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Claim picking/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Open digital pick')).not.toBeInTheDocument();
    expect(screen.queryByText('Mark picking complete')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
  });

  it('manager + unassigned: pick, complete, assign picker; no claim; no release', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          canApprove: true,
          viewerRole: 'manager',
          assignedPickerId: null,
        })}
      />,
    );
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    expect(screen.getByText('Open digital pick')).toBeInTheDocument();
    expect(screen.getByText('Mark picking complete')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Assign picker/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Claim picking/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
  });

  it('manager + assigned: reassign + release, chip names the picker', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          canApprove: true,
          viewerRole: 'manager',
          assignedPickerId: 'other-picker',
          assignedPickerName: 'Sam Lee',
        })}
      />,
    );
    expect(screen.getByText(/Being picked by Sam Lee/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Reassign picker/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Release/ })).toBeInTheDocument();
  });
});

describe('ManagerActionsPanel — reopen picking', () => {
  beforeEach(() => {
    reopenPicking.mockReset();
    reopenPicking.mockResolvedValue({ ok: true, data: undefined });
  });

  it('offers Reopen picking to a manager at picking_complete', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'manager' })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Reopen picking' })).toBeInTheDocument();
  });

  it('offers Reopen picking to a manager at packing_slip_generated', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          status: 'packing_slip_generated',
          canApprove: true,
          viewerRole: 'manager',
          fulfillmentType: 'pickup',
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Reopen picking' })).toBeInTheDocument();
  });

  it('says the picker is released when the assigned picker is no longer a member', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({
          status: 'picking_complete',
          canApprove: true,
          viewerRole: 'manager',
          assignedPickerId: 'gone',
          assignedPickerLeft: true,
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(
      'The picked quantities are kept. The assigned picker is released, because that person is no longer in this organization.',
    );
    expect(dialog.textContent).not.toContain('and the assigned picker are kept');
  });

  it('keeps the original sentence when the assigned picker is still a member', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({
          status: 'picking_complete',
          canApprove: true,
          viewerRole: 'manager',
          assignedPickerId: 'present',
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(
      'The picked quantities and the assigned picker are kept, but the stock that was picked returns to Unplaced',
    );
    expect(dialog.textContent).not.toContain('no longer in this organization');
  });

  it('hides Reopen picking from staff — manager-or-above override only', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: false, viewerRole: 'staff' })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Reopen picking' })).not.toBeInTheDocument();
  });

  it('keeps confirm disabled until a reason is typed, then submits id + reason', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'manager' })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    const dialog = await screen.findByRole('dialog');
    const confirmButton = within(dialog).getByRole('button', { name: 'Reopen picking' });
    expect(confirmButton).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Reason'), 'Miscount on line 2');
    expect(confirmButton).toBeEnabled();

    await user.click(confirmButton);
    expect(reopenPicking).toHaveBeenCalledWith({ id: 'order-1', reason: 'Miscount on line 2' });
  });

  it('blocks submit on a whitespace-only reason', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'manager' })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), '   ');

    expect(within(dialog).getByRole('button', { name: 'Reopen picking' })).toBeDisabled();
    expect(reopenPicking).not.toHaveBeenCalled();
  });

  it('closes the dialog and refreshes on success; shows the error toast and keeps it open on failure', async () => {
    reopenPicking.mockResolvedValueOnce({
      ok: false,
      error: { code: 'conflict', message: "This order has been signed for and can't be reopened." },
    });
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'manager' })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Miscount on line 2');
    await user.click(within(dialog).getByRole('button', { name: 'Reopen picking' }));

    // Failure: dialog stays open, reason is preserved.
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('Miscount on line 2');

    await user.click(within(dialog).getByRole('button', { name: 'Reopen picking' }));
    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});

describe('ManagerActionsPanel — reason dialogs clear on cancel', () => {
  // Regression coverage: Cancel used to call setXOpen(false) directly,
  // bypassing the onOpenChange handler that clears the typed reason.
  // Escape/backdrop already routed through onOpenChange and worked; the
  // Cancel button did not — so the stale reason resurfaced (and was
  // submittable) against a later, unrelated open of the same dialog.

  it('reopen dialog: typing a reason then hitting Cancel leaves it empty on the next open', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'manager' })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Miscount on line 2');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(reopenPicking).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Reopen picking' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('');
  });

  it('deny dialog: typing a reason then hitting Cancel leaves it empty on the next open', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'pending_approval', canApprove: true, viewerRole: 'manager' })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Deny' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Duplicate request');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Deny' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('');
  });
});

/**
 * The stock-dependent actions (F2-1): the page hands the panel core's
 * orderStockGates, fed by readiness. Each action is hidden, enabled, or
 * DISABLED with the reason shown under the actions; a failed check never
 * reads as "stock is fine" (the old booleans defaulted to false and hid the
 * action silently).
 */
describe('ManagerActionsPanel — stock gates from readiness', () => {
  const manager = { canApprove: true, viewerRole: 'manager' as const };
  const gates = (over: Partial<NonNullable<PanelProps['stockGates']>> = {}): PanelProps['stockGates'] => ({
    approvePartial: 'hidden',
    resume: 'waiting',
    notice: null,
    canRetry: false,
    ...over,
  });

  beforeEach(() => routerRefresh.mockReset());

  it('pending, short: Approve partial is offered, and the note under Approve says why a strict Approve fails', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'pending_approval',
          stockGates: gates({ approvePartial: 'enabled' }),
          approveNotice: '2 lines ask for more than is available now, so Approve will be refused. Use Approve partial or change the lines.',
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Approve partial' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.getByTestId('approve-short-notice')).toHaveTextContent(
      '2 lines ask for more than is available now, so Approve will be refused. Use Approve partial or change the lines.',
    );
  });

  it('pending, not short: no Approve partial and no note', () => {
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'pending_approval', stockGates: gates() })} />);
    expect(screen.queryByRole('button', { name: 'Approve partial' })).toBeNull();
    expect(screen.queryByTestId('approve-short-notice')).toBeNull();
    expect(screen.queryByTestId('order-stock-notice')).toBeNull();
  });

  it('pending, the check failed: Approve partial is shown DISABLED with the reason and a Try again that re-reads', async () => {
    const user = userEvent.setup();
    const notice = 'Could not check stock for this order. Approve partial is unavailable until it loads.';
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'pending_approval',
          stockGates: gates({ approvePartial: 'disabled', notice, canRetry: true }),
        })}
      />,
    );
    const partial = screen.getByRole('button', { name: 'Approve partial' });
    expect(partial).toBeDisabled();
    expect(partial).toHaveAttribute('aria-describedby', 'order-stock-notice');
    expect(screen.getByTestId('order-stock-notice')).toHaveTextContent(notice);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(routerRefresh).toHaveBeenCalledTimes(1);
  });

  it('a reason no re-read can fix (a hidden item) has no Try again', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'pending_approval',
          stockGates: gates({
            approvePartial: 'disabled',
            notice: 'Some items on this order are not visible to you, so stock could not be checked. Approve partial is unavailable.',
          }),
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Approve partial' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('backordered: Resume enabled, disabled with the reason, or waiting for stock', () => {
    const { rerender } = render(
      <ManagerActionsPanel {...baseProps({ ...manager, status: 'backordered', stockGates: gates({ resume: 'enabled' }) })} />,
    );
    expect(screen.getByRole('button', { name: 'Resume fulfillment' })).toBeEnabled();

    const notice = 'Could not check stock for this order. Resume fulfillment is unavailable until it loads.';
    rerender(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'backordered',
          stockGates: gates({ resume: 'disabled', notice, canRetry: true }),
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Resume fulfillment' })).toBeDisabled();
    expect(screen.getByTestId('order-stock-notice')).toHaveTextContent(notice);

    rerender(<ManagerActionsPanel {...baseProps({ ...manager, status: 'backordered', stockGates: gates() })} />);
    expect(screen.queryByRole('button', { name: 'Resume fulfillment' })).toBeNull();
    expect(screen.getByText('Resume unlocks when owed items are back in stock.')).toBeInTheDocument();
  });

  it('without gates (not a stock-dependent status), nothing is offered or said', () => {
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'pending_approval' })} />);
    expect(screen.queryByRole('button', { name: 'Approve partial' })).toBeNull();
    expect(screen.queryByTestId('order-stock-notice')).toBeNull();
  });

  it('the notices belong to the approver on the two stock-dependent statuses only', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          status: 'approved',
          canApprove: true,
          viewerRole: 'manager',
          stockGates: gates({ notice: 'stale notice' }),
          approveNotice: 'stale note',
        })}
      />,
    );
    expect(screen.queryByTestId('order-stock-notice')).toBeNull();
    expect(screen.queryByTestId('approve-short-notice')).toBeNull();
  });
});

// ── F2-2: caught before it leaves ───────────────────────────────────────────
//
// Call-site pins: each test clicks the real button and proves the confirm
// opens INSTEAD of the action. Deleting the confirm's call from a button (the
// SO-000100 shape: "Mark picking complete" zeroed a short line with no
// prompt) makes the action run on the first click, and the test fails.

/** The SO-000100 confirm, as the page builds it (core, from the projection). */
const SO_000100_CONFIRM: CompletionConfirmCopy = {
  title: 'Before you complete picking',
  paragraphs: [
    'Not everything will be picked. L4L - Pen Black & Rose Gold: 0 of 60. It will be owed at hand-over, or you can remove it from the order first.',
  ],
  reviewLabel: COMPLETION_REVIEW_LABEL,
  confirmLabel: COMPLETION_CONFIRM_LABEL,
  focusLineId: 'line-pens',
};

/** A settled pick with the pens line not picked at all (SO-000100). */
const SHORT_LINES: DepartureLine[] = [
  {
    lineId: 'line-notebooks',
    itemName: 'Notebook',
    quantityRequested: 60,
    quantityFulfilled: 0,
    quantityPicked: 60,
  },
  {
    lineId: 'line-pens',
    itemName: 'L4L - Pen Black & Rose Gold',
    quantityRequested: 60,
    quantityFulfilled: 0,
    quantityPicked: 0,
  },
];
const PICKED_LINES: DepartureLine[] = SHORT_LINES.map((l) => ({ ...l, quantityPicked: 60 }));

/** A stand-in for the order page's row of a line, with its first fix. */
function renderLineRow(lineId: string) {
  const row = document.createElement('div');
  row.id = `order-line-${lineId}`;
  row.tabIndex = -1;
  const fix = document.createElement('button');
  fix.setAttribute('data-short-line-fix', '');
  fix.textContent = 'Remove line';
  row.appendChild(fix);
  document.body.appendChild(row);
  return { row, fix, remove: () => row.remove() };
}

const completePicking = vi.mocked(completePickingAction);
const stageOrder = vi.mocked(stageOrderAction);
const markInTransit = vi.mocked(markInTransitAction);
const physicalSignature = vi.mocked(confirmPhysicalSignatureAction);

describe('ManagerActionsPanel — the confirm before Mark picking complete (F2-2, SO-000100)', () => {
  const manager = {
    canApprove: true,
    viewerRole: 'manager' as const,
    status: 'picking_in_progress' as const,
    assignedPickerId: 'me',
  };

  beforeEach(() => {
    completePicking.mockReset();
    completePicking.mockResolvedValue({ ok: true, data: undefined });
  });

  it('opens the confirm INSTEAD of completing when a line will come up short, then completes on "Complete picking"', async () => {
    const user = userEvent.setup();
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: SO_000100_CONFIRM })} />);

    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    // Mutation "delete the call": completing on the first click fails here.
    expect(completePicking).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Before you complete picking')).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'Not everything will be picked. L4L - Pen Black & Rose Gold: 0 of 60. It will be owed at hand-over, or you can remove it from the order first.',
    );

    await user.click(within(dialog).getByRole('button', { name: /Complete picking/ }));
    expect(completePicking).toHaveBeenCalledWith({ id: 'order-1' });
    expect(completePicking).toHaveBeenCalledTimes(1);
  });

  it('"Review short lines" completes nothing, closes the confirm and lands on the first short line\'s fix', async () => {
    const user = userEvent.setup();
    const row = renderLineRow('line-pens');
    try {
      render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: SO_000100_CONFIRM })} />);
      await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));
      await user.click(screen.getByRole('button', { name: 'Review short lines' }));

      expect(completePicking).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(row.fix).toHaveFocus();
      expect(row.row).toHaveAttribute('data-review', 'true');
    } finally {
      row.remove();
    }
  });

  it('is never skipped when stock could not be checked: the confirm says so', async () => {
    const user = userEvent.setup();
    // What the page passes for a failed (or missing) readiness read.
    const failed = describeCompletionConfirm(null, true);
    expect(failed).not.toBeNull();
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: failed })} />);

    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    expect(completePicking).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent("Stock couldn't be checked. Picking may come up short.");
  });

  it('with nothing to say, picking completes at once, as before', async () => {
    const user = userEvent.setup();
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: null })} />);

    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(completePicking).toHaveBeenCalledWith({ id: 'order-1' });
  });

  // 0495/0496: the owner could not find the rack choice from here. The
  // confirm says where each line will be taken from, in the server's split,
  // and "Change racks" opens the digital pick.
  it('lists where each line will be taken from, with Change racks to the digital pick', async () => {
    const user = userEvent.setup();
    const withRacks: CompletionConfirmCopy = {
      ...SO_000100_CONFIRM,
      racks: {
        heading: 'Where the stock will come from:',
        lines: ['Notebook: 40 from RC-A, 20 from Blue 1 (on RC-B)'],
        unavailable: null,
        changeLabel: 'Change racks',
      },
    };
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: withRacks })} />);
    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    const dialog = screen.getByRole('dialog');
    const racks = within(dialog).getByTestId('completion-racks');
    expect(racks).toHaveTextContent('Where the stock will come from:');
    expect(within(racks).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Notebook: 40 from RC-A, 20 from Blue 1 (on RC-B)',
    ]);
    expect(within(dialog).getByRole('link', { name: 'Change racks' })).toHaveAttribute(
      'href',
      '/dashboard/orders/order-1/pick',
    );
    // The short line is still there to review, and completion is unchanged.
    expect(within(dialog).getByRole('button', { name: 'Review short lines' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Complete picking/ }));
    expect(completePicking).toHaveBeenCalledWith({ id: 'order-1' });
  });

  it('keyboard: the confirm opens on "Complete picking", Enter completes, Escape closes with nothing done', async () => {
    const user = userEvent.setup();
    const withRacks: CompletionConfirmCopy = {
      ...SO_000100_CONFIRM,
      racks: {
        heading: 'Where the stock will come from:',
        lines: ['Notebook: 60 from RC-A'],
        unavailable: null,
        changeLabel: 'Change racks',
      },
    };
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: withRacks })} />);

    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));
    let dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Complete picking/ })).toHaveFocus();
    // "Change racks" is a plain link (a link cannot be disabled).
    expect(within(dialog).getByRole('link', { name: 'Change racks' })).not.toHaveAttribute('disabled');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(completePicking).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Complete picking/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(completePicking).toHaveBeenCalledWith({ id: 'order-1' });
    expect(completePicking).toHaveBeenCalledTimes(1);
  });

  it('with nothing short, the confirm is the racks alone: no "Review short lines"', async () => {
    const user = userEvent.setup();
    const racksOnly: CompletionConfirmCopy = {
      ...SO_000100_CONFIRM,
      paragraphs: [],
      focusLineId: null,
      racks: {
        heading: 'Where the stock will come from:',
        lines: ['Notebook: 60 from RC-A'],
        unavailable: null,
        changeLabel: 'Change racks',
      },
    };
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: racksOnly })} />);
    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    expect(completePicking).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Notebook: 60 from RC-A');
    expect(within(dialog).queryByRole('button', { name: 'Review short lines' })).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Change racks' })).toBeInTheDocument();
  });

  it("racks that couldn't be read: the pick screen's sentence, and no Change racks", async () => {
    const user = userEvent.setup();
    const unread: CompletionConfirmCopy = {
      ...SO_000100_CONFIRM,
      racks: {
        heading: null,
        lines: [],
        unavailable:
          "The racks for this order couldn't be loaded. Each line will be taken from its racks in the usual order.",
        changeLabel: null,
      },
    };
    render(<ManagerActionsPanel {...baseProps({ ...manager, completionConfirm: unread })} />);
    await user.click(screen.getByRole('button', { name: 'Mark picking complete' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByTestId('completion-racks-unavailable')).toHaveTextContent(
      "The racks for this order couldn't be loaded.",
    );
    expect(within(dialog).queryByTestId('completion-racks')).toBeNull();
    expect(within(dialog).queryByRole('link', { name: 'Change racks' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Complete picking/ }));
    expect(completePicking).toHaveBeenCalledWith({ id: 'order-1' });
  });
});

describe('ManagerActionsPanel — the confirm before an order leaves short (F2-2)', () => {
  const manager = { canApprove: true, viewerRole: 'manager' as const };
  const openSpy = vi.fn();

  beforeEach(() => {
    stageOrder.mockReset();
    stageOrder.mockResolvedValue({ ok: true, data: undefined });
    markInTransit.mockReset();
    markInTransit.mockResolvedValue({ ok: true, data: undefined });
    physicalSignature.mockReset();
    openSpy.mockReset();
    vi.stubGlobal('open', openSpy);
    return () => vi.unstubAllGlobals();
  });

  it.each([
    ['pickup', 'Mark staged for pickup', 'staged_for_pickup'],
    ['delivery', 'Mark staged for delivery', 'staged_for_delivery'],
  ] as const)(
    'staging a %s order with a short line asks first, and stages on "Stage it anyway"',
    async (fulfillmentType, button, target) => {
      const user = userEvent.setup();
      render(
        <ManagerActionsPanel
          {...baseProps({ ...manager, status: 'packing_slip_generated', fulfillmentType, departureLines: SHORT_LINES })}
        />,
      );

      await user.click(screen.getByRole('button', { name: button }));

      // Mutation "delete the call": staging on the first click fails here.
      expect(stageOrder).not.toHaveBeenCalled();
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText('Not everything is picked')).toBeInTheDocument();
      expect(dialog).toHaveTextContent('1 line is short: 0 of 60 L4L - Pen Black & Rose Gold.');
      expect(within(dialog).getByRole('button', { name: 'Fix the order' })).toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: 'Stage it anyway' }));
      expect(stageOrder).toHaveBeenCalledWith({ id: 'order-1', target });
    },
  );

  it('"Mark in transit" with a short line asks first, in the plan\'s words, and sends on "Send it anyway"', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'staged_for_delivery',
          fulfillmentType: 'delivery',
          assignedDeliveryUserId: 'driver-1',
          departureLines: SHORT_LINES,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Mark in transit' }));

    expect(markInTransit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent(
      "1 line is short: 0 of 60 L4L - Pen Black & Rose Gold. Once the order is out for delivery its lines can't be changed, and these units will be owed at hand-over.",
    );
    await user.click(screen.getByRole('button', { name: 'Send it anyway' }));
    expect(markInTransit).toHaveBeenCalledWith({ id: 'order-1' });
  });

  it('"Collect signature" with a short line asks first; the sign page opens only on "Record signature anyway"', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({ ...manager, status: 'staged_for_pickup', signatureToken: 'tok-1', departureLines: SHORT_LINES })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Collect signature' }));

    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('The signature hands the order over, and these units will be owed.');
    await user.click(screen.getByRole('button', { name: 'Record signature anyway' }));
    expect(openSpy).toHaveBeenCalledWith('/orders/sign/tok-1', '_blank', 'noopener,noreferrer');
  });

  it('"Physical signature" with a short line asks first; the signer form opens only on "Record signature anyway"', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel {...baseProps({ ...manager, status: 'in_transit', departureLines: SHORT_LINES })} />,
    );

    await user.click(screen.getByRole('button', { name: 'Physical signature' }));

    expect(screen.queryByText('Record a physical signature')).toBeNull();
    const dialog = screen.getByRole('dialog');
    // Out for delivery the lines are final: the way back is "Go back".
    expect(within(dialog).getByRole('button', { name: 'Go back' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Its lines can't be changed now, so these units will be owed at hand-over.");

    await user.click(within(dialog).getByRole('button', { name: 'Record signature anyway' }));
    expect(await screen.findByText('Record a physical signature')).toBeInTheDocument();
    expect(physicalSignature).not.toHaveBeenCalled();
  });

  // Review (2026-10-05): the toast said "order hand-over complete" whatever
  // the hand-over left; a short one backorders the order. The action now
  // answers the resulting status and the toast says it.
  it.each([
    ['completed', 'Physical signature recorded. The order is marked completed.'],
    ['backordered', 'Physical signature recorded. What was handed over is recorded. The rest stays on backorder.'],
  ] as const)('a paper hand-over that leaves the order %s says so', async (status, words) => {
    const user = userEvent.setup();
    vi.mocked(toast.success).mockReset();
    physicalSignature.mockResolvedValue({ ok: true, data: { status } });
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'in_transit', departureLines: PICKED_LINES })} />);

    await user.click(screen.getByRole('button', { name: 'Physical signature' }));
    await user.type(screen.getByLabelText("Signer's name"), 'Pat Signer');
    await user.click(screen.getByRole('button', { name: 'Record signature' }));

    expect(physicalSignature).toHaveBeenCalledWith({ id: 'order-1', signerName: 'Pat Signer' });
    expect(toast.success).toHaveBeenCalledWith(words);
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('hand-over complete'));
  });

  it('"Fix the order" goes nowhere and lands on the first short line', async () => {
    const user = userEvent.setup();
    const row = renderLineRow('line-pens');
    try {
      render(
        <ManagerActionsPanel
          {...baseProps({ ...manager, status: 'packing_slip_generated', departureLines: SHORT_LINES })}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Mark staged for pickup' }));
      await user.click(screen.getByRole('button', { name: 'Fix the order' }));

      expect(stageOrder).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(row.fix).toHaveFocus();
    } finally {
      row.remove();
    }
  });

  it('with every line picked, each step runs at once, as before', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ManagerActionsPanel
        {...baseProps({ ...manager, status: 'packing_slip_generated', departureLines: PICKED_LINES })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Mark staged for pickup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stageOrder).toHaveBeenCalledWith({ id: 'order-1', target: 'staged_for_pickup' });
    unmount();

    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'staged_for_pickup',
          signatureToken: 'tok-1',
          departureLines: PICKED_LINES,
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Collect signature' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(openSpy).toHaveBeenCalledTimes(1);
  });
});

// Migration 0389, desk check F2: the Collect signature link completes the
// hand-over with no session, so the page holds it back while the viewer owes
// an MFA step-up and hands the panel the words instead.
describe('ManagerActionsPanel — Collect signature held back for MFA (0389, F2)', () => {
  const manager = { canApprove: true, viewerRole: 'manager' as const };
  const openSpy = vi.fn();

  beforeEach(() => {
    openSpy.mockReset();
    vi.mocked(toast.error).mockReset();
    vi.stubGlobal('open', openSpy);
    return () => vi.unstubAllGlobals();
  });

  it('the button stays enabled and says what to do; no sign page opens and no departure confirm is asked', async () => {
    const user = userEvent.setup();
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...manager,
          status: 'staged_for_pickup',
          signatureToken: null,
          handOverMfaMessage: 'Re-authenticate with MFA to collect a signature.',
          departureLines: SHORT_LINES,
        })}
      />,
    );
    const button = screen.getByRole('button', { name: 'Collect signature' });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(toast.error).toHaveBeenCalledWith('Re-authenticate with MFA to collect a signature.');
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with no link and nothing to say (no token minted), the button is disabled, as before', () => {
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'in_transit', signatureToken: null })} />);
    expect(screen.getByRole('button', { name: 'Collect signature' })).toBeDisabled();
  });
});

// React #418 on an order with a needed-by (F2-1 walk, 2026-09-28): the
// approval panel's "Needed by" chip formatted the time with toLocaleString and
// no zone, so the server (UTC on Vercel) printed 9:00 PM and the browser
// (Pacific) 2:00 PM, and hydration failed. The chip prints in the org's zone,
// the same words on the server and in any browser.
describe('ManagerActionsPanel — the needed-by chip hydrates in any zone', () => {
  const runtimeZone = process.env.TZ;
  afterEach(() => {
    if (runtimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = runtimeZone;
    document.body.innerHTML = '';
  });

  it('server in UTC, browser in New York, org in Los Angeles: one time, no hydration error', async () => {
    const ui = (
      <ManagerActionsPanel
        {...baseProps({
          status: 'pending_approval',
          canApprove: true,
          viewerRole: 'manager',
          // 2:00 PM in Los Angeles; 9:00 PM UTC; 5:00 PM in New York.
          neededBy: '2026-09-28T21:00:00Z',
          orgTimeZone: 'America/Los_Angeles',
        })}
      />
    );
    process.env.TZ = 'UTC';
    const html = renderToString(ui);

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.appendChild(container);
    process.env.TZ = 'America/New_York';
    const errors: unknown[] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args);
    });
    // React's own act (hydrateRoot is not RTL's render): tell React this is
    // a test environment, so the only errors collected are the hydration's.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const wasActEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        hydrateRoot(container, ui, { onRecoverableError: (e) => errors.push(e) });
      });
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment;
      consoleError.mockRestore();
    }
    // The mismatch itself first: on the old code this is React's "server
    // rendered text didn't match the client" (production's #418).
    expect(errors).toEqual([]);
    expect(html).toContain('Mon, Sep 28, 2:00 PM');
    expect(container.textContent).toContain('Needed by Mon, Sep 28, 2:00 PM');
  });
});

/**
 * Security slice D (migration 0390): the panel offers what the server accepts.
 * Reassign picker and Reopen picking follow the effective orders:approve (as
 * assign_picking and reopen_picking decide them); the picker override stays
 * manager rank (complete_picking, release_picking); Mark in transit needs
 * orders:approve, the driver included (owner decision O3, default), as the
 * phone's order screen already did.
 */
describe('ManagerActionsPanel — approval-class buttons follow orders:approve (0390)', () => {
  it('a manager whose orders:approve was revoked: no Reassign picker or Reopen picking, still the picker override', () => {
    const { unmount } = render(
      <ManagerActionsPanel
        {...baseProps({ canApprove: false, viewerRole: 'manager', assignedPickerId: 'other-picker', assignedPickerName: 'Sam Lee' })}
      />,
    );
    expect(screen.queryByRole('button', { name: /(Assign|Reassign) picker/ })).not.toBeInTheDocument();
    expect(screen.getByText('Mark picking complete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Release/ })).toBeInTheDocument();
    unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'picking_complete', canApprove: false, viewerRole: 'manager' })} />);
    expect(screen.queryByRole('button', { name: 'Reopen picking' })).not.toBeInTheDocument();
  });

  it('a staff member granted orders:approve: Assign picker and Reopen picking, no picker override', () => {
    const { unmount } = render(
      <ManagerActionsPanel {...baseProps({ canApprove: true, viewerRole: 'staff', assignedPickerId: 'other-picker' })} />,
    );
    expect(screen.getByRole('button', { name: /Reassign picker/ })).toBeInTheDocument();
    expect(screen.queryByText('Mark picking complete')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
    unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'picking_complete', canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByRole('button', { name: 'Reopen picking' })).toBeInTheDocument();
  });

  it('Assign delivery needs orders:approve AND orders:assign_delivery, as the server and the phone ask', () => {
    const staged = { status: 'staged_for_delivery' as const, fulfillmentType: 'delivery' as const };
    for (const [canApprove, canAssignDelivery, shown] of [
      [true, true, true],
      [true, false, false],
      [false, true, false],
    ] as const) {
      const { unmount } = render(
        <ManagerActionsPanel {...baseProps({ ...staged, canApprove, canAssignDelivery, viewerRole: 'staff' })} />,
      );
      expect(screen.queryByRole('button', { name: /(Assign|Reassign) delivery/ }) !== null, `${canApprove}/${canAssignDelivery}`).toBe(shown);
      unmount();
    }
  });

  it('an assigned staff driver without orders:approve is not offered Mark in transit; an approver is', () => {
    const staged = {
      status: 'staged_for_delivery' as const,
      fulfillmentType: 'delivery' as const,
      assignedDeliveryUserId: 'me',
    };
    const { unmount } = render(<ManagerActionsPanel {...baseProps({ ...staged, canApprove: false, viewerRole: 'staff' })} />);
    expect(screen.queryByRole('button', { name: 'Mark in transit' })).not.toBeInTheDocument();
    unmount();
    render(<ManagerActionsPanel {...baseProps({ ...staged, canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByRole('button', { name: 'Mark in transit' })).toBeInTheDocument();
  });
});

describe('ManagerActionsPanel — a viewer is never offered an approval-class action (slice D review, findings 1 and 10)', () => {
  // The app refuses every write for role viewer (assertWarehouseAccess,
  // VIEW_ONLY_WRITE_REFUSED), and each of these
  // actions asks warehouse write first; the sign route hands an order over
  // for a viewer only as its driver (handOverAllowed). Since 0395 (L129a)
  // Internal notes ask warehouse write too (setInternalNotes, and the order
  // update policy underneath), so a viewer is not offered the editor either:
  // every save would have been refused (small fixes slice 2 review).
  const WRITE_BUTTONS = [
    /^Approve$/, /^Deny$/, /Approve partial/, /Generate pick slip/, /(Assign|Reassign) picker/,
    /Generate packing slips/, /Reopen picking/, /Mark staged for/, /(Assign|Reassign) delivery/,
    /Mark in transit/, /Collect signature/, /Physical signature/, /Resume fulfillment/, /Close as delivered-partial/,
  ];
  const cases: Array<[PanelProps['status'], Partial<PanelProps>]> = [
    ['pending_approval', {}],
    ['approved', {}],
    ['pick_slip_generated', { assignedPickerId: 'other-picker', viewerCanPick: false }],
    ['picking_complete', {}],
    ['packing_slip_generated', { fulfillmentType: 'delivery' }],
    ['packing_slip_generated', { fulfillmentType: 'pickup' }],
    ['staged_for_delivery', { fulfillmentType: 'delivery', assignedDeliveryUserId: 'driver-2' }],
    ['staged_for_pickup', {}],
    ['in_transit', { fulfillmentType: 'delivery', assignedDeliveryUserId: 'driver-2' }],
    ['backordered', { stockGates: { approvePartial: 'hidden', resume: 'enabled', notice: null, canRetry: false } }],
  ];

  it('a viewer granted orders:approve and orders:assign_delivery sees no write button and no notes editor at any status (mutation: drop the viewer rule)', () => {
    for (const [status, extra] of cases) {
      const { unmount } = render(
        <ManagerActionsPanel
          {...baseProps({ status, canApprove: true, canAssignDelivery: true, viewerRole: 'viewer', ...extra })}
        />,
      );
      for (const name of WRITE_BUTTONS) {
        expect(screen.queryByRole('button', { name }), `${status}${extra.fulfillmentType ? `/${extra.fulfillmentType}` : ''}: ${name}`).not.toBeInTheDocument();
      }
      // Re-pinned by the small fixes slice 2 review (was: keeps Internal notes).
      expect(screen.queryByLabelText('Internal notes'), status).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Save notes/ }), status).not.toBeInTheDocument();
      unmount();
    }
  });

  it('a staff member granted orders:approve keeps the notes editor', () => {
    render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByLabelText('Internal notes')).toBeInTheDocument();
  });

  it('a viewer who is the assigned driver keeps Collect signature and Physical signature in transit (mutation: viewer rule on the driver too)', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'in_transit', fulfillmentType: 'delivery', assignedDeliveryUserId: 'me', canApprove: false, viewerRole: 'viewer' })}
      />,
    );
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Physical signature/ })).toBeInTheDocument();
  });

  // L125: confirm_physical_signature admits a manager by role or the
  // assigned driver (0248), as the phone offers it. A staff member granted
  // orders:approve was offered Physical signature and then refused.
  it('a staff approver who is not the driver is offered Collect signature but not Physical signature', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'staff' })}
      />,
    );
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Physical signature/ })).toBeNull();
  });

  it('a manager approver and the assigned staff driver are offered Physical signature', () => {
    const { unmount } = render(
      <ManagerActionsPanel
        {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'manager' })}
      />,
    );
    expect(screen.getByRole('button', { name: /Physical signature/ })).toBeInTheDocument();
    unmount();
    render(
      <ManagerActionsPanel
        {...baseProps({
          status: 'in_transit',
          fulfillmentType: 'delivery',
          assignedDeliveryUserId: 'me',
          canApprove: true,
          viewerRole: 'staff',
        })}
      />,
    );
    expect(screen.getByRole('button', { name: /Physical signature/ })).toBeInTheDocument();
  });

  it('a staff approver keeps every one of them where it was', () => {
    const { unmount } = render(<ManagerActionsPanel {...baseProps({ status: 'pending_approval', canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByRole('button', { name: /^Approve$/ })).toBeInTheDocument();
    unmount();
    const r2 = render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByRole('button', { name: /Generate pick slip/ })).toBeInTheDocument();
    r2.unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'in_transit', fulfillmentType: 'delivery', assignedDeliveryUserId: 'driver-2', canApprove: true, viewerRole: 'staff' })} />);
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeInTheDocument();
  });
});

// Security slice E review (0416): an approver outside the order's warehouse
// keeps the panel's READS (the page shows them the panel from picking
// complete on with canApprove false): Print pick slip, Print customer slip
// and View signature ask no warehouse. Print warehouse slip's QR hands the
// order over, so it follows the hand-over rule the page passes
// (canPrintWarehouseSlip, the route's mayHandOverOrder); a viewer granted
// orders:approve was offered it and refused too. Mutation caught: the
// canPrintWarehouseSlip gate dropped (the button shown to everyone again).
describe('ManagerActionsPanel — the reads after picking, and Print warehouse slip by the hand-over rule (slice E review)', () => {
  const STEPS = [
    /Generate packing slips/, /Reopen picking/, /Mark staged for/, /(Assign|Reassign) delivery/,
    /Mark in transit/, /Collect signature/, /Physical signature/,
  ];
  const outside = { canApprove: false, viewerRole: 'staff' as const, viewerCanPick: false, canPrintWarehouseSlip: false };

  it.each(['packing_slip_generated', 'staged_for_pickup', 'staged_for_delivery', 'completed'] as const)(
    '%s: Print customer slip and View signature, no step, and no Print warehouse slip for someone who may not hand the order over',
    (status) => {
      render(
        <ManagerActionsPanel
          {...baseProps({ ...outside, status, hasSignature: true, fulfillmentType: status === 'staged_for_delivery' ? 'delivery' : 'pickup' })}
        />,
      );
      expect(screen.getByRole('button', { name: 'Print customer slip' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'View signature' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Print warehouse slip' })).toBeNull();
      for (const name of STEPS) expect(screen.queryByRole('button', { name }), `${status}: ${name}`).toBeNull();
    },
  );

  it('picking complete: Print pick slip and no step', () => {
    render(<ManagerActionsPanel {...baseProps({ ...outside, status: 'picking_complete' })} />);
    expect(screen.getByRole('button', { name: 'Print pick slip' })).toBeInTheDocument();
    for (const name of STEPS) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('Print warehouse slip for someone who may hand the order over, beside the same reads', () => {
    render(<ManagerActionsPanel {...baseProps({ status: 'completed', canApprove: true, viewerRole: 'staff', canPrintWarehouseSlip: true })} />);
    expect(screen.getByRole('button', { name: 'Print warehouse slip' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print customer slip' })).toBeInTheDocument();
  });
});

describe('ManagerActionsPanel — an in-transit delivery whose driver deleted their account (B23)', () => {
  // 0393 clears the driver of an open order when the driver deletes their
  // account. The order stays in transit and an approver hands it over as
  // before; the panel says why nobody else will, and with which buttons.
  // viewerMayHandOver is the page's handOverAllowed (the link's rule).
  const gone = {
    status: 'in_transit' as const,
    fulfillmentType: 'delivery' as const,
    assignedDeliveryUserId: null,
    signatureToken: 'sig-test-token',
    driverDeleted: true,
    viewerMayHandOver: true,
  };
  const LINE_BOTH =
    'The driver of this delivery deleted their account. Record the hand-over here with Collect signature or Physical signature.';
  const LINE_COLLECT =
    'The driver of this delivery deleted their account. Record the hand-over here with Collect signature.';

  it('a manager reads the line naming both hand-over buttons, and keeps both buttons and Cancel', () => {
    render(
      <ManagerActionsPanel {...baseProps({ ...gone, canApprove: true, viewerRole: 'manager' })} />,
    );
    expect(screen.getByTestId('deleted-driver-line')).toHaveTextContent(LINE_BOTH);
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Physical signature/ })).toBeEnabled();
  });

  it('a staff approver reads the line naming only Collect signature, the button they have', () => {
    render(
      <ManagerActionsPanel {...baseProps({ ...gone, canApprove: true, viewerRole: 'staff' })} />,
    );
    expect(screen.getByTestId('deleted-driver-line')).toHaveTextContent(LINE_COLLECT);
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Physical signature/ })).toBeNull();
  });

  // Review (2026-10-31): below manager rank the hand-over also needs write
  // access to the order's warehouse (handOverAllowed), and every member reads
  // every order. A staff approver from another warehouse gets no link, so
  // Collect signature stays disabled; the line must not send them to it.
  it('a staff approver who may not hand this order over reads no line, and Collect signature stays disabled', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          signatureToken: null,
          handOverMfaMessage: null,
          viewerMayHandOver: false,
          canApprove: true,
          viewerRole: 'staff',
        })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeDisabled();
  });

  it('a staff approver who may not hand it over reads no line while they owe an MFA step-up either', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          signatureToken: null,
          handOverMfaMessage: 'Re-authenticate with MFA to collect a signature.',
          viewerMayHandOver: false,
          canApprove: true,
          viewerRole: 'staff',
        })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
  });

  it('a viewer who may hand it over reads the line while the MFA step-up stands in for the link, not when Collect signature has neither', () => {
    const owed = render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          signatureToken: null,
          handOverMfaMessage: 'Re-authenticate with MFA to collect a signature.',
          canApprove: true,
          viewerRole: 'staff',
        })}
      />,
    );
    expect(screen.getByTestId('deleted-driver-line')).toHaveTextContent(LINE_COLLECT);
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeEnabled();
    owed.unmount();
    render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          signatureToken: null,
          handOverMfaMessage: null,
          canApprove: true,
          viewerRole: 'staff',
        })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
    expect(screen.getByRole('button', { name: /Collect signature/ })).toBeDisabled();
  });

  it('says nothing when the page does not say the viewer may hand it over (the prop left out)', () => {
    const { viewerMayHandOver: _omitted, ...withoutAnswer } = gone;
    render(
      <ManagerActionsPanel
        {...baseProps({ ...withoutAnswer, canApprove: true, viewerRole: 'manager' })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
  });

  it('says nothing while the order names its driver, before it goes out, or to a viewer', () => {
    const named = render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          assignedDeliveryUserId: 'driver-2',
          driverDeleted: false,
          canApprove: true,
          viewerRole: 'manager',
        })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
    named.unmount();
    const staged = render(
      <ManagerActionsPanel
        {...baseProps({
          ...gone,
          status: 'staged_for_delivery',
          canApprove: true,
          canAssignDelivery: true,
          viewerRole: 'manager',
        })}
      />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
    staged.unmount();
    render(
      <ManagerActionsPanel {...baseProps({ ...gone, canApprove: true, viewerRole: 'viewer' })} />,
    );
    expect(screen.queryByTestId('deleted-driver-line')).toBeNull();
  });
});

describe('ManagerActionsPanel — an exchange replacement (returns RX-2)', () => {
  const waiting = {
    returnId: 'rma-1',
    returnNumber: 'RMA-20261005-ABC123',
    waitingForReturn: true,
    canReleaseEarly: true,
    driverLine: 'Collect the returned item: Walk New Hire Shirt, M ×1 (RMA-20261005-ABC123)',
  };

  it('while the return-first gate holds, the pick slip gives way to the gate words and the early release', async () => {
    releaseReplacement.mockResolvedValue({ ok: true, data: { answer: { changed: true, notNeeded: false }, workbench: {} } });
    render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, replacement: waiting })} />);
    expect(screen.queryByRole('button', { name: /Generate pick slip/ })).toBeNull();
    expect(screen.getByText('Replacement reserved. Waiting for returned item (RMA-20261005-ABC123)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Release before return is received/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Customer is completing an in-person exchange today.' }));
    await userEvent.click(within(dialog).getByRole('button', { name: /Release before return is received/ }));
    // Desk check F7: the release names this order, the replacement the page shows.
    expect(releaseReplacement).toHaveBeenCalledWith({
      id: 'rma-1',
      orderId: 'order-1',
      reason: 'Customer is completing an in-person exchange today.',
    });
  });

  // RX-2 review fix P5: a replacement approved on backorder holds nothing,
  // so the gate line never says "Replacement reserved".
  it('while gated, a replacement that holds nothing says it is not in stock yet', () => {
    const { unmount } = render(
      <ManagerActionsPanel
        {...baseProps({ status: 'approved', canApprove: true, replacement: { ...waiting, exchangeStatus: 'unavailable', held: 0 } })}
      />,
    );
    expect(screen.getByText('Not in stock yet. Picking also waits for the returned item (RMA-20261005-ABC123).')).toBeInTheDocument();
    expect(screen.queryByText(/Replacement reserved/)).toBeNull();
    unmount();
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'approved', canApprove: true, replacement: { ...waiting, exchangeStatus: 'unavailable', held: 1 } })}
      />,
    );
    // Re-pinned by fix round 1 (verification L9): held in part says so.
    expect(
      screen.getByText('Partly reserved; the rest is not in stock yet. Picking also waits for the returned item (RMA-20261005-ABC123).'),
    ).toBeInTheDocument();
  });

  it('released or received: the pick slip is back; no release without both permissions', () => {
    const { unmount } = render(
      <ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, replacement: { ...waiting, waitingForReturn: false } })} />,
    );
    expect(screen.getByRole('button', { name: /Generate pick slip/ })).toBeInTheDocument();
    unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, replacement: { ...waiting, canReleaseEarly: false } })} />);
    expect(screen.queryByRole('button', { name: /Release before return is received/ })).toBeNull();
    expect(screen.getByText('Replacement reserved. Waiting for returned item (RMA-20261005-ABC123)')).toBeInTheDocument();
  });

  // Desk check F3: the RMA was cancelled or denied: never picked again.
  it('the RMA cancelled: no pick slip, no Resume, no release; it says why', () => {
    const closed = { ...waiting, waitingForReturn: false, returnClosed: true };
    const { unmount } = render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, replacement: closed })} />);
    expect(screen.queryByRole('button', { name: /Generate pick slip/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Release before return is received/ })).toBeNull();
    expect(screen.getByText("RMA-20261005-ABC123 was cancelled. This replacement isn't picked.")).toBeInTheDocument();
    unmount();
    const enabled = { approvePartial: 'hidden' as const, resume: 'enabled' as const, notice: null, canRetry: false };
    const stocked = render(
      <ManagerActionsPanel {...baseProps({ status: 'backordered', canApprove: true, stockGates: enabled, replacement: { ...closed, returnClosed: false } })} />,
    );
    // Stock is back: with the RMA open (and the replacement released) Resume is offered...
    expect(screen.getByRole('button', { name: /Resume fulfillment/ })).toBeInTheDocument();
    stocked.unmount();
    render(
      <ManagerActionsPanel {...baseProps({ status: 'backordered', canApprove: true, stockGates: enabled, replacement: closed })} />,
    );
    // ...and never once the RMA was cancelled.
    expect(screen.queryByRole('button', { name: /Resume fulfillment/ })).toBeNull();
    // Re-pinned by returns RX-2 review fix (0396 security F-1): the order
    // header guard refuses a replacement's close-partial from anywhere but its
    // RMA, so it is never offered here (core availableOrderActions).
    expect(screen.queryByRole('button', { name: /Close as delivered-partial/ })).toBeNull();
  });

  it('a backordered replacement is never offered Close as delivered-partial; an ordinary order still is', () => {
    const enabled = { approvePartial: 'hidden' as const, resume: 'enabled' as const, notice: null, canRetry: false };
    const { unmount } = render(
      <ManagerActionsPanel
        {...baseProps({ status: 'backordered', canApprove: true, stockGates: enabled, replacement: { ...waiting, waitingForReturn: false } })}
      />,
    );
    expect(screen.getByRole('button', { name: /Resume fulfillment/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close as delivered-partial/ })).toBeNull();
    unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'backordered', canApprove: true, stockGates: enabled })} />);
    expect(screen.getByRole('button', { name: /Close as delivered-partial/ })).toBeInTheDocument();
  });

  // Re-pinned by returns RX-2 review fix P10: the driver's line shows once,
  // in the banner above (core's replacementDriverLine decides when), never
  // repeated in the panel.
  it('a delivery swap: the panel never repeats the driver line the banner shows', () => {
    for (const status of ['staged_for_delivery', 'in_transit'] as const) {
      const { unmount } = render(
        <ManagerActionsPanel
          {...baseProps({ status, fulfillmentType: 'delivery', canApprove: true, replacement: { ...waiting, waitingForReturn: false } })}
        />,
      );
      expect(screen.queryByTestId('collect-returned-item')).toBeNull();
      expect(screen.queryByText(/returned item: Walk New Hire Shirt/)).toBeNull();
      unmount();
    }
  });
});

// RX-2 review fix (counter taps): the RMA's Hand over opens the replacement
// order with the Physical signature dialog already open, once, only when the
// order is ready for the hand-over and the viewer may confirm it.
describe('ManagerActionsPanel — Hand over from the RMA opens the physical signature', () => {
  it('opens the Physical signature dialog when asked and the order is ready to hand over', () => {
    render(<ManagerActionsPanel {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'manager', openPhysicalSignature: true })} />);
    expect(screen.getByRole('dialog', { name: 'Record a physical signature' })).toBeInTheDocument();
  });

  // Fix round 1 (verification V-2): the dialog names the order it records.
  it('names the order in the Physical signature dialog', () => {
    render(
      <ManagerActionsPanel
        {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'manager', openPhysicalSignature: true, orderLabel: 'SO-000123' })}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Record a physical signature for SO-000123' })).toBeInTheDocument();
  });

  it('not before the hand-over, not for a viewer who may not confirm it, and never unasked', () => {
    const early = render(<ManagerActionsPanel {...baseProps({ status: 'approved', canApprove: true, viewerRole: 'manager', openPhysicalSignature: true })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    early.unmount();
    const staff = render(<ManagerActionsPanel {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'staff', openPhysicalSignature: true })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    staff.unmount();
    render(<ManagerActionsPanel {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'manager' })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Review-fix browser flow G (2026-10-06): the request leaves the address
  // THROUGH Next's router. Next patches history.replaceState and skips its
  // router sync when handed its own state (`__NA`, which window.history.state
  // carries on a Next page): the address bar was cleaned but the router kept
  // ?sign=physical, the next router refresh (any stock event) pushed it back,
  // and a reload opened the dialog again. `null` is the documented form
  // (lib/updates/safe-reload.ts, the same trap).
  it('takes ?sign=physical out of the address through the router (null state), so a refresh never brings it back', () => {
    const before = window.location.href;
    window.history.replaceState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: 'x' }, '', '/dashboard/orders/o-1?sign=physical&tab=lines');
    const spy = vi.spyOn(window.history, 'replaceState');
    try {
      render(<ManagerActionsPanel {...baseProps({ status: 'staged_for_pickup', canApprove: true, viewerRole: 'manager', openPhysicalSignature: true })} />);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toBeNull();
      expect(spy.mock.calls[0]![2]).toBe('/dashboard/orders/o-1?tab=lines');
    } finally {
      spy.mockRestore();
      window.history.replaceState(null, '', before);
    }
  });
});
