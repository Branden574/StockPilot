import { createHash } from 'node:crypto';

import type { NextConfig } from 'next';

import {
  glassSiteRedirects,
  liquidGlassRollout,
  marketingRewrites,
} from './src/components/theme/appearance-flag';
import { enforcedContentSecurityPolicy, supabaseOrigins } from './src/lib/security/csp';
import { probeRewrites } from './src/lib/security/probe-paths';

// ── Build identity (update detection) ────────────────────────────────────────
// "Which build is THIS bundle?" has to be answered at BUILD time and baked into
// the bundle, because every runtime source of it lies to an old tab:
//   - the first /api/version poll answers from whichever deployment is live
//     NOW, so a tab opened mid-deploy baselines on the NEW build and never
//     learns it is stale (what the old VersionNotifier did);
//   - a prop passed down from a layout is re-rendered by the NEW deployment on
//     router.refresh(), which realtime listeners fire without any user action,
//     handing the new id to the old bundle and erasing the difference;
//   - Next deletes its own data-dpl-id from <html> at module init.
// `env` below inlines these two values into the client bundle AND the server
// bundle of the same build, so lib/build-info.ts and /api/version read ONE
// constant and cannot disagree inside a deployment.
//
// It is a HASH on purpose. Vercel offers NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA for
// free, but shipping the raw commit lets any visitor pin the exact deployed
// revision and narrow the diff window for source recon; /api/version was
// changed to a hash for exactly that reason and this must not undo it.
//
// The commit comes first so that redeploying the same commit is not announced
// as an update: nothing changed. Empty outside Vercel, which disables the
// detector in development instead of firing on every poll.
const BUILD_SOURCE = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.VERCEL_DEPLOYMENT_ID ?? '';
const SP_BUILD = BUILD_SOURCE
  ? createHash('sha256').update(BUILD_SOURCE).digest('hex').slice(0, 12)
  : '';
// Build time gives builds an ORDER that ids do not have. A served build OLDER
// than the loaded one is a rollback, which must not be announced as "new".
const SP_BUILT_AT = BUILD_SOURCE ? new Date().toISOString() : '';

// ── Supabase origin pinning (security wave E, MED-27) ────────────────────────
// This project's single Supabase host, from NEXT_PUBLIC_SUPABASE_URL (the
// production project when unset): never a `*.supabase.co` wildcard. The why is
// at supabaseOrigins in src/lib/security/csp.ts, which the CSP below and the
// proxy's report-only candidate share. Next.js loads `.env*` before evaluating
// this file, so the var is present for `next build` / `next dev`.
const SUPABASE = supabaseOrigins(process.env.NEXT_PUBLIC_SUPABASE_URL);

// Paths whose bytes are embedded by third-party origins BY DESIGN, and so must
// stay exempt from the global `Cross-Origin-Resource-Policy: same-origin`
// (MED-28):
//   • `/email/*` + `/email-logo.png` — the transactional email assets. Every
//     template builds absolute `https://stockpilotusa.com/email/...` URLs
//     (ES_ASSET_BASE in lib/email/es/tokens.ts) and a webmail client renders
//     them as cross-origin <img> loads. CORP would blank every email image.
//   • `/opengraph-image*` — social/link-preview cards.
// A `source` that MATCHED these as well as the general case would emit the
// header twice, and a CORP value the browser can't parse is treated as ABSENT
// (fail-open) — so this is a single rule with a negative lookahead, never two
// overlapping rules.
const CORP_EXEMPT_PREFIXES = ['email/', 'email-logo\\.png', 'opengraph-image'];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // exceljs (server only: the xlsx export routes) is loaded by Node at run
  // time, not bundled. Its unzipper 0.12 has an S3 helper that requires
  // @aws-sdk/client-s3 inside a function nothing calls; bundled, the build had
  // to resolve that require and failed (N95, 2026-12-10).
  serverExternalPackages: ['exceljs'],
  // Dev only: stop `next dev` writing every Server Function call, with its
  // arguments (passwords, one-time codes), to the terminal. Production never
  // logged them.
  logging: { serverFunctions: false },
  // See "Build identity" at the top of this file.
  env: {
    NEXT_PUBLIC_SP_BUILD: SP_BUILD,
    NEXT_PUBLIC_SP_BUILT_AT: SP_BUILT_AT,
  },
  // PostHog reverse proxy. Analytics is routed through our OWN origin
  // (/ingest/*) instead of calling us.i.posthog.com directly. Two reasons:
  //   1. CSP — connect-src is a strict allowlist that (deliberately) does NOT
  //      include posthog.com; same-origin /ingest is covered by 'self', so we
  //      don't have to loosen the security headers to ship analytics.
  //   2. Ad blockers / Brave Shields drop requests to known tracker hosts;
  //      first-party /ingest requests sail through, so we don't under-count.
  // The proxy is the route handler app/ingest/[...path]/route.ts, NOT a
  // rewrite (docket S34). Being same-origin, every /ingest request carries
  // this host's cookies, the Supabase session among them, and an external
  // rewrite forwards the request's headers as they came. The route builds a
  // new request from a list of headers instead: never a cookie, never a
  // member's Authorization. It passes on only the requests posthog-js makes
  // with the provider's init options, each by the method the SDK uses (any
  // other path answers 404, another method 405), so turning an SDK feature
  // on, or a posthog-js update, means checking the route's list
  // (route.census.test.ts fails on a path or bundle it has not seen).
  // src/test/ingest-proxy.guard.test.ts fails if a /ingest rewrite comes back.
  // skipTrailingSlashRedirect stops Next from 308-redirecting PostHog's
  // /e/ and /flags/ style paths, so they reach the route as the SDK spelled
  // them. Hosts are US Cloud (the project's region, set in the route) and the
  // path MUST match api_host:'/ingest' in the PostHog provider.
  skipTrailingSlashRedirect: true,
  // Belt-and-suspenders: Next.js defaults this to false, but a future
  // dependency (e.g. a Sentry plugin) can flip the underlying webpack
  // devtool. Pin it explicitly so production never serves the full
  // server-side source as /_next/static/*.map.
  productionBrowserSourceMaps: false,

  typedRoutes: true,
  experimental: {
    // Off, as it was in Next 16.3. Next 16.4 defaults this to 'security': under
    // an AI agent (AI_AGENT or CLAUDECODE, set in every agent shell here)
    // `next dev` and `next build` ask npm for Next.js advisories and, while one
    // covers the installed version, stop every other run with exit code 1 and
    // tell the agent to run `next upgrade`. Every `next dev` start outside CI
    // also sends the installed version to npm. CI and Vercel builds were never
    // stopped by it. Upgrades come from Dependabot and the advisory sweeps.
    // src/test/next-agent-upgrade.test.ts pins both behaviours.
    agentUpgrade: false,
    // Tree-shake the barrel-exporting packages we actually use. framer-motion
    // and recharts were removed from deps (no source imports them); keeping
    // them in the list would have been a no-op anyway.
    optimizePackageImports: [
      'lucide-react',
      'cmdk',
      'sonner',
      'react-hook-form',
      '@hookform/resolvers',
      'react-markdown',
      'remark-gfm',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-select',
      '@radix-ui/react-popover',
      '@radix-ui/react-avatar',
      '@radix-ui/react-separator',
    ],
    // Keep prefetched RSC payloads warm a bit longer than Next 16 default
    // (0s for dynamic) so tab-switching/back-nav inside the dashboard feels
    // instant for a full working session of clicking around.
    //
    // Tradeoff: on a soft (client-side) navigation, the cached RSC payload may
    // be reused for up to ~90s, so list data can be that stale on warm
    // tab/back nav. A hard navigation (reload / fresh entry) and any mutation
    // that calls revalidatePath (already wired on create/edit/delete/import)
    // refresh it immediately, so post-write views stay correct. dynamic is kept
    // at 90s (not the higher 180s) as a deliberate balance for an inventory app
    // where another user's stock change should surface reasonably quickly on
    // warm nav; still 3x the prior 30s so tab/back-nav feels instant.
    staleTimes: {
      dynamic: 90,
      static: 180,
    },
  },

  images: {
    remotePatterns: [
      // MED-27: this project's Supabase host only, derived from the env var —
      // `*.supabase.co` turned the Vercel image optimizer into an open proxy
      // for any Supabase project's public buckets. Adding `port` also makes
      // the LOCAL stack (127.0.0.1:54321) work, which the wildcard never did.
      {
        protocol: SUPABASE.protocol,
        hostname: SUPABASE.hostname,
        ...(SUPABASE.port ? { port: SUPABASE.port } : {}),
      },
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' },
      // External book-cover hosts. Bulk-imported books keep their lookup
      // cover as custom_fields.thumbnail_url (raw external URL — only the
      // single-item flow rehosts covers into Storage), and the order picker /
      // public portal / Books tab render that fallback. Without these
      // patterns next/image 400s and every such cover is silently blank.
      // Mirrors COVER_HOST_ALLOWLIST in server/services/books-import.ts —
      // keep the two lists in sync.
      { protocol: 'https', hostname: 'books.google.com' },
      { protocol: 'https', hostname: 'books.googleusercontent.com' },
      { protocol: 'https', hostname: 'covers.openlibrary.org' },
      { protocol: 'https', hostname: 'archive.org' },
      { protocol: 'https', hostname: '**.archive.org' },
      { protocol: 'https', hostname: 'www.loc.gov' },
      { protocol: 'https', hostname: 'tile.loc.gov' },
    ],
    formats: ['image/avif', 'image/webp'],
    // Supabase signed URLs expire on a 7-day cadence (SIGNED_URL_TTL_SEC).
    // Default Vercel image-optimizer cache is 60s, which means re-fetching
    // the same signed URL ~10,000× over the URL's lifetime. Cache for
    // 24h instead — the signed URL itself is still validated on each
    // optimization request, and the upstream Supabase byte payload
    // doesn't change.
    minimumCacheTTL: 86400,
  },

  transpilePackages: ['@stockpilot/core'],

  // Two sets of rewrites, both beforeFiles: the Liquid Glass marketing twins'
  // first, then the scanner paths' (lib/security/probe-paths.ts), which send
  // /.env, /wp-login.php and the like to /api/security/probe/<kind>, a 404
  // that records the request as a security event. No probe rule takes an
  // address the app serves (lib/security/probe-paths.test.ts).
  //
  // The marketing twins: components/theme/appearance-flag.ts,
  // plans/REVISION-DEFAULT.md R8. /ingest (PostHog) is
  // never rewritten: a route handler that copies no cookie proxies it (see
  // the skipTrailingSlashRedirect note above; src/test/ingest-proxy.guard.
  // test.ts fails on an /ingest rewrite).
  //
  // Each of the 7 marketing paths (/, /contact, /pricing, /privacy, /security,
  // /support, /terms) is served from its twin under app/(site-glass)/
  // glass-site when the rollout and the sp_style cookie select glass:
  //   default  unless sp_style=classic (no cookie, a crawler included: glass);
  //   opt-in   only with sp_style=liquid-glass;
  //   off      no rewrite at all (MARKETING_TWINS_BUILT is true there).
  // beforeFiles, so the rewrite resolves before the filesystem and the cache:
  // both variants stay static, each cached under its own destination. The
  // rollout is read when this file is evaluated, at build time.
  async rewrites() {
    return {
      beforeFiles: [...marketingRewrites(liquidGlassRollout()), ...probeRewrites()],
      afterFiles: [],
      fallback: [],
    };
  },

  // Liquid Glass (components/theme/appearance-flag.ts): a direct
  // /glass-site/* URL redirects to its public path in every rollout, so a
  // twin URL is never indexed and never forces glass. Redirects run before
  // rewrites and only on the address asked for, so the rewrites above still
  // reach the twins. No other redirect exists.
  async redirects() {
    return glassSiteRedirects();
  },

  async headers() {
    // CSP — see SECURITY.md for the full rationale, and
    // src/lib/security/csp.ts for the policy itself and its notable choices.
    // This header is ENFORCED, the same for every path: script-src still
    // allows 'unsafe-inline' and 'unsafe-eval'. The stricter nonce policy is a
    // report-only candidate that the proxy adds on signed-in routes only
    // (lib/supabase/middleware.ts); it changes nothing here.
    const csp = enforcedContentSecurityPolicy(SUPABASE, process.env.NODE_ENV === 'production');

    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
          { key: 'X-DNS-Prefetch-Control', value: 'on' },
          // 2-year HSTS with preload eligibility. Production-only via
          // Vercel — local dev runs over http and ignores it.
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          { key: 'Content-Security-Policy', value: csp },
          // MED-28 — cross-origin isolation, deliberately the POPUP-SAFE
          // variant. `same-origin` would be stronger, but it disowns every
          // popup this app opens: `window.open()` to a cross-origin target
          // returns null under COOP:same-origin, and TWO flows read that
          // return value as their popup-blocked signal (they omit `noopener`
          // precisely so a successful open is distinguishable from a blocked
          // one, then sever `opener` by hand) —
          //   components/orders/storefront/delivery-request-action.tsx
          //   components/maintenance/maintenance-email-action.tsx
          // Under `same-origin` both would report every SUCCESSFUL open as
          // blocked and silently fall back to mailto:, which cannot carry the
          // full body. `same-origin-allow-popups` keeps the handle for popups
          // WE open while still severing any cross-origin document that opens
          // US — the direction that actually matters for XS-Leaks.
          //
          // COEP is deliberately NOT set: it would require every cross-origin
          // subresource (Stripe, MapLibre tiles, MapTiler, the book-cover
          // hosts, Google Books thumbnails) to opt in with CORP/CORS headers
          // we do not control, and would break them all. There is no
          // SharedArrayBuffer / high-res-timer use here that would justify it.
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
        ],
      },
      {
        // CORP for everything except the by-design cross-origin embeds (see
        // CORP_EXEMPT_PREFIXES). One rule with a negative lookahead — a second
        // overlapping rule would emit the header twice, and an unparseable
        // CORP value is treated as absent, i.e. it would fail OPEN.
        source: `/((?!${CORP_EXEMPT_PREFIXES.join('|')}).*)`,
        headers: [{ key: 'Cross-Origin-Resource-Policy', value: 'same-origin' }],
      },
      {
        // Explicit rather than merely unset, so the next person to touch this
        // list can see that mail clients embedding these is intentional.
        // `:path+` (one-or-more), NOT `:path*`: with `*` this rule would also
        // match the bare `/email` that the lookahead above does not exclude,
        // and BOTH rules would then emit a CORP header for that one path.
        source: '/email/:path+',
        headers: [{ key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' }],
      },
      {
        // The Liquid Glass scene illustrations (public/liquid-glass). The glass
        // stylesheet (styles/liquid-glass/scene.css) names each one with
        // ?v= and the start of the SHA-256 the scene manifest pins, and a test
        // ties the two together, so a changed file is a new address. Without
        // this rule a public file is served with `public, max-age=0`, and every
        // hard load of a glass page waits a round trip to revalidate the scene
        // before it can draw it.
        source: '/liquid-glass/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
};

export default nextConfig;
