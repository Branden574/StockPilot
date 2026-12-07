import {
  maintenanceRecipientsForRouting,
  prepareMaintenanceEmail,
  type MaintenanceEmailContent,
  type MaintenanceEmailInput,
  type OrgEmailRoutingReadState,
  type OrgEmailRoutingRecipientsDto,
  type PreparedMaintenanceEmail,
} from '@stockpilot/core';

// `OpenedTransport` and `OutlookPlatform` are IMPORTED as well as re-exported
// below: a bare `export { type X } from './y'` forwards the name to this
// module's consumers without binding it in local scope, and both are used in
// this file's own signatures (`MaintenanceOpenResult.used`, every `platform`
// parameter).
import {
  composeTransportForProbe,
  openMeasuredDraft,
  type ComposeButton,
  type MeasuredDraftToOpen,
  type MeasuredOpenResult,
  type OpenedTransport,
  type OutlookPlatform,
} from './outlook-transport';

/**
 * Mobile twin of web's `MaintenanceEmailAction` (maintenance-email-
 * action.tsx) — same builder (`prepareMaintenanceEmail`, packages/core),
 * same tenant-verified transport (`outlook-compose.ts`), same honesty
 * posture (open a draft, never claim it sent). The DIFFERENCE is the open
 * mechanism: web uses `window.open`/`window.location.assign` and reads a
 * `Window | null` back to detect a blocked popup; React Native has no popup
 * concept, so this uses `expo-linking`'s `openURL`, which either resolves
 * (a handler accepted the URL) or rejects (no handler, or the OS refused).
 * Every decision this feature needs is a pure function here — nothing about
 * transport selection, the R3 record-after-open ordering, the duplicate-
 * draft gate, or the condensed-notice gate is left to be "proven" only by
 * the screen rendering correctly, because `app/` screens cannot run under
 * this repo's vitest (see maintenance-upload.ts's own doc comment for the
 * same reasoning, and maintenance-api.test.ts's WIRING PINS block for what
 * that leaves un-provable at the screen layer).
 *
 * `expo-linking` (`~7.1.7`) is already a direct dependency of
 * apps/mobile/package.json — confirmed before writing this file — so this
 * introduces zero new native modules (binding constraint 1).
 */

/** Which BUTTON the employee pressed. Not the same thing as the transport
 *  that ends up carrying the draft — see `OpenedTransport`. The union is the
 *  shared `ComposeButton`; this is its maintenance-facing name. */
export type EmailTransport = ComposeButton;

/**
 * The transport decision itself now lives in `./outlook-transport`, shared
 * with the order screen's delivery request (extracted 2026-08-13, unchanged).
 * Re-exported here so this module's public surface — and every existing
 * import of it, including this file's own test — is byte-for-byte what it was.
 *
 * `planOutlookOpen` is generic over the prepared shape; `PreparedMaintenanceEmail`
 * satisfies its `OutlookTransportUrls` contract structurally, so the calls
 * below are unchanged and still type-check against the maintenance draft.
 */
export {
  NATIVE_OUTLOOK_CC_TRUSTED,
  planOutlookOpen,
  type OpenedTransport,
  type OutlookOpenPlan,
  type OutlookPlatform,
} from './outlook-transport';

// ── The org's routing (per-org email routing, migration 0337) ────────────

/**
 * Parse the `emailRouting` field off GET /api/v1/maintenance-requests/[id]
 * into the read state core's fallback mapping consumes.
 *
 * The server resolves the org's routing itself (MaintenanceRequestsService.
 * emailInput) and sends `{ state: 'unset' | 'valid' | 'invalid', ... }`; the
 * phone still re-validates rather than trusting the payload — the 'valid'
 * recipients go back through the branded factory inside
 * `maintenanceRecipientsForRouting`, so a tampered or malformed payload
 * fails CLOSED (action hidden), never composes.
 *
 * DEPLOY-ORDER SAFETY — the ONE fail-open arm: a MISSING field (undefined)
 * means the server predates the per-org routing feature entirely, the exact
 * code-before-migration window this feature must fail OPEN through. That —
 * and only that — maps to `{ state: 'fallback' }`, which
 * `maintenanceRecipientsForRouting` resolves to the compiled sample
 * constants. A PRESENT-but-malformed field is the opposite case: something is
 * actively wrong, and it fails CLOSED as 'invalid' rather than composing with
 * recipients nothing validated.
 */
export function maintenanceRoutingFromResponse(raw: unknown): OrgEmailRoutingReadState {
  if (raw === undefined) return { state: 'fallback' };
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const { state } = raw as { state?: unknown };
    if (state === 'unset') return { state: 'unset' };
    if (state === 'invalid') {
      const { reason } = raw as { reason?: unknown };
      return {
        state: 'invalid',
        reason: typeof reason === 'string' ? reason : 'Stored recipients failed validation.',
      };
    }
    if (state === 'valid') {
      const { recipients } = raw as { recipients?: unknown };
      if (recipients !== null && typeof recipients === 'object' && !Array.isArray(recipients)) {
        const r = recipients as Record<string, unknown>;
        if (typeof r.to === 'string' && typeof r.cc === 'string') {
          const dto: OrgEmailRoutingRecipientsDto = { to: r.to, cc: r.cc };
          if (typeof r.toName === 'string') dto.toName = r.toName;
          if (typeof r.ccName === 'string') dto.ccName = r.ccName;
          return { state: 'valid', recipients: dto };
        }
      }
    }
  }
  return { state: 'invalid', reason: 'The server sent an unreadable email-routing payload.' };
}

/**
 * Combine the always-present email CONTENT with the org's resolved routing
 * into the builder's input — or nothing.
 *
 * THIS IS THE MATRIX CELL for the maintenance email on the phone, stated
 * once where vitest can reach it instead of as a screen conditional:
 * 'valid' composes with the stored pair (re-branded through the validating
 * factory), 'fallback' with the compiled pair (pre-feature server only),
 * and 'unset'/'invalid' return null — the compose actions do not render,
 * exactly as web's maintenance detail page hides `MaintenanceEmailAction`.
 * Null is the ONLY failure shape: no throw reaches the screen, and no
 * constant ever substitutes for a value the factory refused.
 */
export function maintenanceEmailInputForRouting(
  content: MaintenanceEmailContent,
  routing: OrgEmailRoutingReadState,
): MaintenanceEmailInput | null {
  const recipients = maintenanceRecipientsForRouting(routing);
  return recipients ? { ...content, recipients } : null;
}

/**
 * Should the unconfigured/invalid state explain itself to THIS viewer?
 * Members see nothing (the card simply is not there); holders of
 * `organization:update` — the same permission that can fix it on
 * /dashboard/settings/email-routing — see the notice from
 * `routingAdminNotice` below. Mirrors web's maintenance detail page, which
 * gates its inline pointer on the same permission.
 */
export function shouldShowRoutingAdminNotice(
  routing: OrgEmailRoutingReadState,
  canConfigureOrg: boolean,
): boolean {
  return canConfigureOrg && (routing.state === 'unset' || routing.state === 'invalid');
}

/**
 * The admin-facing explanation for a hidden email action. The 'invalid' arm
 * carries the guard's reason VERBATIM (same posture as web's inline card);
 * the routing is fixed on the web dashboard — there is no mobile editor, by
 * design (mobile reads org config, never writes it) — so the pointer names
 * where the fix lives.
 */
export function routingAdminNotice(routing: OrgEmailRoutingReadState): string | null {
  if (routing.state === 'invalid') {
    return `Email routing for maintenance requests is invalid: ${routing.reason} The email action is hidden until this is fixed in Settings → Email routing on the web dashboard.`;
  }
  if (routing.state === 'unset') {
    return 'Email routing is not configured for this organization, so the email action is hidden. Set it in Settings → Email routing on the web dashboard.';
  }
  return null;
}

/**
 * The whole prepared email, fitted by the SHARED core builder against the
 * url THIS phone will open. Pure and deterministic — safe to call from a
 * render memo, which is where it runs.
 *
 * `nativeOutlook` is the screen's single `canOpenURL` probe answer; see
 * `composeTransportForProbe` for why it defaults to `null` (worst case:
 * the web budget) rather than to `true`. Mirrors
 * `prepareOrderDeliveryRequest` in ./delivery-request-actions exactly —
 * before 2026-08-16 the maintenance email skipped this step, so a phone
 * with Outlook installed had its body condensed to fit the long https url
 * it never opens, truncating long descriptions the native url carries
 * whole.
 */
export function prepareMobileMaintenanceEmail(
  emailInput: MaintenanceEmailInput,
  nativeOutlook: boolean | null = null,
): PreparedMaintenanceEmail {
  return prepareMaintenanceEmail(emailInput, {
    transport: composeTransportForProbe(nativeOutlook),
  });
}

/**
 * A prepared maintenance email, as the OPENER needs it — the three composed
 * urls, the fits flag, and the transport STAMP core fitted the body against.
 * `PreparedMaintenanceEmail` satisfies this structurally; the opener takes
 * the narrower shape so it never sees the body.
 */
export type MaintenanceDraftToOpen = MeasuredDraftToOpen;

/**
 * Orchestration seam the detail screen calls into: picks the transport,
 * then — R3, mirroring web's `openDraft()` ordering exactly — invokes
 * `onOpened` ONLY after a real, successful open, and never before or
 * instead of one. `onOpened` is a synchronous callback; the screen uses it
 * to bump its local open-count AND fire the best-effort
 * `recordDraftOpened(id)` REST call (never awaited here — a network delay
 * on that bookkeeping call must never block or gate the screen's own
 * success state, same as web's `void recordMaintenanceDraftOpenedAction(...)
 * .catch(...)` precedent). A blocked/failed open — whether from
 * `linkFits: false` or a rejected `Linking.openURL` — calls `onOpened` zero
 * times, so a failed open is never recorded as one.
 *
 * THERE IS NO PROBE ARGUMENT ANY MORE (2026-08-16). This used to call
 * `nativeOutlookAvailable()` itself at press time, which was survivable only
 * while the body was always fitted to the worst-case web url. Now that the
 * prepare pass fits the body against the transport the phone declares, the
 * url opened MUST be the url that was measured — so, exactly as
 * `openDeliveryRequestDraft` already does, the transport is read off the
 * prepared draft's own stamp via the shared `openMeasuredDraft`, and there
 * is no second probe answer for a press-time race to disagree with.
 */
export async function openMaintenanceDraft(
  button: EmailTransport,
  prepared: MaintenanceDraftToOpen,
  platform: OutlookPlatform,
  onOpened: () => void,
  ccTrusted?: Record<OutlookPlatform, boolean>,
): Promise<MaintenanceOpenResult> {
  return openMeasuredDraft(button, prepared, platform, onOpened, ccTrusted);
}

/** `used` is the transport that actually carried the draft, and is null for
 *  anything that did not open — so no caller can report a blocked attempt as
 *  a particular app having opened. `in_flight` is the double-tap swallow —
 *  a call that arrived while an earlier open was unresolved fired no openURL
 *  and no `onOpened` (so no counted draft, no `recordDraftOpened`, and no
 *  duplicate Zendesk ticket); see `composeOpenInFlight` in
 *  ./outlook-transport.
 *
 *  AN ALIAS of the shared `MeasuredOpenResult`, deliberately (verifier
 *  follow-up, 2026-08-16): this and `DeliveryOpenResult` used to restate it
 *  member-by-member, so a member added to the shared opener's result could
 *  be forgotten in one feature's copy and the compiler would say nothing.
 *  One definition, two feature-named views — exactly how
 *  `MaintenanceDraftToOpen` above already aliases `MeasuredDraftToOpen`. */
export type MaintenanceOpenResult = MeasuredOpenResult;

/** Brief section 21: never permanently block reopening, only warn. Shared with
 *  the order screen's delivery request — see `./outlook-transport`. */
export { shouldConfirmBeforeOpening } from './outlook-transport';

/**
 * Gates the "this was shortened" notice. Deliberately requires BOTH
 * `draft.condensed` AND `linkFits` — a condensed draft that STILL doesn't
 * fit is the oversized/blocked state (`OVERSIZED_MESSAGE` below owns that
 * copy, and no link is offered at all), never the condensed notice, which
 * promises the two email buttons are actually usable.
 */
export function shouldShowCondensedNotice(prepared: PreparedMaintenanceEmail): boolean {
  return prepared.draft.condensed && prepared.linkFits;
}

// ── Literal-pinned copy (brief sections 19–21, Task 14 spec line 6) ──────
// Named exports, not inline JSX strings, so the wording can be assigned
// ONE canonical source both the screen and this test file read from —
// mirrors web's own SUCCESS_MESSAGE/DUPLICATE_WARNING/BLOCKED_HEADLINE
// constants (maintenance-email-action.tsx) rather than re-typing the copy.

/** Task 14 spec line 6, verbatim. Shown only after a REAL, successful
 *  open — never speculatively, never on a blocked/failed attempt. */
export const SUCCESS_MESSAGE =
  'Outlook opened with your maintenance request. Review the information and click Send. You may also attach photos yourself before sending.';

/**
 * The same promise as SUCCESS_MESSAGE for the case where the draft opened in
 * the device's default mail app rather than Outlook — the `mailto:` button,
 * and the cc-safety fallback in `planOutlookOpen`. Naming Outlook there would
 * be a plain untruth, and this screen's honesty rule (open a draft, never
 * claim it sent, never claim a ticket exists) covers WHICH app opened too.
 */
export const MAIL_APP_SUCCESS_MESSAGE =
  'Your email app opened with your maintenance request. Review the information and click Send. You may also attach photos yourself before sending.';

/** Picks the honest confirmation for the transport that actually ran. A null
 *  transport (nothing opened) never reaches the success card; it falls back
 *  to the Outlook wording only so the type is total. */
export function successMessageFor(used: OpenedTransport | null): string {
  return used === 'default-mail' ? MAIL_APP_SUCCESS_MESSAGE : SUCCESS_MESSAGE;
}

/** Brief section 21, verbatim. */
export const DUPLICATE_WARNING =
  'A maintenance email draft was already opened for this request. Sending multiple copies may create duplicate Zendesk tickets.';

/** Brief section 19, verbatim — the headline for a blocked open of OUTLOOK
 *  (the app or Outlook on the web). Never blame link length for an actual
 *  failed/refused open. */
export const BLOCKED_HEADLINE = 'Outlook could not be opened automatically.';

/**
 * The same headline for a blocked open the device's default mail app was
 * asked to make: the "Open in Default Email App" button, and the cc-safety
 * reroute in `planOutlookOpen`. The F1-5 phone walk (2026-09-27) saw a
 * refused mail-app open say "Outlook could not be opened automatically.",
 * naming an app that was never asked — the untruth MAIL_APP_SUCCESS_MESSAGE
 * already avoids on the success side.
 */
export const MAIL_APP_BLOCKED_HEADLINE = 'Your email app could not be opened automatically.';

/** Picks the honest blocked headline for the transport the opener ASKED the
 *  OS to open (`MeasuredOpenResult.attempted`), never the button that was
 *  pressed. A null transport (nothing was asked: a draft no link can carry,
 *  which offers no button) falls back to the Outlook wording only so the type
 *  is total. */
export function blockedHeadlineFor(attempted: OpenedTransport | null): string {
  return attempted === 'default-mail' ? MAIL_APP_BLOCKED_HEADLINE : BLOCKED_HEADLINE;
}

/**
 * Sub-line shown under BLOCKED_HEADLINE (fast-follow fix, 2026-08-06). This
 * used to be an inline literal in app/maintenance/[id].tsx that said "...or
 * use Copy Email Details below" — wrong on this screen, where the Copy
 * Email Details button renders ABOVE the blocked-state card, not below it
 * (unlike web's equivalent, maintenance-email-action.tsx, where the retry
 * button genuinely IS below its own copy of this message — that's why the
 * two platforms' wording differs on purpose, not by drift). Deliberately
 * DIRECTION-FREE so a future layout reorder can't silently make this wrong
 * again the way "below" did.
 */
export const BLOCKED_RETRY_MESSAGE = 'Your request is saved — try again, or use Copy Email Details instead.';

/** Shown when `!prepared.linkFits` — even the condensed pair is too long.
 *  The selectable copy box always carries the complete, uncondensed body,
 *  so it is the one honest transport left; neither email button is offered
 *  alongside this message. */
export const OVERSIZED_MESSAGE =
  'This request is too long for an email link, even shortened. Use Copy Email Details below — it always includes the full text.';

/** Shown when `shouldShowCondensedNotice` is true. */
export const CONDENSED_NOTICE =
  'This email will open with a shortened summary — the full request was too long for a compose link. The complete details are saved in this request, and Copy Email Details always includes everything.';

/** Helper line under the selectable-text copy fallback (audit Q9: no
 *  clipboard module in the binary, so there is no programmatic copy step
 *  to attempt first — this IS the copy affordance, not a failure fallback
 *  for one). */
export const COPY_HELPER_TEXT = 'Press and hold inside the box to select and copy.';

// ── Share link (the live link every draft carries) ───────────────────────

/**
 * Folds a share URL into the email input the compose builder sees. The
 * detail GET never carries an address (`emailInput.shareUrl` is null there);
 * a URL reaches a draft only from an explicit action: the photos link asked
 * for when the draft is opened (`draftWithPhotosLink`), or the Photo share
 * link button. Pure and null-transparent so the screen's `prepared` memo
 * stays a deterministic function of its inputs.
 */
export function withShareUrl<T extends { shareUrl: string | null }>(
  emailInput: T,
  generatedUrl: string | null,
): T {
  return generatedUrl ? { ...emailInput, shareUrl: generatedUrl } : emailInput;
}

/**
 * The photos link the phone accepts: https, on the host this build talks to
 * (`base`, the same host the API requests use), with a `/m/` path naming one
 * link. Anything else is treated as "no link", so an unexpected answer never
 * reaches an email draft or the copy box.
 */
export function acceptedPhotosLink(url: unknown, base: string): string | null {
  if (typeof url !== 'string') return null;
  const origin = /^https:\/\/([a-z0-9.-]+(?::\d+)?)(?:\/.*)?$/i.exec(base.trim());
  if (!origin) return null;
  const host = origin[1]!.toLowerCase();
  const m = /^https:\/\/([^/?#]+)\/m\/([0-9a-f]{64})$/.exec(url);
  if (!m || m[1]!.toLowerCase() !== host) return null;
  return url;
}

/**
 * The draft input as it will open: asks the server for the photos link at
 * the moment the person opens the draft or copies it (POST .../draft-link)
 * and folds it in. A request without photos asks nothing.
 *
 * Once the server answers, its answer is the ONLY link the draft carries:
 * "no link" (links off, a manager's revoke, an address that fails
 * `acceptedPhotosLink`) gives a draft without one, never a link held from
 * earlier. A failure (no network, refused) also gives a draft without a
 * link: today's draft, never a failed open. `answered` tells the screen the
 * server spoke.
 */
export async function draftWithPhotosLink<T extends { shareUrl: string | null; photoCount: number }>(
  emailInput: T,
  ask: () => Promise<{ url: string | null }>,
  base: string,
): Promise<{ input: T; url: string | null; answered: boolean }> {
  const withoutLink = { ...emailInput, shareUrl: null };
  if (!(emailInput.photoCount > 0)) return { input: withoutLink, url: null, answered: false };
  try {
    const res = await ask();
    const url = acceptedPhotosLink(res?.url, base);
    return { input: { ...emailInput, shareUrl: url }, url, answered: true };
  } catch {
    return { input: withoutLink, url: null, answered: false };
  }
}

/** The Revoke button's confirm text (same words as web's dialog). */
export const SHARE_LINK_REVOKE_CONFIRM =
  'The link stops opening the photos right away, including in emails already sent. Email drafts carry no photos link until a manager creates a new one.';

/** Whether the screen offers Revoke: a manager, with a live link the card
 *  knows of. The organization's off switch does not matter: revoking makes
 *  nothing, so it works while links are switched off. */
export function showRevokeShareLink(opts: {
  canManage: boolean;
  hasPhotos: boolean;
  liveLink: boolean;
}): boolean {
  return opts.canManage && opts.hasPhotos && opts.liveLink;
}

/** Shown in place of the share-link button when the organization switched
 *  photo share links off. */
export const SHARE_LINKS_OFF_NOTICE =
  'Photo share links are switched off in maintenance settings, so email drafts carry no photos link. Links already made keep working until their end date.';

/** Shown above the selectable share-URL box. */
export const SHARE_LINK_NOTICE =
  'This link opens the request photos without a StockPilot account, including photos added later. Email drafts include it automatically.';

/** Shown when the server reports a live link whose address cannot be shown
 *  (made before links could be shown again). */
export const SHARE_LINK_EXISTS_NOTICE =
  'An earlier share link is active, but its address cannot be shown, so email drafts do not include it. Replace it to get a link drafts can include; the earlier link then stops working.';

/** Shown when a manager revoked the request's link. */
export const SHARE_LINK_REVOKED_NOTICE =
  'A manager revoked the share link, so email drafts carry no photos link until a manager makes a new one.';
