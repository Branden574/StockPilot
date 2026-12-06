'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { ExternalCard, ExternalEyebrow } from '@/components/auth/external-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SignaturePad, type SignaturePadHandle } from '@/components/ui/signature-pad';
import { signedOutcome, type SignedOutcome } from '@/lib/orders/sign-outcome';

import type { OrderSignSummary } from '@/app/orders/sign/[token]/page';

const REDIRECT_SECONDS = 5;

/**
 * Public signature surface for `/orders/sign/<token>`.
 *
 * Uses the shared canvas-based `<SignaturePad>` (imperative handle:
 * `isEmpty`, `toDataURL`, `clear`) so we don't re-inline a second
 * canvas implementation. The widget handles DPR scaling, pointer-
 * capture across stroke edges, quadratic-
 * curve smoothing, ResizeObserver re-init on rotation, and replay-on-
 * resize so a half-drawn signature survives orientation changes.
 *
 * Form is intentionally tiny — name, email, signature, submit. No
 * react-hook-form ceremony; the signature pad is imperative-handle and
 * the two text fields are short enough that local state is clearer than
 * a resolver setup.
 */
export function SignatureCollector({
  token,
  summary,
}: {
  token: string;
  summary: OrderSignSummary;
}) {
  const router = useRouter();
  const padRef = React.useRef<SignaturePadHandle>(null);
  const [padEmpty, setPadEmpty] = React.useState(true);
  // Default-off: the most common case is the original requester
  // receiving the order, so prefill their name + email. Toggling the
  // checkbox below clears both fields so the actual recipient types
  // their own name without having to first wipe a stale default.
  const [onBehalfOf, setOnBehalfOf] = React.useState(false);
  const [signerName, setSignerName] = React.useState(summary.requesterName ?? '');
  const [signerEmail, setSignerEmail] = React.useState(summary.requesterEmail ?? '');
  const [submitting, setSubmitting] = React.useState(false);
  // What the hand-over left the order as (L87): set from the sign route's
  // answer, null until it is recorded.
  const [submitted, setSubmitted] = React.useState<SignedOutcome | null>(null);
  const [countdown, setCountdown] = React.useState(REDIRECT_SECONDS);

  function toggleOnBehalfOf(next: boolean) {
    setOnBehalfOf(next);
    if (next) {
      setSignerName('');
      setSignerEmail('');
    } else {
      setSignerName(summary.requesterName ?? '');
      setSignerEmail(summary.requesterEmail ?? '');
    }
  }

  // After the success state mounts, count down once per second and
  // navigate to the orders list the order now sits in (completed, or
  // backordered after a short hand-over) when we hit 0, so a logged-in
  // dashboard user sees the order they just signed off on. A public
  // (anonymous) signer hits the login page, which is fine: the signature
  // is already recorded.
  React.useEffect(() => {
    if (!submitted) return;
    if (countdown <= 0) {
      router.push(submitted.redirectTo);
      return;
    }
    const timer = setTimeout(() => setCountdown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [submitted, countdown, router]);

  async function submit() {
    if (!signerName.trim()) {
      toast.error('Enter the name of who is signing.');
      return;
    }
    if (!signerEmail.trim()) {
      toast.error('Enter an email so we can confirm delivery.');
      return;
    }
    const pad = padRef.current;
    if (!pad || pad.isEmpty()) {
      toast.error('Sign in the box above first.');
      return;
    }
    const dataUrl = pad.toDataURL();
    if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
      toast.error("Couldn't capture the signature. Clear the box and sign again.");
      return;
    }
    setSubmitting(true);
    // Why fetch(POST) instead of the Server Action: Server Actions
    // automatically trigger an RSC re-fetch of the calling route after
    // returning. The server component for /orders/sign/<token>
    // re-renders, sees signed_at IS NOT NULL, and replaces this
    // SignatureCollector with the "already signed" InvalidPanel —
    // unmounting us mid-success-state. A plain route handler call
    // never refreshes the page tree, so the "Thank you" panel below
    // stays put.
    let res:
      | { ok: true; data: { id: string; status?: string | null; signerReceipt?: boolean } }
      | { ok: false; error: { code: string; message: string } };
    try {
      const httpRes = await fetch('/api/orders/sign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim(),
          signatureDataUrl: dataUrl,
        }),
      });
      res = (await httpRes.json()) as typeof res;
    } catch {
      setSubmitting(false);
      toast.error("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    const outcome = signedOutcome(res.data.status ?? null);
    // B98: the receipt is promised only when the route says it sent one to
    // the signer's address (none goes to a former or deleted requester's own
    // address). An answer without the field keeps the status's own word.
    setSubmitted({
      ...outcome,
      receiptOnItsWay: outcome.receiptOnItsWay && res.data.signerReceipt !== false,
    });
  }

  if (submitted) {
    const display = Math.max(0, countdown);
    return (
      <ExternalCard padding="lg" className="text-center">
        <h2 className="font-display text-foreground text-[20px] font-medium leading-[1.3] tracking-[-0.02em]">
          Thank you
        </h2>
        <p className="text-muted-foreground mt-2 text-[13.5px] leading-[20.25px]">
          {submitted.message}
          {submitted.receiptOnItsWay ? (
            <>
              {' '}A digital receipt is on its way to{' '}
              <span className="text-foreground font-medium">{signerEmail.trim()}</span>.
            </>
          ) : null}
        </p>
        <p className="text-muted-foreground mt-4 text-xs">
          Returning to orders in{' '}
          <span className="text-foreground font-mono tabular-nums">{display}</span>
          {display === 1 ? ' second' : ' seconds'}…
        </p>
      </ExternalCard>
    );
  }

  return (
    <div className="space-y-4">
      <ExternalCard>
        <div className="space-y-2">
          <ExternalEyebrow>Order summary</ExternalEyebrow>
          <p className="text-[13.5px] leading-[20.25px]">
            {summary.lines.length} item{summary.lines.length === 1 ? '' : 's'} ·{' '}
            {summary.fulfillmentType === 'pickup' ? 'Pickup' : 'Delivery'} ·{' '}
            {summary.warehouseName ?? 'Warehouse'}
            {summary.charterName ? ` → ${summary.charterName}` : ''}
          </p>
          <details className="text-muted-foreground text-[12.5px]">
            <summary className="hover:text-foreground -mx-1 inline-flex min-h-11 cursor-pointer items-center rounded-md px-1 sm:min-h-0 sm:py-1">
              Show items
            </summary>
            <ul className="divide-border mt-1 divide-y">
              {summary.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 py-1.5">
                  <span className="text-foreground flex-1 truncate">{l.itemName}</span>
                  <span className="font-mono tabular-nums">
                    {l.quantityPicked || l.quantityRequested}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      </ExternalCard>

      <ExternalCard>
        <div className="space-y-4">
          {summary.requesterName ? (
            <label className="border-border hover:bg-muted flex cursor-pointer items-start gap-3 rounded-md border p-3 text-[13.5px] transition-colors">
              <input
                type="checkbox"
                checked={onBehalfOf}
                onChange={(e) => toggleOnBehalfOf(e.target.checked)}
                className="accent-foreground mt-px h-5 w-5 shrink-0 cursor-pointer"
              />
              <span className="flex-1">
                <span className="font-medium">Someone else is receiving</span>
                <span className="text-muted-foreground mt-0.5 block text-[12.5px] leading-[18.75px]">
                  Check this if you&apos;re picking up on behalf of{' '}
                  <span className="text-foreground font-medium">
                    {summary.requesterName}
                  </span>
                  . What you take is recorded on their order
                  {summary.requesterNotified ? <>, and they&apos;ll be notified</> : null}.
                </span>
              </span>
            </label>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="signer-name">
              {onBehalfOf ? 'Your name (the person picking up)' : 'Your name'}
            </Label>
            <Input
              id="signer-name"
              value={signerName}
              onChange={(e) => setSignerName(e.target.value)}
              placeholder="Full name"
              maxLength={120}
              autoComplete="name"
              autoFocus={onBehalfOf}
            />
            {onBehalfOf && summary.requesterName ? (
              <p className="text-muted-foreground text-xs">
                Signing on behalf of{' '}
                <span className="text-foreground">{summary.requesterName}</span>.
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="signer-email">
              {onBehalfOf ? 'Your email (for the receipt)' : 'Email'}
            </Label>
            <Input
              id="signer-email"
              type="email"
              value={signerEmail}
              onChange={(e) => setSignerEmail(e.target.value)}
              placeholder="you@example.com"
              maxLength={254}
              autoComplete="email"
              inputMode="email"
            />
          </div>
          <div className="space-y-2">
            <Label>Signature</Label>
            <SignaturePad ref={padRef} onChange={(empty) => setPadEmpty(empty)} />
            <p className="text-muted-foreground text-xs">
              Use your finger or stylus. Tap{' '}
              <span className="font-medium">Clear</span> to start over.
            </p>
          </div>
          <Button
            onClick={submit}
            disabled={submitting || padEmpty}
            className="w-full"
            size="lg"
            variant="gradient"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm & complete'}
          </Button>
          <p className="text-muted-foreground text-center text-xs">
            By signing, you confirm the items listed above were received.
          </p>
        </div>
      </ExternalCard>
    </div>
  );
}
