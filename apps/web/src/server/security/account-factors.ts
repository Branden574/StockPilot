import 'server-only';

import { carriesBridgeName } from '@/lib/auth/passkey-bridge-name';
import type { createAdminClient } from '@/lib/supabase/admin';

/**
 * The one removal of an account's authenticators at Auth. A used recovery
 * code (server/actions/mfa-recovery.ts) and a platform administrator's
 * recovery of an account (server/actions/platform/account-recovery.ts) both
 * call it, so there is one rule for what is removed, what counts as a sign-in
 * method and what is reported as left. Server code only: it is not a Server
 * Action, so no client can call it.
 */

/** A factor as Auth's admin API lists it (only what the removal reads). */
export type ListedAdminFactor = {
  id: string;
  factor_type: string;
  status?: string;
  friendly_name?: string | null;
};

/** What the factor removal did at Auth: the true count, and what is left there. */
export type FactorRemoval = {
  /** The factors listed (none when the list could not be read). */
  factors: ListedAdminFactor[];
  /** TOTP factors deleted, the passkey's hidden one and any never set up included (the audit row's count). */
  unenrolled: number;
  /**
   * Of those, the sign-in methods: every one but a factor never set up
   * (unverified). A factor whose status is not given counts (closed).
   */
  methodsRemoved: number;
  /**
   * Of the sign-in methods, the authenticator apps: not the passkey's own
   * factor (no reserved name), and never a factor never set up, so the words
   * after the press agree with the email (the release review of stage 5,
   * finding 2).
   */
  appsRemoved: number;
  /** Deletes that failed (any factor). */
  failed: number;
  /** The list could not be read: no delete was tried. */
  unchecked: boolean;
  /** A verified authenticator app could not be deleted. */
  appLeft: boolean;
  /** A verified factor carrying the bridge's reserved name could not be deleted. */
  passkeyFactorLeft: boolean;
};

/**
 * Removes every TOTP factor of the account with the service role, reading
 * the list's error and each delete's error (the review of stage 5, finding
 * 1). A list that cannot be read (an error, or a throw) is `unchecked`: no
 * factor is deleted and none is called removed. A verified factor whose
 * delete failed (an error, or a throw) is left: the passkey's own when it
 * carries the bridge's reserved name, else an authenticator app. A factor
 * never set up (`unverified`) is no sign-in method, so its failed delete
 * leaves nothing. What the member is told is decided with the passkey
 * records' own outcome (methodsLeftOf). Never throws for a failed Auth call:
 * the code is already spent.
 */
export async function removeFactors(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
): Promise<FactorRemoval> {
  let factors: ListedAdminFactor[];
  try {
    const listed = await admin.auth.admin.mfa.listFactors({ userId });
    if (listed.error || !listed.data) throw new Error('list');
    factors = (listed.data.factors ?? []) as ListedAdminFactor[];
  } catch {
    return {
      factors: [],
      unenrolled: 0,
      appsRemoved: 0,
      methodsRemoved: 0,
      failed: 0,
      unchecked: true,
      appLeft: false,
      passkeyFactorLeft: false,
    };
  }
  let unenrolled = 0;
  let appsRemoved = 0;
  let methodsRemoved = 0;
  let failed = 0;
  let appLeft = false;
  let passkeyFactorLeft = false;
  for (const f of factors) {
    // We only deliberately enroll TOTP today; play it safe and only
    // remove totp factors so we don't surprise SSO/SAML setups later.
    if (f.factor_type !== 'totp') continue;
    let deleted = false;
    try {
      const r = await admin.auth.admin.mfa.deleteFactor({ userId, id: f.id });
      deleted = !r.error;
    } catch {
      deleted = false;
    }
    if (deleted) {
      unenrolled += 1;
      // A factor never set up is removed, but it was no sign-in method.
      if (f.status === 'unverified') continue;
      methodsRemoved += 1;
      if (!carriesBridgeName(f)) appsRemoved += 1;
      continue;
    }
    failed += 1;
    if (f.status === 'unverified') continue;
    if (carriesBridgeName(f)) passkeyFactorLeft = true;
    else appLeft = true;
  }
  return {
    factors,
    unenrolled,
    appsRemoved,
    methodsRemoved,
    failed,
    unchecked: false,
    appLeft,
    passkeyFactorLeft,
  };
}
