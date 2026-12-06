import { toRouteTemplate } from '@/lib/perf/route-template';

/**
 * What /api/csp-report keeps of a browser's Content Security Policy report
 * (docket B17, step 1): the directive, the blocked host, the route pattern
 * and a count; and, since step 2, for a block of one of our own files, its
 * coarse path class (`/_next/static`, `/ingest` or `other`). Nothing else of a report is read past its shape: never the
 * page's full address or query, never an id in its path, never the blocked
 * address's path or query, never the script sample, the source file, the
 * referrer or the policy text (which carries the page's nonce).
 *
 * Two report formats arrive, by how the policy names the endpoint:
 *   - `report-uri` (Firefox, Safari, older Chrome): Content-Type
 *     application/csp-report, body `{"csp-report": {...}}`, one report, with
 *     hyphenated keys (`document-uri`, `effective-directive`, `blocked-uri`);
 *   - `report-to` (Chrome and Edge, by the Reporting API): Content-Type
 *     application/reports+json, body an array of
 *     `{"type": "csp-violation", "url": ..., "body": {...}}`, camelCase keys
 *     (`documentURL`, `effectiveDirective`, `blockedURL`), several per post.
 */

/** The log tag of every kept report: `vercel logs --query csp-report` finds them. */
export const CSP_REPORT_TAG = 'csp-report';

/**
 * The largest report body read, in bytes. A post over it is dropped whole.
 * Every report carries the policy text (about 1.2 KB), so a browser's batch
 * of 20 is some 30 KB: 64 KB holds one with room to spare.
 */
export const CSP_REPORT_BODY_LIMIT = 64 * 1024;

/** The most reports read from one post; the rest of a longer batch is ignored. */
export const CSP_REPORTS_PER_POST = 20;

/** The Content-Types a browser sends reports with (and plain JSON). */
const REPORT_CONTENT_TYPES = ['application/csp-report', 'application/reports+json', 'application/json'];

/** True when `contentType` (a Content-Type header value) is one a report comes with. */
export function isCspReportContentType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const type = contentType.split(';', 1)[0]!.trim().toLowerCase();
  return REPORT_CONTENT_TYPES.includes(type);
}

/** One report, reduced to what is kept. */
export interface CspReportLine {
  /** The directive that would have blocked it, e.g. `script-src-elem`. */
  directive: string;
  /** What was blocked: a host (`js.example.com`, with its port when it has one), a keyword (`inline`, `eval`) or a scheme (`data`, `chrome-extension`). */
  blocked: string;
  /**
   * Only when what was blocked is one of our own files (the page's own
   * origin: same scheme, host and port): its path class, `/_next/static`,
   * `/ingest` or `other` (pathClassOf). Never the file's name or query.
   * Absent for another host, a keyword or a scheme.
   */
  path?: SameOriginPathClass;
  /** The page's route pattern, e.g. `/dashboard/inventory/[id]`. */
  route: string;
}

/** What is kept of the path of a blocked file of our own (B17 step 2). */
export type SameOriginPathClass = '/_next/static' | '/ingest' | 'other';

/** A directive name has this shape (`script-src-elem`, `worker-src`); anything else is `unknown`. */
const DIRECTIVE_RE = /^[a-z][a-z-]{0,39}$/;

/** The words a browser puts in place of an address for what it blocked. */
const BLOCKED_KEYWORDS = new Set([
  'inline',
  'eval',
  'wasm-eval',
  'trusted-types-policy',
  'trusted-types-sink',
  'self',
  'data',
  'blob',
  'about',
]);

/** A scheme's name, kept when an address is not http(s) or ws(s): never what follows it. */
const SCHEME_RE = /^[a-z][a-z0-9+.-]{0,31}$/;

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

/** `script-src-elem 'self' ...` (an old violated-directive) and `script-src-elem` both answer `script-src-elem`. */
export function directiveOf(raw: unknown): string {
  const value = str(raw, 4096);
  if (value === null) return 'unknown';
  const name = value.trim().split(/\s+/, 1)[0]!.toLowerCase();
  return DIRECTIVE_RE.test(name) ? name : 'unknown';
}

/**
 * The host of a blocked address (with its port), never its path or query; a
 * browser keyword as it is; otherwise the address's scheme alone (an
 * extension's address names the extension after its scheme, which is not
 * kept).
 */
export function blockedOf(raw: unknown): string {
  const value = str(raw, 4096)?.trim();
  if (!value) return 'unknown';
  const lower = value.toLowerCase();
  if (BLOCKED_KEYWORDS.has(lower)) return lower;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'unknown';
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'http' || scheme === 'https' || scheme === 'ws' || scheme === 'wss') {
    return url.host.length > 0 && url.host.length <= 255 ? url.host.toLowerCase() : 'unknown';
  }
  return SCHEME_RE.test(scheme) ? scheme : 'unknown';
}

/**
 * The path class of a blocked address when it is on the page's own origin
 * (same scheme, host and port as `rawDocument`), else null. Next.js's build
 * files are `/_next/static/...`, PostHog's scripts come through `/ingest/...`
 * (app/ingest/[...path]/route.ts), anything else is `other`. Only the class
 * is returned: the file's name, the rest of its path and its query never are.
 */
export function pathClassOf(rawBlocked: unknown, rawDocument: unknown): SameOriginPathClass | null {
  const blocked = str(rawBlocked, 4096)?.trim();
  const document = str(rawDocument, 4096)?.trim();
  if (!blocked || !document) return null;
  let b: URL;
  let d: URL;
  try {
    b = new URL(blocked);
    d = new URL(document);
  } catch {
    return null;
  }
  if (b.protocol !== 'http:' && b.protocol !== 'https:') return null;
  if (b.origin !== d.origin) return null;
  const path = b.pathname;
  if (path.startsWith('/_next/static/')) return '/_next/static';
  if (path === '/ingest' || path.startsWith('/ingest/')) return '/ingest';
  return 'other';
}

/** One kept report: `path` set only for a block on the page's own origin. */
function lineOf(directive: unknown, blocked: unknown, documentUrl: unknown): CspReportLine {
  const path = pathClassOf(blocked, documentUrl);
  return {
    directive: directiveOf(directive),
    blocked: blockedOf(blocked),
    ...(path === null ? {} : { path }),
    route: routeOf(documentUrl),
  };
}

/** The most segments, and characters, of a logged route pattern. */
export const ROUTE_SEGMENTS = 8;
export const ROUTE_LENGTH = 200;
const MORE = '/[more]';

/**
 * The route pattern of the page a report came from: lib/perf/route-template.ts's
 * template (query, fragment and host dropped, every segment that is not a
 * route folder's shape an `[id]`, a link's token a `[token]`), cut to its
 * first ROUTE_SEGMENTS segments and ROUTE_LENGTH characters, with `/[more]`
 * in place of what was cut (a posted address can be any length). A page made
 * from a blob: or about: address (a print window a signed-in page opened)
 * answers its scheme.
 */
export function routeOf(raw: unknown): string {
  const value = str(raw, 4096)?.trim();
  if (!value) return '/[unknown]';
  const lower = value.toLowerCase();
  if (lower.startsWith('blob:')) return 'blob:';
  if (lower.startsWith('about:')) return 'about:';
  if (!/^https?:\/\//.test(lower)) return '/[unknown]';
  const segments = toRouteTemplate(value).split('/').filter(Boolean);
  let route = '';
  let kept = 0;
  for (const segment of segments) {
    const tooLong = route.length + 1 + segment.length > ROUTE_LENGTH - MORE.length;
    if (kept === ROUTE_SEGMENTS || tooLong) break;
    route += `/${segment}`;
    kept += 1;
  }
  if (kept < segments.length) route += MORE;
  return route === '' ? '/' : route;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The reports in a parsed body, reduced, at most CSP_REPORTS_PER_POST of
 * them. An empty list for anything that is not one of the two formats; an
 * entry of a batch that is not a csp-violation is skipped.
 */
export function cspReportsOf(body: unknown): CspReportLine[] {
  const single = asRecord(asRecord(body)?.['csp-report']);
  if (single !== null) {
    return [
      lineOf(
        single['effective-directive'] ?? single['violated-directive'],
        single['blocked-uri'],
        single['document-uri'],
      ),
    ];
  }
  if (!Array.isArray(body)) return [];
  const lines: CspReportLine[] = [];
  for (const entry of body.slice(0, CSP_REPORTS_PER_POST)) {
    const report = asRecord(entry);
    if (report === null || report.type !== 'csp-violation') continue;
    const inner = asRecord(report.body);
    if (inner === null) continue;
    lines.push(
      lineOf(inner.effectiveDirective ?? inner.violatedDirective, inner.blockedURL, inner.documentURL ?? report.url),
    );
  }
  return lines;
}

/** A line to log: one directive, blocked host and route, and how many reports it stands for. */
export interface CspReportCount extends CspReportLine {
  count: number;
}

/** The rate limiter's answer, as recordCspReports reads it (lib/rate-limit.ts). */
export interface CspLimiterAnswer {
  allowed: boolean;
  resetAt: number;
  /** The limiter could not count (closed mode then answers allowed false). */
  failed?: true;
}

/**
 * THE TALLY: how one instance keeps the log, and its database calls, small.
 *
 *   KINDS. Reports of one directive, blocked host and route are one kind,
 *   counted in memory. A kind is DUE when this instance has not logged it in
 *   the last LOG_EVERY_MS; its line carries every report counted since its
 *   last line. At most MAX_KINDS kinds are held: a new kind past that pushes
 *   out the one seen least recently, never the rest, so a flood of new kinds
 *   cannot wipe the counts of kinds that keep coming.
 *
 *   PER POST. At most LINES_PER_POST due kinds are taken from one post; the
 *   rest stay due for a later post. A post with nothing due is only counted:
 *   no limiter call, no line.
 *
 *   THE LIMITER. A post with something due asks the rate limiter once (the
 *   caller's `askLimiter`: per address, fail closed). Before it does, the
 *   kinds it took are marked, so a second post of the same kind that arrives
 *   while the first waits only counts (no second call, no line of count 0).
 *   Only an allowed answer logs a line and starts the kind's
 *   LOG_EVERY_MS: a refused, failed or skipped call leaves the kind due and
 *   its count growing, so one refused sender cannot hide a kind others send.
 *
 *   BOUNDS ON THE CALLS, per instance, with no database call when they say
 *   no (the post is dropped, its reports still counted):
 *     - at most LIMITER_CALLS_PER_MINUTE calls a minute, every call counted
 *       whatever it answered;
 *     - after a FAILED answer (the limiter could not count: a database
 *       incident), no call for FAILED_COOL_OFF_MS;
 *     - an address the limiter REFUSED is not asked about again until the
 *       limiter's window for it ends (held for at most MAX_REFUSED_ADDRESSES
 *       addresses, the oldest let go first).
 *   So one instance writes at most LIMITER_CALLS_PER_MINUTE x LINES_PER_POST
 *   lines a minute, and one address at most its limit x LINES_PER_POST per
 *   window (route.ts). A count still held when the instance stops is lost:
 *   these are samples, not a ledger.
 */
const LOG_EVERY_MS = 15 * 60 * 1000;
const MAX_KINDS = 500;
export const LINES_PER_POST = 2;
export const LIMITER_CALLS_PER_MINUTE = 60;
export const FAILED_COOL_OFF_MS = 60 * 1000;
const MAX_REFUSED_ADDRESSES = 1000;

interface Kind {
  line: CspReportLine;
  /** Reports counted since its last line. */
  count: number;
  /** When its last line was logged; -Infinity for never. */
  loggedAt: number;
  /** A post has taken it and is waiting on the limiter. */
  claimed: boolean;
}

/** The kinds, least recently seen first (Map order: a kind seen again is moved to the end). */
const kinds = new Map<string, Kind>();
/** Address -> when the limiter's refusal of it ends. Oldest first. */
const refusedUntil = new Map<string, number>();
let minuteStart = Number.NEGATIVE_INFINITY;
let callsThisMinute = 0;
let coolOffUntil = Number.NEGATIVE_INFINITY;

function keyOf(line: CspReportLine): string {
  return `${line.directive}\u0000${line.blocked}\u0000${line.path ?? ''}\u0000${line.route}`;
}

/** The kind of `line`, counted once more and moved to the most recently seen end. */
function countKind(line: CspReportLine): Kind {
  const key = keyOf(line);
  let kind = kinds.get(key);
  if (kind === undefined) {
    kind = { line, count: 0, loggedAt: Number.NEGATIVE_INFINITY, claimed: false };
  } else {
    kinds.delete(key);
  }
  kinds.set(key, kind);
  while (kinds.size > MAX_KINDS) kinds.delete(kinds.keys().next().value!);
  kind.count += 1;
  return kind;
}

/** Whether a limiter call may be made now, with no database call to find out. */
function mayAskLimiter(address: string, now: number): boolean {
  if (now - minuteStart >= 60_000) {
    minuteStart = now;
    callsThisMinute = 0;
  }
  if (now < coolOffUntil) return false;
  if (callsThisMinute >= LIMITER_CALLS_PER_MINUTE) return false;
  const until = refusedUntil.get(address);
  if (until !== undefined) {
    if (now < until) return false;
    refusedUntil.delete(address);
  }
  return true;
}

function rememberRefused(address: string, until: number): void {
  refusedUntil.delete(address);
  refusedUntil.set(address, until);
  while (refusedUntil.size > MAX_REFUSED_ADDRESSES) {
    refusedUntil.delete(refusedUntil.keys().next().value!);
  }
}

/**
 * Counts one post's reports from `address` and logs what is due and allowed
 * (see THE TALLY). `askLimiter` is called at most once; `log` once per line,
 * at most LINES_PER_POST times. Never throws.
 */
export async function recordCspReports(
  lines: readonly CspReportLine[],
  address: string,
  now: number,
  askLimiter: () => Promise<CspLimiterAnswer>,
  log: (line: CspReportCount) => void,
): Promise<void> {
  const due: Kind[] = [];
  for (const line of lines) {
    const kind = countKind(line);
    if (
      due.length < LINES_PER_POST &&
      !kind.claimed &&
      !due.includes(kind) &&
      now - kind.loggedAt >= LOG_EVERY_MS
    ) {
      due.push(kind);
    }
  }
  if (due.length === 0 || !mayAskLimiter(address, now)) return;

  // Taken before the wait, so a post of the same kind meanwhile only counts.
  callsThisMinute += 1;
  for (const kind of due) kind.claimed = true;
  let answer: CspLimiterAnswer;
  try {
    answer = await askLimiter();
  } catch {
    answer = { allowed: false, resetAt: 0, failed: true };
  }
  for (const kind of due) kind.claimed = false;

  if (answer.failed) {
    coolOffUntil = now + FAILED_COOL_OFF_MS;
    return;
  }
  if (!answer.allowed) {
    const until = Number.isFinite(answer.resetAt) && answer.resetAt > now ? answer.resetAt : now + 60_000;
    rememberRefused(address, until);
    return;
  }
  for (const kind of due) {
    try {
      log({ ...kind.line, count: kind.count });
    } catch {
      // A line that could not be written is not retried: the count starts again.
    }
    kind.count = 0;
    kind.loggedAt = now;
  }
}

/** Test-only: forget every count, refusal and budget. */
export function __resetCspReportTallyForTests(): void {
  kinds.clear();
  refusedUntil.clear();
  minuteStart = Number.NEGATIVE_INFINITY;
  callsThisMinute = 0;
  coolOffUntil = Number.NEGATIVE_INFINITY;
}
