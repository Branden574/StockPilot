import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ASSISTANT_ISBN_LIMIT,
  ASSISTANT_ISBN_LIST_TOO_LONG,
  canSendChat,
  isbnListTooLong,
  PHOTO_NOT_READ,
  PHOTO_READ_TOOK_TOO_LONG,
  photoRefusalSentence,
} from './ai-chat-photo-list';

const WEB = path.resolve(__dirname, '../../../web/src/lib/books');
const web = (f: string) => readFileSync(path.join(WEB, f), 'utf8');

describe('the photo list limit is the web assistant', () => {
  it('has the same number and the same sentence', () => {
    const src = web('assistant-isbn-limit.ts');
    expect(src).toContain(`export const ASSISTANT_ISBN_LIMIT = ${ASSISTANT_ISBN_LIMIT};`);
    expect(src).toContain(
      'export const ASSISTANT_ISBN_LIST_TOO_LONG = `This list has more than ${ASSISTANT_ISBN_LIMIT} ISBNs. The assistant reads up to ${ASSISTANT_ISBN_LIMIT} at a time. Use Bulk ISBN import for larger lists.`;',
    );
    expect(ASSISTANT_ISBN_LIST_TOO_LONG).toBe(
      'This list has more than 50 ISBNs. The assistant reads up to 50 at a time. Use Bulk ISBN import for larger lists.',
    );
  });

  it('refuses 51 and sends 50', () => {
    expect(isbnListTooLong(50)).toBe(false);
    expect(isbnListTooLong(51)).toBe(true);
    expect(isbnListTooLong(60)).toBe(true);
    expect(isbnListTooLong(20)).toBe(false);
  });
});

describe('the plain upload sentences', () => {
  it('are the web sentences with "that photo" for the file name', () => {
    const src = web('isbn-file-read-errors.ts');
    expect(src).toContain('`Couldn\'t read "${fileName}". Check your connection and try again.`');
    expect(src).toContain('`Reading "${fileName}" took too long. Try again in a moment.`');
    expect(PHOTO_NOT_READ).toBe("Couldn't read that photo. Check your connection and try again.");
    expect(PHOTO_READ_TOOK_TOO_LONG).toBe('Reading that photo took too long. Try again in a moment.');
  });

  it('a gateway that gave up with no message says it took too long', () => {
    for (const status of [502, 503, 504]) {
      expect(photoRefusalSentence(status, null)).toBe(PHOTO_READ_TOOK_TOO_LONG);
      expect(photoRefusalSentence(status, '  ')).toBe(PHOTO_READ_TOOK_TOO_LONG);
    }
  });

  it("the server's own sentence is said as it was sent, whatever the status", () => {
    expect(photoRefusalSentence(400, 'That file is not an image.')).toBe('That file is not an image.');
    expect(photoRefusalSentence(503, 'Try again later.')).toBe('Try again later.');
  });

  it('any other status without a sentence keeps the screen\'s own', () => {
    expect(photoRefusalSentence(422)).toBe("Couldn't read that image (422). Try a clearer photo.");
  });
});

describe('Send', () => {
  it('is held while a photo uploads or a message is on its way, or nothing is typed', () => {
    expect(canSendChat('hello', false, false)).toBe(true);
    expect(canSendChat('hello', false, true)).toBe(false);
    expect(canSendChat('hello', true, false)).toBe(false);
    expect(canSendChat('   ', false, false)).toBe(false);
  });
});
