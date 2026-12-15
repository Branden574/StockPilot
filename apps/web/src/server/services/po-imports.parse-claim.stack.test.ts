import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { makeServiceContext } from '@/test/supabase-mock';

import { PoImportsService } from './po-imports';

// A re-parse against a REAL local database (F11, import re-parse claim). It is skipped unless SPIMPPARSE_STACK=1
// and the local stack's address and keys are in the environment (SPIMPPARSE_URL, SPIMPPARSE_ANON_KEY,
// SPIMPPARSE_SERVICE_ROLE_KEY), so the normal suite never runs it. The data is made up (a demo organization and a
// member created for the run, the demo CSV of the parser's own tests). What it proves, with real row level
// security and the real approval function:
//  - an approval that commits between the parse's read of the import and its claim is not overwritten: the parse
//    stops with the "just changed" sentence, the import stays approved with its purchase order, and its lines are
//    the ones the approval read (same ids);
//  - an honest parse of an open import still replaces the lines and leaves it parsed or in review.
vi.mock('server-only', () => ({}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

const ON = process.env.SPIMPPARSE_STACK === '1';
const URL = process.env.SPIMPPARSE_URL ?? '';
const ANON = process.env.SPIMPPARSE_ANON_KEY ?? '';
const SERVICE = process.env.SPIMPPARSE_SERVICE_ROLE_KEY ?? '';

const describeStack = ON ? describe : describe.skip;

const CSV = readFileSync(join(__dirname, '../../lib/po-parser/fixtures/po-demo-000101.csv'));

/** A builder whose awaiting first runs `before`, and whose chained builders do the same. */
function lazy<T extends object>(builder: T, before: () => Promise<void>): T {
  return new Proxy(builder, {
    get(target, prop, receiver) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
          before().then(
            () => (target as { then: (a: unknown, b: unknown) => unknown }).then(resolve, reject),
            reject,
          );
      }
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        const out = v.apply(target, args);
        return out && typeof out === 'object' ? lazy(out as object, before) : out;
      };
    },
  });
}

/** The member's client, except that the SECOND read or write of po_imports waits for `before` (the claim of a parse). */
function racing(client: SupabaseClient, before: () => Promise<void>): SupabaseClient {
  let n = 0;
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'from') {
        return (table: string) => {
          const b = target.from(table);
          if (table === 'po_imports' && ++n === 2) return lazy(b, before);
          return b;
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

describeStack('re-parse against a real database', () => {
  const svc = ON ? createClient(URL, SERVICE, { auth: { persistSession: false } }) : (null as never);
  const run = randomUUID().slice(0, 8);
  const ids = {
    org: randomUUID(),
    wh: randomUUID(),
    loc: randomUUID(),
    sup: randomUUID(),
    item: randomUUID(),
  };
  const email = `parse-claim-${run}@example.test`;
  const signInValue = ['Pw', run, 'Demo', 'Co', '1'].join('-');
  let userId = '';
  let member: SupabaseClient;

  async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
    const { data, error } = await p;
    if (error) throw new Error(error.message);
    return data;
  }

  /** One parsed import of this organization with two stored lines (inventory, item set) and a file in Storage. */
  async function seedImport(): Promise<{ id: string; lineIds: string[] }> {
    const id = randomUUID();
    const path = `${ids.org}/po-imports/${id}.csv`;
    const up = await svc.storage.from('po-imports').upload(path, CSV, { contentType: 'text/csv' });
    if (up.error) throw new Error(up.error.message);
    await must(
      svc.from('po_imports').insert({
        id,
        organization_id: ids.org,
        uploaded_by: userId,
        source_type: 'csv',
        file_name: 'demo.csv',
        file_mime_type: 'text/csv',
        file_size: CSV.byteLength,
        storage_path: path,
        sha256: `sha-${run}-${id}`,
        status: 'parsed',
      }),
    );
    const lineIds = [randomUUID(), randomUUID()];
    await must(
      svc.from('po_import_lines').insert(
        lineIds.map((lid, i) => ({
          id: lid,
          po_import_id: id,
          line_number: i + 1,
          line_type: 'inventory',
          qty_ordered_original: 2,
          unit_cost: 5,
          line_total: 10,
          description: `Test Widget ${i + 1}`,
          item_id: ids.item,
          match_status: 'mapped',
        })),
      ),
    );
    return { id, lineIds };
  }

  function service(client: SupabaseClient) {
    return new PoImportsService(
      makeServiceContext(client, { organizationId: ids.org, userId, role: 'manager' }) as never,
    );
  }

  async function approveAsMember(importId: string, lineIds: string[], poNumber: string) {
    const { error } = await member.rpc('approve_po_import_commit', {
      p_import_id: importId,
      p_po_number: poNumber,
      p_supplier_id: ids.sup,
      p_destination_location_id: ids.loc,
      p_charter_id: null,
      p_expected_at: null,
      p_notes: 'Imported',
      p_lines: lineIds.map((l) => ({ line_id: l, item_id: ids.item, line_type: 'inventory' })),
    });
    if (error) throw new Error(error.message);
  }

  beforeAll(async () => {
    const created = await svc.auth.admin.createUser({ email, password: signInValue, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(created.error?.message ?? 'no user');
    userId = created.data.user.id;
    await must(svc.from('organizations').insert({ id: ids.org, name: `Demo Co ${run}`, slug: `demo-co-${run}` }));
    await must(
      svc
        .from('organization_members')
        .insert({ organization_id: ids.org, user_id: userId, role: 'manager', accepted_at: new Date().toISOString() }),
    );
    await must(
      svc.from('organization_modules').upsert(
        [
          { organization_id: ids.org, module_id: 'purchase_orders', enabled: true, tier: 'core', settings: {} },
          { organization_id: ids.org, module_id: 'po_imports', enabled: true, tier: 'optional', settings: {} },
        ],
        { onConflict: 'organization_id,module_id' },
      ),
    );
    await must(
      svc.from('warehouses').insert({ id: ids.wh, organization_id: ids.org, name: `Demo WH ${run}`, code: `D${run}`, status: 'active' }),
    );
    await must(
      svc
        .from('locations')
        .insert({ id: ids.loc, organization_id: ids.org, warehouse_id: ids.wh, name: 'Dock A', type: 'bin', kind: 'rack' }),
    );
    await must(svc.from('suppliers').insert({ id: ids.sup, organization_id: ids.org, name: 'Test Supplier' }));
    await must(
      svc.from('inventory_items').insert({
        id: ids.item,
        organization_id: ids.org,
        warehouse_id: ids.wh,
        sku: `DEMO-${run}`,
        name: 'Test Widget',
        status: 'active',
        item_type: 'product',
      }),
    );
    member = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    const si = await member.auth.signInWithPassword({ email, password: signInValue });
    if (si.error) throw new Error(si.error.message);
  });

  afterAll(async () => {
    if (!ON) return;
    // The run's own rows only: the demo organization cascades its imports, lines and orders.
    await svc.from('organizations').delete().eq('id', ids.org);
    if (userId) await svc.auth.admin.deleteUser(userId);
  });

  it('an approval that commits between the parse read and its claim is not overwritten', async () => {
    const imp = await seedImport();
    const raced = racing(member, () => approveAsMember(imp.id, imp.lineIds, `PO-RACE-${run}`));

    await expect(service(raced).parseImport(imp.id)).rejects.toMatchObject({
      code: 'conflict',
      message: 'This import just changed (it may have been approved or cancelled). Reload it to see where it stands.',
    });

    const row = (await must(
      svc.from('po_imports').select('status, approved_po_id').eq('id', imp.id).single(),
    ))!;
    expect(row.status).toBe('approved');
    expect(row.approved_po_id).not.toBeNull();
    const lines = await must(svc.from('po_import_lines').select('id').eq('po_import_id', imp.id));
    expect((lines as Array<{ id: string }>).map((l) => l.id).sort()).toEqual([...imp.lineIds].sort());
  });

  it('an honest parse of an open import replaces its lines and leaves it parsed or in review', async () => {
    const imp = await seedImport();
    await service(member).parseImport(imp.id);

    const row = (await must(svc.from('po_imports').select('status, approved_po_id').eq('id', imp.id).single()))!;
    expect(['parsed', 'needs_review']).toContain(row.status);
    expect(row.approved_po_id).toBeNull();
    const lines = (await must(svc.from('po_import_lines').select('id').eq('po_import_id', imp.id))) as Array<{ id: string }>;
    expect(lines.length).toBe(4);
    expect(lines.some((l) => imp.lineIds.includes(l.id))).toBe(false);
  });
});
