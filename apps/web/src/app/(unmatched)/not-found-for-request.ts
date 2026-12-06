import { notFound } from 'next/navigation';
import { connection } from 'next/server';

/**
 * The page for an address under a signed-in prefix (/dashboard, /platform,
 * /onboarding) that matches no other page (docket B17 step 2).
 *
 * Without it, Next answers such an address with its prebuilt not-found page.
 * That page is static, so Next's scripts on it carry no nonce, yet the proxy
 * sends the stricter Content Security Policy (report-only today) with every
 * signed-in document under those prefixes: a browser reported each of the
 * page's script files and inline scripts (the same-origin reports on
 * /dashboard/picking, a path with no page). Enforced, the policy would block
 * them all.
 *
 * So each prefix has a catch-all page in this route group that waits for the
 * request (connection(): never prerendered, never cached) and calls
 * notFound(). The visitor gets the same root not-found page (app/not-found.tsx)
 * with the same 404, now rendered for the request, with the nonce on Next's
 * scripts. The group has no layout of its own, so nothing of the dashboard,
 * platform or onboarding layout runs or shows. Real pages always win over a
 * catch-all, and the proxy has already turned a signed-out visitor away
 * (src/proxy.ts's matcher lists all three prefixes; were one dropped, this
 * page would still show only the plain 404, no data).
 * (unmatched)/unmatched.test.ts pins one catch-all per report-only prefix
 * (REPORT_ONLY_CSP_PREFIXES in lib/security/csp.ts).
 */
export async function notFoundForRequest(): Promise<never> {
  await connection();
  notFound();
}
