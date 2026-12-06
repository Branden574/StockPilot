-- 0490_deleted_items_recorded_quantity_correction.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- A one-time data correction, on the owner's instruction: items that were
-- soft-deleted while they still carried a recorded quantity get that quantity
-- cleared to 0, with a proper record.
--
-- ORDER: apply AFTER 0489 (in the same sitting, after 0489's push is done, or
-- later). Nothing here reads or relies on anything 0489 adds.
--
-- WHICH ITEMS. Chosen by rule, never by id: every inventory_items row with
-- deleted_at set and quantity_on_hand <> 0, in any organization. This file
-- holds no item, organization or person id. It recognises the one database it
-- is meant for by two one-way pins, filled in from a read of that database
-- before this file is merged (the rollout kit's job):
--   PIN_ORGANIZATION  md5 of the organization's id and its created_at (as
--                     id || '/' || extract(epoch from created_at), the same in
--                     every session time zone): a list of organization ids
--                     alone cannot confirm which one was corrected;
--   PIN_FINGERPRINT   md5 over the matched items, their holdings and their
--                     holds, the expression in fingerprint() below (the same
--                     as the read's).
-- A hash discloses nothing about the rows; it only lets this file say "these
-- are exactly the rows that were read".
--
-- WHAT IT DOES ON EACH KIND OF DATABASE (public._correct_deleted_items_quantity_2026_12):
--   no matching item (a fresh database: CI, migtest, a new lab, or production
--     once corrected) -> nothing, no lock, no notice: outcome nothing_to_correct;
--   matching items, but the pins still hold their placeholders -> raises 55000
--     correction_not_pinned (nothing applied): an unpinned file must never be
--     recorded as applied where there is something to correct;
--   matching items, none in the pinned organization (a lab or test database
--     with made-up rows) -> nothing, a NOTICE: outcome not_this_database;
--   matching items in the pinned organization -> every guard below must pass
--     or it raises (nothing applied); then the correction: outcome applied.
--
-- THE CORRECTION (what ledger.adjust_stock does for a caller with no signed-in
-- user, which the app's own path cannot do: adjust_stock needs a staff member):
--   per item: UPDATE quantity_on_hand = 0, updated_at = now(), updated_by NULL;
--   per holding > 0: ledger.apply_holding_delta(item, location, -quantity)
--     (the app's own holdings write; the level row stays, at 0) and one
--     stock_movements row naming that location in from_location_id;
--   what no location held: one location-less stock_movements row;
--   every row: movement_type 'correction', reason 'Correction: quantity
--     cleared on an item deleted earlier', reference_type 'data_correction',
--     reference_id = the id of the one audit_logs row, user_id NULL (System);
--   one audit_logs row, event stock.adjusted, user NULL, is_system true,
--     listing every item before (with what a revert needs) and after.
--   Nothing else is written: no reservation, no notification, no draw.
--
-- NOBODY IS TOLD. trg_inventory_items_low_stock (0025, _notify_low_stock 0091)
-- would write an out-of-stock notice per item to every owner, admin and
-- manager and push it to their phones. It is switched off by ALTER TABLE ...
-- DISABLE TRIGGER inside this file's one transaction and switched back on
-- before it ends; a post-check refuses to finish unless it reads 'O' again.
-- No other session can see it off (the change is not visible before commit).
--
-- GUARDS (pinned organization path; any failure raises, nothing applied):
--   G1 current_user is postgres, no request user (auth.uid() null), primary;
--   G2 exactly p_expected_count items, in exactly 1 organization (the pinned
--      one), none negative, every deleted_at in [p_deleted_from, p_deleted_before);
--   G5 the live fingerprint equals PIN_FINGERPRINT (production unchanged since
--      the read);
--   G7 no active hold, open purchase order line, picked line on an open order,
--      return line not yet applied, or line on an open cycle count;
--   G8 holdings never exceed the recorded quantity;
--   G9 no item 'active' in an organization with auto-archive on (unless
--      p_allow_auto_archive);
--   G10 the low-stock trigger exists once and is in its normal state 'O'.
-- POST-CHECKS P1..P9: items at 0; holdings at 0 and no level row added or
-- removed; each item's rows add up to minus its quantity and end at 0; every
-- row carries the record's marks (via_ledger true, no draw); holds unchanged;
-- one audit row; no notice about these items; the trigger 'O' again; the
-- holdings view lists nothing for these rows.
--
-- ROLE. supabase db push (CLI 2.117.0) logs in as its platform login role and
-- runs SET SESSION ROLE postgres, so current_user is postgres, as in a psql
-- session: the table guards (tg_ledger_only_guard, tg_inventory_items_guard)
-- exempt it, via_ledger is set true, auth.uid() is null so
-- ledger.apply_holding_delta takes its no-user path, and postgres owns
-- inventory_items, which ALTER TABLE ... DISABLE TRIGGER needs. G1 checks it.
--
-- LOCKS. Only on the pinned organization path: SHARE ROW EXCLUSIVE on
-- public.inventory_items (the trigger switch needs it; taken first so no item
-- row changes between the checks and the change), NOWAIT in a bounded retry
-- (0400's pattern, as 0483 and 0488): it never queues; 40 busy attempts 50 to
-- 150 ms apart (about 4 s) raise 55P03 and nothing is applied. While held,
-- every write to inventory_items in every organization waits until commit
-- (measured 17 to 22 ms for the same statements on the lab; the whole call
-- took 14 ms on migtest beside 400,000 notification rows, P7 an index scan
-- of 0.05 ms); reads never wait.
-- On the other paths the file takes no lock beyond a plain read. lock_timeout
-- 2s bounds anything unforeseen (a level row held by another writer). It is a
-- plain SET (the CLI batch is atomic but not a transaction block, so SET LOCAL
-- and a top-level LOCK TABLE do not work there; 0373) and is not reset (0469 to
-- 0473 do the same), so the CLI's history insert is bounded by it too.
--
-- THE FUNCTION STAYS. public._correct_deleted_items_quantity_2026_12 is kept so
-- the pgTAP test can drive every path with made-up rows. SECURITY INVOKER,
-- search_path empty, EXECUTE for no API role and not for PUBLIC, as 0488's
-- public._upload_scan_limits (an API call to it is refused); only the
-- database owner can call it, and it does nothing unless the caller passes the
-- pins of a database it then reads. It is in public, not ledger: the ledger.*
-- fingerprint that 0383, 0385, 0415, 0464 and 0466 pin stays as it is.
--
-- ERRORS (SQLSTATE 55000 unless said): correction_not_pinned;
-- correction_guard: G1..G10, with the reason; correction_postcondition:
-- P1..P9; 55P03 inventory_items busy for every attempt.
--
-- ROLLBACK: not in this file. The rollout kit keeps a revert that restores the
-- items from this correction's audit row, checked against the before copy.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '2s';

create function public._correct_deleted_items_quantity_2026_12(
  p_pin_fingerprint     text,
  p_pin_organization    text,
  p_expected_count      integer,
  p_deleted_from        timestamptz,
  p_deleted_before      timestamptz,
  p_allow_auto_archive  boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  c_reason   constant text := 'Correction: quantity cleared on an item deleted earlier';
  c_ref_type constant text := 'data_correction';
  c_tag      constant text := 'item-zero-out-2026-12';
  v_n          integer;
  v_orgs       integer;
  v_pinned_org boolean;
  v_org        uuid;
  v_ids        uuid[];
  v_qty        numeric(14,4)[];
  v_fp         text;
  v_bad        text;
  v_try        integer := 0;
  v_cid        uuid;
  v_before     jsonb;
  v_levels     jsonb;
  v_holds_md5  text;
  v_level_ids  uuid[];
  v_mids       uuid[] := '{}';
  v_mitems     uuid[] := '{}';
  v_running    numeric(14,4);
  v_mid        uuid;
  i            integer;
  l            record;
begin
  -- ── First look (a plain read, no lock) ──────────────────────────────────
  select pg_catalog.count(*), pg_catalog.count(distinct x.organization_id),
         coalesce(pg_catalog.bool_or(pg_catalog.md5(o.id::text || '/' || (extract(epoch from o.created_at))::text) = p_pin_organization), false)
    into v_n, v_orgs, v_pinned_org
    from public.inventory_items x
    join public.organizations o on o.id = x.organization_id
   where x.deleted_at is not null and x.quantity_on_hand <> 0;

  if v_n = 0 then
    return pg_catalog.jsonb_build_object('outcome', 'nothing_to_correct');
  end if;

  if p_pin_fingerprint is null or p_pin_fingerprint !~ '^[0-9a-f]{32}$'
     or p_pin_organization is null or p_pin_organization !~ '^[0-9a-f]{32}$' then
    raise exception 'correction_not_pinned: % deleted item(s) carry a recorded quantity, and this file''s pins are not filled in', v_n
      using errcode = '55000', hint = 'correction_not_pinned';
  end if;

  if not v_pinned_org then
    raise notice 'correction 0490: not this database (% deleted item(s) with a recorded quantity in % organization(s), none in the pinned organization); nothing changed', v_n, v_orgs;
    return pg_catalog.jsonb_build_object('outcome', 'not_this_database', 'matched', v_n, 'organizations', v_orgs);
  end if;

  -- ── From here this is the pinned organization's database: any difference raises.
  -- G1. Who and where.
  if current_user <> 'postgres' then
    raise exception 'correction_guard: G1 runs as %, not postgres', current_user
      using errcode = '55000', hint = 'correction_guard';
  end if;
  if auth.uid() is not null then
    raise exception 'correction_guard: G1 a request user is set'
      using errcode = '55000', hint = 'correction_guard';
  end if;
  if pg_catalog.pg_is_in_recovery() then
    raise exception 'correction_guard: G1 a read replica'
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- The lock: SHARE ROW EXCLUSIVE, NOWAIT, bounded retry (see LOCKS).
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_catalog.pg_sleep(0.05 + pg_catalog.random() * 0.1);
  end loop;

  -- The set again, under the lock, with row locks on the items and holdings.
  select pg_catalog.array_agg(x.id order by x.id), pg_catalog.array_agg(x.quantity_on_hand order by x.id),
         pg_catalog.count(*), pg_catalog.count(distinct x.organization_id), pg_catalog.min(x.organization_id::text)::uuid
    into v_ids, v_qty, v_n, v_orgs, v_org
    from public.inventory_items x
   where x.deleted_at is not null and x.quantity_on_hand <> 0;
  perform 1 from public.inventory_items x where x.id = any (v_ids) order by x.id for update;
  perform 1 from public.item_stock_levels s where s.item_id = any (v_ids) order by s.id for update;

  -- G2. The shape.
  if v_n <> p_expected_count or v_orgs <> 1
     or (select pg_catalog.md5(o.id::text || '/' || (extract(epoch from o.created_at))::text)
           from public.organizations o where o.id = v_org) is distinct from p_pin_organization then
    raise exception 'correction_guard: G2 % item(s) in % organization(s); expected % in the pinned organization only', v_n, v_orgs, p_expected_count
      using errcode = '55000', hint = 'correction_guard';
  end if;
  if exists (select 1 from public.inventory_items x where x.id = any (v_ids) and x.quantity_on_hand < 0) then
    raise exception 'correction_guard: G2 a matched item has a negative recorded quantity'
      using errcode = '55000', hint = 'correction_guard';
  end if;
  if exists (select 1 from public.inventory_items x
              where x.id = any (v_ids)
                and not (x.deleted_at >= p_deleted_from and x.deleted_at < p_deleted_before)) then
    raise exception 'correction_guard: G2 a matched item was deleted outside % .. %', p_deleted_from, p_deleted_before
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- G5. The fingerprint: items, their holdings, their holds. The same
  -- expression as the rollout kit's read (and 01-read.sql's).
  select pg_catalog.md5(
           coalesce((select pg_catalog.string_agg(pg_catalog.concat_ws(':', x.id, x.organization_id, x.quantity_on_hand), ',' order by x.id)
                       from public.inventory_items x where x.id = any (v_ids)), '')
        || '#' ||
           coalesce((select pg_catalog.string_agg(pg_catalog.concat_ws(':', s.id, s.item_id, s.location_id, s.quantity), ',' order by s.id)
                       from public.item_stock_levels s where s.item_id = any (v_ids)), '')
        || '#' ||
           coalesce((select pg_catalog.string_agg(pg_catalog.concat_ws(':', r.id, r.item_id, r.quantity, r.released_at is null), ',' order by r.id)
                       from public.stock_reservations r where r.item_id = any (v_ids)), ''))
    into v_fp;
  if v_fp <> p_pin_fingerprint then
    raise exception 'correction_guard: G5 the items changed since they were read (fingerprint %)', v_fp
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- G7. Nothing still holds or expects stock on them.
  select pg_catalog.string_agg(b.kind || ' on item ' || b.item_id::text, '; ' order by b.item_id, b.kind)
    into v_bad
    from (
      select 'active hold'::text as kind, r.item_id
        from public.stock_reservations r
       where r.item_id = any (v_ids) and r.released_at is null
      union all
      select 'open purchase order line', poi.item_id
        from public.purchase_order_items poi
        join public.purchase_orders po on po.id = poi.purchase_order_id
       where poi.item_id = any (v_ids)
         and po.status in ('draft', 'expected_inbound', 'ordered', 'partially_received')
      union all
      select 'picked line on an open order', orl.item_id
        from public.order_request_lines orl
        join public.order_requests o on o.id = orl.order_request_id
       where orl.item_id = any (v_ids)
         and orl.quantity_picked > 0
         and o.status not in ('completed', 'cancelled', 'denied')
      union all
      select 'return line not yet applied', rl.item_id
        from public.return_lines rl
        join public.returns rt on rt.id = rl.return_id
       where rl.item_id = any (v_ids)
         and rl.applied = false
         and rt.status in ('requested', 'approved', 'received')
      union all
      select 'line on an open cycle count', ccl.item_id
        from public.cycle_count_lines ccl
        join public.cycle_counts cc on cc.id = ccl.cycle_count_id
       where ccl.item_id = any (v_ids)
         and cc.status = 'in_progress'
    ) b;
  if v_bad is not null then
    raise exception 'correction_guard: G7 %', v_bad
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- G8. Holdings never exceed the recorded quantity.
  select pg_catalog.string_agg(x.id::text, ', ') into v_bad
    from public.inventory_items x
   where x.id = any (v_ids)
     and (select coalesce(pg_catalog.sum(s.quantity), 0) from public.item_stock_levels s
           where s.item_id = x.id and s.quantity > 0) > x.quantity_on_hand;
  if v_bad is not null then
    raise exception 'correction_guard: G8 holdings exceed the recorded quantity on %', v_bad
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- G9. At 0, an 'active' item in an organization with auto-archive on would
  -- be archived by the nightly job and the owners told.
  select pg_catalog.string_agg(x.id::text, ', ') into v_bad
    from public.inventory_items x
    join public.organization_modules m on m.organization_id = x.organization_id and m.module_id = 'inventory'
   where x.id = any (v_ids)
     and x.status = 'active' and not x.auto_archived and not x.is_rental
     and (m.settings -> 'autoArchiveOnZeroStock' ->> 'enabled') = 'true';
  if v_bad is not null and not coalesce(p_allow_auto_archive, false) then
    raise exception 'correction_guard: G9 % active in an organization with auto-archive on', v_bad
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- G10. The low-stock trigger is where expected, and on.
  if (select pg_catalog.count(*) from pg_catalog.pg_trigger t
       where t.tgrelid = 'public.inventory_items'::regclass
         and t.tgname = 'trg_inventory_items_low_stock'
         and t.tgenabled = 'O') <> 1 then
    raise exception 'correction_guard: G10 trg_inventory_items_low_stock is missing or not in its normal (O) state'
      using errcode = '55000', hint = 'correction_guard';
  end if;

  -- ── The before state, for the record, a revert and the post-checks.
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'item_id',                x.id,
           'warehouse_id',           x.warehouse_id,
           'deleted_at',             x.deleted_at,
           'quantity_before',        pg_catalog.trim_scale(x.quantity_on_hand),
           'status',                 x.status,
           'archived_at',            x.archived_at,
           'auto_archived',          x.auto_archived,
           'zero_since',             x.zero_since,
           'awaiting_first_receipt', x.awaiting_first_receipt,
           'updated_at',             x.updated_at,
           'updated_by',             x.updated_by,
           'holdings_before',        coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                                                        'level_id',       s.id,
                                                        'location_id',    s.location_id,
                                                        'quantity',       pg_catalog.trim_scale(s.quantity),
                                                        'positive_since', s.positive_since) order by s.location_id)
                                                 from public.item_stock_levels s
                                                where s.item_id = x.id and s.quantity <> 0), '[]'::jsonb))
           order by x.id)
    into v_before
    from public.inventory_items x
   where x.id = any (v_ids);
  select pg_catalog.array_agg(s.id order by s.id) into v_level_ids
    from public.item_stock_levels s where s.item_id = any (v_ids);
  select pg_catalog.md5(coalesce(pg_catalog.string_agg(r::text, ',' order by r.id), ''))
    into v_holds_md5
    from public.stock_reservations r where r.item_id = any (v_ids);

  v_cid := pg_catalog.gen_random_uuid();

  -- ── Nobody is told: the low-stock trigger off, inside this transaction only.
  alter table public.inventory_items disable trigger trg_inventory_items_low_stock;

  -- ── The change (loops over the arrays: no query on inventory_items stays
  -- open across the trigger switch).
  for i in 1 .. pg_catalog.array_length(v_ids, 1) loop
    update public.inventory_items
       set quantity_on_hand = 0,
           updated_at       = pg_catalog.now(),
           updated_by       = null
     where id = v_ids[i]
       and quantity_on_hand = v_qty[i];
    if not found then
      raise exception 'correction_guard: item % changed under the lock', v_ids[i]
        using errcode = '55000', hint = 'correction_guard';
    end if;

    v_running := v_qty[i];

    for l in select s.location_id, s.quantity
               from public.item_stock_levels s
              where s.item_id = v_ids[i] and s.quantity > 0
              order by s.location_id loop
      perform ledger.apply_holding_delta(v_ids[i], l.location_id, -l.quantity);

      insert into public.stock_movements (
        organization_id, item_id, movement_type,
        quantity_change, previous_quantity, new_quantity,
        from_location_id, to_location_id,
        reason, reference_type, reference_id, user_id, notes, created_at
      ) values (
        v_org, v_ids[i], 'correction',
        -l.quantity, v_running, v_running - l.quantity,
        l.location_id, null,
        c_reason, c_ref_type, v_cid, null, null, pg_catalog.clock_timestamp()
      ) returning id into v_mid;
      v_mids := v_mids || v_mid;
      v_mitems := v_mitems || v_ids[i];
      v_running := v_running - l.quantity;
    end loop;

    if v_running > 0 then
      insert into public.stock_movements (
        organization_id, item_id, movement_type,
        quantity_change, previous_quantity, new_quantity,
        from_location_id, to_location_id,
        reason, reference_type, reference_id, user_id, notes, created_at
      ) values (
        v_org, v_ids[i], 'correction',
        -v_running, v_running, 0,
        null, null,
        c_reason, c_ref_type, v_cid, null, null, pg_catalog.clock_timestamp()
      ) returning id into v_mid;
      v_mids := v_mids || v_mid;
      v_mitems := v_mitems || v_ids[i];
    elsif v_running < 0 then
      raise exception 'correction_guard: G8 holdings exceed the recorded quantity on item %', v_ids[i]
        using errcode = '55000', hint = 'correction_guard';
    end if;
  end loop;

  -- ── One audit row for the whole correction (auditRow's shape, event
  -- stock.adjusted as the app maps a 'correction').
  insert into public.audit_logs (id, organization_id, user_id, event, metadata, ip, user_agent)
  values (
    v_cid, v_org, null, 'stock.adjusted',
    pg_catalog.jsonb_build_object(
      'entity_type',    'inventory_item',
      'entity_id',      null,
      'warehouse_id',   null,
      'before',         (select pg_catalog.jsonb_object_agg(e ->> 'item_id', e -> 'quantity_before')
                           from pg_catalog.jsonb_array_elements(v_before) e),
      'after',          (select pg_catalog.jsonb_object_agg(e ->> 'item_id', 0)
                           from pg_catalog.jsonb_array_elements(v_before) e),
      'reason',         c_reason,
      'movement_type',  'correction',
      'reference_type', c_ref_type,
      'correction',     c_tag,
      'fingerprint',    p_pin_fingerprint,
      'items',          (select pg_catalog.jsonb_agg(e || pg_catalog.jsonb_build_object(
                                  'movement_ids', (select pg_catalog.to_jsonb(pg_catalog.array_agg(m.mid order by m.ord))
                                                     from unnest(v_mids, v_mitems) with ordinality as m(mid, mitem, ord)
                                                    where m.mitem = (e ->> 'item_id')::uuid))
                                  order by e ->> 'item_id')
                           from pg_catalog.jsonb_array_elements(v_before) e),
      'skipped_items',  '[]'::jsonb,
      'performed',      'By migration 0490 as the database owner, on the owner''s instruction; no person signed in',
      'is_system',      true),
    null, null);

  -- ── The low-stock trigger back on, before anything else.
  alter table public.inventory_items enable trigger trg_inventory_items_low_stock;

  -- ── Post-checks.
  -- P1
  if exists (select 1 from public.inventory_items x where x.id = any (v_ids) and x.quantity_on_hand <> 0) then
    raise exception 'correction_postcondition: P1 a recorded quantity is not 0'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P2
  if exists (select 1 from public.item_stock_levels s where s.item_id = any (v_ids) and s.quantity <> 0)
     or (select pg_catalog.array_agg(s.id order by s.id) from public.item_stock_levels s where s.item_id = any (v_ids))
        is distinct from v_level_ids then
    raise exception 'correction_postcondition: P2 a holding is not 0, or a level row was added or removed'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P3
  if exists (select 1 from unnest(v_ids, v_qty) as t(id, q)
              where coalesce((select pg_catalog.sum(m.quantity_change) from public.stock_movements m
                               where m.reference_id = v_cid and m.item_id = t.id), 0) <> -t.q
                 or not exists (select 1 from public.stock_movements m
                                 where m.reference_id = v_cid and m.item_id = t.id and m.new_quantity = 0)
                 or exists (select 1 from public.stock_movements m
                             where m.reference_id = v_cid and m.item_id = t.id
                               and (m.previous_quantity < 0 or m.new_quantity < 0))) then
    raise exception 'correction_postcondition: P3 movement rows do not add up'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P4
  if exists (select 1 from public.stock_movements m
              where m.reference_id = v_cid
                and (m.reference_type is distinct from c_ref_type
                     or m.movement_type <> 'correction'
                     or m.reason is distinct from c_reason
                     or m.user_id is not null
                     or m.via_ledger is not true
                     or m.draw is not null
                     or m.item_id <> all (v_ids)))
     or (select pg_catalog.count(*) from public.stock_movements m where m.reference_id = v_cid)
        <> pg_catalog.cardinality(v_mids) then
    raise exception 'correction_postcondition: P4 a movement row lacks the record''s marks, or the count differs'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P5
  if (select pg_catalog.md5(coalesce(pg_catalog.string_agg(r::text, ',' order by r.id), ''))
        from public.stock_reservations r where r.item_id = any (v_ids)) <> v_holds_md5 then
    raise exception 'correction_postcondition: P5 a hold changed'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P6
  if (select pg_catalog.count(*) from public.audit_logs a where a.id = v_cid) <> 1 then
    raise exception 'correction_postcondition: P6 the audit row is missing'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P7. Bounded so it never scans the whole table while item writes wait:
  -- unread rows of this organization's members created in this transaction,
  -- which notifications_user_unread_idx (user_id, created_at) serves; the
  -- low-stock notice goes to owners, admins and managers, all members.
  if exists (select 1 from public.notifications n
              where n.user_id in (select om.user_id from public.organization_members om
                                   where om.organization_id = v_org)
                and n.read_at is null
                and n.created_at >= pg_catalog.now()
                and n.organization_id = v_org
                and (n.metadata ->> 'item_id') in (select u::text from pg_catalog.unnest(v_ids) u)) then
    raise exception 'correction_postcondition: P7 a notification about these items was written'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P8
  if (select t.tgenabled from pg_catalog.pg_trigger t
       where t.tgrelid = 'public.inventory_items'::regclass
         and t.tgname = 'trg_inventory_items_low_stock') is distinct from 'O' then
    raise exception 'correction_postcondition: P8 trg_inventory_items_low_stock is not back on'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;
  -- P9
  if exists (select 1 from public.stock_movement_holdings h where h.movement_id = any (v_mids)) then
    raise exception 'correction_postcondition: P9 the holdings view lists rows for these movements'
      using errcode = '55000', hint = 'correction_postcondition';
  end if;

  return pg_catalog.jsonb_build_object(
    'outcome',       'applied',
    'correction_id', v_cid,
    'items',         v_n,
    'movements',     pg_catalog.cardinality(v_mids));
end
$function$;

revoke all on function public._correct_deleted_items_quantity_2026_12(text, text, integer, timestamptz, timestamptz, boolean)
  from public, anon, authenticated, service_role;

comment on function public._correct_deleted_items_quantity_2026_12(text, text, integer, timestamptz, timestamptz, boolean) is
  '0490: the one-time correction of soft-deleted items that still carry a recorded quantity (rule: deleted_at set and quantity_on_hand <> 0). Does nothing on a database with no such item; a NOTICE and nothing on one whose items are not in the pinned organization; raises 55000 correction_not_pinned with unfilled pins; otherwise guards G1..G10, clears each item to 0 through ledger.apply_holding_delta with correction movements and one stock.adjusted audit row, with trg_inventory_items_low_stock off inside the transaction, and post-checks P1..P9. SECURITY INVOKER, search_path empty, EXECUTE for no API role.';

-- ── The run. The two pins are filled in by the rollout kit from a read of the
-- database this is meant for, and merged before the push; with the
-- placeholders a database with nothing to correct (every fresh one) is a
-- clean no-op, and one with something to correct refuses.
do $correction_0490$
declare
  v_result jsonb;
begin
  v_result := public._correct_deleted_items_quantity_2026_12(
    p_pin_fingerprint  => '1fdaf0bbe88734bded7d5983ae1dbc9e',
    p_pin_organization => 'e999754701cb83dbec262beef056affc',
    p_expected_count   => 11,
    p_deleted_from     => '2026-06-25T00:00:00Z',
    p_deleted_before   => '2026-08-23T00:00:00Z');
  raise notice 'correction 0490: %', v_result;
end
$correction_0490$;
