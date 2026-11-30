import 'server-only';

import { createHmac } from 'node:crypto';

/**
 * THE KNOWN-MALWARE SCANNER'S CLIENT (part 6 of the security tools, stage
 * 6e-2). The scanner is a service of our own (apps/scanner on its branch,
 * README "The contract"): this server sends it a short-lived signed link to
 * ONE object in our storage and the most bytes it may read, and it answers
 * clean, found, unscannable or error. This module builds and signs that
 * request, sends it, and reads the answer; it decides nothing about a file
 * and records nothing (server/security/upload-scan.ts does both).
 *
 * THE SETTINGS come only from the app's settings (lib/env.ts):
 * UPLOAD_SCANNER_URL, the scanner's https address, and UPLOAD_SCANNER_SECRET,
 * the secret it shares with this server. Neither set: the feature is off and
 * nothing is sent. One set, or a value that cannot be used (an address that is
 * not https, carries a user, a query or a path; a short secret): misconfigured,
 * and every file is recorded as not scanned. Nothing here throws on a value.
 *
 * THE REQUEST: POST <address>/scan with the JSON body { url, max_bytes } and
 * the header X-Scan-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
 * "<t>." + the exact body bytes>, the scanner's own rule (scanlib.sign); it
 * refuses a stamp more than 60 s from its clock. Redirects are never followed.
 * One deadline covers the whole exchange, the answer's body included.
 *
 * THE ANSWER is read strictly. Only an answer of the contract's exact shape is
 * clean, found or unscannable; anything else is `error` with a reason of this
 * module's own: no answer in time, the scanner not reached, a redirect, a
 * refusal (404, or the platform's own 401 or 403), another status, or an
 * answer that is not the contract's (too long, not JSON, an unknown key, an
 * unknown verdict or reason, a found without a signature name, a status that
 * does not go with its verdict). Never clean by default.
 *
 * NEVER LOGGED, never put in an error or a report: the link (it names the
 * object and carries its token), the object's path, a file name, the secret,
 * the signature header and the platform token. Nothing here logs at all.
 */

/** The scanner refuses anything larger, and the app sends nothing larger (README "Limits"). */
export const UPLOAD_SCAN_CEILING_BYTES = 64 * 1024 * 1024;

/** The scanner's answers are a few hundred bytes; an answer past this is not the contract's. */
export const UPLOAD_SCAN_ANSWER_MAX_BYTES = 16 * 1024;

/** The scanner's own rules for its secret (scanlib.check_secret), less its placeholder words. */
export const UPLOAD_SCANNER_SECRET_MIN_LENGTH = 32;
export const UPLOAD_SCANNER_SECRET_MIN_DISTINCT = 10;

/** The header the scanner checks. */
export const UPLOAD_SCAN_SIGNATURE_HEADER = 'x-scan-signature';
/**
 * The platform header that takes a request from this project through the
 * scanner project's Deployment Protection (Trusted Sources; README
 * "Deploying on Vercel"). Sent only when this deployment has a token.
 */
export const UPLOAD_SCAN_TRUSTED_SOURCE_HEADER = 'x-vercel-trusted-oidc-idp-token';

/** The scanner's `unscannable` reasons (scanlib.UNSCANNABLE_REASONS): the app relies on these exact words. */
export const UPLOAD_SCAN_UNSCANNABLE_REASONS = [
  'limit_max_file_size',
  'limit_max_scan_size',
  'limit_max_recursion',
  'limit_max_files',
  'limit_max_scan_time',
  'limit_other',
  'too_large',
  'encrypted',
  'engine_heuristic',
  'type_not_supported',
  'trailing_data',
  'image_unreadable',
  'media_unreadable',
  'metadata_too_large',
  'embedded_object',
  'embedded_data_uri',
  'macros',
  'engine_partial_read',
  'archive_unreadable',
  'archive_format_not_supported',
  'archive_member_too_large',
  'archive_too_large',
  'too_many_members',
  'archive_too_deep',
  'pdf_structure',
  'pdf_length_mismatch',
  'pdf_filter_ambiguous',
  'pdf_filter_not_supported',
  'pdf_filter_error',
  'pdf_stream_not_read',
  'pdf_javascript',
  'pdf_xfa',
  'pdf_too_many_objects',
  'walk_budget',
] as const;
export type UploadScanUnscannableReason = (typeof UPLOAD_SCAN_UNSCANNABLE_REASONS)[number];

/** The scanner's `error` reasons that come with HTTP 200 (README "Answers"). */
const ERROR_REASONS_200 = [
  'fetch_failed',
  'fetch_status',
  'redirect',
  'timeout',
  'engine_error',
  'url_refused',
] as const;
/** The four that come with another status, and that status. */
const ERROR_REASONS_OTHER: Readonly<Record<string, number>> = {
  engine_not_ready: 503,
  library_stale: 503,
  busy: 503,
  bad_request: 400,
};

/** The scanner's `error` reasons (scanlib.ERROR_REASONS). */
export const UPLOAD_SCAN_SCANNER_ERROR_REASONS = [
  ...ERROR_REASONS_200,
  ...(Object.keys(ERROR_REASONS_OTHER) as Array<'engine_not_ready' | 'library_stale' | 'busy' | 'bad_request'>),
] as const;

/** This client's own reasons for an `error`: the exchange, not the file. */
export const UPLOAD_SCAN_CLIENT_ERROR_REASONS = [
  // No whole answer within the deadline.
  'no_answer',
  // The scanner could not be reached (a network or TLS failure).
  'unreachable',
  // The scanner's address answered with a redirect; never followed.
  'scanner_redirect',
  // 404 (the scanner's answer to a request it does not accept) or the platform's 401 or 403.
  'scanner_refused',
  // Any other status.
  'scanner_status',
  // An answer that is not the contract's.
  'bad_answer',
] as const;

export type UploadScanErrorReason =
  | (typeof UPLOAD_SCAN_SCANNER_ERROR_REASONS)[number]
  | (typeof UPLOAD_SCAN_CLIENT_ERROR_REASONS)[number];

/** What the scanner said about one object, as this server takes it. */
export type UploadScanAnswer =
  | { verdict: 'clean'; engine: string; libraryDate: string }
  | { verdict: 'found'; signature: string; engine: string; libraryDate: string }
  | { verdict: 'unscannable'; reason: UploadScanUnscannableReason; engine: string; libraryDate: string }
  | { verdict: 'error'; reason: UploadScanErrorReason; engine: string | null; libraryDate: string | null };

// ── Settings ────────────────────────────────────────────────────────────────

export type UploadScannerProblem =
  | 'address_missing'
  | 'secret_missing'
  | 'address_unusable'
  | 'address_not_https'
  | 'secret_too_weak';

export type UploadScannerSettings =
  | { state: 'off' }
  | { state: 'misconfigured'; problem: UploadScannerProblem }
  /** `endpoint`: the scanner's /scan, built from the address's origin. */
  | { state: 'on'; endpoint: string; secret: string };

/**
 * The scanner's settings, from the app's settings (`source` is lib/env.ts's
 * env, or a test's own values). Never throws.
 */
export function uploadScannerSettings(source: {
  UPLOAD_SCANNER_URL?: string | null;
  UPLOAD_SCANNER_SECRET?: string | null;
}): UploadScannerSettings {
  const address = typeof source.UPLOAD_SCANNER_URL === 'string' ? source.UPLOAD_SCANNER_URL.trim() : '';
  const secret = typeof source.UPLOAD_SCANNER_SECRET === 'string' ? source.UPLOAD_SCANNER_SECRET.trim() : '';
  if (address === '' && secret === '') return { state: 'off' };
  if (address === '') return { state: 'misconfigured', problem: 'address_missing' };
  if (secret === '') return { state: 'misconfigured', problem: 'secret_missing' };
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { state: 'misconfigured', problem: 'address_unusable' };
  }
  if (url.protocol !== 'https:') return { state: 'misconfigured', problem: 'address_not_https' };
  // Only an origin (a trailing slash is allowed): no user, no query, no fragment, no path.
  if (
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    (url.pathname !== '/' && url.pathname !== '') ||
    address.includes('?') ||
    address.includes('#') ||
    url.hostname === ''
  ) {
    return { state: 'misconfigured', problem: 'address_unusable' };
  }
  if (!secretUsable(secret)) return { state: 'misconfigured', problem: 'secret_too_weak' };
  return { state: 'on', endpoint: `${url.origin}/scan`, secret };
}

/** Printable ASCII, long enough and varied enough (the scanner's own start-up rule). */
function secretUsable(secret: string): boolean {
  if (secret.length < UPLOAD_SCANNER_SECRET_MIN_LENGTH) return false;
  for (let i = 0; i < secret.length; i += 1) {
    const c = secret.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return new Set(secret).size >= UPLOAD_SCANNER_SECRET_MIN_DISTINCT;
}

// ── The request ─────────────────────────────────────────────────────────────

/** The X-Scan-Signature value for `body` at `unixSeconds` (scanlib.sign). */
export function signScanRequest(secret: string, body: string, unixSeconds: number): string {
  const stamp = String(Math.floor(unixSeconds));
  const mac = createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(`${stamp}.`, 'utf8'))
    .update(Buffer.from(body, 'utf8'))
    .digest('hex');
  return `t=${stamp},v1=${mac}`;
}

export interface UploadScanRequest {
  settings: Extract<UploadScannerSettings, { state: 'on' }>;
  /** The signed link to the one object, minted by this server for it. */
  link: string;
  /** The most bytes the scanner may read: the object's own size. */
  maxBytes: number;
  /** This deployment's platform token for Trusted Sources, or null. */
  trustedSourceToken: string | null;
  /** The whole exchange's deadline. */
  timeoutMs: number;
  /** For tests: the fetch to use and the clock (milliseconds since the epoch). */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Asks the scanner about one object. Never throws, never follows a redirect,
 * never reads more than UPLOAD_SCAN_ANSWER_MAX_BYTES of an answer, and
 * answers by `timeoutMs` at the latest (the timer aborts the request and its
 * body read alike).
 */
export async function requestUploadScan(req: UploadScanRequest): Promise<UploadScanAnswer> {
  const fetchImpl = req.fetchImpl ?? fetch;
  const now = req.now ?? Date.now;
  const body = JSON.stringify({ url: req.link, max_bytes: req.maxBytes });
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [UPLOAD_SCAN_SIGNATURE_HEADER]: signScanRequest(req.settings.secret, body, now() / 1000),
  };
  if (req.trustedSourceToken) headers[UPLOAD_SCAN_TRUSTED_SOURCE_HEADER] = req.trustedSourceToken;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<UploadScanAnswer>((resolve) => {
    timer = setTimeout(
      () => {
        controller.abort();
        resolve(clientError('no_answer'));
      },
      Math.max(0, req.timeoutMs),
    );
  });
  try {
    return await Promise.race([exchange(fetchImpl, req.settings.endpoint, body, headers, controller.signal), late]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function clientError(reason: (typeof UPLOAD_SCAN_CLIENT_ERROR_REASONS)[number]): UploadScanAnswer {
  return { verdict: 'error', reason, engine: null, libraryDate: null };
}

async function exchange(
  fetchImpl: typeof fetch,
  endpoint: string,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<UploadScanAnswer> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      body,
      headers,
      redirect: 'manual',
      cache: 'no-store',
      signal,
    });
  } catch {
    return clientError(signal.aborted ? 'no_answer' : 'unreachable');
  }
  // An opaque redirect (a browser-style fetch) or a 3xx: never followed.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    await discard(res);
    return clientError('scanner_redirect');
  }
  if (res.status === 404 || res.status === 401 || res.status === 403) {
    await discard(res);
    return clientError('scanner_refused');
  }
  if (res.status !== 200 && res.status !== 400 && res.status !== 503) {
    await discard(res);
    return clientError('scanner_status');
  }
  const type = res.headers.get('content-type') ?? '';
  if (!/^application\/json(\s*;.*)?$/i.test(type.trim())) {
    await discard(res);
    return clientError('bad_answer');
  }
  const text = await readCapped(res, UPLOAD_SCAN_ANSWER_MAX_BYTES);
  if (text === null) return clientError(signal.aborted ? 'no_answer' : 'bad_answer');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return clientError('bad_answer');
  }
  return readScanAnswer(res.status, parsed) ?? clientError('bad_answer');
}

/** A body nothing will read: let it go. */
async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Nothing more is wanted from it either way.
  }
}

/** The body as UTF-8 text, or null when it is longer than `cap` or could not be read. */
async function readCapped(res: Response, cap: number): Promise<string | null> {
  const stated = res.headers.get('content-length');
  if (stated !== null && !(Number(stated) <= cap)) {
    await discard(res);
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return null;
  }
}

// ── The answer ──────────────────────────────────────────────────────────────

const ANSWER_KEYS = new Set(['verdict', 'signature', 'reason', 'heuristic', 'bytes', 'ms', 'engine', 'db']);
const DB_KEYS = new Set(['main', 'daily', 'bytecode', 'date', 'age_days']);
/** An engine's name and version, as clamd's VERSION reply starts ("ClamAV 1.4.6"). */
const ENGINE_RE = /^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$/;
/** A signature or heuristic name as the engine prints them ("Win.Test.EICAR_HDB-1"). */
const SIGNATURE_RE = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/;
/** The library's date as the scanner writes it (UTC, to the second). */
const LIBRARY_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The library's date, when `db` is the contract's object; undefined when it is not. */
function libraryDateOf(db: unknown): string | null | undefined {
  if (db === null) return null;
  if (!isPlainObject(db)) return undefined;
  for (const key of Object.keys(db)) if (!DB_KEYS.has(key)) return undefined;
  if (!isCount(db.main) || !isCount(db.daily) || !isCount(db.bytecode)) return undefined;
  if (typeof db.age_days !== 'number' || !Number.isFinite(db.age_days)) return undefined;
  if (typeof db.date !== 'string' || !LIBRARY_DATE_RE.test(db.date)) return undefined;
  if (!Number.isFinite(Date.parse(db.date))) return undefined;
  return db.date;
}

/**
 * The contract's answer, or null when `body` is anything else (the caller
 * answers `error` / bad_answer). `status` must be the one that goes with the
 * verdict and reason: 200 for every answer but bad_request (400) and
 * engine_not_ready, library_stale and busy (503).
 */
export function readScanAnswer(status: number, body: unknown): UploadScanAnswer | null {
  if (!isPlainObject(body)) return null;
  for (const key of Object.keys(body)) if (!ANSWER_KEYS.has(key)) return null;
  const { verdict, signature, reason, heuristic, bytes, ms, engine, db } = body;
  if (verdict === 'error') {
    if (typeof reason !== 'string') return null;
    const otherStatus = Object.prototype.hasOwnProperty.call(ERROR_REASONS_OTHER, reason)
      ? ERROR_REASONS_OTHER[reason]
      : undefined;
    const known = otherStatus !== undefined || (ERROR_REASONS_200 as readonly string[]).includes(reason);
    if (!known || status !== (otherStatus ?? 200)) return null;
    if (signature !== undefined || heuristic !== undefined) return null;
    if (bytes !== undefined && !isCount(bytes)) return null;
    if (ms !== undefined && !isCount(ms)) return null;
    if (engine !== undefined && engine !== null && !(typeof engine === 'string' && ENGINE_RE.test(engine))) {
      return null;
    }
    const libraryDate = db === undefined ? null : libraryDateOf(db);
    if (libraryDate === undefined) return null;
    return {
      verdict: 'error',
      reason: reason as UploadScanErrorReason,
      engine: typeof engine === 'string' ? engine : null,
      libraryDate,
    };
  }

  // A verdict about the file: always 200, with the counts, the engine and the library.
  if (status !== 200) return null;
  if (!isCount(bytes) || !isCount(ms)) return null;
  if (typeof engine !== 'string' || !ENGINE_RE.test(engine)) return null;
  const libraryDate = libraryDateOf(db);
  if (typeof libraryDate !== 'string') return null;

  if (verdict === 'clean') {
    if (signature !== undefined || reason !== undefined || heuristic !== undefined) return null;
    return { verdict: 'clean', engine, libraryDate };
  }
  if (verdict === 'found') {
    if (typeof signature !== 'string' || !SIGNATURE_RE.test(signature)) return null;
    if (reason !== undefined || heuristic !== undefined) return null;
    return { verdict: 'found', signature, engine, libraryDate };
  }
  if (verdict === 'unscannable') {
    if (typeof reason !== 'string' || !(UPLOAD_SCAN_UNSCANNABLE_REASONS as readonly string[]).includes(reason)) {
      return null;
    }
    if (signature !== undefined) return null;
    // A heuristic's name comes only with engine_heuristic (it is read, never kept).
    if (heuristic !== undefined) {
      if (reason !== 'engine_heuristic' || typeof heuristic !== 'string' || !SIGNATURE_RE.test(heuristic)) {
        return null;
      }
    }
    return { verdict: 'unscannable', reason: reason as UploadScanUnscannableReason, engine, libraryDate };
  }
  return null;
}
