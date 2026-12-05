import 'server-only';

import { ServiceError } from '../context';

/** The sentence a charter or warehouse form shows for a code another one already holds. */
export const DUPLICATE_CODE_MESSAGE = 'That code is already used. Choose a different one.';

/**
 * Throws for a failed charter or warehouse insert or update. Both tables are
 * unique only on (organization_id, code) besides the id (0007), so a unique
 * violation (23505) can only be a repeated code: it answers conflict with the
 * plain sentence. Any other failure stays the generic internal error.
 */
export function throwCodeWriteError(error: { code?: string; message: string }): never {
  if (error.code === '23505') throw new ServiceError('conflict', DUPLICATE_CODE_MESSAGE);
  throw new ServiceError('internal_error', error.message);
}
