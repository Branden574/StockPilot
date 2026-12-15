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

/** The HTTP status a storage answer carries: its own `status` when an integer
 *  from 100 to 599, else its `statusCode` when a string of exactly three
 *  digits in that range, else "-". Read from the error itself only (never
 *  from a wrapped `originalError`). */
function statusOf(error: unknown): string {
  try {
    if (error === null || typeof error !== 'object') return '-';
    const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      return String(status);
    }
    if (typeof statusCode === 'string' && /^[1-5][0-9]{2}$/.test(statusCode)) return statusCode;
  } catch {
    // a property that throws on read is left out
  }
  return '-';
}

/**
 * The cause of a failed storage call as short names plus the HTTP status. A
 * storage call fails either without an answer (a thrown fetch error: the names
 * come from `originalError` when supabase-js wrapped it) or with an HTTP
 * answer (an api error with a `status`): `status=` tells a rate limit from a
 * server error from a missing object. Never reads a message.
 */
export function storageFailureCause(error: unknown): string {
  let original: unknown = error;
  try {
    const inner =
      error !== null && typeof error === 'object'
        ? (error as { originalError?: unknown }).originalError
        : undefined;
    if (inner !== null && typeof inner === 'object') original = inner;
  } catch {
    // keep the error itself
  }
  return `${describeFetchFailure(original)} status=${statusOf(error)}`;
}

/**
 * describeFetchFailure plus the cause's `errno` (an integer of at most six
 * digits, else "-") and whether the cause carried a hostname at all (yes/no;
 * the hostname itself is never printed). For a request that failed without an
 * answer, where the log line should say which resolver or socket step failed.
 */
export function describeFetchCause(err: unknown): string {
  let errno = '-';
  let hostname = 'no';
  try {
    const cause =
      err !== null && typeof err === 'object' ? (err as { cause?: unknown }).cause : undefined;
    if (cause !== null && typeof cause === 'object') {
      const raw = (cause as { errno?: unknown }).errno;
      if (typeof raw === 'number' && Number.isInteger(raw) && Math.abs(raw) < 1_000_000) {
        errno = String(raw);
      }
      const host = (cause as { hostname?: unknown }).hostname;
      if (typeof host === 'string' && host.length > 0) hostname = 'yes';
    }
  } catch {
    // a property that throws on read is left out
  }
  return `${describeFetchFailure(err)} cause.errno=${errno} cause.hostname=${hostname}`;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * `inner` with one log line per failed request: `[label] request failed:
 * <describeFetchCause>`. The arguments go to `inner` as they are, its response
 * is handed back as it is, and a rejection (or a synchronous throw) is handed
 * on as the very same value after the line. Names only: no URL, no query
 * string, no header, no message.
 */
export function withFetchFailureLog(inner: FetchLike, label: string): FetchLike {
  return async (input, init) => {
    try {
      return await inner(input, init);
    } catch (err) {
      try {
        console.warn(`[${label}] request failed: ${describeFetchCause(err)}`);
      } catch {
        // a log line must never change what the caller gets
      }
      throw err;
    }
  };
}
