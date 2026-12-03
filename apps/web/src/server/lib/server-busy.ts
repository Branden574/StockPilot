/**
 * A request this server could not take on now, with nothing written: the
 * picture decoder's one-at-a-time slot was full or waited on too long
 * (DecodeBusy, lib/image-decode.ts). It says nothing about what was sent.
 *
 * A finalize that meets DecodeBusy throws this instead of refusing the
 * upload: nothing is removed, no "rejected" notice goes out, nothing is
 * recorded as refused, and the upload stays to be finalized again. The
 * answers:
 *   - an API route through internalErrorResponse (and the exceptions routes'
 *     own helper): 503 `server_busy` with Retry-After, the "try again"
 *     sentence, reported as a warning;
 *   - the exceptions Server Actions: reason `server_busy`, retryable.
 */
export class ServerBusyError extends Error {
  constructor() {
    super('the server was busy; nothing was written');
    this.name = 'ServerBusyError';
  }
}

/** `error` (API) and `reason` (actions) of that answer. */
export const SERVER_BUSY_CODE = 'server_busy';

/** Seconds a client is asked to wait before sending the same request again. */
export const SERVER_BUSY_RETRY_AFTER_SECONDS = 5;
