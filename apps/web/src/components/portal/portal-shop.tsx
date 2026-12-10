'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Loader2, Minus, Plus, RotateCcw, ShoppingCart, Undo2 } from 'lucide-react';

import { PortalReturnSheet } from '@/components/portal/portal-return-sheet';
import type { RequesterSubmitted } from '@/components/returns/requester-return-sheet';
import { RequesterTracking } from '@/components/returns/requester-tracking';
import { StatePanel } from '@/components/patterns/state-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isControlFlow } from '@/lib/control-flow';
import { useHydrated } from '@/lib/use-hydrated';
import { submitPortalOrderAction } from '@/server/actions/portal';
import type { PortalCatalogItem, PortalOrder } from '@/server/services/portal';

import {
  ORDER_STATUS_META,
  isOrderStatusKey,
  mintOrderSubmissionKey,
  requesterEntryLabel,
  RETURNS_COPY,
  type PortalPricingMode,
  type RequesterTrackingReturn,
} from '@stockpilot/core';

/** Orders in a terminal fulfilled state are the only ones with a return budget. */
const RETURNABLE_ORDER_STATUSES = new Set(['completed', 'delivered']);

/**
 * Place order did not come back, or came back saying the database's answer
 * was lost: the page cannot say whether it was placed. Pressing Place order
 * again sends the same cart under the same submission key, and the server
 * answers the order the first press placed if it did, so the second press
 * finishes the order and never places a second one. The service answers an
 * unknown outcome in the same words (PORTAL_ORDER_UNCONFIRMED_COPY).
 */
const ORDER_UNCONFIRMED_MESSAGE =
  "We couldn't confirm your order went through. Press Place order again to finish it. It won't be placed twice.";

/**
 * Added to a definite refusal that follows a send whose outcome was not
 * known: the refusal is true for this send, but an earlier send may still
 * have gone through, so the customer looks before ordering again.
 */
const CHECK_ORDERS_FIRST_MESSAGE = 'Check your orders before placing it again.';

type PortalOrderBody = { lines: Array<{ itemId: string; quantity: number }>; notes?: string };

/** The cart as the server reads it: lines in item order, and the note. */
function cartFingerprint(body: PortalOrderBody): string {
  const lines = [...body.lines].sort((a, b) =>
    a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0,
  );
  return JSON.stringify([lines.map((l) => [l.itemId, l.quantity]), body.notes ?? null]);
}

/** A section title (the storefront's section heading: Inter Tight 16 / 500). */
const SECTION_TITLE =
  'font-display text-foreground mb-3 text-[16px] font-medium leading-6 tracking-[-0.015em]';

/** A stepper end: 32 px, 44 px on a phone or a touch screen (a plain button
 *  has no Button hit area of its own), the neutral hover, a visible focus. */
const STEP_BUTTON =
  'text-foreground hover:bg-muted focus-visible:ring-ring disabled:text-ink-4 grid w-8 place-items-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset disabled:pointer-events-none max-sm:w-11 pointer-coarse:w-11';

type ReturnableLine = PortalOrder['lines'][number] & { remaining: number };

/** The customer's own requests on an order, as the requester tracking reads them. */
function trackingOf(order: PortalOrder): RequesterTrackingReturn[] {
  return order.returns.map((r) => ({
    returnNumber: r.returnNumber,
    createdAt: r.created_at,
    returnStatus: r.status as RequesterTrackingReturn['returnStatus'],
    exchangeStatus: r.exchangeStatus,
    sentences: r.sentences,
    replacementOrderNumber: r.replacementOrderNumber,
    lines: r.lines,
  }));
}

/** Lines with a positive returnable budget: durable (fulfilled − already
 *  returned) minus live PENDING return requests — the same number the DB cap
 *  trigger enforces, so the form never offers a quantity the server rejects. */
function returnableLines(order: PortalOrder): ReturnableLine[] {
  return order.lines
    .map((l) => ({
      ...l,
      remaining: l.quantityFulfilled - l.quantityReturned - l.quantityPendingReturn,
    }))
    .filter((l) => l.remaining > 0);
}

/**
 * Portal storefront: catalog with quantity steppers, a sticky cart bar,
 * checkout, and order history with one-tap reorder (fills the cart from a
 * past order; nothing is submitted until the customer confirms). Completed
 * orders with a remaining return budget offer an in-place "Return or
 * exchange" sheet (returns RX-3; "Request a return" while exchanges are
 * switched off); the request lands in the supplier's approval queue, and
 * each order lists the customer's own requests in the requester's words.
 *
 * Redesign (P5.1 step B): flat cards on the shared tokens, the stock words as
 * wash-and-dot pills, each order's status in its own tone (ORDER_STATUS_META,
 * the words it printed), the empty states as the shared StatePanel, and an
 * opaque cart bar with no blur. The fields are the portal's own and nothing
 * more: name, SKU, available units, price or "Request quote" (none in
 * no-charge mode), never a cost, a location or a staff name.
 */
export function PortalShop({
  catalog,
  orders,
  ordersFailed = false,
  totalOrders = null,
  returnsEnabled,
  exchangesEnabled = false,
  pricingMode,
}: {
  catalog: PortalCatalogItem[];
  orders: PortalOrder[];
  /**
   * The orders list could not be read (portalOrders). The page then says so
   * instead of "No orders yet", which is for a list that is truly empty.
   */
  ordersFailed?: boolean;
  /**
   * How many orders the customer has in all (portalOrderCount), or null when
   * it is not known. The list holds only the most recent; when there are more,
   * the line under "Your orders" says so.
   */
  totalOrders?: number | null;
  returnsEnabled: boolean;
  /** The exchange kill switch (RETURNS_EXCHANGE_CREATE): the button's words only. */
  exchangesEnabled?: boolean;
  pricingMode: PortalPricingMode;
}) {
  const router = useRouter();
  const [cart, setCart] = React.useState<Record<string, number>>({});
  const [notes, setNotes] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The last Place order call did not come back, so whether that order was
  // placed is not known: the call did not come back, or it came back saying
  // the database's answer was lost. Until a press is answered with the order
  // or a definite refusal (or the page is reloaded), the cart and the note
  // are shown as they were sent,
  // read-only, and Place order sends exactly that cart again under the same
  // key: the server answers the order the first press placed, or places it
  // once. A reload clears it (the state does not survive one) and reads the
  // customer's orders again.
  const [unconfirmed, setUnconfirmed] = React.useState(false);
  // A definite refusal followed a send whose outcome was not known: the cart
  // is the customer's again, and Reload stays offered with a sentence to
  // check their orders first, until an order is confirmed or the page loads
  // again.
  const [checkOrdersFirst, setCheckOrdersFirst] = React.useState(false);
  // One submission key per cart (the staff New order page's rule): minted on
  // the first press of a cart, kept with that cart for every retry, and
  // renewed for a changed cart or once an order is confirmed. A refusal keeps
  // it: nothing was placed under it, and the same cart may be sent again.
  const pending = React.useRef<{ key: string; fingerprint: string; body: PortalOrderBody } | null>(
    null,
  );
  const [placedId, setPlacedId] = React.useState<string | null>(null);
  // Which order's "Return or exchange" sheet is open, and which order just
  // got a request (drives the in-portal confirmation banner).
  const [returnFormOrderId, setReturnFormOrderId] = React.useState<string | null>(null);
  const [returnPlaced, setReturnPlaced] = React.useState<
    ({ orderId: string } & RequesterSubmitted) | null
  >(null);
  // RX-3 fix round 1 (L5): the sheet is gone once the request is in, so focus
  // moves to the confirmation banner instead of falling to the page.
  const returnBanner = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (returnPlaced) returnBanner.current?.focus();
  }, [returnPlaced]);
  const returnButtonWords = requesterEntryLabel(exchangesEnabled);
  // Order and return days are the viewer's; the server's zone (UTC) would
  // print the next day for an evening order (React error #418). Printed once
  // hydrated.
  const hydrated = useHydrated();

  const byId = React.useMemo(() => new Map(catalog.map((c) => [c.itemId, c])), [catalog]);
  const cartLines = Object.entries(cart).filter(([, q]) => q > 0);
  const total = cartLines.reduce((s, [id, q]) => s + q * (byId.get(id)?.unitPrice ?? 0), 0);

  function setQty(itemId: string, qty: number) {
    if (unconfirmed) return;
    setCart((prev) => ({ ...prev, [itemId]: Math.max(0, Math.min(qty, 100000)) }));
  }

  function reorder(order: PortalOrder) {
    if (unconfirmed) return;
    const next: Record<string, number> = {};
    let skipped = 0;
    for (const line of order.lines) {
      if (byId.has(line.itemId)) next[line.itemId] = line.quantity;
      else skipped += 1;
    }
    setCart(next);
    setPlacedId(null);
    setError(
      skipped > 0
        ? `${skipped} item${skipped === 1 ? ' is' : 's are'} no longer available and ${skipped === 1 ? 'was' : 'were'} left out.`
        : null,
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /**
   * An unknown outcome: the cart and the note go back to what was sent and
   * are held read-only with its key, and the next press sends exactly them.
   * The words are the server's when it answered (they differ for a database
   * code the service does not recognise), else the page's own.
   */
  function holdAsSent(sent: PortalOrderBody, message: string = ORDER_UNCONFIRMED_MESSAGE) {
    setCart(Object.fromEntries(sent.lines.map((l) => [l.itemId, l.quantity])));
    setNotes(sent.notes ?? '');
    setUnconfirmed(true);
    setError(message);
  }

  async function submit() {
    // Never while a call is out.
    if (busy) return;
    setError(null);
    setBusy(true);
    // After a call whose outcome is not known, exactly what was sent goes
    // again, under its key. Otherwise this cart: the same key while it is the
    // same cart, a new key for a new one.
    let sending = pending.current;
    if (!unconfirmed || !sending) {
      const body: PortalOrderBody = {
        lines: cartLines.map(([itemId, quantity]) => ({ itemId, quantity })),
        notes: notes.trim() || undefined,
      };
      const fingerprint = cartFingerprint(body);
      sending =
        sending && sending.fingerprint === fingerprint
          ? sending
          : { key: mintOrderSubmissionKey(), fingerprint, body };
      pending.current = sending;
    }
    let res: Awaited<ReturnType<typeof submitPortalOrderAction>>;
    try {
      res = await submitPortalOrderAction({ ...sending.body, idempotencyKey: sending.key });
    } catch (e) {
      // A redirect the action made (to the code page): Next is already
      // navigating, so nothing is shown on the way.
      if (isControlFlow(e)) return;
      // The call did not come back (the connection dropped, the server could
      // not answer): unknown.
      holdAsSent(sending.body);
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      // What the refusal means for the cart (services/portal.ts):
      switch (res.error.details?.outcome) {
        case 'unknown':
          // The server's answer from the database was lost, or the key is
          // still held by an earlier send: the order may have been placed.
          // Exactly as a call that did not come back, in the server's words.
          holdAsSent(sending.body, res.error.message || ORDER_UNCONFIRMED_MESSAGE);
          return;
        case 'refused':
          // Definite: nothing was placed by this send, and this cart as sent
          // will not be. The cart is the customer's to change again, also
          // after an unknown send: a resend that the key answered would have
          // come back as the first order, so the refusal is shown and the
          // customer decides. The key stays with this cart; a changed cart
          // gets a new one. After an unknown send, an earlier send may still
          // have gone through: Reload stays, and the words say to check the
          // orders first (unless they already do).
          if (unconfirmed || checkOrdersFirst) {
            setCheckOrdersFirst(true);
            setError(
              /check your orders/i.test(res.error.message)
                ? res.error.message
                : `${res.error.message} ${CHECK_ORDERS_FIRST_MESSAGE}`,
            );
          } else {
            setError(res.error.message);
          }
          setUnconfirmed(false);
          return;
        default:
          // A read failed before anything was written, or the access check
          // could not be read: nothing was placed by this call, and nothing
          // else changes (an earlier unknown send stays unknown).
          setError(res.error.message);
          return;
      }
    }
    // Placed, now or by the first press (a replay names the same order).
    pending.current = null;
    setUnconfirmed(false);
    setCheckOrdersFirst(false);
    setCart({});
    setNotes('');
    setPlacedId(res.data.id);
    router.refresh();
  }

  const unitCount = cartLines.reduce((s, [, q]) => s + q, 0);

  return (
    // The bottom padding keeps the last order clear of the fixed cart bar,
    // which is two lines on a phone.
    <div className="space-y-10 pb-40 sm:pb-28">
      {placedId && (
        <div
          className="bg-success-wash text-foreground flex items-center gap-2 rounded-lg px-4 py-3 text-[13.5px] leading-[20.25px]"
          role="status"
        >
          <CheckCircle2 className="text-success h-4 w-4 shrink-0" />
          Order submitted — your supplier will review and confirm it. Reference:{' '}
          <span className="font-mono">{placedId.slice(0, 8).toUpperCase()}</span>
        </div>
      )}

      <section>
        <h2 className={SECTION_TITLE}>
          Catalog · {catalog.length} item{catalog.length === 1 ? '' : 's'}
        </h2>
        {catalog.length === 0 ? (
          <StatePanel
            kind="empty"
            size="sm"
            headingLevel={null}
            title={
              pricingMode === 'no_charge'
                ? "Your supplier hasn't added any items to this account's catalog yet."
                : "Your catalog is empty right now — your supplier hasn't priced any items for your account yet."
            }
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {catalog.map((item) => {
              const qty = cart[item.itemId] ?? 0;
              return (
                <div
                  key={item.itemId}
                  data-in-cart={qty > 0}
                  className="border-border bg-card data-[in-cart=true]:border-accent data-[in-cart=true]:ring-accent flex min-w-0 flex-col gap-3 rounded-lg border p-4 data-[in-cart=true]:ring-1"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-foreground text-[13.5px] font-medium leading-[1.35] [overflow-wrap:anywhere]">
                        {item.name}
                      </p>
                      {item.sku ? (
                        <p className="text-muted-foreground font-mono text-[11.5px] leading-[17.25px]">
                          {item.sku}
                        </p>
                      ) : null}
                    </div>
                    {pricingMode === 'no_charge' ? null : item.quotable ? (
                      <p className="text-muted-foreground shrink-0 text-[12.5px] leading-5">
                        Request quote
                      </p>
                    ) : (
                      <p className="text-foreground shrink-0 font-mono text-[13.5px] leading-5">
                        ${(item.unitPrice ?? 0).toFixed(2)}
                      </p>
                    )}
                  </div>
                  <div>
                    {item.quantityAvailable > 0 ? (
                      <Badge variant="success" dot>
                        {item.quantityAvailable} available
                      </Badge>
                    ) : (
                      <Badge variant="warning" dot>
                        Out of stock — ships when available
                      </Badge>
                    )}
                  </div>
                  {/* The stepper: one joined control, as on the order pages;
                      32 px, 44 px on a phone or a touch screen (an iPad too). */}
                  <div className="border-line-strong bg-card pointer-coarse:h-11 mt-auto inline-flex h-8 w-fit items-stretch overflow-hidden rounded-md border max-sm:h-11">
                    <button
                      type="button"
                      className={STEP_BUTTON}
                      onClick={() => setQty(item.itemId, qty - 1)}
                      disabled={qty === 0 || unconfirmed}
                      aria-label={`Remove one ${item.name}`}
                    >
                      <Minus className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <input
                      className="border-line-strong text-foreground placeholder:text-muted-foreground focus-visible:ring-ring w-16 border-x bg-transparent px-2 text-center font-mono text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset max-sm:text-base"
                      inputMode="numeric"
                      value={qty === 0 ? '' : String(qty)}
                      placeholder="0"
                      onChange={(e) => {
                        const n = parseInt(e.target.value.replace(/\D/g, ''), 10);
                        setQty(item.itemId, Number.isFinite(n) ? n : 0);
                      }}
                      readOnly={unconfirmed}
                      aria-label={`Quantity of ${item.name}`}
                    />
                    <button
                      type="button"
                      className={STEP_BUTTON}
                      onClick={() => setQty(item.itemId, qty + 1)}
                      disabled={unconfirmed}
                      aria-label={`Add one ${item.name}`}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <h2 className={SECTION_TITLE}>Your orders</h2>
        {orders.length > 0 && totalOrders !== null && totalOrders > orders.length ? (
          // Only above a list that shows something: when the list itself could
          // not be read there is nothing "most recent" to count.
          <p className="text-muted-foreground mb-2 text-[13px]">
            Showing your {orders.length} most recent orders of {totalOrders.toLocaleString('en-US')}
          </p>
        ) : null}
        {orders.length === 0 && ordersFailed ? (
          // Approved wording: WORDING-APPROVALS-2026-12-07.md line 429.
          <StatePanel
            kind="failed"
            size="sm"
            headingLevel={null}
            title="We couldn't load your orders just now. Reload the page to try again."
          />
        ) : orders.length === 0 ? (
          <StatePanel
            kind="empty"
            size="sm"
            headingLevel={null}
            title="No orders yet — your history will appear here."
          />
        ) : (
          <div className="border-border bg-card divide-border divide-y rounded-lg border">
            {orders.map((o) => {
              const retLines = returnableLines(o);
              const canRequestReturn =
                returnsEnabled && RETURNABLE_ORDER_STATUSES.has(o.status) && retLines.length > 0;
              const status = isOrderStatusKey(o.status) ? ORDER_STATUS_META[o.status] : null;
              return (
                <div key={o.id} className="min-w-0 px-4 py-3.5 sm:px-[18px]">
                  {/* Wraps on a phone: the order's words keep their line and
                      the status, total and actions move under them, inside
                      the card (before, the actions ran off a 390 px screen). */}
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-[1_1_15rem]">
                      <p className="text-foreground text-[13.5px] font-medium leading-[20.25px]">
                        <span className="font-mono">#{o.id.slice(0, 8).toUpperCase()}</span>
                        <span className="text-muted-foreground ml-2 text-[12.5px] font-normal">
                          {hydrated
                            ? new Date(o.created_at).toLocaleDateString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                year: 'numeric',
                              })
                            : null}
                        </span>
                      </p>
                      <p className="text-muted-foreground mt-0.5 truncate text-[12.5px] leading-[18.75px]">
                        {o.lines.map((l) => `${l.quantity}× ${l.name}`).join(' · ')}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {status ? (
                        <Badge variant={status.color}>{status.label}</Badge>
                      ) : (
                        <Badge variant="outline">{o.status}</Badge>
                      )}
                      {pricingMode !== 'no_charge' && (
                        <span className="text-foreground px-1 font-mono text-[13.5px]">
                          ${o.total.toFixed(2)}
                        </span>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => reorder(o)}
                        disabled={unconfirmed}
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Reorder
                      </Button>
                      {canRequestReturn && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-expanded={returnFormOrderId === o.id}
                          aria-controls={
                            returnFormOrderId === o.id ? `portal-return-${o.id}` : undefined
                          }
                          onClick={() => {
                            setReturnPlaced(null);
                            setReturnFormOrderId((cur) => (cur === o.id ? null : o.id));
                          }}
                        >
                          <Undo2 className="h-3.5 w-3.5" aria-hidden /> {returnButtonWords}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* The customer's own requests on this order (returns RX-3): the
                      requester's sentences, what comes back and what replaces
                      it, and the replacement's SO. Never a staff field. */}
                  <RequesterTracking
                    requests={trackingOf(o)}
                    headingLevel={3}
                    density="compact"
                    className="mt-3"
                  />

                  {returnPlaced?.orderId === o.id && (
                    <div
                      ref={returnBanner}
                      tabIndex={-1}
                      className="bg-success-wash text-foreground mt-3 flex items-center gap-2 rounded-lg px-3 py-2.5 text-[13.5px] leading-[20.25px] outline-none"
                      role="status"
                    >
                      <CheckCircle2 className="text-success h-4 w-4 shrink-0" aria-hidden />
                      <span>
                        {returnPlaced.hasExchange
                          ? RETURNS_COPY.requesterReceivedExchangeRequest
                          : RETURNS_COPY.requesterReceivedReturnRequest}{' '}
                        {returnPlaced.returnNumber
                          ? `${RETURNS_COPY.requesterReference(returnPlaced.returnNumber)} `
                          : ''}
                        The warehouse will review it and follow up.
                      </span>
                    </div>
                  )}

                  {returnFormOrderId === o.id && canRequestReturn && (
                    <PortalReturnSheet
                      orderId={o.id}
                      id={`portal-return-${o.id}`}
                      onDone={(result) => {
                        setReturnFormOrderId(null);
                        setReturnPlaced({ orderId: o.id, ...result });
                        router.refresh();
                      }}
                      onCancel={() => setReturnFormOrderId(null)}
                      onStale={() => router.refresh()}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sticky cart bar: an opaque card edge, no blur (perf rule: nothing
          on this page blurs what is behind it). */}
      {cartLines.length > 0 && (
        <div className="bg-card border-border fixed inset-x-0 bottom-0 border-t">
          <div className="mx-auto flex max-w-4xl flex-col gap-2 px-4 py-3 sm:px-6">
            {error && (
              <p role="alert" className="text-destructive text-[13px] leading-[19.5px]">
                {error}
              </p>
            )}
            {/* Only after a call whose outcome is not known, and after a
                definite refusal that followed one: a full page load, which
                reads the customer's orders again and clears the cart (Place
                order, pressed again, finishes the same order instead). */}
            {(unconfirmed || checkOrdersFirst) && (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => window.location.reload()}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reload
                </Button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {/* On a phone the count takes the first line, then the notes
                  and Place order share the second (same order as the DOM). */}
              <div className="flex min-w-0 items-center gap-3 max-sm:basis-full">
                <ShoppingCart className="text-muted-foreground h-4 w-4 shrink-0" />
                <span className="text-foreground text-[13.5px]">
                  {unitCount} units
                  {pricingMode !== 'no_charge' && (
                    <>
                      {' '}
                      · <span className="font-mono">${total.toFixed(2)}</span>
                    </>
                  )}
                </span>
              </div>
              <Input
                className="min-w-0 flex-[1_1_12rem]"
                placeholder="Notes for your supplier (optional)"
                aria-label="Notes for your supplier (optional)"
                value={notes}
                maxLength={2000}
                readOnly={unconfirmed}
                onChange={(e) => setNotes(e.target.value)}
              />
              <Button onClick={() => void submit()} disabled={busy} className="max-sm:h-11">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Place order
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
