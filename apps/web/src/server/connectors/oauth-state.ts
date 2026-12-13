import 'server-only';

import { randomBytes } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { readVerifiedSessionClaimsOf } from '@/lib/auth/verified-claims';
import { reportError } from '@/lib/error-reporter';
import { sha256Hex } from '@/lib/token-hash';

/**
 * The connect state of an accounting sign-in (QuickBooks, Sage Intacct): one
 * module for every read and write of `org_connections.oauth_state` outside
 * beginConnect's upsert, used by beginConnect and by both callbacks.
 *
 * THE RULE. Starting a connection ties the connect state to the person who
 * started it and to the signed-in session they started it in. The state
 * expires 30 minutes after it was made and is used once. The callback finishes
 * it only for that person.
 *
 * WHAT THE ROW HOLDS. Only a digest: the raw state is never stored and
 * exists in the starter's authorize URL alone. The digest is
 * `v1:<issued-at ms>:<sha256 hex>` over the provider, the starter, their
 * session and the raw state. The random 256-bit part cannot be recovered from
 * the digest, and a callback is only ever formed from the raw state.
 *
 * WHAT THE SAFETY RESTS ON. Not on the session id being secret: it is treated
 * as a label. It rests on three things:
 *  1. the raw state is random and is sent nowhere but the starter's own
 *     authorize URL;
 *  2. a connection row is written only by someone who holds Manage
 *     integrations (migration 0545);
 *  3. the callback accepts a state only for the signed-in person whose id and
 *     session are in the digest, before it exchanges anything, and uses it
 *     once (a compare-and-set on the row).
 * The session binding keeps a copied authorize URL from finishing in another
 * browser.
 *
 * WHICH ROLE WRITES WHAT (0545).
 *  - beginConnect upserts the pending row as the signed-in key holder (the
 *    user client; the org_connections insert and update rules ask for
 *    Manage integrations).
 *  - findStartedConnection reads as the signed-in member (the member read
 *    rule); it changes nothing.
 *  - claimPendingConnection and activateClaimedConnection write as the
 *    SERVICE ROLE (the identity trigger of 0545 lets it through).
 *
 * Never log the state, the digest, a code, a user id or an email: the one
 * report this module makes carries a provider and a reason word.
 */

export type OAuthProvider = 'quickbooks' | 'sage_intacct';

export function isOAuthProvider(provider: string): provider is OAuthProvider {
  return provider === 'quickbooks' || provider === 'sage_intacct';
}

/** A state is refused this long after it was made. */
export const OAUTH_STATE_MAX_AGE_MS = 30 * 60 * 1000;
/** A state dated further than this into the future is refused (clock skew allowance). */
export const OAUTH_STATE_MAX_FUTURE_MS = 5 * 60 * 1000;

const STATE_SHAPE = /^(\d{13})\.[0-9a-f]{64}$/;
const DIGEST_VERSION = 'v1';

/** `<issued-at ms, 13 digits>.<64 hex from 32 random bytes>`. */
export function mintOAuthState(now: Date): string {
  return `${String(now.getTime()).padStart(13, '0')}.${randomBytes(32).toString('hex')}`;
}

export type OAuthStateAge = 'fresh' | 'expired' | 'malformed';

/** What the state says about its own age; reads no input but the clock. */
export function oauthStateAge(state: string, now: Date): OAuthStateAge {
  const match = STATE_SHAPE.exec(state);
  if (!match) return 'malformed';
  const issuedAt = Number(match[1]);
  const age = now.getTime() - issuedAt;
  if (age > OAUTH_STATE_MAX_AGE_MS) return 'expired';
  if (age < -OAUTH_STATE_MAX_FUTURE_MS) return 'expired';
  return 'fresh';
}

/**
 * The only form of the state a row stores. No part contains a colon: provider
 * ids are fixed words, the ids are UUIDs, the rest is digits, a dot and hex.
 * Unsalted is right for a 256-bit random input (lib/token-hash.ts). Compared
 * inside Postgres, as share-token digests are.
 */
export function oauthStateDigest(input: {
  provider: OAuthProvider;
  userId: string;
  sessionId: string;
  state: string;
}): string {
  const issuedAt = STATE_SHAPE.exec(input.state)?.[1] ?? '';
  const digest = sha256Hex(
    [DIGEST_VERSION, input.provider, input.userId, input.sessionId, input.state].join(':'),
  );
  return `${DIGEST_VERSION}:${issuedAt}:${digest}`;
}

/**
 * The verified session this request runs in, for the person this request has
 * already validated: their id and session id. Null when the session cannot be
 * verified, belongs to another account, or has no session id.
 */
export async function currentSessionBinding(
  supabase: Pick<SupabaseClient, 'auth'>,
  userId: string,
): Promise<{ sessionId: string } | null> {
  const claims = await readVerifiedSessionClaimsOf(supabase, userId);
  if (!claims || claims.userId !== userId) return null;
  if (typeof claims.sessionId !== 'string' || claims.sessionId.length === 0) return null;
  return { sessionId: claims.sessionId };
}

type Reader = {
  from: (table: 'org_connections') => {
    select: (columns: string) => any;
  };
};
type Writer = {
  from: (table: 'org_connections') => {
    update: (values: Record<string, unknown>) => any;
  };
};

export type FoundConnection =
  | { kind: 'found'; connectionId: string; organizationId: string }
  | { kind: 'none' }
  | { kind: 'error'; error: unknown };

/** The pending row this digest belongs to, read as the signed-in member. */
export async function findStartedConnection(
  supabase: Reader,
  input: { provider: OAuthProvider; digest: string },
): Promise<FoundConnection> {
  const { data, error } = await supabase
    .from('org_connections')
    .select('id, organization_id')
    .eq('provider_id', input.provider)
    .eq('status', 'pending')
    .eq('oauth_state', input.digest)
    .maybeSingle();
  if (error) return { kind: 'error', error };
  if (!data) return { kind: 'none' };
  const row = data as { id: string; organization_id: string };
  return { kind: 'found', connectionId: row.id, organizationId: row.organization_id };
}

export type ClaimResult = { kind: 'claimed' } | { kind: 'not_claimed' } | { kind: 'error'; error: unknown };

/**
 * Uses the state up: clears it where it still is this digest on this pending
 * row. Run (service role) BEFORE the code is exchanged, so a second callback
 * with the same state finds nothing to claim. No row coming back is a refusal.
 */
export async function claimPendingConnection(
  admin: Writer,
  input: { connectionId: string; provider: OAuthProvider; digest: string },
): Promise<ClaimResult> {
  const { data, error } = await admin
    .from('org_connections')
    .update({ oauth_state: null })
    .eq('id', input.connectionId)
    .eq('provider_id', input.provider)
    .eq('status', 'pending')
    .eq('oauth_state', input.digest)
    .select('id')
    .maybeSingle();
  if (error) return { kind: 'error', error };
  return data ? { kind: 'claimed' } : { kind: 'not_claimed' };
}

export type ActivateResult =
  | { kind: 'activated' }
  | { kind: 'not_activated' }
  | { kind: 'error'; error: unknown };

/**
 * Turns the claimed row on (service role): only a row that is still pending
 * with its state cleared, so a Disconnect or a newer Connect in between wins.
 */
export async function activateClaimedConnection(
  admin: Writer,
  input: {
    connectionId: string;
    externalAccountId: string | null;
    secretId: string;
    now: Date;
  },
): Promise<ActivateResult> {
  const { data, error } = await admin
    .from('org_connections')
    .update({
      status: 'active',
      external_account_id: input.externalAccountId,
      secret_id: input.secretId,
      last_connected_at: input.now.toISOString(),
      last_error: null,
    })
    .eq('id', input.connectionId)
    .eq('status', 'pending')
    .is('oauth_state', null)
    .select('id')
    .maybeSingle();
  if (error) return { kind: 'error', error };
  return data ? { kind: 'activated' } : { kind: 'not_activated' };
}

export type StateRefusedReason = 'malformed' | 'expired' | 'no_session' | 'no_match' | 'used';

/** A refusal is a warning with a provider and a reason word, nothing else. */
export function noteStateRefused(provider: OAuthProvider, reason: StateRefusedReason): void {
  void reportError(new Error('Accounting connect state refused'), {
    tag: 'oauth.callback.state_refused',
    level: 'warning',
    extra: { provider, reason },
  });
}

/** An activation that changed no row: provider only. */
export function noteActivationRefused(provider: OAuthProvider): void {
  void reportError(new Error('Accounting connect activation refused'), {
    tag: 'oauth.callback.activate_refused',
    level: 'warning',
    extra: { provider },
  });
}
