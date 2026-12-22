-- 0636_an_order_with_a_rental_item_is_not_approved_or_held.sql
--
-- THE RULES
--   1. An order that has a line whose item is a rental item (inventory_items
--      .is_rental) does not move into approved or into pick_slip_generated
--      from another status. A BEFORE UPDATE OF status trigger on
--      public.order_requests refuses the move (P0001, hint order_line_rental,
--      message "An order with a rental item cannot be approved."). The detail
--      is the JSON text {"item_id":"<uuid>"}: the item id of the first such
--      line (oldest line first, then smallest line id), and nothing else about
--      the item.
--   2. A stock hold that belongs to an order is never for a rental item. A
--      BEFORE INSERT trigger on public.stock_reservations refuses a row with
--      order_request_id set whose item is a rental item (P0001, hint
--      order_hold_rental, message "A rental item cannot be held for an
--      order."; detail {"item_id":"<uuid>"}). A hold that Rentals keeps for a
--      rental (rental_id set, order_request_id null) is not touched.
--   3. Both rules are about the data, so they apply to every role: the data
--      API roles, the service role, the table owner and the definer
--      functions. There is no exemption, and a replacement order is an order.
--
-- ── WHY ───────────────────────────────────────────────────────────────────
-- A rental item belongs to Rentals: it is lent out and taken back through
-- create_rental, return_rental and cancel_rental, with its own holds. An order
-- line, an approval and an order hold are for stock that is picked and
-- shipped. The two rules keep the two apart at the one place each can be
-- stated for every writer: the status change that approves or sends an order
-- to picking, and the insert of an order's stock hold.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
--   * Two new trigger functions, tg_order_requests_rental_line_refusal() and
--     tg_stock_reservations_order_hold_rental(). SECURITY DEFINER (owner
--     postgres), search_path fixed to public, pg_temp, EXECUTE for nobody.
--     Definer on purpose: each reads rows the writer may not be allowed to
--     read (every line of the order and the item's flag, whatever the caller's
--     own row rules show), and it refuses on the data, not on who asks. The
--     caller's own rights are not used and nothing about the item but its id
--     is ever written into a message.
--   * Two new triggers:
--       trg_order_requests_zzz_rental_line_refusal
--         BEFORE UPDATE OF status ON order_requests, FOR EACH ROW
--         WHEN (new.status IN ('approved','pick_slip_generated')
--               AND new.status IS DISTINCT FROM old.status)
--       trg_stock_reservations_order_hold_rental
--         BEFORE INSERT ON stock_reservations, FOR EACH ROW
--         WHEN (new.order_request_id IS NOT NULL)
--   * No function is restated. No table, column, index, policy or grant
--     changes. No row is written or read-and-rewritten: tier A.
--
-- ── WHERE THE TWO TRIGGERS FIRE, AND WHY THAT ORDER IS RIGHT ──────────────
-- BEFORE row triggers of one event fire in name order (byte order).
--   order_requests BEFORE UPDATE (those whose columns or WHEN match a status
--   change to approved or pick_slip_generated):
--     1 order_requests_set_updated_at
--     2 trg_order_requests_validate_transition          (the edge exists)
--     3 trg_order_requests_workflow_guard               (who may take the edge;
--                                                        42501 for an API role)
--     4 trg_order_requests_zz_replacement_header / _status
--                                                       (replacement rules and
--                                                        the return-first gate)
--     5 trg_order_requests_zzz_rental_line_refusal      (new)
--     6 trg_zz_order_requests_replacement_link_upd
--   AFTER triggers (notifications) fire only for a row that was accepted.
-- Fifth is right because every refusal that is about who may act, whether the
-- edge exists, and the replacement's own gate answers first with its own
-- words; this one is the last data rule before the row is written, and a
-- person who may not take the edge is never told about an item. The hold
-- trigger is the only trigger on stock_reservations, so it has no neighbour.
-- The three approving functions (approve_order_request, approve_partial,
-- resume_fulfillment) write the order's stock holds BEFORE the status. So for
-- an order with a rental line and stock to hold, those calls are refused
-- first by the hold rule (hint order_hold_rental) and the whole call is
-- undone; the status rule is what refuses the edge itself, for a writer that
-- holds nothing (a line with nothing to reserve, the generate-pick-slip
-- update, a direct write by the service role or the owner) and for any later
-- function that moves the status first.
--
-- ── LOCKS AND BUILD TIME ──────────────────────────────────────────────────
-- The two functions come first and lock no table. Each CREATE TRIGGER takes
-- SHARE ROW EXCLUSIVE on its table (writers wait, readers do not) until the
-- file commits. Both are taken in one NOWAIT statement inside a prelude (up to
-- 40 tries, 50 to 150 ms apart, each try in its own subtransaction holding
-- nothing between tries; then 55P03 and nothing is applied). An approval, a
-- resume or a hold that is already running holds row locks on these tables
-- until it commits, so the prelude cannot take its locks until it ends: no
-- approval is ever half under the rule. An approval that starts while the
-- prelude is trying is not blocked until the locks are held; once they are,
-- it waits for the commit (milliseconds) and then runs under the triggers. No
-- row is scanned or rewritten; the build is catalog writes. lock_timeout
-- 900ms bounds any other wait.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint order_rental_preflight, nothing applied):
--      every function relied on is the pinned body (md5, security mode,
--      owner, config, who may execute); the functions that insert holds, and
--      the functions that set a status of approved or pick_slip_generated,
--      are exactly the known ones; the trigger census of order_requests (as
--      0635 left it, new name left out) and of stock_reservations is the
--      pinned one; no API role may write stock_reservations; no object of a
--      new name exists unless identical; and NO open order has a rental line
--      and NO active order hold is on a rental item (the counts are in the
--      message): releasing over such rows would strand an order.
--   2. The two functions, their comments and grants.
--   3. The NOWAIT lock prelude.
--   4. The two triggers (CREATE OR REPLACE TRIGGER, never DROP).
--   5. Post-check (55000, hint order_rental_postcheck): the intended state
--      (bodies, rights, trigger definitions and order, census), and that this
--      transaction wrote no row to either table.
--   6. reset lock_timeout.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: the preflight accepts the existing identical objects, the functions
-- are replaced with the same text, the triggers with the same definitions,
-- and the post-check passes. Nothing changes.
--
-- ── REVERT ────────────────────────────────────────────────────────────────
-- Drop the two triggers, then the two functions. Nothing else was changed.

set lock_timeout = '900ms';

-- ═══ 1. Preflight ═══════════════════════════════════════════════════════════
do $pre_rental$
declare
  v_bad     text := '';
  v_found   text;
  v_orders  bigint;
  v_holds   bigint;
  r         record;
begin
  -- Bodies relied on (unchanged by this file).
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_exec, v.want_cfg,
           p.oid as poid, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           pg_get_userbyid(p.proowner) as got_owner,
           coalesce(array_to_string(p.proconfig, ','), '-') as got_cfg,
           (select coalesce(string_agg(x.rolname, ',' order by x.rolname), '')
              from pg_roles x
             where x.rolname in ('anon', 'authenticated', 'service_role')
               and (p.proacl is null
                    or exists (select 1 from unnest(p.proacl) a(e)
                                where a.e::text like x.rolname || '=X/%' or a.e::text like '=X/%'))) as got_exec
      from (values
        ('public.approve_order_request(uuid)', '44afdfe7c3952a7eea4a9bf39a90a203', true, 'authenticated,service_role', 'search_path=public'),
        ('public.approve_partial(uuid)', 'e83771e70fc3a8448f3f7a541c60eb83', true, 'authenticated,service_role', 'search_path=public'),
        ('public.resume_fulfillment(uuid)', '2358dd33a5230f3719bb9d72c52f01fb', true, 'authenticated,service_role', 'search_path=public'),
        ('public.hold_order_stock(uuid)', '3b0691d604823164daaa7f248616f00f', true, 'authenticated,service_role', 'search_path=public, pg_temp,lock_timeout=5s'),
        ('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)', '00eaea4030f56c28935f8d5a179d8b05', true, 'authenticated,service_role', 'search_path=public'),
        ('public._return_replacement_issue(uuid,jsonb,integer,jsonb)', '51ade3e8e81354580ce0be9d944f79e2', true, '', 'search_path=public, pg_temp,lock_timeout=5s'),
        ('public.tg_order_requests_workflow_guard()', '55bceafc13d599f8d77d6a4180c28140', false, 'service_role', 'search_path=public'),
        ('public._validate_order_request_status_transition()', 'dee8cd4782ec83abdb31a2b48fcd4ef2', false, 'service_role', 'search_path=public')
      ) v(sig, want_src, want_secdef, want_exec, want_cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef
          or r.got_owner <> 'postgres' or r.got_cfg <> r.want_cfg or r.got_exec <> r.want_exec then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s, rights %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_owner, r.got_cfg, r.got_exec);
    end if;
  end loop;

  -- The functions whose text inserts a stock hold: exactly the five known
  -- writers. A new one would meet the hold rule and must be read first.
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
    into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?stock_reservations\y';
  if v_found is distinct from 'public.approve_order_request, public.approve_partial, public.create_rental, public.hold_order_stock, public.resume_fulfillment' then
    v_bad := v_bad || format(' the functions that insert stock holds are not the known five (%s);', coalesce(v_found, 'none'));
  end if;

  -- The functions whose text sets an order's status to approved or to
  -- pick_slip_generated: exactly the three known. (The one other way in is
  -- the generate-pick-slip update from the web, which is not a function.)
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
    into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* 'update[[:space:]]+(public[.])?order_requests\y[^;]*set[^;]*status[[:space:]]*=[[:space:]]*''(approved|pick_slip_generated)''';
  if v_found is distinct from 'public.approve_order_request, public.approve_partial, public.resume_fulfillment' then
    v_bad := v_bad || format(' the functions that set approved or pick_slip_generated are not the known ones (%s);', coalesce(v_found, 'none'));
  end if;

  -- The trigger census of both tables, the two new names left out.
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C"))
    into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_order_requests_zzz_rental_line_refusal';
  if v_found is distinct from 'f7bc5edc0dc513e4f0682adff638357e' then
    v_bad := v_bad || ' the triggers of order_requests drifted;';
  end if;
  select count(*)::text into v_found
    from pg_trigger t
   where t.tgrelid = 'public.stock_reservations'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_stock_reservations_order_hold_rental';
  if v_found <> '0' then
    v_bad := v_bad || ' stock_reservations has a trigger other than this file''s;';
  end if;

  -- No API role writes stock holds (the definer functions and the service
  -- role do).
  if exists (select 1 from unnest(array['INSERT', 'UPDATE', 'DELETE']) p
              where has_table_privilege('authenticated', 'public.stock_reservations', p)
                 or has_table_privilege('anon', 'public.stock_reservations', p)) then
    v_bad := v_bad || ' an API role holds a write right on stock_reservations;';
  end if;

  -- The new names: free, or exactly what this file creates.
  for r in
    select v.sig, v.want_src, p.oid as poid, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           pg_get_userbyid(p.proowner) as got_owner
      from (values
        ('public.tg_order_requests_rental_line_refusal()', '8c228d65465cbd18a816a43878eb29cf'),
        ('public.tg_stock_reservations_order_hold_rental()', '5c8e578e1a4f0c90b4bf3047ecb979e3')
      ) v(sig, want_src)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is not null
       and (r.got_src <> r.want_src or not r.got_secdef or r.got_owner <> 'postgres') then
      v_bad := v_bad || format(' %s exists but differs;', r.sig);
    end if;
  end loop;
  for r in
    select regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION ') as def, t.tgname, t.tgenabled::text as en,
           case t.tgname
             when 'trg_order_requests_zzz_rental_line_refusal' then 'CREATE TRIGGER trg_order_requests_zzz_rental_line_refusal BEFORE UPDATE OF status ON public.order_requests FOR EACH ROW WHEN (((new.status = ANY (ARRAY[''approved''::text, ''pick_slip_generated''::text])) AND (new.status IS DISTINCT FROM old.status))) EXECUTE FUNCTION tg_order_requests_rental_line_refusal()'
             else 'CREATE TRIGGER trg_stock_reservations_order_hold_rental BEFORE INSERT ON public.stock_reservations FOR EACH ROW WHEN ((new.order_request_id IS NOT NULL)) EXECUTE FUNCTION tg_stock_reservations_order_hold_rental()'
           end as want
      from pg_trigger t
     where t.tgname in ('trg_order_requests_zzz_rental_line_refusal', 'trg_stock_reservations_order_hold_rental')
       and not t.tgisinternal
  loop
    if r.en <> 'O' or r.def is distinct from r.want then
      v_bad := v_bad || format(' trigger %s exists but differs;', r.tgname);
    end if;
  end loop;
  if exists (select 1 from pg_trigger t
              where (t.tgname = 'trg_order_requests_zzz_rental_line_refusal' and t.tgrelid <> 'public.order_requests'::regclass)
                 or (t.tgname = 'trg_stock_reservations_order_hold_rental' and t.tgrelid <> 'public.stock_reservations'::regclass)) then
    v_bad := v_bad || ' a trigger of a new name exists on another table;';
  end if;

  -- The rows the rules would strand: an open order that has a rental line,
  -- an active order hold on a rental item. Counts only (nothing about them).
  -- The read opens the order tables, so it runs in a subtransaction that is
  -- always undone (which releases what it opened); the counts are kept in
  -- variables, which the undo does not touch.
  begin
    select count(*) into v_orders
      from public.order_requests o
     where o.status not in ('completed', 'denied', 'cancelled')
       and exists (select 1 from public.order_request_lines l
                     join public.inventory_items i on i.id = l.item_id
                    where l.order_request_id = o.id and i.is_rental);
    select count(*) into v_holds
      from public.stock_reservations s
      join public.inventory_items i on i.id = s.item_id
     where s.order_request_id is not null and s.released_at is null and i.is_rental;
    raise exception using errcode = 'XXE36', message = 'undo';
  exception when sqlstate 'XXE36' then
    null;
  end;
  if v_orders > 0 or v_holds > 0 then
    v_bad := v_bad || format(' %s open order(s) have a rental line and %s active order hold(s) are on a rental item;',
                             v_orders, v_holds);
  end if;

  -- The writes this transaction has made to the two tables so far, for the
  -- post-check (the file itself writes no row).
  perform set_config('rental.writes_at_preflight',
                     (select coalesce(sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del), 0)::text
                        from pg_stat_xact_user_tables s
                       where s.relid in ('public.order_requests'::regclass, 'public.stock_reservations'::regclass)),
                     true);

  if v_bad <> '' then
    raise exception 'order rental preflight refused:%', v_bad using errcode = '55000', hint = 'order_rental_preflight';
  end if;
end
$pre_rental$;

-- ═══ 2. The functions ═══════════════════════════════════════════════════════
create or replace function public.tg_order_requests_rental_line_refusal()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_item uuid;
begin
  -- The first rental line: oldest line first, then smallest line id. Read as
  -- the owner (definer), so every line and item is seen whatever the writer
  -- may read; only the item's id leaves this function.
  select l.item_id
    into v_item
    from public.order_request_lines l
    join public.inventory_items i on i.id = l.item_id
   where l.order_request_id = new.id
     and i.is_rental
   order by l.created_at, l.id
   limit 1;
  if found then
    raise exception 'An order with a rental item cannot be approved.'
      using errcode = 'P0001',
            hint    = 'order_line_rental',
            detail  = format('{"item_id":"%s"}', v_item);
  end if;
  return new;
end;
$function$;

create or replace function public.tg_stock_reservations_order_hold_rental()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  -- A hold that belongs to an order is never for a rental item. Read as the
  -- owner (definer); only the item's id leaves this function.
  if exists (select 1 from public.inventory_items i
              where i.id = new.item_id and i.is_rental) then
    raise exception 'A rental item cannot be held for an order.'
      using errcode = 'P0001',
            hint    = 'order_hold_rental',
            detail  = format('{"item_id":"%s"}', new.item_id);
  end if;
  return new;
end;
$function$;

revoke all on function public.tg_order_requests_rental_line_refusal() from public, anon, authenticated, service_role;
revoke all on function public.tg_stock_reservations_order_hold_rental() from public, anon, authenticated, service_role;

comment on function public.tg_order_requests_rental_line_refusal() is
  'BEFORE UPDATE OF status on order_requests, last of the status guards (trg_..._zzz_): an order that has a line whose item is a rental item does not move into approved or pick_slip_generated from another status, for any role. P0001, hint order_line_rental, message "An order with a rental item cannot be approved.", detail {"item_id":"<uuid>"} (the first such line, oldest first). SECURITY DEFINER so it reads every line and item whatever the writer may read; it writes nothing but that id into a message. No EXECUTE.';
comment on function public.tg_stock_reservations_order_hold_rental() is
  'BEFORE INSERT on stock_reservations, WHEN order_request_id is not null: a hold that belongs to an order is never for a rental item, for any role. P0001, hint order_hold_rental, message "A rental item cannot be held for an order.", detail {"item_id":"<uuid>"}. Rentals'' own holds (rental_id set, no order) are not touched. SECURITY DEFINER; no EXECUTE.';

-- ═══ 3. The lock prelude (see LOCKS AND BUILD TIME above) ═══════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
do $lock_rental$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_requests, public.stock_reservations in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_rental$;

-- ═══ 4. The two triggers (the prelude's locks are held) ═════════════════════
create or replace trigger trg_order_requests_zzz_rental_line_refusal
  before update of status on public.order_requests
  for each row
  when (new.status in ('approved', 'pick_slip_generated') and new.status is distinct from old.status)
  execute function public.tg_order_requests_rental_line_refusal();

create or replace trigger trg_stock_reservations_order_hold_rental
  before insert on public.stock_reservations
  for each row
  when (new.order_request_id is not null)
  execute function public.tg_stock_reservations_order_hold_rental();

-- ═══ 5. Post-check ══════════════════════════════════════════════════════════
do $post_rental$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  for r in
    select v.sig, v.want_src, p.oid as poid, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           pg_get_userbyid(p.proowner) as got_owner,
           coalesce(array_to_string(p.proconfig, ','), '-') as got_cfg,
           coalesce((select string_agg(a.x::text, ',' order by a.x::text) from unnest(p.proacl) a(x)), '-') as got_acl,
           (select coalesce(string_agg(x.rolname, ',' order by x.rolname), '')
              from pg_roles x
             where x.rolname in ('anon', 'authenticated', 'service_role')
               and (p.proacl is null
                    or exists (select 1 from unnest(p.proacl) a(e)
                                where a.e::text like x.rolname || '=X/%' or a.e::text like '=X/%'))) as got_exec
      from (values
        ('public.tg_order_requests_rental_line_refusal()',  '8c228d65465cbd18a816a43878eb29cf'),
        ('public.tg_stock_reservations_order_hold_rental()', '5c8e578e1a4f0c90b4bf3047ecb979e3')
      ) v(sig, want_src)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or not r.got_secdef or r.got_owner <> 'postgres'
          or r.got_cfg <> 'search_path=public, pg_temp' or r.got_exec <> '' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || format(' %s is not as intended (md5 %s, definer %s, owner %s, config %s, rights %s, acl %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_owner, r.got_cfg, r.got_exec, r.got_acl);
    end if;
  end loop;

  -- The triggers: present, enabled, exactly the intended definitions.
  for r in
    select v.tg, v.want, t.oid as toid, t.tgenabled::text as en, t.tgtype,
           regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION ') as def
      from (values
        ('trg_order_requests_zzz_rental_line_refusal', 'CREATE TRIGGER trg_order_requests_zzz_rental_line_refusal BEFORE UPDATE OF status ON public.order_requests FOR EACH ROW WHEN (((new.status = ANY (ARRAY[''approved''::text, ''pick_slip_generated''::text])) AND (new.status IS DISTINCT FROM old.status))) EXECUTE FUNCTION tg_order_requests_rental_line_refusal()'),
        ('trg_stock_reservations_order_hold_rental',   'CREATE TRIGGER trg_stock_reservations_order_hold_rental BEFORE INSERT ON public.stock_reservations FOR EACH ROW WHEN ((new.order_request_id IS NOT NULL)) EXECUTE FUNCTION tg_stock_reservations_order_hold_rental()')
      ) v(tg, want)
      left join pg_trigger t on t.tgname = v.tg and not t.tgisinternal
  loop
    if r.toid is null then
      v_bad := v_bad || format(' trigger %s missing;', r.tg);
    elsif r.en <> 'O' or r.def is distinct from r.want then
      v_bad := v_bad || format(' trigger %s is not as intended;', r.tg);
    end if;
  end loop;

  -- Firing order on order_requests: the new trigger is the last BEFORE
  -- UPDATE OF status trigger whose name is in the pinned sequence.
  select string_agg(t.tgname, ',' order by t.tgname collate "C") into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
     and (t.tgtype & 2) = 2 and (t.tgtype & 16) = 16;
  if v_found is distinct from 'order_requests_set_updated_at,trg_order_requests_requester_deleted,trg_order_requests_signature_image_capture,trg_order_requests_validate_transition,trg_order_requests_workflow_guard,trg_order_requests_zz_replacement_header,trg_order_requests_zz_replacement_status,trg_order_requests_zzz_rental_line_refusal,trg_zz_order_requests_replacement_link_upd' then
    v_bad := v_bad || format(' the BEFORE UPDATE triggers of order_requests are not in the pinned order (%s);', v_found);
  end if;

  -- The census with the new names in.
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C"))
    into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal;
  if v_found is distinct from 'd0420176934c3f53aea6a5cfe09e9e22' then
    v_bad := v_bad || ' the triggers of order_requests are not the intended set;';
  end if;
  select string_agg(t.tgname, ',' order by t.tgname collate "C") into v_found
    from pg_trigger t
   where t.tgrelid = 'public.stock_reservations'::regclass and not t.tgisinternal;
  if v_found is distinct from 'trg_stock_reservations_order_hold_rental' then
    v_bad := v_bad || format(' the triggers of stock_reservations are not the intended set (%s);', v_found);
  end if;

  -- This transaction wrote no row to either table.
  if (select coalesce(sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del), 0)::text
        from pg_stat_xact_user_tables s
       where s.relid in ('public.order_requests'::regclass, 'public.stock_reservations'::regclass))
     is distinct from current_setting('rental.writes_at_preflight', true) then
    v_bad := v_bad || ' this transaction wrote a row to order_requests or stock_reservations;';
  end if;

  if v_bad <> '' then
    raise exception 'order rental post-check refused:%', v_bad using errcode = '55000', hint = 'order_rental_postcheck';
  end if;
end
$post_rental$;

reset lock_timeout;
