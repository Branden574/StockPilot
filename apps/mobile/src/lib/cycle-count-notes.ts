import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';

/**
 * A finished (completed or canceled) cycle count's notes on the phone: what
 * to show, who is offered "Add a note", and the words for every refusal.
 * Pure, so it is tested; the screen and its card only draw what this decides.
 *
 * ADDING A NOTE IS A DIRECT ONLINE CALL (not the outbox), as Post and Release
 * are: a note is stamped with the server's time and the member's name, is
 * appended to what others may have just written, and the screen shows the
 * count's whole notes the server answers. Queued for later it would be
 * stamped when it finally arrived and could not say whether it was refused,
 * so with no connection the screen says so and keeps what was typed.
 */

/** The most one added note may hold (the route and the service say the same). */
export const CYCLE_COUNT_NOTE_MAX = 1000;

/** Said when the phone knows it has no connection; nothing is sent. */
export const NOTE_OFFLINE_COPY =
  "You're offline. Connect to the internet to add a note. What you typed is kept.";

export const NOTE_EMPTY_COPY = 'Write a note first.';
export const NOTE_TOO_LONG_COPY = `A note can be at most ${CYCLE_COUNT_NOTE_MAX} characters.`;
/** The server's warehouse refusal, in words with no id (an older server still
 *  answers "User does not have write access to warehouse <id>."). */
export const NOTE_WAREHOUSE_REFUSED_COPY =
  "You don't have access to this warehouse, so you can't add a note to this count.";
const NOTE_FALLBACK_COPY = 'Could not add the note. Try again.';

/** Only a completed or canceled count shows its notes in full and takes a new one. */
export function isFinishedCount(status: string | null | undefined): boolean {
  return status === 'completed' || status === 'canceled';
}

/**
 * Who is offered "Add a note": a finished count and a member who may adjust
 * stock (the phone's create-control rule for stock:adjust, the same one that
 * lets a person record a counted line). The assignee lock does not apply to a
 * closed count (CycleCountsService.addNote), so it is not asked here; the
 * server decides the rest (warehouse write access, the count's read scope).
 */
export function canAddCountNote(o: {
  status: string | null | undefined;
  canWrite: boolean;
}): boolean {
  return isFinishedCount(o.status) && o.canWrite;
}

/**
 * The count's notes as separate paragraphs, in order. Each stamped note is
 * its own paragraph (the server separates notes with a blank line and folds
 * blank lines inside a note); text written before notes were appended is one
 * paragraph. Plain text: nothing here is ever read as markup.
 */
export function noteParagraphs(notes: string | null | undefined): string[] {
  if (!notes) return [];
  return notes
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** "Reason: ..." and "Note: ..." for a line that has either; empty for none. */
export function lineNoteLines(line: { reason?: string | null; notes?: string | null }): string[] {
  const out: string[] = [];
  const reason = line.reason?.trim();
  const note = line.notes?.trim();
  if (reason) out.push(`Reason: ${reason}`);
  if (note) out.push(`Note: ${note}`);
  return out;
}

/** "12 of 1000", shown under the field. */
export function noteCounterText(length: number): string {
  return `${length} of ${CYCLE_COUNT_NOTE_MAX} characters`;
}

/** The note to send, or the sentence to show when it cannot be sent. */
export function checkNoteDraft(
  text: string,
): { ok: true; text: string } | { ok: false; message: string } {
  const t = text.trim();
  if (t.length < 1) return { ok: false, message: NOTE_EMPTY_COPY };
  if (t.length > CYCLE_COUNT_NOTE_MAX) return { ok: false, message: NOTE_TOO_LONG_COPY };
  return { ok: true, text: t };
}

/**
 * The sentence for a failed add. A refusal from the server (an error that
 * carries an HTTP status: api.ts ApiError) is shown as the server wrote it;
 * a request that got no answer at all (offline, dropped, timed out) says so
 * in the app's one connection sentence, never the network layer's own text.
 */
export function noteErrorMessage(e: unknown): string {
  const err = e as { status?: unknown; message?: unknown } | null;
  const message =
    typeof err?.message === 'string' ? err.message.replace(/^API \d+:\s*/, '').trim() : '';
  if (typeof err?.status === 'number' && /access to warehouse/i.test(message)) {
    return NOTE_WAREHOUSE_REFUSED_COPY;
  }
  if (typeof err?.status === 'number') return message || NOTE_FALLBACK_COPY;
  if (message === REQUEST_TIMED_OUT_COPY) return REQUEST_TIMED_OUT_COPY;
  return CONNECTION_FAILURE_COPY;
}
