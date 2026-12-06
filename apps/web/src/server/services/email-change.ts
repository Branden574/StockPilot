import 'server-only';

import { createHash } from 'node:crypto';

import { authServerTime, confirmLinkUrl } from '@/lib/auth/confirm-link';
import { accountIdHash } from '@/lib/auth/passkey-bridge';
import { verifyPasswordSideChannel } from '@/lib/auth/verify-password';
import {
  renderEmailChangeCurrentEmail,
  renderEmailChangeNewEmail,
  renderEmailChangedNoticeEmail,
} from '@/lib/email/es/families/security';
import { sendEmail } from '@/lib/email/resend';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit, releaseRateLimitClaim } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/token-hash';
import { mfaGateError, ServiceError } from '@/server/services/context';

import { insertAuditRowReported, type AuditEvent } from '@/server/services/audit';
import { resolveDefaultOrgAndRole } from '@/server/services/auth-audit';

/**
 * VERIFIED SELF-SERVICE EMAIL CHANGE — the one module that changes a user's
 * account identity. Design record: docs/superpowers/specs/
 * 2026-08-25-verified-email-change-design.md.
 *
 * ═══ WHO IS THE SOURCE OF TRUTH ═══
 *
 * Supabase Auth (auth.users.email) is the identity. user_profiles.email is a
 * projection the DATABASE keeps equal to it: migration 0345 rewrote the 0177
 * pin so the projection accepts exactly one value — the verified auth email —
 * and added an AFTER UPDATE OF email trigger on auth.users that writes the
 * projection and the `user.email.changed` audit row in the same transaction
 * as GoTrue's own update. Nothing in this file can produce a split identity;
 * reconcileProfileEmail() below is the idempotent repair for the case where
 * that trigger was somehow not there.
 *
 * ═══ WHY THE LINKS ARE MINTED HERE AND NOT BY supabase.auth.updateUser ═══
 *
 * updateUser({ email }) sends its confirmation through GoTrue's built-in
 * mailer. Production has no custom SMTP and `rate_limit_email_sent = 2` per
 * HOUR, project-wide (read from the Management API 2026-08-25); the 2026-07-02
 * incident recorded that mailer 429-ing silently behind a success response.
 * Secure email change needs TWO messages per request. So, exactly as password
 * reset does, the links are minted with admin.generateLink and delivered by
 * Resend to our own /auth/confirm route.
 *
 * ═══ THE GOTRUE BUG THIS FILE WORKS AROUND (measured, not inferred) ═══
 *
 * Production has `mailer_secure_email_change_enabled = true`: both the
 * current and the new address must confirm. generateLink({ type:
 * 'email_change_current' }) returns the correct hashed token. generateLink({
 * type: 'email_change_new' }) returns sha224(CURRENT_email + otp) but STORES
 * sha224(NEW_email + otp) — verified against auth.users on 2026-08-25 (probe
 * user ed7d36b5…: stored 1fb479…, returned 8eed06…). A link built from the
 * returned value can never verify. The new-side hash is therefore computed
 * here from the `email_otp` the same call returns; the stored and computed
 * values were confirmed byte-identical and the resulting link verifies.
 *
 * ═══ WHAT "PENDING" MEANS ═══
 *
 * Pending state lives in GoTrue (user.new_email, email_change_sent_at).
 * Until BOTH links are used, auth.users.email, the projection, every
 * notification and every sign-in keep the current address. The unverified
 * address receives exactly one thing: its own confirmation link.
 *
 * ═══ WHICH PENDING CHANGE IS OURS (docket S121, migration 0511) ═══
 *
 * GoTrue's pending state does not say who asked for it. The app keeps
 * its own record of each change it starts (public.email_change_requests, one
 * row per account, service role only, holding a SHA-256 digest of the
 * address, never the address): written right BEFORE the links are minted (a
 * record that cannot be written stops the request; a mint that fails puts
 * the earlier record back), written again after the mint when GoTrue holds
 * that address (so two requests racing end on what GoTrue holds), refreshed
 * by a Resend (with the same put-back and the same second write), removed by
 * Cancel and by completion. A new password set through the app cancels the
 * pending change and removes the record (cancelEmailChangeAfterPasswordSet,
 * S121 N2). A pending change is the
 * app's (`startedHere`) only when that record names the address GoTrue holds
 * AND GoTrue's request time falls within a minute after the record's
 * (RECORD_MATCH_*_MS below), so a later direct change to the same address,
 * or a stale record, is not the app's. An EMPTY request time is never the
 * app's (S121 N2 round 1): GoTrue empties it only on a password change, and
 * every change the app mints has one (a request whose mint leaves it empty
 * fails before sending, assertRequestTimeRecorded), so such a change
 * outlived a password change and must not be re-sent, even when the cancel
 * after the password change and the record's removal both failed. There is no exception for
 * a change from before the record existed: with no record, it is not the
 * app's. Status still reports every pending address, so it can always be
 * cancelled; Resend sends links only for a change the app started; and the
 * first time status, resend or cancel meets one it did not start, one
 * `user.email.change_not_started_here` audit row is written (at most once
 * per change, its request time and address, in 24 days).
 *
 * ═══ THE EXISTENCE ORACLE (SP-101) — KNOWN, MEASURED, KEPT ═══
 *
 * requestEmailChange answers `conflict` when the target address already has
 * an account, so a signed-in user can learn whether an address is registered.
 * The rest of the product deliberately avoids that (sign-up disabled, reset
 * always returns ok, sign-in says "Invalid email or password"), so this was
 * raised as an inconsistency. It is kept, and NOT because we forgot:
 *
 *  1. Answering 200 with the success shape does not hide anything here.
 *     Pending state is read straight back from GoTrue by the very next
 *     render — the settings card calls router.refresh() the instant the
 *     request resolves, the server page re-reads getEmailChangeStatus, and
 *     /api/v1/account/email/status does the same for mobile. A fabricated
 *     success shows a pending row that vanishes within the second, which is
 *     the same bit of information, delivered as a UI glitch. resendEmailChange
 *     would then answer not_found for it — a third copy of the same bit.
 *  2. Making the two cases genuinely indistinguishable means keeping a decoy
 *     pending change that status/resend/cancel all play along with. That is
 *     deception machinery inside the one module that owns account identity,
 *     and it strands an honest typo in a "pending" state that can never
 *     complete. Not worth it for this threat.
 *  3. The exposure is already narrow: caller must be signed in, must pass the
 *     MFA posture check, must supply their OWN current password, and is held
 *     to 3 attempts / 15 min per user AND per target address (both closed).
 *     The product is invite-only, so there is no unauthenticated path to it.
 *
 * So the posture is DETECT, not conceal: the refusal writes a
 * `user.email.change_requested` audit row with `outcome: 'target_exists'`
 * (the delivered path writes `outcome: 'sent'`), which makes a run of probes
 * from one user visible in the audit log. If this is ever revisited, the fix
 * has to change request AND status AND resend AND both UIs together — a
 * service-only change is a UX regression that leaks the same bit.
 */

/** Production `mailer_otp_exp` is 3600s. */
export const EMAIL_CHANGE_LINK_TTL_MS = 60 * 60 * 1000;
/** Where the completing confirmation lands. Hard-coded — never from a query. */
export const EMAIL_CHANGE_RETURN_PATH = '/dashboard/settings/profile';

/**
 * How GoTrue's request time for a pending change must sit against the app's
 * record of it for the change to be the app's: no more than this long BEFORE
 * the record's time (two machines' clocks) ...
 */
const RECORD_MATCH_BEFORE_MS = 10_000;
/** ... and no more than this long AFTER it (the mint follows the record write by seconds). */
const RECORD_MATCH_AFTER_MS = 60_000;
/**
 * How long the once-only gate of the not-started audit row is held: 24 days,
 * under the limiter's window limit (increment_rate_limit takes a 32-bit count
 * of milliseconds, 2,147,483,647, about 24.8 days).
 */
const NOT_STARTED_GATE_MS = 24 * 24 * 60 * 60_000;

/** Resend's answer for a pending change the app did not start (conflict). */
export const RESEND_NOT_STARTED_HERE_MESSAGE =
  'This email change was not started in StockPilot, so it cannot be sent again. Cancel it, or start a new change.';

export interface EmailChangeStatus {
  /** The verified, canonical sign-in email right now. */
  email: string;
  /** Address awaiting confirmation, or null when nothing is pending. */
  pendingEmail: string | null;
  /**
   * When GoTrue recorded the pending change's latest request, and when its
   * links age out. Both null when nothing is pending, AND when a change is
   * pending without a readable request time: GoTrue clears the time and both
   * link tokens when the password is changed and keeps the pending address.
   */
  sentAt: string | null;
  expiresAt: string | null;
  /**
   * True when a pending change has no link that still works: its links have
   * aged out, or it has no request time (above). Resend, or a new request,
   * continues it; Cancel drops it.
   */
  expired: boolean;
  /**
   * True when the pending change is one the app started (its own record names
   * the pending address; see "WHICH PENDING CHANGE IS OURS"). False when it
   * is not, and when nothing is pending. A change the app did not start can
   * only be cancelled: Resend refuses it.
   */
  startedHere: boolean;
}

/**
 * What the caller already knows about the session's MFA posture. Resolved by
 * the caller because the two callers learn it differently: the web action
 * from the getUser() answer and that account's verified session claims, the
 * Bearer route from the context withApiContext resolved.
 */
export interface MfaPosture {
  /** The user has at least one VERIFIED factor, of any type. */
  enrolled: boolean;
  /** The calling session is currently at AAL2. */
  aal2: boolean;
  /**
   * The member's current organization requires an authenticator of their
   * role, and the account has none verified: the member must set one up
   * first. Each caller asks its own surface's gate, on core's rule: the web
   * action the rule requireOrgContext() applies (authenticatorSetUpIsOwedByUser
   * in lib/auth/step-up-gate.ts), the Bearer routes the context withApiContext
   * resolved with the organization's policy (mfaPostureFromContext in
   * server/lib/email-change-api.ts). False for an account with no
   * organization.
   */
  setUpOwed: boolean;
}

/**
 * A member who must set up an authenticator first gets the answer the
 * profile's name and avatar give them (mfaGateError, the 'mfa_required'
 * shape: set one up first), before anything is read, limited, checked or
 * sent. Request and resend ask it first; cancel does not, since it only
 * removes a pending change.
 */
function refuseUntilAuthenticatorSetUp(mfa: MfaPosture): void {
  if (mfa.setUpOwed) throw mfaGateError({ mfaEnrolled: false });
}

/**
 * ServiceError has no 'rate_limited' code; callers map
 * `details.reason === 'rate_limited'` to the ActionResult code / HTTP 429.
 */
function rateLimited(message: string): ServiceError {
  return new ServiceError('forbidden', message, { reason: 'rate_limited' });
}

function sha224Hex(input: string): string {
  return createHash('sha224').update(input).digest('hex');
}

function isoPlus(iso: string, ms: number): string {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}

async function loadAuthUser(userId: string) {
  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) {
    throw new ServiceError('not_found', 'Account not found.');
  }
  return data.user;
}

/**
 * The verified account email for a user id — the value every user-targeted
 * sender should resolve at SEND time rather than carry around as a string.
 */
export async function resolveUserEmail(userId: string): Promise<string | null> {
  const user = await loadAuthUser(userId);
  return user.email ?? null;
}

interface ProfileGuard {
  firstName: string | null;
}

/**
 * Refuses tombstoned and disabled accounts. The callers already run their own
 * account-status funnel (loadAccountStatus / withApiContext); this is the
 * defence-in-depth copy that also covers `deleted_at`, which those do not
 * read, and it is what stands between a disabled session and GoTrue.
 */
async function loadProfileGuard(userId: string): Promise<ProfileGuard> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('user_profiles')
    .select('full_name, disabled_at, deleted_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) {
    throw new ServiceError('internal_error', 'Could not verify your account status. Please try again.');
  }
  if (!data) throw new ServiceError('not_found', 'Account not found.');
  if (data.deleted_at) throw new ServiceError('forbidden', 'This account has been deleted.');
  if (data.disabled_at) throw new ServiceError('forbidden', 'This account has been disabled.');
  const fullName = (data.full_name as string | null)?.trim() ?? '';
  return {
    firstName: fullName ? fullName.split(/\s+/)[0]! : null,
  };
}

/**
 * The one audit writer of this module. The row is filed under an organization
 * only when the person is a current, accepted member of it, by the rule the
 * sign-in row uses (resolveDefaultOrgAndRole): the profile's default
 * organization when it is such a membership, else the person's oldest
 * accepted membership, else none. A row with no organization is still
 * written. It takes no organization from its callers
 * (audit-organization.guard.test.ts). Never throws; answers whether the row
 * was written on the first try (a later try in the background may still
 * write it).
 */
async function writeAudit(
  event: AuditEvent,
  userId: string,
  extra: Record<string, unknown>,
): Promise<boolean> {
  try {
    const { organizationId } = await resolveDefaultOrgAndRole(userId);
    // Reads the INSERT's own result: supabase-js returns a refused write as
    // { error } rather than throwing, so the catch below never saw one.
    return await insertAuditRowReported({
      organization_id: organizationId,
      user_id: userId,
      event,
      metadata: {
        entity_type: 'user',
        entity_id: userId,
        warehouse_id: null,
        before: null,
        after: null,
        reason: null,
        ...extra,
      },
    });
  } catch (e) {
    void reportError(e, { tag: 'audit.email_change_emit_failed', level: 'warning', extra: { event } });
    return false;
  }
}

/** The app's record of a change: a digest of its address, the surface, and when it was written. */
interface OwnRecord {
  hash: string;
  source: 'web' | 'mobile';
  requestedAt: string;
}

/**
 * What the record stores for an address: the plain SHA-256 (hex) of the
 * address trimmed and lower-cased (lib/token-hash.ts sha256Hex). The app only
 * ever compares it, so it keeps no address. Unkeyed on purpose: GoTrue holds
 * the same address in clear for as long as the change is pending, so a key
 * would hide nothing more, and a key that rotates would turn every record
 * into a false "not started" alarm.
 */
export function emailChangeAddressHash(address: string): string {
  return sha256Hex(address.trim().toLowerCase());
}

/** A fresh record for a change to `address` asked for now from `source`. */
function recordNow(address: string, source: 'web' | 'mobile'): OwnRecord {
  return { hash: emailChangeAddressHash(address), source, requestedAt: new Date().toISOString() };
}

/**
 * The record the app holds for this account, or null when it holds none. A
 * read that fails is reported and answered with a generic internal error:
 * nothing that mints or sends may go on unchecked (status and cancel catch
 * it and go on without the record).
 */
async function readOwnRecord(userId: string): Promise<OwnRecord | null> {
  const { data, error } = await createAdminClient()
    .from('email_change_requests')
    .select('new_email_hash, source, requested_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    void reportError(new Error('the email change record could not be read'), {
      tag: 'email_change.record_read_failed',
    });
    throw new ServiceError('internal_error', 'Something went wrong. Please try again.');
  }
  const row = data as { new_email_hash?: unknown; source?: unknown; requested_at?: unknown } | null;
  if (!row || typeof row.new_email_hash !== 'string') return null;
  return {
    hash: row.new_email_hash,
    source: row.source === 'mobile' ? 'mobile' : 'web',
    requestedAt: typeof row.requested_at === 'string' ? row.requested_at : '',
  };
}

/**
 * Writes the record (one row per account). Called right before the links are
 * minted, again after the mint when GoTrue holds that address, and to put an
 * earlier record back; a write that fails throws, so before a mint it stops
 * the request before anything is minted or sent.
 */
async function writeOwnRecord(userId: string, record: OwnRecord): Promise<void> {
  const { error } = await createAdminClient()
    .from('email_change_requests')
    .upsert(
      {
        user_id: userId,
        new_email_hash: record.hash,
        source: record.source,
        requested_at: record.requestedAt,
      },
      { onConflict: 'user_id' },
    );
  if (error) {
    void reportError(new Error('the email change record could not be written'), {
      tag: 'email_change.record_write_failed',
    });
    throw new ServiceError('internal_error', 'Could not start the email change. Please try again in a moment.');
  }
}

/** Removes the record once the change is cancelled or completed. Best-effort: reported, never thrown. */
async function removeOwnRecord(userId: string): Promise<void> {
  try {
    const { error } = await createAdminClient().from('email_change_requests').delete().eq('user_id', userId);
    if (error) throw new Error('the email change record could not be removed');
  } catch (e) {
    void reportError(e, { tag: 'email_change.record_remove_failed', level: 'warning' });
  }
}

/**
 * What GoTrue holds as pending for the account right now: the address (null
 * when nothing is pending) and its request time (null when missing or not a
 * time, read as status reads it); undefined when the account cannot be read.
 */
async function pendingAtAuthServer(
  userId: string,
): Promise<{ pending: string | null; sentAt: string | null } | undefined> {
  try {
    const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
    if (error || !data?.user) return undefined;
    const user = data.user as { new_email?: unknown; email_change_sent_at?: unknown };
    const pending = typeof user.new_email === 'string' && user.new_email.trim() ? user.new_email : null;
    const sentAt =
      pending && authServerTime(user.email_change_sent_at) !== null ? (user.email_change_sent_at as string) : null;
    return { pending, sentAt };
  } catch {
    return undefined;
  }
}

/**
 * After a mint failed (request or Resend): unless GoTrue now matches the
 * record this attempt wrote (its address AND its request time, startedHereFor),
 * the record goes back to what it was before the attempt (the earlier record,
 * or no row), so the person's own change is not reported as one the app did
 * not start. A mint that failed on its first call leaves GoTrue's earlier
 * request time, which the new record's time does not match, so the earlier
 * record comes back even when the address is the same. Never throws: a
 * put-back that cannot be done is reported, and the attempt's own error is
 * the answer.
 */
async function putBackOwnRecord(userId: string, previous: OwnRecord | null, mine: OwnRecord): Promise<void> {
  try {
    const now = await pendingAtAuthServer(userId);
    if (now === undefined) throw new Error('the account could not be read to put the record back');
    if (now.pending !== null && startedHereFor(mine, now.pending, now.sentAt)) return;
    if (previous) await writeOwnRecord(userId, previous);
    else await removeOwnRecord(userId);
  } catch (e) {
    void reportError(e instanceof Error ? e : new Error('the email change record could not be put back'), {
      tag: 'email_change.record_restore_failed',
      level: 'warning',
    });
  }
}

/**
 * After a mint (request or Resend): when GoTrue holds this attempt's address,
 * the record names it again. Two attempts of one person racing can write
 * their records in one order and mint in the other; whichever mints last ends
 * with its own record. Best-effort: a record left naming the other attempt
 * only makes the change show as not started here (it refuses, never allows).
 */
async function settleOwnRecord(userId: string, mine: OwnRecord): Promise<void> {
  try {
    const now = await pendingAtAuthServer(userId);
    if (!now?.pending || emailChangeAddressHash(now.pending) !== mine.hash) return;
    await writeOwnRecord(userId, mine);
  } catch {
    // writeOwnRecord has reported it.
  }
}

/**
 * Whether the pending change is the app's own: its record names the pending
 * address (any case), and GoTrue's request time for it falls within
 * RECORD_MATCH_BEFORE_MS before to RECORD_MATCH_AFTER_MS after the record's
 * time. No record: not the app's. No request time: not the app's (only a
 * password change empties it, and the app's own mints always stamp one; see
 * the header), so it is never re-sent. `emptyTime: 'address'` is for the
 * cancel that runs right after a password change, which emptied the time
 * itself: there the address alone decides whether the not-started row is
 * written, so the person's own change is not reported as not started.
 */
function startedHereFor(
  record: OwnRecord | null,
  pending: string,
  sentAt: string | null,
  emptyTime: 'not_ours' | 'address' = 'not_ours',
): boolean {
  if (record === null) return false;
  if (record.hash !== emailChangeAddressHash(pending)) return false;
  if (sentAt === null) return emptyTime === 'address';
  const asked = new Date(sentAt).getTime();
  const recorded = new Date(record.requestedAt).getTime();
  if (!Number.isFinite(asked) || !Number.isFinite(recorded)) return false;
  return asked >= recorded - RECORD_MATCH_BEFORE_MS && asked <= recorded + RECORD_MATCH_AFTER_MS;
}

/**
 * One `user.email.change_not_started_here` row per change the app did not
 * start, whichever of status, resend or cancel meets it first. Held by a
 * closed once-only gate keyed on the account, GoTrue's request time and the
 * address digest, for NOT_STARTED_GATE_MS (24 days): a change left pending
 * longer than that writes one more row. A limiter that cannot count writes
 * nothing; a row that could not be written gives the claim back, so the next
 * look tries again.
 */
async function noteNotStartedHere(args: {
  userId: string;
  from: string | null;
  to: string;
  sentAt: string | null;
  source: 'web' | 'mobile';
}): Promise<void> {
  const sentAtPart = args.sentAt ?? 'none';
  const addressPart = emailChangeAddressHash(args.to).slice(0, 32);
  const gate = await checkRateLimit(
    `emailchange-notstarted:${args.userId}:${sentAtPart}:${addressPart}`,
    1,
    NOT_STARTED_GATE_MS,
    'closed',
  );
  if (!gate.allowed) return;
  const written = await writeAudit('user.email.change_not_started_here', args.userId, {
    from: args.from,
    to: args.to,
    sent_at: args.sentAt,
    source: args.source,
  });
  if (!written) await releaseRateLimitClaim(`emailchange-notstarted:${args.userId}:${sentAtPart}:${addressPart}`);
}

/**
 * Right after both links are minted GoTrue must hold the request's time
 * (email_change_sent_at). /auth/confirm tells one request's links from the
 * next by it and answers a pending change without one as expired
 * (lib/auth/confirm-link.ts pendingEmailChangeFor), so links minted without it
 * would be dead on arrival. This is where a GoTrue that stopped recording the
 * time shows up: nothing but the mint has touched the change yet (a password
 * change clears the time, and only one landing in the instant between the
 * mint and this read could do it here; the links are dead then too), so it
 * is REPORTED, and the request fails before anything is sent.
 *
 * The account is read the way the page reads it (admin getUserById, the same
 * reader of the time). A read that fails checks nothing: it is reported as a
 * warning and the request goes on, since the page still decides for itself.
 * Neither report carries the account id, an address or a token.
 */
async function assertRequestTimeRecorded(userId: string): Promise<void> {
  let user: { new_email?: unknown; email_change_sent_at?: unknown } | null = null;
  try {
    const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
    if (!error) user = data?.user ?? null;
  } catch {
    user = null;
  }
  if (!user) {
    void reportError(new Error('the email change request time could not be checked after minting'), {
      tag: 'email_change.request_time_unchecked',
      level: 'warning',
    });
    return;
  }
  if (authServerTime(user.email_change_sent_at) === null) {
    void reportError(new Error('email change links were minted without a readable request time'), {
      tag: 'email_change.request_time_missing',
    });
    throw new ServiceError(
      'internal_error',
      'Could not start the email change. Please try again in a moment.',
    );
  }
}

export interface MintedEmailChangeLinks {
  currentUrl: string;
  newUrl: string;
  sentAt: string;
}

/**
 * Mints both one-time links. Exported for tests: the new-side hash MUST be
 * sha224(newEmail + otp), never the value generateLink returns (see header).
 *
 * Both are /auth/confirm links with no `next` (the route fixes where an email
 * change lands), and both name `userId`, the account whose change it is (`r`,
 * docket S25), so the page shows its address and the one waiting to replace
 * it. A link that cannot be signed (no key, or an id that is not a UUID)
 * fails the request before anything is sent, and so does a mint GoTrue
 * recorded without its request time (assertRequestTimeRecorded).
 */
export async function mintEmailChangeLinks(
  currentEmail: string,
  newEmail: string,
  userId: string,
): Promise<MintedEmailChangeLinks> {
  const admin = createAdminClient();

  const current = await admin.auth.admin.generateLink({
    type: 'email_change_current',
    email: currentEmail,
    newEmail,
  });
  const currentHash = current.data?.properties?.hashed_token;
  if (current.error || !currentHash) {
    throw new ServiceError('internal_error', current.error?.message ?? 'generateLink(email_change_current) returned no token');
  }

  const next = await admin.auth.admin.generateLink({
    type: 'email_change_new',
    email: currentEmail,
    newEmail,
  });
  const otp = next.data?.properties?.email_otp;
  if (next.error || !otp) {
    throw new ServiceError('internal_error', next.error?.message ?? 'generateLink(email_change_new) returned no otp');
  }
  // GoTrue stores sha224(NEW_email + otp) for the new side but returns the
  // hash computed with the CURRENT email. Compute the stored value ourselves.
  const newHash = sha224Hex(`${newEmail}${otp}`);

  await assertRequestTimeRecorded(userId);

  const currentUrl = confirmLinkUrl({ tokenHash: currentHash, type: 'email_change', userId });
  const newUrl = confirmLinkUrl({ tokenHash: newHash, type: 'email_change', userId });
  if (!currentUrl || !newUrl) {
    throw new ServiceError(
      'internal_error',
      'The email change links could not be signed for the account.',
    );
  }
  return { currentUrl, newUrl, sentAt: new Date().toISOString() };
}

async function deliverEmailChangeLinks(args: {
  currentEmail: string;
  newEmail: string;
  links: MintedEmailChangeLinks;
  firstName: string | null;
}): Promise<void> {
  const requestedAt =
    new Date().toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
    ' UTC';
  const appUrl = env.NEXT_PUBLIC_APP_URL;

  const toNew = renderEmailChangeNewEmail({
    newEmail: args.newEmail,
    currentEmail: args.currentEmail,
    confirmUrl: args.links.newUrl,
    firstName: args.firstName,
    appUrl,
  });
  const toCurrent = renderEmailChangeCurrentEmail({
    currentEmail: args.currentEmail,
    newEmail: args.newEmail,
    approveUrl: args.links.currentUrl,
    firstName: args.firstName,
    requestedAt,
    appUrl,
  });

  // The NEW address gets ONLY its own confirmation. The CURRENT address gets
  // the approval request — the message that lets the real owner stop a
  // change they did not make.
  const [sentNew, sentCurrent] = await Promise.all([
    sendEmail({ to: args.newEmail, subject: toNew.subject, html: toNew.html, text: toNew.text, from: toNew.from }),
    sendEmail({
      to: args.currentEmail,
      subject: toCurrent.subject,
      html: toCurrent.html,
      text: toCurrent.text,
      from: toCurrent.from,
    }),
  ]);
  if (!sentNew.ok || !sentCurrent.ok) {
    throw new ServiceError(
      'internal_error',
      'Could not send the verification email. Please try again in a moment.',
    );
  }
}

/**
 * Current state, read from GoTrue, and whether its pending change is the
 * app's own. `source` is the surface that asked (the audit row's source).
 */
export async function getEmailChangeStatus(
  userId: string,
  source: 'web' | 'mobile',
): Promise<EmailChangeStatus> {
  const user = await loadAuthUser(userId);
  const pendingEmail = user.new_email?.trim() ? user.new_email : null;
  // Read as the confirmation page reads it (authServerTime): a time that is
  // missing or is not written as a date is no time. The pending address is
  // reported either way, so the person can see and cancel what the account
  // holds; without a time no link of that change is live, so it is expired.
  const sentAt =
    pendingEmail && authServerTime(user.email_change_sent_at) !== null
      ? (user.email_change_sent_at as string)
      : null;
  const expiresAt = sentAt ? isoPlus(sentAt, EMAIL_CHANGE_LINK_TTL_MS) : null;
  // A record that cannot be read (reported by readOwnRecord) must not hide
  // the pending change or its Cancel: it is shown as not started here, which
  // offers Cancel only, and no audit row is written, since whose it is was
  // not learned. Resend reads the record again and fails closed.
  let startedHere = false;
  if (pendingEmail) {
    let record: OwnRecord | null | undefined;
    try {
      record = await readOwnRecord(userId);
    } catch {
      record = undefined;
    }
    if (record !== undefined) {
      startedHere = startedHereFor(record, pendingEmail, sentAt);
      if (!startedHere) {
        await noteNotStartedHere({ userId, from: user.email ?? null, to: pendingEmail, sentAt, source });
      }
    }
  }
  return {
    email: user.email ?? '',
    pendingEmail,
    sentAt,
    expiresAt,
    expired: pendingEmail ? !expiresAt || Date.now() > new Date(expiresAt).getTime() : false,
    startedHere,
  };
}

export interface RequestEmailChangeArgs {
  userId: string;
  newEmail: string;
  currentPassword: string;
  mfa: MfaPosture;
  source: 'web' | 'mobile';
}

export interface RequestEmailChangeResult {
  pendingEmail: string;
  sentAt: string;
  expiresAt: string;
}

/**
 * Starts a change. Order of refusals matters and is tested:
 *   authenticator set-up owed → MFA step-up when enrolled → account status →
 *   same-address no-op → rate limits (user AND target, closed) → current
 *   password (side-channel) → duplicate → the app's own record → mint
 *   (a failed mint puts the earlier record back) → the record again when
 *   GoTrue holds this address → deliver → audit.
 * Rate limits come BEFORE the password check so this endpoint cannot be used
 * as a password oracle. The AAL check comes before the limits: it reveals
 * nothing, and a session that has not stepped up must not spend the
 * person's limits (or any address's) on refusals.
 */
export async function requestEmailChange(args: RequestEmailChangeArgs): Promise<RequestEmailChangeResult> {
  refuseUntilAuthenticatorSetUp(args.mfa);
  if (args.mfa.enrolled && !args.mfa.aal2) {
    throw new ServiceError('forbidden', 'Re-authenticate with MFA before changing your email.', {
      reason: 'aal2_required',
    });
  }
  const guard = await loadProfileGuard(args.userId);
  const user = await loadAuthUser(args.userId);
  const currentEmail = user.email;
  if (!currentEmail) throw new ServiceError('internal_error', 'This account has no sign-in email.');

  const newEmail = args.newEmail.trim().toLowerCase();
  if (newEmail === currentEmail.toLowerCase()) {
    throw new ServiceError('validation_error', 'That is already your sign-in email.');
  }

  const [rlUser, rlTarget] = await Promise.all([
    checkRateLimit(`emailchange:${args.userId}`, 3, 15 * 60_000, 'closed'),
    checkRateLimit(`emailchange-target:${newEmail}`, 3, 15 * 60_000, 'closed'),
  ]);
  if (!rlUser.allowed || !rlTarget.allowed) {
    throw rateLimited('Too many email-change requests. Try again in a few minutes.');
  }

  const pw = await verifyPasswordSideChannel(
    currentEmail,
    args.currentPassword,
    args.userId,
    args.source === 'mobile' ? 'phone' : 'web',
  );
  if (!pw.ok) {
    throw new ServiceError(
      'forbidden',
      pw.reason === 'invalid_password' ? 'Current password is incorrect.' : pw.message,
    );
  }

  // Duplicate target. GoTrue would refuse at mint time with a message that
  // names the collision; check first so the caller sees one generic sentence.
  const admin = createAdminClient();
  const { data: exists, error: existsError } = await admin.rpc('auth_user_exists_by_email', {
    p_email: newEmail,
  });
  if (existsError) {
    throw new ServiceError('internal_error', existsError.message);
  }
  if (exists === true) {
    // SP-101 — this refusal IS an account-existence oracle for a signed-in
    // user, and we keep it deliberately. See "THE EXISTENCE ORACLE" in the
    // module header for why concealing it here does not conceal it. What we
    // do instead is make probing VISIBLE: audit the refusal with the same
    // event as a real request so an operator can see one user producing a run
    // of `target_exists` rows. Before this, the throw came before writeAudit
    // and a probe left no trace at all.
    await writeAudit('user.email.change_requested', args.userId, {
      from: currentEmail,
      to: newEmail,
      source: args.source,
      outcome: 'target_exists',
    });
    throw new ServiceError('conflict', 'This email address cannot be used.');
  }

  // The app's own record of this change, before anything is minted: a
  // record that cannot be read or written stops the request here. A mint that
  // fails puts the earlier record back; after a mint, the record names this
  // address again if GoTrue holds it (two requests racing).
  const previous = await readOwnRecord(args.userId);
  const mine = recordNow(newEmail, args.source);
  await writeOwnRecord(args.userId, mine);
  let links: MintedEmailChangeLinks;
  try {
    links = await mintEmailChangeLinks(currentEmail, newEmail, args.userId);
  } catch (e) {
    await putBackOwnRecord(args.userId, previous, mine);
    throw e;
  }
  await settleOwnRecord(args.userId, mine);
  await deliverEmailChangeLinks({ currentEmail, newEmail, links, firstName: guard.firstName });

  await writeAudit('user.email.change_requested', args.userId, {
    from: currentEmail,
    to: newEmail,
    source: args.source,
    // Paired with the `target_exists` row above: both refusal and delivery
    // write this event, so `outcome` is what tells them apart in the log.
    outcome: 'sent',
  });

  return { pendingEmail: newEmail, sentAt: links.sentAt, expiresAt: isoPlus(links.sentAt, EMAIL_CHANGE_LINK_TTL_MS) };
}

/**
 * Re-mints and re-sends both links for the address already pending in
 * GoTrue. The target comes from GoTrue's own state, never from the caller,
 * so a resend can never redirect the change. Previous links stop working.
 * A member who must set up an authenticator first is refused before anything
 * else, as for a request, and so is a session that has not stepped up: it
 * learns nothing and writes no limiter or audit row. Only a change the app started is re-sent: any
 * other is refused with `conflict` (RESEND_NOT_STARTED_HERE_MESSAGE) before
 * anything is minted or sent, and its one audit row is written.
 */
export async function resendEmailChange(args: {
  userId: string;
  mfa: MfaPosture;
  source: 'web' | 'mobile';
}): Promise<{ pendingEmail: string; sentAt: string; expiresAt: string }> {
  refuseUntilAuthenticatorSetUp(args.mfa);
  if (args.mfa.enrolled && !args.mfa.aal2) {
    throw new ServiceError('forbidden', 'Re-authenticate with MFA before resending.', {
      reason: 'aal2_required',
    });
  }
  const guard = await loadProfileGuard(args.userId);
  const user = await loadAuthUser(args.userId);
  const pending = user.new_email?.trim() ? user.new_email : null;
  if (!user.email || !pending) {
    throw new ServiceError('not_found', 'No email change is pending.');
  }

  const rl = await checkRateLimit(`emailchange-resend:${args.userId}`, 3, 15 * 60_000, 'closed');
  if (!rl.allowed) {
    throw rateLimited('Too many resend requests. Try again in a few minutes.');
  }

  const sentAt = authServerTime(user.email_change_sent_at) !== null ? (user.email_change_sent_at as string) : null;
  const previous = await readOwnRecord(args.userId);
  if (!startedHereFor(previous, pending, sentAt)) {
    await noteNotStartedHere({ userId: args.userId, from: user.email, to: pending, sentAt, source: args.source });
    throw new ServiceError('conflict', RESEND_NOT_STARTED_HERE_MESSAGE);
  }

  // Refreshes the record (its time, so it matches the new request time). A
  // mint that fails puts the earlier record back; after a mint, the record
  // names this address again if GoTrue holds it (a request racing this).
  const mine = recordNow(pending, args.source);
  await writeOwnRecord(args.userId, mine);
  let links: MintedEmailChangeLinks;
  try {
    links = await mintEmailChangeLinks(user.email, pending, args.userId);
  } catch (e) {
    await putBackOwnRecord(args.userId, previous, mine);
    throw e;
  }
  await settleOwnRecord(args.userId, mine);
  await deliverEmailChangeLinks({ currentEmail: user.email, newEmail: pending, links, firstName: guard.firstName });
  await writeAudit('user.email.change_resent', args.userId, {
    from: user.email,
    to: pending,
    source: args.source,
  });
  return { pendingEmail: pending, sentAt: links.sentAt, expiresAt: isoPlus(links.sentAt, EMAIL_CHANGE_LINK_TTL_MS) };
}

/**
 * Abandons a pending change. GoTrue exposes no cancel, so this goes through
 * `cancel_pending_email_change(uuid)` (mig 0345) — service_role only, and it
 * can only clear pending state; it cannot set an email. A person's own
 * Cancel: a disabled or deleted account is refused first (loadProfileGuard).
 */
export async function cancelEmailChange(args: {
  userId: string;
  source: 'web' | 'mobile';
}): Promise<{ cancelled: boolean }> {
  await loadProfileGuard(args.userId);
  const done = await cancelPendingChange({ userId: args.userId, source: args.source });
  if (done === 'nothing_pending') throw new ServiceError('not_found', 'No email change is pending.');
  return done;
}

/**
 * The cancel itself, shared by a person's own Cancel (cancelEmailChange) and
 * the cancel after a new password (cancelEmailChangeAfterPasswordSet), which
 * runs whatever the account's status: clearing a pending change is always the
 * safe direction. Answers 'nothing_pending' when nothing is pending; any
 * other trouble throws.
 */
async function cancelPendingChange(args: {
  userId: string;
  source: 'web' | 'mobile';
  /** Set when a new password cancels the change; the audit row's reason. */
  reason?: PasswordSetReason;
}): Promise<{ cancelled: boolean } | 'nothing_pending'> {
  const user = await loadAuthUser(args.userId);
  const pending = user.new_email?.trim() ? user.new_email : null;
  if (!pending) return 'nothing_pending';

  // Cancel works for any pending change; the record only decides whether
  // this is the first time the app meets one it did not start. A record that
  // cannot be read is reported (readOwnRecord) and does not stop the cancel.
  let record: OwnRecord | null | undefined;
  try {
    record = await readOwnRecord(args.userId);
  } catch {
    record = undefined;
  }
  const sentAt = authServerTime(user.email_change_sent_at) !== null ? (user.email_change_sent_at as string) : null;
  const emptyTime = args.reason ? 'address' : 'not_ours';
  if (record !== undefined && !startedHereFor(record, pending, sentAt, emptyTime)) {
    await noteNotStartedHere({ userId: args.userId, from: user.email ?? null, to: pending, sentAt, source: args.source });
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc('cancel_pending_email_change', { p_user_id: args.userId });
  if (error) {
    throw new ServiceError('internal_error', error.message);
  }
  await removeOwnRecord(args.userId);
  await writeAudit('user.email.change_cancelled', args.userId, {
    from: user.email ?? null,
    to: pending,
    source: args.source,
    ...(args.reason ? { reason: args.reason } : {}),
  });
  return { cancelled: data === true };
}

/** Which password-setting path cancels a pending change: the cancel row's `reason`. */
export type PasswordSetReason = 'password_changed' | 'password_reset' | 'password_reset_forced';

/**
 * Docket S121 follow-up N2. A new password ends a pending email change. The
 * Auth server clears only the change's request time and tokens on a password
 * change ("may mean the user no longer trusts the actions performed by the
 * previous password") and keeps the pending address, so the Settings card
 * went on offering Resend for an address chosen by whoever knew the OLD
 * password. Called by every server path that sets a password on an existing
 * account (Change password, the reset's last step, the platform's forced
 * reset), AFTER the new password is set, for the account it was set for.
 * email-change-own-record.guard.test.ts checks that each function that sets
 * a password through the Auth client has a call to this later in its text;
 * it does not check every return path (the early returns are held
 * by the callers' unit tests). Each caller writes the answer into the row it
 * already writes (`email_change`).
 *
 * It is Cancel (cancelPendingChange, the step cancelEmailChange runs): the
 * Auth server's pending state cleared, the record removed, one
 * `user.email.change_cancelled` row with `reason` naming the path (and the
 * not-started row first, when the app did not start the change). Nothing
 * pending: nothing is done or written. Unlike a person's own Cancel it runs
 * for a disabled or deleted account too: those are where a change chosen
 * with the old password matters most (the forced reset), and clearing it is
 * always the safe direction.
 *
 * Never throws, and never undoes or blocks the password change: the caller
 * goes on whatever this answers. A cancel that fails is tried once more (a
 * second try finds nothing pending when the first one did clear it, so no
 * row is written twice); when that fails too, the record is removed anyway,
 * so the change is no longer the app's and Resend sends nothing for it (the
 * person can still Cancel it), and the failure is reported as an error,
 * without the account id or an address. Should that removal fail too, the
 * change still cannot be re-sent: its request time is empty (startedHereFor).
 *
 * Accepted race: a Resend or a request that passed its checks before the
 * password was set and mints after this cancel finished re-creates the change
 * with live links and a record. The window is the moment between its read
 * and its mint; its session had to be live at its own check, Resend is held
 * to 3 in 15 minutes, and completing still needs the approval link sent to
 * the current address. Closing it would need a lock or a "cancelled at"
 * marker on the record.
 */
export async function cancelEmailChangeAfterPasswordSet(args: {
  userId: string;
  reason: PasswordSetReason;
}): Promise<'cancelled' | 'none' | 'failed'> {
  let failure: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const now = await pendingAtAuthServer(args.userId);
      if (now === undefined) throw new Error('the account could not be read');
      if (now.pending === null) return 'none';
      const done = await cancelPendingChange({ userId: args.userId, source: 'web', reason: args.reason });
      // Gone between the read and the cancel: nothing is pending any more.
      // Only this answer means so; every thrown error (a not_found from a
      // read included) is a failure, tried again, then reported.
      return done === 'nothing_pending' ? 'none' : 'cancelled';
    } catch (e) {
      failure = e;
    }
  }
  try {
    await removeOwnRecord(args.userId);
    void reportError(new Error('a pending email change could not be cancelled after a password change'), {
      tag: 'email_change.cancel_after_password_failed',
      level: 'error',
      userIdHash: accountIdHash(args.userId),
      extra: {
        reason: args.reason,
        code: failure instanceof ServiceError ? failure.code : null,
      },
    });
  } catch {
    // Never throws: the password is already set, and the caller goes on.
  }
  return 'failed';
}

/**
 * IDEMPOTENT repair of the projection: if user_profiles.email differs from
 * the verified auth email, write the auth value (the 0345 pin permits exactly
 * this value) and audit it. Equal → no write, no audit row. Running it five
 * times leaves one result.
 */
export async function reconcileProfileEmail(
  userId: string,
): Promise<{ changed: boolean; email: string | null; previous: string | null }> {
  const user = await loadAuthUser(userId);
  const authEmail = user.email ?? null;
  if (!authEmail) return { changed: false, email: null, previous: null };

  const admin = createAdminClient();
  const { data: profile, error } = await admin
    .from('user_profiles')
    .select('email')
    .eq('id', userId)
    .maybeSingle();
  if (error || !profile) return { changed: false, email: authEmail, previous: null };

  const current = (profile.email as string | null) ?? null;
  if (current && current.toLowerCase() === authEmail.toLowerCase()) {
    return { changed: false, email: authEmail, previous: current };
  }

  const { error: updateError } = await admin
    .from('user_profiles')
    .update({ email: authEmail })
    .eq('id', userId);
  if (updateError) {
    void reportError(updateError, { tag: 'email_change.reconcile_failed', level: 'warning' });
    return { changed: false, email: authEmail, previous: current };
  }
  await writeAudit('user.email.changed', userId, {
    before: current,
    after: authEmail,
    source: 'reconcile',
  });
  return { changed: true, email: authEmail, previous: current };
}

/**
 * Runs once, from /auth/confirm, when the SECOND confirmation applied the
 * change. Repairs the projection (normally a no-op — the DB trigger already
 * did it) and tells the OLD address what happened. The old address is read
 * back from the audit row the trigger wrote, because by the time this runs
 * neither GoTrue nor the profile remembers it.
 */
export async function completeEmailChange(args: {
  userId: string;
}): Promise<{ email: string | null; notifiedPreviousEmail: string | null }> {
  const reconciled = await reconcileProfileEmail(args.userId);
  // The change is done: the app's record of it goes.
  await removeOwnRecord(args.userId);
  const email = reconciled.email;
  if (!email) return { email: null, notifiedPreviousEmail: null };

  const admin = createAdminClient();
  const { data: rows } = await admin
    .from('audit_logs')
    .select('metadata, created_at')
    .eq('user_id', args.userId)
    .eq('event', 'user.email.changed')
    .order('created_at', { ascending: false })
    .limit(1);
  const latest = rows?.[0] as { metadata: Record<string, unknown> | null; created_at: string } | undefined;
  const previous = (latest?.metadata?.before as string | undefined) ?? reconciled.previous ?? null;
  // Only a change that just happened earns a notice; a stale row (e.g. an
  // old change surfaced by a later reconcile) must not re-alarm anyone.
  const fresh = latest ? Date.now() - new Date(latest.created_at).getTime() < 10 * 60_000 : false;
  if (!previous || !fresh || previous.toLowerCase() === email.toLowerCase()) {
    return { email, notifiedPreviousEmail: null };
  }

  const { data: profile } = await admin
    .from('user_profiles')
    .select('full_name')
    .eq('id', args.userId)
    .maybeSingle();
  const fullName = (profile?.full_name as string | null)?.trim() ?? '';
  const notice = renderEmailChangedNoticeEmail({
    oldEmail: previous,
    newEmail: email,
    changedAt:
      new Date().toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
      ' UTC',
    firstName: fullName ? fullName.split(/\s+/)[0]! : null,
    appUrl: env.NEXT_PUBLIC_APP_URL,
  });
  const sent = await sendEmail({
    to: previous,
    subject: notice.subject,
    html: notice.html,
    text: notice.text,
    from: notice.from,
  });
  return { email, notifiedPreviousEmail: sent.ok ? previous : null };
}
