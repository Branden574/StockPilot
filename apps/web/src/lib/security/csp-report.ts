import { toRouteTemplate } from '@/lib/perf/route-template';

/**
 * What /api/csp-report keeps of a browser's Content Security Policy report
 * (docket B17, step 1): the directive, the blocked host, the route pattern
 * and a count. Nothing else of a report is read past its shape: never the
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

/** The largest report body read, in bytes. A post over it is dropped whole. */
export const CSP_REPORT_BODY_LIMIT = 16 * 1024;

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
  /** The page's route pattern, e.g. `/dashboard/inventory/[id]`. */
  route: string;
}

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
 * The route pattern of the page a report came from: lib/perf/route-template.ts's
 * template (query, fragment and host dropped, every segment that is not a
 * route folder's shape an `[id]`, a link's token a `[token]`). A page made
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
  return toRouteTemplate(value);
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
      {
        directive: directiveOf(single['effective-directive'] ?? single['violated-directive']),
        blocked: blockedOf(single['blocked-uri']),
        route: routeOf(single['document-uri']),
      },
    ];
  }
  if (!Array.isArray(body)) return [];
  const lines: CspReportLine[] = [];
  for (const entry of body.slice(0, CSP_REPORTS_PER_POST)) {
    const report = asRecord(entry);
    if (report === null || report.type !== 'csp-violation') continue;
    const inner = asRecord(report.body);
    if (inner === null) continue;
    lines.push({
      directive: directiveOf(inner.effectiveDirective ?? inner.violatedDirective),
      blocked: blockedOf(inner.blockedURL),
      route: routeOf(inner.documentURL ?? report.url),
    });
  }
  return lines;
}

/** A line to log: one directive, blocked host and route, and how many reports it stands for. */
export interface CspReportCount extends CspReportLine {
  count: number;
}

/**
 * THE TALLY: how this instance keeps the log small. Reports of one
 * directive, blocked host and route are counted in memory; a line goes to
 * the log the first time this instance sees them and then at most once per
 * LOG_EVERY_MS, carrying every report counted since its last line. At most
 * MAX_TRACKED kinds are held (the tally starts over when it is full) and at
 * most LINES_PER_MINUTE lines leave one instance a minute, however many
 * addresses send reports. A count still held when the instance stops is lost:
 * these are samples, not a ledger.
 */
const LOG_EVERY_MS = 15 * 60 * 1000;
const MAX_TRACKED = 500;
const LINES_PER_MINUTE = 60;

interface Held {
  line: CspReportLine;
  count: number;
  /** When its last line went to the log (or was refused); -Infinity for never. */
  loggedAt: number;
}

const held = new Map<string, Held>();
let minuteStart = 0;
let linesThisMinute = 0;

function keyOf(line: CspReportLine): string {
  return `${line.directive}\u0000${line.blocked}\u0000${line.route}`;
}

/**
 * Counts `lines` and answers the ones now due for the log, each with the
 * count since its last line. The caller passes what it decided to `settle`.
 */
export function tallyCspReports(lines: readonly CspReportLine[], now: number): CspReportCount[] {
  const due = new Map<string, CspReportCount>();
  for (const line of lines) {
    const key = keyOf(line);
    let entry = held.get(key);
    if (entry === undefined) {
      if (held.size >= MAX_TRACKED) held.clear();
      entry = { line, count: 0, loggedAt: Number.NEGATIVE_INFINITY };
      held.set(key, entry);
    }
    entry.count += 1;
    if (now - entry.loggedAt >= LOG_EVERY_MS) due.set(key, { ...entry.line, count: entry.count });
  }
  return [...due.values()];
}

/**
 * Answers which of `due` may be logged now (within this instance's lines per
 * minute) and records the outcome: a logged line's count starts again from
 * zero; a line the rate limit refused (`allowed` false) keeps its count for
 * the next line but waits LOG_EVERY_MS like a logged one, so a refused
 * address does not ask the limiter again on every report.
 */
export function settleCspReports(
  due: readonly CspReportCount[],
  allowed: boolean,
  now: number,
): CspReportCount[] {
  if (now - minuteStart >= 60_000) {
    minuteStart = now;
    linesThisMinute = 0;
  }
  const logged: CspReportCount[] = [];
  for (const line of due) {
    const entry = held.get(keyOf(line));
    if (entry === undefined) continue;
    if (allowed && linesThisMinute < LINES_PER_MINUTE) {
      linesThisMinute += 1;
      logged.push({ ...entry.line, count: entry.count });
      entry.count = 0;
    }
    entry.loggedAt = now;
  }
  return logged;
}

/** Whether a line may still go out this minute: when none may, the limiter is not asked. */
export function cspReportLinesLeft(now: number): boolean {
  return now - minuteStart >= 60_000 || linesThisMinute < LINES_PER_MINUTE;
}

/** Test-only: forget every count. */
export function __resetCspReportTallyForTests(): void {
  held.clear();
  minuteStart = 0;
  linesThisMinute = 0;
}
