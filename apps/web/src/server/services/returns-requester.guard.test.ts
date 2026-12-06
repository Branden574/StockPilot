import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Returns RX-3 guards over the requester's code paths (the token page and
 * its two public routes, the member routes, the portal actions, and the
 * requester half of the returns service):
 *
 *   • none of them reads the staff-only decision log (reasons, racks, staff
 *     names) or the restock options (racks and Staging), nor the staff
 *     replacement search (any orderable item), plan RX-3 tests;
 *   • none of them signs a storage path itself or runs inside a cached
 *     function: photos go through ItemImagesService (chunked at 1,000
 *     paths, the per-path cache its own), or on the token page through
 *     lib/item-image-signing.ts without the shared data cache, pattern 13;
 *   • none reads the order row's own token column (tokens live in
 *     order_request_secrets, read only by the resolver), sec-orders 0392.
 *
 * Comments are stripped first, so a comment may name what the code never
 * does.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..');

function code(rel: string): string {
  return readFileSync(join(SRC, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** The requester half of returns.ts: from its section marker to the end. */
function requesterHalfOfReturnsService(): string {
  const text = readFileSync(join(SRC, 'server/services/returns.ts'), 'utf8');
  const at = text.indexOf('// ── Requester-initiated returns');
  expect(at).toBeGreaterThan(0);
  return text
    .slice(at)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const REQUESTER_FILES = [
  'server/services/returns-requester.ts',
  'server/services/returns-requester-cached-photos.ts',
  'app/api/v1/public/returns/route.ts',
  'app/api/v1/public/returns/options/route.ts',
  'app/api/v1/orders/[id]/return-request/route.ts',
  'app/api/v1/orders/[id]/return-request/options/route.ts',
  'app/api/v1/orders/[id]/return-request/http.ts',
  'server/actions/portal.ts',
  'app/returns/request/[token]/page.tsx',
  // The web screens (RX-3 web stage): the token page's form, the shared
  // requester form and tracking, the portal's sheet, and their rules.
  'app/returns/request/[token]/requester-return-form.tsx',
  'components/returns/requester-return-sheet.tsx',
  'components/returns/requester-tracking.tsx',
  'components/portal/portal-return-sheet.tsx',
  'lib/returns/requester-sheet.ts',
  // RX-3 fix round 1 (L6): the member's form over the member routes.
  'components/returns/member-return-dialog.tsx',
];

/** The phone's requester files (returns RX-3 phone stage), from apps/web/src. */
const PHONE_REQUESTER_FILES = [
  '../../mobile/src/lib/requester-returns.ts',
  '../../mobile/src/lib/requester-returns-api.ts',
  '../../mobile/src/lib/use-requester-return.ts',
  '../../mobile/src/components/requester-return-sheet.tsx',
  '../../mobile/src/components/requester-tracking-card.tsx',
];

/** The screens a requester's browser runs (they receive only core's requester types). */
const REQUESTER_SCREENS = [
  'app/returns/request/[token]/requester-return-form.tsx',
  'components/returns/requester-return-sheet.tsx',
  'components/returns/requester-tracking.tsx',
  'components/portal/portal-return-sheet.tsx',
  'lib/returns/requester-sheet.ts',
  'components/returns/member-return-dialog.tsx',
];

describe('the requester code paths (returns RX-3)', () => {
  const sources: Array<[string, string]> = [
    ...REQUESTER_FILES.map((f) => [f, code(f)] as [string, string]),
    ['server/services/returns.ts (requester half)', requesterHalfOfReturnsService()],
  ];

  it.each(sources)('%s never reads the decision log, the restock options or the staff search', (_file, text) => {
    expect(text).not.toMatch(/return_decisions|return_restock_options|restockOptions|return_exchange_candidates|candidatesForOrder/);
  });

  it.each(sources)('%s never signs a path itself and never caches', (_file, text) => {
    expect(text).not.toMatch(/createSignedUrls?\b|unstable_cache|'use cache'/);
  });

  it.each(sources)("%s never reads the order row's own token column", (_file, text) => {
    expect(text).not.toMatch(/return_token|public_track_token/);
  });

  it.each(REQUESTER_SCREENS.map((f) => [f, code(f)] as [string, string]))(
    '%s never puts the token in a URL, never reads a staff read, and never guesses a size from a name',
    (_file, text) => {
      // The sizes are a POST with the token in the body (plan RX-3 API).
      expect(text).not.toMatch(/[?&]token=|\/options\/\$\{|returns\/options\?/);
      expect(text).not.toMatch(/returns-workbench|returnExchangeCandidatesAction|orderExchangeCandidatesAction|\/candidates/);
      expect(text).not.toMatch(/sizeRunStyleKey|groupBySizeRun|extractSize|custom_fields|bin_location/);
    },
  );

  // RX-3 fix round 1 (completeness critic L3): the phone's requester files
  // were outside this guard. The same rules: no token anywhere (the member's
  // session is the credential), no staff read (the returns workbench, the
  // staff routes, the candidates search), no size guessed from a name, no
  // signing.
  it.each(PHONE_REQUESTER_FILES.map((f) => [f, code(f)] as [string, string]))(
    '%s (phone) carries no token, reads no staff route, never guesses a size from a name and never signs',
    (_file, text) => {
      expect(text).not.toMatch(/\btoken\b|return_token|public_track_token/i);
      expect(text).not.toMatch(/\/api\/v1\/returns|returns-workbench|getReturnWorkbench|candidates/i);
      expect(text).not.toMatch(/sizeRunStyleKey|groupBySizeRun|extractSize|custom_fields|bin_location/);
      expect(text).not.toMatch(/createSignedUrls?\b/);
    },
  );

  it('the requester service reads the overview without the staff columns', () => {
    const text = code('server/services/returns-requester.ts');
    const select = /TRACKING_COLUMNS\s*=\s*'([^']+)'/.exec(text)?.[1] ?? '';
    expect(select).toContain('exchange_status');
    for (const col of select.split(',').map((c) => c.trim())) {
      expect(col).not.toMatch(/disposition|requester_email|requester_name|requested_by|deleted_users|warehouse_id|reason|notes|released_early|counter/);
    }
  });
});
