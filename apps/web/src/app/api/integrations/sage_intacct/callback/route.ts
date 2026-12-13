import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { loadAccountStatus, noteDisabledAccountBlocked } from '@/lib/auth/account-status';
import { cookieSessionMfaState, cookieSessionOwesStepUp } from '@/lib/auth/api-context';
import { loadEffectivePermissions } from '@/lib/auth/effective-permissions';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { orgMayUseModule } from '@/lib/modules/org-may-use-module';
import { audit } from '@/server/services/audit';
import {
  activateClaimedConnection,
  claimPendingConnection,
  currentSessionBinding,
  findStartedConnection,
  noteActivationRefused,
  noteStateRefused,
  oauthStateAge,
  oauthStateDigest,
} from '@/server/connectors/oauth-state';
import { putConnectionSecret } from '@/server/connectors/secret-store';

import { exchangeCode } from '@/server/connectors/sage-intacct/oauth';

import type { ConnectErrorCode } from '@/lib/integrations/connect-notices';

import type { Permission, Role } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SETTINGS_PATH = '/dashboard/settings/integrations';

/**
 * Sage Intacct OAuth callback. Mirrors the QuickBooks callback's lifecycle
 * one-for-one (state verified for this person and session, under RLS, within 30
 * minutes → module, authenticator policy and permission gates → state used up
 * → code exchange → Vault write via service role → activate → audit → 302). The only
 * provider differences: Intacct has no `realmId` query param (the company
 * context rides the token; `external_account_id` stores the company id when
 * the token response carries one), and consent denial arrives as a standard
 * OAuth `error` param.
 *
 * SECRET INVARIANT: tokens are written to Vault with the admin client only —
 * never in the redirect URL, logs, or any client-readable column.
 */
export async function GET(req: Request) {
  const appUrl = env.NEXT_PUBLIC_APP_URL;

  const redirectWithError = (code: ConnectErrorCode) => {
    const url = new URL(SETTINGS_PATH, appUrl);
    url.searchParams.set('error', code);
    url.searchParams.set('provider', 'sage_intacct');
    return NextResponse.redirect(url, { status: 302 });
  };

  // /api/* routes are NOT covered by the proxy that sets (and strips)
  // x-stockpilot-user-id, so getServerSession() — which trusts that header — is
  // both spoofable AND empty here. Validate the cookie session directly.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.redirect(new URL('/signin', appUrl), { status: 302 });
  }

  // THE AUTHENTICATOR CODE (docket S43a), as in the QuickBooks callback: a
  // session that still owes its code gets `forbidden` before anything is read
  // or exchanged.
  if (await cookieSessionOwesStepUp(supabase, user)) {
    return redirectWithError('forbidden');
  }

  // ACCOUNT STATUS (0308) — identical posture to the QuickBooks callback, and
  // for the identical reason: this handler resolves its own principal, so none
  // of the three enforcement chokepoints ever see this request. `disabled`
  // refuses with this route's existing `forbidden`; an UNREADABLE status refuses
  // with `internal_error`, because a failed read has authorized nothing but also
  // must not tell an active user their account was disabled.
  const accountStatus = await loadAccountStatus(supabase, user.id);
  if (accountStatus === 'unreadable') return redirectWithError('internal_error');
  if (accountStatus === 'disabled') {
    noteDisabledAccountBlocked('request', {
      userId: user.id,
      path: '/api/integrations/sage_intacct/callback',
    });
    return redirectWithError('forbidden');
  }

  const params = new URL(req.url).searchParams;

  if (params.get('error')) {
    return redirectWithError('access_denied');
  }

  const code = params.get('code');
  const state = params.get('state');
  if (!code || !state) {
    return redirectWithError('invalid_request');
  }

  try {
    // 1. The state: shape and age first (no input, no output), then the
    //    signed-in session, then the pending row that holds THIS person's
    //    digest of it. The row stores only a digest bound to whoever started
    //    the connect and their session, so another member, the same person in
    //    another browser, a state older than 30 minutes and a state of the old
    //    format all find nothing (server/connectors/oauth-state.ts).
    const now = new Date();
    const age = oauthStateAge(state, now);
    if (age !== 'fresh') {
      noteStateRefused('sage_intacct', age);
      return redirectWithError(age === 'expired' ? 'expired_state' : 'invalid_state');
    }
    const binding = await currentSessionBinding(supabase, user.id);
    if (!binding) {
      noteStateRefused('sage_intacct', 'no_session');
      return redirectWithError('invalid_state');
    }
    const stateDigest = oauthStateDigest({
      provider: 'sage_intacct',
      userId: user.id,
      sessionId: binding.sessionId,
      state,
    });
    const found = await findStartedConnection(supabase, {
      provider: 'sage_intacct',
      digest: stateDigest,
    });
    if (found.kind === 'error') {
      void reportError(found.error, { tag: 'intacct.callback.lookup' });
      return redirectWithError('internal_error');
    }
    if (found.kind === 'none') {
      noteStateRefused('sage_intacct', 'no_match');
      return redirectWithError('invalid_state');
    }

    const connectionId = found.connectionId;
    const organizationId = found.organizationId;

    // 2a. The organization must have the integrations module: an enabled row, or
    // the all-modules comp. Connecting is something an admin chose to do, so it
    // is an ACCESS question and follows the one rule (lib/modules/effective-modules).
    // beginConnect already does; with the rows-only check that stood here, a
    // comped organization could START a connection and never finish it. What
    // the connection then EXPORTS is a different question: the drainer still
    // requires the explicit enabled row, which is the export off switch.
    //
    // A state the reads could not decide is not "off" (orgMayUseModule throws
    // ModulesUnavailableError): the transient code, as for an unreadable
    // account status, never module_disabled. Nothing is exchanged or stored.
    let mayUse: boolean;
    try {
      mayUse = await orgMayUseModule(supabase, organizationId, 'integrations');
    } catch (e) {
      if (!(e instanceof ModulesUnavailableError)) throw e;
      void reportError(e, { tag: 'intacct.callback.module_state', level: 'warning', organizationId });
      return redirectWithError('internal_error');
    }
    if (!mayUse) {
      return redirectWithError('module_disabled');
    }

    // 2b. The user must hold integrations:manage in this org: their EFFECTIVE
    //     set, as the QuickBooks callback and beginConnect check it (docket
    //     S19). Never the role's static defaults: an admin whose
    //     integrations:manage was revoked can write a pending row and its state
    //     themselves (org_connections' write rule asks only for the admin role).
    const { data: member } = await supabase
      .from('organization_members')
      .select('role')
      .eq('organization_id', organizationId)
      .eq('user_id', user.id)
      .not('accepted_at', 'is', null)
      .maybeSingle();
    const role = (member as { role: Role } | null)?.role;
    if (!role) return redirectWithError('forbidden');

    // The organization's authenticator policy, the answer pages and the API
    // give (cookieSessionMfaState): when the policy requires an authenticator
    // of this member and the session has not met it (no verified factor, or
    // not at aal2), this route's `forbidden`, before the code is exchanged or
    // anything is written. Asked before the permission, as assertPermission
    // asks it. The same three values go into the context handed to audit()
    // below.
    const mfa = await cookieSessionMfaState(supabase, user, organizationId, role);
    if (mfa.mfaRequired && !mfa.mfaSatisfied) return redirectWithError('forbidden');
    let permissions: Set<Permission>;
    try {
      permissions = await loadEffectivePermissions(supabase, organizationId, user.id, role);
    } catch {
      // Unreadable overrides: nothing authorized, and no revoke either. The
      // loader logs and reports it.
      return redirectWithError('internal_error');
    }
    if (!permissions.has('integrations:manage')) return redirectWithError('forbidden');

    // 2c. USE THE STATE UP, before anything is exchanged: a service-role
    //     compare-and-set that clears the digest where it is still this one on
    //     this pending row. A second callback with the same state finds nothing
    //     to claim and exchanges nothing. A failed exchange below leaves the row
    //     pending with no usable state: the next Connect replaces it.
    const admin = createAdminClient();
    const claim = await claimPendingConnection(admin as never, {
      connectionId,
      provider: 'sage_intacct',
      digest: stateDigest,
    });
    if (claim.kind === 'error') {
      void reportError(claim.error, { tag: 'intacct.callback.claim' });
      return redirectWithError('internal_error');
    }
    if (claim.kind === 'not_claimed') {
      noteStateRefused('sage_intacct', 'used');
      return redirectWithError('invalid_state');
    }

    // 3. Exchange the auth code for tokens (+ company id when present).
    const tokens = await exchangeCode(code);

    // 4. Persist the token blob to Vault via the SERVICE-ROLE admin client. The
    //    user client (authenticated role) is NOT granted the secret RPCs. The
    //    secret name keys on the connection UUID (unique per org+provider).
    const secretId = await putConnectionSecret(admin as never, `connector:${connectionId}`, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    });

    // 5. Activate the claimed row (service role): still pending, state already
    //    cleared. A Disconnect or a newer Connect since the claim wins, and the
    //    connect is reported as not finished. The token itself stays in Vault;
    //    only the secret_id handle is stored.
    const activated = await activateClaimedConnection(admin as never, {
      connectionId,
      externalAccountId: tokens.companyId ?? null,
      secretId,
      now,
    });
    if (activated.kind === 'error') {
      void reportError(activated.error, { tag: 'intacct.callback.activate' });
      return redirectWithError('internal_error');
    }
    if (activated.kind === 'not_activated') {
      noteActivationRefused('sage_intacct');
      return redirectWithError('connect_failed');
    }

    // 6. Audit with an explicit minimal ServiceContext (no withContext() in an
    //    API route — it throws NEXT_REDIRECT).
    void audit(
      {
        event: 'integration.connected',
        entityType: 'org_connection',
        entityId: connectionId,
        extra: { provider: 'sage_intacct' },
      },
      {
        organizationId,
        userId: user.id,
        role,
        supabase,
        mfaRequired: mfa.mfaRequired,
        mfaSatisfied: mfa.mfaSatisfied,
        mfaEnrolled: mfa.mfaEnrolled,
        enabledModules: new Set(['integrations']),
      },
    );

    const done = new URL(SETTINGS_PATH, appUrl);
    done.searchParams.set('connected', 'sage_intacct');
    return NextResponse.redirect(done, { status: 302 });
  } catch (err) {
    void reportError(err, { tag: 'intacct.callback' });
    return redirectWithError('connect_failed');
  }
}
