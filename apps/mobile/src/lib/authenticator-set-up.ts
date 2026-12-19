import {
  AUTHENTICATOR_SET_UP_ASKED,
  AUTHENTICATOR_SET_UP_EMPTY,
  AUTHENTICATOR_SET_UP_FAILED_PHONE,
  AUTHENTICATOR_SET_UP_HEADING,
  AUTHENTICATOR_SET_UP_LEAD,
  AUTHENTICATOR_SET_UP_NOT_ASKED,
  readAuthenticatorSetUpRows,
  type AuthenticatorSetUpState,
  type Role,
} from '@stockpilot/core';

/**
 * The Team screen's read-only Authenticator set-up list (migration 0628): the
 * members who have no verified authenticator, and whether the organization's
 * setting asks their role for one. The same list and words as the web's Team
 * page. Pure: the screen passes `supabase` in (never import ./supabase here).
 */

interface RpcClient {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * The list, read with the member's own client and the workspace's id. Null
 * and no call at all when `offered` is false (the person does not hold Invite
 * members, core canSeeAuthenticatorSetUp). A refusal, an error, a read that
 * threw and an answer that is not a list are each a failed read: the screen
 * says so in its section and keeps the rest.
 */
export async function loadAuthenticatorSetUp(
  client: RpcClient,
  orgId: string,
  offered: boolean,
): Promise<AuthenticatorSetUpState | null> {
  if (!offered) return null;
  try {
    const { data, error } = await client.rpc('members_without_authenticator', {
      p_organization_id: orgId,
    });
    if (error) return { kind: 'failed' };
    const rows = readAuthenticatorSetUpRows(data);
    return rows === null ? { kind: 'failed' } : { kind: 'ok', rows };
  } catch {
    return { kind: 'failed' };
  }
}

/** A member as the Team screen already shows them (its member list), by account id. */
export interface SetUpPerson {
  userId: string;
  name: string | null;
  email: string | null;
}

export type AuthenticatorSetUpView =
  | {
      kind: 'rows';
      heading: string;
      lead: string;
      rows: { key: string; name: string; email: string | null; role: Role; status: string }[];
    }
  | { kind: 'empty'; heading: string; text: string }
  | { kind: 'failed'; heading: string; text: string };

/** What the section draws, or null (nothing drawn) when the screen holds no state. */
export function authenticatorSetUpView(
  state: AuthenticatorSetUpState | null,
  people: readonly SetUpPerson[],
): AuthenticatorSetUpView | null {
  if (!state) return null;
  if (state.kind === 'failed') {
    return { kind: 'failed', heading: AUTHENTICATOR_SET_UP_HEADING, text: AUTHENTICATOR_SET_UP_FAILED_PHONE };
  }
  if (state.rows.length === 0) {
    return { kind: 'empty', heading: AUTHENTICATOR_SET_UP_HEADING, text: AUTHENTICATOR_SET_UP_EMPTY };
  }
  const byUser = new Map(people.map((p) => [p.userId, p]));
  return {
    kind: 'rows',
    heading: AUTHENTICATOR_SET_UP_HEADING,
    lead: AUTHENTICATOR_SET_UP_LEAD,
    rows: state.rows.map((row) => {
      const person = byUser.get(row.userId);
      return {
        key: row.memberId,
        name: person ? (person.name ?? person.email ?? '—') : '—',
        email: person?.email ?? null,
        role: row.role,
        status: row.asked ? AUTHENTICATOR_SET_UP_ASKED : AUTHENTICATOR_SET_UP_NOT_ASKED,
      };
    }),
  };
}
