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
