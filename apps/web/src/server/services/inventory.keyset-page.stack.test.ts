import { createHmac } from 'node:crypto';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { KeysetCursorRefusedError, type KeysetAnswer } from '@/lib/inventory/keyset-read';
import { makeServiceContext } from '@/test/supabase-mock';

import { InventoryService, type ItemListFilters } from './inventory';

// The paged list read against a REAL local database that has migration 0631 (F11-6 step b). It is skipped unless
// SPKEY_STACK=1 and the local stack's address and keys are in the environment (LOADTEST_SUPABASE_URL,
// LOADTEST_SUPABASE_ANON_KEY, LOADTEST_SUPABASE_SERVICE_ROLE_KEY), so the normal suite never runs it. The data is
// the made-up load-test organizations of the local stack (load-tests/k6/tools/seed.mjs); each member signs in with
// the password that tool derives. What it proves, with real row level security and no stub of the database:
//  - a walk of the list to its end shows every readable id exactly once, in units mode up to the ceiling and in
//    plain mode above it, at exactly the row counts the environment names (2,000/2,001 and 10,000/10,001);
//  - a cursor taken by one member and replayed by a member of another organization, or by a viewer limited to one
//    category, answers each of them only their own rows (or refuses it), never the first member's.
vi.mock('server-only', () => ({}));

const ON = process.env.SPKEY_STACK === '1';
const URL = process.env.LOADTEST_SUPABASE_URL ?? '';
const ANON = process.env.LOADTEST_SUPABASE_ANON_KEY ?? '';
const SERVICE = process.env.LOADTEST_SUPABASE_SERVICE_ROLE_KEY ?? '';

const describeStack = ON ? describe : describe.skip;

function passwordFor(email: string): string {
  return `Lt9x${createHmac('sha256', SERVICE).update(`stockpilot-loadtest:${email}`).digest('hex').slice(0, 32)}Q`;
}

interface Member {
  client: SupabaseClient;
  svc: InventoryService;
  userId: string;
  organizationId: string;
}

async function member(email: string, role: 'manager' | 'viewer', organizationId: string): Promise<Member> {
  const client = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password: passwordFor(email) });
  if (error || !data.user) throw new Error(`sign-in failed for a test member: ${error?.message}`);
  const ctx = makeServiceContext(client, { organizationId, userId: data.user.id, role }) as never;
  return { client, svc: new InventoryService(ctx), userId: data.user.id, organizationId };
}

const FILTERS: ItemListFilters = { status: 'active', itemType: 'product', sort: 'name_asc' } as ItemListFilters;

/** Every id the member's own session can read that the list shows (RLS decides), paged by id. */
async function readableIds(m: Member): Promise<Set<string>> {
  const out = new Set<string>();
  let last: string | null = null;
  for (;;) {
    let q = m.client
      .from('inventory_items')
      .select('id')
      .eq('organization_id', m.organizationId)
      .eq('item_type', 'product')
      .eq('status', 'active')
      .eq('awaiting_first_receipt', false)
      .eq('is_rental', false)
      .is('deleted_at', null)
      .order('id', { ascending: true })
      .limit(1000);
    if (last) q = q.gt('id', last);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    for (const r of data ?? []) out.add(r.id as string);
    if (!data || data.length < 1000) return out;
    last = data[data.length - 1]!.id as string;
  }
}

async function walk(m: Member, sort: 'name_asc' | 'updated_desc' | 'qty_desc', startCursor: string | null = null) {
  const ids: string[] = [];
  let cursor = startCursor;
  let first: KeysetAnswer | null = null;
  let pages = 0;
  for (;;) {
    const a = await m.svc.listKeysetPage({ ...FILTERS, sort } as ItemListFilters, {
      view: 'items',
      sort,
      cursor,
      units: 150,
      rows: 600,
    });
    first ??= a;
    pages += 1;
    for (const r of a.rows) ids.push(r.id);
    if (a.next === null) return { ids, first, pages };
    cursor = a.next;
    if (pages > 2000) throw new Error('the walk did not end');
  }
}

describeStack('the paged read against a real database with 0631', () => {
  const ORG = process.env.SPKEY_ORG ?? '';
  const EXPECT_ROWS = Number(process.env.SPKEY_EXPECT_ROWS ?? '0');
  const EXPECT_MODE = process.env.SPKEY_EXPECT_MODE ?? '';

  it(`walking the list of exactly ${EXPECT_ROWS} rows shows every readable id once (mode ${EXPECT_MODE})`, async () => {
    const m = await member(process.env.SPKEY_MANAGER ?? '', 'manager', ORG);
    const expected = await readableIds(m);
    expect(expected.size).toBe(EXPECT_ROWS);
    // The page's own switch: a plan covers a list up to the web cap, none beyond it.
    const plan = await m.svc.listPlanRows(FILTERS);
    if (EXPECT_ROWS > 2000) expect(plan).toBeNull();
    else expect(plan).not.toBeNull();
    for (const sort of ['name_asc', 'updated_desc', 'qty_desc'] as const) {
      const { ids, first } = await walk(m, sort);
      expect(first!.mode).toBe(EXPECT_MODE);
      expect(first!.total).toBe(EXPECT_ROWS);
      expect(new Set(ids).size).toBe(ids.length); // no id twice
      expect(new Set(ids)).toEqual(expected); // none missing, none foreign
    }
  }, 600_000);

  it('a cursor replayed by a member of another organization and by a viewer limited to one category gives each only their own rows', async () => {
    const owner = await member(process.env.SPKEY_MANAGER ?? '', 'manager', ORG);
    const firstPage = await owner.svc.listKeysetPage({ ...FILTERS, sort: 'name_asc' } as ItemListFilters, {
      view: 'items',
      sort: 'name_asc',
      cursor: null,
      units: 40,
    });
    expect(firstPage.next).not.toBeNull();
    const cursor = firstPage.next;
    const ownerIds = await readableIds(owner);

    const other = await member(process.env.SPKEY_OTHER_MANAGER ?? '', 'manager', process.env.SPKEY_OTHER_ORG ?? '');
    const otherIds = await readableIds(other);
    expect([...otherIds].some((id) => ownerIds.has(id))).toBe(false);

    const viewer = await member(process.env.SPKEY_VIEWER ?? '', 'viewer', ORG);
    const viewerIds = await readableIds(viewer);
    expect(viewerIds.size).toBeGreaterThan(0);
    expect(viewerIds.size).toBeLessThan(ownerIds.size);

    for (const [who, m, own] of [
      ['another organization', other, otherIds],
      ['the limited viewer', viewer, viewerIds],
    ] as const) {
      let got: string[] = [];
      try {
        const a = await m.svc.listKeysetPage({ ...FILTERS, sort: 'name_asc' } as ItemListFilters, {
          view: 'items',
          sort: 'name_asc',
          cursor,
          units: 40,
        });
        got = a.rows.map((r) => r.id);
        console.info(`[replay] ${who}: answered ${got.length} rows, mode ${a.mode}, total ${a.total}`);
      } catch (e) {
        console.info(`[replay] ${who}: refused (${(e as Error).name})`);
        // A cursor the list did not make is refused in plain words: also an answer that shows none of the other's rows.
        expect(e).toBeInstanceOf(KeysetCursorRefusedError);
      }
      for (const id of got) expect(own.has(id), `${who} was shown an id that is not theirs`).toBe(true);
      // Walking on from the replayed cursor never leaves their own rows either.
      if (got.length > 0) {
        const rest = await walk(m, 'name_asc', cursor).catch((e) => {
          expect(e).toBeInstanceOf(KeysetCursorRefusedError);
          return { ids: [] as string[] };
        });
        for (const id of rest.ids) expect(own.has(id), `${who} (walk on) was shown an id that is not theirs`).toBe(true);
      }
    }
    // And the limited viewer's own first page holds none of the manager-only rows.
    const vFirst = await viewer.svc.listKeysetPage({ ...FILTERS, sort: 'name_asc' } as ItemListFilters, {
      view: 'items',
      sort: 'name_asc',
      cursor: null,
      units: 40,
    });
    expect(vFirst.total).toBe(viewerIds.size);
  }, 600_000);
});
