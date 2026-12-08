import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B52: what the AI Assistant is handed for a listed book whose record is in
 * Recovery. The service puts the sentence on the row
 * (books-import.isbn-forms.test.ts); this file follows it through the two real
 * tools and the chat loop's own call (executeToolCall), the last step before
 * the model. The assistant's reply is the model's own text, so that part is
 * checked by a run with a real model, not here.
 */

const auditMock = vi.fn();
vi.mock('@/server/services/audit', () => ({
  audit: (...args: unknown[]) => auditMock(...args),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-2.0-flash',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test',
    NEXT_PUBLIC_APP_URL: 'https://app.stockpilot.test',
  },
}));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/lib/books/lookup', async () => {
  const actual = await vi.importActual<typeof import('@/lib/books/lookup')>('@/lib/books/lookup');
  return {
    ...actual,
    lookupIsbn: vi.fn(async (isbn: string) => ({
      isbn,
      title: `Book ${isbn}`,
      authors: [],
      publisher: null,
      publishedDate: null,
      description: null,
      pageCount: null,
      thumbnailUrl: null,
      grade: null,
      source: 'google-books' as const,
    })),
  };
});

import { BOOK_IN_RECOVERY_SKIPPED } from '@/server/services/books-import';
import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import {
  executeToolCall,
  newTurnOriginRegistry,
  runWithUntrustedOrigins,
  scrubDataTags,
} from './chat';
import { TOOL_CATALOG } from './tools';

const SENTENCE =
  'Skipped: this book is in Recovery. Restore it from Settings > Recovery, then import again.';

// A checksum-valid ISBN-13 whose record is in Recovery, one that is in stock,
// and one that is not stored.
const IN_RECOVERY = '9780306406157';
const IN_STOCK = '9780140449136';
const NEW_BOOK = '9781861972712';

function stored(barcode: string, deletedAt: string | null) {
  return {
    id: `stored-${barcode}`,
    organization_id: 'org-1',
    name: `Stocked ${barcode}`,
    barcode,
    quantity_on_hand: 3,
    deleted_at: deletedAt,
  };
}

function context() {
  const stub = makeSupabaseStub({
    'inventory_items.select': servedLikePostgrest([
      stored(IN_RECOVERY, '2026-10-01T00:00:00Z'),
      stored(IN_STOCK, null),
    ]),
    'organizations.select': { data: { plan: 'enterprise' }, error: null },
    'warehouse_charters.select': { data: { charter_id: 'charter-north' }, error: null },
    'inventory_items.insert': { data: [], error: null },
  });
  return makeServiceContext(stub.client, { organizationId: 'org-1' }) as never;
}

/** One tool call as the chat loop makes it, inside a turn. */
function call(name: string, args: Record<string, unknown>) {
  return runWithUntrustedOrigins(newTurnOriginRegistry(), () =>
    executeToolCall(TOOL_CATALOG[name]!, name, args, context()),
  );
}

type PreviewRow = { isbn: string; status: string; error: string | null };

beforeEach(() => vi.clearAllMocks());

describe('what the assistant is handed for a listed book that is in Recovery', () => {
  it('the sentence is the approved one', () => {
    expect(BOOK_IN_RECOVERY_SKIPPED).toBe(SENTENCE);
  });

  it('the preview carries the sentence on that book and on no other', async () => {
    const preview = (await call('previewBulkBookImport', {
      isbns: [IN_RECOVERY, IN_STOCK, NEW_BOOK],
    })) as { rows: PreviewRow[] };

    const byIsbn = new Map(preview.rows.map((r) => [r.isbn, r]));
    const inRecovery = byIsbn.get(IN_RECOVERY)!;
    expect(inRecovery.status).toBe('duplicate_in_db');
    // Whole and unchanged inside the loop's data envelope, which never
    // reaches a person (scrubDataTags takes it off the reply).
    expect(inRecovery.error).toBe(`<data>${SENTENCE}</data>`);
    expect(scrubDataTags(inRecovery.error!)).toBe(SENTENCE);

    expect(byIsbn.get(IN_STOCK)).toMatchObject({ status: 'duplicate_in_db', error: null });
    expect(byIsbn.get(NEW_BOOK)).toMatchObject({ status: 'ready', error: null });
    expect(JSON.stringify(preview).split('in Recovery')).toHaveLength(2);
  });

  it('the import result lists that book with the sentence and counts it as skipped', async () => {
    const result = (await call('executeBulkBookImport', {
      isbns: [IN_RECOVERY, IN_STOCK],
      warehouseId: 'wh-a',
    })) as {
      created: number;
      skipped: number;
      failed: unknown[];
      skippedInRecovery: Array<{ isbn: string; reason: string }>;
    };

    expect(result).toMatchObject({ created: 0, skipped: 2, failed: [] });
    expect(result.skippedInRecovery).toHaveLength(1);
    expect(result.skippedInRecovery[0]!.isbn).toBe(IN_RECOVERY);
    expect(scrubDataTags(result.skippedInRecovery[0]!.reason)).toBe(SENTENCE);
  });

  it('a list with no book in Recovery carries the sentence nowhere', async () => {
    const preview = await call('previewBulkBookImport', { isbns: [IN_STOCK, NEW_BOOK] });
    const result = await call('executeBulkBookImport', { isbns: [IN_STOCK], warehouseId: 'wh-a' });
    expect(JSON.stringify([preview, result])).not.toContain('in Recovery');
  });
});
