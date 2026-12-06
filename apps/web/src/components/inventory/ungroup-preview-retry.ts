/** A refused preview a second look may answer differently: a server error, a
 *  rate limit or a busy read. A refusal the same request cannot change (too
 *  many records, no permission, signed out) says what to do instead. */
export function previewMayRetry(error: {
  code: string;
  details?: Record<string, unknown>;
}): boolean {
  const reason = typeof error.details?.reason === 'string' ? error.details.reason : error.code;
  return error.code === 'internal_error' || error.code === 'rate_limited' || reason === 'busy';
}
