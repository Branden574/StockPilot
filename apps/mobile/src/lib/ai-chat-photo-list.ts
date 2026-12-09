/**
 * The phone AI chat's book-list photo: how long a list it sends, and what it
 * says when a photo is not read. No React Native or Expo import, so it runs
 * under vitest (ai-chat-photo-list.test.ts).
 *
 * DOCKET B83. A photographed list of any length went to the assistant as one
 * message (the web refuses a list over 50 and says so, B76), Send stayed
 * enabled while the photo uploaded, and a failed upload showed the system's
 * own words under "Upload failed" ("Network request failed" and the like).
 */

/**
 * How many ISBNs the assistant reads in one message. The web's number
 * (apps/web/src/lib/books/assistant-isbn-limit.ts); ai-chat-photo-list.test.ts
 * reads that file and fails when the number or the sentence differ.
 */
export const ASSISTANT_ISBN_LIMIT = 50;

/** What the chat says for a photographed list over the limit (the web's sentence, B76). */
export const ASSISTANT_ISBN_LIST_TOO_LONG = `This list has more than ${ASSISTANT_ISBN_LIMIT} ISBNs. The assistant reads up to ${ASSISTANT_ISBN_LIMIT} at a time. Use Bulk ISBN import for larger lists.`;

/** The photo's upload got no answer (a dropped connection): the web's sentence, "photo" for the file name. */
export const PHOTO_NOT_READ = "Couldn't read that photo. Check your connection and try again.";

/** A gateway gave up waiting (502, 503, 504) with no message of the server's. */
export const PHOTO_READ_TOOK_TOO_LONG = 'Reading that photo took too long. Try again in a moment.';

/** Whether a photographed list is over what the assistant reads in one message. */
export function isbnListTooLong(count: number): boolean {
  return count > ASSISTANT_ISBN_LIMIT;
}

/** 502, 503 and 504: a gateway or the platform gave up waiting. */
export function isGatewayTimeoutStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/**
 * The sentence for a photo the server answered with a refusal: its own
 * sentence when it sent one; the took-too-long sentence for a gateway that
 * gave up; otherwise the sentence the screen has always had for a status.
 */
export function photoRefusalSentence(status: number, serverMessage?: string | null): string {
  const message = typeof serverMessage === 'string' ? serverMessage.trim() : '';
  if (message) return message;
  if (isGatewayTimeoutStatus(status)) return PHOTO_READ_TOOK_TOO_LONG;
  return `Couldn't read that image (${status}). Try a clearer photo.`;
}

/** Whether Send can be pressed: something typed, and nothing sent or uploading. */
export function canSendChat(input: string, busy: boolean, uploading: boolean): boolean {
  return input.trim().length > 0 && !busy && !uploading;
}

// ── A PDF of a book list (F5-4) ─────────────────────────────────────────────
// The Paperclip also takes a PDF, through the same extract-isbns-ai route as a
// photo and under the web's size limit. A PDF is named in its sentences, as the
// web names its files (apps/web/src/lib/books/isbn-file-read-errors.ts).

/** The most a file may be: the route's own limit (extract-isbns-ai MAX_BYTES), and the web's. */
export const ATTACH_MAX_BYTES = 10 * 1024 * 1024;

/** Whether a picked file is over the limit. An unknown size is left to the route. */
export function attachTooLarge(size: number | null | undefined): boolean {
  return typeof size === 'number' && size > ATTACH_MAX_BYTES;
}

/** The route's own sentence for a file over the limit, said before anything is uploaded. */
export function attachTooLargeSentence(size: number): string {
  return `File is too large (${(size / 1024 / 1024).toFixed(1)} MB). Max is 10 MB.`;
}

/** A dropped connection while sending the PDF: the web's sentence. */
export function pdfNotRead(fileName: string): string {
  return `Couldn't read "${fileName}". Check your connection and try again.`;
}

/** A gateway gave up on the PDF with no message of the server's: the web's sentence. */
export function pdfReadTookTooLong(fileName: string): string {
  return `Reading "${fileName}" took too long. Try again in a moment.`;
}

/** The sentence for a PDF the server answered with a refusal. */
export function pdfRefusalSentence(
  status: number,
  serverMessage: string | null | undefined,
  fileName: string,
): string {
  const message = typeof serverMessage === 'string' ? serverMessage.trim() : '';
  if (message) return message;
  if (isGatewayTimeoutStatus(status)) return pdfReadTookTooLong(fileName);
  return `Couldn't read "${fileName}" (${status}). Try a different file.`;
}

/** No ISBN in the PDF: the web's sentence. */
export function pdfNoIsbns(fileName: string): string {
  return `No ISBNs found in "${fileName}".`;
}

/** The message sent for a PDF's ISBNs, in the shape of the photo's. */
export function pdfListMessage(isbns: readonly string[]): string {
  return `I uploaded a PDF of a book list. Please add these ${isbns.length} book${
    isbns.length === 1 ? '' : 's'
  } by ISBN:\n${isbns.join(', ')}`;
}

/** A file name safe to send: the picked name when it ends in .pdf, otherwise a plain one. */
export function pdfUploadName(picked: string | null | undefined): string {
  const name = (picked ?? '').trim();
  return /\.pdf$/i.test(name) ? name : 'booklist.pdf';
}
