import { clientIpFromRequest } from '@/lib/client-ip';
import { readJsonLimited } from '@/lib/http/read-json-limited';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  CSP_REPORT_BODY_LIMIT,
  CSP_REPORT_TAG,
  cspReportLinesLeft,
  cspReportsOf,
  isCspReportContentType,
  settleCspReports,
  tallyCspReports,
} from '@/lib/security/csp-report';

export const runtime = 'nodejs';

/** Log lines one address may write: per 10 minutes, fail closed. */
const LINES_PER_ADDRESS = 30;
const ADDRESS_WINDOW_MS = 10 * 60 * 1000;

/**
 * Where browsers send what the report-only Content Security Policy would
 * have blocked (docket B17, step 1; the policy is lib/security/csp.ts, sent
 * by the proxy on signed-in routes only). First-party: no outside service.
 *
 * No session is needed (a browser sends reports without asking the page) and
 * none is read; nothing of any organization is read or written. Every post
 * gets the same empty 204, whatever it held, so nothing is echoed and nothing
 * can be learned from the answer.
 *
 * What is kept: one log line per directive, blocked host and route pattern,
 * with a count (lib/security/csp-report.ts reduces each report and holds the
 * tally), through the console the way the cron routes log their summaries:
 * `[csp-report] {"directive":…,"blocked":…,"route":…,"count":…}` at info
 * level. They are read in the host's runtime logs. Not reportError: that
 * would post every line to the alerts webhook. No table, no migration.
 *
 * Limits, cheapest first:
 *   1. a Content-Type a report comes with, else dropped unread;
 *   2. the body, CSP_REPORT_BODY_LIMIT (16 KB), refused on its declared
 *      length or as soon as it passes the limit; then parsed, and dropped
 *      when it is not one of the two report formats;
 *   3. the tally: a kind already logged by this instance in the last 15
 *      minutes is only counted, with no database call and no line;
 *   4. this instance's lines per minute;
 *   5. the rate limiter (lib/rate-limit.ts), asked only when a line is due:
 *      30 lines per address per 10 minutes, failing closed (a lost sample
 *      costs nothing, an open limiter would let the log fill).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    if (!isCspReportContentType(request.headers.get('content-type'))) return answer();
    const read = await readJsonLimited(request, CSP_REPORT_BODY_LIMIT);
    if (!read.ok) return answer();
    const lines = cspReportsOf(read.value);
    if (lines.length === 0) return answer();

    const now = Date.now();
    const due = tallyCspReports(lines, now);
    if (due.length === 0) return answer();

    let allowed = false;
    if (cspReportLinesLeft(now)) {
      const rl = await checkRateLimit(
        `csp-report:ip:${clientIpFromRequest(request)}`,
        LINES_PER_ADDRESS,
        ADDRESS_WINDOW_MS,
        'closed',
      );
      allowed = rl.allowed;
    }
    for (const line of settleCspReports(due, allowed, now)) {
      console.info(`[${CSP_REPORT_TAG}]`, JSON.stringify(line));
    }
  } catch {
    // A report is never the browser's problem, nor this server's.
  }
  return answer();
}

function answer(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
