#!/usr/bin/env node
// After a run: is the data still right? LOCAL ONLY.
//
//   node load-tests/k6/tools/check-correctness.mjs --manifest <m.json> --summary <k6 summary.json> \
//        --console <k6 console output> \
//        --since <ISO time the run began, from the database clock> [--out result.json]
//
// Checks, for the load-test organization:
//   1. on hand = the sum of its holdings, for every item a movement touched
//      since the run began (and, cheaply, for every item of the organization);
//   2. no negative holding and no negative on hand;
//   3. orders created since the run began = the number of 201 answers
//      (orders_created), one order per submission key, every placed
//      submission pointing at an order;
//   4. receipts since the run began = the receipts answered (receipts_created),
//      no idempotency key used by two receipts, one receipt line and one
//      receive movement per receipt; every purchase order line's received
//      quantity = the accepted quantity of its receipt lines (post_receipt_v2
//      writes the receive movement through adjust_stock with the receipt id
//      in its notes);
//   5. adjust movements by the load-test accounts since the run began = the
//      200 answers (adjust_up_ok + adjust_down_ok), and their net change =
//      up - down; and, exactly, by token: each adjust's reason carries a token
//      of its own, and k6's console output (LOADTEST_WRITE_LOG=1) names every
//      token sent and the status of every one answered. Every movement must
//      carry a token this run sent, no token may appear twice, every adjust
//      answered 200 must have exactly one movement with the change it asked
//      for, an adjust answered with an error must have none, and an
//      unanswered one at most one.
// Writes the run's end cut off (sent, never answered: k6 stops a request still
// in flight when gracefulStop runs out) may or may not have been committed. For
// those the counts in 3-5 may be higher than the answers, by at most the
// unanswered writes of that kind (writes_sent - writes_answered), and the
// result names how many there were. Run this after the database has gone
// quiet (run-scale.mjs waits for it), or a write still being committed counts
// as a fault.
//   6. (cadence layout only) the ledger agrees with the answers, per warehouse:
//      every item's on hand equals the sum of its movements; adjusts by token (net per
//      warehouse), receipts by idempotency key (quantity per warehouse), picks by order
//      (a 200 answer completed the order and drew its quantity, from its warehouse, once;
//      an error drew nothing) and cycle count posts by count (a 200 answer posted its one
//      variance once) are matched one to one with what k6 logged. Cycle count movements
//      (reference cycle_count) are left out of the adjust checks above, and checked here.
// Exits 1 when any check fails.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { lit, parseArgs, psqlJson, readJson } from './local.mjs';

function counter(summary, name) {
  const m = summary.metrics[name];
  return m ? Number(m.values.count || 0) : 0;
}

/** Sent and never answered, for one counted write (see workload.js COUNTED_WRITES). */
function unanswered(summary, write) {
  return Math.max(
    0,
    counter(summary, `writes_sent{write:${write}}`) -
      counter(summary, `writes_answered{write:${write}}`),
  );
}

/** The adjust log lines in k6's console output: token -> { sign, answered status or null }. */
function adjustLog(file) {
  const sent = new Map();
  // k6 writes no file when nothing was logged (a scenario with no adjusts).
  // A missing log with adjusts answered still fails "adjust log is complete".
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const line of text.split('\n')) {
    const m = /msg="((?:[^"\\]|\\.)*)"/.exec(line);
    if (!m || !m[1].includes('lt')) continue;
    let rec;
    try {
      rec = JSON.parse(JSON.parse(`"${m[1]}"`));
    } catch (_e) {
      continue;
    }
    if (!rec || rec.lt !== 'adjust') continue;
    if (rec.phase === 'sent') sent.set(rec.token, { sign: rec.sign, status: null, wh: rec.wh });
    else if (rec.phase === 'answered' && sent.has(rec.token))
      sent.get(rec.token).status = rec.status;
  }
  return sent;
}

const ADJUST_REASON = /^Load test [+-]1 ([0-9a-f-]{36})$/;

/** answers <= database <= answers + cut off, with the words for the result. */
function within(database, answers, cutOff) {
  const d = Number(database);
  return [
    d >= answers && d <= answers + cutOff,
    `database ${database}, answers ${answers}${cutOff ? `, cut off unanswered ${cutOff}` : ''}`,
  ];
}

/** Every JSON record k6 logged with a `lt` key, in the order logged. */
function logRecords(file) {
  const out = [];
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const line of text.split('\n')) {
    const m = /msg="((?:[^"\\]|\\.)*)"/.exec(line);
    if (!m || !m[1].includes('lt')) continue;
    try {
      const rec = JSON.parse(JSON.parse(`"${m[1]}"`));
      if (rec && rec.lt) out.push(rec);
    } catch (_e) {
      /* not ours */
    }
  }
  return out;
}

/** What the answered/sent/unanswered writes of one kind amount to, per warehouse. */
function perWarehouse(n) {
  return Array.from({ length: n }, () => ({ answered: 0, cutUp: 0, cutDown: 0, cut: 0 }));
}

/**
 * The cadence layout's checks (see the header, item 6). Returns [name, pass, detail] rows and the
 * counts they were made from.
 */
function cadenceChecks({ m, org, t, users, records, sent, summary }) {
  const W = m.scale.warehouses;
  const whIds = m.warehouses.map((w) => w.id);
  const rows = [];
  const idx = (id) => whIds.indexOf(id);

  // The ledger: every item's on hand equals the sum of its movements.
  const db = psqlJson(`
select json_build_object(
  'ledgerMismatch', (select count(*) from public.inventory_items i
                      left join (select item_id, sum(quantity_change) s from public.stock_movements
                                  where organization_id = ${org} group by item_id) mv on mv.item_id = i.id
                     where i.organization_id = ${org} and i.quantity_on_hand <> coalesce(mv.s, 0)),
  'adjustByWh', (select coalesce(json_object_agg(w, s), '{}') from (
                  select i.warehouse_id w, sum(sm.quantity_change) s from public.stock_movements sm
                    join public.inventory_items i on i.id = sm.item_id
                   where sm.organization_id = ${org} and sm.created_at >= ${t}::timestamptz
                     and sm.user_id in (${users}) and sm.movement_type in ('add', 'remove', 'adjust')
                     and sm.reference_type is distinct from 'cycle_count'
                     and sm.reason ~ '^Load test [+-]1 [0-9a-f-]{36}$'
                   group by 1) a),
  'receipts', (select coalesce(json_agg(json_build_object('key', r.idempotency_key, 'wh', r.warehouse_id,
                         'qty', (select coalesce(sum(l.qty_accepted_base), 0) from public.receipt_lines l where l.receipt_id = r.id))), '[]')
                 from public.receipts r where r.organization_id = ${org} and r.created_at >= ${t}::timestamptz),
  'picks', (select coalesce(json_agg(json_build_object('order', o.id, 'status', o.status, 'wh', o.warehouse_id,
                       'drawn', (select coalesce(sum(-sm.quantity_change), 0) from public.stock_movements sm
                                  where sm.organization_id = ${org} and sm.reference_type = 'order_request' and sm.reference_id = o.id
                                    and sm.created_at >= ${t}::timestamptz),
                       'moves', (select count(*) from public.stock_movements sm
                                  where sm.organization_id = ${org} and sm.reference_type = 'order_request' and sm.reference_id = o.id
                                    and sm.created_at >= ${t}::timestamptz))), '[]')
              from public.order_requests o
             where o.organization_id = ${org} and o.notes = 'Load test pick'
               and (o.picking_completed_at >= ${t}::timestamptz
                    or exists (select 1 from public.stock_movements sm where sm.reference_id = o.id and sm.created_at >= ${t}::timestamptz))),
  'counts', (select coalesce(json_agg(json_build_object('count', c.id, 'status', c.status,
                       'change', (select coalesce(sum(sm.quantity_change), 0) from public.stock_movements sm
                                   where sm.organization_id = ${org} and sm.reference_type = 'cycle_count' and sm.reference_id = c.id),
                       'moves', (select count(*) from public.stock_movements sm
                                  where sm.organization_id = ${org} and sm.reference_type = 'cycle_count' and sm.reference_id = c.id))), '[]')
               from public.cycle_counts c
              where c.organization_id = ${org} and (c.completed_at >= ${t}::timestamptz)),
  'countsOpenWithMoves', (select count(*) from public.cycle_counts c where c.organization_id = ${org} and c.status <> 'completed'
                           and exists (select 1 from public.stock_movements sm where sm.reference_type = 'cycle_count' and sm.reference_id = c.id))
);`);
  rows.push([
    'ledger: every item on hand = the sum of its movements',
    db.ledgerMismatch === 0,
    `${db.ledgerMismatch} differ`,
  ]);

  // Adjusts: by warehouse, net of the answered tokens.
  const adj = perWarehouse(W);
  for (const [, s] of sent) {
    if (s.wh === undefined) continue;
    if (s.status === 200) adj[s.wh].answered += s.sign;
    else if (s.status === null) {
      if (s.sign > 0) adj[s.wh].cutUp++;
      else adj[s.wh].cutDown++;
    }
  }
  const adjLines = [];
  let adjOk = true;
  for (let w = 0; w < W; w++) {
    const dbNet = Number((db.adjustByWh || {})[whIds[w]] || 0);
    const ok = dbNet >= adj[w].answered - adj[w].cutDown && dbNet <= adj[w].answered + adj[w].cutUp;
    adjOk = adjOk && ok;
    adjLines.push(`w${w + 1}: db ${dbNet}, answers ${adj[w].answered}`);
  }
  rows.push(['adjust: net change per warehouse = the answers', adjOk, adjLines.join('; ')]);

  // Receipts: by key, then per warehouse.
  const rec = new Map();
  for (const r of records.filter((x) => x.lt === 'receive')) {
    const e = rec.get(r.key) || { wh: r.wh, qty: r.qty, status: null };
    if (r.phase === 'answered') e.status = r.status;
    rec.set(r.key, e);
  }
  const byKey = new Map();
  for (const r of db.receipts) byKey.set(r.key, (byKey.get(r.key) || []).concat(r));
  let rMissing = 0;
  let rErr = 0;
  let rTwice = 0;
  let rQty = 0;
  let rUnknown = 0;
  const recWh = perWarehouse(W);
  const dbRecWh = Array.from({ length: W }, () => 0);
  for (const [key, e] of rec) {
    const got = byKey.get(key) || [];
    if (e.status === 200) {
      if (got.length !== 1) rMissing++;
      recWh[e.wh].answered += e.qty;
    } else if (e.status !== null && got.length > 0) rErr++;
    else if (e.status === null) recWh[e.wh].cut += e.qty;
    if (got.length > 1) rTwice++;
    for (const g of got) {
      if (Number(g.qty) !== e.qty) rQty++;
      dbRecWh[idx(g.wh)] += Number(g.qty);
    }
  }
  for (const key of byKey.keys()) if (!rec.has(key)) rUnknown++;
  rows.push([
    'receive: every 200 answer has exactly one receipt of its key, an error none, none twice or unknown, quantity as sent',
    rMissing === 0 && rErr === 0 && rTwice === 0 && rUnknown === 0 && rQty === 0,
    `${rMissing} missing, ${rErr} after an error, ${rTwice} twice, ${rUnknown} unknown, ${rQty} wrong quantity`,
  ]);
  rows.push([
    'receive: quantity received per warehouse = the answers',
    recWh.every((x, w) => dbRecWh[w] >= x.answered && dbRecWh[w] <= x.answered + x.cut),
    recWh.map((x, w) => `w${w + 1}: db ${dbRecWh[w]}, answers ${x.answered}`).join('; '),
  ]);

  // Picks: by order.
  const pk = new Map();
  for (const r of records.filter((x) => x.lt === 'pick')) {
    const e = pk.get(r.order) || { wh: r.wh, qty: r.qty, status: null, sent: false };
    if (r.phase === 'sent') e.sent = true;
    if (r.phase === 'answered') e.status = r.status;
    pk.set(r.order, e);
  }
  const orderRow = new Map(db.picks.map((r) => [r.order, r]));
  let pMissing = 0;
  let pErr = 0;
  let pTwice = 0;
  let pWrongQty = 0;
  let pWrongWh = 0;
  const pickWh = perWarehouse(W);
  const dbPickWh = Array.from({ length: W }, () => 0);
  for (const [order, e] of pk) {
    if (!e.sent) continue;
    const r = orderRow.get(order);
    if (e.status === 200) {
      if (!r || r.status !== 'picking_complete' || Number(r.moves) < 1) pMissing++;
      pickWh[e.wh].answered += e.qty;
    } else if (e.status !== null) {
      if (r && (r.status === 'picking_complete' || Number(r.drawn) !== 0)) pErr++;
    } else pickWh[e.wh].cut += e.qty;
    if (r) {
      if (Number(r.moves) > 1) pTwice++;
      if (e.status === 200 && Number(r.drawn) !== e.qty) pWrongQty++;
      if (idx(r.wh) !== e.wh) pWrongWh++;
      dbPickWh[idx(r.wh)] += Number(r.drawn);
    }
  }
  for (const r of db.picks) if (!pk.has(r.order) || !pk.get(r.order).sent) pMissing += Number(r.drawn) !== 0 ? 1 : 0;
  rows.push([
    'pick: every 200 answer completed its order and drew its quantity once, an error drew nothing',
    pMissing === 0 && pErr === 0 && pTwice === 0 && pWrongQty === 0 && pWrongWh === 0,
    `${pMissing} not completed or drawn without an answer, ${pErr} after an error, ${pTwice} drawn twice, ${pWrongQty} wrong quantity, ${pWrongWh} wrong warehouse`,
  ]);
  rows.push([
    'pick: quantity drawn per warehouse = the answers',
    pickWh.every((x, w) => dbPickWh[w] >= x.answered && dbPickWh[w] <= x.answered + x.cut),
    pickWh.map((x, w) => `w${w + 1}: db ${dbPickWh[w]}, answers ${x.answered}`).join('; '),
  ]);

  // Counts: by count.
  const ct = new Map();
  for (const r of records.filter((x) => x.lt === 'count')) {
    const e = ct.get(r.count) || { wh: r.wh, change: r.change, status: null, sent: false };
    if (r.phase === 'sent') e.sent = true;
    if (r.phase === 'answered') e.status = r.status;
    ct.set(r.count, e);
  }
  const countRow = new Map(db.counts.map((r) => [r.count, r]));
  let cMissing = 0;
  let cErr = 0;
  let cWrong = 0;
  const cntWh = perWarehouse(W);
  for (const [count, e] of ct) {
    if (!e.sent) continue;
    const r = countRow.get(count);
    if (e.status === 200) {
      if (!r || r.status !== 'completed' || Number(r.moves) !== 1) cMissing++;
      else if (Number(r.change) !== e.change) cWrong++;
      cntWh[e.wh].answered += e.change;
    } else if (e.status !== null) {
      if (r && Number(r.moves) > 0) cErr++;
    } else {
      cntWh[e.wh].cutUp += Math.max(0, e.change);
      cntWh[e.wh].cutDown += Math.max(0, -e.change);
    }
  }
  const dbCntWh = Array.from({ length: W }, () => 0);
  for (const [count, e] of ct) {
    const r = countRow.get(count);
    if (r && e.sent) dbCntWh[e.wh] += Number(r.change);
  }
  rows.push([
    'count: every 200 answer posted its count with the one variance asked, an error none',
    cMissing === 0 && cErr === 0 && cWrong === 0 && db.countsOpenWithMoves === 0,
    `${cMissing} not posted once, ${cErr} after an error, ${cWrong} wrong variance, ${db.countsOpenWithMoves} open counts with movements`,
  ]);
  rows.push([
    'count: variance per warehouse = the answers',
    cntWh.every((x, w) => dbCntWh[w] >= x.answered - x.cutDown && dbCntWh[w] <= x.answered + x.cutUp),
    cntWh.map((x, w) => `w${w + 1}: db ${dbCntWh[w]}, answers ${x.answered}`).join('; '),
  ]);
  rows.push([
    'no action found its order or count missing (pool_exhausted = 0)',
    counter(summary, 'pool_exhausted') === 0,
    `${counter(summary, 'pool_exhausted')}`,
  ]);
  return {
    rows,
    counts: {
      adjustByWarehouse: adj,
      receiveByWarehouse: recWh,
      pickByWarehouse: pickWh,
      countByWarehouse: cntWh,
      receiptKeysLogged: rec.size,
      picksLogged: pk.size,
      countsLogged: ct.size,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const m = readJson(args.manifest);
  const summary = readJson(args.summary);
  const since = args.since;
  if (!since || Number.isNaN(Date.parse(since))) throw new Error('--since <ISO time> is required');
  if (!args.console) throw new Error('--console <k6 console output> is required');
  const sent = adjustLog(args.console);
  const org = lit(m.organizationId);
  const users = Object.values(m.users)
    .flat()
    .map((u) => lit(u.id))
    .join(',');
  const t = lit(since);

  const db = psqlJson(`
with touched as (
  select distinct item_id from public.stock_movements
   where organization_id = ${org} and created_at >= ${t}::timestamptz
), held as (
  select i.id, i.quantity_on_hand, coalesce(sum(s.quantity), 0) as held
    from public.inventory_items i
    left join public.item_stock_levels s on s.item_id = i.id
   where i.organization_id = ${org}
   group by i.id, i.quantity_on_hand
)
select json_build_object(
  'touchedItems', (select count(*) from touched),
  'touchedMismatch', (select count(*) from held h join touched x on x.item_id = h.id where h.quantity_on_hand <> h.held),
  'allMismatch', (select count(*) from held where quantity_on_hand <> held),
  'negativeHoldings', (select count(*) from public.item_stock_levels where organization_id = ${org} and quantity < 0),
  'negativeOnHand', (select count(*) from public.inventory_items where organization_id = ${org} and quantity_on_hand < 0),
  'ordersSince', (select count(*) from public.order_requests where organization_id = ${org} and created_at >= ${t}::timestamptz),
  'placedSubmissionsSince', (select count(*) from public.order_submissions
                              where organization_id = ${org} and outcome = 'placed' and created_at >= ${t}::timestamptz),
  'submissionKeysWithTwoOrders', (select count(*) from (select key from public.order_submissions
                              where organization_id = ${org} and order_request_id is not null
                              group by key having count(distinct order_request_id) > 1) d),
  'ordersWithTwoSubmissions', (select count(*) from (select order_request_id from public.order_submissions
                              where organization_id = ${org} and order_request_id is not null
                              group by order_request_id having count(*) > 1) d),
  'placedWithoutOrder', (select count(*) from public.order_submissions s
                              where s.organization_id = ${org} and s.outcome = 'placed'
                                and not exists (select 1 from public.order_requests o where o.id = s.order_request_id)),
  'receiptsSince', (select count(*) from public.receipts where organization_id = ${org} and created_at >= ${t}::timestamptz),
  'receiptKeysTwice', (select count(*) from (select idempotency_key from public.receipts
                              where organization_id = ${org} group by purchase_order_id, idempotency_key having count(*) > 1) d),
  'receiptsLineCountNotOne', (select count(*) from (select r.id from public.receipts r
                              left join public.receipt_lines l on l.receipt_id = r.id
                              where r.organization_id = ${org} and r.created_at >= ${t}::timestamptz
                              group by r.id having count(l.id) <> 1) d),
  'receiptsMovementCountNotOne', (select count(*) from (select r.id from public.receipts r
                              left join public.stock_movements sm on sm.organization_id = r.organization_id
                                   and sm.movement_type = 'receive_po' and sm.notes = r.id::text
                              where r.organization_id = ${org} and r.created_at >= ${t}::timestamptz
                              group by r.id having count(sm.id) <> 1) d),
  'poLinesReceivedMismatch', (select count(*) from public.purchase_order_items p
                              where p.organization_id = ${org}
                                and p.quantity_received <> coalesce((select sum(l.qty_accepted_base) from public.receipt_lines l
                                                                      where l.purchase_order_line_id = p.id), 0)),
  'adjustMovementsSince', (select count(*) from public.stock_movements
                              where organization_id = ${org} and created_at >= ${t}::timestamptz
                                and user_id in (${users}) and movement_type in ('add', 'remove', 'adjust')
                                and reference_type is distinct from 'cycle_count'),
  'adjustNetSince', (select coalesce(sum(quantity_change), 0) from public.stock_movements
                              where organization_id = ${org} and created_at >= ${t}::timestamptz
                                and user_id in (${users}) and movement_type in ('add', 'remove', 'adjust')
                                and reference_type is distinct from 'cycle_count'),
  'adjustRows', (select coalesce(json_agg(json_build_object('reason', reason, 'change', quantity_change)), '[]')
                              from public.stock_movements
                              where organization_id = ${org} and created_at >= ${t}::timestamptz
                                and user_id in (${users}) and movement_type in ('add', 'remove', 'adjust')
                                and reference_type is distinct from 'cycle_count'),
  'movementTypesSince', (select coalesce(json_object_agg(movement_type, n), '{}') from (
                              select movement_type, count(*) n from public.stock_movements
                               where organization_id = ${org} and created_at >= ${t}::timestamptz group by 1) mt)
);`);

  const k6 = {
    ordersCreated: counter(summary, 'orders_created'),
    receiptsCreated: counter(summary, 'receipts_created'),
    adjustUp: counter(summary, 'adjust_up_ok'),
    adjustDown: counter(summary, 'adjust_down_ok'),
  };
  const cut = {
    placeOrder: unanswered(summary, 'place_order'),
    adjustUp: unanswered(summary, 'adjust_up'),
    adjustDown: unanswered(summary, 'adjust_down'),
    receiveLine: unanswered(summary, 'receive_line'),
  };
  const [ordersOk, ordersDetail] = within(db.ordersSince, k6.ordersCreated, cut.placeOrder);
  const [receiptsOk, receiptsDetail] = within(
    db.receiptsSince,
    k6.receiptsCreated,
    cut.receiveLine,
  );
  const [adjustOk, adjustDetail] = within(
    db.adjustMovementsSince,
    k6.adjustUp + k6.adjustDown,
    cut.adjustUp + cut.adjustDown,
  );
  // Each adjust moves one unit: a cut-off +1 may add one, a cut-off -1 take one.
  const net = Number(db.adjustNetSince);
  const answeredNet = k6.adjustUp - k6.adjustDown;
  const netOk = net >= answeredNet - cut.adjustDown && net <= answeredNet + cut.adjustUp;

  // The exact adjust check, by token.
  const seen = new Map();
  let foreign = 0;
  let wrongChange = 0;
  for (const r of db.adjustRows) {
    const m = ADJUST_REASON.exec(String(r.reason ?? ''));
    const s = m && sent.get(m[1]);
    if (!s) {
      foreign++;
      continue;
    }
    seen.set(m[1], (seen.get(m[1]) || 0) + 1);
    if (Number(r.change) !== s.sign) wrongChange++;
  }
  let twice = 0;
  for (const n of seen.values()) if (n > 1) twice++;
  let answeredMissing = 0;
  let erroredCommitted = 0;
  let unansweredSent = 0;
  let unansweredCommitted = 0;
  let logged200 = 0;
  for (const [token, s] of sent) {
    const n = seen.get(token) || 0;
    if (s.status === 200) {
      logged200++;
      if (n !== 1) answeredMissing++;
    } else if (s.status === null) {
      unansweredSent++;
      if (n > 0) unansweredCommitted++;
    } else if (n > 0) erroredCommitted++;
  }
  const tokens = {
    sent: sent.size,
    answered200: logged200,
    unanswered: unansweredSent,
    unansweredCommitted,
    movementsWithoutSentToken: foreign,
    tokensTwice: twice,
    answered200WithoutOneMovement: answeredMissing,
    answeredErrorWithMovement: erroredCommitted,
    wrongChange,
  };
  const checks = [
    [
      'on hand = sum of holdings (items touched this run)',
      db.touchedMismatch === 0,
      `${db.touchedMismatch} of ${db.touchedItems} differ`,
    ],
    ['on hand = sum of holdings (every item)', db.allMismatch === 0, `${db.allMismatch} differ`],
    ['no negative holding', db.negativeHoldings === 0, `${db.negativeHoldings}`],
    ['no negative on hand', db.negativeOnHand === 0, `${db.negativeOnHand}`],
    ['orders created = 201 answers', ordersOk, ordersDetail],
    [
      'placed submissions = orders created',
      db.placedSubmissionsSince === db.ordersSince,
      `${db.placedSubmissionsSince} vs ${db.ordersSince}`,
    ],
    [
      'one order per submission key',
      db.submissionKeysWithTwoOrders === 0 && db.ordersWithTwoSubmissions === 0,
      `${db.submissionKeysWithTwoOrders} keys with two orders, ${db.ordersWithTwoSubmissions} orders with two submissions`,
    ],
    [
      'every placed submission has its order',
      db.placedWithoutOrder === 0,
      `${db.placedWithoutOrder}`,
    ],
    ['receipts = receive answers', receiptsOk, receiptsDetail],
    ['no idempotency key on two receipts', db.receiptKeysTwice === 0, `${db.receiptKeysTwice}`],
    ['one line per receipt', db.receiptsLineCountNotOne === 0, `${db.receiptsLineCountNotOne}`],
    [
      'one receive movement per receipt',
      db.receiptsMovementCountNotOne === 0,
      `${db.receiptsMovementCountNotOne}`,
    ],
    [
      'purchase order received = receipt lines',
      db.poLinesReceivedMismatch === 0,
      `${db.poLinesReceivedMismatch} lines differ`,
    ],
    ['adjust movements = adjust answers', adjustOk, adjustDetail],
    [
      'adjust log is complete (logged 200 answers = answer counters)',
      logged200 === k6.adjustUp + k6.adjustDown,
      `log ${logged200}, counters ${k6.adjustUp + k6.adjustDown}`,
    ],
    [
      'every adjust movement carries a token this run sent',
      foreign === 0,
      `${foreign} without one`,
    ],
    ['no adjust token on two movements', twice === 0, `${twice}`],
    [
      'every adjust answered 200 has exactly one movement',
      answeredMissing === 0,
      `${answeredMissing} of ${logged200} do not`,
    ],
    [
      'no movement for an adjust answered with an error',
      erroredCommitted === 0,
      `${erroredCommitted}`,
    ],
    [
      'every adjust movement has the change its request asked for',
      wrongChange === 0,
      `${wrongChange} differ`,
    ],
    [
      'adjust net change = up - down',
      netOk,
      `database ${net}, answers ${answeredNet}${cut.adjustUp + cut.adjustDown ? ` (cut off: +1 x ${cut.adjustUp}, -1 x ${cut.adjustDown})` : ''}`,
    ],
  ];
  let cadenceCounts = null;
  if (m.scale.cadenceFile) {
    const c = cadenceChecks({ m, org, t, users, records: logRecords(args.console), sent, summary });
    checks.push(...c.rows);
    cadenceCounts = c.counts;
  }
  const ok = checks.every((c) => c[1]);
  const result = {
    ok,
    since,
    checks: checks.map(([name, pass, detail]) => ({ name, pass, detail })),
    // The movement rows themselves stay out of the result file.
    database: { ...db, adjustRows: db.adjustRows.length },
    answers: k6,
    unansweredWrites: cut,
    adjustTokens: tokens,
    ...(cadenceCounts ? { cadence: cadenceCounts } : {}),
  };
  for (const c of result.checks)
    console.log(`  ${c.pass ? 'ok  ' : 'FAIL'} ${c.name} (${c.detail})`);
  const cutTotal = Object.values(cut).reduce((a, b) => a + b, 0);
  console.log(
    `  unanswered writes (cut off at the end): ${cutTotal}; adjusts unanswered ${unansweredSent}, of which committed ${unansweredCommitted}`,
  );
  if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 1));
  if (!ok) process.exitCode = 1;
}

try {
  main();
} catch (e) {
  console.error(`[correctness] ${e.message}`);
  process.exit(1);
}
