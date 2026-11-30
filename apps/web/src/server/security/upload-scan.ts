import 'server-only';

import { headers as currentHeaders } from 'next/headers';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import type { PrefixCapableBucket } from '@/lib/storage-object-prefix';
import { createAdminClient } from '@/lib/supabase/admin';
import { defer } from '@/server/services/lib/defer';

import type { SecurityEventHeaders } from './events';
import type { UploadSurface } from './upload-checks';
import {
  requestUploadScan,
  UPLOAD_SCAN_CEILING_BYTES,
  uploadScannerSettings,
  type UploadScanAnswer,
  type UploadScannerSettings,
} from './upload-scan-client';

/**
 * A STORED UPLOAD, SCANNED FOR KNOWN MALWARE, RECORD ONLY (part 6 of the
 * security tools, stage 6e-2; the scanner is stage 6e-1).
 *
 * After the app's own checks have passed a file and the file is in storage,
 * it is sent to the known-malware scanner from Next's after() (lib/defer.ts),
 * so the person never waits for it, and the answer is recorded for the
 * platform console. Nothing else: in this release nothing is blocked, held,
 * moved or deleted, the organization is told nothing and sees nothing, and
 * the upload's own answer is the one it always was.
 *
 * WHERE IT ATTACHES (UPLOAD_SCAN_COVERAGE below, pinned by
 * upload-checks.registry.guard.test.ts): the one upload check's two stored
 * finalizes (checkStoredUpload and checkStoredUploadSignature in
 * upload-checks.ts) schedule it themselves once they have passed an object;
 * the paths that hold the stored object themselves (the server wrote the
 * passed bytes, or read them from storage for the check) call
 * scanStoredUploadLater for it. A path whose file is
 * never kept as it was sent says why it is not sent.
 *
 * WHAT IS SENT: a signed link this server mints, with the storage client the
 * check itself read the object through, for the exact object that check
 * passed (its bucket and key; never a link or a path from a request), alive
 * UPLOAD_SCAN_LINK_SECONDS; and the object's own size as the most the scanner
 * may read. A file over 64 MiB is never sent.
 *
 * CEILINGS on the app's limiter (lib/rate-limit.ts, its database counter),
 * per UTC day: one organization's first, then everyone's, so an organization
 * past its own ceiling never uses up everyone's. A file past either, or when
 * the limiter cannot count (closed), is recorded as not scanned with the
 * ceiling's reason, and the console card shows those counts.
 *
 * NEVER IN THE WAY: not configured, nothing is scheduled at all. A scanner
 * that is slow, down, misconfigured, refuses or answers error is recorded as
 * not scanned with a reason. The scan is deferred, never awaited by the
 * upload, and everything in it is inside one try: anything thrown is reported
 * once, through the error reporter, in fixed words with the surface and the
 * step, never the error's own text (which could name a link or a path).
 *
 * THE RECORD (UploadScanRecord, exactly these fields; migration 0488's
 * record_upload_scan): the surface, the size, the verdict (clean, found,
 * unscannable, not_scanned), its reason, the signature's name, the engine's
 * version, the virus library's date, and the organization's id from the
 * caller's server-built context (for the platform's count of organizations
 * at their own ceiling; the summary the console reads never names one).
 * Never a file name, a path, a link or any byte of the file.
 *
 * BEFORE 0488 IS ON A DATABASE: with the two settings unset nothing here calls
 * its functions (the hook returns before scheduling). Set with the function
 * missing (42883, PGRST202), the write is reported once per process, in fixed
 * words, and nothing is thrown.
 */

/** The scanner's ceiling: a larger object is never sent (recorded not_scanned / too_large). */
export const UPLOAD_SCAN_MAX_BYTES = UPLOAD_SCAN_CEILING_BYTES;

/**
 * THE CEILINGS, per UTC day. The scanner's running cost was measured at 200
 * scans a day, so 200 is everyone's ceiling; one organization may use at most
 * a quarter of it, so at least four must be at their own ceiling before
 * everyone's is reached.
 */
export const UPLOAD_SCANS_PER_DAY = 200;
export const UPLOAD_SCANS_PER_ORGANIZATION_PER_DAY = 50;

/** How long the link the scanner fetches stays good: past the scanner's queue (30 s) and start-up wait. */
export const UPLOAD_SCAN_LINK_SECONDS = 60;

/**
 * The whole exchange with the scanner, from this side. Shorter than the
 * scanner's own 100 s deadline on purpose: after() lives inside the route's
 * own time limit (60 s on several upload routes), and a record must still be
 * written. A scan that takes longer is recorded not_scanned / no_answer.
 */
export const UPLOAD_SCAN_TIMEOUT_MS = 40_000;

/** The link's minting and the record's write, each. */
export const UPLOAD_SCAN_STEP_MS = 5_000;

const DAY_MS = 24 * 60 * 60_000;

export type UploadScanVerdict = 'clean' | 'found' | 'unscannable' | 'not_scanned';

/** Why a file was not scanned before anything was sent (the scanner's own reasons come from its answer). */
export type UploadScanNotSentReason =
  | 'misconfigured'
  | 'too_large'
  | 'organization_ceiling'
  | 'global_ceiling'
  | 'ceiling_unavailable'
  | 'link_failed';

/** One scanned (or not scanned) stored upload, as recorded. Nothing else is recorded. */
export interface UploadScanRecord {
  surface: UploadSurface;
  sizeBytes: number;
  verdict: UploadScanVerdict;
  /** unscannable: the scanner's reason; not_scanned: why; clean and found: null. */
  reason: string | null;
  /** found only: the matched signature's name. */
  signature: string | null;
  /** The engine's name and version, when the scanner gave it. */
  engine: string | null;
  /** The virus library's date (UTC, ISO), when the scanner gave it. */
  libraryDate: string | null;
  /**
   * The organization of the caller's server-built context (the same one its
   * ceiling counts), never a request's value. The database keeps none for an
   * organization that does not exist; no function returns it.
   */
  organizationId: string | null;
}

/** The record's fields, in order: the record guard holds the record, the write and this list to each other. */
export const UPLOAD_SCAN_RECORD_FIELDS = [
  'surface',
  'sizeBytes',
  'verdict',
  'reason',
  'signature',
  'engine',
  'libraryDate',
  'organizationId',
] as const satisfies ReadonlyArray<keyof UploadScanRecord>;

/**
 * HOW EACH UPLOAD SURFACE IS SCANNED (every surface of the one upload check,
 * typed as a complete record: a new surface does not compile without a line
 * here, and the registry guard checks each line against the code).
 *   - at_finalize: the check's own stored finalize schedules the scan.
 *   - in_file: the file named holds the stored object the check passed (it
 *     wrote the passed bytes itself, or read them from storage for the
 *     check) and calls scanStoredUploadLater for it.
 *   - not_sent: the file is never kept in storage as it was sent; why.
 */
export type UploadScanCoverage =
  | { how: 'at_finalize' }
  | { how: 'in_file'; file: string }
  | { how: 'not_sent'; why: string };

export const UPLOAD_SCAN_COVERAGE: Readonly<Record<UploadSurface, UploadScanCoverage>> = {
  item_photo: { how: 'at_finalize' },
  item_photo_thumb: { how: 'at_finalize' },
  avatar: { how: 'at_finalize' },
  org_logo: { how: 'at_finalize' },
  support_screenshot: { how: 'at_finalize' },
  procedure_video: { how: 'at_finalize' },
  procedure_poster: { how: 'at_finalize' },
  po_attachment: { how: 'at_finalize' },
  order_attachment: { how: 'at_finalize' },
  po_import_file: { how: 'in_file', file: 'server/services/po-imports.ts' },
  po_scan: { how: 'in_file', file: 'server/services/po-imports.ts' },
  cycle_count_scan: { how: 'in_file', file: 'app/api/cycle-counts/[id]/ai-scan/route.ts' },
  size_count_training: { how: 'in_file', file: 'server/services/size-counts.ts' },
  book_cover: { how: 'in_file', file: 'server/services/books-import.ts' },
  maintenance_photo: {
    how: 'not_sent',
    why: 'the finalize writes the server’s own re-encoded copy over the upload before the photo is recorded; the app keeps and serves only that copy, never the bytes the person sent',
  },
  exception_evidence: {
    how: 'not_sent',
    why: 'the finalize writes the server’s own re-encoded copy over the upload before the photo is recorded; the app keeps and serves only that copy, never the bytes the person sent',
  },
  order_signature: {
    how: 'not_sent',
    why: 'kept in the order’s own row as a small checked picture, never as an object in storage the scanner could fetch',
  },
  identify_photo: { how: 'not_sent', why: 'never stored: checked, handed to the model and dropped' },
  size_count_scan: { how: 'not_sent', why: 'never stored: checked, handed to the model and dropped' },
  isbn_file: { how: 'not_sent', why: 'never stored: checked, read for numbers and dropped' },
};

/** The storage call a scan needs: a signed link, from the same client the check read the object through. */
export type UploadScanStore = Pick<PrefixCapableBucket, 'createSignedUrl'>;

export interface StoredUploadScanJob {
  /** The storage client and bucket the object was checked (or written) through. */
  store: UploadScanStore;
  /** The object's key in that bucket: the one the check just passed, or the one the server just wrote. */
  path: string;
  /** The object's size as the check (or the write) knew it. */
  sizeBytes: number;
  surface: UploadSurface;
  /** The organization of the caller's server-built context: for its ceiling, and recorded with the scan. */
  organizationId: string | null;
  /** The request's headers, when the caller has them (for the platform token only). */
  headers?: SecurityEventHeaders | null;
}

/**
 * The scanner's settings now (lib/env.ts). An address whose host is not a
 * public name is treated as not configured (nothing is sent or recorded) and
 * reported once per process, in fixed words.
 */
function currentSettings(): UploadScannerSettings {
  const settings = uploadScannerSettings(env);
  if (settings.state === 'off' && settings.refused) {
    reportScanTroubleOnce('the scanner address is refused', { problem: settings.refused });
  }
  return settings;
}

/**
 * Schedules the scan of one stored object after the response. Returns at
 * once and never throws: not configured, nothing is scheduled at all.
 */
export function scanStoredUploadLater(job: StoredUploadScanJob): void {
  try {
    if (currentSettings().state === 'off') return;
    defer(() => runStoredUploadScan(job));
  } catch {
    // Scheduling can never be the upload's problem.
  }
}

/**
 * The scan itself (deferred by scanStoredUploadLater; exported for its
 * tests). Never throws: anything thrown is reported in fixed words.
 */
export async function runStoredUploadScan(job: StoredUploadScanJob): Promise<void> {
  let step = 'decide';
  try {
    const settings = currentSettings();
    if (settings.state === 'off') return;
    step = 'scan';
    const record = await scanRecordFor(job, settings);
    if (record.verdict === 'found') whenFoundInRecordMode(record);
    step = 'record';
    await writeUploadScanRecord(record);
  } catch (err) {
    reportScanTrouble('a scan step failed', { surface: job.surface, step, error: errorKind(err) });
  }
}

/**
 * THE PLACE A LATER RELEASE ACTS ON `found`. The design's `hold` mode (move
 * the file to Held files, stage 6b) is the owner's decision, to be brought to
 * him with this release's records; it is not built. In record mode a found
 * file is recorded and nothing is done with it: it stays where it was
 * uploaded, the organization is not told, the upload's answer was already
 * given.
 */
function whenFoundInRecordMode(_record: UploadScanRecord): void {
  // Record mode: nothing is done with the file.
}

/** The record for one object: everything up to the scanner's answer. */
async function scanRecordFor(
  job: StoredUploadScanJob,
  settings: Exclude<UploadScannerSettings, { state: 'off' }>,
): Promise<UploadScanRecord> {
  const notScanned = (reason: string, from?: UploadScanAnswer): UploadScanRecord => ({
    surface: job.surface,
    sizeBytes: job.sizeBytes,
    verdict: 'not_scanned',
    reason,
    signature: null,
    engine: from?.engine ?? null,
    libraryDate: from?.libraryDate ?? null,
    organizationId: job.organizationId,
  });
  if (settings.state === 'misconfigured') return notScanned('misconfigured');
  if (!(Number.isSafeInteger(job.sizeBytes) && job.sizeBytes >= 1 && job.sizeBytes <= UPLOAD_SCAN_MAX_BYTES)) {
    return notScanned('too_large');
  }
  const ceiling = await pastCeiling(job.organizationId);
  if (ceiling) return notScanned(ceiling);
  const link = await mintLink(job.store, job.path);
  if (!link) return notScanned('link_failed');
  const answer = await requestUploadScan({
    settings,
    link,
    maxBytes: job.sizeBytes,
    trustedSourceToken: await trustedSourceToken(job.headers ?? null),
    timeoutMs: UPLOAD_SCAN_TIMEOUT_MS,
  });
  const base = { surface: job.surface, sizeBytes: job.sizeBytes, organizationId: job.organizationId };
  switch (answer.verdict) {
    case 'clean':
      return { ...base, verdict: 'clean', reason: null, signature: null, engine: answer.engine, libraryDate: answer.libraryDate };
    case 'found':
      return {
        ...base,
        verdict: 'found',
        reason: null,
        signature: answer.signature,
        engine: answer.engine,
        libraryDate: answer.libraryDate,
      };
    case 'unscannable':
      return {
        ...base,
        verdict: 'unscannable',
        reason: answer.reason,
        signature: null,
        engine: answer.engine,
        libraryDate: answer.libraryDate,
      };
    default:
      return notScanned(answer.reason, answer);
  }
}

/** The UTC day, for the ceilings' keys. */
function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * The ceilings, the organization's first: an organization past its own never
 * counts against everyone's. Closed: a limiter that cannot count sends nothing.
 */
async function pastCeiling(
  organizationId: string | null,
): Promise<'organization_ceiling' | 'global_ceiling' | 'ceiling_unavailable' | null> {
  const day = utcDay(Date.now());
  const org = await checkRateLimit(
    `upload-scan:org:${organizationId ?? 'none'}:${day}`,
    UPLOAD_SCANS_PER_ORGANIZATION_PER_DAY,
    DAY_MS,
    'closed',
  );
  if (org.failed) return 'ceiling_unavailable';
  if (!org.allowed) return 'organization_ceiling';
  const all = await checkRateLimit(`upload-scan:all:${day}`, UPLOAD_SCANS_PER_DAY, DAY_MS, 'closed');
  if (all.failed) return 'ceiling_unavailable';
  if (!all.allowed) return 'global_ceiling';
  return null;
}

/**
 * A signed link to the object, minted here, now, for the scanner alone. Null
 * when storage refuses (the object is gone), does not answer in time, or
 * answers a link that is not our own storage's signed-object link.
 */
async function mintLink(store: UploadScanStore, path: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answered = await Promise.race([
      store.createSignedUrl(path, UPLOAD_SCAN_LINK_SECONDS),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), UPLOAD_SCAN_STEP_MS);
      }),
    ]);
    const link = answered && !answered.error ? answered.data?.signedUrl : null;
    return typeof link === 'string' && isOurSignedLink(link) ? link : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A link to an object of our own storage's signed-object route, and nothing else. */
export function isOurSignedLink(link: string): boolean {
  try {
    const url = new URL(link);
    const storage = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
    return (
      url.origin === storage.origin &&
      url.username === '' &&
      url.password === '' &&
      url.hash === '' &&
      url.pathname.startsWith('/storage/v1/object/sign/')
    );
  } catch {
    return false;
  }
}

/**
 * This deployment's platform token, for the scanner project's Trusted
 * Sources: the request's own x-vercel-oidc-token (the platform sets it), else
 * the build's VERCEL_OIDC_TOKEN, else none. Never logged; sent only to the
 * scanner's own address.
 */
async function trustedSourceToken(given: SecurityEventHeaders | null): Promise<string | null> {
  let token: string | null = null;
  try {
    const source = given ?? (await currentHeaders());
    token = source.get('x-vercel-oidc-token');
  } catch {
    token = null;
  }
  token ??= process.env.VERCEL_OIDC_TOKEN ?? null;
  return token && /^[A-Za-z0-9._-]{1,8192}$/.test(token) ? token : null;
}

/** A function the database does not have yet (Postgres, then PostgREST's schema cache): 0488 not applied. */
const MISSING_FUNCTION_CODES: ReadonlySet<string> = new Set(['42883', 'PGRST202']);

/**
 * Writes the record (migration 0488's `record_upload_scan`, service role
 * only), exactly the record's fields. It answers true when the row was
 * written; false when it was refused (a surface or size out of its rule) or
 * the day's bound of the record was reached. Never retried, never the
 * upload's problem: the function missing is reported once per process, a
 * row not kept once per process, any other failure at most once a while;
 * each in fixed words with the surface (and a failure's code), nothing else.
 */
export async function writeUploadScanRecord(record: UploadScanRecord): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .rpc('record_upload_scan', {
      p_surface: record.surface,
      p_size_bytes: record.sizeBytes,
      p_verdict: record.verdict,
      p_reason: record.reason,
      p_signature: record.signature,
      p_engine: record.engine,
      p_library_date: record.libraryDate,
      p_organization_id: record.organizationId,
    })
    .abortSignal(AbortSignal.timeout(UPLOAD_SCAN_STEP_MS));
  if (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && MISSING_FUNCTION_CODES.has(code)) {
      reportScanTroubleOnce('the scan record is not available yet', { surface: record.surface, code });
      return;
    }
    reportScanTrouble('a scan record was not written', {
      surface: record.surface,
      code: typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code',
    });
    return;
  }
  if (data !== true) reportScanTroubleOnce('a scan record was not kept', { surface: record.surface });
}

/** An error's kind for a report: its class name, when it is a plain word, never its text. */
function errorKind(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'unknown';
}

/**
 * At most one report a while per kind of trouble and instance, or once per
 * process for the kinds that stay true until a release or a migration
 * changes them (the state on globalThis, as upload-checks.ts keeps its own,
 * so every bundled copy shares it). Sent, never awaited.
 */
const SCAN_REPORT_GAP_MS = 10 * 60_000;
const UPLOAD_SCAN_STATE = Symbol.for('stockpilot.upload-scan.state.v2');
interface ScanReportState {
  lastReport: Map<string, number>;
  reportedOnce: Set<string>;
}
const reportState: ScanReportState = ((globalThis as { [UPLOAD_SCAN_STATE]?: ScanReportState })[
  UPLOAD_SCAN_STATE
] ??= { lastReport: new Map(), reportedOnce: new Set() });

function sendScanReport(what: string, extra: Record<string, string>): void {
  void reportError(new Error(`upload scan: ${what}`), { tag: 'upload-scan', level: 'warning', extra }).catch(
    () => undefined,
  );
}

function reportScanTrouble(what: string, extra: Record<string, string>): void {
  try {
    const now = Date.now();
    if (now - (reportState.lastReport.get(what) ?? Number.NEGATIVE_INFINITY) < SCAN_REPORT_GAP_MS) return;
    reportState.lastReport.set(what, now);
    sendScanReport(what, extra);
  } catch {
    // A report that cannot be sent changes nothing.
  }
}

function reportScanTroubleOnce(what: string, extra: Record<string, string>): void {
  try {
    if (reportState.reportedOnce.has(what)) return;
    reportState.reportedOnce.add(what);
    sendScanReport(what, extra);
  } catch {
    // A report that cannot be sent changes nothing.
  }
}

/** For tests: forget which reports were sent and when. */
export function resetUploadScanReportsForTests(): void {
  reportState.lastReport.clear();
  reportState.reportedOnce.clear();
}
