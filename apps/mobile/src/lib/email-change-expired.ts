/**
 * Whether the pending email change shown on Settings -> Email has no link
 * that still works. The server's `expired` answer is the rule: it is true for
 * a change whose links aged out AND for one that has no request time at all
 * (the auth server clears the time and both links when the password is
 * changed and keeps the pending address), which `expiresAt` alone cannot say
 * (it is null then). The screen also keeps counting: a change the server
 * called live turns expired on the phone once `expiresAt` passes, without
 * another read. Nothing pending is never expired.
 */
export function emailChangeExpired(
  status: { pendingEmail: string | null; expiresAt: string | null; expired: boolean } | null,
  nowMs: number,
): boolean {
  if (!status || !status.pendingEmail) return false;
  if (status.expired === true) return true;
  if (!status.expiresAt) return false;
  const at = new Date(status.expiresAt).getTime();
  return Number.isFinite(at) && nowMs > at;
}
