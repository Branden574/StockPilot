import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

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

type PanelProps = React.ComponentProps<typeof ManagerActionsPanel>;

function baseProps(overrides: Partial<PanelProps> = {}): PanelProps {
  return {
    orderId: 'order-1',
    status: 'pending_approval',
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
    canApprove: true,
    canAssignDelivery: false,
    viewerRole: 'manager',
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

describe('ManagerActionsPanel dialogs give focus back after Escape', () => {
  it('Deny: Tab to Deny, Enter, Escape returns focus to Deny', async () => {
    const user = userEvent.setup();
    // Development builds run the page in StrictMode, which runs every layout
    // effect twice: the walk that found this ran there.
    render(
      <StrictMode>
        <ManagerActionsPanel {...baseProps()} />
      </StrictMode>,
    );
    const opener = screen.getByRole('button', { name: 'Deny' });
    opener.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });
});
