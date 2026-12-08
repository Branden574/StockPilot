import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: every button of the order's Manager actions card set `busy`, awaited
// its action with no catch and cleared `busy` only when the action answered.
// A call that got no answer (offline, a dropped connection, a server error, a
// deploy) left the whole row of buttons disabled for good, with one spinner
// and no message. Most of these calls move the order on, so the sentence says
// to look at the order before trying again; the three that only read or set a
// value say to try again.

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

const routerRefresh = vi.hoisted(() => vi.fn());
// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: routerRefresh, push: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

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
vi.mock('@/server/actions/returns', () => ({ releaseReturnReplacementAction: vi.fn() }));

import { toast } from 'sonner';

import * as orderActions from '@/server/actions/order-requests';
import { releaseReturnReplacementAction } from '@/server/actions/returns';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { ManagerActionsPanel } from './manager-actions-panel';

type PanelProps = React.ComponentProps<typeof ManagerActionsPanel>;
type User = ReturnType<typeof userEvent.setup>;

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

const manager = { canApprove: true, viewerRole: 'manager' as const };

const press = (name: string | RegExp) => async (user: User) => {
  await user.click(screen.getByRole('button', { name }));
};

interface Case {
  /** What the person pressed. */
  label: string;
  props: Partial<PanelProps>;
  /** The action that gets no answer. */
  action: ReturnType<typeof vi.fn>;
  /** Everything up to and including the press that sends the request. */
  send: (user: User) => Promise<void>;
  sentence: string;
  /** The button that must work again afterwards. */
  again: string | RegExp;
}

const mocked = <T,>(action: T) => action as unknown as ReturnType<typeof vi.fn>;

const CASES: Case[] = [
  {
    label: 'Approve',
    props: { ...manager, status: 'pending_approval' },
    action: mocked(orderActions.approveOrderRequestAction),
    send: press('Approve'),
    sentence:
      "We couldn't confirm that the request was approved. Check the order before trying again.",
    again: 'Approve',
  },
  {
    label: 'Deny request',
    props: { ...manager, status: 'pending_approval' },
    action: mocked(orderActions.denyOrderRequestAction),
    send: async (user) => {
      await user.click(screen.getByRole('button', { name: 'Deny' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Reason'), 'Out of budget');
      await user.click(within(dialog).getByRole('button', { name: 'Deny request' }));
    },
    sentence:
      "We couldn't confirm that the request was denied. Check the order before trying again.",
    again: 'Deny request',
  },
  {
    label: 'Generate pick slip',
    props: { ...manager, status: 'approved' },
    action: mocked(orderActions.generatePickSlipAction),
    send: press(/Generate pick slip/),
    sentence:
      "We couldn't confirm that the pick slip was generated. Check the order before trying again.",
    again: /Generate pick slip/,
  },
  {
    label: 'Claim picking',
    props: {},
    action: mocked(orderActions.claimPickingAction),
    send: press(/Claim picking/),
    sentence: "We couldn't confirm that picking was claimed. Check the order before trying again.",
    again: /Claim picking/,
  },
  {
    label: 'Release',
    props: { assignedPickerId: 'me', assignedPickerName: 'Dana Diaz' },
    action: mocked(orderActions.releasePickingAction),
    send: press(/Release/),
    sentence: "We couldn't confirm that picking was released. Check the order before trying again.",
    again: /Release/,
  },
  {
    label: 'Mark picking complete',
    props: { assignedPickerId: 'me', assignedPickerName: 'Dana Diaz' },
    action: mocked(orderActions.completePickingAction),
    send: press(/Mark picking complete/),
    sentence:
      "We couldn't confirm that picking was completed. Check the order before trying again.",
    again: /Mark picking complete/,
  },
  {
    label: 'Generate packing slips',
    props: { ...manager, status: 'picking_complete' },
    action: mocked(orderActions.generatePackingSlipsAction),
    send: press(/Generate packing slips/),
    sentence:
      "We couldn't confirm that the packing slips were generated. Check the order before trying again.",
    again: /Generate packing slips/,
  },
  {
    label: 'Reopen picking',
    props: { ...manager, status: 'picking_complete' },
    action: mocked(orderActions.reopenPickingAction),
    send: async (user) => {
      await user.click(screen.getByRole('button', { name: /Reopen picking/ }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Reason'), 'Miscount on line 3');
      await user.click(within(dialog).getByRole('button', { name: /Reopen picking/ }));
    },
    sentence: "We couldn't confirm that picking was reopened. Check the order before trying again.",
    again: /Reopen picking/,
  },
  {
    label: 'Mark staged for pickup',
    props: { ...manager, status: 'packing_slip_generated' },
    action: mocked(orderActions.stageOrderAction),
    send: press(/Mark staged for pickup/),
    sentence:
      "We couldn't confirm that the order was staged for pickup. Check the order before trying again.",
    again: /Mark staged for pickup/,
  },
  {
    label: 'Mark staged for delivery',
    props: { ...manager, status: 'packing_slip_generated', fulfillmentType: 'delivery' },
    action: mocked(orderActions.stageOrderAction),
    send: press(/Mark staged for delivery/),
    sentence:
      "We couldn't confirm that the order was staged for delivery. Check the order before trying again.",
    again: /Mark staged for delivery/,
  },
  {
    label: 'Mark in transit',
    props: {
      ...manager,
      status: 'staged_for_delivery',
      fulfillmentType: 'delivery',
      assignedDeliveryUserId: 'driver-1',
    },
    action: mocked(orderActions.markInTransitAction),
    send: press('Mark in transit'),
    sentence:
      "We couldn't confirm that the order was marked in transit. Check the order before trying again.",
    again: 'Mark in transit',
  },
  {
    label: 'Record signature',
    props: { ...manager, status: 'staged_for_pickup' },
    action: mocked(orderActions.confirmPhysicalSignatureAction),
    send: async (user) => {
      await user.click(screen.getByRole('button', { name: 'Physical signature' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText("Signer's name"), 'Pat Example');
      await user.click(within(dialog).getByRole('button', { name: /Record signature/ }));
    },
    sentence:
      "We couldn't confirm that the signature was recorded. Check the order before trying again.",
    again: /Record signature/,
  },
  {
    label: 'Close order',
    props: { ...manager, status: 'backordered' },
    action: mocked(orderActions.closePartialAction),
    send: async (user) => {
      await user.click(screen.getByRole('button', { name: /Close as delivered-partial/ }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: /Close order/ }));
    },
    sentence: "We couldn't confirm that the order was closed. Check the order before trying again.",
    again: /Close order/,
  },
  {
    label: 'Save notes',
    props: { ...manager, status: 'approved' },
    action: mocked(orderActions.setOrderInternalNotesAction),
    send: async (user) => {
      await user.type(screen.getByLabelText('Internal notes'), 'Call before delivery');
      await user.click(screen.getByRole('button', { name: /Save notes/ }));
    },
    sentence: "We couldn't save the notes. Check your connection and try again.",
    again: /Save notes/,
  },
  {
    label: 'Suggest deadline from note (AI)',
    props: { ...manager, status: 'pending_approval', hasRequesterNote: true },
    action: mocked(orderActions.suggestNeededByAction),
    send: press(/Suggest deadline from note/),
    sentence: "We couldn't suggest a deadline. Check your connection and try again.",
    again: /Suggest deadline from note/,
  },
  {
    label: 'Release before return is received',
    props: {
      ...manager,
      status: 'approved',
      replacement: {
        returnId: 'rma-1',
        returnNumber: 'RMA-20261005-ABC123',
        waitingForReturn: true,
        canReleaseEarly: true,
        driverLine: 'Collect the returned item: Example Shirt, M ×1 (RMA-20261005-ABC123)',
      },
    },
    action: mocked(releaseReturnReplacementAction),
    send: async (user) => {
      await user.click(screen.getByRole('button', { name: /Release before return is received/ }));
      const dialog = await screen.findByRole('dialog');
      await user.click(
        within(dialog).getByRole('button', {
          name: 'Customer is completing an in-person exchange today.',
        }),
      );
      await user.click(
        within(dialog).getByRole('button', { name: /Release before return is received/ }),
      );
    },
    sentence:
      "We couldn't confirm that the replacement was released. Check the order before trying again.",
    again: /Release before return is received/,
  },
];

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => vi.clearAllMocks());

describe('ManagerActionsPanel when a request gets no answer', () => {
  it.each(CASES)(
    '$label says what was not confirmed, and the button works again',
    async ({ props, action, send, sentence, again }) => {
      action.mockRejectedValueOnce(offline());
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      render(<ManagerActionsPanel {...baseProps(props)} />);
      await send(user);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
      expect(toast.success).not.toHaveBeenCalled();
      expect(routerRefresh).not.toHaveBeenCalled();
      const buttons = screen.getAllByRole('button', { name: again });
      await waitFor(() => expect(buttons[buttons.length - 1]).toBeEnabled());
    },
  );

  it('Apply says the deadline was not applied, and Apply works again', async () => {
    mocked(orderActions.suggestNeededByAction).mockResolvedValueOnce({
      ok: true,
      data: { iso: '2026-12-18T17:00:00.000Z' },
    });
    mocked(orderActions.setOrderNeededByAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <ManagerActionsPanel
        {...baseProps({ ...manager, status: 'pending_approval', hasRequesterNote: true })}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Suggest deadline from note/ }));
    await user.click(await screen.findByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't apply the deadline. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(routerRefresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
  });

  it('a page older than the server is told to reload, and that nothing was changed', async () => {
    mocked(orderActions.approveOrderRequestAction).mockRejectedValueOnce(outOfDate());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'pending_approval' })} />);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
      ),
    );
  });

  it('says nothing on the way to sign-in, and the button is free again', async () => {
    mocked(orderActions.approveOrderRequestAction).mockRejectedValueOnce(signInRedirect());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ManagerActionsPanel {...baseProps({ ...manager, status: 'pending_approval' })} />);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled());
  });
});
