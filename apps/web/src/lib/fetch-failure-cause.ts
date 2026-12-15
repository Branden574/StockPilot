/**
 * What a failed outbound request says about its cause, as one short text of a
 * fixed shape, safe to put in a server log:
 *
 *   name=TypeError cause.code=EBUSY cause.name=Error cause.syscall=getaddrinfo
 *
 * Built ONLY from the error's `name` and the `code`, `name` and `syscall` of
 * its `cause`. Each is kept only when it is a string of at most 40
 * characters made of letters, digits, underscore, dot and hyphen; anything
 * else (a message, an address, a path, a header, a token) is left out and
 * shows as "-". The error's message is never read. Never throws.
 */

const MAX_LEN = 40;
const SAFE = /^[A-Za-z0-9_.-]+$/;

function safeName(read: () => unknown): string {
  try {
    const value = read();
    if (typeof value === 'string' && value.length <= MAX_LEN && SAFE.test(value)) return value;
  } catch {
    // a property that throws on read is left out
  }
  return '-';
}

function field(source: unknown, key: string): string {
  return safeName(() =>
    source !== null && (typeof source === 'object' || typeof source === 'function')
      ? (source as Record<string, unknown>)[key]
      : undefined,
  );
}

export function describeFetchFailure(err: unknown): string {
  let cause: unknown;
  try {
    cause =
      err !== null && typeof err === 'object' ? (err as { cause?: unknown }).cause : undefined;
  } catch {
    cause = undefined;
  }
  return (
    `name=${field(err, 'name')} cause.code=${field(cause, 'code')} ` +
    `cause.name=${field(cause, 'name')} cause.syscall=${field(cause, 'syscall')}`
  );
}
