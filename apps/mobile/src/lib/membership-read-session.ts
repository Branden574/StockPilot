import { decodeJwtPayload } from './mfa-level';
import { supabase } from './supabase';

/**
 * THE SESSION A MEMBERSHIP READ IS SENT UNDER (review of docket B170). The
 * membership read (use-workspace.ts loadOrgs) decides whether the account is
 * still in a workspace, and a "no" holds and then parks its queued work. So
 * its answer counts only when the read went out with the signed-in user's
 * OWN access token.
 *
 * Without this, a read made while auth-js had no session (the access token
 * expired and its refresh failed with an error auth-js retries: no
 * connection, a 502/503/504) went out with the project's public key in its
 * place (supabase-js sends that key when it finds no session). The public
 * role may read organization_members, under a rule that returns rows only
 * to a signed-in member, so the read answered 200 with no rows: an answer
 * that listed no workspace at all, for a member still in every one.
 *
 * Before the read: a session is stored for this user and its access token
 * still has MIN_TOKEN_LIFE_MS to live (readSessionForMembership). The read
 * is then sent with that token in its Authorization header, so it cannot
 * fall back to the public key. After the read: the same user is still
 * signed in, in the same session (signedInSessionId). Anything else is
 * "could not check", and changes nothing.
 */

/** How long the access token must still live for a membership read to be sent under it. */
export const MIN_TOKEN_LIFE_MS = 30_000;

export interface MembershipReadSession {
  /** The signed-in user's own access token: the read's Authorization. */
  accessToken: string;
  /** The token's session_id (null when it names none): the same session is one sign-in. */
  sessionId: string | null;
}

interface StoredSessionLike {
  access_token?: unknown;
  expires_at?: unknown;
  user?: { id?: unknown } | null;
}

/** The session auth-js holds now, or null (none, or a call that failed). */
async function currentSession(): Promise<StoredSessionLike | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return (data?.session as StoredSessionLike | null | undefined) ?? null;
  } catch {
    return null;
  }
}

function sessionIdOf(token: string): string | null {
  const sid = decodeJwtPayload(token)?.session_id;
  return typeof sid === 'string' && sid ? sid : null;
}

/**
 * Before the read: the session to send it under, or null when there is no
 * session for `userId`, or its access token has expired or is about to.
 */
export async function readSessionForMembership(
  userId: string,
  now: number = Date.now(),
): Promise<MembershipReadSession | null> {
  const session = await currentSession();
  if (!session || session.user?.id !== userId) return null;
  const token = session.access_token;
  if (typeof token !== 'string' || !token) return null;
  const expiresAt = session.expires_at;
  if (typeof expiresAt !== 'number' || expiresAt * 1000 - now < MIN_TOKEN_LIFE_MS) return null;
  return { accessToken: token, sessionId: sessionIdOf(token) };
}

/**
 * After the read: the session_id of the session still signed in for
 * `userId` (null when its token names none), or undefined when that user is
 * no longer signed in.
 */
export async function signedInSessionId(userId: string): Promise<string | null | undefined> {
  const session = await currentSession();
  if (!session || session.user?.id !== userId) return undefined;
  const token = session.access_token;
  return typeof token === 'string' && token ? sessionIdOf(token) : undefined;
}
