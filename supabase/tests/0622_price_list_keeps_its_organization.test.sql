-- supabase/tests/0622_price_list_keeps_its_organization.test.sql
-- pgTAP proof for the migration that keeps the organization of a price list
-- fixed: for the API roles an update that changes organization_id is refused
-- 42501 (tg_organization_id_fixed, bound BEFORE UPDATE on public.price_lists,
-- only when organization_id changes). No stored row changes, and no rule,
-- grant or other trigger changes. Every line states what the database does
-- with the migration applied.
--
-- Personas (organization A unless named):
--   own      owner
--   adm      admin
--   mgr      manager
--   stg      staff with customers:manage
--   stf      staff
--   vwr      viewer
--   both     owner of A and owner of B
--   bothMgr  manager of A and manager of B
--   bothPerm staff of A and of B, with customers:manage in both
--   ownStf   owner of A and staff of B
--   liv      owner of A through a live Act-as seat
--   mgrB     manager of B only
--   non      not a member of either
--
-- F.  The fixture is what the matrices assume.
-- M.  Moving a list of A to B (and a list of B to A) by update, by upsert and
--     with the target left unknown is refused 42501 for every persona whose
--     rank allows changing the list; for the others no row is visible.
-- K.  Kept working: a rename, the same organization_id sent again, an insert
--     and a delete, for every default role that writes today; the web's
--     whole price list flow end to end.
-- R.  service_role and a SECURITY DEFINER body owned by postgres are not
--     held; removing an organization removes its lists; anon changes nothing.
-- T.  The trigger as the catalog deparses it; the function, the rules, the
--     grants and the other triggers are unchanged.
-- P.  The migration's own preflight, replayed from the statements the CLI
--     recorded.
-- A.  The lock prelude and the post-check, replayed the same way.
-- X.  Mutation controls: each part of the trigger is the one that refuses.
-- Z.  Nothing the refused writes and the undone attempts touched was left
--     changed.
--
-- Roles: fixtures as the test superuser. Every attempt runs through
-- pg_temp.attempt (always undone), which switches role and claims inside a
-- subtransaction. begin/rollback: nothing leaks.
-- Namespace 06220000; undo code XX622.

begin;

select plan(49);

\set orgA     '\'06220000-0000-4000-8000-00000000000a\''
\set orgB     '\'06220000-0000-4000-8000-00000000000b\''
\set own      '\'06220000-0000-4000-8000-0000000000a1\''
\set adm      '\'06220000-0000-4000-8000-0000000000a2\''
\set mgr      '\'06220000-0000-4000-8000-0000000000a3\''
\set stg      '\'06220000-0000-4000-8000-0000000000a4\''
\set stf      '\'06220000-0000-4000-8000-0000000000a5\''
\set vwr      '\'06220000-0000-4000-8000-0000000000a6\''
\set both     '\'06220000-0000-4000-8000-0000000000a7\''
\set bothMgr  '\'06220000-0000-4000-8000-0000000000a8\''
\set bothPerm '\'06220000-0000-4000-8000-0000000000a9\''
\set ownStf   '\'06220000-0000-4000-8000-0000000000b1\''
\set liv      '\'06220000-0000-4000-8000-0000000000b2\''
\set mgrB     '\'06220000-0000-4000-8000-0000000000b3\''
\set non      '\'06220000-0000-4000-8000-0000000000e1\''
\set plA      '\'06220000-0000-4000-8000-0000000000c1\''
\set plA2     '\'06220000-0000-4000-8000-0000000000c2\''
\set plB      '\'06220000-0000-4000-8000-0000000000d1\''
\set cuA      '\'06220000-0000-4000-8000-0000000000f1\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s158.invalid', '{}'::jsonb
  from unnest(array[:own, :adm, :mgr, :stg, :stf, :vwr, :both, :bothMgr, :bothPerm, :ownStf, :liv, :mgrB, :non]::uuid[])
       with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S158 Org A', 's158-org-a'), (:orgB, 'S158 Org B', 's158-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own,      'owner',   now()),
  (:orgA, :adm,      'admin',   now()),
  (:orgA, :mgr,      'manager', now()),
  (:orgA, :stg,      'staff',   now()),
  (:orgA, :stf,      'staff',   now()),
  (:orgA, :vwr,      'viewer',  now()),
  (:orgA, :both,     'owner',   now()), (:orgB, :both,     'owner',   now()),
  (:orgA, :bothMgr,  'manager', now()), (:orgB, :bothMgr,  'manager', now()),
  (:orgA, :bothPerm, 'staff',   now()), (:orgB, :bothPerm, 'staff',   now()),
  (:orgA, :ownStf,   'owner',   now()), (:orgB, :ownStf,   'staff',   now()),
  (:orgB, :mgrB,     'manager', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :liv, 'owner', now(), now() + interval '1 hour');
insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
select o, u, 'customers:manage', true
  from (values (:orgA::uuid, :stg::uuid), (:orgA, :bothPerm), (:orgB, :bothPerm)) v(o, u);

-- Two lists in A (the second is the one the flow tests delete), one in B, a
-- price on the first list of A and a customer of A on it.
insert into public.warehouses (id, organization_id, name, code) values
  ('06220000-0000-4000-8000-0000000000e2', :orgA, 'S158 Depot A', 'S158A');
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  ('06220000-0000-4000-8000-0000000000e3', :orgA, '06220000-0000-4000-8000-0000000000e2', 'S158-1', 'S158 One', 0, 'active', 'none');
insert into public.price_lists (id, organization_id, name) values
  (:plA, :orgA, 'S158 list A'), (:plA2, :orgA, 'S158 list A two'), (:plB, :orgB, 'S158 list B');
insert into public.price_list_items (price_list_id, item_id, unit_price)
  values (:plA, '06220000-0000-4000-8000-0000000000e3', 5);
insert into public.customers (id, organization_id, name, price_list_id) values (:cuA, :orgA, 'S158 Customer A', :plA);

-- ══ Helpers ═══════════════════════════════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- One statement as p_as with p_sub's claims, then ALWAYS undone. 'ok:<rows>
-- [:<p_check>]' (p_check as the superuser, inside the undone subtransaction),
-- else '<sqlstate>:<message>'.
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text, p_prep text default null, p_check text default null)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_n bigint; v_seen text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XX622', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX622' then
    return 'ok:' || v_n::text || coalesce(':' || v_seen, '');
  end if;
  return v_state || ':' || v_msg;
end $$;

create temp table persona (who text primary key, id uuid);
insert into persona (who, id) values
  ('own', :own), ('adm', :adm), ('mgr', :mgr), ('stg', :stg), ('stf', :stf), ('vwr', :vwr), ('both', :both),
  ('bothMgr', :bothMgr), ('bothPerm', :bothPerm), ('ownStf', :ownStf), ('liv', :liv), ('mgrB', :mgrB), ('non', :non);

-- The same statement for each named persona, each call undone:
-- 'who=<attempt>, who=<attempt>, ...'.
create function pg_temp.each(p_who text[], p_sql text, p_prep text default null, p_check text default null)
returns text language plpgsql as $$
declare v text := ''; w text;
begin
  foreach w in array p_who loop
    v := v || case when v = '' then '' else ', ' end || w || '='
           || pg_temp.attempt('authenticated', (select p.id from persona p where p.who = w), p_sql, p_prep, p_check);
  end loop;
  return v;
end $$;
-- What each() returns when every persona gets the same answer.
create function pg_temp.same(p_who text[], p_res text) returns text language sql immutable as $$
  select string_agg(w || '=' || p_res, ', ' order by o) from unnest(p_who) with ordinality u(w, o)
$$;

-- Who may change a list of A (manager rank, or customers:manage), and who may
-- not (they see no row to change).
create function pg_temp.writers() returns text[] language sql immutable as $$
  select array['own', 'adm', 'mgr', 'stg', 'both', 'bothMgr', 'bothPerm', 'ownStf', 'liv']
$$;
create function pg_temp.readers() returns text[] language sql immutable as $$
  select array['stf', 'vwr', 'mgrB', 'non']
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'price_list_keeps_its_organization' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'price_list_keeps_its_organization' and position(p_tag in st) > 0
$$;
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX622', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX622' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public tables after p_sql,
-- ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX622', message = 'undo';
  exception when sqlstate 'XX622' then
    null;
  end;
  return v;
end $$;

-- A prep statement (a mutant), then a probe that returns text, ALWAYS undone.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XX622', message = 'undo';
  exception when sqlstate 'XX622' then
    null;
  end;
  return v;
end $$;

-- The state before the migration, in an undone block (the trigger is taken
-- off; the migration's own statements are the only ones that create it).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$drop trigger if exists trg_zz_price_lists_organization_fixed on public.price_lists$p$
$f$;

-- What the Z line compares: every list of the two organizations with its
-- organization and its whole content, and the prices and customers on them.
create function pg_temp.state() returns text language sql stable as $$
  select coalesce((select string_agg(x.id::text || '/' || x.organization_id::text || '/' || md5(row_to_json(x)::text), ',' order by x.id)
                     from public.price_lists x
                    where x.organization_id in ('06220000-0000-4000-8000-00000000000a', '06220000-0000-4000-8000-00000000000b')), '-')
         || ' # ' || coalesce((select string_agg(md5(row_to_json(i)::text), ',' order by i.price_list_id, i.item_id)
                                 from public.price_list_items i
                                where i.price_list_id in ('06220000-0000-4000-8000-0000000000c1', '06220000-0000-4000-8000-0000000000c2',
                                                          '06220000-0000-4000-8000-0000000000d1')), '-')
         || ' # ' || coalesce((select string_agg(md5(row_to_json(c)::text), ',' order by c.id)
                                 from public.customers c
                                where c.organization_id in ('06220000-0000-4000-8000-00000000000a', '06220000-0000-4000-8000-00000000000b')), '-')
$$;
create temp table snap as select pg_temp.state() as v;

-- The move of the list of A to B, by update.
create function pg_temp.move_a() returns text language sql stable as $$
  select format('update public.price_lists set organization_id = %L where id = %L',
                '06220000-0000-4000-8000-00000000000b', '06220000-0000-4000-8000-0000000000c1')
$$;

-- ══ F. The fixture ════════════════════════════════════════════════════════
select is(
  (select string_agg(p.who || ':' || coalesce(ma.role, '-') || '/' || coalesce(mb.role, '-'), ' ' order by p.who collate "C")
     from persona p
     left join public.organization_members ma on ma.user_id = p.id and ma.organization_id = :orgA
     left join public.organization_members mb on mb.user_id = p.id and mb.organization_id = :orgB),
  'adm:admin/- both:owner/owner bothMgr:manager/manager bothPerm:staff/staff liv:owner/- mgr:manager/- mgrB:-/manager non:-/- '
  || 'own:owner/- ownStf:owner/staff stf:staff/- stg:staff/- vwr:viewer/-',
  'F1: each persona''s rank in organization A and in organization B');
select is(
  (select count(*)::text || '/' || count(*) filter (where organization_id = :orgA)::text from public.price_lists where organization_id in (:orgA, :orgB)),
  '3/2',
  'F2: two lists in organization A and one in organization B');

-- ══ M. Moving a list, by update, by upsert, to an unknown organization ════
select is(pg_temp.each(pg_temp.writers(), pg_temp.move_a()),
          pg_temp.same(pg_temp.writers(), '42501:A price list cannot be moved to another organization.'),
  'M1: a list of A moved to B by every persona that may change it (owner, admin, manager, customers:manage, members of both, a live Act-as seat): refused 42501, the guard''s message');
select is(pg_temp.each(pg_temp.readers(), pg_temp.move_a()),
          pg_temp.same(pg_temp.readers(), 'ok:0'),
  'M2: the same move by staff without customers:manage, a viewer, a manager of B only and a non-member: no row is theirs to change (0 rows), as before');
select is(pg_temp.each(array['both', 'bothMgr', 'bothPerm'],
            format('update public.price_lists set organization_id = %L where id = %L', :orgA, :plB)),
          pg_temp.same(array['both', 'bothMgr', 'bothPerm'], '42501:A price list cannot be moved to another organization.'),
  'M3: a list of B moved to A by the people who hold rank in both: refused 42501 (the guard is not one-way)');
select is(pg_temp.each(array['both', 'bothMgr', 'own'],
            format('update public.price_lists set organization_id = %L where id = %L', '06220000-0000-4000-8000-0000000000ff', :plA)),
          pg_temp.same(array['both', 'bothMgr', 'own'], '42501:A price list cannot be moved to another organization.'),
  'M4: a move to an organization that does not exist is refused 42501 as well (the guard answers first)');
select is(pg_temp.each(array['both', 'bothMgr', 'bothPerm'],
            format($q$insert into public.price_lists (id, organization_id, name) values (%L, %L, 'S158 moved')
                      on conflict (id) do update set organization_id = excluded.organization_id$q$, :plA, :orgB)),
          pg_temp.same(array['both', 'bothMgr', 'bothPerm'], '42501:A price list cannot be moved to another organization.'),
  'M5: an upsert that proposes organization B for the list of A is refused 42501');
select is(pg_temp.each(array['both', 'bothMgr'],
            format('update public.price_lists set organization_id = %L, name = %L where id = %L', :orgB, 'S158 renamed and moved', :plA)),
          pg_temp.same(array['both', 'bothMgr'], '42501:A price list cannot be moved to another organization.'),
  'M6: a move sent together with another change is refused 42501 (nothing of it lands)');
select is(pg_temp.each(array['both', 'bothMgr'],
            format('update public.price_lists set organization_id = %L where organization_id = %L', :orgB, :orgA)),
          pg_temp.same(array['both', 'bothMgr'], '42501:A price list cannot be moved to another organization.'),
  'M7: a move of every list of A at once is refused 42501');

-- ══ K. Kept working ═══════════════════════════════════════════════════════
select is(pg_temp.each(pg_temp.writers(), format('update public.price_lists set name = %L where id = %L', 'S158 renamed', :plA),
            null, format($q$select (name = 'S158 renamed' and organization_id = %L)::text from public.price_lists where id = %L$q$, :orgA, :plA)),
          pg_temp.same(pg_temp.writers(), 'ok:1:true'),
  'K1: a rename lands for every persona that may change a list, and the list stays in A');
select is(pg_temp.each(pg_temp.writers(), format('update public.price_lists set organization_id = %L, name = %L where id = %L', :orgA, 'S158 same org', :plA),
            null, format($q$select (name = 'S158 same org' and organization_id = %L)::text from public.price_lists where id = %L$q$, :orgA, :plA)),
          pg_temp.same(pg_temp.writers(), 'ok:1:true'),
  'K2: the same organization_id sent again with a rename lands (the guard is not entered)');
select is(pg_temp.each(pg_temp.readers() || array['own'], format('update public.price_lists set name = %L where id = %L', 'S158 renamed', :plA)),
          'stf=ok:0, vwr=ok:0, mgrB=ok:0, non=ok:0, own=ok:1',
  'K3: staff without customers:manage, a viewer, a manager of B only and a non-member still change nothing (0 rows), an owner still does (1)');
select is(pg_temp.each(array['both', 'bothMgr', 'bothPerm', 'mgrB'], format('update public.price_lists set name = %L where id = %L', 'S158 renamed', :plB),
            null, format($q$select (name = 'S158 renamed' and organization_id = %L)::text from public.price_lists where id = %L$q$, :orgB, :plB)),
          'both=ok:1:true, bothMgr=ok:1:true, bothPerm=ok:1:true, mgrB=ok:1:true',
  'K4: a rename of the list of B lands for the people who may change it there, members of both and the manager of B alike');
select is(pg_temp.each(array['own', 'adm', 'mgr', 'stg', 'both', 'bothMgr', 'bothPerm', 'liv'],
            format($q$insert into public.price_lists (organization_id, name) values (%L, 'S158 new')$q$, :orgA)),
          pg_temp.same(array['own', 'adm', 'mgr', 'stg', 'both', 'bothMgr', 'bothPerm', 'liv'], 'ok:1'),
  'K5: a new list in A lands for every persona that may write one');
select is(pg_temp.each(array['both', 'bothMgr', 'bothPerm'],
            format($q$insert into public.price_lists (organization_id, name) values (%L, 'S158 new')$q$, :orgB)),
          pg_temp.same(array['both', 'bothMgr', 'bothPerm'], 'ok:1'),
  'K6: a new list in B lands for the people who hold rank in both');
select is(pg_temp.each(array['stf', 'vwr', 'mgrB', 'ownStf'],
            format($q$insert into public.price_lists (organization_id, name) values (%L, 'S158 new')$q$, :orgA)),
          'stf=42501:new row violates row-level security policy for table "price_lists", vwr=42501:new row violates row-level security policy for table "price_lists", '
          || 'mgrB=42501:new row violates row-level security policy for table "price_lists", ownStf=ok:1',
  'K7: a new list in A is still refused by the rule for staff without customers:manage, a viewer and a manager of B only (an owner of A still lands one)');
select is(pg_temp.each(array['own', 'adm', 'mgr', 'stg', 'both', 'bothMgr', 'bothPerm', 'liv'],
            format('delete from public.price_lists where id = %L', :plA2)),
          pg_temp.same(array['own', 'adm', 'mgr', 'stg', 'both', 'bothMgr', 'bothPerm', 'liv'], 'ok:1'),
  'K8: a delete of a list lands for every persona that may change one');
select is(pg_temp.each(pg_temp.readers(), format('delete from public.price_lists where id = %L', :plA2)),
          pg_temp.same(pg_temp.readers(), 'ok:0'),
  'K9: a delete by staff without customers:manage, a viewer, a manager of B only and a non-member removes nothing (0 rows), as before');
-- The web's whole flow (createPriceList, setPrice, rename, assign to a
-- customer, removePrice, delete) as a manager of both, in each organization.
do $flow$
declare
  v_pl uuid; v_err text := '';
  v_org uuid;
begin
  perform set_config('request.jwt.claim.sub', '06220000-0000-4000-8000-0000000000a8', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  foreach v_org in array array['06220000-0000-4000-8000-00000000000a'::uuid, '06220000-0000-4000-8000-00000000000b'::uuid] loop
    insert into public.price_lists (organization_id, name) values (v_org, 'S158 flow') returning id into v_pl;
    update public.price_lists set name = 'S158 flow renamed' where id = v_pl;
    if v_org = '06220000-0000-4000-8000-00000000000a'::uuid then
      insert into public.price_list_items (price_list_id, item_id, unit_price)
        values (v_pl, '06220000-0000-4000-8000-0000000000e3', 7)
        on conflict (price_list_id, item_id) do update set unit_price = excluded.unit_price;
      update public.customers set price_list_id = v_pl where id = '06220000-0000-4000-8000-0000000000f1';
      delete from public.price_list_items where price_list_id = v_pl;
      update public.customers set price_list_id = '06220000-0000-4000-8000-0000000000c1' where id = '06220000-0000-4000-8000-0000000000f1';
    end if;
    delete from public.price_lists where id = v_pl;
    if exists (select 1 from public.price_lists where id = v_pl) then
      v_err := v_err || ' not deleted';
    end if;
  end loop;
  perform set_config('role', 'none', true);
  execute format('create temp table flow_out as select %L::text as r', coalesce(nullif(v_err, ''), 'ok'));
exception when others then
  perform set_config('role', 'none', true);
  execute format('create temp table flow_out as select %L::text as r', sqlstate || ':' || sqlerrm);
end $flow$;
select is((select r from flow_out), 'ok',
  'K10: the web''s whole price list flow (create, set a price, rename, assign to a customer, remove the price, delete) lands for a manager of both organizations, in each');

-- ══ R. Roles the guard does not hold, and removal ═════════════════════════
select is(pg_temp.attempt('service_role', null, pg_temp.move_a(), null,
            format($q$select (organization_id = %L)::text from public.price_lists where id = %L$q$, :orgB, :plA)),
          'ok:1:true',
  'R1: the service role is not held by the guard (it moves the list)');
create function public.b622_definer_move(p_id uuid, p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.price_lists set organization_id = p_org where id = p_id;
end $$;
revoke all on function public.b622_definer_move(uuid, uuid) from public, anon;
grant execute on function public.b622_definer_move(uuid, uuid) to authenticated;
select is(pg_temp.attempt('authenticated', :own, format('select public.b622_definer_move(%L, %L)', :plA, :orgB), null,
            format($q$select (organization_id = %L)::text from public.price_lists where id = %L$q$, :orgB, :plA)),
          'ok:1:true',
  'R2: a SECURITY DEFINER body owned by postgres, called by an owner of A, is not held by the guard (it moves the list)');
drop function public.b622_definer_move(uuid, uuid);
select is(pg_temp.attempt('postgres', null, format('delete from public.organizations where id = %L', :orgB), null,
            format('select count(*)::text from public.price_lists where organization_id = %L', :orgB)),
          'ok:1:0',
  'R3: removing an organization removes its lists (the foreign key cascade is not held)');
select is(pg_temp.attempt('anon', null, pg_temp.move_a()),
          'ok:0',
  'R4: anon changes no list (no row is visible to it)');

-- ══ T. The catalog ════════════════════════════════════════════════════════
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
    where t.tgrelid = 'public.price_lists'::regclass and t.tgname = 'trg_zz_price_lists_organization_fixed'),
  'CREATE TRIGGER trg_zz_price_lists_organization_fixed BEFORE UPDATE ON public.price_lists FOR EACH ROW WHEN ((new.organization_id IS DISTINCT FROM old.organization_id)) EXECUTE FUNCTION tg_organization_id_fixed(''price list'')',
  'T1: the trigger is BEFORE UPDATE FOR EACH ROW, only when organization_id changes, on tg_organization_id_fixed with the label ''price list''');
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.price_lists'::regclass and not t.tgisinternal),
  'trg_price_lists_updated_at:O,trg_zz_price_lists_organization_fixed:O',
  'T2: public.price_lists has its two triggers, both enabled (the updated_at trigger is as it was)');
select is(
  (select md5(p.prosrc) || '/' || p.prosecdef::text || '/' || pg_get_userbyid(p.proowner) || '/' || coalesce(array_to_string(p.proconfig, ','), '-')
          || '/' || has_function_privilege('authenticated', p.oid, 'execute')::text || has_function_privilege('anon', p.oid, 'execute')::text
          || has_function_privilege('service_role', p.oid, 'execute')::text
     from pg_proc p where p.oid = to_regprocedure('public.tg_organization_id_fixed()')),
  '9054291fa6f24646ece8de5570134e38/false/postgres/search_path=public/falsefalsefalse',
  'T3: tg_organization_id_fixed is 0462''s function unchanged (no second function was written): SECURITY INVOKER, owned by postgres, executable by no API role');
select is(
  (select string_agg(c.relname, ',' order by c.relname collate "C")
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgfoid = 'public.tg_organization_id_fixed()'::regprocedure and not t.tgisinternal),
  'api_keys,bins,categories,charters,connection_mappings,connection_sync_log,customers,integration_endpoints,locations,org_connections,outbox_events,price_lists,public_request_links,suppliers,warehouses',
  'T4: the whole list of tables the guard is bound on: 0462''s four, 0463''s ten and public.price_lists');
select is(
  (select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                     || md5(coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')),
                     ',' order by pol.polname collate "C")
     from pg_policy pol where pol.polrelid = 'public.price_lists'::regclass),
  'aal2_gate|*|false|e3c2a15abe808a63b2748b853474cd08,price_lists_select|r|true|e891d9b2db2f6ea2dfedd45988f8eaa6,price_lists_write|*|true|148960de21c9518452cb3fa147c56449',
  'T5: the rules of price_lists are unchanged (names, commands, expressions)');
select is(
  (select string_agg(g.grantee || '=' || g.privs, ' ' order by g.grantee)
     from (select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
             from information_schema.role_table_grants where table_schema = 'public' and table_name = 'price_lists'
            group by grantee) g),
  'anon=DELETE,INSERT,SELECT,UPDATE authenticated=DELETE,INSERT,SELECT,UPDATE postgres=DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE '
  || 'service_role=DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE',
  'T6: the privileges on price_lists are unchanged');

-- ══ P. The preflight, replayed ════════════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_pl_org_fixed$')::text || '/' || pg_temp.mig_count('$lock_pl_org_fixed$')::text || '/' || pg_temp.mig_count('$post_pl_org_fixed$')::text,
  '1/1/1',
  'P0: the CLI recorded the migration''s preflight, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', null),
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: trg_zz_price_lists_organization_fixed already exists; tg_organization_id_fixed is already bound on public.price_lists; public.price_lists triggers drifted;',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the trigger exists and the function is bound');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state()),
  'ok',
  'P2: on the state before the migration (trigger absent) the preflight passes');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;
create or replace function public.tg_organization_id_fixed() returns trigger language plpgsql set search_path = public as $f$ begin return new; end $f$$x$),
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: public.tg_organization_id_fixed() drifted (md5 '
  || (select md5(' begin return new; end ')) || ', definer f, owner postgres, config search_path=public, owner only t);',
  'P3: a changed body of the function stops the preflight');
select ok(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;alter function public.tg_organization_id_fixed() security definer$x$) like '%drifted (md5 9054291fa6f24646ece8de5570134e38, definer t%'
  and pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;alter function public.tg_organization_id_fixed() set search_path = ''$x$) like '%config search_path=""%'
  and pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;grant execute on function public.tg_organization_id_fixed() to authenticated$x$) like '%owner only f)%',
  'P4: a security mode, a search_path or a grant to an API role on the function stops the preflight');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;alter table public.price_lists disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.price_lists for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;alter table public.price_lists disable trigger trg_price_lists_updated_at$x$),
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: public.price_lists row level security off; / '
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: public.price_lists triggers drifted; / '
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: public.price_lists triggers drifted;',
  'P5: switched-off row level security, an extra trigger or a disabled updated_at trigger on price_lists stops the preflight');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || $x$;create trigger zz_probe before update on public.price_lists for each row execute function public.tg_organization_id_fixed('price list')$x$),
  '55000:price_list_org_fixed_preflight:price_list_org_fixed_preflight: tg_organization_id_fixed is already bound on public.price_lists; public.price_lists triggers drifted;',
  'P6: the function already bound on price_lists under another trigger name stops the preflight');
select is(
  pg_temp.try_block('$pre_pl_org_fixed$', pg_temp.pre_state() || format($x$;update public.price_lists set name = 'S158 plain change' where id = %L$x$, :plA)),
  'ok',
  'P7: rows the preflight does not read do not matter: it counts none (a moved list cannot be told from any other), so no row is a reason to stop');

-- ══ A. The lock prelude and the post-check ════════════════════════════════
select is(
  pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig('$lock_pl_org_fixed$')),
  'none / public.price_lists=ShareRowExclusiveLock',
  'A1: the lock prelude takes SHARE ROW EXCLUSIVE on public.price_lists and no other table (nothing before it holds a table lock)');
select is(
  pg_temp.try_block('$post_pl_org_fixed$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_pl_org_fixed$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_pl_org_fixed$', $$alter table public.price_lists disable trigger trg_zz_price_lists_organization_fixed$$)
  || ' / ' || pg_temp.try_block('$post_pl_org_fixed$', $x$create or replace trigger trg_zz_price_lists_organization_fixed before update on public.price_lists for each row execute function public.tg_organization_id_fixed('list')$x$)
  || ' / ' || pg_temp.try_block('$post_pl_org_fixed$', $x$create trigger zz_probe before insert on public.price_lists for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$post_pl_org_fixed$', $x$create or replace function public.tg_organization_id_fixed() returns trigger language plpgsql set search_path = public as $f$ begin return new; end $f$$x$),
  '55000:price_list_org_fixed_postcheck:price_list_org_fixed_postcheck: trigger drifted (missing); public.price_lists triggers drifted; / '
  '55000:price_list_org_fixed_postcheck:price_list_org_fixed_postcheck: public.price_lists triggers drifted; / '
  '55000:price_list_org_fixed_postcheck:price_list_org_fixed_postcheck: trigger drifted (TRIGGER trg_zz_price_lists_organization_fixed BEFORE UPDATE ON public.price_lists FOR EACH ROW EXECUTE FUNCTION tg_organization_id_fixed(''list'')); / '
  '55000:price_list_org_fixed_postcheck:price_list_org_fixed_postcheck: public.price_lists triggers drifted; / '
  '55000:price_list_org_fixed_postcheck:price_list_org_fixed_postcheck: public.tg_organization_id_fixed() drifted;',
  'A3: the post-check stops the file when the trigger is missing, disabled, differently bound or labelled, when the table has another trigger, or when the function is not the expected one');

-- ══ X. Mutation controls ══════════════════════════════════════════════════
-- Each mutant trigger is built in an undone block on the state after the
-- migration; the probe is what the matrices above ask.
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before update on public.price_lists for each row
       when (false) execute function public.tg_organization_id_fixed('price list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  'ok:1',
  'X1: a mutant whose WHEN never holds does not refuse the move by a manager of both (M1 proves the guard)');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before update of name on public.price_lists for each row
       when (new.organization_id is distinct from old.organization_id) execute function public.tg_organization_id_fixed('price list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  'ok:1',
  'X2: a mutant bound on a column list that leaves organization_id out does not refuse the move');
select is(
  pg_temp.txt_after($x$alter table public.price_lists disable trigger trg_zz_price_lists_organization_fixed$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :bothMgr)),
  'ok:1',
  'X3: a mutant with the trigger disabled does not refuse the move');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before update on public.price_lists for each row
       when (new.organization_id is distinct from old.organization_id) execute function public.tg_set_updated_at()$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  'ok:1',
  'X4: a mutant bound on another function does not refuse the move');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before insert on public.price_lists for each row
       execute function public.tg_organization_id_fixed('price list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  'ok:1',
  'X5: a mutant bound on INSERT instead of UPDATE does not refuse the move');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before update on public.price_lists for each row
       when (new.organization_id is not distinct from old.organization_id) execute function public.tg_organization_id_fixed('price list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a()) || ' / ' || pg_temp.attempt('authenticated', %L, %L)$c$, :both, :own,
      format('update public.price_lists set name = %L where id = %L', 'S158 renamed', :plA))),
  'ok:1 / ok:1',
  'X6: a mutant with the WHEN inverted never enters the function for a move and does not refuse it (the function itself judges a rename, so a rename lands either way)');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed before update on public.price_lists for each row
       when (new.organization_id is distinct from old.organization_id) execute function public.tg_organization_id_fixed('list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  '42501:A list cannot be moved to another organization.',
  'X7: a mutant with another label still refuses but with another message (M1 pins the label)');
select is(
  pg_temp.txt_after($x$create or replace trigger trg_zz_price_lists_organization_fixed after update on public.price_lists for each row
       when (new.organization_id is distinct from old.organization_id) execute function public.tg_organization_id_fixed('price list')$x$,
    format($c$select pg_temp.attempt('authenticated', %L, pg_temp.move_a())$c$, :both)),
  '42501:A price list cannot be moved to another organization.',
  'X8: control: the same guard bound AFTER UPDATE refuses the same way (the outcome is the same; the migration''s own post-check and T1 pin BEFORE)');

-- ══ Z ═════════════════════════════════════════════════════════════════════
select is((select pg_temp.state()), (select v from snap) ,
  'Z1: the undone attempts changed no list, price or customer (the rows left are the fixture''s)');

select * from finish();
rollback;
