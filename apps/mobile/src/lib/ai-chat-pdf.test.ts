import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ATTACH_MAX_BYTES,
  attachTooLarge,
  attachTooLargeSentence,
  pdfListMessage,
  pdfNoIsbns,
  pdfNotRead,
  pdfReadTookTooLong,
  pdfRefusalSentence,
  pdfUploadName,
} from './ai-chat-photo-list';

const WEB = path.resolve(__dirname, '../../../web/src');
const web = (f: string) => readFileSync(path.join(WEB, f), 'utf8');

describe('the PDF limit is the route and the web', () => {
  it('is 10 MB, the extract-isbns-ai route limit, and says the route sentence', () => {
    const route = web('app/api/books/extract-isbns-ai/route.ts');
    expect(route).toContain('const MAX_BYTES = 10 * 1024 * 1024;');
    expect(route).toContain(
      '`File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max is 10 MB.`',
    );
    expect(ATTACH_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(attachTooLargeSentence(12.5 * 1024 * 1024)).toBe(
      'File is too large (12.5 MB). Max is 10 MB.',
    );
  });

  it('refuses over the limit, accepts the limit itself and an unknown size', () => {
    expect(attachTooLarge(ATTACH_MAX_BYTES + 1)).toBe(true);
    expect(attachTooLarge(ATTACH_MAX_BYTES)).toBe(false);
    expect(attachTooLarge(undefined)).toBe(false);
    expect(attachTooLarge(null)).toBe(false);
  });
});

describe('the PDF sentences are the web file sentences', () => {
  it('name the file, as the web does', () => {
    const src = web('lib/books/isbn-file-read-errors.ts');
    expect(src).toContain('`Couldn\'t read "${fileName}". Check your connection and try again.`');
    expect(src).toContain('`Reading "${fileName}" took too long. Try again in a moment.`');
    expect(pdfNotRead('list.pdf')).toBe('Couldn\'t read "list.pdf". Check your connection and try again.');
    expect(pdfReadTookTooLong('list.pdf')).toBe('Reading "list.pdf" took too long. Try again in a moment.');
    expect(web('components/ai/chat-panel.tsx')).toContain('`No ISBNs found in "${file.name}".`');
    expect(web('components/ai/chat-panel.tsx')).toContain(
      '`Couldn\'t read "${file.name}" (${res.status}). Try a different file.`',
    );
    expect(pdfNoIsbns('list.pdf')).toBe('No ISBNs found in "list.pdf".');
  });

  it('say the server sentence first, then took too long for a gateway, then the status', () => {
    expect(pdfRefusalSentence(400, 'Unsupported file type.', 'a.pdf')).toBe('Unsupported file type.');
    expect(pdfRefusalSentence(504, ' ', 'a.pdf')).toBe(pdfReadTookTooLong('a.pdf'));
    expect(pdfRefusalSentence(500, null, 'a.pdf')).toBe(
      'Couldn\'t read "a.pdf" (500). Try a different file.',
    );
  });
});

describe('the PDF message and name', () => {
  it('counts the books like the photo message', () => {
    expect(pdfListMessage(['9780000000002'])).toBe(
      'I uploaded a PDF of a book list. Please add these 1 book by ISBN:\n9780000000002',
    );
    expect(pdfListMessage(['9780000000002', '9780000000019'])).toMatch(/these 2 books by ISBN:/);
  });

  it('sends the picked name when it is a PDF, a plain name otherwise', () => {
    expect(pdfUploadName('Spring list.PDF')).toBe('Spring list.PDF');
    expect(pdfUploadName('scan')).toBe('booklist.pdf');
    expect(pdfUploadName(undefined)).toBe('booklist.pdf');
  });
});
