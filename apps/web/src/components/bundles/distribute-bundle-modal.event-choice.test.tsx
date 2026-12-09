import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B162: Distribute on the kit page asks which event the hand-out is for when
 * an open event names this kit from the chosen warehouse: one of the events,
 * or "Not for an event". With no such event the form is as it was. Made-up
 * data only.
 */

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));

const { mockPreviewAction, mockDistributeAction, mockToast } = vi.hoisted(() => ({
  mockPreviewAction: vi.fn(),
  mockDistributeAction: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/bundles', () => ({
  previewBundleDistributionAction: mockPreviewAction,
  distributeBundleAction: mockDistributeAction,
}));
vi.mock('sonner', () => ({ toast: mockToast }));

import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  HAND_OUT_EVENT_TAKEN,
  HAND_OUT_EVENT_LABEL,
  HAND_OUT_EVENT_PLACEHOLDER,
  HAND_OUT_NOT_FOR_AN_EVENT,
} from '@/lib/bundles/hand-out-event-words';

import { DistributeBundleModal } from './distribute-bundle-modal';

const PREVIEW = {
  fromPhantom: 1,
  fromComponents: 0,
  components: [],
  hasShortage: false,
  totalShortageItems: 0,
  totalShortageUnits: 0,
};

const OPEN_DAY = {
  id: 'e-open-day',
  title: 'Library open day',
  startsAt: '2026-12-20T17:00:00Z',
  warehouseId: 'w1',
};
const ELSEWHERE = {
  id: 'e-elsewhere',
  title: 'Science fair',
  startsAt: '2026-12-22T17:00:00Z',
  warehouseId: 'w2',
};
const UPCOMING = { id: 'e-other', title: 'Staff meeting', startsAt: '2026-12-21T17:00:00Z' };

type Props = Partial<React.ComponentProps<typeof DistributeBundleModal>>;

async function open(props: Props = {}) {
  const user = userEvent.setup();
  render(
    <DistributeBundleModal
      bundleId="b-1"
      bundleName="Field Kit"
      warehouses={[
        { id: 'w1', name: 'Main' },
        { id: 'w2', name: 'Annex' },
      ]}
      {...props}
    />,
  );
  await user.click(screen.getByRole('button', { name: /^distribute$/i }));
  await waitFor(() => expect(submitButton()).toBeEnabled());
  return user;
}

const submitButton = () => screen.getByRole('button', { name: 'Distribute 1 kit' });
const eventField = () => screen.getByRole('combobox', { name: HAND_OUT_EVENT_LABEL });

beforeEach(() => {
  vi.clearAllMocks();
  mockPreviewAction.mockResolvedValue({ ok: true, data: PREVIEW });
  mockDistributeAction.mockResolvedValue({ ok: true, data: {} });
});

describe('Distribute: an open event names this kit from the chosen warehouse', () => {
  it('asks for the event: nothing is chosen to begin with, and sending is refused with the sentence', async () => {
    const user = await open({ eventCandidates: [OPEN_DAY] });
    expect(eventField()).toHaveTextContent(HAND_OUT_EVENT_PLACEHOLDER);
    expect(screen.queryByLabelText('Linked event (optional)')).not.toBeInTheDocument();
    await user.click(submitButton());
    expect(mockToast.error).toHaveBeenCalledWith(HAND_OUT_EVENT_CHOICE_REQUIRED);
    expect(mockDistributeAction).not.toHaveBeenCalled();
  });

  it('offers the event and "Not for an event", and no "None"', async () => {
    const user = await open({ eventCandidates: [OPEN_DAY], upcomingEvents: [UPCOMING] });
    await user.click(eventField());
    expect(await screen.findByRole('option', { name: /Library open day/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Staff meeting/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: HAND_OUT_NOT_FOR_AN_EVENT })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'None' })).not.toBeInTheDocument();
  });

  it('the event chosen is sent as the linked event', async () => {
    const user = await open({ eventCandidates: [OPEN_DAY] });
    await user.click(eventField());
    await user.click(await screen.findByRole('option', { name: /Library open day/ }));
    await user.click(submitButton());
    await waitFor(() =>
      expect(mockDistributeAction).toHaveBeenCalledWith({
        id: 'b-1',
        quantity: 1,
        warehouseId: 'w1',
        scheduleEventId: 'e-open-day',
        notes: null,
        allowShortage: false,
      }),
    );
  });

  it('"Not for an event" is sent as that choice, with no event', async () => {
    const user = await open({ eventCandidates: [OPEN_DAY] });
    await user.click(eventField());
    await user.click(await screen.findByRole('option', { name: HAND_OUT_NOT_FOR_AN_EVENT }));
    await user.click(submitButton());
    await waitFor(() =>
      expect(mockDistributeAction).toHaveBeenCalledWith({
        id: 'b-1',
        quantity: 1,
        warehouseId: 'w1',
        scheduleEventId: null,
        notes: null,
        allowShortage: false,
        notForAnEvent: true,
      }),
    );
  });

  it('an event listed once when it is also among the upcoming ones', async () => {
    const user = await open({
      eventCandidates: [OPEN_DAY],
      upcomingEvents: [{ id: OPEN_DAY.id, title: OPEN_DAY.title, startsAt: OPEN_DAY.startsAt }],
    });
    await user.click(eventField());
    expect(await screen.findAllByRole('option', { name: /Library open day/ })).toHaveLength(1);
  });

  it('asks too when the open events could not be read', async () => {
    const user = await open({ eventCandidates: null });
    expect(eventField()).toHaveTextContent(HAND_OUT_EVENT_PLACEHOLDER);
    await user.click(submitButton());
    expect(mockDistributeAction).not.toHaveBeenCalled();
  });
});

describe('Distribute: no open event for this kit from the chosen warehouse', () => {
  it('an event that takes the kit from another warehouse does not ask: the form is as it was', async () => {
    const user = await open({ eventCandidates: [ELSEWHERE], upcomingEvents: [UPCOMING] });
    expect(screen.getByLabelText('Linked event (optional)')).toHaveTextContent('None');
    await user.click(submitButton());
    await waitFor(() =>
      expect(mockDistributeAction).toHaveBeenCalledWith({
        id: 'b-1',
        quantity: 1,
        warehouseId: 'w1',
        scheduleEventId: null,
        notes: null,
        allowShortage: false,
      }),
    );
  });

  it('with no events at all there is no event field', async () => {
    await open({ eventCandidates: [] });
    expect(screen.queryByText(/Linked event/)).not.toBeInTheDocument();
  });

  it('a refusal from the server turns the question on and reloads the page', async () => {
    mockDistributeAction.mockResolvedValueOnce({
      ok: false,
      error: { code: 'validation_error', message: HAND_OUT_EVENT_CHOICE_REQUIRED },
    });
    const user = await open({ eventCandidates: [] });
    await user.click(submitButton());
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(HAND_OUT_EVENT_CHOICE_REQUIRED),
    );
    expect(eventField()).toHaveTextContent(HAND_OUT_EVENT_PLACEHOLDER);
    expect(refresh).toHaveBeenCalled();
    await user.click(eventField());
    expect(
      await screen.findByRole('option', { name: HAND_OUT_NOT_FOR_AN_EVENT }),
    ).toBeInTheDocument();
  });

  it('after "already has its hand-out" the choice is cleared and the page is read again (N50)', async () => {
    mockDistributeAction.mockResolvedValueOnce({
      ok: false,
      error: { code: 'conflict', message: HAND_OUT_EVENT_TAKEN },
    });
    const user = await open({ eventCandidates: [OPEN_DAY] });
    await user.click(eventField());
    await user.click(await screen.findByRole('option', { name: /Library open day/ }));
    await user.click(submitButton());
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(HAND_OUT_EVENT_TAKEN));
    expect(refresh).toHaveBeenCalled();
    expect(eventField()).toHaveTextContent(HAND_OUT_EVENT_PLACEHOLDER);
  });
});
