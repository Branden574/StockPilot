'use client';

import { Copy, Download, Mail, MailOpen } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  brandMaintenanceRecipients,
  prepareMaintenanceEmail,
  type MaintenanceEmailContent,
  type MaintenanceEmailInput,
  type MaintenanceEmailRecipients,
  type OrgEmailRoutingRecipientsDto,
} from '@stockpilot/core';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
// The isomorphic reporter: this module is in a browser bundle, and
// @/lib/error-reporter is server-only (see error-reporter-core.ts).
import { reportError } from '@/lib/error-reporter-core';
import {
  prepareMaintenanceDraftLinkAction,
  recordMaintenanceDraftOpenedAction,
} from '@/server/actions/maintenance-requests';

import { useMaintenanceShareLink } from './share-link-context';

/**
 * The heart of the maintenance-request feature: turns a SAVED request into a
 * prefilled Outlook draft addressed to the ORG'S CONFIGURED recipients
 * (per-org email routing, `organizations.email_routing`, migration 0337 —
 * resolved server-side, re-branded through the validating factory here).
 *
 * What it does: opens a draft. What it NEVER does: send anything, create a
 * ticket, or claim StockPilot can observe either happening. Every string
 * this component renders is checked by the honesty sweep below — StockPilot
 * has no channel back from Zendesk/Outlook, so "opened" is the only verb it
 * is ever allowed to use.
 *
 * Ported from the delivery-request assistant's owner-tested component
 * (apps/web/src/components/orders/storefront/delivery-request-action.tsx),
 * the one prior place in this repo that has actually been hand-verified
 * against real popup-blocking, real clipboard denial, and a real Outlook
 * tenant. Every fallback branch below mirrors that component's reasoning;
 * see its own doc comment for the full "why" on each step, R3 ordering, and
 * the noopener landmine.
 */
export interface MaintenancePhotoDownload {
  url: string;
  filename: string;
}

interface Props {
  requestId: string;
  /** The email CONTENT — recipients travel separately as the org's resolved
   *  routing, and the two meet in this component's memo. */
  emailInput: MaintenanceEmailContent;
  /**
   * The org's resolved maintenance-request routing (per-org email routing,
   * migration 0337) as plain strings. The page renders this component ONLY
   * when routing resolved to a routable pair; this component re-brands
   * through the validating factory at its own seam and renders nothing on a
   * value the factory refuses (fail closed, never a compiled constant).
   */
  recipients: OrgEmailRoutingRecipientsDto;
  initialOpenCount: number;
  /** Signed download links for the request's uploaded photos. The draft
   *  already links to the photos (emailInput.shareUrl); Outlook cannot
   *  pre-attach files (brief section 10), so this is for a requester who
   *  also wants them attached. Undefined/empty hides the whole group. */
  photoDownloads?: MaintenancePhotoDownload[];
}

const SUCCESS_MESSAGE =
  'Outlook opened with your maintenance request. Review the information and click Send. You may also attach photos yourself before sending.';

const DUPLICATE_WARNING =
  'A maintenance email draft was already opened for this request. Sending multiple copies may create duplicate Zendesk tickets.';

const BLOCKED_HEADLINE = 'Outlook could not be opened automatically.';

/** Under the blocked headline: names the Copy path, like the closed-tab and
 *  timeout messages. */
const BLOCKED_DETAIL = 'Your request is saved. Try again, or use Copy Email Details.';

const OVERSIZED_MESSAGE =
  'This request is too long for an email link, even shortened. Use Copy Email Details below — it always includes the full text.';

/** How long Open in Outlook waits for the photos link before giving up. */
const DRAFT_LINK_WAIT_MS = 8000;

const LINK_FAILED_MESSAGE =
  'Outlook was not opened: the email could not be prepared just now. Try again, or use Copy Email Details.';

const TAB_CLOSED_MESSAGE =
  'Outlook was not opened: the new tab was closed first. Try again, or use Copy Email Details.';

const COPY_FAILURE_MESSAGE = 'Could not copy the request automatically. Select the text below and copy it manually.';

export function MaintenanceEmailAction({
  requestId,
  emailInput,
  recipients,
  initialOpenCount,
  photoDownloads,
}: Props) {
  // THE SEAM: re-brand (and thereby re-validate) the server-resolved
  // routing DTO. Fail CLOSED on a value the factory refuses — render
  // nothing, report the defect — never fall back to a compiled constant.
  // The gate is its own component so the inner one works with a NON-NULL
  // branded value throughout (TypeScript does not narrow a nullable const
  // across hoisted handler declarations).
  const branded = React.useMemo<MaintenanceEmailRecipients | null>(() => {
    try {
      return brandMaintenanceRecipients(recipients);
    } catch (e) {
      void reportError(e, { tag: 'maintenance.email-routing.brand' });
      return null;
    }
  }, [recipients]);

  if (!branded) return null;
  return (
    <MaintenanceEmailActionInner
      requestId={requestId}
      emailInput={emailInput}
      branded={branded}
      initialOpenCount={initialOpenCount}
      photoDownloads={photoDownloads}
    />
  );
}

function MaintenanceEmailActionInner({
  requestId,
  emailInput,
  branded,
  initialOpenCount,
  photoDownloads,
}: Omit<Props, 'recipients'> & { branded: MaintenanceEmailRecipients }) {
  // The photos link is never in the page data (emailInput.shareUrl is null
  // at render). Opening the draft or copying its text asks for it first
  // (`askForPhotosLink`); a link the Photo share link card handed out THIS
  // session (via the shared context) is the fallback. With neither (share
  // links off, no requester photo, a manager's revoke, a viewer who may not
  // hand out links) the draft is the body the builder produces without a
  // link. Without the provider (post-create review screen) the context
  // defaults to null.
  const { generatedUrl } = useMaintenanceShareLink();
  // The photos link the draft asked for (prepareMaintenanceDraftLinkAction,
  // at the moment of Open in Outlook / default mail app / Copy), held so the
  // shown state (condensed notice, copy text) is the draft that was opened.
  // null until the server has answered; then ONLY its answer is used.
  const [draftLink, setDraftLink] = React.useState<{ url: string | null } | null>(null);
  const effectiveEmailInput = React.useMemo<MaintenanceEmailInput>(
    () => ({
      ...emailInput,
      shareUrl: draftLink ? draftLink.url : (generatedUrl ?? emailInput.shareUrl),
      recipients: branded,
    }),
    [emailInput, draftLink, generatedUrl, branded],
  );
  // Only a request with photos can have a photos link; without one every
  // action stays synchronous, exactly as before.
  const wantsPhotosLink = emailInput.photoCount > 0;

  // Prepared once per render — a pure, deterministic function of emailInput
  // (no clock, no DOM). Recomputing on every emailInput change (e.g. a photo
  // was added/removed on the same page) keeps the compose links honest.
  const prepared = React.useMemo(
    () => prepareMaintenanceEmail(effectiveEmailInput),
    [effectiveEmailInput],
  );

  // null = no fallback panel showing. 'oversized' = the linkFits guard
  // tripped before anything was attempted (a measured length problem, no
  // popup was ever opened). 'blocked' = window.open itself came back
  // empty-handed. The lead sentence must name the real cause — never blame
  // a popup blocker for a link-length problem, and never blame link length
  // for an actual blocked popup.
  const [fallbackReason, setFallbackReason] = React.useState<'blocked' | 'oversized' | 'not-opened' | null>(null);
  const [notOpenedMessage, setNotOpenedMessage] = React.useState('');
  const [manualText, setManualText] = React.useState<string | null>(null);
  const [announcement, setAnnouncement] = React.useState('');
  // How many drafts have been opened for THIS request in this session,
  // seeded from the persisted count (Task 8's recordDraftOpened). Gates the
  // duplicate-draft confirmation (brief section 21) — never permanently
  // blocks reopening, only warns.
  const [openCount, setOpenCount] = React.useState(initialOpenCount);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  // Guards the automatic mailto: navigation, not the panel: the panel is
  // allowed to reappear on every blocked click, but re-navigating to
  // mailto: on a second, third, ... blocked click while the first mailto:
  // tab/prompt is still up would fire a second draft. One automatic mailto:
  // attempt per mount — "Try Outlook Again" retries the Outlook Web compose
  // only, never a second mailto: navigation.
  const mailtoAttemptedRef = React.useRef(false);

  /**
   * The photos link for this draft, asked for at the moment the person opens
   * it or copies it (never at render: the address is not in the page data).
   * 'answered': the server spoke, and from then on ONLY its answer is used
   * (no link from the card earlier in the session: share links may be
   * switched off, or a manager may have revoked the link). 'failed': no
   * answer within DRAFT_LINK_WAIT_MS, or an error.
   */
  async function askForPhotosLink(): Promise<
    { kind: 'answered'; ready: typeof prepared } | { kind: 'failed' }
  > {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        prepareMaintenanceDraftLinkAction(requestId),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), DRAFT_LINK_WAIT_MS);
        }),
      ]);
      if (res !== 'timeout' && 'ok' in res) {
        setDraftLink({ url: res.url });
        return { kind: 'answered', ready: prepareMaintenanceEmail({ ...effectiveEmailInput, shareUrl: res.url }) };
      }
    } catch (e) {
      // A redirect (the session ended): the router is already navigating.
      if (isControlFlow(e)) return { kind: 'failed' };
      void reportError(e, { tag: 'maintenance.draft-link', level: 'warning' });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return { kind: 'failed' };
  }

  /** The draft for the default mail app and the copy path: the server's
   *  answer, or on a failure today's draft without a photos link. */
  async function draftForSecondaryAction(): Promise<typeof prepared> {
    const answer = await askForPhotosLink();
    return answer.kind === 'answered'
      ? answer.ready
      : prepareMaintenanceEmail({ ...effectiveEmailInput, shareUrl: null });
  }

  /**
   * R3: the ONLY side-effecting statement before `window.open` is the
   * `linkFits` guard above it. No await, no setState, no analytics may run
   * first — any of those makes the open asynchronous relative to the click
   * gesture, and the browser treats it exactly like a blocked popup. With a
   * photos link to ask for, the tab is opened EMPTY inside the gesture and
   * sent to the compose link once the answer is in (`openDraftWithPhotosLink`).
   */
  function openDraft() {
    if (!prepared.linkFits) {
      // Even the condensed links exceed the safe URL length (a pathological
      // requester/site name — condensing does not shorten those). A mail
      // client would silently truncate the body, so nothing opens here —
      // not the Outlook link, not mailto: either. The clipboard path always
      // carries the complete body and is the only honest transport left.
      setFallbackReason('oversized');
      return;
    }
    if (wantsPhotosLink) {
      void openDraftWithPhotosLink();
      return;
    }

    let opened: Window | null = null;
    try {
      // No 'noopener' in the features string: with it, window.open returns
      // null EVEN ON SUCCESS (the spec severs the opener before returning),
      // indistinguishable from a blocked popup — the exact signal this
      // chain runs on. Take the handle, then sever the opener ourselves so
      // the Outlook tab still cannot reach back into this page.
      opened = window.open(prepared.outlookUrl, '_blank');
      if (opened) {
        try {
          opened.opener = null;
        } catch {
          // Cross-origin handles can refuse; severing is best-effort.
        }
      }
    } catch {
      opened = null;
    }
    finishOpen(opened, prepared);
  }

  /** Open in Outlook for a request with photos: the empty tab is opened
   *  inside the click (so no popup blocker sees an asynchronous open) and
   *  its opener severed at once, the photos link is asked for (at most
   *  DRAFT_LINK_WAIT_MS), and the tab is sent to the compose link of the
   *  draft that carries it. Nothing is said to have opened, and no draft
   *  open is recorded, unless the tab really went to Outlook: if the ask
   *  fails or times out the tab is closed and an honest message points at
   *  Try again and Copy Email Details; if the person closed the tab first,
   *  the same. If the link makes the draft too long for a compose link, the
   *  tab is closed and the copy path (which carries the link) is offered. */
  async function openDraftWithPhotosLink() {
    let opened: Window | null = null;
    try {
      // Same no-'noopener' reasoning as openDraft: the handle is the signal.
      opened = window.open('', '_blank');
    } catch {
      opened = null;
    }
    if (opened) {
      try {
        opened.opener = null;
      } catch {
        // Severing is best-effort.
      }
    }
    const close = () => {
      try {
        opened?.close();
      } catch {
        // Best-effort.
      }
    };

    const answer = await askForPhotosLink();
    if (answer.kind === 'failed') {
      close();
      showNotOpened(LINK_FAILED_MESSAGE);
      return;
    }
    const ready = answer.ready;
    if (!ready.linkFits) {
      close();
      setFallbackReason('oversized');
      return;
    }
    if (opened?.closed) {
      showNotOpened(TAB_CLOSED_MESSAGE);
      return;
    }
    if (opened) {
      try {
        opened.location.replace(ready.outlookUrl);
      } catch {
        close();
        showNotOpened(LINK_FAILED_MESSAGE);
        return;
      }
    }
    finishOpen(opened, ready);
  }

  /** An honest "nothing opened" state: no success message, no record. */
  function showNotOpened(message: string) {
    setFallbackReason('not-opened');
    setNotOpenedMessage(message);
    setAnnouncement(message);
  }

  /** What follows an open attempt: the success state and the record, or
   *  the blocked panel and one automatic mailto: of the same draft. */
  function finishOpen(opened: Window | null, ready: typeof prepared) {
    if (opened) {
      // Clears a stale failure panel left over from an earlier blocked
      // click on this same mount, now that a later click actually succeeded.
      setFallbackReason(null);
      setOpenCount((n) => n + 1);
      // R3: the audit action fires here — always AFTER the open attempt,
      // never before it. Rate/permission failures resolve to `{ error }`,
      // never claimed as success (ActionResult drops the ServiceError CODE,
      // message only) — this UI already shows the real, local success state
      // from the open itself, so a failed record() only means the SERVER'S
      // open-count can drift from this component's local count, not that
      // the employee's draft silently vanished. A rejected PROMISE (network
      // failure, not a resolved `{ error }`) is a different failure mode —
      // without a `.catch()` it becomes an unhandled rejection, which in dev
      // paints Next's error overlay directly over the honest success toast
      // below. Mirrors delivery-request-action.tsx:141-148's identical
      // precedent: bookkeeping is best-effort and must never surface to the
      // employee who already has their draft.
      void recordMaintenanceDraftOpenedAction(requestId)
        .then((r) => {
          if ('ok' in r) setOpenCount(r.openCount);
        })
        .catch((e: unknown) => {
          // A redirect (the session ended): the router is already navigating.
          if (isControlFlow(e)) return;
          // Best-effort breadcrumb only: a lost draft-opened row means the
          // server's open-count silently undercounts (the duplicate-draft
          // dialog in handlePrimaryClick may under-warn next time), which is
          // otherwise unobservable.
          void reportError(e, { tag: 'maintenance.draft-opened.record', level: 'warning' });
        });
      toast.success(SUCCESS_MESSAGE);
      setAnnouncement(SUCCESS_MESSAGE);
      return;
    }

    // Popup blocked. Same-tab mailto: is the next best thing; it may still
    // be a silent no-op (no registered handler), so the recovery panel
    // (Copy Email Details, Download Photos, manual Open in Default Email
    // App) is surfaced regardless. The panel reappears on every blocked
    // click, but the automatic mailto: navigation itself fires only once
    // per mount.
    //
    // NOT RECORDED (B29): recordMaintenanceDraftOpenedAction used to run here,
    // BEFORE the navigation and whatever it did, so "Email draft opened"
    // (outlook_draft_opened_at, status 'draft_opened') was stored for a
    // draft nothing confirmed. That status silences the 24 h unsent-draft
    // reminder (cron/maintenance-draft-reminders reminds 'saved' requests
    // only) and an escalated exception shows "Email draft opened". The
    // server records only an open the browser confirmed (the window.open
    // handle above), as the phone records only after the OS opened an app,
    // and as this page's own Open in Default Email App and Copy Email Details
    // never did. The LOCAL count still goes up: a mail app may have opened a
    // draft from this navigation, so another Open in Outlook on this page
    // asks first (brief section 21).
    setFallbackReason('blocked');
    if (!mailtoAttemptedRef.current) {
      mailtoAttemptedRef.current = true;
      setOpenCount((n) => n + 1);
      try {
        window.location.assign(ready.mailtoUrl);
      } catch {
        // Ignored on purpose: the visible fallback below is the recovery.
      }
    }
  }

  function handlePrimaryClick() {
    if (openCount > 0) {
      setConfirmOpen(true);
      return;
    }
    openDraft();
  }

  /** Manual mailto: escape hatch — distinct from the automatic fallback
   *  above. Never offered when `!prepared.linkFits` (rendered conditionally
   *  below): the mailto: URL is exactly as oversized as the Outlook one. */
  async function openDefaultEmailApp() {
    const ready = wantsPhotosLink ? await draftForSecondaryAction() : prepared;
    if (!ready.linkFits) {
      setFallbackReason('oversized');
      return;
    }
    try {
      window.location.assign(ready.mailtoUrl);
    } catch {
      // Nothing further to do — the employee already sees Copy Email
      // Details and Download Photos as recovery options.
    }
  }

  async function handleCopy() {
    // The copied text carries the photos link too (the clipboard is always
    // the full body, whatever its length).
    const ready = wantsPhotosLink ? await draftForSecondaryAction() : prepared;
    const text = ready.clipboardText;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setManualText(null);
      const message = `Maintenance request copied. Create a new email to ${ready.draft.to}, CC ${ready.draft.cc}, and paste the copied details.`;
      toast.success(message);
      setAnnouncement(message);
    } catch {
      // The selectable box is the terminal fallback: it always carries the
      // complete, uncondensed body, so the employee can always finish this
      // by hand.
      setManualText(text);
      toast.error(COPY_FAILURE_MESSAGE);
      setAnnouncement(COPY_FAILURE_MESSAGE);
    }
  }

  const hasPhotoDownloads = Boolean(photoDownloads && photoDownloads.length > 0);

  return (
    <div className="space-y-3">
      {/* The compose actions (DESIGN-SPEC 6.2): Open in Outlook is the one
          ink-filled commit, the copy and default-app paths secondary. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={handlePrimaryClick}>
          <Mail className="h-4 w-4" aria-hidden="true" />
          Open in Outlook
        </Button>
        <Button type="button" variant="outline" onClick={() => void handleCopy()}>
          <Copy className="h-4 w-4" aria-hidden="true" />
          Copy Email Details
        </Button>
        {prepared.linkFits ? (
          <Button type="button" variant="outline" onClick={() => void openDefaultEmailApp()}>
            <MailOpen className="h-4 w-4" aria-hidden="true" />
            Open in Default Email App
          </Button>
        ) : null}
      </div>

      {hasPhotoDownloads ? (
        <div className="border-border bg-sunk space-y-1.5 rounded-md border px-3 py-2.5 text-[13px] leading-[19.5px]">
          <p className="text-foreground flex items-center gap-1.5 font-medium">
            <Download className="text-muted-foreground h-3.5 w-3.5" aria-hidden="true" />
            Download Photos for Outlook
          </p>
          <p className="text-muted-foreground">
            Outlook cannot attach StockPilot photos automatically. If you want them attached as well, download
            them here.
          </p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {(photoDownloads ?? []).map((photo) => (
              <li key={photo.url}>
                <a
                  href={photo.url}
                  download={photo.filename}
                  className="text-accent hover:text-foreground underline underline-offset-2"
                >
                  {photo.filename}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {prepared.draft.condensed && prepared.linkFits ? (
        <p className="border-border bg-sunk text-muted-foreground rounded-md border px-3 py-2 text-[13px] leading-[19.5px]">
          This email will open with a shortened summary — the full request was too long for a compose link. The
          complete details are saved in this request, and Copy Email Details always includes everything.
        </p>
      ) : null}

      {!prepared.linkFits ? (
        <p className="border-warning/30 bg-warning-wash text-foreground rounded-md border px-3 py-2 text-[13px] leading-[19.5px]">
          {OVERSIZED_MESSAGE}
        </p>
      ) : null}

      {fallbackReason === 'not-opened' ? (
        <div className="border-warning/30 bg-warning-wash space-y-2 rounded-md border px-3 py-2.5 text-[13px] leading-[19.5px]">
          <p className="text-foreground font-medium">{notOpenedMessage}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={openDraft}>
              <Mail className="h-4 w-4" aria-hidden="true" />
              Try Outlook Again
            </Button>
          </div>
        </div>
      ) : null}

      {fallbackReason === 'blocked' ? (
        <div className="border-warning/30 bg-warning-wash space-y-2 rounded-md border px-3 py-2.5 text-[13px] leading-[19.5px]">
          {/* Two separate elements, not one concatenated sentence: the exact
              headline must be independently findable (brief section 19's
              literal-pinned string) without swallowing the trailing
              context sentence into the same text node. */}
          <p className="text-foreground font-medium">{BLOCKED_HEADLINE}</p>
          <p className="text-muted-foreground">
            {BLOCKED_DETAIL}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={openDraft}>
              <Mail className="h-4 w-4" aria-hidden="true" />
              Try Outlook Again
            </Button>
          </div>
        </div>
      ) : null}

      {manualText !== null ? (
        <Textarea
          readOnly
          rows={8}
          value={manualText}
          aria-label="Maintenance request text to copy manually"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : null}

      {/* Reliable SR-announcement path: always mounted so VoiceOver/Safari
          (which only pick up nodes already in the tree when aria-live was
          observed) pick up the text change rather than missing a node that
          only just appeared. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="maintenance-email-live">
        {announcement}
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open another draft?</DialogTitle>
            <DialogDescription>{DUPLICATE_WARNING}</DialogDescription>
          </DialogHeader>

          {/* Radix's modal mode sets aria-hidden="true" on every sibling of
              the portalled dialog while it is open — including the
              always-mounted live region above. A SECOND region, fed by the
              same `announcement` state and living inside DialogContent, is
              never aria-hidden while this dialog is open. */}
          <div
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
            data-testid="maintenance-email-live-dialog"
          >
            {announcement}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                // R3 still applies inside the dialog: the open is the first
                // statement of openDraft(), and the dialog closes after.
                openDraft();
                setConfirmOpen(false);
              }}
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              Open Another Draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
