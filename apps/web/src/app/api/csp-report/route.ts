import { clientIpFromRequest } from '@/lib/client-ip';
import { readJsonLimited } from '@/lib/http/read-json-limited';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  CSP_REPORT_BODY_LIMIT,
  CSP_REPORT_TAG,
  cspReportsOf,
  isCspReportContentType,
  recordCspReports,
} from '@/lib/security/csp-report';

export const runtime = 'nodejs';

/**
 * Limiter-checked posts one address may make per window, fail closed. Each
 * logs at most LINES_PER_POST (2) lines, so one address writes at most 60
 * lines per 10 minutes.
 */
const POSTS_PER_ADDRESS = 30;
const ADDRESS_WINDOW_MS = 10 * 60 * 1000;

/**
 * Where browsers send what the report-only Content Security Policy would
 * have blocked (docket B17, step 1; the policy is lib/security/csp.ts, sent
 * by the proxy on signed-in page documents only). First-party: no outside
 * service.
 *
 * No session is needed (a browser sends reports without asking the page) and
 * none is read; nothing of any organization is read or written. Every post
 * gets the same empty 204, whatever it held, so nothing is echoed and nothing
 * can be learned from the answer.
 *
 * THE REPORTS ARE A GUIDE, NOT PROOF. Anyone can post here, from anywhere, in
 * a browser's format: a line says what some poster reported, not that a page
 * of ours blocked it. Read them for what to fix before enforcing; never act
 * on one line alone, and never treat a quiet log as proof nothing would
 * break.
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
 *   2. the body, CSP_REPORT_BODY_LIMIT (64 KB), refused on its declared
 *      length or as soon as it passes the limit; then parsed, and dropped
 *      when it is not one of the two report formats; at most 20 reports read;
 *   3. the tally (THE TALLY in csp-report.ts): a kind this instance logged in
 *      the last 15 minutes is only counted; at most 2 lines from one post;
 *   4. per instance, before any database call: at most 60 limiter calls a
 *      minute (refused and failed ones count), none for a minute after the
 *      limiter failed, none for an address it refused until its window ends;
 *   5. the rate limiter (lib/rate-limit.ts), asked once for a post with a
 *      line due: POSTS_PER_ADDRESS per address per 10 minutes, failing
 *      closed (a lost sample costs nothing, an open limiter would let the
 *      log fill).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    if (!isCspReportContentType(request.headers.get('content-type'))) return answer();
    const read = await readJsonLimited(request, CSP_REPORT_BODY_LIMIT);
    if (!read.ok) return answer();
    const lines = cspReportsOf(read.value);
    if (lines.length === 0) return answer();

    const address = clientIpFromRequest(request);
    await recordCspReports(
      lines,
      address,
      Date.now(),
      () => checkRateLimit(`csp-report:ip:${address}`, POSTS_PER_ADDRESS, ADDRESS_WINDOW_MS, 'closed'),
      (line) => console.info(`[${CSP_REPORT_TAG}]`, JSON.stringify(line)),
    );
  } catch {
    // A report is never the browser's problem, nor this server's.
  }
  return answer();
}

function answer(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
