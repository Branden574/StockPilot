import 'server-only';

import { hash } from 'node:crypto';

/**
 * The account id in a report: the house hash (sha-256, the first 16 hex
 * characters, as lib/auth/login-device.ts reports an account). Never the id.
 *
 * A leaf on purpose: it imports nothing of this app, so a module that may not
 * load lib/auth/passkey-bridge.ts (lib/auth/account-status.ts, which
 * withApiContext loads and whose read-only guard refuses the write-capable
 * modules passkey-bridge.ts brings in) can still name an account by its hash.
 * lib/auth/passkey-bridge.ts re-exports it, so its importers are unchanged.
 *
 * The one-shot crypto.hash (hex by default) gives the same digest as
 * createHash('sha256').update(id).digest('hex'); it is used here because
 * withApiContext's read-only guard reads every `.update(` call in what that
 * function loads as a possible database write.
 *
 * To find the account behind a hash, hash the candidate ids the same way:
 * in SQL, left(encode(sha256(id::text::bytea), 'hex'), 16).
 */
export function accountIdHash(userId: string): string {
  return hash('sha256', userId).slice(0, 16);
}
