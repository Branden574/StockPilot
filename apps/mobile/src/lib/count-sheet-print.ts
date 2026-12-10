import {
  bookReportExportRetryText,
  countSheetPartCount,
  countSheetPartLabel,
  countSheetPartLinesLabel,
  countSheetPartRange,
} from '@stockpilot/core';

import { CONNECTION_FAILURE_COPY } from './connection-copy';

/**
 * Print count sheet on the phone (F14-6): the count's sheet (an open count)
 * or its variance report (a closed one), the same PDF the web prints, read
 * from /api/v1/cycle-counts/[id]/pdf with the session's Bearer and the
 * count's workspace, and handed to the iOS share sheet (Print, Save to
 * Files, AirDrop) by report-export-download.ts. Pure: the screen calls the
 * download; this decides the path, the words and the part choice.
 *
 * PARTS. A sheet prints in parts of COUNT_SHEET_PART_SIZE lines (core). The
 * number of parts comes from the lines THIS reader's phone read for the
 * count (never a stored total), so a reader who sees fewer lines is offered
 * fewer parts, as the server prints them.
 *
 * Android does not share files this way: it says to print from the web.
 */

export const COUNT_SHEET_PRINT_ON_WEB_COPY = 'Print this count from the web.';

/** report-export-download.ts REPORT_EXPORT_TIMED_OUT, word for word (that
 *  module loads native code; its test pins the two together). */
export const DOWNLOAD_TIMED_OUT_COPY = 'The file took too long to prepare. Narrow the filters and try again.';

const COUNT_SHEET_TIMED_OUT_COPY = 'The file took too long to prepare. Try again.';
const COUNT_SHEET_SERVER_PROBLEM_COPY = 'The server could not make the file. Try again in a moment.';
const SESSION_ENDED_COPY = 'Your session has ended. Sign in again.';
const PHONE_AAL2_COPY =
  'Your account uses an authenticator app, and this session did not sign in with it. Sign out and sign back in with your code, then print again.';
const PHONE_MFA_COPY =
  'Your organization requires two-step verification. Set it up on the web, then sign in again.';

export interface CountSheetPrintLabels {
  action: string;
  preparing: string;
  failedTitle: string;
}

/** An open count prints its count sheet; a closed one its variance report. */
export function countSheetPrintLabels(isOpen: boolean): CountSheetPrintLabels {
  return isOpen
    ? {
        action: 'Print count sheet',
        preparing: 'Preparing the count sheet…',
        failedTitle: 'Could not print the count sheet',
      }
    : {
        action: 'Variance report',
        preparing: 'Preparing the variance report…',
        failedTitle: 'Could not print the variance report',
      };
}

/** The sheet's path under /api/v1 (the path a phone may reach), with a part when chosen. */
export function countSheetPrintPath(countId: string, part: number | null): string {
  const base = `/api/v1/cycle-counts/${encodeURIComponent(countId)}/pdf`;
  return part === null ? base : `${base}?part=${part}`;
}

/** The share sheet's title: "Count CC-000123", "Count CC-000123, part 2 of 3". */
export function countSheetPrintTitle(reference: string | null, part: number | null, parts: number): string {
  const head = reference ? `Count ${reference}` : 'Count sheet';
  return part === null || parts <= 1 ? head : `${head}, part ${part} of ${parts}`;
}

/** The file name used when the server names none. */
export function countSheetPrintFallbackName(reference: string | null, countId: string): string {
  return `cycle-count-${reference ?? countId.slice(0, 8)}`;
}

export interface CountSheetPartChoice {
  part: number;
  /** "Part 1 of 3 (lines 1 to 1,000)". */
  label: string;
}

/** The parts to choose from, or none when the sheet prints in one. */
export function countSheetPartChoices(lineTotal: number): CountSheetPartChoice[] {
  const parts = countSheetPartCount(lineTotal);
  if (parts <= 1) return [];
  const out: CountSheetPartChoice[] = [];
  for (let part = 1; part <= parts; part++) {
    const range = countSheetPartRange(part, lineTotal);
    if (!range) continue;
    const lines = countSheetPartLinesLabel(range);
    out.push({
      part,
      label: `${countSheetPartLabel(part, parts)} (${lines.charAt(0).toLowerCase()}${lines.slice(1)})`,
    });
  }
  return out;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * Why a print failed. Keyed on the status, the route's code and its
 * details.reason; the route's own sentence where it wrote one for people;
 * the download's own sentences (written for people) when nothing answered.
 */
export function describeCountSheetPrintError(e: unknown): string {
  const status = isObj(e) && typeof e.status === 'number' ? e.status : null;
  const details = isObj(e) ? e.details : undefined;
  const reason = isObj(details) && typeof details.reason === 'string' ? details.reason : null;
  const message = e instanceof Error ? e.message.trim() : '';
  const said = /\s/.test(message) ? message : null;

  if (status === 429) {
    const retry = isObj(e) && typeof e.retryAfterSeconds === 'number' ? e.retryAfterSeconds : null;
    return bookReportExportRetryText(retry);
  }
  if (status === 403 && reason === 'aal2_required') return PHONE_AAL2_COPY;
  if (status === 403 && reason === 'mfa_required') return PHONE_MFA_COPY;
  if (status === 401) return SESSION_ENDED_COPY;
  if (status !== null && status >= 500) return COUNT_SHEET_SERVER_PROBLEM_COPY;
  if (status !== null) return said ?? COUNT_SHEET_SERVER_PROBLEM_COPY;
  if (e instanceof Error && e.name === 'ReportExportError' && said) {
    return message === DOWNLOAD_TIMED_OUT_COPY ? COUNT_SHEET_TIMED_OUT_COPY : message;
  }
  return CONNECTION_FAILURE_COPY;
}
