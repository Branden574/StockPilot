#!/usr/bin/env node
// Seeds a throwaway load-test organization on the LOCAL Supabase stack.
//
//   node load-tests/k6/tools/seed.mjs --items 1000 --users-per-role 20 --out <manifest.json>
//
// Needs (from the environment, never printed):
//   LOADTEST_DB_URL                      postgresql://...@127.0.0.1:<port>/postgres
//   LOADTEST_SUPABASE_URL                http://127.0.0.1:<port>
//   LOADTEST_SUPABASE_SERVICE_ROLE_KEY   the local stack's service key
// Refuses any address that is not this machine.
//
// What it makes, all made up:
//   - one organization (enterprise plan, every module on, authenticator
//     policy optional so no synthetic account is asked for a code)
//   - accounts per role: owner, admin, manager, staff, viewer, and staff
//     limited to the first warehouse ("staff_one_warehouse"), each with a
//     password derived from the service key (accountPassword below)
//   - warehouses (the first gets 70% of the items), categories, suppliers
//   - N items with stock; the item insert trigger (tg_seed_initial_level)
//     creates each item's holding in its warehouse's Unplaced location, and an
//     'initial' stock movement is written beside it, as the app's create does
//   - open purchase orders with very large lines, so receive tests never
//     close them
// Every write batch is at most ~36k rows in one transaction (items, their
// holdings and their opening movements, 12k items a batch). ANALYZE at the end.
//
// The manifest (no keys, no tokens) lists the organization, the accounts and
// the id pools the k6 workload draws from. teardown.mjs removes all of it.
//
// CADENCE LAYOUT (every option below is off unless given; without them the
// seeder writes exactly what it always wrote):
//   --accounts N              N accounts over seven personas (owner, admin, manager,
//                             staff, staff_one_warehouse, viewer, viewer_one_warehouse),
//                             head-count from --headcount "5,25,60,120,160,80,50" or
//                             scaled from those shares. The restricted personas get one
//                             warehouse each, spread evenly over the warehouses. Items
//                             are spread evenly over the warehouses, and each warehouse
//                             gets its own purchase orders and write pools. The ids the
//                             cadence workload draws from go to <manifest>.cadence.json.
//   --pick-orders-per-account S  per account that can pick, for each of S round slots, one
//                             order in the picking stage with one line, in every warehouse
//                             the account can write to, so two accounts never share one
//   --count-slots S           per account that can count and post (manager and above), for
//                             each of S round slots, one open cycle count with one line of
//                             an item no other write touches
//   --movements-per-item N    opening movement plus (N-1 rounded down to pairs) +1/-1
//                             movements per item with stock (default 1: the opening only)
//   --photos N                N rows of photo METADATA (no object is stored)
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { headcounts, parseHeadcounts, PERSONAS, restrictedWarehouse } from '../lib/cadence.js';
import { authAdmin, lit, localSupabase, parseArgs, pool, psql, psqlJson } from './local.mjs';

export const ROLES = ['owner', 'admin', 'manager', 'staff', 'viewer', 'staff_one_warehouse'];
/** Personas limited to one warehouse (cadence layout). */
const RESTRICTED = ['staff_one_warehouse', 'viewer_one_warehouse'];
/** The member role each persona signs in as. */
const MEMBER_ROLE = { staff_one_warehouse: 'staff', viewer_one_warehouse: 'viewer' };
/** Personas that can pick an order (items:update) and that can count and post a cycle count. */
const PICKERS = ['owner', 'admin', 'manager', 'staff', 'staff_one_warehouse'];
const COUNTERS = ['owner', 'admin', 'manager'];
const ITEM_BATCH = 12000;
const EMAIL_DOMAIN = 'example.com';

const ADJECTIVES = [
  'Blue',
  'Red',
  'Green',
  'Black',
  'White',
  'Large',
  'Small',
  'Heavy',
  'Light',
  'Clear',
  'Yellow',
  'Gray',
];
const NOUNS = [
  'Cable Ties',
  'Notebook',
  'Marker',
  'Stapler',
  'Binder',
  'Folder',
  'Pencil',
  'Eraser',
  'Scissors',
  'Ruler',
  'Glue Stick',
  'Calculator',
  'Backpack',
  'Lunch Box',
  'Water Bottle',
  'Crayons',
  'Paint Set',
  'Brush',
  'Tape Roll',
  'Label Pack',
  'Battery Pack',
  'Extension Cord',
  'Headphones',
  'Mouse',
  'Keyboard',
  'Charger',
  'Clipboard',
  'Whiteboard',
  'Sticky Notes',
  'Index Cards',
  'Paper Ream',
  'Envelope',
  'Box Cutter',
  'Gloves',
  'Safety Glasses',
  'Hand Sanitizer',
  'Tissue Box',
  'Paper Towel',
  'Trash Bags',
  'Mop Head',
];
const CATEGORIES = [
  'Office Supplies',
  'Classroom',
  'Art',
  'Technology',
  'Cleaning',
  'Safety',
  'Furniture',
  'Books',
  'Sports',
  'Kitchen',
  'Electrical',
  'Paper',
];

/**
 * Each account's password: derived from the local service key and the email,
 * never stored. k6 setup() derives the same one to sign in (lib/auth.js
 * accountPassword); the wrapping meets the stack's rule of lower, upper and digits.
 */
export function accountPassword(serviceKey, email) {
  return `Lt9x${createHmac('sha256', serviceKey).update(`stockpilot-loadtest:${email}`).digest('hex').slice(0, 32)}Q`;
}

function emailFor(runId, role, n) {
  return `loadtest+${runId}-${role.replace(/_/g, '-')}-${n}@${EMAIL_DOMAIN}`;
}

/**
 * The cadence layout's extra data (see the header): history movements, purchase
 * orders and write pools for every warehouse, picking orders, open cycle counts
 * and photo metadata rows. Returns what goes into <manifest>.cadence.json.
 * Everything is in the throwaway organization; ids come from the database.
 */
function seedCadence({ orgId, runId, owner, users, whIds, supIds, poCount, linesPerPo, movementsPerItem, pickSlots, countSlots, photos, log }) {
  const W = whIds.length;
  const org = lit(orgId);
  // History: pairs of +1/-1 movements per item with stock, so the item's quantity does not move.
  const pairs = Math.floor((movementsPerItem - 1) / 2);
  if (pairs > 0) {
    const maxG = Number(psql(`select coalesce(max((substring(sku from '[0-9]{6}$'))::int), 0) from public.inventory_items where organization_id = ${org};`).trim());
    const batch = Math.max(500, Math.floor(30000 / (2 * pairs)));
    for (let a = 1; a <= maxG; a += batch) {
      psql(`
begin;
set local stockpilot.derived_write = 'on';
insert into public.stock_movements (organization_id, item_id, movement_type, quantity_change,
                                    previous_quantity, new_quantity, user_id, reason)
select i.organization_id, i.id, case when k = 1 then 'add' else 'remove' end,
       case when k = 1 then 1 else -1 end,
       case when k = 1 then i.quantity_on_hand else i.quantity_on_hand + 1 end,
       case when k = 1 then i.quantity_on_hand + 1 else i.quantity_on_hand end,
       ${lit(owner.id)}, 'Opening history'
  from public.inventory_items i
 cross join generate_series(1, ${pairs}) p
 cross join generate_series(1, 2) k
 where i.organization_id = ${org} and i.quantity_on_hand > 0
   and (substring(i.sku from '[0-9]{6}$'))::int between ${a} and ${Math.min(maxG, a + batch - 1)};
commit;
`);
    }
    log(`history: ${pairs * 2} extra movements per item with stock`);
  }

  // Purchase orders for the warehouses after the first (the first has November's).
  for (let w = 1; w < W; w++) {
    const ids = Array.from({ length: poCount }, () => randomUUID());
    psql(`
begin;
insert into public.purchase_orders (id, organization_id, po_number, supplier_id, status, ordered_at, created_by)
values ${ids
      .map(
        (p, i) =>
          `(${lit(p)}, ${org}, ${lit(`LT-${runId}-PO-W${w + 1}-${String(i + 1).padStart(3, '0')}`)}, ${lit(supIds[i % supIds.length])}, 'ordered', now(), ${lit(owner.id)})`,
      )
      .join(',\n')};
insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost)
select ${org}, (array[${ids.map(lit).join(',')}]::uuid[])[1 + (rn - 1) / ${linesPerPo}], id, 1000000, unit_cost
  from (select id, unit_cost, row_number() over (order by sku) rn
          from public.inventory_items
         where organization_id = ${org} and warehouse_id = ${lit(whIds[w])}
           and status = 'active' and item_type = 'product') s
 where rn <= ${poCount * linesPerPo};
commit;
`);
  }
  log(`purchase orders in every warehouse (${poCount} x ${linesPerPo} lines each)`);

  // Accounts, in the order of the manifest (PERSONAS order, then number).
  const accounts = [];
  for (const persona of PERSONAS)
    for (const u of users.filter((x) => x.role === persona))
      accounts.push({ userId: u.id, persona, ordinal: u.n - 1 });
  const counters = accounts.filter((a) => COUNTERS.includes(a.persona));
  const pickers = accounts.filter((a) => PICKERS.includes(a.persona));
  for (const a of accounts)
    a.wh = RESTRICTED.includes(a.persona) ? restrictedWarehouse(a.ordinal, W) : null;

  // Items that no write pool uses: one per count slot of each counter, fixed to a warehouse.
  const countWh = (a, slot) => (counters.indexOf(a) + slot) % W;
  const needCount = Array.from({ length: W }, () => 0);
  for (const a of counters) for (let s = 0; s < countSlots; s++) needCount[countWh(a, s)]++;

  const eligible = (w) => `
    select i.id, i.sku, i.barcode, i.name, i.quantity_on_hand, row_number() over (order by md5(i.id::text)) rn
      from public.inventory_items i
     where i.organization_id = ${org} and i.warehouse_id = ${lit(whIds[w])} and i.status = 'active'
       and i.item_type = 'product' and i.quantity_on_hand >= 40 and i.order_catalog_visible
       and not exists (select 1 from public.purchase_order_items l where l.item_id = i.id)`;
  const pools = psqlJson(`
select json_build_object(
${whIds
    .map(
      (_id, w) => `  'w${w}', json_build_object(
    'read', (select coalesce(json_agg(r), '[]') from (
        select id, sku, barcode, name from public.inventory_items
         where organization_id = ${org} and warehouse_id = ${lit(whIds[w])} and status = 'active'
         order by md5(id::text) limit 500) r),
    'other', (select coalesce(json_agg(r), '[]') from (
        select id, sku from public.inventory_items
         where organization_id = ${org} and warehouse_id <> ${lit(whIds[w])} and status = 'active'
         order by md5(id::text) limit 100) r),
    'receive', (select coalesce(json_agg(r), '[]') from (
        select l.purchase_order_id as "poId", l.item_id as "itemId", ${lit(whIds[w])} as "warehouseId"
          from public.purchase_order_items l join public.inventory_items i on i.id = l.item_id
         where l.organization_id = ${org} and i.warehouse_id = ${lit(whIds[w])}
         order by l.purchase_order_id, l.item_id) r),
    'order', (select coalesce(json_agg(r), '[]') from (
        select id, warehouse_id as "warehouseId" from (${eligible(w)}) e
          join public.inventory_items i2 using (id) order by rn limit 200) r),
    'eligibleCount', (select count(*) from (${eligible(w)}) e),
    'adjust', (select coalesce(json_agg(r), '[]') from (
        select id from (${eligible(w)}) e
         where rn <= (select count(*) from (${eligible(w)}) e2) - ${needCount[w]}
         order by rn limit 400) r),
    'count', (select coalesce(json_agg(r), '[]') from (
        select id, quantity_on_hand as expected from (${eligible(w)}) e
         where rn > (select count(*) from (${eligible(w)}) e2) - ${needCount[w]}
         order by rn) r)
  )`,
    )
    .join(',\n')}
);`);
  for (let w = 0; w < W; w++) {
    const p = pools[`w${w}`];
    if (p.adjust.length < 5 || p.count.length < needCount[w])
      throw new Error(
        `Warehouse ${w + 1} has ${p.eligibleCount} items fit for the write pools and needs ${needCount[w]} of them for cycle counts: seed more items or fewer --count-slots.`,
      );
    if (p.receive.length === 0) throw new Error(`Warehouse ${w + 1} has no purchase order line.`);
  }

  // Picking orders: one per (account that can pick, slot), one line, in every warehouse the account can write to.
  if (pickSlots > 0) {
    const targets = [];
    for (const a of pickers) {
      const whs = a.wh === null ? whIds.map((_x, i) => i) : [a.wh];
      for (const w of whs) targets.push(`(${lit(a.userId)}, ${a.ordinal}, ${w})`);
    }
    const rows = psqlJson(`
begin;
create temp table _pick_targets(user_id uuid, ord int, w int) on commit drop;
insert into _pick_targets values ${targets.join(',\n')};
create temp table _picks on commit drop as
  select t.user_id, t.ord, t.w, s as slot, gen_random_uuid() as order_id, gen_random_uuid() as line_id,
         coalesce(${whIds.map((_x, w) => `case when t.w = ${w} then (array[${pools[`w${w}`].adjust.slice(0, 300).map((r) => lit(r.id)).join(',')}]::uuid[])[1 + (t.ord * 7 + s * 13) % ${Math.min(300, pools[`w${w}`].adjust.length)}] end`).join(',\n          ')}
         ) as item_id
    from _pick_targets t cross join generate_series(0, ${pickSlots - 1}) s;
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, requester_name,
                                   source, fulfillment_type, assigned_picker_id, picking_claimed_at, picking_claimed_by,
                                   pick_slip_generated_at, notes)
select p.order_id, ${org}, (array[${whIds.map(lit).join(',')}]::uuid[])[p.w + 1], 'picking_in_progress', p.user_id, 'Load test',
       'internal', 'pickup', p.user_id, now(), p.user_id, now(), 'Load test pick'
  from _picks p;
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested)
select p.line_id, p.order_id, p.item_id, 1 from _picks p;
select coalesce(json_agg(json_build_object('u', user_id, 's', slot, 'w', w, 'o', order_id, 'l', line_id, 'i', item_id)), '[]') from _picks;
commit;
`);
    for (const r of rows) {
      const a = accounts.find((x) => x.userId === r.u);
      (a.picks ||= [])[r.s] ||= [];
      a.picks[r.s].push({ w: r.w, o: r.o, l: r.l, i: r.i });
    }
    log(`${rows.length} picking orders (${pickSlots} slots)`);
  }

  // Cycle counts: one open count per (counter, slot), one line, an item nothing else writes.
  if (countSlots > 0) {
    const used = Array.from({ length: W }, () => 0);
    const vals = [];
    const list = [];
    for (const a of counters)
      for (let s = 0; s < countSlots; s++) {
        const w = countWh(a, s);
        const it = pools[`w${w}`].count[used[w]++];
        const countId = randomUUID();
        const lineId = randomUUID();
        vals.push(`(${lit(countId)}, ${lit(lineId)}, ${lit(a.userId)}, ${lit(whIds[w])}, ${lit(it.id)}, ${Number(it.expected)})`);
        list.push({ a, s, w, c: countId, l: lineId, i: it.id, e: Number(it.expected) });
      }
    psql(`
begin;
create temp table _counts(count_id uuid, line_id uuid, user_id uuid, wh uuid, item_id uuid, expected numeric) on commit drop;
insert into _counts values ${vals.join(',\n')};
insert into public.cycle_counts (id, organization_id, warehouse_id, status, started_by, assigned_to, scope)
select count_id, ${org}, wh, 'in_progress', user_id, user_id, 'selection' from _counts;
insert into public.cycle_count_lines (id, cycle_count_id, item_id, expected_quantity, warehouse_id)
select line_id, count_id, item_id, expected, wh from _counts;
commit;
`);
    for (const x of list) (x.a.counts ||= [])[x.s] = { c: x.c, l: x.l, i: x.i, e: x.e, w: x.w };
    log(`${list.length} open cycle counts of one line (${countSlots} slots)`);
  }

  // Photo metadata only: no object is stored, so a signed address would not open one.
  if (photos > 0) {
    psql(`
begin;
insert into public.item_images (organization_id, item_id, storage_path, alt, sort_order, is_primary)
select ${org}, i.id, 'loadtest/' || ${lit(runId)} || '/' || i.id || '.jpg', 'Load test photo', 0, true
  from public.inventory_items i
 where i.organization_id = ${org} and i.status = 'active'
 order by i.sku limit ${photos};
commit;
`);
    log(`${photos} photo metadata rows (no objects)`);
  }

  psql(`analyze public.stock_movements; analyze public.order_requests; analyze public.order_request_lines;
analyze public.cycle_counts; analyze public.cycle_count_lines; analyze public.purchase_order_items; analyze public.item_images;`);

  return {
    version: 1,
    warehouses: whIds.map((id, i) => ({ id, code: `LT-W${i + 1}` })),
    accounts,
    byWarehouse: whIds.map((_id, w) => {
      const p = pools[`w${w}`];
      return { read: p.read, other: p.other, receive: p.receive, order: p.order, adjust: p.adjust.map((r) => r.id) };
    }),
    // The hot item: the first of the first warehouse's adjust pool. The hot location is that
    // warehouse's Unplaced location, which holds every item's stock.
    hot: { itemId: pools.w0.adjust[0].id, warehouse: 0 },
    pickSlots,
    countSlots,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const items = Number(args.items ?? 1000);
  const usersPerRole = Number(args['users-per-role'] ?? 20);
  const warehouseCount = Math.max(2, Number(args.warehouses ?? 2));
  const poCount = Number(args.pos ?? (args.accounts !== undefined ? 2 : 8));
  const linesPerPo = Number(args['lines-per-po'] ?? 25);
  const out = args.out;
  // The cadence layout: only when --accounts is given (see the header).
  const cadence = args.accounts !== undefined;
  const accounts = cadence ? Number(args.accounts) : 0;
  const headcount = cadence
    ? args.headcount
      ? parseHeadcounts(args.headcount)
      : headcounts(accounts)
    : null;
  if (cadence && Object.values(headcount).reduce((a, b) => a + b, 0) !== accounts)
    throw new Error('--headcount must add up to --accounts.');
  const pickSlots = Number(args['pick-orders-per-account'] ?? 0);
  const countSlots = Number(args['count-slots'] ?? 0);
  const movementsPerItem = Number(args['movements-per-item'] ?? 1);
  const photos = Number(args.photos ?? 0);
  for (const [name, v, max] of [
    ['--pick-orders-per-account', pickSlots, 400],
    ['--count-slots', countSlots, 400],
    ['--movements-per-item', movementsPerItem, 100],
    ['--photos', photos, 200000],
  ])
    if (!Number.isInteger(v) || v < (name === '--movements-per-item' ? 1 : 0) || v > max)
      throw new Error(`${name} must be a whole number up to ${max}.`);
  if (!cadence && (pickSlots || countSlots || photos || args.headcount))
    throw new Error('--pick-orders-per-account, --count-slots, --photos and --headcount need --accounts.');
  if (!out) throw new Error('--out <manifest.json> is required');
  if (!Number.isInteger(items) || items < 100 || items > 200000)
    throw new Error('--items must be 100..200000');
  if (!Number.isInteger(usersPerRole) || usersPerRole < 1 || usersPerRole > 200) {
    throw new Error('--users-per-role must be 1..200');
  }

  // Both checked before anything connects (localSupabase and psql refuse a
  // non-loopback address).
  const sb = localSupabase();
  psql('select 1;');

  const runId = String(args['run-id'] ?? randomUUID().slice(0, 8))
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
  // teardown.mjs --all recognises a load-test organization by this shape.
  if (!/^[a-z0-9]{4,16}$/.test(runId)) throw new Error('--run-id must be 4-16 letters or digits');
  const orgId = randomUUID();
  const t0 = Date.now();
  const log = (m) => console.log(`[seed ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

  // ── Accounts (GoTrue admin API, so each account is a complete auth user) ──
  const wanted = [];
  if (cadence) {
    for (const role of PERSONAS) for (let n = 1; n <= headcount[role]; n++) wanted.push({ role, n });
  } else {
    for (const role of ROLES) for (let n = 1; n <= usersPerRole; n++) wanted.push({ role, n });
  }
  const users = await pool(wanted, 8, async ({ role, n }) => {
    const email = emailFor(runId, role, n);
    const u = await authAdmin(sb, 'POST', '/admin/users', {
      email,
      password: accountPassword(sb.serviceKey, email),
      email_confirm: true,
      user_metadata: { full_name: `Load ${role.replace(/_/g, ' ')} ${n}` },
    });
    return { role, n, email, id: u.id };
  });
  log(`${users.length} accounts`);

  const owner = users.find((u) => u.role === 'owner');
  const whIds = Array.from({ length: warehouseCount }, () => randomUUID());
  const catIds = CATEGORIES.map(() => randomUUID());
  const supIds = [randomUUID(), randomUUID(), randomUUID()];

  // ── Organization, members, warehouses, categories, suppliers ──
  const memberRows = users
    .map((u) => {
      const role = MEMBER_ROLE[u.role] ?? u.role;
      return `(${lit(orgId)}, ${lit(u.id)}, ${lit(role)}, now(), false)`;
    })
    .join(',\n');
  const assignRows = [];
  for (const u of users) {
    if (!['staff', 'viewer', ...RESTRICTED].includes(u.role)) continue;
    // November: the one restricted persona has the first warehouse. Cadence: each
    // restricted account has the warehouse its ordinal gives, evenly over all.
    const whs = RESTRICTED.includes(u.role)
      ? [cadence ? whIds[restrictedWarehouse(u.n - 1, warehouseCount)] : whIds[0]]
      : whIds;
    whs.forEach((w, i) => assignRows.push(`(${lit(orgId)}, ${lit(u.id)}, ${lit(w)}, ${i === 0})`));
  }
  psql(`
begin;
insert into public.organizations (id, name, slug, plan, mfa_policy, all_modules_comp, timezone, domain_pack)
values (${lit(orgId)}, ${lit(`Load Test Org ${runId}`)}, ${lit(`loadtest-${runId}`)}, 'enterprise', 'optional', true,
        'America/Los_Angeles', 'charter_school');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses)
values ${memberRows};
update public.user_profiles p set default_organization_id = ${lit(orgId)},
  full_name = coalesce(p.full_name, 'Load account')
 where p.id in (${users.map((u) => lit(u.id)).join(',')});
insert into public.warehouses (id, organization_id, name, code, status)
values ${whIds.map((w, i) => `(${lit(w)}, ${lit(orgId)}, ${lit(i === 0 ? 'Main Warehouse' : `Annex ${i}`)}, ${lit(`LT-W${i + 1}`)}, 'active')`).join(',\n')};
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
values ${assignRows.join(',\n')};
insert into public.categories (id, organization_id, name)
values ${CATEGORIES.map((c, i) => `(${lit(catIds[i])}, ${lit(orgId)}, ${lit(c)})`).join(',\n')};
insert into public.suppliers (id, organization_id, name)
values ${supIds.map((s, i) => `(${lit(s)}, ${lit(orgId)}, ${lit(`Sample Supplier ${i + 1}`)})`).join(',\n')};
${whIds.map((w) => `select public.ensure_warehouse_placement_locations(${lit(w)});`).join('\n')}
commit;
`);
  log(`organization ${orgId} (slug loadtest-${runId}), ${warehouseCount} warehouses`);

  // ── Items: the insert trigger makes the holding; the opening movement beside it ──
  const whArr = `array[${whIds.map(lit).join(',')}]::uuid[]`;
  const catArr = `array[${catIds.map(lit).join(',')}]::uuid[]`;
  const adjArr = `array[${ADJECTIVES.map(lit).join(',')}]`;
  const nounArr = `array[${NOUNS.map(lit).join(',')}]`;
  // Warehouse of item g: the first warehouse for 7 in 10, the rest share 3 in 10.
  // Cadence layout: even over the warehouses.
  const whExpr = cadence
    ? `1 + g % ${warehouseCount}`
    : `case when g % 10 < 7 then 1 else 2 + (g % 10 - 7) % ${warehouseCount - 1} end`;
  for (let start = 1; start <= items; start += ITEM_BATCH) {
    const end = Math.min(items, start + ITEM_BATCH - 1);
    psql(`
begin;
set local stockpilot.derived_write = 'on';
with ins as (
  insert into public.inventory_items (
    organization_id, warehouse_id, category_id, sku, barcode, name, unit_cost, retail_price,
    quantity_on_hand, reorder_point, reorder_quantity, status, order_catalog_visible, created_by)
  select ${lit(orgId)},
         (${whArr})[${whExpr}],
         (${catArr})[1 + g % ${CATEGORIES.length}],
         'LT-W' || (${whExpr}) || '-' || lpad(g::text, 6, '0'),
         'LTB' || lpad(g::text, 9, '0'),
         (${adjArr})[1 + g % ${ADJECTIVES.length}] || ' ' || (${nounArr})[1 + (g / ${ADJECTIVES.length}) % ${NOUNS.length}] || ' ' || (g % 97),
         round((1 + (g * 7919) % 5000 / 100.0)::numeric, 2),
         round((2 + (g * 7919) % 9000 / 100.0)::numeric, 2),
         case when g % 50 = 0 then 0 when g % 13 = 0 then 0 when g % 7 = 0 then 2 + g % 6 else 40 + (g * 37) % 460 end,
         case when g % 5 = 0 then 10 + g % 20 else 0 end,
         case when g % 5 = 0 then 50 else 0 end,
         case when g % 50 = 0 then 'archived' else 'active' end,
         g % 5 <> 1,
         ${lit(owner.id)}
    from generate_series(${start}, ${end}) g
  returning id, organization_id, quantity_on_hand
)
insert into public.stock_movements (organization_id, item_id, movement_type, quantity_change,
                                    previous_quantity, new_quantity, user_id, reason)
select organization_id, id, 'initial', quantity_on_hand, 0, quantity_on_hand, ${lit(owner.id)}, 'Opening stock'
  from ins where quantity_on_hand > 0;
commit;
`);
    log(`items ${start}..${end}`);
  }

  // ── Open purchase orders with very large lines, on first-warehouse items ──
  const poIds = Array.from({ length: poCount }, () => randomUUID());
  psql(`
begin;
insert into public.purchase_orders (id, organization_id, po_number, supplier_id, status, ordered_at, created_by)
values ${poIds
    .map(
      (p, i) =>
        `(${lit(p)}, ${lit(orgId)}, ${lit(`LT-${runId}-PO-${String(i + 1).padStart(3, '0')}`)}, ${lit(supIds[i % supIds.length])}, 'ordered', now(), ${lit(owner.id)})`,
    )
    .join(',\n')};
insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost)
select ${lit(orgId)}, (array[${poIds.map(lit).join(',')}]::uuid[])[1 + (rn - 1) / ${linesPerPo}], id, 1000000, unit_cost
  from (select id, unit_cost, row_number() over (order by sku) rn
          from public.inventory_items
         where organization_id = ${lit(orgId)} and warehouse_id = ${lit(whIds[0])}
           and status = 'active' and item_type = 'product') s
 where rn <= ${poCount * linesPerPo};
commit;
`);
  log(`${poCount} purchase orders x ${linesPerPo} lines`);

  psql(`analyze public.inventory_items; analyze public.item_stock_levels; analyze public.stock_movements;
analyze public.purchase_orders; analyze public.purchase_order_items; analyze public.organization_members;
analyze public.user_warehouse_assignments; analyze public.locations;`);
  log('analyzed');

  // ── Pools for the workload ──
  const pools = psqlJson(`
select json_build_object(
  'read', (select coalesce(json_agg(r), '[]') from (
      select id, sku, barcode, warehouse_id as "warehouseId", name from public.inventory_items
       where organization_id = ${lit(orgId)} and status = 'active' order by md5(id::text) limit 2000) r),
  'w1Read', (select coalesce(json_agg(r), '[]') from (
      select id, sku, barcode, name from public.inventory_items
       where organization_id = ${lit(orgId)} and status = 'active' and warehouse_id = ${lit(whIds[0])}
       order by md5(id::text) limit 2000) r),
  'otherWarehouse', (select coalesce(json_agg(r), '[]') from (
      select id, sku, barcode, warehouse_id as "warehouseId" from public.inventory_items
       where organization_id = ${lit(orgId)} and status = 'active' and warehouse_id <> ${lit(whIds[0])}
       order by md5(id::text) limit 300) r),
  'order', (select coalesce(json_agg(r), '[]') from (
      select id, warehouse_id as "warehouseId" from public.inventory_items
       where organization_id = ${lit(orgId)} and status = 'active' and order_catalog_visible
         and warehouse_id = ${lit(whIds[0])} and quantity_on_hand >= 40
       order by md5(id::text) limit 500) r),
  'adjust', (select coalesce(json_agg(r), '[]') from (
      select i.id from public.inventory_items i
       where i.organization_id = ${lit(orgId)} and i.status = 'active' and i.warehouse_id = ${lit(whIds[0])}
         and i.quantity_on_hand >= 40
         and not exists (select 1 from public.purchase_order_items l where l.item_id = i.id)
       order by md5(i.id::text) limit 500) r),
  'receive', (select coalesce(json_agg(r), '[]') from (
      select l.purchase_order_id as "poId", l.item_id as "itemId", ${lit(whIds[0])} as "warehouseId"
        from public.purchase_order_items l where l.organization_id = ${lit(orgId)}
       order by l.purchase_order_id, l.item_id) r)
);`);

  let cadenceData = null;
  if (cadence) {
    cadenceData = seedCadence({
      orgId,
      runId,
      owner,
      users,
      whIds,
      supIds,
      poCount,
      linesPerPo,
      movementsPerItem,
      pickSlots,
      countSlots,
      photos,
      log,
    });
  }

  const manifest = {
    kind: 'stockpilot-loadtest-manifest',
    version: 1,
    runId,
    createdAt: new Date().toISOString(),
    organizationId: orgId,
    slug: `loadtest-${runId}`,
    scale: {
      items,
      usersPerRole,
      warehouses: warehouseCount,
      purchaseOrders: poCount,
      linesPerPo,
      ...(cadence
        ? { accounts, headcount, pickSlots, countSlots, movementsPerItem, photos, cadenceFile: true }
        : {}),
    },
    warehouses: whIds.map((id, i) => ({ id, code: `LT-W${i + 1}` })),
    users: Object.fromEntries(
      (cadence ? PERSONAS : ROLES).map((r) => [
        r,
        users
          .filter((u) => u.role === r)
          .map((u) => ({
            id: u.id,
            email: u.email,
            ...(cadence && RESTRICTED.includes(r)
              ? { wh: restrictedWarehouse(u.n - 1, warehouseCount) }
              : {}),
          })),
      ]),
    ),
    searchTerms: [...NOUNS.map((n) => n.split(' ')[0].toLowerCase()), 'LT-W1-00', 'LTB000'],
    otherWarehouseTerm: 'LT-W2-',
    pools,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(manifest, null, 1));
  if (cadenceData) writeFileSync(out.replace(/\.json$/, '') + '.cadence.json', JSON.stringify(cadenceData));
  log(`manifest ${out}`);
}

main().catch((e) => {
  console.error(`[seed] ${e.message}`);
  process.exit(1);
});
