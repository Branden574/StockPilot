import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareDeliveryRequest, type DeliveryRequestInput } from './storefront-logic';

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock('sonner', () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  },
}));

// Rest param (not the brief's literal zero-arg `() => {}`) for the same
// reason `stubOpen` in this file takes one: keeps `mock.calls[0]` typed as
// `unknown[]` rather than `[]`, so `mock.calls[0]![0]` typechecks under
// noUncheckedIndexedAccess (TS2493 otherwise).
const recordDraftedSpy = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@/server/actions/delivery-request', () => ({
  recordDeliveryRequestDraftedAction: (...a: unknown[]) => recordDraftedSpy(...a),
}));
const captureSpy = vi.fn();
vi.mock('@/lib/analytics', () => ({ capture: (...a: unknown[]) => captureSpy(...a) }));

import DeliveryRequestAction from './delivery-request-action';

import { DELIVERY_REQUEST_RECIPIENTS } from '@/lib/site';

/**
 * The routing DTO every render below hands the component — the COMPILED
 * pair, i.e. exactly what the server resolves for L4L (whose migration seed
 * preserves today's values), so every byte-level pin in this file still
 * asserts "unchanged behavior for the compiled recipients". The per-org
 * flow (a different pair, the hidden states) is pinned in
 * storefront-logic.test.ts and core's org-email-routing suite.
 */
const TEST_ROUTING = {
  to: DELIVERY_REQUEST_RECIPIENTS.to,
  cc: DELIVERY_REQUEST_RECIPIENTS.cc,
  toName: DELIVERY_REQUEST_RECIPIENTS.toName,
  ccName: DELIVERY_REQUEST_RECIPIENTS.ccName,
};

function makeInput(overrides: Partial<DeliveryRequestInput> = {}): DeliveryRequestInput {
  return {
    orderId: 'b3f1c2d4-1111-2222-3333-444455556666',
    orderNumber: 49,
    fulfillmentType: 'delivery',
    warehouseName: 'Warehouse A',
    destination: {
      id: 'ch-1',
      name: 'CVW Clovis',
      code: 'CVW-CLO',
      address: {
        line1: '1200 Test Ave',
        city: 'Fresno',
        region: 'California',
        postalCode: '93612',
        country: 'United States',
      },
    },
    requestedFor: 'Carsten Hartley-Fowler',
    requesterEmail: 'carsten@site1.test',
    neededByLocal: '2026-08-05T09:00',
    orgTimezone: 'America/Los_Angeles',
    notes: 'Please stage these by Friday.',
    lines: [{ itemId: 'i-1', quantity: 5 }],
    itemMap: new Map([
      [
        'i-1',
        {
          id: 'i-1',
          sku: 'APP-POLO-W',
          name: "L4L Polo (Women's)",
          warehouseId: 'wh-1',
          quantityOnHand: 10,
          reservedQuantity: 0,
          itemType: null,
          categoryId: null,
          categoryName: null,
          charterId: null,
          charterName: null,
          charterCode: null,
          rackLabel: null,
          imageUrl: null,
          lqip: null,
          price: null,
          reorderPoint: 0,
        },
      ],
    ]),
    ...overrides,
  };
}

/**
 * A window.open spy that behaves like a successful open.
 *
 * The implementation takes a rest param rather than the brief's literal
 * `() => returns` so `Parameters<typeof open>` is `unknown[]`, not `[]`.
 * With `noUncheckedIndexedAccess` on, a zero-arg mock's `mock.calls[0]` is
 * an empty tuple and `mock.calls[0]![0]` fails to typecheck (TS2493) — the
 * assertions below need to read the URL and the `_blank`/`noopener` args
 * window.open was actually called with.
 */
function stubOpen(returns: unknown = { focus: vi.fn() }) {
  const open = vi.fn((..._args: unknown[]) => returns);
  vi.stubGlobal('open', open);
  return open;
}

/** The house clipboard idiom — copied per test file, not shared (mfa-recovery-codes.test.tsx:60-88). */
function stubClipboard(writeText = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
    writable: true,
  });
  return writeText;
}

/**
 * `window.location` is not writable in happy-dom and `vi.stubGlobal('location', ...)`
 * does not reliably replace it, so the same defineProperty idiom is used here.
 */
function stubLocationAssign(assign = vi.fn()) {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, assign },
    configurable: true,
    writable: true,
  });
  return assign;
}

/**
 * Decodes the two-layer `mailtouri` wrapper the Outlook URL now carries
 * (storefront-logic.ts's `buildOutlookComposeUrl`): layer 1 is the outer
 * OWA URL's own `?mailtouri=` query param, undone by `URL#searchParams`;
 * layer 2 is the decoded value's own mailto: query string, parsed by
 * slicing at the first '?' rather than `new URL()`, since the WHATWG URL
 * parser never populates `.searchParams` for the opaque-path `mailto:`
 * scheme. Mirrors `decodeCompose` in storefront-logic.test.ts.
 *
 * `to` is a percent-encoded RFC 6068 name-addr ("Name <addr>"), not a bare
 * address — the tenant-verified 2026-08-01 chip form — so it needs an
 * explicit `decodeURIComponent`; `cc` is decoded automatically by
 * `URLSearchParams`.
 */
function decodeCompose(url: string): { to: string; cc: string; subject: string; body: string } {
  const mailtouri = new URL(url).searchParams.get('mailtouri') ?? '';
  const queryStart = mailtouri.indexOf('?');
  const to = decodeURIComponent(mailtouri.slice('mailto:'.length, queryStart));
  const inner = new URLSearchParams(mailtouri.slice(queryStart + 1));
  return {
    to,
    cc: inner.get('cc') ?? '',
    subject: inner.get('subject') ?? '',
    body: inner.get('body') ?? '',
  };
}

// Captured once, before any test has had a chance to overwrite either
// property with Object.defineProperty. Both stub helpers above replace an
// OWN property on `navigator`/`window`; vi.unstubAllGlobals() only undoes
// vi.stubGlobal(), so those own-property overrides otherwise survive into
// the next test — a later describe block with no clipboard/location stub of
// its own would see whatever the previous test last defined.
const ORIGINAL_CLIPBOARD_DESCRIPTOR = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const ORIGINAL_LOCATION_DESCRIPTOR = Object.getOwnPropertyDescriptor(window, 'location');

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  if (ORIGINAL_CLIPBOARD_DESCRIPTOR) {
    Object.defineProperty(navigator, 'clipboard', ORIGINAL_CLIPBOARD_DESCRIPTOR);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
  if (ORIGINAL_LOCATION_DESCRIPTOR) {
    Object.defineProperty(window, 'location', ORIGINAL_LOCATION_DESCRIPTOR);
  } else {
    Reflect.deleteProperty(window, 'location');
  }
});

describe('DeliveryRequestAction — the primary Outlook path', () => {
  it('renders a button that says what it does without claiming a ticket', () => {
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    expect(btn).toBeInTheDocument();
    expect(btn.textContent?.toLowerCase()).not.toContain('ticket');
    expect(btn.textContent?.toLowerCase()).not.toContain('send');
  });

  it('opens the Outlook compose URL with BOTH recipients on click', async () => {
    const user = userEvent.setup();
    const open = stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    expect(open).toHaveBeenCalledTimes(1);
    const rawUrl = open.mock.calls[0]![0] as string;
    const url = new URL(rawUrl);
    expect(url.origin + url.pathname).toBe('https://outlook.cloud.microsoft/mail/deeplink/compose');
    const decoded = decodeCompose(rawUrl);
    expect(decoded.to).toBe('Warehouse A Delivery <wh-a@sampleorg.test>');
    expect(decoded.cc).toBe('Jordan Stone <jstone@site1.test>');
    // The subject no longer carries the order number (owner decision
    // 2026-08-02) — it lives in the body's Order: line only.
    expect(decoded.subject).toBe('Delivery Request — CVW Clovis');
    expect(decoded.subject).not.toContain('SO-000049');
    expect(decoded.body).toContain('Order: SO-000049');
    expect(decoded.body).toContain('CVW Clovis');
  });

  it('opens in a new tab with NO features string, and severs the opener itself', async () => {
    // Per the HTML spec, window.open(url, '_blank', 'noopener,noreferrer')
    // returns null EVEN ON SUCCESS — the opener relationship is severed
    // before the handle is returned, which is indistinguishable from a
    // blocked popup. So the features string must be absent (locking that
    // nobody reintroduces 'noopener' there), and the opener-severing must
    // happen on the handle the component itself gets back.
    const user = userEvent.setup();
    const handle: { focus: () => void; opener: unknown } = { focus: vi.fn(), opener: {} };
    const open = stubOpen(handle);

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    expect(open.mock.calls[0]![1]).toBe('_blank');
    expect(open.mock.calls[0]![2]).toBeUndefined();
    expect(handle.opener).toBeNull();
  });

  it('does not show the fallback panel or navigate to mailto on a successful open', async () => {
    const user = userEvent.setup();
    stubOpen();
    const assign = stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('delivery-request-fallback')).not.toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('confirms a DRAFT was opened, never that anything was sent', async () => {
    const user = userEvent.setup();
    stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    const msg = String(toastSuccess.mock.calls[0]![0]).toLowerCase();
    expect(msg).toContain('draft');
    expect(msg).not.toContain('sent');
    expect(msg).not.toContain('ticket');
  });

  it('R3: nothing side-effecting runs before window.open itself', async () => {
    // The assertion lives INSIDE the open() implementation, so it runs at
    // the exact moment the click handler calls window.open — pinning that
    // the success toast (the handler's only other observable side effect on
    // this path) cannot have fired yet, no matter how the handler is
    // reordered later.
    const user = userEvent.setup();
    const open = vi.fn(() => {
      expect(toastSuccess).not.toHaveBeenCalled();
      return { focus: vi.fn() };
    });
    vi.stubGlobal('open', open);

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    expect(open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
  });
});

describe('DeliveryRequestAction — popup blocked', () => {
  it('falls back to mailto when window.open returns null', async () => {
    const user = userEvent.setup();
    const open = vi.fn(() => null);
    vi.stubGlobal('open', open);
    const assign = stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const mailto = String(assign.mock.calls[0]![0]);
    expect(mailto.startsWith('mailto:wh-a@sampleorg.test?')).toBe(true);
    const params = new URLSearchParams(mailto.slice(mailto.indexOf('?') + 1));
    expect(params.get('cc')).toBe('jstone@site1.test');
  });

  it('surfaces the copy fallback and NAMES BOTH recipients in the instructions', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    const fallback = await screen.findByTestId('delivery-request-fallback');
    expect(fallback).toHaveTextContent('wh-a@sampleorg.test');
    expect(fallback).toHaveTextContent('jstone@site1.test');
    expect(fallback).toHaveTextContent(
      'Outlook did not open — your browser may have blocked the popup.',
    );
    // The blocked-open path never measured link length, so it must not
    // blame that — that copy belongs only to the oversized-draft branch.
    expect(fallback).not.toHaveTextContent(/too long to prefill/i);
    expect(screen.getByRole('button', { name: /Copy the details/i })).toBeInTheDocument();
  });

  it('also falls back when window.open throws', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => {
      throw new Error('blocked');
    }));
    const assign = stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(String(assign.mock.calls[0]![0]).startsWith('mailto:')).toBe(true);
  });

  it('only navigates to mailto ONCE across repeated blocked clicks, though the panel stays up', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    const assign = stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    await user.click(btn);
    await user.click(btn);

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('delivery-request-fallback')).toBeInTheDocument();
  });

  it('does not count a second blocked click as a draft — only the click that actually navigates counts', async () => {
    // Finding 2: after the first blocked click, mailtoAttemptedRef suppresses
    // the navigation, so a second blocked click cannot produce a draft. Only
    // one countable draft means the repeat warning must not appear yet.
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    const assign = stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    await user.click(btn);
    await user.click(btn);

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('delivery-request-fallback')).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-request-repeat')).toBeNull();
  });

  it('clears the stale failure panel and fires the success toast when a blocked click is followed by a successful one', async () => {
    const user = userEvent.setup();
    const open = vi.fn((..._args: unknown[]): Window | null => null);
    vi.stubGlobal('open', open);
    stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    await user.click(btn);
    expect(await screen.findByTestId('delivery-request-fallback')).toBeInTheDocument();

    open.mockImplementation(() => ({ focus: vi.fn() }) as unknown as Window);
    await user.click(btn);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('delivery-request-fallback')).not.toBeInTheDocument();
  });

  it('counts a blocked click followed by a successful open as two countable drafts, and shows the repeat warning', async () => {
    // Finding 2: the blocked click that actually navigates to mailto: counts
    // as one draft; the subsequent successful open counts as a second. Two
    // countable drafts should surface the repeat warning.
    const user = userEvent.setup();
    const open = vi.fn((..._args: unknown[]): Window | null => null);
    vi.stubGlobal('open', open);
    stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    await user.click(btn);
    expect(await screen.findByTestId('delivery-request-fallback')).toBeInTheDocument();

    open.mockImplementation(() => ({ focus: vi.fn() }) as unknown as Window);
    await user.click(btn);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('delivery-request-repeat')).toBeInTheDocument();
  });
});

describe('DeliveryRequestAction — clipboard fallback', () => {
  it('copies TO, CC, SUBJECT and MESSAGE blocks', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();
    const writeText = stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(await screen.findByRole('button', { name: /Copy the details/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0]![0]);
    expect(copied).toContain('TO: wh-a@sampleorg.test');
    expect(copied).toContain('CC: jstone@site1.test');
    expect(copied).toContain('SUBJECT: Delivery Request — CVW Clovis');
    expect(copied).not.toContain('StockPilot Order');
    expect(copied).toContain('MESSAGE:');
  });

  it('post-copy instructions name BOTH recipients', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();
    stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(await screen.findByRole('button', { name: /Copy the details/i }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const msg = String(toastSuccess.mock.calls.at(-1)![0]);
    expect(msg).toBe(
      'Delivery request copied. Create a new email to wh-a@sampleorg.test, CC jstone@site1.test, and paste the copied details.',
    );
  });

  it('shows a SELECTABLE textarea carrying both recipients when the clipboard is denied', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')));

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(await screen.findByRole('button', { name: /Copy the details/i }));

    const box = await screen.findByLabelText(/Delivery request text to copy manually/i);
    expect((box as HTMLTextAreaElement).value).toContain('TO: wh-a@sampleorg.test');
    expect((box as HTMLTextAreaElement).value).toContain('CC: jstone@site1.test');
    expect(toastError).toHaveBeenCalled();
  });

  it('handles a browser with no navigator.clipboard at all', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(await screen.findByRole('button', { name: /Copy the details/i }));

    expect(await screen.findByLabelText(/Delivery request text to copy manually/i)).toBeInTheDocument();
  });
});

describe('DeliveryRequestAction — link too long even condensed (linkFits=false)', () => {
  it('opens nothing at all and goes straight to the fallback when even the condensed link exceeds the URL limit', async () => {
    const user = userEvent.setup();
    const open = stubOpen();
    const assign = stubLocationAssign();

    render(
      <DeliveryRequestAction
        recipients={TEST_ROUTING}
        input={makeInput({ warehouseName: 'W'.repeat(3000), destination: null })}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    expect(open).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    const fallback = await screen.findByTestId('delivery-request-fallback');
    expect(fallback).toHaveTextContent('wh-a@sampleorg.test');
    expect(fallback).toHaveTextContent('jstone@site1.test');
    // The oversized-draft path never touched a popup, so it must not blame
    // one — that copy belongs only to the blocked-open branch.
    expect(fallback).toHaveTextContent(
      "This order's details are too long to prefill into a mail link safely.",
    );
    expect(fallback).not.toHaveTextContent(/blocked the popup/i);
    // Nothing "succeeded" here — the draft was never opened, so the success
    // toast (reserved for an actual Outlook open) must not fire.
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe('DeliveryRequestAction — pickup orders (owner decision D1)', () => {
  it('renders for pickup orders too — with PICKUP copy, matching the composed subject', () => {
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);
    // The composed mail says 'Pickup Request — ...' (core's builder); a button
    // still reading "Email delivery request" would name a different request
    // than the one it drafts.
    expect(screen.getByRole('button', { name: /Email pickup request/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Email delivery request/i })).toBeNull();
  });

  it('opens a body with the pickup handoff and NO destination block', async () => {
    const user = userEvent.setup();
    const open = stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);
    await user.click(screen.getByRole('button', { name: /Email pickup request/i }));

    const body = decodeCompose(open.mock.calls[0]![0] as string).body;
    expect(body).toContain('Pickup / will-call');
    expect(body).toContain('PICKUP FROM');
    expect(body).toContain('COLLECTED BY');
    expect(body).not.toContain('DELIVERY DESTINATION');
  });

  it('the SUBJECT the pickup button composes really is the Pickup Request form', async () => {
    const user = userEvent.setup();
    const open = stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);
    await user.click(screen.getByRole('button', { name: /Email pickup request/i }));

    expect(decodeCompose(open.mock.calls[0]![0] as string).subject).toBe('Pickup Request — Warehouse A');
  });

  it('every surface string follows the pickup noun: success toast, preview title, copy toast', async () => {
    const user = userEvent.setup();
    stubOpen();
    stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);

    // The success toast names a pickup request, never a delivery one.
    await user.click(screen.getByRole('button', { name: /Email pickup request/i }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(String(toastSuccess.mock.calls[0]![0])).toBe(
      'Pickup request draft opened in Outlook. Review it and press Send yourself.',
    );

    // The preview dialog's title follows too.
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Pickup request preview')).toBeInTheDocument();
    expect(within(dialog).queryByText('Delivery request preview')).toBeNull();

    // And the copy toast.
    await user.click(within(dialog).getByRole('button', { name: /Copy the details/i }));
    await waitFor(() =>
      expect(String(toastSuccess.mock.calls.at(-1)![0])).toBe(
        'Pickup request copied. Create a new email to wh-a@sampleorg.test, CC jstone@site1.test, and paste the copied details.',
      ),
    );
  });

  it('the recipients notice is deliberately fulfillment-neutral and stays as-is', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      'This request will be emailed to wh-a@sampleorg.test. A copy will also be sent to jstone@site1.test.',
    );
  });
});

describe('DeliveryRequestAction — no duplicate order, ever', () => {
  it('never calls a create action — the order is already persisted', async () => {
    const user = userEvent.setup();
    stubOpen();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });
    await user.click(btn);
    await user.click(btn);
    await user.click(btn);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('DeliveryRequestAction — test isolation (no stub leakage across describes)', () => {
  it('does not leak a previous test\'s navigator.clipboard/window.location stub into a fresh test', () => {
    // Deliberately does NOT call stubClipboard()/stubLocationAssign(). Many
    // earlier tests in this file replace both with Object.defineProperty,
    // which vi.unstubAllGlobals() (used in beforeEach) does NOT undo — only
    // vi.stubGlobal() stubs are undone by it. If beforeEach doesn't also
    // restore these two own-property overrides, whichever test ran last
    // leaves its stub installed for every test after it, this one included.
    expect(Object.getOwnPropertyDescriptor(navigator, 'clipboard')).toEqual(
      ORIGINAL_CLIPBOARD_DESCRIPTOR,
    );
    expect(Object.getOwnPropertyDescriptor(window, 'location')).toEqual(
      ORIGINAL_LOCATION_DESCRIPTOR,
    );
  });
});

describe('DeliveryRequestAction — preview dialog', () => {
  it('opens from a Preview control and shows the subject and body', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);

    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    // Scoped to the SUBJECT paragraph specifically (an exact-text match,
    // not a substring toHaveTextContent check): the dialog's own DELIVERY
    // REQUEST body heading sits right next to the Order: line once
    // adjacent block text collapses whitespace, so a whole-dialog
    // `not.toHaveTextContent('StockPilot Order')` would false-positive on
    // "...StockPilot" + "Order: SO-000049" butting together. Asserting the
    // subject paragraph's own exact text proves the number is gone from
    // the subject without that collision.
    expect(within(dialog).getByText('Delivery Request — CVW Clovis')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Order: SO-000049');
    expect(dialog).toHaveTextContent('1200 Test Ave');
  });

  it('shows BOTH recipients under an EMAIL RECIPIENTS heading', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('EMAIL RECIPIENTS');
    expect(dialog).toHaveTextContent('wh-a@sampleorg.test');
    expect(dialog).toHaveTextContent('jstone@site1.test');
  });

  it('carries the exact CC helper text and never claims assignment', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    // The notice is a pure function of the recipients since per-org routing
    // (deliveryRequestCcNotice) — generic wording, no tenant-specific
    // Zendesk claims, both addresses interpolated from the routing in use.
    expect(dialog).toHaveTextContent(
      'This request will be emailed to wh-a@sampleorg.test. A copy will also be sent to jstone@site1.test.',
    );
    expect(dialog.textContent?.toLowerCase()).not.toContain('assigned to');
  });

  it('renders the recipients as TEXT — no input, no editable field, no way to change them', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    // The only form control in the dialog is the read-only body preview.
    const editable = Array.from(dialog.querySelectorAll('input, select, [contenteditable="true"]'));
    expect(editable).toHaveLength(0);
    for (const ta of Array.from(dialog.querySelectorAll('textarea'))) {
      expect(ta).toHaveAttribute('readonly');
    }
  });

  it('opens Outlook from inside the dialog, with both recipients intact', async () => {
    const user = userEvent.setup();
    const open = stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: /Open in Outlook/i }));

    const decoded = decodeCompose(open.mock.calls[0]![0] as string);
    expect(decoded.to).toBe('Warehouse A Delivery <wh-a@sampleorg.test>');
    expect(decoded.cc).toBe('Jordan Stone <jstone@site1.test>');
  });

  it('offers copy from inside the dialog, copying both recipients', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: /Copy the details/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]![0])).toContain('CC: jstone@site1.test');
  });

  it('Finding 1: shows the manual-copy textarea INSIDE the dialog when the clipboard is denied, with no need for the standalone fallback panel', async () => {
    // Before the fix, handleCopy's catch set manualText, but the only render
    // site for the textarea was nested inside the `fallbackReason !== null`
    // panel — which never appears from this surface, because opening the
    // preview and clicking its own Copy button never touches handleOpen at
    // all. The error toast fired with nowhere for the employee to actually
    // read or select the text.
    const user = userEvent.setup();
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')));

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Copy the details/i }));

    const box = await within(dialog).findByLabelText(/Delivery request text to copy manually/i);
    expect((box as HTMLTextAreaElement).value).toContain('TO: wh-a@sampleorg.test');
    expect((box as HTMLTextAreaElement).value).toContain('CC: jstone@site1.test');
    expect((box as HTMLTextAreaElement).value).toContain('MESSAGE:');
    expect((box as HTMLTextAreaElement).value).toContain('CVW Clovis');
    // The standalone fallback panel (Finding 1's OLD only render site) was
    // never triggered on this path — handleOpen was never called — so it
    // must not be required, and must not appear, for the textarea to show.
    expect(screen.queryByTestId('delivery-request-fallback')).not.toBeInTheDocument();
  });

  it('shows the pickup body for a pickup order, with no destination', async () => {
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ fulfillmentType: 'pickup', destination: null })} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('PICKUP FROM');
    expect(dialog).not.toHaveTextContent('DELIVERY DESTINATION');
  });

  it('discloses condensation in the preview when the order is large', async () => {
    const user = userEvent.setup();
    const lines = Array.from({ length: 100 }, (_, i) => ({ itemId: `b-${i}`, quantity: 4 }));
    const itemMap = new Map(
      lines.map((l, i) => [
        l.itemId,
        { ...makeInput().itemMap.get('i-1')!, id: l.itemId, sku: `SKU-${i}`, name: `Bulk Item ${i}` },
      ]),
    );

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ lines, itemMap })} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('This message was shortened');
  });
});

describe('DeliveryRequestAction — preview dialog stacking (Bug 1)', () => {
  it('raises the dialog content above the storefront review/success modal backdrop', async () => {
    // storefront.css:1983 sets `.sp-storefront .sf-modal-bk { position: fixed;
    // z-index: 90 }`, and `.sp-storefront` (storefront.css:15) declares only
    // custom properties — no transform/filter/opacity/isolation — so it never
    // creates a stacking context; that backdrop paints in the ROOT stacking
    // context. The shared ui/dialog.tsx DialogContent ships `fixed ... z-50`,
    // also portalled to document.body (root stacking context). 90 > 50, so
    // without an override this preview dialog — opened FROM INSIDE that
    // review/success modal — would paint BEHIND its own backdrop: still
    // operable (Radix neutralizes outside pointer events in modal mode) but
    // visually smothered by a 60%-opaque veil. This asserts the call site
    // carries a z-index utility high enough to clear 90, protecting against a
    // regression to the bare "sp-storefront max-w-2xl" className.
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('z-[100]');
  });
});

describe('DeliveryRequestAction — preview dialog focus restore on Escape (Bug 2)', () => {
  it('returns focus to the Preview button that opened it, not document.body, after Escape', async () => {
    // Reproduces the real-browser finding: opening the preview then pressing
    // Escape left focus on <body>. Root cause (see delivery-request-action.tsx
    // near the Dialog): the Preview button is a plain <button onClick=...>,
    // never wrapped in <DialogTrigger>, so Radix's own `context.triggerRef`
    // (the target its default onCloseAutoFocus calls .focus() on) is never
    // populated — the restore target Radix would normally use does not exist,
    // so the call is a no-op and focus falls through to <body>.
    const user = userEvent.setup();
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);

    const previewButton = screen.getByRole('button', { name: /Preview/i });
    await user.click(previewButton);
    await screen.findByRole('dialog');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(previewButton);
  });
});

describe('DeliveryRequestAction — honesty', () => {
  it('states plainly that this does not create a ticket, before any click', () => {
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const notice = screen.getByTestId('delivery-request-notice');
    expect(notice).toHaveTextContent(
      'This opens a draft email. StockPilot does not send it and does not create a ticket. Review the message and press Send in your mail app. If Outlook opens without the draft, sign in and press the button again.',
    );
  });

  it('never uses ticket-created language anywhere in the rendered surface', () => {
    const { container } = render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const text = (container.textContent ?? '').toLowerCase();
    for (const claim of [
      'ticket created',
      'ticket submitted',
      'ticket has been',
      'request submitted to warehouse-a',
      'assigned to',
      'we have sent',
      'email sent',
    ]) {
      expect(text).not.toContain(claim);
    }
  });

  it('warns on a REPEATED draft without blocking it', async () => {
    const user = userEvent.setup();
    stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });

    await user.click(btn);
    expect(screen.queryByTestId('delivery-request-repeat')).toBeNull();

    await user.click(btn);
    const repeat = await screen.findByTestId('delivery-request-repeat');
    expect(repeat).toHaveTextContent(
      'You have already opened a draft for this order. Sending more than one creates duplicate requests for the warehouse.',
    );
    // Still allowed — the first draft may have been closed by accident.
    expect(btn).toBeEnabled();
  });

  it('counts every draft, including ones opened from the preview dialog', async () => {
    const user = userEvent.setup();
    stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: /Open in Outlook/i }));

    expect(await screen.findByTestId('delivery-request-repeat')).toBeInTheDocument();
  });

  it('DISCLOSES truncation on the surface when the order was too large for a link, with the REAL counts', () => {
    // COPY CHANGED 2026-08-13 (SO-000080). This used to expect the fixed
    // sentence "the draft carries a summary. Copy the details instead to
    // include every line" — accurate only while condensing was
    // all-or-nothing. It now fits as many rows as the measured url allows,
    // so this 100-line fixture gets 13 of them and the surface has to say
    // which 13. A fixed sentence here would be a false claim about a message
    // the employee is about to send, so the assertion moved to the exact
    // computed string rather than being loosened to a substring.
    const lines = Array.from({ length: 100 }, (_, i) => ({ itemId: `b-${i}`, quantity: 4 }));
    const base = makeInput().itemMap.get('i-1')!;
    const itemMap = new Map(
      lines.map((l, i) => [l.itemId, { ...base, id: l.itemId, sku: `SKU-${i}`, name: `Bulk Item ${i}` }]),
    );

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput({ lines, itemMap })} />);
    expect(screen.getByTestId('delivery-request-condensed')).toHaveTextContent(
      'This order is too large to fit in a compose link, so the draft lists the first 13 of 100 lines and says the rest are on the order in StockPilot. Copy the details to put every line in the message itself.',
    );
  });

  it('the drafted BODY really carries the rows the surface promises', () => {
    // The surface says "the first 13 of 100 lines". If the builder ever went
    // back to dropping every row, that sentence would be a lie the employee
    // sends to Warehouse A. This asserts the message itself, not just the notice:
    // row 1 and row 13 present, row 14 absent.
    const lines = Array.from({ length: 100 }, (_, i) => ({ itemId: `b-${i}`, quantity: 4 }));
    const base = makeInput().itemMap.get('i-1')!;
    const itemMap = new Map(
      lines.map((l, i) => [l.itemId, { ...base, id: l.itemId, sku: `SKU-${i}`, name: `Bulk Item ${i}` }]),
    );
    const prepared = prepareDeliveryRequest(makeInput({ lines, itemMap }), DELIVERY_REQUEST_RECIPIENTS);

    expect(prepared.draft.condensed).toBe(true);
    expect(prepared.draft.listedLineCount).toBe(13);
    expect(prepared.draft.body).toContain('1. Bulk Item 0 x4');
    expect(prepared.draft.body).toContain('13. Bulk Item 12 x4');
    expect(prepared.draft.body).not.toContain('14. Bulk Item 13 x4');
  });

  it('shows no truncation disclosure for a normal order', () => {
    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    expect(screen.queryByTestId('delivery-request-condensed')).toBeNull();
  });

  it('the repeat warning survives a re-render and does not reset the count', async () => {
    const user = userEvent.setup();
    stubOpen();

    const { rerender } = render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    rerender(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);

    expect(await screen.findByTestId('delivery-request-repeat')).toBeInTheDocument();
  });
});

describe('DeliveryRequestAction — preview honesty (Task 7 review rider)', () => {
  it('an oversized draft opened from the PREVIEW dialog never calls window.open or location.assign, closes the dialog, and shows the too-long panel, not the popup-blocked one', async () => {
    const user = userEvent.setup();
    const open = stubOpen();
    const assign = stubLocationAssign();

    render(
      <DeliveryRequestAction
        recipients={TEST_ROUTING}
        input={makeInput({ warehouseName: 'W'.repeat(3000), destination: null })}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: /Open in Outlook/i }));

    expect(open).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const fallback = await screen.findByTestId('delivery-request-fallback');
    expect(fallback).toHaveTextContent(
      "This order's details are too long to prefill into a mail link safely.",
    );
    expect(fallback).not.toHaveTextContent(/blocked the popup/i);
  });

  it('shows the linkFits-aware disclosure — never the "carries a summary and a link" claim — both before the click and while the oversized panel is visible', async () => {
    // Finding 1: when even the condensed links don't fit, the static
    // disclosure must not contradict the oversized panel that appears after
    // a click. Both must agree that nothing can be prefilled safely.
    const user = userEvent.setup();
    stubOpen();
    stubLocationAssign();

    render(
      <DeliveryRequestAction
        recipients={TEST_ROUTING}
        input={makeInput({ warehouseName: 'W'.repeat(3000), destination: null })}
      />,
    );

    const before = screen.getByTestId('delivery-request-condensed');
    expect(before).toHaveTextContent(
      'This order is too large for a prefilled email link. Use Copy the details to include every line.',
    );
    expect(before).not.toHaveTextContent(/carries a summary and a link/i);

    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await screen.findByTestId('delivery-request-fallback');

    const after = screen.getByTestId('delivery-request-condensed');
    expect(after).toHaveTextContent(
      'This order is too large for a prefilled email link. Use Copy the details to include every line.',
    );
    expect(after).not.toHaveTextContent(/carries a summary and a link/i);
  });
});

describe('DeliveryRequestAction accessibility', () => {
  it('announces the copy result in a polite live region', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();
    stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await user.click(await screen.findByRole('button', { name: /Copy the details/i }));

    const live = await screen.findByTestId('delivery-request-live');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveAttribute('aria-atomic', 'true');
    await waitFor(() =>
      expect(live).toHaveTextContent(
        'Delivery request copied. Create a new email to wh-a@sampleorg.test, CC jstone@site1.test, and paste the copied details.',
      ),
    );
  });

  it('Finding 2: announces a copy triggered inside the preview dialog, in a SECOND live region rendered inside the dialog', async () => {
    // Radix's modal mode aria-hides everything outside the portal while the
    // dialog is open — including the always-mounted `delivery-request-live`
    // region rendered in the component's own root fragment. A copy result
    // triggered by the dialog's own Copy button was therefore never
    // announced to a screen-reader user with the preview open. The fix adds
    // a second live region INSIDE DialogContent, fed by the same
    // `announcement` state.
    const user = userEvent.setup();
    const writeText = stubClipboard();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Copy the details/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const liveInDialog = await within(dialog).findByTestId('delivery-request-live-dialog');
    expect(liveInDialog).toHaveAttribute('aria-live', 'polite');
    expect(liveInDialog).toHaveAttribute('aria-atomic', 'true');
    await waitFor(() =>
      expect(liveInDialog).toHaveTextContent(
        'Delivery request copied. Create a new email to wh-a@sampleorg.test, CC jstone@site1.test, and paste the copied details.',
      ),
    );
  });

  it('is operable entirely from the keyboard', async () => {
    const user = userEvent.setup();
    const open = stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    screen.getByRole('button', { name: /Email delivery request/i }).focus();
    await user.keyboard('{Enter}');

    expect(open).toHaveBeenCalledTimes(1);
  });

  it('gives every icon aria-hidden so screen readers read the label once', async () => {
    // Finding 3 (focus-trap fix wave): the original version of this test only
    // ever rendered the two always-visible buttons (Mail, Eye) — the fallback
    // panel's Copy icon, the preview dialog's Copy icon, and the Radix
    // dialog's own close X were never in the DOM when the assertion ran.
    // Open both surfaces first so their icons are actually present.
    const user = userEvent.setup();
    vi.stubGlobal('open', vi.fn(() => null));
    stubLocationAssign();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);

    // The blocked path — puts the fallback panel's Copy icon in the DOM.
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));
    await screen.findByTestId('delivery-request-fallback');

    // The Task 7 preview dialog — portalled to document.body, outside the
    // render container — puts its own Copy icon AND the Radix close X in the
    // DOM too.
    await user.click(screen.getByRole('button', { name: /Preview/i }));
    await screen.findByRole('dialog');

    // The Radix DialogPrimitive.Close's `X` icon (ui/dialog.tsx:50) ships
    // with no aria-hidden of its own — only a paired sr-only "Close" text
    // gives the button its accessible name. It is ui-kit-owned and out of
    // scope for this fix wave (touching ui/dialog.tsx is explicitly excluded
    // from this task), so it is named and excluded here rather than making
    // every icon in the document satisfy a rule this repo's shared Dialog
    // component doesn't itself follow.
    const dialog = screen.getByRole('dialog');
    const radixCloseButton = within(dialog).getByRole('button', { name: /^close$/i });
    const radixCloseIcon = radixCloseButton.querySelector('svg');
    expect(radixCloseIcon).not.toBeNull();

    // Query the whole document, not just the render container: the preview
    // dialog lives outside it (Radix portals DialogContent to document.body).
    const svgs = Array.from(document.querySelectorAll('svg')).filter((svg) => svg !== radixCloseIcon);
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('announces the repeat-draft warning sentence in the live region on the second countable draft', async () => {
    const user = userEvent.setup();
    stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    const btn = screen.getByRole('button', { name: /Email delivery request/i });

    await user.click(btn);
    await user.click(btn);

    const live = await screen.findByTestId('delivery-request-live');
    await waitFor(() =>
      expect(live).toHaveTextContent(
        'You have already opened a draft for this order. Sending more than one creates duplicate requests for the warehouse.',
      ),
    );
  });
});

describe('DeliveryRequestAction — bookkeeping never precedes the open', () => {
  it('opens the window BEFORE recording anything', async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    vi.stubGlobal('open', vi.fn(() => {
      order.push('open');
      return { focus: vi.fn() };
    }));

    recordDraftedSpy.mockImplementationOnce(async () => {
      order.push('record');
    });

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(recordDraftedSpy).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['open', 'record']);
  });

  it('records only the safe fields', async () => {
    const user = userEvent.setup();
    stubOpen();

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    await waitFor(() => expect(recordDraftedSpy).toHaveBeenCalledTimes(1));
    expect(recordDraftedSpy.mock.calls[0]![0]).toEqual({
      orderId: 'b3f1c2d4-1111-2222-3333-444455556666',
      isCondensed: false,
    });
  });

  it('still opens the draft when the audit call rejects', async () => {
    const user = userEvent.setup();
    const open = stubOpen();
    recordDraftedSpy.mockRejectedValueOnce(new Error('offline'));

    // The bookkeeping RPC is fire-and-forget (`recordDraft` never awaits or
    // returns it), so a rejection — offline, a flaky transport, anything
    // short of the server action itself throwing synchronously — has
    // nowhere to land except a process-level 'unhandledRejection' UNLESS
    // production code attaches its own .catch(). This listener is the only
    // thing in this test that observes that: it asserts nothing about the
    // draft flow (the two expects below, unchanged, still cover that) — it
    // only proves the rejection above was actually absorbed rather than
    // escaping to the process.
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    render(<DeliveryRequestAction recipients={TEST_ROUTING} input={makeInput()} />);
    await user.click(screen.getByRole('button', { name: /Email delivery request/i }));

    // Flush microtasks so a same-tick 'unhandledRejection' has a chance to
    // fire before we assert on `unhandled`.
    await new Promise((resolve) => setTimeout(resolve, 0));

    process.off('unhandledRejection', onUnhandledRejection);

    expect(unhandled).toEqual([]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });
});
