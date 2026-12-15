#!/usr/bin/env node
// A per-persona EXPLAIN pass over the seeded organization, on the LOCAL stack only.
//
//   node load-tests/k6/tools/explain.mjs --manifest <manifest.json> [--out <file.json>]
//
// For one account of each persona it runs EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) of the
// reads the screens make (item list page, item count, recent movements, order list, open
// cycle counts) as that account: the same database role and JWT claims PostgREST sets, so
// the row-level security policies are part of the plan. Everything runs in a transaction
// that is rolled back; nothing is written. All database access goes through the harness's
// own psql helper (local.mjs), which refuses any address but this machine's.
import { writeFileSync } from 'node:fs';

import { lit, parseArgs, psql, readJson } from './local.mjs';

const QUERIES = {
  item_list_page: (org) =>
    `select id, sku, name, quantity_on_hand, warehouse_id from public.inventory_items
      where organization_id = ${lit(org)} order by name limit 50`,
  item_count: (org) =>
    `select count(*) from public.inventory_items where organization_id = ${lit(org)}`,
  recent_movements: (org) =>
    `select id, item_id, movement_type, quantity_change, created_at from public.stock_movements
      where organization_id = ${lit(org)} order by created_at desc limit 50`,
  order_list: (org) =>
    `select id, status, warehouse_id, created_at from public.order_requests
      where organization_id = ${lit(org)} order by created_at desc limit 50`,
  open_cycle_counts: (org) =>
    `select id, status, warehouse_id, assigned_to from public.cycle_counts
      where organization_id = ${lit(org)} and status <> 'posted' limit 50`,
};

function walk(plan, f) {
  f(plan);
  for (const p of plan.Plans || []) walk(p, f);
}

function summarize(json) {
  const root = json[0];
  const nodes = [];
  walk(root.Plan, (n) => nodes.push(n));
  return {
    executionMs: root['Execution Time'],
    planningMs: root['Planning Time'],
    sharedHit: root.Plan['Shared Hit Blocks'],
    sharedRead: root.Plan['Shared Read Blocks'],
    seqScans: nodes
      .filter((n) => n['Node Type'] === 'Seq Scan')
      .map((n) => `${n['Relation Name']} (${n['Actual Rows']} rows x ${n['Actual Loops']})`),
    rootNode: root.Plan['Node Type'],
    rows: root.Plan['Actual Rows'],
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.manifest) throw new Error('--manifest <path> is required');
  const m = readJson(args.manifest);
  if (m.kind !== 'stockpilot-loadtest-manifest') throw new Error('not a seeder manifest');
  const results = [];
  for (const [persona, list] of Object.entries(m.users)) {
    const u = list[0];
    if (!u) continue;
    for (const [name, make] of Object.entries(QUERIES)) {
      const claims = JSON.stringify({ sub: u.id, role: 'authenticated', aal: 'aal1' });
      const sql =
        `begin;\nset local role authenticated;\n` +
        `select set_config('request.jwt.claims', ${lit(claims)}, true);\n` +
        `explain (analyze, buffers, format json) ${make(m.organizationId)};\n` +
        `rollback;\n`;
      let out;
      try {
        out = psql(sql);
        // The plan is the multi-line JSON array; the claims line and the transaction words are not.
        const from = out.indexOf('\n[');
        const to = out.lastIndexOf('\n]');
        const json = JSON.parse(out.slice(from + 1, to + 2));
        results.push({ persona, query: name, ...summarize(json) });
      } catch (e) {
        results.push({ persona, query: name, error: String(e.message).slice(0, 300) });
      }
    }
  }
  const text = JSON.stringify({ organizationId: m.organizationId, results }, null, 1);
  if (args.out) writeFileSync(String(args.out), text);
  console.log('persona | query | exec ms | rows | seq scans');
  for (const r of results)
    console.log(
      r.error
        ? `${r.persona} | ${r.query} | ERROR ${r.error}`
        : `${r.persona} | ${r.query} | ${r.executionMs.toFixed(2)} | ${r.rows} | ${r.seqScans.join(', ') || '-'}`,
    );
}

try {
  main();
} catch (e) {
  console.error(`[explain] ${e.message}`);
  process.exit(1);
}
