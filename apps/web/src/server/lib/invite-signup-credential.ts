import 'server-only';

import { createHash } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  INVITE_SIGNUP_CODE_RE,
  INVITE_SIGNUP_CODE_TTL_S,
  checkInviteSignupCode,
  newInviteSignupCode,
  signInviteSignupChallenge,
} from '@/lib/auth/invite-signup-code';
import { renderInviteSignupCodeEmail } from '@/lib/email/es/families/security';
import { sendEmail } from '@/lib/email/resend';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';

/**
 * The code that confirms an invite sign-up: sent to the invited address, and
 * checked before the account is made (actions/team.ts). The pure signing and
 * checking are in lib/auth/invite-signup-code.ts; this supplies the key, the
 * limits and the email.
 *
 * LIMITS. All closed (a limiter that cannot answer refuses), each asked before
 * the work it guards: sending a code and checking a code, each five an hour
 * per invite and ten a day per invited address. The address in a key is a
 * SHA-256 of its lowercase form, never the address. A try is counted before
 * it is checked.
 *
 * The code is never logged, reported, put in an audit row or answered: it is
 * in the email body and nowhere else. Nothing here reports the address.
 */

export const INVITE_SIGNUP_CODE_PER_INVITE_LIMIT = 5;
export const INVITE_SIGNUP_CODE_PER_INVITE_WINDOW_MS = 60 * 60_000;
export const INVITE_SIGNUP_CODE_PER_ADDRESS_LIMIT = 10;
export const INVITE_SIGNUP_CODE_PER_ADDRESS_WINDOW_MS = 24 * 60 * 60_000;

function addressDigest(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

export function inviteSignupSendInviteKey(inviteId: string): string {
  return `invite-signup-send:invite:${inviteId}`;
}
export function inviteSignupSendAddressKey(email: string): string {
  return `invite-signup-send:address:${addressDigest(email)}`;
}
export function inviteSignupCheckInviteKey(inviteId: string): string {
  return `invite-signup-check:invite:${inviteId}`;
}
export function inviteSignupCheckAddressKey(email: string): string {
  return `invite-signup-check:address:${addressDigest(email)}`;
}

async function allow(key: string, limit: number, windowMs: number): Promise<boolean> {
  const rl = await checkRateLimit(key, limit, windowMs, 'closed');
  return rl.allowed;
}

/** Both limits of one kind: the invite's hour first, then the address's day. */
async function withinLimits(inviteKey: string, addressKey: string): Promise<boolean> {
  if (
    !(await allow(
      inviteKey,
      INVITE_SIGNUP_CODE_PER_INVITE_LIMIT,
      INVITE_SIGNUP_CODE_PER_INVITE_WINDOW_MS,
    ))
  ) {
    return false;
  }
  return allow(
    addressKey,
    INVITE_SIGNUP_CODE_PER_ADDRESS_LIMIT,
    INVITE_SIGNUP_CODE_PER_ADDRESS_WINDOW_MS,
  );
}

export type InviteCodeSendResult =
  | { ok: true; challenge: string; expiresAt: number }
  | {
      ok: false;
      /**
       *  - rate_limited: too many codes sent for the invite or its address (or the limiter
       *    could not answer);
       *  - send_failed: the code could not be signed, or the email did not go (the service
       *    refused it, or there is no email key).
       */
      kind: 'rate_limited' | 'send_failed';
    };

/**
 * Emails a new sign-up code to the invite's address and answers the challenge
 * that goes with it. The caller has already checked the invite is open and its
 * address may get an account. Never throws; the code never leaves this
 * function except in the email.
 */
export async function sendInviteSignupCode(args: {
  admin: Pick<SupabaseClient, 'from'>;
  invite: { id: string; organization_id: string };
  /** The invite's address, lowercase. */
  email: string;
  now?: Date;
}): Promise<InviteCodeSendResult> {
  const { admin, invite, email } = args;
  try {
    if (
      !(await withinLimits(inviteSignupSendInviteKey(invite.id), inviteSignupSendAddressKey(email)))
    ) {
      return { ok: false, kind: 'rate_limited' };
    }

    const code = newInviteSignupCode();
    const signed = signInviteSignupChallenge(env.SUPABASE_SERVICE_ROLE_KEY, {
      inviteId: invite.id,
      email,
      code,
      now: args.now ?? new Date(),
    });
    if (!signed) {
      void reportError(new Error('an invite sign-up code could not be signed'), {
        tag: 'invite.signup.code_unsigned',
        organizationId: invite.organization_id,
      });
      return { ok: false, kind: 'send_failed' };
    }

    const message = renderInviteSignupCodeEmail({
      email,
      code,
      workspaceName: await workspaceName(admin, invite.organization_id),
      codeExpiry: `${INVITE_SIGNUP_CODE_TTL_S / 60} minutes`,
      appUrl: env.NEXT_PUBLIC_APP_URL,
    });
    const sent = await sendEmail({
      to: email,
      subject: message.subject,
      html: message.html,
      text: message.text,
      from: message.from,
    });
    // An email the service did not accept, or a deployment with no email key
    // (sendEmail then sends nothing and answers ok with the id 'dryrun'):
    // reported, never with the code or the address, and answered send_failed
    // so the person is told no code is coming. The send was counted above.
    if (!sent.ok || sent.id === 'dryrun') {
      void reportError(
        new Error(
          sent.ok
            ? 'the invite sign-up code email was not sent: no email key'
            : 'the invite sign-up code email was not accepted',
        ),
        {
          tag: 'invite.signup.code_send_failed',
          level: 'warning',
          organizationId: invite.organization_id,
        },
      );
      return { ok: false, kind: 'send_failed' };
    }
    return { ok: true, challenge: signed.challenge, expiresAt: signed.expiresAt };
  } catch (e) {
    // Never the code, the challenge or the address: a fixed tag only.
    void reportError(e instanceof Error ? e : new Error(String(e)), {
      tag: 'invite.signup.code_send_failed',
      level: 'warning',
      organizationId: invite.organization_id,
    });
    return { ok: false, kind: 'send_failed' };
  }
}

/** The workspace's name for the email; a plain phrase when it cannot be read. */
async function workspaceName(
  admin: Pick<SupabaseClient, 'from'>,
  organizationId: string,
): Promise<string> {
  try {
    const { data, error } = await admin
      .from('organizations')
      .select('name')
      .eq('id', organizationId)
      .maybeSingle();
    const name = error ? '' : (((data as { name?: unknown } | null)?.name as string | null) ?? '');
    return name.trim() || 'a StockPilot workspace';
  } catch {
    return 'a StockPilot workspace';
  }
}

export type InviteCodeConfirmResult =
  | { ok: true }
  | {
      ok: false;
      /**
       *  - invalid: missing, wrong, another invite's or another address's, or not ours;
       *  - expired: the code this challenge was signed for, past its ten minutes;
       *  - rate_limited: too many checks for the invite or its address (or the limiter
       *    could not answer).
       */
      kind: 'invalid' | 'expired' | 'rate_limited';
    };

/**
 * Whether `code` with `challenge` confirms the sign-up of `email` for the
 * invite `inviteId`. A code or challenge of the wrong shape is refused before
 * anything is counted (nothing was guessed); every other try is counted
 * first. Never throws.
 */
export async function confirmInviteSignupCode(args: {
  inviteId: string;
  email: string;
  code: unknown;
  challenge: unknown;
  now?: Date;
}): Promise<InviteCodeConfirmResult> {
  try {
    const { code, challenge } = args;
    if (
      typeof code !== 'string' ||
      !INVITE_SIGNUP_CODE_RE.test(code) ||
      typeof challenge !== 'string' ||
      challenge.length === 0
    ) {
      return { ok: false, kind: 'invalid' };
    }
    if (
      !(await withinLimits(
        inviteSignupCheckInviteKey(args.inviteId),
        inviteSignupCheckAddressKey(args.email),
      ))
    ) {
      return { ok: false, kind: 'rate_limited' };
    }
    const verdict = checkInviteSignupCode(env.SUPABASE_SERVICE_ROLE_KEY, {
      challenge,
      code,
      inviteId: args.inviteId,
      email: args.email,
      now: args.now ?? new Date(),
    });
    return verdict === 'valid' ? { ok: true } : { ok: false, kind: verdict };
  } catch (e) {
    void reportError(e instanceof Error ? e : new Error(String(e)), {
      tag: 'invite.signup.code_check_failed',
      level: 'warning',
    });
    // Fail closed.
    return { ok: false, kind: 'invalid' };
  }
}
