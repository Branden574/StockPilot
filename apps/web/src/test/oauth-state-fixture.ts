/**
 * Synthetic values and fakes for the accounting connect state tests
 * (server/connectors/oauth-state.test.ts, both callbacks' route tests,
 * connections.test.ts). Every id, state and company number here is made up:
 * the repository is public.
 *
 * `connectionRows` is the one org_connections table both clients read and
 * write: the signed-in member's client reads it as PostgREST would (the
 * query's own filters apply), the service-role fake applies the claim and the
 * activation to it, and every write is recorded with the filters it was sent
 * with.
 */

import { vi } from 'vitest';

import { oauthStateDigest, type OAuthProvider } from '@/server/connectors/oauth-state';

export const FIXED_NOW = new Date('2026-12-01T12:00:00.000Z');
export const MINUTE = 60_000;

export const STARTER_ID = 'user-starter';
export const OTHER_MEMBER_ID = 'user-other-member';
export const SESSION_A = '33333333-3333-3333-3333-333333333333';
export const SESSION_B = '44444444-4444-4444-4444-444444444444';

/** A state minted `ageMs` before FIXED_NOW (negative: in the future). */
export function stateMadeAgo(ageMs: number, hex = 'ab'.repeat(32)): string {
  return `${String(FIXED_NOW.getTime() - ageMs).padStart(13, '0')}.${hex}`;
}

/** The state the starter's authorize URL carries in the tests. */
export const FRESH_STATE = stateMadeAgo(2 * MINUTE);

export function digestOf(input: {
  provider: OAuthProvider;
  userId?: string;
  sessionId?: string;
  state?: string;
}): string {
  return oauthStateDigest({
    provider: input.provider,
    userId: input.userId ?? STARTER_ID,
    sessionId: input.sessionId ?? SESSION_A,
    state: input.state ?? FRESH_STATE,
  });
}

export interface ConnectionRow {
  id: string;
  organization_id: string;
  provider_id: string;
  status: string;
  oauth_state: string | null;
  secret_id?: string | null;
  external_account_id?: string | null;
  [key: string]: unknown;
}

export interface RecordedWrite {
  values: Record<string, unknown>;
  filters: Array<[string, string, unknown]>;
  matched: number;
}

/** The table plus a service-role fake that applies filtered updates to it. */
export function connectionRows(initial: ConnectionRow[], options: { updateError?: string } = {}) {
  const rows = initial.map((r) => ({ ...r }));
  const writes: RecordedWrite[] = [];
  const admin = {
    from: vi.fn((table: string) => {
      if (table !== 'org_connections') throw new Error(`unexpected admin table ${table}`);
      return {
        update: (values: Record<string, unknown>) => {
          const filters: Array<[string, string, unknown]> = [];
          const builder = {
            eq(column: string, value: unknown) {
              filters.push([column, 'eq', value]);
              return builder;
            },
            is(column: string, value: unknown) {
              filters.push([column, 'is', value]);
              return builder;
            },
            select() {
              return builder;
            },
            async maybeSingle() {
              const matched = rows.filter((r) =>
                filters.every(([col, op, v]) =>
                  op === 'is' ? (r[col] ?? null) === v : r[col] === v,
                ),
              );
              writes.push({ values, filters, matched: matched.length });
              if (options.updateError) return { data: null, error: { message: options.updateError } };
              for (const r of matched) Object.assign(r, values);
              return { data: matched[0] ? { id: matched[0].id } : null, error: null };
            },
          };
          return builder;
        },
      };
    }),
  };
  return { rows, writes, admin };
}
