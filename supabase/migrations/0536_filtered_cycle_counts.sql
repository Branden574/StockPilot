-- A cycle count can be started from a filter: one warehouse, items and/or
-- books, and "fewer than N on hand" or any quantity (feature F14, step 1:
-- the database).
--
-- ── WHAT ───────────────────────────────────────────────────────────────────
-- A filtered count is a 'selection' count (its lines are fixed when it
-- starts) headed by its warehouse, with the filter it was started from in a
-- new nullable column, cycle_counts.filter_criteria. Shape v1:
--   {v:1, kind:"filter", warehouseId, warehouseName (at start, at most 200
--    characters), types: items|books|both, below: number|null}
-- It holds no totals: a total is always read from the lines the reader may
-- see (a staff member limited to one charter, or a viewer limited to some
-- categories, reads fewer lines than the manager who started the count).
--
-- One record is one inventory_items row (a line is unique per count and
-- item); its racks and bins sum into quantity_on_hand, so an item split over
-- two racks is one line. "Under N" is quantity_on_hand < N for each record
-- on its own; nothing is added up across warehouses, titles or variants.
-- Items are every type that is not a book (product, asset, consumable);
-- books are item_type 'book'. Left out, as the item pickers leave them out:
-- deleted, archived (including archived automatically after running out),
-- rental equipment, kit parents, and items still waiting for their first
-- delivery (awaiting_first_receipt). A received item now at zero is in.
--
-- New, all SECURITY INVOKER with search_path '' (every name qualified):
--   cycle_count_filter_items(p_org, p_warehouse_id, p_types, p_below)
--     the one predicate (SQL); the preview and the start both select from
--     it. It answers only rows inventory_items_select lets the caller read.
--   cycle_count_filter_preview(p_org, p_warehouse_id, p_types, p_below,
--                              p_offset default 0, p_limit default 25)
--     totals (records, books, items) and one page of rows ordered by name
--     then id; p_limit 1..50, p_offset 0..100000.
--   start_filtered_cycle_count(p_org, p_warehouse_id, p_types, p_below,
--                              p_notes default null,
--                              p_idempotency_key default null)
--     the header and every matching line in one statement (one snapshot);
--     a retry key (scope filtered_cycle_count) answers a repeat with the
--     same count, under the 0466 flag. Nothing matched: P0001
--     cycle_count_no_items, nothing kept. Returns {cycleCountId,
--     countNumber, lineCount, books, items, criteria, created, replay}; the
--     totals reach only the starting manager and the key row (managers read
--     key rows, 0506).
--   tg_cycle_counts_filter_guard, trigger trg_zz_cycle_counts_zz_filter_guard
--     (BEFORE INSERT OR UPDATE OF filter_criteria, warehouse_id, scope):
--     for an API role (authenticated, anon) the criteria are written only by
--     the start, under stockpilot.cc_criteria_write = the transaction id,
--     and never change; a filtered count's warehouse_id and scope never
--     change. 'zz' after the status guard, so a closed count keeps its one
--     answer.
--   tg_cycle_count_lines_filter_guard, triggers
--     trg_zz_cycle_count_lines_filter_ins / _del (AFTER INSERT / AFTER
--     DELETE, FOR EACH STATEMENT, transition tables): an API role inserts or
--     deletes a line of a filtered count only under the same flag (the
--     start's one line insert). Hand-picked, whole-warehouse and recount
--     counts are not held.
-- The table owner, cascades and SET NULL actions (they run as the owner),
-- SECURITY DEFINER bodies and the service role are not held by either guard,
-- with one exception for the line guard: a statement trigger queued by a
-- cascade fires as the user of the outer statement. So a cascade started by
-- the owner or the service role passes, and so does one started by an API
-- role that removes the count itself; one started by an API role that
-- removes a line while its count stays (a permanent delete of an item on a
-- filtered count) is refused. No API role can run one today: authenticated
-- has no DELETE on inventory_items (0359). So a permanent delete of an item
-- still removes its line (the item foreign key cascades, as for every count
-- today) for every caller that can delete an item today (the owner and the
-- service role).
-- start_cycle_count, start_targeted_recount and every existing writer are
-- unchanged; none of them sets filter_criteria, the warehouse or the scope
-- of a count that has criteria, or adds or removes lines of one.
--
-- Floors, in each of the two functions (the same text, between the markers
-- '-- >>> 0536 argument check' and '-- <<< 0536 argument check'):
-- signed in (42501 not_authenticated); org, warehouse and type given and the
-- type one of items|books|both (22023 invalid_argument); a threshold, if
-- given, above 0, at most 1,000,000,000, at most 4 decimal places (22023
-- filter_threshold_invalid), then trim_scale'd; manager with
-- cycle_counts:assign and stock:adjust (42501 forbidden, the start floors);
-- the cycle counts module on (42501 module_disabled); the books module on
-- when books are asked for (22023 books_module_off); the warehouse is the
-- organization's and the caller may write it (22023 invalid_warehouse, one
-- answer whether it exists or not). The role floor comes before the module
-- checks so these two functions tell a stranger nothing about an
-- organization's modules.
--
-- Grants: the three functions REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO
-- authenticated, service_role. The two guard functions: no EXECUTE for
-- PUBLIC, anon, authenticated or service_role (a trigger fires without it).
-- The column is covered by the table's existing privileges. No policy
-- changes.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- ADD COLUMN, ADD CONSTRAINT and CREATE TRIGGER take ACCESS EXCLUSIVE on
-- cycle_counts; the two statement triggers take SHARE ROW EXCLUSIVE on
-- cycle_count_lines; the SQL-language predicate is parsed when created and
-- takes ACCESS SHARE on inventory_items. One prelude takes all three at
-- once, NOWAIT, retrying up to 40 times 50-150 ms apart holding nothing
-- between attempts (0390, 0466, 0512); after it no statement takes a new
-- table lock. From the prelude to commit (milliseconds) count reads, count
-- starts and recording a line wait. lock_timeout 900ms bounds anything
-- unforeseen. scripts/db-concurrency/0536_migration_lock_footprint.sh
-- measures it.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The functions raise 42501, 22023 or P0001, each with a hint naming the
-- refusal (above, plus notes_too_long, idempotency_key_too_long,
-- idempotency_conflict, cycle_count_no_items). The guards raise 42501 with
-- hint cycle_count_criteria_through_rpc or cycle_count_filter_frozen. A
-- start waiting on another call holding the same key past lock_timeout 5s
-- raises 55P03; a start past the API roles' 8 s statement_timeout raises
-- 57014. Either rolls back the key row, the header and the lines together,
-- and the same key then replays or runs fresh. Never 40001 or 40P01. The
-- push raises 55000 hint f14_preflight (drift or a second run: nothing
-- applied), 55P03 (busy after 40 attempts: nothing applied, run it again),
-- or 55000 hint f14_post.
--
-- ── OLD AND NEW BUILDS ─────────────────────────────────────────────────────
-- Nothing calls the new functions until the server step (F14-3) deploys.
-- Installed phones and older web tabs name the columns they read and show a
-- filtered count as a selection headed by its warehouse, as hand-picked
-- one-warehouse counts already are.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- Drop, in this order: the three functions; the three triggers and the two
-- guard functions; the constraint cycle_counts_filter_criteria_shape; the
-- column cycle_counts.filter_criteria (this loses the stored filters).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $f14_pre$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.cycle_counts'::regclass and a.attname = 'filter_criteria' and not a.attisdropped) then
    v_bad := v_bad || ' cycle_counts.filter_criteria already exists;';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname in ('cycle_count_filter_items', 'cycle_count_filter_preview', 'start_filtered_cycle_count',
                                 'tg_cycle_counts_filter_guard', 'tg_cycle_count_lines_filter_guard')) then
    v_bad := v_bad || ' a function this file creates already exists;';
  end if;
  if exists (select 1 from pg_trigger t
              where t.tgrelid in ('public.cycle_counts'::regclass, 'public.cycle_count_lines'::regclass)
                and t.tgname in ('trg_zz_cycle_counts_zz_filter_guard', 'trg_zz_cycle_count_lines_filter_ins',
                                 'trg_zz_cycle_count_lines_filter_del')) then
    v_bad := v_bad || ' a trigger this file creates already exists;';
  end if;
  if exists (select 1 from pg_constraint c
              where c.conrelid = 'public.cycle_counts'::regclass and c.conname = 'cycle_counts_filter_criteria_shape') then
    v_bad := v_bad || ' cycle_counts_filter_criteria_shape already exists;';
  end if;

  -- What the bodies call, with the signatures they call.
  for r in
    select v.sig from (values
      ('public.has_org_role(uuid,text)'),
      ('public.has_permission(uuid,text)'),
      ('public.module_enabled(uuid,text)'),
      ('public.user_can_access_warehouse(uuid,uuid,text)'),
      ('public.cycle_count_assignee_block(uuid,uuid,uuid,uuid[],boolean)'),
      ('public.tg_idempotency_keys_guard()')
    ) v(sig)
    where to_regprocedure(v.sig) is null
  loop
    v_bad := v_bad || format(' %s missing;', r.sig);
  end loop;
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.idempotency_keys'::regclass
                    and t.tgname = 'trg_zz_idempotency_keys_guard'
                    and t.tgfoid = to_regprocedure('public.tg_idempotency_keys_guard()')) then
    v_bad := v_bad || ' trg_zz_idempotency_keys_guard missing;';
  end if;
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.idempotency_keys'::regclass and a.attname = 'response'
                    and a.atttypid = 'jsonb'::regtype and not a.attisdropped) then
    v_bad := v_bad || ' idempotency_keys.response is not jsonb;';
  end if;

  -- The columns the predicate reads.
  select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' order by a.attname)
    into v_txt
    from pg_attribute a
   where a.attrelid = 'public.inventory_items'::regclass and not a.attisdropped
     and a.attname in ('awaiting_first_receipt', 'is_rental', 'is_bundle', 'quantity_on_hand', 'item_type', 'status', 'deleted_at');
  if v_txt is distinct from
       'awaiting_first_receipt:boolean:true,deleted_at:timestamp with time zone:false,is_bundle:boolean:true,'
       || 'is_rental:boolean:true,item_type:text:true,quantity_on_hand:numeric(14,4):true,status:text:true' then
    v_bad := v_bad || format(' inventory_items columns differ (%s);', coalesce(v_txt, 'none'));
  end if;
  if (select pg_get_constraintdef(c.oid) from pg_constraint c
       where c.conrelid = 'public.inventory_items'::regclass and c.conname = 'inventory_items_item_type_check')
     is distinct from 'CHECK ((item_type = ANY (ARRAY[''product''::text, ''book''::text, ''asset''::text, ''consumable''::text])))' then
    v_bad := v_bad || ' inventory_items_item_type_check differs;';
  end if;
  if (select pg_get_constraintdef(c.oid) from pg_constraint c
       where c.conrelid = 'public.cycle_counts'::regclass and c.conname = 'cycle_counts_scope_check')
     is distinct from 'CHECK ((scope = ANY (ARRAY[''warehouse''::text, ''selection''::text])))' then
    v_bad := v_bad || ' cycle_counts_scope_check differs;';
  end if;

  -- The read rules the INVOKER design and the replay read rest on, deparsed
  -- under a fixed search_path in a block that is always undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
      into v_txt
      from pg_policy pol
     where pol.polrelid = 'public.inventory_items'::regclass and pol.polname = 'inventory_items_select';
    if v_txt is distinct from '50f899e6c521707f652fa4c90c2886e1' then
      v_bad := v_bad || format(' inventory_items_select drifted (%s);', coalesce(v_txt, 'missing'));
    end if;
    select p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text || '|'
           || p.polroles::regrole[]::text || '|'
           || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
           || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'))
      into v_txt
      from pg_policy p
     where p.polrelid = 'public.idempotency_keys'::regclass and p.polname = 'idempotency_keys_select';
    if v_txt is distinct from
         'idempotency_keys_select|r|true|{authenticated}|1e45d3bed706126e5ed46728e7423543|336d5ebc5436534e61d16e63ddfca327' then
      v_bad := v_bad || format(' idempotency_keys_select drifted (%s);', coalesce(v_txt, 'missing'));
    end if;
    raise exception using errcode = 'XXF14', message = 'undo';
  exception when sqlstate 'XXF14' then
    null;
  end;

  if v_bad <> '' then
    raise exception 'f14_preflight:%', v_bad using errcode = '55000', hint = 'f14_preflight';
  end if;
end
$f14_pre$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (0373); the
-- locks last until the batch commits.
do $f14_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.cycle_counts in access exclusive mode nowait;
      lock table only public.cycle_count_lines in share row exclusive mode nowait;
      lock table only public.inventory_items in access share mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end
$f14_lock$;

-- ═══ 2. The column and its shape ════════════════════════════════════════════
alter table public.cycle_counts add column filter_criteria jsonb;
alter table public.cycle_counts add constraint cycle_counts_filter_criteria_shape
  check (filter_criteria is null
         or (scope = 'selection'
             and jsonb_typeof(filter_criteria) = 'object'
             and filter_criteria->>'kind' = 'filter'
             and filter_criteria->>'types' in ('items', 'books', 'both')
             and octet_length(filter_criteria::text) <= 2048));

comment on column public.cycle_counts.filter_criteria is
  'F14 (0536): the filter a count was started from, written only by start_filtered_cycle_count. '
  'Null for every other count. Shape v1: {v:1, kind:"filter", warehouseId, warehouseName (at start, <=200 chars), '
  'types: items|books|both, below: numeric|null}. Holds no totals: a total is always read from the lines '
  'the reader may see.';

-- ═══ 3. The header guard ════════════════════════════════════════════════════
create function public.tg_cycle_counts_filter_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ok boolean := coalesce(current_setting('stockpilot.cc_criteria_write', true), '') = pg_current_xact_id()::text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.filter_criteria is not null and not v_ok then
      raise exception 'A count''s filter is set only when the count is started.'
        using errcode = '42501', hint = 'cycle_count_criteria_through_rpc';
    end if;
    return new;
  end if;
  if new.filter_criteria is distinct from old.filter_criteria
     or (old.filter_criteria is not null
         and (new.warehouse_id is distinct from old.warehouse_id or new.scope is distinct from old.scope)) then
    raise exception 'A filtered count keeps the filter, warehouse and scope it was started with.'
      using errcode = '42501', hint = 'cycle_count_filter_frozen';
  end if;
  return new;
end
$$;

revoke all on function public.tg_cycle_counts_filter_guard() from public, anon, authenticated, service_role;

create trigger trg_zz_cycle_counts_zz_filter_guard
  before insert or update of filter_criteria, warehouse_id, scope on public.cycle_counts
  for each row execute function public.tg_cycle_counts_filter_guard();

-- ═══ 4. The line guard (statement level, transition tables) ═════════════════
create function public.tg_cycle_count_lines_filter_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return null;
  end if;
  if coalesce(current_setting('stockpilot.cc_criteria_write', true), '') = pg_current_xact_id()::text then
    return null;
  end if;
  if exists (select 1
               from changed_rows r
               join public.cycle_counts c on c.id = r.cycle_count_id
              where c.filter_criteria is not null) then
    raise exception 'The lines of a filtered count are set when the count is started.'
      using errcode = '42501', hint = 'cycle_count_filter_frozen';
  end if;
  return null;
end
$$;

revoke all on function public.tg_cycle_count_lines_filter_guard() from public, anon, authenticated, service_role;

create trigger trg_zz_cycle_count_lines_filter_ins
  after insert on public.cycle_count_lines
  referencing new table as changed_rows
  for each statement execute function public.tg_cycle_count_lines_filter_guard();

create trigger trg_zz_cycle_count_lines_filter_del
  after delete on public.cycle_count_lines
  referencing old table as changed_rows
  for each statement execute function public.tg_cycle_count_lines_filter_guard();

-- ═══ 5. The shared predicate ════════════════════════════════════════════════
-- Not inlined (the SET clause stops it); it runs as a function scan.
create function public.cycle_count_filter_items(
  p_org uuid, p_warehouse_id uuid, p_types text, p_below numeric)
returns table (item_id uuid, item_type text, quantity_on_hand numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select ii.id, ii.item_type, ii.quantity_on_hand
    from public.inventory_items ii
   where ii.organization_id = p_org
     and ii.warehouse_id    = p_warehouse_id
     and ii.deleted_at is null
     and ii.status = 'active'               -- archived ones, including auto-archived (0266), are out
     and not ii.is_rental                   -- 0369 D8
     and not ii.is_bundle                   -- 0369 D8
     and not ii.awaiting_first_receipt      -- Expected items, as the pickers
     and case p_types
           when 'both'  then true
           when 'books' then ii.item_type = 'book'
           when 'items' then ii.item_type <> 'book'
           else false end
     and (p_below is null or ii.quantity_on_hand < p_below)   -- strictly less, per record
$$;

revoke all on function public.cycle_count_filter_items(uuid, uuid, text, numeric) from public, anon;
grant execute on function public.cycle_count_filter_items(uuid, uuid, text, numeric) to authenticated, service_role;

-- ═══ 6. The preview ═════════════════════════════════════════════════════════
create function public.cycle_count_filter_preview(
  p_org uuid, p_warehouse_id uuid, p_types text, p_below numeric,
  p_offset integer default 0, p_limit integer default 25)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_below numeric;
  v_total bigint;
  v_books bigint;
  v_items bigint;
  v_rows  jsonb;
begin
  -- >>> 0536 argument check
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501', hint = 'not_authenticated';
  end if;
  if p_org is null or p_warehouse_id is null or p_types is null
     or p_types not in ('items', 'books', 'both') then
    raise exception 'invalid_argument' using errcode = '22023', hint = 'invalid_argument';
  end if;
  if p_below is not null
     and (p_below <= 0 or p_below > 1000000000 or scale(p_below) > 4) then
    raise exception 'filter_threshold_invalid' using errcode = '22023', hint = 'filter_threshold_invalid';
  end if;
  v_below := trim_scale(p_below);
  if not public.has_org_role(p_org, 'manager')
     or not public.has_permission(p_org, 'cycle_counts:assign')
     or not public.has_permission(p_org, 'stock:adjust') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;
  if not public.module_enabled(p_org, 'cycle_counts') then
    raise exception 'module_disabled' using errcode = '42501', hint = 'module_disabled';
  end if;
  if p_types in ('books', 'both') and not public.module_enabled(p_org, 'books') then
    raise exception 'books_module_off' using errcode = '22023', hint = 'books_module_off';
  end if;
  if not exists (select 1 from public.warehouses w where w.id = p_warehouse_id and w.organization_id = p_org)
     or not public.user_can_access_warehouse(auth.uid(), p_warehouse_id, 'write') then
    raise exception 'invalid_warehouse' using errcode = '22023', hint = 'invalid_warehouse';
  end if;
  -- <<< 0536 argument check

  if p_limit is null or p_limit < 1 or p_limit > 50
     or p_offset is null or p_offset < 0 or p_offset > 100000 then
    raise exception 'invalid_argument' using errcode = '22023', hint = 'invalid_argument';
  end if;

  select count(*),
         count(*) filter (where f.item_type = 'book'),
         count(*) filter (where f.item_type <> 'book')
    into v_total, v_books, v_items
    from public.cycle_count_filter_items(p_org, p_warehouse_id, p_types, v_below) f;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             s.id,
           'name',           s.name,
           'sku',            s.sku,
           'itemType',       s.item_type,
           'quantityOnHand', trim_scale(s.quantity_on_hand),
           'location',       s.location) order by s.n), '[]'::jsonb)
    into v_rows
    from (select ii.id, ii.name, ii.sku, ii.item_type, ii.quantity_on_hand,
                 coalesce(nullif(btrim(ii.bin_location), ''), l.name) as location,
                 row_number() over (order by lower(ii.name), ii.id) as n
            from public.cycle_count_filter_items(p_org, p_warehouse_id, p_types, v_below) f
            join public.inventory_items ii on ii.id = f.item_id
            left join public.locations l on l.id = ii.primary_location_id
           order by lower(ii.name), ii.id
          offset p_offset
           limit p_limit) s;

  return jsonb_build_object(
    'total',     v_total,
    'books',     v_books,
    'items',     v_items,
    'offset',    p_offset,
    'pageSize',  p_limit,
    'maxOffset', 100000,
    'rows',      v_rows);
end
$$;

revoke all on function public.cycle_count_filter_preview(uuid, uuid, text, numeric, integer, integer) from public, anon;
grant execute on function public.cycle_count_filter_preview(uuid, uuid, text, numeric, integer, integer) to authenticated, service_role;

-- ═══ 7. The start ═══════════════════════════════════════════════════════════
-- No exception handler anywhere in this body: each flag is raised, the one
-- statement it covers runs, and the flag is put back. Any error ends the
-- call and rolls back everything it wrote, flags included.
create function public.start_filtered_cycle_count(
  p_org uuid, p_warehouse_id uuid, p_types text, p_below numeric,
  p_notes text default null, p_idempotency_key text default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
set lock_timeout = '5s'
as $$
declare
  v_below     numeric;
  v_notes     text := nullif(btrim(coalesce(p_notes, '')), '');
  v_key       text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_hash      text;
  v_key_id    uuid;
  v_prev      record;
  v_wh_name   text;
  v_criteria  jsonb;
  v_cc        uuid;
  v_cc_number bigint;
  v_lines     bigint;
  v_books     bigint;
  v_items     bigint;
  v_result    jsonb;
  v_n         integer;
  v_idem_prev text := current_setting('stockpilot.idempotency_write', true);
  v_cc_prev   text := current_setting('stockpilot.cc_criteria_write', true);
begin
  -- >>> 0536 argument check
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501', hint = 'not_authenticated';
  end if;
  if p_org is null or p_warehouse_id is null or p_types is null
     or p_types not in ('items', 'books', 'both') then
    raise exception 'invalid_argument' using errcode = '22023', hint = 'invalid_argument';
  end if;
  if p_below is not null
     and (p_below <= 0 or p_below > 1000000000 or scale(p_below) > 4) then
    raise exception 'filter_threshold_invalid' using errcode = '22023', hint = 'filter_threshold_invalid';
  end if;
  v_below := trim_scale(p_below);
  if not public.has_org_role(p_org, 'manager')
     or not public.has_permission(p_org, 'cycle_counts:assign')
     or not public.has_permission(p_org, 'stock:adjust') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;
  if not public.module_enabled(p_org, 'cycle_counts') then
    raise exception 'module_disabled' using errcode = '42501', hint = 'module_disabled';
  end if;
  if p_types in ('books', 'both') and not public.module_enabled(p_org, 'books') then
    raise exception 'books_module_off' using errcode = '22023', hint = 'books_module_off';
  end if;
  if not exists (select 1 from public.warehouses w where w.id = p_warehouse_id and w.organization_id = p_org)
     or not public.user_can_access_warehouse(auth.uid(), p_warehouse_id, 'write') then
    raise exception 'invalid_warehouse' using errcode = '22023', hint = 'invalid_warehouse';
  end if;
  -- <<< 0536 argument check

  if char_length(v_notes) > 2000 then
    raise exception 'notes_too_long' using errcode = '22023', hint = 'notes_too_long';
  end if;
  if char_length(v_key) > 200 then
    raise exception 'idempotency_key_too_long' using errcode = '22023', hint = 'idempotency_key_too_long';
  end if;

  -- ── Retry key (the 0466 pattern, scope filtered_cycle_count) ─────────────
  -- ON CONFLICT DO NOTHING waits for a concurrent holder of the same key
  -- (up to lock_timeout, then 55P03); afterwards its committed row is read.
  -- A committed key is always 'completed': the key row and the count commit
  -- or roll back together.
  if v_key is not null then
    v_hash := md5('filtered_cycle_count|w:' || p_warehouse_id::text || '|t:' || p_types
                  || '|b:' || coalesce(v_below::text, 'any') || '|n:' || coalesce(md5(v_notes), ''));
    perform set_config('stockpilot.idempotency_write', pg_current_xact_id()::text, true);
    insert into public.idempotency_keys as k
      (organization_id, scope, key, request_hash, status, resource_type)
    values
      (p_org, 'filtered_cycle_count', v_key, v_hash, 'in_progress', 'cycle_count')
    on conflict (organization_id, scope, key) do nothing
    returning k.id into v_key_id;
    perform set_config('stockpilot.idempotency_write', coalesce(v_idem_prev, ''), true);

    if v_key_id is null then
      select k.request_hash, k.status, k.resource_id, k.response into v_prev
        from public.idempotency_keys k
       where k.organization_id = p_org
         and k.scope = 'filtered_cycle_count'
         and k.key = v_key;
      if not found
         or v_prev.request_hash is distinct from v_hash
         or v_prev.status is distinct from 'completed'
         or jsonb_typeof(v_prev.response) is distinct from 'object'
         or (v_prev.response->>'cycleCountId') is distinct from v_prev.resource_id::text then
        raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
      end if;
      return v_prev.response
             || jsonb_build_object(
                  'cycleCountId', v_prev.resource_id,
                  'countNumber',  (select c.count_number from public.cycle_counts c where c.id = v_prev.resource_id),
                  'created',      false,
                  'replay',       true);
    end if;
  end if;

  -- ── The header: the only write of filter_criteria, ever ──────────────────
  select left(w.name, 200) into v_wh_name from public.warehouses w where w.id = p_warehouse_id;
  v_criteria := jsonb_build_object(
    'v',             1,
    'kind',          'filter',
    'warehouseId',   p_warehouse_id,
    'warehouseName', v_wh_name,
    'types',         p_types,
    'below',         v_below);

  perform set_config('stockpilot.cc_criteria_write', pg_current_xact_id()::text, true);
  insert into public.cycle_counts (organization_id, warehouse_id, scope, status, notes, started_by, filter_criteria)
  values (p_org, p_warehouse_id, 'selection', 'in_progress', v_notes, auth.uid(), v_criteria)
  returning id, count_number into v_cc, v_cc_number;
  perform set_config('stockpilot.cc_criteria_write', coalesce(v_cc_prev, ''), true);

  -- ── The lines: one statement, one snapshot ───────────────────────────────
  perform set_config('stockpilot.cc_criteria_write', pg_current_xact_id()::text, true);
  with src as materialized (
    select f.item_id, f.item_type, f.quantity_on_hand
      from public.cycle_count_filter_items(p_org, p_warehouse_id, p_types, v_below) f
  ),
  ins as (
    insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity)
    select v_cc, s.item_id, p_warehouse_id, s.quantity_on_hand
      from src s
    returning item_id
  )
  select count(*),
         count(*) filter (where s.item_type = 'book'),
         count(*) filter (where s.item_type <> 'book')
    into v_lines, v_books, v_items
    from ins
    join src s using (item_id);
  perform set_config('stockpilot.cc_criteria_write', coalesce(v_cc_prev, ''), true);

  if v_lines = 0 then
    raise exception 'cycle_count_no_items' using errcode = 'P0001', hint = 'cycle_count_no_items';
  end if;

  v_result := jsonb_build_object(
    'cycleCountId', v_cc,
    'countNumber',  v_cc_number,
    'lineCount',    v_lines,
    'books',        v_books,
    'items',        v_items,
    'criteria',     v_criteria,
    'created',      true,
    'replay',       false);

  if v_key is not null then
    perform set_config('stockpilot.idempotency_write', pg_current_xact_id()::text, true);
    update public.idempotency_keys
       set status      = 'completed',
           resource_id = v_cc,
           response    = v_result,
           updated_at  = now()
     where organization_id = p_org
       and scope = 'filtered_cycle_count'
       and key = v_key;
    get diagnostics v_n = row_count;
    perform set_config('stockpilot.idempotency_write', coalesce(v_idem_prev, ''), true);
    if v_n <> 1 then
      raise exception 'start_filtered_cycle_count: the retry key was not recorded'
        using errcode = 'P0001', hint = 'idempotency_conflict';
    end if;
  end if;

  return v_result;
end
$$;

revoke all on function public.start_filtered_cycle_count(uuid, uuid, text, numeric, text, text) from public, anon;
grant execute on function public.start_filtered_cycle_count(uuid, uuid, text, numeric, text, text) to authenticated, service_role;

-- ═══ 8. Comments ════════════════════════════════════════════════════════════
comment on function public.cycle_count_filter_items(uuid, uuid, text, numeric) is
  'F14 (0536): the records a filtered count covers in one warehouse: active, not deleted, not rental, not a kit, '
  'not awaiting first receipt; books (item_type book), items (every other type) or both; quantity_on_hand strictly '
  'below p_below for each record (null: any quantity). SECURITY INVOKER: answers only rows the caller may read. '
  'The one predicate of cycle_count_filter_preview and start_filtered_cycle_count.';
comment on function public.cycle_count_filter_preview(uuid, uuid, text, numeric, integer, integer) is
  'F14 (0536): what a filtered count would cover: totals (records, books, items) and one page of rows by name then '
  'id (p_limit 1..50, p_offset 0..100000). SECURITY INVOKER; the start floors (manager, cycle_counts:assign, '
  'stock:adjust), the modules and the warehouse write check, in the same text as the start.';
comment on function public.start_filtered_cycle_count(uuid, uuid, text, numeric, text, text) is
  'F14 (0536): starts a count of every record cycle_count_filter_items answers, header and lines in one '
  'transaction, the lines in one statement; scope selection with filter_criteria (which holds no totals). '
  'SECURITY INVOKER; the start floors, the modules and the warehouse write check. A retry key (scope '
  'filtered_cycle_count) answers a repeat with the same count; it raises stockpilot.idempotency_write around its '
  'key writes and stockpilot.cc_criteria_write around its header insert and its line insert, and puts each back. '
  'Nothing matched: P0001 cycle_count_no_items, nothing kept. Assignment is a separate step (the caller).';
comment on function public.tg_cycle_counts_filter_guard() is
  'F14 (0536): for an API role, filter_criteria is written only under stockpilot.cc_criteria_write (the start) and '
  'never changes, and a filtered count keeps its warehouse_id and scope. 42501 cycle_count_criteria_through_rpc or '
  'cycle_count_filter_frozen. The owner, cascades, SET NULL actions and the service role are not held.';
comment on function public.tg_cycle_count_lines_filter_guard() is
  'F14 (0536): statement-level guard on cycle_count_lines insert and delete: an API role adds or removes a line of a '
  'filtered count only under stockpilot.cc_criteria_write (the start''s one line insert). 42501 '
  'cycle_count_filter_frozen. Other counts are not held. Statements run by the owner or the service role are not held, '
  'including their cascades. A cascade started by an API-role statement that removes the count itself passes; one that '
  'removes a line while its count stays (a permanent item delete) is refused, as the statement trigger fires as the '
  'outer user. No API role can run one today (no DELETE on inventory_items, 0359).';

-- ═══ 9. Post-conditions ═════════════════════════════════════════════════════
do $f14_post$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_cfg, v.want_acl, p.oid as poid, p.prosecdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as cfg,
           pg_get_userbyid(p.proowner) as owner,
           (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
      from (values
        ('public.cycle_count_filter_items(uuid,uuid,text,numeric)',                     'search_path=""',
         '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public.cycle_count_filter_preview(uuid,uuid,text,numeric,integer,integer)',   'search_path=""',
         '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public.start_filtered_cycle_count(uuid,uuid,text,numeric,text,text)',         'search_path="";lock_timeout=5s',
         '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public.tg_cycle_counts_filter_guard()',                                       'search_path=""',
         '{postgres=X/postgres}'),
        ('public.tg_cycle_count_lines_filter_guard()',                                  'search_path=""',
         '{postgres=X/postgres}')
      ) v(sig, want_cfg, want_acl)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.prosecdef or r.cfg <> r.want_cfg or r.owner <> 'postgres'
          or r.got_acl is distinct from r.want_acl then
      v_bad := v_bad || format(' %s posture (definer %s, %s, owner %s, privileges %s);',
                               r.sig, r.prosecdef, r.cfg, r.owner, coalesce(r.got_acl, 'default'));
    end if;
  end loop;
  if (select count(*) from pg_trigger t
       where (t.tgrelid = 'public.cycle_counts'::regclass and t.tgname = 'trg_zz_cycle_counts_zz_filter_guard'
              and t.tgfoid = 'public.tg_cycle_counts_filter_guard()'::regprocedure and t.tgtype = (1 | 2 | 4 | 16)::int2)
          or (t.tgrelid = 'public.cycle_count_lines'::regclass and t.tgname = 'trg_zz_cycle_count_lines_filter_ins'
              and t.tgfoid = 'public.tg_cycle_count_lines_filter_guard()'::regprocedure and t.tgtype = 4::int2)
          or (t.tgrelid = 'public.cycle_count_lines'::regclass and t.tgname = 'trg_zz_cycle_count_lines_filter_del'
              and t.tgfoid = 'public.tg_cycle_count_lines_filter_guard()'::regprocedure and t.tgtype = 8::int2)) <> 3 then
    v_bad := v_bad || ' the three guard triggers are not as written;';
  end if;
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.cycle_counts'::regclass
                    and c.conname = 'cycle_counts_filter_criteria_shape' and c.convalidated) then
    v_bad := v_bad || ' cycle_counts_filter_criteria_shape missing or not validated;';
  end if;
  if not has_column_privilege('authenticated', 'public.cycle_counts', 'filter_criteria', 'SELECT') then
    v_bad := v_bad || ' authenticated cannot read cycle_counts.filter_criteria;';
  end if;
  if v_bad <> '' then
    raise exception 'f14_post:%', v_bad using errcode = '55000', hint = 'f14_post';
  end if;
end
$f14_post$;

notify pgrst, 'reload schema';

reset lock_timeout;
