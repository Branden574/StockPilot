-- 0635_orders_are_created_through_the_placing_function.sql
--
-- THE RULES
--   1. An order header inserted by a signed-in or signed-out data API role
--      (authenticated, anon) exists only if the insert came through the
--      placing function (place_order_request). A BEFORE INSERT trigger on
--      public.order_requests refuses any other such insert (P0001, hint
--      order_entry). The service role, the table owner and the definer
--      functions that run as the owner pass, as in the table's other guards.
--   2. Order lines inserted by those roles exist only if the insert came
--      through the placing function (a new order's lines) or the add-lines
--      function (add_order_request_lines). A BEFORE INSERT trigger on
--      public.order_request_lines refuses any other such insert (P0001, hint
--      order_lines_entry); the same roles pass as above.
--   3. The placing function raises one transaction-bound flag around its one
--      create call and clears it after: stockpilot.order_create, holding the
--      transaction's own id (pg_current_xact_id()). A value left by an
--      earlier transaction, or in a pooled session, never opens a gate. The
--      add-lines function already raises stockpilot.add_lines the same way;
--      the lines gate accepts either flag.
--   4. The public link's eligible-item list (public_link_eligible_items)
--      never contains a rental item or a kit.
--
-- ── WHY ───────────────────────────────────────────────────────────────────
-- The placing function is where an order's bounding checks are made (the
-- Orders module, the order-request permission, warehouse access, needed-by,
-- the site, orderable items, the submission record under its key). The table
-- rules are narrower than those checks, so the rule "an order is created only
-- through the placing function" holds only when the database asks for it. A
-- rental item belongs to Rentals, and a kit is not an order line: the public
-- link lists neither.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
--   * Two new trigger functions, tg_order_requests_entry_gate() and
--     tg_order_request_lines_entry_gate() (SECURITY INVOKER: they read only
--     current_user and a transaction flag; EXECUTE for nobody).
--   * Two new triggers: trg_aa_order_requests_entry_gate (BEFORE INSERT, FOR
--     EACH ROW) and trg_aa_order_request_lines_entry_gate (the same).
--   * place_order_request restated: the current body (0413) with exactly two
--     added statements, each on one line ending in "-- order_create flag":
--     raise the flag before the create call, clear it after the call's
--     handler block. Every other line is the current body, byte for byte
--     (the post-check strips the two tagged lines and compares the md5).
--     Language, invoker rights, search_path, lock_timeout and EXECUTE
--     (authenticated only) are unchanged. Its comment gains one sentence.
--   * public_link_eligible_items restated: the current body (0413) with one
--     comment line and two predicates, "and not coalesce(i.is_rental, false)
--     and not coalesce(i.is_bundle, false)". Language sql, STABLE, SECURITY
--     DEFINER, search_path public and EXECUTE (service_role only) unchanged.
--   * create_order_request is NOT touched (same body, same EXECUTE for
--     authenticated and service_role): it runs as the caller and so passes
--     the gates only when the placing function called it.
--   No table, column, index, policy, grant on a table, or row changes.
--   Nothing is written to any row: tier A.
--
-- ── WHERE THE TWO TRIGGERS FIRE, AND WHY THAT ORDER IS RIGHT ──────────────
-- BEFORE row triggers of one event fire in name order. The prefix "trg_aa_"
-- (the precedent is trg_aa_maintenance_requests_guard) sorts before every
-- neighbour, so each gate fires FIRST:
--   order_requests BEFORE INSERT:
--     1 trg_aa_order_requests_entry_gate            (new)
--     2 trg_assign_order_request_number             (takes the organization's
--                                                    order-number lock)
--     3 trg_zz_order_requests_insert_guard
--     4 trg_zz_order_requests_replacement_link_ins
--   order_request_lines BEFORE INSERT:
--     1 trg_aa_order_request_lines_entry_gate       (new)
--     2 trg_zz_order_request_lines_guard
--     3 trg_zz_order_request_lines_replacement_guard
--     4 trg_zz_order_request_lines_zz_order_visibility
-- First is right for three reasons: a refused insert answers with the entry
-- rule's own hint whatever else is wrong with the row; it costs no lookup
-- (the guards after it read items, orders and memberships); and it never
-- takes the order-number lock (trigger 2) for an insert it will refuse.
--
-- ── LOCKS AND BUILD TIME ──────────────────────────────────────────────────
-- The functions come first and lock no table (the SQL function is created
-- with body validation off, so it does not open the five tables it reads; the
-- post-check calls it instead, after the triggers). Each CREATE TRIGGER takes SHARE ROW EXCLUSIVE
-- on its table (writers wait, readers do not) until the file commits. Both
-- are taken in one NOWAIT prelude (up to 40 tries, 50 to 150 ms apart, each
-- try in its own subtransaction holding nothing between tries; then 55P03
-- and nothing is applied), before the two CREATE OR REPLACE TRIGGER
-- statements. No rows are scanned or rewritten: the build is the catalog
-- writes, a few milliseconds. lock_timeout 900ms bounds any other wait.
-- A placing call that began before this file commits runs the earlier body,
-- which raises no flag. If it reaches its insert after the commit, the header
-- gate refuses it (P0001, hint order_entry), the whole call is undone, nothing
-- is recorded under its key, and the same key sent again places the order.
-- The window is the length of one placing call around the commit, so the file
-- is released at a quiet time.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint order_entry_preflight, nothing applied): every
--      function this file restates or relies on is the pinned body (md5,
--      security mode, owner, config, who may execute; the two restated ones
--      may already be the new text); the functions that write the two tables
--      are exactly the four known ones; the functions that raise the two flags
--      are the known ones; the trigger census of both tables (new names left
--      out) is the pinned one; what an API role may insert is the pinned
--      column list and none for anon; no object of a new name exists unless
--      identical. A second block (before the locks, in a subtransaction it
--      undoes) pins the text of the two insert rules.
--   2. The functions (the two gates, place_order_request,
--      public_link_eligible_items), their comments and grants. They come
--      first because they take no table lock (the SQL function is created
--      with check_function_bodies off, then the setting is reset).
--   3. The NOWAIT lock prelude.
--   4. The two triggers (CREATE OR REPLACE TRIGGER, never DROP: neither is
--      ever absent once created).
--   5. Post-check (55000, hint order_entry_postcheck): the intended state
--      (bodies, rights, trigger order and definitions), and that the
--      restated eligible-set function runs. No fixture is created and no
--      row is written.
--   6. reset lock_timeout.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: the preflight accepts the new bodies and the existing identical
-- gates; the functions are replaced with the same text; the triggers are
-- replaced with the same definitions; the post-check passes. Nothing changes.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0634 in number order. The web and the phone place orders through
-- place_order_request and add lines through add_order_request_lines only;
-- the portal and the public link write as the service role. See the build
-- report for the caller inventory.

set lock_timeout = '900ms';

-- ═══ 1. Preflight ═══════════════════════════════════════════════════════════
do $pre_entry_a$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  -- Bodies this file restates (old or new text) or relies on (unchanged).
  for r in
    select v.sig, v.src_old, v.src_new, v.want_secdef, v.want_exec, v.want_cfg,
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
        ('public.place_order_request(jsonb,text)',                         'a4cf1de70cf0bf8000fb0dff585a7a98', '0408f8da474eabf7a0467655299ef5dc', false, 'authenticated',              'search_path=public, pg_temp,lock_timeout=5s'),
        ('public.public_link_eligible_items(uuid,uuid)',                   'ffa049d53bef7551b3e1e106201d1a30',  '12442210830f11d6ed2bfe18a726950e',  true,  'service_role',               'search_path=public'),
        ('public.create_order_request(jsonb,jsonb)',                       '4d65cef6c569a8c2c699fd9d5c8b77d5', '4d65cef6c569a8c2c699fd9d5c8b77d5', false, 'authenticated,service_role', 'search_path=public'),
        ('public.add_order_request_lines(uuid,jsonb)',                     '5f5583a1df0a8daa02820182dfc09804', '5f5583a1df0a8daa02820182dfc09804', false, 'authenticated',              'search_path=public, pg_temp,lock_timeout=5s'),
        ('public._order_request_line_top_up(uuid,uuid,integer)',           'fa10bf59b5fbab63e37daa3f74ed807c', 'fa10bf59b5fbab63e37daa3f74ed807c', true,  'authenticated',              'search_path=public, pg_temp'),
        ('public.insert_order_request_with_lines(jsonb,jsonb,text)',       '6a67e5aa70357509f41bd2ef946387e8', '6a67e5aa70357509f41bd2ef946387e8', false, 'service_role',               'search_path=public, pg_temp'),
        ('public.place_portal_order_request(jsonb,jsonb,text)',            'b683267a9bb62df5816b730b9b2653b2', 'b683267a9bb62df5816b730b9b2653b2', false, 'service_role',               'search_path=public, pg_temp,lock_timeout=5s'),
        ('public._return_replacement_issue(uuid,jsonb,integer,jsonb)',     '51ade3e8e81354580ce0be9d944f79e2', '51ade3e8e81354580ce0be9d944f79e2', true,  '',                           'search_path=public, pg_temp,lock_timeout=5s'),
        ('public.tg_order_requests_insert_guard()',                        'caf69f8a23d03b9bfa6ea87a9cf94077', 'caf69f8a23d03b9bfa6ea87a9cf94077', false, 'service_role',               'search_path=public'),
        ('public.tg_order_request_lines_guard()',                          'd899924c0f8fc1dfae4e8be7bd4c5cad', 'd899924c0f8fc1dfae4e8be7bd4c5cad', false, 'service_role',               'search_path=public'),
        ('public.tg_order_request_lines_replacement_guard()',              'cb62201f9028436e5e54fe43252fa82f', 'cb62201f9028436e5e54fe43252fa82f', false, '',                           'search_path=public, pg_temp'),
        ('public.tg_order_request_lines_order_visibility()',              'c64df61800179f5dfd590cbea94d354a', 'c64df61800179f5dfd590cbea94d354a', true,  '',                           'search_path=public, pg_temp'),
        ('public.assign_order_request_number()',                           '03097df3cded3d0ea42676855abc6a25', '03097df3cded3d0ea42676855abc6a25', true,  'service_role',               'search_path=public')
      ) v(sig, src_old, src_new, want_secdef, want_exec, want_cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src not in (r.src_old, r.src_new) or r.got_secdef <> r.want_secdef
          or r.got_owner <> 'postgres' or r.got_cfg <> r.want_cfg or r.got_exec <> r.want_exec then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s, rights %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_owner, r.got_cfg, r.got_exec);
    end if;
  end loop;

  -- The functions whose text inserts into either table: exactly the four
  -- known writers. A new one would be judged by the gates and must be read
  -- first.
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
    into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?(order_requests|order_request_lines)\y';
  if v_found is distinct from
     'public._return_replacement_issue, public.add_order_request_lines, public.create_order_request, public.insert_order_request_with_lines' then
    v_bad := v_bad || format(' the functions that insert order rows are not the known four (%s);', coalesce(v_found, 'none'));
  end if;

  -- The flags: only the add-lines function raises add_lines; only the
  -- placing function raises order_create (not yet, or already restated).
  select string_agg(p.proname, ', ' order by p.proname collate "C") into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc like '%set\_config(''stockpilot.add\_lines''%';
  if v_found is distinct from 'add_order_request_lines' then
    v_bad := v_bad || format(' the functions that raise stockpilot.add_lines are not the known one (%s);', coalesce(v_found, 'none'));
  end if;
  select string_agg(p.proname, ', ' order by p.proname collate "C") into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc like '%set\_config(''stockpilot.order\_create''%';
  if v_found is not null and v_found <> 'place_order_request' then
    v_bad := v_bad || format(' the functions that raise stockpilot.order_create are not the known one (%s);', v_found);
  end if;

  -- The trigger census of both tables, the two new names left out.
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C"))
    into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_aa_order_requests_entry_gate';
  if v_found is distinct from '4737b59c28806a3a1a845267a87f9444' then
    v_bad := v_bad || ' the triggers of order_requests drifted;';
  end if;
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C"))
    into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_request_lines'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_aa_order_request_lines_entry_gate';
  if v_found is distinct from '37fa047a40b2d723671f40c4c1090513' then
    v_bad := v_bad || ' the triggers of order_request_lines drifted;';
  end if;

  -- What an API role may insert: the pinned column lists, nothing for anon.
  select md5(string_agg(a.attname, ',' order by a.attname)) into v_found
    from pg_attribute a
   where a.attrelid = 'public.order_requests'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert');
  if v_found is distinct from '8c993f4f0fb7514a013c6c0fe40c11ec' then
    v_bad := v_bad || ' the columns of order_requests that authenticated may insert drifted;';
  end if;
  select md5(string_agg(a.attname, ',' order by a.attname)) into v_found
    from pg_attribute a
   where a.attrelid = 'public.order_request_lines'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert');
  if v_found is distinct from '05d93532fe4de2ed5efaf78f41cfe7e0' then
    v_bad := v_bad || ' the columns of order_request_lines that authenticated may insert drifted;';
  end if;
  if has_table_privilege('anon', 'public.order_requests', 'insert')
     or has_table_privilege('anon', 'public.order_request_lines', 'insert')
     or exists (select 1 from pg_attribute a
                 where a.attrelid in ('public.order_requests'::regclass, 'public.order_request_lines'::regclass)
                   and a.attnum > 0 and not a.attisdropped
                   and has_column_privilege('anon', a.attrelid, a.attnum, 'insert')) then
    v_bad := v_bad || ' anon holds INSERT on an order table;';
  end if;
  if not has_table_privilege('service_role', 'public.order_requests', 'insert')
     or not has_table_privilege('service_role', 'public.order_request_lines', 'insert') then
    v_bad := v_bad || ' service_role lacks INSERT on an order table;';
  end if;

  -- The new names: free, or exactly what this file creates.
  for r in
    select v.sig, v.want_src, p.oid as poid, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           pg_get_userbyid(p.proowner) as got_owner
      from (values
        ('public.tg_order_requests_entry_gate()',      'fdb87b1a884f79a0579905cc34b8c57d'),
        ('public.tg_order_request_lines_entry_gate()', '4d1f0a3e36ac4ba70bcb04e5b6a49a7c')
      ) v(sig, want_src)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is not null
       and (r.got_src <> r.want_src or r.got_secdef or r.got_owner <> 'postgres') then
      v_bad := v_bad || format(' %s exists but differs;', r.sig);
    end if;
  end loop;
  for r in
    select regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION ') as def, t.tgname, t.tgenabled::text as en,
           case t.tgname
             when 'trg_aa_order_requests_entry_gate' then
               'CREATE TRIGGER trg_aa_order_requests_entry_gate BEFORE INSERT ON public.order_requests FOR EACH ROW EXECUTE FUNCTION tg_order_requests_entry_gate()'
             else
               'CREATE TRIGGER trg_aa_order_request_lines_entry_gate BEFORE INSERT ON public.order_request_lines FOR EACH ROW EXECUTE FUNCTION tg_order_request_lines_entry_gate()'
           end as want
      from pg_trigger t
     where t.tgname in ('trg_aa_order_requests_entry_gate', 'trg_aa_order_request_lines_entry_gate') and not t.tgisinternal
  loop
    if r.en <> 'O' or r.def is distinct from r.want then
      v_bad := v_bad || format(' trigger %s exists but differs;', r.tgname);
    end if;
  end loop;
  if exists (select 1 from pg_trigger t
              where t.tgname in ('trg_aa_order_requests_entry_gate', 'trg_aa_order_request_lines_entry_gate')
                and t.tgrelid not in ('public.order_requests'::regclass, 'public.order_request_lines'::regclass)) then
    v_bad := v_bad || ' a trigger of a new name exists on another table;';
  end if;

  -- The writes this transaction has made to the two tables so far, for the
  -- post-check (the file itself writes no row).
  perform set_config('entry.writes_at_preflight',
                     (select coalesce(sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del), 0)::text
                        from pg_stat_xact_user_tables s
                       where s.relid in ('public.order_requests'::regclass, 'public.order_request_lines'::regclass)),
                     true);

  if v_bad <> '' then
    raise exception 'order entry preflight refused:%', v_bad using errcode = '55000', hint = 'order_entry_preflight';
  end if;
end
$pre_entry_a$;

-- The text of the two insert rules, as the catalog deparses them. Deparsing a
-- rule expression opens every table it names, so this runs in a subtransaction
-- that is always undone (it releases what it opened); the search path is fixed
-- for the deparse and restored by the undo.
do $pre_entry_b$
declare
  v_bad   text := '';
  v_found text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(w.tbl, ', ' order by w.tbl) into v_found
      from (values
        ('order_requests',      'de3ed539b4472100cc42a6c40f271fa5'),
        ('order_request_lines', '97dbb3db04cc882488fe0a09a822559d')
      ) as w(tbl, want)
     where w.want is distinct from (
             select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               from pg_policy pol
              where pol.polrelid = to_regclass('public.' || w.tbl)
                and pol.polname = w.tbl || '_insert');
    raise exception using errcode = 'XXE35', message = 'undo';
  exception when sqlstate 'XXE35' then
    null;
  end;
  if v_found is not null then
    v_bad := v_bad || format(' the insert rule drifted on: %s;', v_found);
  end if;
  if v_bad <> '' then
    raise exception 'order entry preflight refused:%', v_bad using errcode = '55000', hint = 'order_entry_preflight';
  end if;
end
$pre_entry_b$;

-- ═══ 2. The functions ═══════════════════════════════════════════════════════
create or replace function public.tg_order_requests_entry_gate()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
begin
  -- The API roles only: the service role, the owner and the definer functions
  -- (which run as the owner) pass, as in the table's other guards.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- The placing function raises this flag around its one create call; the
  -- value is the transaction's own id, so a value left by an earlier
  -- transaction (or in a pooled session) never opens the gate.
  if coalesce(current_setting('stockpilot.order_create', true), '') = pg_current_xact_id()::text then
    return new;
  end if;
  raise exception 'An order is created only through the placing function.'
    using errcode = 'P0001', hint = 'order_entry';
end;
$function$;

create or replace function public.tg_order_request_lines_entry_gate()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- Either the placing function (a new order's lines) or the add-lines
  -- function (more lines on an existing order) raised its flag in this
  -- transaction.
  if coalesce(current_setting('stockpilot.order_create', true), '') = pg_current_xact_id()::text
     or coalesce(current_setting('stockpilot.add_lines', true), '') = pg_current_xact_id()::text then
    return new;
  end if;
  raise exception 'Order lines are created only through the placing function or the add-lines function.'
    using errcode = 'P0001', hint = 'order_lines_entry';
end;
$function$;

revoke all on function public.tg_order_requests_entry_gate() from public, anon, authenticated, service_role;
revoke all on function public.tg_order_request_lines_entry_gate() from public, anon, authenticated, service_role;

comment on function public.tg_order_requests_entry_gate() is
  'BEFORE INSERT on order_requests, firing first (trg_aa_): an order header inserted by an API role (authenticated, anon) is accepted only while stockpilot.order_create holds this transaction''s id, which only place_order_request raises, around its create call. Otherwise P0001, hint order_entry. The service role, the owner and the definer functions (which run as the owner) pass. SECURITY INVOKER (current_user is the writer), no EXECUTE.';
comment on function public.tg_order_request_lines_entry_gate() is
  'BEFORE INSERT on order_request_lines, firing first (trg_aa_): an order line inserted by an API role (authenticated, anon) is accepted only while stockpilot.order_create (the placing function) or stockpilot.add_lines (the add-lines function) holds this transaction''s id. Otherwise P0001, hint order_lines_entry. The service role, the owner and the definer functions pass. SECURITY INVOKER (current_user is the writer), no EXECUTE.';

-- The placing function: the current body plus the two tagged lines. CREATE OR
-- REPLACE keeps its owner, its ACL (EXECUTE for authenticated only), and its
-- settings, which are restated here unchanged.
CREATE OR REPLACE FUNCTION public.place_order_request(p_request jsonb, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
declare
  -- Exactly the characters JavaScript's String.prototype.trim removes, so a
  -- trimmed value and a cap mean the same thing in core and here.
  c_ws    constant text := E'\u0009\u000A\u000B\u000C\u000D                  　﻿';
  c_uuid  constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  -- zod 3's .email() pattern (core place-order.ts EMAIL_RE), read with ~*.
  c_email constant text := '^(?!\.)(?!.*\.\.)([A-Z0-9_''+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$';
  -- An instant with an explicit zone; a zone-less text would be read in the
  -- session's zone, and words like 'tomorrow' are valid timestamptz input.
  c_iso   constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$';
  v_uid       uuid := auth.uid();
  v_org       uuid;
  v_key       uuid;
  v_key_text  text := nullif(btrim(coalesce(p_key, '')), '');
  v_surface   text;
  v_wh        uuid;
  v_method    text;
  v_site      uuid;
  v_lines_in  jsonb;
  v_lines     jsonb;
  v_item_ids  uuid[];
  v_total     numeric;
  v_max_sum   numeric;
  v_notes     text;
  v_name      text;
  v_email     text;
  v_on_behalf boolean;
  v_needed    timestamptz;
  v_hash      text;
  v_prev      public.order_submissions%rowtype;
  v_order     jsonb;
  v_refusal   jsonb;
  v_bad       jsonb;
  v_site_st   text;
  v_row       public.order_requests%rowtype;
  v_msg       text;
  v_flag      text;
begin
  -- ── 1. Identity ──────────────────────────────────────────────────────────
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;
  -- Compared as text, so a malformed placer is a mismatch, never a cast error.
  if lower(coalesce(p_request->>'placer_user_id', '')) is distinct from v_uid::text then
    raise exception 'placer_mismatch' using errcode = '42501', hint = 'placer_mismatch';
  end if;
  if coalesce(p_request->>'organization_id', '') !~ c_uuid then
    raise exception 'not_member' using errcode = '42501', hint = 'not_member';
  end if;
  v_org := (p_request->>'organization_id')::uuid;
  if not public.is_org_member(v_org) then
    raise exception 'not_member' using errcode = '42501', hint = 'not_member';
  end if;

  -- ── 2. Key ───────────────────────────────────────────────────────────────
  if v_key_text is null then
    raise exception 'idempotency_key_required' using errcode = '22023', hint = 'idempotency_key_required';
  end if;
  if v_key_text !~ c_uuid then
    raise exception 'idempotency_key_invalid' using errcode = '22023', hint = 'idempotency_key_invalid';
  end if;
  v_key := v_key_text::uuid;

  -- ── 3. Shape (pure; each cast behind its type test, CASE not OR) ─────────
  if jsonb_typeof(p_request->'warehouse_id') is distinct from 'string'
     or (p_request->>'warehouse_id') !~ c_uuid then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'warehouse';
  end if;
  v_wh := (p_request->>'warehouse_id')::uuid;

  v_method := case when jsonb_typeof(p_request->'fulfillment_type') = 'string'
                   then p_request->>'fulfillment_type' end;
  if v_method is null or v_method not in ('pickup', 'delivery') then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'fulfillment_type';
  end if;

  if v_method = 'delivery' then
    if p_request->'delivery_charter_id' is null or jsonb_typeof(p_request->'delivery_charter_id') = 'null' then
      raise exception 'delivery_needs_site' using errcode = '22023', hint = 'delivery_needs_site';
    end if;
    if jsonb_typeof(p_request->'delivery_charter_id') <> 'string'
       or (p_request->>'delivery_charter_id') !~ c_uuid then
      raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'site';
    end if;
    v_site := (p_request->>'delivery_charter_id')::uuid;
  else
    -- A pickup has no site: whatever was sent is dropped.
    v_site := null;
  end if;

  v_lines_in := p_request->'lines';
  if v_lines_in is null or jsonb_typeof(v_lines_in) <> 'array'
     or jsonb_array_length(v_lines_in) < 1 or jsonb_array_length(v_lines_in) > 100 then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'lines';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_lines_in) as e(l)
     where case
             when jsonb_typeof(l) <> 'object' then true
             when jsonb_typeof(l->'item_id') is distinct from 'string' then true
             else (l->>'item_id') !~ c_uuid
           end
  ) then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'lines';
  end if;
  -- Each line whole and at least 1 BEFORE lines of one item are summed.
  if exists (
    select 1 from jsonb_array_elements(v_lines_in) as e(l)
     where case
             when jsonb_typeof(l->'quantity') is distinct from 'number' then true
             else (l->>'quantity')::numeric < 1
                  or (l->>'quantity')::numeric <> trunc((l->>'quantity')::numeric)
           end
  ) then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'quantity';
  end if;
  -- Per item first, then the total (numeric throughout: no integer overflow).
  select max(s.q), sum(s.q) into v_max_sum, v_total
    from (select (l->>'item_id')::uuid as item, sum((l->>'quantity')::numeric) as q
            from jsonb_array_elements(v_lines_in) as e(l) group by 1) s;
  if v_max_sum > 10000 then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'quantity';
  end if;
  if v_total > 10000 then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'total';
  end if;
  -- One line per item, summed, in item order.
  select jsonb_agg(jsonb_build_object('item_id', s.item, 'quantity', s.q) order by s.item),
         array_agg(s.item order by s.item)
    into v_lines, v_item_ids
    from (select (l->>'item_id')::uuid as item, sum((l->>'quantity')::numeric)::integer as q
            from jsonb_array_elements(v_lines_in) as e(l) group by 1) s;

  if p_request->'notes' is not null and jsonb_typeof(p_request->'notes') not in ('string', 'null') then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'notes';
  end if;
  v_notes := nullif(btrim(coalesce(p_request->>'notes', ''), c_ws), '');
  if length(v_notes) > 2000 then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'notes';
  end if;

  -- On behalf: a name and an email, both or neither.
  if coalesce(jsonb_typeof(p_request->'on_behalf_name'), 'null') = 'null'
     and coalesce(jsonb_typeof(p_request->'on_behalf_email'), 'null') = 'null' then
    v_on_behalf := false;
  else
    if jsonb_typeof(p_request->'on_behalf_name') is distinct from 'string'
       or jsonb_typeof(p_request->'on_behalf_email') is distinct from 'string' then
      raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'on_behalf';
    end if;
    v_name := btrim(p_request->>'on_behalf_name', c_ws);
    v_email := btrim(p_request->>'on_behalf_email', c_ws);
    if length(v_name) < 1 or length(v_name) > 120
       or length(v_email) > 254 or v_email !~* c_email then
      raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'on_behalf';
    end if;
    v_on_behalf := true;
  end if;

  if coalesce(jsonb_typeof(p_request->'needed_by'), 'null') = 'null' then
    v_needed := null;
  elsif jsonb_typeof(p_request->'needed_by') = 'string'
        and (p_request->>'needed_by') ~ c_iso
        and pg_input_is_valid(p_request->>'needed_by', 'timestamptz') then
    v_needed := (p_request->>'needed_by')::timestamptz;
  else
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'needed_by';
  end if;

  v_surface := case when jsonb_typeof(p_request->'surface') = 'string' then p_request->>'surface' end;
  if v_surface is null or v_surface not in ('web', 'app') then
    raise exception 'order_invalid' using errcode = '22023', hint = 'order_invalid', detail = 'surface';
  end if;

  -- ── 4. The request hash (jsonb's text form is canonical) ─────────────────
  v_hash := md5('order_request_create:v1|' || jsonb_build_object(
    'uid', v_uid,
    'org', v_org,
    'warehouse', v_wh,
    'method', v_method,
    'site', v_site,
    'name', v_name,
    'email', lower(v_email),
    'notes', v_notes,
    'needed_by', to_char(v_needed at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'lines', (select jsonb_agg(jsonb_build_array(l->>'item_id', (l->>'quantity')::integer) order by l->>'item_id')
                from jsonb_array_elements(v_lines) as e(l))
  )::text);

  -- ── 5. The key's lock, held to commit ────────────────────────────────────
  perform pg_advisory_xact_lock(
    hashtextextended('order_submission:' || v_org::text || ':' || v_uid::text || ':' || v_key::text, 0));

  -- ── 6. Lookup (a new statement: it sees what an earlier holder committed) ─
  select s.* into v_prev
    from public.order_submissions s
   where s.organization_id = v_org and s.user_id = v_uid and s.key = v_key;
  if found then
    if v_prev.outcome = 'withdrawn' then
      return jsonb_build_object('outcome', 'withdrawn');
    end if;
    if v_prev.request_hash is distinct from v_hash then
      if v_prev.outcome = 'placed' then
        v_order := public._order_submission_summary(v_prev.order_request_id);
        raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict',
          detail = jsonb_build_object('orderId', v_prev.order_request_id,
                                      'orderNumber', v_order->'order_number')::text;
      end if;
      raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
    end if;
    if v_prev.outcome = 'refused' then
      return jsonb_build_object('outcome', 'refused', 'replay', true, 'refusal', v_prev.refusal);
    end if;
    v_order := public._order_submission_summary(v_prev.order_request_id);
    if v_order is null then
      raise exception 'place_order_request_internal: the placed order could not be read'
        using errcode = 'P0001', hint = 'place_order_request_internal';
    end if;
    return jsonb_build_object('outcome', 'placed', 'replay', true, 'order', v_order);
  end if;

  -- ── 7 and 8. Floors, then time and state (recorded under the key) ────────
  <<checks>>
  begin
    if not public.module_enabled(v_org, 'orders') then
      v_refusal := jsonb_build_object('reason', 'module_disabled', 'detail', null);
      exit checks;
    end if;
    if not public.has_permission(v_org, 'orders:request') then
      v_refusal := jsonb_build_object('reason', 'permission', 'detail', null);
      exit checks;
    end if;
    -- Under the caller's RLS (warehouses_select: a manager, or read access to
    -- this warehouse).
    perform 1 from public.warehouses w
     where w.id = v_wh and w.organization_id = v_org and w.status <> 'archived';
    if not found then
      v_refusal := jsonb_build_object('reason', 'warehouse_not_available', 'detail', null);
      exit checks;
    end if;
    if v_on_behalf and not public.has_permission(v_org, 'orders:approve') then
      v_refusal := jsonb_build_object('reason', 'on_behalf_not_permitted', 'detail', null);
      exit checks;
    end if;

    if v_needed is not null and v_needed <= now() then
      v_refusal := jsonb_build_object('reason', 'needed_by_past', 'detail', null);
      exit checks;
    end if;
    if v_needed is not null and v_needed > now() + interval '5 years' then
      v_refusal := jsonb_build_object('reason', 'needed_by_out_of_range', 'detail', null);
      exit checks;
    end if;
    if v_method = 'delivery' then
      select c.status into v_site_st
        from public.warehouse_charters wc
        join public.charters c on c.id = wc.charter_id
       where wc.warehouse_id = v_wh and wc.charter_id = v_site and wc.organization_id = v_org;
      if not found then
        v_refusal := jsonb_build_object('reason', 'site_not_available', 'detail', 'not_serviced');
        exit checks;
      end if;
      if v_site_st is distinct from 'active' then
        v_refusal := jsonb_build_object('reason', 'site_not_available', 'detail', 'inactive');
        exit checks;
      end if;
    end if;
    -- 0413: an item hidden from ordering is item_not_orderable with the
    -- reason hidden_from_orders; order_items_orderable's reasons (the right
    -- side of ||) keep priority, so an item the caller cannot read is still
    -- not_visible.
    v_bad := public._order_items_hidden_from_orders(v_item_ids) || public.order_items_orderable(v_wh, v_item_ids);
    if v_bad <> '{}'::jsonb then
      v_refusal := jsonb_build_object('reason', 'item_not_orderable', 'detail', v_bad);
      exit checks;
    end if;

    -- ── 9. Create, through the frozen function ─────────────────────────────
    perform set_config('stockpilot.order_create', pg_current_xact_id()::text, true); -- order_create flag
    begin
      v_row := public.create_order_request(
        jsonb_build_object(
          'organization_id', v_org,
          'warehouse_id', v_wh,
          'requester_user_id', case when v_on_behalf then null else v_uid end,
          'requester_name', case when v_on_behalf then v_name end,
          'requester_email', case when v_on_behalf then v_email end,
          'notes', v_notes,
          'needed_by', v_needed,
          'fulfillment_type', v_method,
          'requester_phone', null,
          'delivery_charter_id', v_site,
          'pickup_location_notes', null),
        v_lines);
    exception
      when sqlstate '42501' then
        get stacked diagnostics v_msg = message_text;
        if v_msg = 'That item cannot be ordered: it is deleted, a rental item, or not received yet.' then
          -- A new statement: names the item that changed since step 8.
          v_refusal := jsonb_build_object('reason', 'item_not_orderable',
                                          'detail', public.order_items_orderable(v_wh, v_item_ids));
        else
          raise;
        end if;
      when sqlstate 'P0001' then
        -- 0413: the order-visibility gate on order_request_lines (a hide that
        -- committed after step 8). A new statement: names what changed.
        get stacked diagnostics v_msg = pg_exception_hint;
        if v_msg = 'order_item_hidden' then
          v_refusal := jsonb_build_object('reason', 'item_not_orderable',
                                          'detail', public._order_items_hidden_from_orders(v_item_ids)
                                                    || public.order_items_orderable(v_wh, v_item_ids));
        else
          raise;
        end if;
      when sqlstate '23514' then
        get stacked diagnostics v_msg = message_text;
        if v_msg = 'A line needs a real quantity.' then
          v_refusal := jsonb_build_object('reason', 'invalid', 'detail', null);
        else
          raise;
        end if;
    end;
    perform set_config('stockpilot.order_create', '', true); -- order_create flag
  end checks;

  -- ── 10. Record the outcome (the flag raised inline, restored at once) ────
  v_flag := current_setting('stockpilot.order_submit', true);
  perform set_config('stockpilot.order_submit', pg_current_xact_id()::text, true);
  if v_refusal is not null then
    insert into public.order_submissions
      (organization_id, user_id, key, request_hash, outcome, order_request_id, refusal, surface)
    values (v_org, v_uid, v_key, v_hash, 'refused', null, v_refusal, v_surface);
  else
    insert into public.order_submissions
      (organization_id, user_id, key, request_hash, outcome, order_request_id, refusal, surface)
    values (v_org, v_uid, v_key, v_hash, 'placed', v_row.id, null, v_surface);
  end if;
  perform set_config('stockpilot.order_submit', coalesce(v_flag, ''), true);

  if v_refusal is not null then
    return jsonb_build_object('outcome', 'refused', 'replay', false, 'refusal', v_refusal);
  end if;
  return jsonb_build_object('outcome', 'placed', 'replay', false,
                            'order', public._order_submission_summary(v_row.id));
end;
$function$;

comment on function public.place_order_request(jsonb, text) is
  'The one create path for an internal order request (0391), from the web and the phone. SECURITY INVOKER: create_order_request and every policy and trigger apply as the caller. Steps: 1 identity (42501 unauthenticated, placer_mismatch, not_member; raised, nothing recorded); 2 the key (22023 idempotency_key_required, idempotency_key_invalid); 3 shape (22023 order_invalid with the field as detail, delivery_needs_site; raised, nothing recorded; the parity fixture holds it equal to core); 4 the request hash; 5 the key''s advisory lock (55P03 past lock_timeout 5s, retry with the same key); 6 lookup BEFORE anything that changes with time (placed or refused replay; withdrawn; P0001 idempotency_conflict for another body); 7 floors and 8 time and state, RECORDED under the key and returned: module_disabled, permission, warehouse_not_available, on_behalf_not_permitted (orders:approve), needed_by_past, needed_by_out_of_range, site_not_available, item_not_orderable; 9 create_order_request unchanged (a self-submit carries no requester name or email), catching only the line guard''s two sentences; 10 record placed. The flag stockpilot.order_submit is raised inline around the one insert and restored at once; no helper writes order_submissions. Never 40001/40P01. EXECUTE to authenticated only. Around step 9 it raises the flag stockpilot.order_create (this transaction''s id) and clears it after the call: an order header or order line inserted by an API role is accepted only while that flag, or for a line the add-lines flag, holds the transaction''s id (the two entry triggers).';

-- The public link's eligible set: the current body plus one comment line and
-- two predicates. ACL (service_role only) and settings kept. Created with body
-- validation off, because validating a SQL function opens the five tables it
-- reads (ACCESS SHARE, held to the commit, through the retries of the prelude
-- below); the post-check calls the function instead, after the triggers.
set check_function_bodies = off;
CREATE OR REPLACE FUNCTION public.public_link_eligible_items(p_link_id uuid, p_warehouse_id uuid)
 RETURNS TABLE(item_id uuid, max_qty integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select i.id as item_id,
         coalesce(e.max_qty_per_request, l.default_max_qty) as max_qty
  from public.public_request_links l
  join public.inventory_items i
    on i.organization_id = l.organization_id
  join public.warehouses w
    on w.id = i.warehouse_id
   and w.organization_id = l.organization_id
  left join public.categories c
    on c.id = i.category_id
  left join public.public_link_catalog_entries e
    on e.link_id = l.id
   and e.item_id = i.id
  where l.id = p_link_id
    and l.active
    and (l.expires_at is null or l.expires_at > now())
    and (l.available_from is null or l.available_from <= now())
    and (l.available_until is null or l.available_until >= now())
    and i.warehouse_id = p_warehouse_id
    and w.is_public_orderable
    and i.status = 'active'
    and i.deleted_at is null
    and i.public_visibility <> 'hidden'
    and not i.awaiting_first_receipt
    -- 0413: an item hidden from ordering is on no public link (page or submit).
    and i.order_catalog_visible
    -- A rental item or a kit is never offered on a public link.
    and not coalesce(i.is_rental, false)
    and not coalesce(i.is_bundle, false)
    and (   (i.item_type =  'book' and l.books_enabled)
         or (i.item_type <> 'book' and l.items_enabled) )
    and (
      e.item_id is not null
      or (
        l.include_public_pool
        and i.public_visibility = 'public'
        and (i.category_id is null or c.public_visibility = 'public')
      )
    )
$function$;
reset check_function_bodies;

-- ═══ 3. The lock prelude (see LOCKS AND BUILD TIME above) ═══════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
do $lock_entry$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_requests, public.order_request_lines in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_entry$;

-- ═══ 4. The two triggers (the prelude's locks are held) ════════════════════════════════════════════════════
create or replace trigger trg_aa_order_requests_entry_gate
  before insert on public.order_requests
  for each row execute function public.tg_order_requests_entry_gate();

create or replace trigger trg_aa_order_request_lines_entry_gate
  before insert on public.order_request_lines
  for each row execute function public.tg_order_request_lines_entry_gate();

-- ═══ 5. Post-check ══════════════════════════════════════════════════════════
-- The intended state. Refuse (55000, nothing applied) unless the file left it.
do $post_entry_a$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_exec, v.want_cfg, v.want_acl, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, pg_get_userbyid(p.proowner) as got_owner,
           coalesce(array_to_string(p.proconfig, ','), '-') as got_cfg,
           coalesce((select string_agg(a.x::text, ',' order by a.x::text) from unnest(p.proacl) a(x)), '-') as got_acl,
           (select coalesce(string_agg(x.rolname, ',' order by x.rolname), '')
              from pg_roles x
             where x.rolname in ('anon', 'authenticated', 'service_role')
               and (p.proacl is null
                    or exists (select 1 from unnest(p.proacl) a(e)
                                where a.e::text like x.rolname || '=X/%' or a.e::text like '=X/%'))) as got_exec
      from (values
        ('public.place_order_request(jsonb,text)',                  '0408f8da474eabf7a0467655299ef5dc', false, 'authenticated',              'search_path=public, pg_temp,lock_timeout=5s', 'authenticated=X/postgres,postgres=X/postgres'),
        ('public.public_link_eligible_items(uuid,uuid)',            '12442210830f11d6ed2bfe18a726950e',  true,  'service_role',               'search_path=public',                          'postgres=X/postgres,service_role=X/postgres'),
        ('public.create_order_request(jsonb,jsonb)',                '4d65cef6c569a8c2c699fd9d5c8b77d5', false, 'authenticated,service_role', 'search_path=public', 'authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres'),
        ('public.tg_order_requests_entry_gate()',                   'fdb87b1a884f79a0579905cc34b8c57d',   false, '', 'search_path=public, pg_temp', 'postgres=X/postgres'),
        ('public.tg_order_request_lines_entry_gate()',              '4d1f0a3e36ac4ba70bcb04e5b6a49a7c', false, '', 'search_path=public, pg_temp', 'postgres=X/postgres')
      ) v(sig, want_src, want_secdef, want_exec, want_cfg, want_acl)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_owner <> 'postgres'
          or r.got_cfg <> r.want_cfg or r.got_exec <> r.want_exec or r.got_acl <> r.want_acl then
      v_bad := v_bad || format(' %s is not as intended (md5 %s, definer %s, owner %s, config %s, rights %s, acl %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_owner, r.got_cfg, r.got_exec, r.got_acl);
    end if;
  end loop;

  -- The placing function is the old body and nothing else but the two tagged
  -- lines (stripped, the md5 is the old one).
  select md5(regexp_replace(p.prosrc, '[^\n]*-- order_create flag\n', '', 'g')) into v_found
    from pg_proc p where p.oid = to_regprocedure('public.place_order_request(jsonb,text)');
  if v_found is distinct from 'a4cf1de70cf0bf8000fb0dff585a7a98' then
    v_bad := v_bad || ' place_order_request is more than the old body plus the two tagged lines;';
  end if;
  if (select (length(p.prosrc) - length(replace(p.prosrc, '-- order_create flag', ''))) / length('-- order_create flag')
        from pg_proc p where p.oid = to_regprocedure('public.place_order_request(jsonb,text)')) is distinct from 2 then
    v_bad := v_bad || ' place_order_request does not carry exactly two tagged lines;';
  end if;

  -- The two eligible-set terms are in the text.
  if (select p.prosrc !~ 'and not coalesce\(i\.is_rental, false\)' or p.prosrc !~ 'and not coalesce\(i\.is_bundle, false\)'
        from pg_proc p where p.oid = to_regprocedure('public.public_link_eligible_items(uuid,uuid)')) then
    v_bad := v_bad || ' public_link_eligible_items lacks the rental or the kit term;';
  end if;

  -- The two triggers: exact definition, enabled, and first in their event's
  -- firing order (name order).
  select string_agg(t.tgname, ',' order by t.tgname collate "C") into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
     and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4;
  if coalesce(v_found, '') not like 'trg_aa_order_requests_entry_gate,%' then
    v_bad := v_bad || format(' the order header gate is not the first BEFORE INSERT trigger (%s);', v_found);
  end if;
  select string_agg(t.tgname, ',' order by t.tgname collate "C") into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_request_lines'::regclass and not t.tgisinternal
     and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4;
  if coalesce(v_found, '') not like 'trg_aa_order_request_lines_entry_gate,%' then
    v_bad := v_bad || format(' the order line gate is not the first BEFORE INSERT trigger (%s);', v_found);
  end if;
  select regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION ') into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and t.tgname = 'trg_aa_order_requests_entry_gate' and t.tgenabled = 'O';
  if v_found is distinct from 'CREATE TRIGGER trg_aa_order_requests_entry_gate BEFORE INSERT ON public.order_requests '
                              || 'FOR EACH ROW EXECUTE FUNCTION tg_order_requests_entry_gate()' then
    v_bad := v_bad || ' trg_aa_order_requests_entry_gate is not as intended;';
  end if;
  select regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION ') into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_request_lines'::regclass and t.tgname = 'trg_aa_order_request_lines_entry_gate' and t.tgenabled = 'O';
  if v_found is distinct from 'CREATE TRIGGER trg_aa_order_request_lines_entry_gate BEFORE INSERT ON public.order_request_lines '
                              || 'FOR EACH ROW EXECUTE FUNCTION tg_order_request_lines_entry_gate()' then
    v_bad := v_bad || ' trg_aa_order_request_lines_entry_gate is not as intended;';
  end if;

  -- Every other trigger of the two tables is as it was.
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C")) into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_aa_order_requests_entry_gate';
  if v_found is distinct from '4737b59c28806a3a1a845267a87f9444' then
    v_bad := v_bad || ' the other triggers of order_requests changed;';
  end if;
  select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|'
                        || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                        E'\n' order by t.tgname collate "C")) into v_found
    from pg_trigger t
   where t.tgrelid = 'public.order_request_lines'::regclass and not t.tgisinternal
     and t.tgname <> 'trg_aa_order_request_lines_entry_gate';
  if v_found is distinct from '37fa047a40b2d723671f40c4c1090513' then
    v_bad := v_bad || ' the other triggers of order_request_lines changed;';
  end if;

  -- The writers of the two tables and the flag raisers are the known ones.
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
    into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?(order_requests|order_request_lines)\y';
  if v_found is distinct from
     'public._return_replacement_issue, public.add_order_request_lines, public.create_order_request, public.insert_order_request_with_lines' then
    v_bad := v_bad || ' the functions that insert order rows changed;';
  end if;
  select string_agg(p.proname, ', ' order by p.proname collate "C") into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc like '%set\_config(''stockpilot.order\_create''%';
  if v_found is distinct from 'place_order_request' then
    v_bad := v_bad || format(' the functions that raise stockpilot.order_create are not only the placing function (%s);', coalesce(v_found, 'none'));
  end if;

  -- Table privileges as before.
  select md5(string_agg(a.attname, ',' order by a.attname)) into v_found
    from pg_attribute a
   where a.attrelid = 'public.order_requests'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert');
  if v_found is distinct from '8c993f4f0fb7514a013c6c0fe40c11ec' then
    v_bad := v_bad || ' the columns of order_requests that authenticated may insert changed;';
  end if;
  select md5(string_agg(a.attname, ',' order by a.attname)) into v_found
    from pg_attribute a
   where a.attrelid = 'public.order_request_lines'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert');
  if v_found is distinct from '05d93532fe4de2ed5efaf78f41cfe7e0' then
    v_bad := v_bad || ' the columns of order_request_lines that authenticated may insert changed;';
  end if;

  -- No row of the two tables was written by this file.
  if current_setting('entry.writes_at_preflight', true) is not null
     and current_setting('entry.writes_at_preflight', true) <> ''
     and (select coalesce(sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del), 0)
            from pg_stat_xact_user_tables s
           where s.relid in ('public.order_requests'::regclass, 'public.order_request_lines'::regclass))
         is distinct from current_setting('entry.writes_at_preflight')::numeric then
    v_bad := v_bad || ' table-writes drifted (a row of order_requests or order_request_lines was written);';
  end if;

  if v_bad <> '' then
    raise exception 'order entry post-check refused:%', v_bad using errcode = '55000', hint = 'order_entry_postcheck';
  end if;
end
$post_entry_a$;

-- The restated eligible-set function parses and runs. The gates' behaviour
-- as a signed-in role is pinned by the pgTAP file for this change.
do $post_entry_b$
declare
  v_bad   text := '';
begin
  -- The eligible-set function parses and runs (an unknown link answers no rows).
  begin
    if exists (select 1 from public.public_link_eligible_items(gen_random_uuid(), gen_random_uuid())) then
      v_bad := v_bad || ' public_link_eligible_items answered rows for a link that does not exist;';
    end if;
  exception when others then
    v_bad := v_bad || format(' public_link_eligible_items did not run (%s);', sqlstate);
  end;

  if v_bad <> '' then
    raise exception 'order entry post-check refused:%', v_bad using errcode = '55000', hint = 'order_entry_postcheck';
  end if;
end
$post_entry_b$;

reset lock_timeout;
