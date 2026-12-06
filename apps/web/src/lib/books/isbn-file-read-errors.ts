/**
 * What the AI Assistant's Attach and Bulk ISBN import say when a file sent
 * to an extract-isbns endpoint is not read.
 *
 * - The request never got an answer (fetch threw, for example a dropped
 *   connection): the browser's own "Failed to fetch" used to be shown.
 * - A gateway gave up (502, 503, 504) with no message of ours in the body:
 *   the read took too long; the file itself was not refused.
 *
 * Any other status, and any message the server sent, is said as before by
 * the caller.
 */

/** A dropped connection while sending the file. */
export function fileNotSentMessage(fileName: string): string {
  return `Couldn't read "${fileName}". Check your connection and try again.`;
}

/** 502, 503 and 504: a gateway or the platform gave up waiting. */
export function isGatewayTimeoutStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** A gateway timeout with no message of ours. */
export function fileReadTookTooLongMessage(fileName: string): string {
  return `Reading "${fileName}" took too long. Try again in a moment.`;
}
