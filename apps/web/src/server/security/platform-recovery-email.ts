import 'server-only';

import { accountIdHash } from '@/lib/auth/passkey-bridge';
import { renderPlatformAccessRecoveredEmail } from '@/lib/email/es/families/security';
import { sendEmail } from '@/lib/email/resend';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';

/**
 * "A StockPilot administrator cleared the authenticators on your account":
 * the one email of a platform recovery of an account's access
 * (server/services/platform/account-recovery.ts). `to` is the account's own
 * sign-in address as Auth has it, never an address from the request.
 *
 * Unlike the recovery-code email it is sent and awaited, not deferred: the
 * administrator is told whether it went, and the record of the recovery says
 * so. It NEVER throws and never undoes the recovery: a render that throws or
 * a send that fails answers false and is reported (with a hash of the account
 * id, never the address).
 */
export async function sendPlatformAccessRecoveredEmail(
  to: string,
  userId: string,
  facts: { signedOutEverywhere: boolean },
): Promise<boolean> {
  const clearedAt = `${new Date().toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC`;
  try {
    const message = renderPlatformAccessRecoveredEmail({
      email: to,
      clearedAt,
      signedOutEverywhere: facts.signedOutEverywhere,
      appUrl: env.NEXT_PUBLIC_APP_URL,
    });
    const sent = await sendEmail({
      to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      from: message.from,
    });
    if (!sent.ok) {
      await reportError(new Error('Platform recovery email not sent'), {
        tag: 'platform.account-recovery.email_failed',
        level: 'warning',
        userIdHash: accountIdHash(userId),
      });
    }
    return sent.ok;
  } catch {
    await reportError(new Error('Platform recovery email not sent'), {
      tag: 'platform.account-recovery.email_failed',
      level: 'warning',
      userIdHash: accountIdHash(userId),
      extra: { stage: 'render_or_send' },
    });
    return false;
  }
}
