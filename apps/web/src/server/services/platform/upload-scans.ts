import 'server-only';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { uploadScannerSettings, type UploadScannerProblem } from '@/server/security/upload-scan-client';

/**
 * THE KNOWN-MALWARE SCAN'S CARD on the platform console (part 6, stage 6e-2,
 * record only): the scanner's settings state (never a value), and, while it
 * is set, what the record holds for the last UPLOAD_SCAN_CARD_DAYS days: the
 * count of each verdict and of each reason, and the newest virus library date
 * an answer carried. Read with the service client, by the gated console page
 * only, through the database function `upload_scan_summary` (NOTES-6E2.md
 * "The migration this needs"). Not configured: nothing is read. Never throws:
 * a failed read is one warning and a card that says so.
 */

export const UPLOAD_SCAN_CARD_DAYS = 7;
/** The console warns once the newest library is older than this (the 6e design). */
export const UPLOAD_SCAN_LIBRARY_WARN_DAYS = 3;
const READ_BUDGET_MS = 5_000;

export type UploadScanCountVerdict = 'clean' | 'found' | 'unscannable' | 'not_scanned';

export interface UploadScanSummary {
  /** How many of each verdict. */
  verdicts: Record<UploadScanCountVerdict, number>;
  /** For unscannable and not_scanned: how many of each reason, most first. */
  reasons: Array<{ verdict: 'unscannable' | 'not_scanned'; reason: string; count: number }>;
  /** The newest library date any answer in the window carried (UTC ISO), or null. */
  newestLibraryDate: string | null;
}

export type UploadScanCardView =
  | { state: 'off' }
  /** `summary` null: the record could not be read. */
  | { state: 'misconfigured'; problem: UploadScannerProblem; summary: UploadScanSummary | null }
  | { state: 'on'; summary: UploadScanSummary | null };

const VERDICTS: readonly UploadScanCountVerdict[] = ['clean', 'found', 'unscannable', 'not_scanned'];
const REASON_RE = /^[a-z][a-z0-9_]{0,47}$/;
const LIBRARY_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:?[0-9]{2})$/;

/**
 * The summary's answer, read strictly: { rows: [{ verdict, reason, count }],
 * newest_library_date }. Null for anything else.
 */
export function readUploadScanSummary(data: unknown): UploadScanSummary | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const { rows, newest_library_date: newest } = data as Record<string, unknown>;
  if (!Array.isArray(rows) || rows.length > 500) return null;
  const verdicts: Record<UploadScanCountVerdict, number> = { clean: 0, found: 0, unscannable: 0, not_scanned: 0 };
  const reasons: UploadScanSummary['reasons'] = [];
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return null;
    const { verdict, reason, count } = row as Record<string, unknown>;
    if (!(VERDICTS as readonly unknown[]).includes(verdict)) return null;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
    if (reason !== null && !(typeof reason === 'string' && REASON_RE.test(reason))) return null;
    const v = verdict as UploadScanCountVerdict;
    verdicts[v] += count;
    if ((v === 'unscannable' || v === 'not_scanned') && typeof reason === 'string' && count > 0) {
      reasons.push({ verdict: v, reason, count });
    }
  }
  let newestLibraryDate: string | null = null;
  if (newest !== null && newest !== undefined) {
    if (typeof newest !== 'string' || !LIBRARY_DATE_RE.test(newest) || !Number.isFinite(Date.parse(newest))) {
      return null;
    }
    newestLibraryDate = new Date(Date.parse(newest)).toISOString();
  }
  reasons.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return { verdicts, reasons, newestLibraryDate };
}

/** The card's view: the settings' state, and the record's summary while the scanner is set. */
export async function readUploadScanCard(): Promise<UploadScanCardView> {
  const settings = uploadScannerSettings(env);
  if (settings.state === 'off') return { state: 'off' };
  const summary = await readSummary();
  return settings.state === 'misconfigured'
    ? { state: 'misconfigured', problem: settings.problem, summary }
    : { state: 'on', summary };
}

async function readSummary(): Promise<UploadScanSummary | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .rpc('upload_scan_summary', { p_days: UPLOAD_SCAN_CARD_DAYS })
      .abortSignal(AbortSignal.timeout(READ_BUDGET_MS));
    if (error) {
      const code = (error as { code?: unknown }).code;
      await reportError(new Error('upload_scan_summary could not be read'), {
        tag: 'platform.upload-scans.summary',
        level: 'warning',
        extra: { code: typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code' },
      });
      return null;
    }
    const summary = readUploadScanSummary(data);
    if (!summary) {
      await reportError(new Error('upload_scan_summary answered a shape this build does not take'), {
        tag: 'platform.upload-scans.summary',
        level: 'warning',
      });
    }
    return summary;
  } catch {
    await reportError(new Error('upload_scan_summary could not be read'), {
      tag: 'platform.upload-scans.summary',
      level: 'warning',
      extra: { code: 'threw' },
    });
    return null;
  }
}
