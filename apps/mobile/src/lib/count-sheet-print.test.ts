import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { COUNT_SHEET_PART_SIZE } from '@stockpilot/core';

import { CONNECTION_FAILURE_COPY } from './connection-copy';
import {
  COUNT_SHEET_PRINT_ON_WEB_COPY,
  DOWNLOAD_TIMED_OUT_COPY,
  countSheetPartChoices,
  countSheetPrintFallbackName,
  countSheetPrintLabels,
  countSheetPrintPath,
  countSheetPrintTitle,
  describeCountSheetPrintError,
} from './count-sheet-print';

/** report-export-download's error, by its shape (that module loads native
 *  file-system code, which this node suite cannot). */
class ReportExportError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
    public readonly code?: string,
    public readonly details?: unknown,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ReportExportError';
  }
}

const ID = '77777777-7777-4777-8777-777777777777';

describe('printing a count from the phone', () => {
  it('an open count prints its count sheet; a closed one its variance report', () => {
    expect(countSheetPrintLabels(true)).toEqual({
      action: 'Print count sheet',
      preparing: 'Preparing the count sheet…',
      failedTitle: 'Could not print the count sheet',
    });
    expect(countSheetPrintLabels(false)).toEqual({
      action: 'Variance report',
      preparing: 'Preparing the variance report…',
      failedTitle: 'Could not print the variance report',
    });
    expect(COUNT_SHEET_PRINT_ON_WEB_COPY).toBe('Print this count from the web.');
  });

  it('asks the /api/v1 sheet path (the one a phone may reach), with a part only when one is chosen', () => {
    expect(countSheetPrintPath(ID, null)).toBe(`/api/v1/cycle-counts/${ID}/pdf`);
    expect(countSheetPrintPath(ID, 2)).toBe(`/api/v1/cycle-counts/${ID}/pdf?part=2`);
    expect(countSheetPrintPath('a/b', null)).toBe('/api/v1/cycle-counts/a%2Fb/pdf');
  });

  it('titles the share sheet by the count, and the part', () => {
    expect(countSheetPrintTitle('CC-000123', null, 1)).toBe('Count CC-000123');
    expect(countSheetPrintTitle('CC-000123', 2, 3)).toBe('Count CC-000123, part 2 of 3');
    expect(countSheetPrintTitle(null, null, 1)).toBe('Count sheet');
    expect(countSheetPrintFallbackName('CC-000123', ID)).toBe('cycle-count-CC-000123');
    expect(countSheetPrintFallbackName(null, ID)).toBe('cycle-count-77777777');
  });

  it('offers no part choice up to one part, and every part, once, past it', () => {
    expect(countSheetPartChoices(0)).toEqual([]);
    expect(countSheetPartChoices(COUNT_SHEET_PART_SIZE)).toEqual([]);
    const two = countSheetPartChoices(COUNT_SHEET_PART_SIZE + 1);
    expect(two).toEqual([
      { part: 1, label: 'Part 1 of 2 (lines 1 to 1,000)' },
      { part: 2, label: 'Part 2 of 2 (lines 1,001 to 1,001)' },
    ]);
    const many = countSheetPartChoices(24_512);
    expect(many).toHaveLength(25);
    expect(many.map((c) => c.part)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(many[24]!.label).toBe('Part 25 of 25 (lines 24,001 to 24,512)');
  });
});

describe('why a print failed, in words', () => {
  it("knows the download's timeout sentence word for word", () => {
    const src = readFileSync(path.resolve(__dirname, 'report-export-download.ts'), 'utf8');
    expect(src).toContain(`export const REPORT_EXPORT_TIMED_OUT =\n  '${DOWNLOAD_TIMED_OUT_COPY}';`);
  });

  const refusal = (status: number, message: string, code?: string, details?: unknown, retry: number | null = null) =>
    new ReportExportError(message, status, code, details, retry);

  it("the route's own sentence (the part does not exist, no access, not found)", () => {
    const part = 'That part of the count sheet does not exist. This count prints in 2 parts.';
    expect(describeCountSheetPrintError(refusal(400, part, 'validation_error'))).toBe(part);
    expect(describeCountSheetPrintError(refusal(403, 'You do not have access to this count.', 'forbidden'))).toBe(
      'You do not have access to this count.',
    );
  });

  it('too many prints in the hour: when to try again', () => {
    expect(describeCountSheetPrintError(refusal(429, 'rate_limited', 'rate_limited', undefined, 600))).toBe(
      'Too many exports in the last hour. Try again in 10 minutes.',
    );
  });

  it('a step-up owed: what to do on the phone', () => {
    expect(
      describeCountSheetPrintError(refusal(403, 'x', 'forbidden', { reason: 'aal2_required' })),
    ).toMatch(/^Your account uses an authenticator app/);
  });

  it('a server failure and a lone code read as plain sentences', () => {
    expect(describeCountSheetPrintError(refusal(500, 'internal_error', 'internal_error'))).toBe(
      'The server could not make the file. Try again in a moment.',
    );
    expect(describeCountSheetPrintError(refusal(401, 'unauthenticated', 'unauthenticated'))).toBe(
      'Your session has ended. Sign in again.',
    );
  });

  it("the download's own sentences, except a timeout, which names no filters", () => {
    expect(
      describeCountSheetPrintError(new ReportExportError('Sharing a file is not available on this phone.', null)),
    ).toBe('Sharing a file is not available on this phone.');
    expect(
      describeCountSheetPrintError(
        new ReportExportError('The file took too long to prepare. Narrow the filters and try again.', null),
      ),
    ).toBe('The file took too long to prepare. Try again.');
    expect(describeCountSheetPrintError(new TypeError('boom'))).toBe(CONNECTION_FAILURE_COPY);
  });
});
