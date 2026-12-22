/**
 * Centralized env access. Strict in production, forgiving in development —
 * dev never throws on missing values; instead it logs a warning and falls
 * back to placeholders so the marketing pages render without a Supabase
 * project running.
 *
 * SERVER-ONLY: this module parses real secrets (SUPABASE_SERVICE_ROLE_KEY,
 * STRIPE_SECRET_KEY, GEMINI_API_KEY, …), so the `server-only` guard makes any
 * client-bundle import a BUILD ERROR. Client components read NEXT_PUBLIC_*
 * values from `lib/env.client.ts` instead.
 */
import 'server-only';

import { z } from 'zod';

const optionalSecret = z.string().optional().default('');

/**
 * Trim + drop trailing slash. Vercel's env-var dashboard sometimes
 * preserves trailing newlines/whitespace when you paste, and a trailing
 * \n in NEXT_PUBLIC_APP_URL turns invite URLs into broken multi-line
 * strings ("https://...vercel.app\n/i/<token>"). Belt-and-suspenders:
 * this normalizer runs at zod-validation time so every consumer of
 * env.NEXT_PUBLIC_APP_URL gets a clean value.
 */
const cleanUrl = (s: string) => s.trim().replace(/\/$/, '');

const urlField = z
  .string()
  .transform(cleanUrl)
  .pipe(z.string().url())
  .default('http://localhost:3000');

const supabaseUrlField = z.string().transform(cleanUrl).pipe(z.string().url());

const serverSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  NEXT_PUBLIC_APP_URL: urlField,
  NEXT_PUBLIC_SITE_NAME: z.string().transform((s) => s.trim()).default('StockPilot'),

  NEXT_PUBLIC_SUPABASE_URL: supabaseUrlField,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().transform((s) => s.trim()).pipe(z.string().min(1)),
  SUPABASE_SERVICE_ROLE_KEY: optionalSecret.transform((s) => s.trim()),

  STRIPE_SECRET_KEY: optionalSecret.transform((s) => s.trim()),
  STRIPE_WEBHOOK_SECRET: optionalSecret.transform((s) => s.trim()),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: optionalSecret.transform((s) => s.trim()),

  // PostHog product analytics (client-side). Both are optional and ship
  // INERT: when NEXT_PUBLIC_POSTHOG_KEY is empty the provider never calls
  // posthog.init() and every analytics helper early-returns — no network,
  // no errors. Set the key (and optionally an EU/self-hosted host) to light
  // it up without a code change. Host defaults to PostHog US cloud.
  NEXT_PUBLIC_POSTHOG_KEY: optionalSecret.transform((s) => s.trim()),
  NEXT_PUBLIC_POSTHOG_HOST: z
    .string()
    .optional()
    .default('https://us.i.posthog.com')
    .transform((s) => s.trim()),

  RESEND_API_KEY: optionalSecret.transform((s) => s.trim()),
  RESEND_FROM_EMAIL: z.string().transform((s) => s.trim()).default('StockPilot <hello@stockpilotusa.com>'),

  // Random shared secret. Vercel Cron sends `Authorization: Bearer <secret>`
  // to scheduled routes; we compare against this. Set the same value in
  // Vercel project env. Only required if Vercel Cron is enabled — local
  // dev and test runs ignore it.
  CRON_SECRET: optionalSecret.transform((s) => s.trim()),
  // Operator-invocable admin maintenance secret (Encrypted, Production).
  // Exists because SUPABASE_SERVICE_ROLE_KEY / CRON_SECRET are marked
  // Sensitive in Vercel (unpullable), so one-off backfills run as
  // secret-gated server routes instead of local scripts. Gates
  // /api/admin/backfill-item-thumbs and is accepted as an alternate
  // bearer on /api/cron/prewarm-orders-catalog.
  BACKFILL_ADMIN_SECRET: optionalSecret.transform((s) => s.trim()),
  // HMAC key for the PUBLIC unsubscribe links in order-request emails
  // (`/unsubscribe?e=<email>&t=<hmac>` — anonymous requesters can't
  // reach the login-gated notification prefs). Any long random string.
  // Optional but FAIL-CLOSED when unset: minting is skipped (emails
  // fall back to the in-app settings link) and token verification
  // always rejects, so nobody can unsubscribe arbitrary addresses
  // against an unkeyed HMAC. See lib/email/unsubscribe.ts.
  UNSUBSCRIBE_SECRET: optionalSecret.transform((s) => s.trim()),

  GEMINI_API_KEY: optionalSecret.transform((s) => s.trim()),
  // Model override. Different Google AI Studio keys get different free-
  // tier eligibility per model (we've seen 0 quota on gemini-2.0-flash
  // for keys that work fine on 1.5-flash). Override per environment
  // without a code deploy. Default lands on the most reliably-free model.
  GEMINI_MODEL: z
    .string()
    .optional()
    // gemini-1.5-flash was retired (404 on v1beta). gemini-2.0-flash
    // shows limit:0 free quota for some accounts. gemini-2.5-flash is
    // the current production model with its own free quota allotment.
    .default('gemini-2.5-flash')
    .transform((s) => s.trim()),

  // ── Anthropic (Claude) — the generative-AI provider switch ─────────────
  // Setting ANTHROPIC_API_KEY flips every GENERATIVE surface (chat + tools,
  // photo ID, shelf/PO scan, narratives) to Claude; embeddings stay on Gemini
  // (Anthropic has no embeddings API — re-embedding is a separate migration).
  // AI_PROVIDER=gemini is the instant rollback lever (key stays set).
  ANTHROPIC_API_KEY: optionalSecret.transform((s) => s.trim()),
  // Pinned snapshot (production prefers pinned IDs over floating aliases so a
  // model rev can't silently change behavior). Override per-env to bump.
  ANTHROPIC_MODEL: z
    .string()
    .optional()
    .default('claude-haiku-4-5-20251001')
    .transform((s) => s.trim()),
  // PO-scan-only model escalation. Verified 2026-07-13 against a real
  // sideways, price-less OmniPro packing slip: Haiku 4.5 merges the three
  // item rows into one (and hallucinates when the photo is upside down);
  // Sonnet extracts all rows + the handwritten qty correctly. Scans are the
  // rarest+heaviest AI call (a few/day), so the cost delta is negligible for
  // a receiving-accuracy money path. Every other surface stays on
  // ANTHROPIC_MODEL. NOTE: newer models (sonnet-5+) reject `temperature`,
  // so the scan call must not send one.
  ANTHROPIC_PO_SCAN_MODEL: z
    .string()
    .optional()
    .default('claude-sonnet-5')
    .transform((s) => s.trim()),
  // Size-scan-only model escalation, on the same reasoning as the PO scan
  // above and with the measurement to back it. Against the 267-sticker
  // corpus (apps/web/scripts/size-scan-eval/), at confidence >= 0.7:
  //
  //     claude-haiku-4-5      89.9%   27 wrong readings
  //     claude-sonnet-4-5     95.1%   10 wrong readings
  //     claude-sonnet-5       99.3%    2 wrong readings
  //
  // and of those last two, ONE is a mislabelled corpus entry (the sticker in
  // burst 259 plainly reads XXXL; it was captured as XXL), so the real figure
  // is one genuine miss in 267. Every wrong reading is a row somebody has to
  // correct on the review screen, which is the time this feature exists to
  // save — so the accuracy is the product, and the cost delta on a
  // few-scans-a-day path is negligible.
  //
  // NOTE: sonnet-5+ REJECTS `temperature`, so the scan call must not send one.
  ANTHROPIC_SIZE_SCAN_MODEL: z
    .string()
    .optional()
    .default('claude-sonnet-5')
    .transform((s) => s.trim()),
  AI_PROVIDER: z.enum(['claude', 'gemini']).optional(),

  // QuickBooks Online connector (integrations module). OAuth2 app
  // credentials from the Intuit developer portal. Only required when the
  // integrations module is enabled and an org connects QuickBooks; unset
  // in environments without the integration. QBO_ENV selects the Intuit
  // API host (sandbox vs production).
  QBO_CLIENT_ID: optionalSecret.transform((s) => s.trim()),
  QBO_CLIENT_SECRET: optionalSecret.transform((s) => s.trim()),
  QBO_ENV: z.enum(['sandbox', 'production']).default('sandbox'),

  // Sage Intacct connector (integrations module). OAuth2 app credentials
  // from the Sage Intacct developer portal — these only exist once the Web
  // Services developer license (sender ID, sold via a Sage account manager)
  // is purchased and an app is registered. Until then both stay unset and
  // the Integrations panel shows the connector as awaiting-credentials.
  // No env/host split: an Intacct sandbox is a separate COMPANY on the same
  // API host, not a separate base URL.
  SAGE_INTACCT_CLIENT_ID: optionalSecret.transform((s) => s.trim()),
  SAGE_INTACCT_CLIENT_SECRET: optionalSecret.transform((s) => s.trim()),

  // Comma-separated allowlist of email addresses that may access the
  // platform-admin surfaces (e.g. /dashboard/admin/orgs/new — provision
  // a new tenant org for a customer). Server-only check; not in the JWT,
  // not in any client bundle. Matched case-insensitively against the
  // signed-in user's email. Leave unset in environments where no user
  // should have platform-admin access.
  STOCKPILOT_PLATFORM_ADMIN_EMAILS: optionalSecret.transform((s) =>
    s
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
      .join(','),
  ),

  // Google Books API key (optional — keyless works at low volume; set to raise quota).
  GOOGLE_BOOKS_API_KEY: optionalSecret.transform((s) => s.trim()),

  // A Supabase access token limited to one project and Logs: Read, for the
  // hourly job that counts refused sign-ins in Supabase's gateway log
  // (/api/cron/security-events-auth-logs, server/security/auth-logs.ts).
  // Optional: unset, the job answers { skipped: 'no_token' } and does
  // nothing. Sent only to api.supabase.com; never logged.
  SUPABASE_LOGS_READ_TOKEN: optionalSecret.transform((s) => s.trim()),
  // The passkey bridge's own sealing key (lib/auth/bridge-secret.ts): 32
  // random bytes, base64, never derived from any other secret. _V2 is set
  // only during a rotation (rows are sealed again with the newest on use).
  // Optional and FAIL-CLOSED: with no key, passkeys are neither offered nor
  // accepted, exactly as with the platform kill switch off. Never printed,
  // logged or committed; tests make up their own.
  PASSKEY_BRIDGE_KEY_V1: optionalSecret.transform((s) => s.trim()),
  PASSKEY_BRIDGE_KEY_V2: optionalSecret.transform((s) => s.trim()),
  // More local origins a passkey answer may come from on a developer machine
  // or the lab (lib/auth/passkey-relying-party.ts): a comma list of
  // http://localhost:<port>, refused unless every entry is one. Ignored on
  // Vercel and whenever the Supabase URL is not a loopback address.
  PASSKEY_LOCAL_ORIGINS: optionalSecret.transform((s) => s.trim()),
  // The known-malware scanner (part 6, stage 6e; server/security/
  // upload-scan-client.ts): its https address and the secret it shares with
  // this server. Both optional, and read as plain text here so a bad value can
  // never stop the app: unset, no file is sent anywhere; set but unusable (one
  // missing, not https, a short secret), each file is recorded as not
  // scanned. Never printed, logged or committed; tests make up their own.
  UPLOAD_SCANNER_URL: optionalSecret.transform((s) => s.trim()),
  UPLOAD_SCANNER_SECRET: optionalSecret.transform((s) => s.trim()),
  // The scanner project's Vercel deploy hook (server/security/
  // scanner-library-refresh.ts): the daily ssl-check cron POSTs to it so the
  // scanner is rebuilt with a fresh virus library. Optional: unset, nothing is
  // sent. Anyone who has it can start a build, so it is checked to be a deploy
  // hook address before use and never printed, logged, answered or committed;
  // tests make up their own.
  SCANNER_LIBRARY_REFRESH_HOOK_URL: optionalSecret.transform((s) => s.trim()),
  // The record of sign-ins from a published list of anonymizing-network exit
  // addresses (server/security/anonymizing-network-list.ts): "off" turns it
  // off (no list is loaded, nothing is recorded). Unset or any other value,
  // it is on. Read as plain text so a bad value can never stop the app.
  SECURITY_SIGN_IN_NETWORK_FLAG: optionalSecret.transform((s) => s.trim()),
  // The daily retention of retry key rows (server/services/retry-key-retention.ts,
  // run by the purge-ai-chat-history cron): only "on" turns it on. Unset or any
  // other value, it is off and never calls the database. Read as plain text so
  // a bad value can never stop the app.
  RETRY_KEY_RETENTION_FLAG: optionalSecret.transform((s) => s.trim()),
  // The daily retention of stock operation records (server/services/stock-operation-retention.ts,
  // run by the same cron after the retry key retention): only "on" turns it on.
  // Unset or any other value, it is off and never calls the database. Do not set
  // it before the release kit has read the counts (migration 0630).
  STOCK_OPERATION_RETENTION_FLAG: optionalSecret.transform((s) => s.trim()),
});

const clientSchema = z.object({
  NEXT_PUBLIC_APP_URL: urlField,
  NEXT_PUBLIC_SITE_NAME: z.string().transform((s) => s.trim()).default('StockPilot'),
  NEXT_PUBLIC_SUPABASE_URL: supabaseUrlField,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().transform((s) => s.trim()).pipe(z.string().min(1)),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().optional().default('').transform((s) => s.trim()),
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional().default('').transform((s) => s.trim()),
  NEXT_PUBLIC_POSTHOG_HOST: z
    .string()
    .optional()
    .default('https://us.i.posthog.com')
    .transform((s) => s.trim()),
});

const isDev = process.env.NODE_ENV !== 'production';

// Default dev values matching `supabase start` output. The anon key here is the
// well-known demo JWT used by Supabase local dev — replace with the value from
// `supabase status` (or your hosted project's API settings).
const DEV_DEFAULTS = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY:
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0',
} as const;

function withDevFallbacks<T extends Record<string, unknown>>(input: T): T {
  if (!isDev) return input;
  const out: Record<string, unknown> = { ...input };
  for (const [k, v] of Object.entries(DEV_DEFAULTS)) {
    if (!out[k]) {
      out[k] = v;
      console.warn(`[env] Using dev fallback for ${k}. Add it to apps/web/.env.local for real Supabase.`);
    }
  }
  return out as T;
}

function parseServer() {
  const parsed = serverSchema.safeParse(withDevFallbacks(process.env));
  if (!parsed.success) {
    console.error('[env] Invalid environment variables:', parsed.error.flatten().fieldErrors);
    if (isDev) {
      // Don't take down the whole dev server — return the partial data with whatever Zod parsed.
      return serverSchema.parse({
        ...process.env,
        ...DEV_DEFAULTS,
      });
    }
    throw new Error('Invalid environment variables');
  }
  return parsed.data;
}

function parseClient() {
  const merged = withDevFallbacks({
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SITE_NAME: process.env.NEXT_PUBLIC_SITE_NAME,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  });
  const parsed = clientSchema.safeParse(merged);
  if (!parsed.success) {
    console.error('[env] Invalid client environment variables:', parsed.error.flatten().fieldErrors);
    if (isDev) {
      return clientSchema.parse({ ...merged, ...DEV_DEFAULTS });
    }
    throw new Error('Invalid client environment variables');
  }
  return parsed.data;
}

export const env =
  typeof window === 'undefined' ? parseServer() : (parseClient() as ReturnType<typeof parseServer>);
