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

import { exchangeCode } from '@/server/connectors/quickbooks/oauth';

import type { ConnectErrorCode } from '@/lib/integrations/connect-notices';

import type { Permission, Role } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SETTINGS_PATH = '/dashboard/settings/integrations';

/**
 * QuickBooks Online OAuth callback. Runs under the user session.
 *
 * Lifecycle:
 *  1. The returned `state` must be one this signed-in person started, in this
 *     signed-in session, less than 30 minutes ago: its shape and age are read
 *     first, then the pending org_connections row that holds this person's
 *     digest of it is looked up under RLS (server/connectors/oauth-state.ts).
 *     Another member, the same person in another session, an old state and a
 *     state of the old format all refuse with `invalid_state` or
 *     `expired_state`, before anything is exchanged or written.
 *  2. Enforce the integrations module is enabled, the session meets the
 *     organization's authenticator policy (cookieSessionMfaState), and the
 *     user holds `integrations:manage` for that org (their effective set,
 *     overrides applied).
 *  3. USE THE STATE UP (service-role compare-and-set), then exchange the auth
 *     `code` for tokens (capturing `realmId`).
 *  4. Write the token blob to Supabase Vault via the SERVICE-ROLE admin client
 *     (connector_secret_* are revoked from `authenticated`).
 *  5. Flip the claimed connection to `active`, stamp `external_account_id=realmId`
 *     + `secret_id` (service role; only a row still pending with no state).
 *  6. Audit `integration.connected` and 302 back to the settings page. Every
 *     redirect names the provider; the page says what happened
 *     (lib/integrations/connect-notices.ts).
 *
 * SECRET INVARIANT: tokens are written to Vault with the admin client only.
 * They never appear in the redirect URL, logs, or any client-readable column —
 * org_connections stores only the `secret_id` Vault handle.
 *
 * PRODUCT INVARIANT: one-way export only. This handler obtains the tokens that
 * let the connector PUSH to QBO; nothing here reads QBO data into StockPilot.
 */
export async function GET(req: Request) {
  const appUrl = env.NEXT_PUBLIC_APP_URL;

  const redirectWithError = (code: ConnectErrorCode) => {
    const url = new URL(SETTINGS_PATH, appUrl);
    url.searchParams.set('error', code);
    url.searchParams.set('provider', 'quickbooks');
    return NextResponse.redirect(url, { status: 302 });
  };

  // The user must be signed in to complete a connect they themselves started.
  // NOTE: /api/* routes are NOT covered by the proxy that sets (and strips)
  // x-stockpilot-user-id, so getServerSession() — which trusts that header — is
  // both spoofable AND empty here. Validate the cookie session directly with
  // auth.getUser(), the same way every other /api route does.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.redirect(new URL('/signin', appUrl), { status: 302 });
  }

  // THE AUTHENTICATOR CODE (docket S43a). withApiContext refuses a session that
  // still owes its code, and this route does not use it, so it asks the same
  // question here: an enrolled member signed in with the password alone gets
  // this route's existing `forbidden`, before anything is read or exchanged.
  if (await cookieSessionOwesStepUp(supabase, user)) {
    return redirectWithError('forbidden');
  }

  // ACCOUNT STATUS (0308). This route builds its own principal above, so it is
  // covered by NONE of the three enforcement chokepoints — not
  // loadSessionAndContext (this is not an RSC page or Server Action), not
  // withApiContext (this handler does not use it), and not resolvePortalContext.
  // Without this call a disabled user holding a still-valid cookie could replay
  // the consent redirect against a pending row they started BEFORE being
  // disabled, and the rest of this handler would write Vault secrets, flip the
  // connection to active, and file an audit row in their name.
  //
  // The two outcomes are kept apart deliberately, using the same
  // disabled-vs-unreadable distinction the chokepoints use:
  //   - disabled   -> `forbidden`, this route's existing refusal. The user is
  //                   sent to the settings page, where loadSessionAndContext
  //                   then routes them to the disabled screen. No new failure
  //                   page is invented here.
  //   - unreadable -> `internal_error`, a TRANSIENT failure. A status read that
  //                   errored has authorized nothing, so it must refuse; but it
  //                   must not claim the account is disabled, because that copy
  //                   tells people to contact an administrator who would have
  //                   nothing to act on.
  const accountStatus = await loadAccountStatus(supabase, user.id);
  if (accountStatus === 'unreadable') return redirectWithError('internal_error');
  if (accountStatus === 'disabled') {
    noteDisabledAccountBlocked('request', {
      userId: user.id,
      path: '/api/integrations/quickbooks/callback',
    });
    return redirectWithError('forbidden');
  }

  const params = new URL(req.url).searchParams;

  // Intuit appends ?error=access_denied when the user declines the consent.
  if (params.get('error')) {
    return redirectWithError('access_denied');
  }

  const code = params.get('code');
  const state = params.get('state');
  const realmId = params.get('realmId');
  if (!code || !state || !realmId) {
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
      noteStateRefused('quickbooks', age);
      return redirectWithError(age === 'expired' ? 'expired_state' : 'invalid_state');
    }
    const binding = await currentSessionBinding(supabase, user.id);
    if (!binding) {
      noteStateRefused('quickbooks', 'no_session');
      return redirectWithError('invalid_state');
    }
    const stateDigest = oauthStateDigest({
      provider: 'quickbooks',
      userId: user.id,
      sessionId: binding.sessionId,
      state,
    });
    const found = await findStartedConnection(supabase, {
      provider: 'quickbooks',
      digest: stateDigest,
    });
    if (found.kind === 'error') {
      void reportError(found.error, { tag: 'qbo.callback.lookup' });
      return redirectWithError('internal_error');
    }
    if (found.kind === 'none') {
      noteStateRefused('quickbooks', 'no_match');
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
      void reportError(e, { tag: 'qbo.callback.module_state', level: 'warning', organizationId });
      return redirectWithError('internal_error');
    }
    if (!mayUse) {
      return redirectWithError('module_disabled');
    }

    // 2b. The user must hold integrations:manage in this org: their EFFECTIVE
    //     set, the organization's overrides applied, as beginConnect checks it
    //     (docket S19). Never the role's static defaults: org_connections' write
    //     rule asks only for the admin role, so an admin whose integrations:manage
    //     was revoked can write a pending row and its state themselves, and a
    //     static check here let them finish the connect.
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
      // The overrides could not be read (the loader logs and reports it). That
      // authorizes nothing, and it is no revoke either: the transient code, as
      // for an unreadable account status.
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
      provider: 'quickbooks',
      digest: stateDigest,
    });
    if (claim.kind === 'error') {
      void reportError(claim.error, { tag: 'qbo.callback.claim' });
      return redirectWithError('internal_error');
    }
    if (claim.kind === 'not_claimed') {
      noteStateRefused('quickbooks', 'used');
      return redirectWithError('invalid_state');
    }

    // 3. Exchange the auth code for tokens + realmId.
    const tokens = await exchangeCode(code, realmId);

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
      externalAccountId: tokens.realmId ?? null,
      secretId,
      now,
    });
    if (activated.kind === 'error') {
      void reportError(activated.error, { tag: 'qbo.callback.activate' });
      return redirectWithError('internal_error');
    }
    if (activated.kind === 'not_activated') {
      noteActivationRefused('quickbooks');
      return redirectWithError('connect_failed');
    }

    // 6. Audit. Pass an explicit minimal ServiceContext so audit() doesn't fall
    //    back to withContext() (which throws NEXT_REDIRECT in an API route).
    void audit(
      {
        event: 'integration.connected',
        entityType: 'org_connection',
        entityId: connectionId,
        extra: { provider: 'quickbooks' },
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
    done.searchParams.set('connected', 'quickbooks');
    return NextResponse.redirect(done, { status: 302 });
  } catch (err) {
    // Never leak token material — log via the reporter (which scrubs) and send
    // the user back with a generic error code.
    void reportError(err, { tag: 'qbo.callback' });
    return redirectWithError('connect_failed');
  }
}
