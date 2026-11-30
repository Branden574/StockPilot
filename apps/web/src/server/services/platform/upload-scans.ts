import 'server-only';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  uploadScannerSettings,
  type UploadScannerProblem,
  type UploadScannerRefusal,
} from '@/server/security/upload-scan-client';

/**
 * THE KNOWN-MALWARE SCAN'S CARD on the platform console (part 6, stage 6e-2,
 * record only): the scanner's settings state (never a value), and, while it
 * is set, what the record holds for the last UPLOAD_SCAN_CARD_DAYS days: the
 * count of each verdict and of each reason, how many organizations reached
 * their own ceiling, on how many days the record itself reached its daily
 * bound, and the newest engine and virus library an answer carried. Read with
 * the service client, by the gated console page only, through migration
 * 0488's `upload_scan_summary` (it never names an organization). Not
 * configured: nothing is read. Never throws: a failed read is one warning and
 * a card that says so; the function missing (0488 not applied yet) is a card
 * that says the record is not available yet.
 */

export const UPLOAD_SCAN_CARD_DAYS = 7;
/** The console warns once the newest library is older than this. */
export const UPLOAD_SCAN_LIBRARY_WARN_DAYS = 3;
const READ_BUDGET_MS = 5_000;
/** The most reason rows 0488's summary answers (`summary_max_rows`). */
const SUMMARY_MAX_ROWS = 200;
/** The most days 0488's summary covers (`summary_max_days`). */
const SUMMARY_MAX_DAYS = 31;
/** A function the database does not have yet (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES: ReadonlySet<string> = new Set(['42883', 'PGRST202']);

export type UploadScanCountVerdict = 'clean' | 'found' | 'unscannable' | 'not_scanned';

export interface UploadScanSummary {
  /** The days the summary covers, as the database clamped them. */
  days: number;
  /** How many of each verdict (exact, even when the reasons stop at 200 rows). */
  verdicts: Record<UploadScanCountVerdict, number>;
  /** For unscannable and not_scanned: how many of each reason, most first. */
  reasons: Array<{ verdict: 'unscannable' | 'not_scanned'; reason: string; count: number }>;
  /** The newest library date any answer in the window carried (UTC ISO), or null. */
  newestLibraryDate: string | null;
  /** The engine the newest answer that named one carried, or null. */
  newestEngine: string | null;
  /** Distinct organizations with a file not scanned because their own ceiling was reached. */
  organizationsAtCeiling: number;
  /** UTC days touching the window on which the record reached its own daily bound (some scans not recorded). */
  recordCapDays: number;
}

/** What the card could read of the record. */
export type UploadScanRecordRead =
  | { state: 'read'; summary: UploadScanSummary }
  /** The summary function is not in the database yet (migration 0488 not applied). */
  | { state: 'not_available_yet' }
  /** The read failed, or answered a shape this build does not take. */
  | { state: 'unreadable' };

export type UploadScanCardView =
  | { state: 'off' }
  /** An address was set, but its host is not a public name: treated as not configured; nothing is read. */
  | { state: 'refused'; refusal: UploadScannerRefusal }
  | { state: 'misconfigured'; problem: UploadScannerProblem; record: UploadScanRecordRead }
  | { state: 'on'; record: UploadScanRecordRead };

const VERDICTS: readonly UploadScanCountVerdict[] = ['clean', 'found', 'unscannable', 'not_scanned'];
const REASON_RE = /^[a-z][a-z0-9_]{0,47}$/;
const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:?[0-9]{2})$/;
/** The engine's form: the scan client's and 0488's pattern, word for word. */
const ENGINE_RE = /^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$/;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const isTimestamp = (s: unknown): s is string =>
  typeof s === 'string' && TIMESTAMP_RE.test(s) && Number.isFinite(Date.parse(s));

/**
 * 0488's summary, read strictly: { days, since, verdicts { clean, found,
 * unscannable, not_scanned }, rows [{ verdict, reason, count }] (at most 200),
 * newest_library_date, newest_engine, organizations_at_ceiling,
 * record_cap_days }. Null for anything else.
 */
export function readUploadScanSummary(data: unknown): UploadScanSummary | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const answer = data as Record<string, unknown>;
  const { days, since, verdicts: counted, rows } = answer;
  if (!isCount(days) || days < 1 || days > SUMMARY_MAX_DAYS) return null;
  if (!isTimestamp(since)) return null;
  if (typeof counted !== 'object' || counted === null || Array.isArray(counted)) return null;
  const verdicts = {} as Record<UploadScanCountVerdict, number>;
  for (const v of VERDICTS) {
    const n = (counted as Record<string, unknown>)[v];
    if (!isCount(n)) return null;
    verdicts[v] = n;
  }
  if (!Array.isArray(rows) || rows.length > SUMMARY_MAX_ROWS) return null;
  const reasons: UploadScanSummary['reasons'] = [];
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return null;
    const { verdict, reason, count } = row as Record<string, unknown>;
    if (!(VERDICTS as readonly unknown[]).includes(verdict)) return null;
    if (!isCount(count)) return null;
    if (reason !== null && !(typeof reason === 'string' && REASON_RE.test(reason))) return null;
    const v = verdict as UploadScanCountVerdict;
    if ((v === 'unscannable' || v === 'not_scanned') && typeof reason === 'string' && count > 0) {
      reasons.push({ verdict: v, reason, count });
    }
  }
  const newest = answer.newest_library_date;
  let newestLibraryDate: string | null = null;
  if (newest !== null) {
    if (!isTimestamp(newest)) return null;
    newestLibraryDate = new Date(Date.parse(newest)).toISOString();
  }
  const engine = answer.newest_engine;
  if (engine !== null && !(typeof engine === 'string' && ENGINE_RE.test(engine))) return null;
  const organizationsAtCeiling = answer.organizations_at_ceiling;
  const recordCapDays = answer.record_cap_days;
  if (!isCount(organizationsAtCeiling) || !isCount(recordCapDays)) return null;
  reasons.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return {
    days,
    verdicts,
    reasons,
    newestLibraryDate,
    newestEngine: engine,
    organizationsAtCeiling,
    recordCapDays,
  };
}

/** The card's view: the settings' state, and the record's summary while the scanner is set. */
export async function readUploadScanCard(): Promise<UploadScanCardView> {
  const settings = uploadScannerSettings(env);
  if (settings.state === 'off') return settings.refused ? { state: 'refused', refusal: settings.refused } : { state: 'off' };
  const record = await readSummary();
  return settings.state === 'misconfigured'
    ? { state: 'misconfigured', problem: settings.problem, record }
    : { state: 'on', record };
}

async function readSummary(): Promise<UploadScanRecordRead> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .rpc('upload_scan_summary', { p_days: UPLOAD_SCAN_CARD_DAYS })
      .abortSignal(AbortSignal.timeout(READ_BUDGET_MS));
    if (error) {
      const code = (error as { code?: unknown }).code;
      // 0488 not applied yet: the card says so; the scan path reports it.
      if (typeof code === 'string' && MISSING_FUNCTION_CODES.has(code)) return { state: 'not_available_yet' };
      await reportError(new Error('upload_scan_summary could not be read'), {
        tag: 'platform.upload-scans.summary',
        level: 'warning',
        extra: { code: typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code' },
      });
      return { state: 'unreadable' };
    }
    const summary = readUploadScanSummary(data);
    if (!summary) {
      await reportError(new Error('upload_scan_summary answered a shape this build does not take'), {
        tag: 'platform.upload-scans.summary',
        level: 'warning',
      });
      return { state: 'unreadable' };
    }
    return { state: 'read', summary };
  } catch {
    await reportError(new Error('upload_scan_summary could not be read'), {
      tag: 'platform.upload-scans.summary',
      level: 'warning',
      extra: { code: 'threw' },
    });
    return { state: 'unreadable' };
  }
}
