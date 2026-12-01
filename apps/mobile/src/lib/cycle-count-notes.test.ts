import { describe, expect, it } from 'vitest';

import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';
import {
  CYCLE_COUNT_NOTE_MAX,
  NOTE_EMPTY_COPY,
  NOTE_TOO_LONG_COPY,
  canAddCountNote,
  checkNoteDraft,
  isFinishedCount,
  lineNoteLines,
  noteCounterText,
  noteErrorMessage,
  noteParagraphs,
} from './cycle-count-notes';

describe('isFinishedCount and canAddCountNote', () => {
  it('only a completed or canceled count is finished', () => {
    expect(isFinishedCount('completed')).toBe(true);
    expect(isFinishedCount('canceled')).toBe(true);
    expect(isFinishedCount('in_progress')).toBe(false);
    expect(isFinishedCount(null)).toBe(false);
    expect(isFinishedCount(undefined)).toBe(false);
  });
  it('Add a note needs a finished count and stock:adjust', () => {
    expect(canAddCountNote({ status: 'completed', canWrite: true })).toBe(true);
    expect(canAddCountNote({ status: 'canceled', canWrite: true })).toBe(true);
    expect(canAddCountNote({ status: 'completed', canWrite: false })).toBe(false);
    expect(canAddCountNote({ status: 'in_progress', canWrite: true })).toBe(false);
    expect(canAddCountNote({ status: null, canWrite: true })).toBe(false);
  });
});

describe('noteParagraphs', () => {
  it('each stamped note is its own paragraph, in order, line breaks inside a note kept', () => {
    const notes =
      'Old note\nsecond line\n\n[Dec 1, 2026, 9:00 AM PST · Sam Example] Rack B moved\n\n\n[Dec 2, 2026, 8:15 AM PST · Pat Example] Done';
    expect(noteParagraphs(notes)).toEqual([
      'Old note\nsecond line',
      '[Dec 1, 2026, 9:00 AM PST · Sam Example] Rack B moved',
      '[Dec 2, 2026, 8:15 AM PST · Pat Example] Done',
    ]);
  });
  it('handles Windows line ends, nothing and blanks', () => {
    expect(noteParagraphs('a\r\n\r\nb')).toEqual(['a', 'b']);
    expect(noteParagraphs(null)).toEqual([]);
    expect(noteParagraphs(undefined)).toEqual([]);
    expect(noteParagraphs('  \n\n ')).toEqual([]);
  });
  it('keeps markup-looking text as plain text', () => {
    expect(noteParagraphs('<b>bold</b> **x**')).toEqual(['<b>bold</b> **x**']);
  });
});

describe('lineNoteLines', () => {
  it('names the reason and the note, only where they exist', () => {
    expect(lineNoteLines({ reason: 'Damaged', notes: 'Two crushed boxes' })).toEqual([
      'Reason: Damaged',
      'Note: Two crushed boxes',
    ]);
    expect(lineNoteLines({ reason: ' Miscount ', notes: null })).toEqual(['Reason: Miscount']);
    expect(lineNoteLines({ reason: '', notes: 'Behind the door' })).toEqual([
      'Note: Behind the door',
    ]);
    expect(lineNoteLines({ reason: null, notes: '  ' })).toEqual([]);
    expect(lineNoteLines({})).toEqual([]);
  });
});

describe('checkNoteDraft', () => {
  it('trims and accepts 1 to 1000 characters', () => {
    expect(checkNoteDraft('  hello  ')).toEqual({ ok: true, text: 'hello' });
    expect(checkNoteDraft('a'.repeat(CYCLE_COUNT_NOTE_MAX))).toEqual({
      ok: true,
      text: 'a'.repeat(CYCLE_COUNT_NOTE_MAX),
    });
  });
  it('says why it cannot be sent', () => {
    expect(checkNoteDraft('   ')).toEqual({ ok: false, message: NOTE_EMPTY_COPY });
    expect(checkNoteDraft('a'.repeat(1001))).toEqual({ ok: false, message: NOTE_TOO_LONG_COPY });
  });
  it('shows the limit', () => {
    expect(noteCounterText(12)).toBe('12 of 1000 characters');
  });
});

describe('noteErrorMessage', () => {
  it('shows the server sentence for a refusal', () => {
    const e = Object.assign(
      new Error('Notes are added here once a count is completed or canceled.'),
      {
        status: 409,
      },
    );
    expect(noteErrorMessage(e)).toBe('Notes are added here once a count is completed or canceled.');
  });
  it('strips a leading API status prefix and falls back when a refusal has no words', () => {
    expect(
      noteErrorMessage(Object.assign(new Error('API 400: Write a note first.'), { status: 400 })),
    ).toBe('Write a note first.');
    expect(noteErrorMessage(Object.assign(new Error(''), { status: 500 }))).toBe(
      'Could not add the note. Try again.',
    );
  });
  it('a warehouse refusal never shows the warehouse id', () => {
    const e = Object.assign(
      new Error(
        'API 403: User does not have write access to warehouse 123e4567-e89b-42d3-a456-426614174000.',
      ),
      { status: 403 },
    );
    expect(noteErrorMessage(e)).toBe(
      "You don't have access to this warehouse, so you can't add a note to this count.",
    );
  });
  it('a request with no answer is the app connection sentence, never the network text', () => {
    expect(
      noteErrorMessage(new Error('fetch failed: UnexpectedException: Could not connect')),
    ).toBe(CONNECTION_FAILURE_COPY);
    expect(noteErrorMessage(null)).toBe(CONNECTION_FAILURE_COPY);
    expect(noteErrorMessage(new Error(REQUEST_TIMED_OUT_COPY))).toBe(REQUEST_TIMED_OUT_COPY);
  });
});
