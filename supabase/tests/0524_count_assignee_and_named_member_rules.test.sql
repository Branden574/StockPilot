-- supabase/tests/0524_count_assignee_and_named_member_rules.test.sql
-- pgTAP proof for migration 0524 (docket B93, B112):
--   - assign_cycle_count and force_reassign_cycle_count assign a count only
--     to someone who can count every line of it; everyone else is refused
--     with P0001 invalid_assignee and the reason as HINT;
--   - a Data API write of cycle_counts.assigned_to follows the same rule;
--   - two reads tell a manager who can be assigned a count;
--   - the maintenance guard's local owner check and create_rental's member
--     borrower check refuse a disabled account.
-- Before 0524 lines A3-A12, B1, W1, W2, T1, T2, O1-O4 and H1 fail and the
-- file then stops at H2, which calls a function 0524 creates; A1, A2,
-- A13-A16, E1-E4, T3 and T4 pass there too (what must not change). The D, R,
-- Q and X lines are shown to depend on the migration by X1-X3, which take
-- its tagged lines out again.
--
-- Organization A has two warehouses (W1, W2). Personas of A:
--   own   owner                          adm   admin
--   mgr   manager (the caller)           mg2   manager, stock:adjust off
--   mgo   manager, cycle_counts:read and stock:adjust off (reads no count)
--   st1   staff of W1                    st2   staff of W2
--   s12   staff of W1 and W2             stn   staff of no warehouse
--   sna   staff of W1, stock:adjust off
--   vw1   viewer of W1                   vwa   viewer of W1 granted stock:adjust
--   dis   staff of W1, account disabled
--   exp   an owner act-as seat that ended a minute ago
--   liv   an owner act-as seat with 40 minutes left
--   pnd   staff of W1 whose invitation is not accepted
--   gon   an account with no membership of A (a removed member)
--   xb    staff of organization B (its warehouse WB)
-- Counts of A, in progress and unassigned unless said:
--   c1    header W1, one W1 line
--   c12   no header, a W1 line and a W2 line
--   cn    no header, a W1 line and a line with no warehouse
--   cv    header W1, assigned to vw1 (as a count assigned before 0524 is)
--   cd    header W1, completed
--   cb    organization B's count
--
-- A.  assign_cycle_count on c1, one line per persona named as assignee.
-- B.  force_reassign_cycle_count, the same personas in one line.
-- W.  Counts across warehouses, and with a line that has no warehouse.
-- E.  Every earlier refusal is the one it was, and comes first.
-- T.  The assignee guard on direct writes.
-- O.  The two reads: answers and gates.
-- H.  _member_has_permission is has_permission for a named member.
-- L.  The rule equals what recording every line asks (real line updates).
-- D.  The local owner and the member borrower: a disabled account.
-- C.  Controls for D.
-- R.  The restated bodies: tagged lines only; md5 values.
-- P.  Posture: SECURITY mode, volatility, search_path, owner, EXECUTE.
-- Q.  The preflight, replayed from the statements the CLI recorded.
-- X.  Mutations: without its tagged lines each body lets the refused in.
-- Z.  Nothing leaked from a probe.
--
-- Roles: fixtures as the test superuser; every probe runs through
-- pg_temp.value, which sets claims and role inside a subtransaction that is
-- ALWAYS undone. begin/rollback: nothing leaks. Namespace 52400000; undo
-- code XXCAE.

begin;

select plan(53);

\set org  '\'52400000-0000-0000-0000-00000000000a\''
\set orgb '\'52400000-0000-0000-0000-00000000000b\''
\set w1   '\'52400000-0000-0000-0000-0000000000d1\''
\set w2   '\'52400000-0000-0000-0000-0000000000d2\''
\set wb   '\'52400000-0000-0000-0000-0000000000d3\''
\set own  '\'52400000-0000-0000-0000-0000000000a1\''
\set adm  '\'52400000-0000-0000-0000-0000000000a2\''
\set mgr  '\'52400000-0000-0000-0000-0000000000a3\''
\set mg2  '\'52400000-0000-0000-0000-0000000000a4\''
\set mgo  '\'52400000-0000-0000-0000-0000000000a5\''
\set st1  '\'52400000-0000-0000-0000-0000000000a6\''
\set st2  '\'52400000-0000-0000-0000-0000000000a7\''
\set s12  '\'52400000-0000-0000-0000-0000000000a8\''
\set stn  '\'52400000-0000-0000-0000-0000000000a9\''
\set sna  '\'52400000-0000-0000-0000-0000000000aa\''
\set vw1  '\'52400000-0000-0000-0000-0000000000ab\''
\set vwa  '\'52400000-0000-0000-0000-0000000000ac\''
\set dis  '\'52400000-0000-0000-0000-0000000000ad\''
\set exp  '\'52400000-0000-0000-0000-0000000000ae\''
\set liv  '\'52400000-0000-0000-0000-0000000000af\''
\set pnd  '\'52400000-0000-0000-0000-0000000000b0\''
\set gon  '\'52400000-0000-0000-0000-0000000000b1\''
\set xb   '\'52400000-0000-0000-0000-0000000000b2\''
\set c1   '\'52400000-0000-0000-0000-0000000000c1\''
\set c12  '\'52400000-0000-0000-0000-0000000000c2\''
\set cn   '\'52400000-0000-0000-0000-0000000000c3\''
\set cv   '\'52400000-0000-0000-0000-0000000000c4\''
\set cd   '\'52400000-0000-0000-0000-0000000000c5\''
\set cb   '\'52400000-0000-0000-0000-0000000000c6\''
\set i1   '\'52400000-0000-0000-0000-0000000000e1\''
\set i2   '\'52400000-0000-0000-0000-0000000000e2\''
\set i3   '\'52400000-0000-0000-0000-0000000000e3\''
\set ir   '\'52400000-0000-0000-0000-0000000000e4\''
\set ib   '\'52400000-0000-0000-0000-0000000000e5\''
\set mr   '\'52400000-0000-0000-0000-000000000401\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
create temp table who (k text primary key, id uuid not null);
insert into who (k, id) values
  ('own', :own), ('adm', :adm), ('mgr', :mgr), ('mg2', :mg2), ('mgo', :mgo), ('st1', :st1), ('st2', :st2),
  ('s12', :s12), ('stn', :stn), ('sna', :sna), ('vw1', :vw1), ('vwa', :vwa), ('dis', :dis), ('exp', :exp),
  ('liv', :liv), ('pnd', :pnd), ('gon', :gon), ('xb', :xb);
grant select on who to authenticated;

insert into auth.users (id, email, raw_user_meta_data)
select w.id, 'cae-' || w.k || '@cae.test', '{}'::jsonb from who w
  on conflict (id) do nothing;
update public.user_profiles up set full_name = 'Person ' || w.k from who w where up.id = w.id;

insert into public.organizations (id, name, slug, timezone, currency, plan) values
  (:org,  'Assignee Rule Org',   'cae-org-a', 'UTC', 'USD', 'pro'),
  (:orgb, 'Assignee Rule Other', 'cae-org-b', 'UTC', 'USD', 'pro');
insert into public.warehouses (id, organization_id, name, code, status) values
  (:w1, :org,  'Assignee One',   'WH-CAE1', 'active'),
  (:w2, :org,  'Assignee Two',   'WH-CAE2', 'active'),
  (:wb, :orgb, 'Assignee Other', 'WH-CAEB', 'active');

insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at, all_warehouses) values
  (:org,  :own, 'owner',   now(),                         null,                          false),
  (:org,  :adm, 'admin',   now(),                         null,                          false),
  (:org,  :mgr, 'manager', now(),                         null,                          false),
  (:org,  :mg2, 'manager', now(),                         null,                          false),
  (:org,  :mgo, 'manager', now(),                         null,                          false),
  (:org,  :st1, 'staff',   now(),                         null,                          false),
  (:org,  :st2, 'staff',   now(),                         null,                          false),
  (:org,  :s12, 'staff',   now(),                         null,                          false),
  (:org,  :stn, 'staff',   now(),                         null,                          false),
  (:org,  :sna, 'staff',   now(),                         null,                          false),
  (:org,  :vw1, 'viewer',  now(),                         null,                          false),
  (:org,  :vwa, 'viewer',  now(),                         null,                          false),
  (:org,  :dis, 'staff',   now(),                         null,                          false),
  (:org,  :exp, 'owner',   now() - interval '50 minutes', now() - interval '1 minute',   false),
  (:org,  :liv, 'owner',   now() - interval '5 minutes',  now() + interval '40 minutes', false),
  (:org,  :pnd, 'staff',   null,                          null,                          false),
  (:orgb, :xb,  'staff',   now(),                         null,                          false);
update public.user_profiles set disabled_at = now() - interval '1 day' where id = :dis;

insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:org,  :st1, :w1, null), (:org,  :st2, :w2, null), (:org,  :s12, :w1, null), (:org,  :s12, :w2, null),
  (:org,  :sna, :w1, null), (:org,  :vw1, :w1, null), (:org,  :vwa, :w1, null), (:org,  :dis, :w1, null),
  (:org,  :pnd, :w1, null), (:orgb, :xb,  :wb, null);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:org, :mg2, 'stock:adjust', false),
  (:org, :mgo, 'stock:adjust', false), (:org, :mgo, 'cycle_counts:read', false),
  (:org, :sna, 'stock:adjust', false),
  (:org, :vwa, 'stock:adjust', true);

insert into public.organization_modules (organization_id, module_id, enabled, tier) values
  (:org, 'maintenance_requests', true, 'optional'),
  (:org, 'rentals',              true, 'optional')
on conflict (organization_id, module_id) do update set enabled = true;

insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, is_rental) values
  (:i1, :org,  :w1, 'CAE-1', 'Assignee item one',   5, 'active', 'none', false),
  (:i2, :org,  :w2, 'CAE-2', 'Assignee item two',   5, 'active', 'none', false),
  (:i3, :org,  :w1, 'CAE-3', 'Assignee item three', 5, 'active', 'none', false),
  (:ir, :org,  :w1, 'CAE-R', 'Assignee rental',     5, 'active', 'none', true),
  (:ib, :orgb, :wb, 'CAE-B', 'Assignee other',      5, 'active', 'none', false);

insert into public.cycle_counts (id, organization_id, warehouse_id, scope, status, started_by, assigned_to, started_at, completed_at, completed_by) values
  (:c1,  :org,  :w1,  'warehouse', 'in_progress', :mgr, null, now() - interval '60 minutes', null, null),
  (:c12, :org,  null, 'selection', 'in_progress', :mgr, null, now() - interval '50 minutes', null, null),
  (:cn,  :org,  null, 'selection', 'in_progress', :mgr, null, now() - interval '40 minutes', null, null),
  (:cv,  :org,  :w1,  'warehouse', 'in_progress', :mgr, :vw1, now() - interval '30 minutes', null, null),
  (:cd,  :org,  :w1,  'warehouse', 'completed',   :mgr, null, now() - interval '20 minutes', now() - interval '10 minutes', :mgr),
  (:cb,  :orgb, :wb,  'warehouse', 'in_progress', :xb,  null, now() - interval '15 minutes', null, null);
set local session_replication_role = replica;
insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity) values
  (:c1,  :i1, :w1,  5),
  (:c12, :i1, :w1,  5), (:c12, :i2, :w2, 5),
  (:cn,  :i1, :w1,  5), (:cn,  :i3, null, 5),
  (:cv,  :i1, :w1,  5),
  (:cd,  :i1, :w1,  5),
  (:cb,  :ib, :wb,  5);
set local session_replication_role = origin;

insert into public.maintenance_requests
  (id, organization_id, requester_user_id, requester_name_snapshot, subject, description, priority, status)
values (:mr, :org, :st1, 'Staff requester', 'Window is cracked', 'Front office', 'normal', 'saved');

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- pg_temp.hint drops supautils' generic "Grant the required privileges ..."
-- hint on privilege errors, which depends on the image (0387's helper).
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- A fixture id as its short name (anything else as it is).
create function pg_temp.lbl(p text) returns text language sql stable as $$
  select coalesce((select w.k from who w where w.id::text = p), p)
$$;
-- p_sql's one text value, as p_as with p_sub's claims, after p_prep (as the
-- superuser), inside a subtransaction that is ALWAYS undone: the value
-- ('null' for none; a persona's id as its short name), else
-- '<sqlstate>:<hint or ->:<message>'.
create function pg_temp.value(p_as text, p_sub uuid, p_sql text, p_prep text default null)
returns text language plpgsql as $$
declare v text; v_state text; v_msg text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', coalesce(p_as, ''), true);
    if p_prep is not null then
      execute p_prep;
    end if;
    if p_as is not null then
      perform set_config('role', p_as, true);
    end if;
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XXCAE', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  perform set_config('role', 'none', true);
  if v_state = 'XXCAE' then
    return pg_temp.lbl(coalesce(v, 'null'));
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- The four functions this migration restates, with the md5 of the body each
-- had before it and the tag its added lines carry.
create temp table cae_fn (k text primary key, sig text not null, tag text not null, old_md5 text not null, new_md5 text not null);
insert into cae_fn (k, sig, tag, old_md5, new_md5) values
  ('assign', 'public.assign_cycle_count(uuid,uuid)',                                          'B93',  'a6465a1011c8a7daaae47668adad14e4', '436cd7bd4cec2b36f7a6b03a052fc1d7'),
  ('force',  'public.force_reassign_cycle_count(uuid,uuid,text)',                             'B93',  '056c537203447f4cbc4fde19761f08e1', 'eca59e710f9c66088a2a71d30b2c9153'),
  ('guard',  'public.tg_maintenance_requests_guard()',                                        'B112', '970dbf00d72b73216000a3af1616bf24', '95331be6fc9263f01409a23caf1dcdf7'),
  ('rental', 'public.create_rental(uuid,uuid,text,text,timestamp with time zone,text,jsonb)', 'B112', '64a66c444cd529bc5229f74eab4d7bc6', '00eaea4030f56c28935f8d5a179d8b05');
-- p_src without the lines that end with the tag.
-- Re-pinned by 0578: cae_strip also cuts the check 0578 adds first to create_rental, and rental's new_md5 is 00eaea4030f56c28935f8d5a179d8b05.
create function pg_temp.cae_strip(p_src text, p_tag text) returns text language sql immutable as $$
  select replace(regexp_replace(p_src, E'\n[^\n]*-- ' || p_tag || E'(?=\n)', '', 'g'),
                 E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n', '')
$$;
-- The function p_k as it was before this migration: its live definition
-- without its tagged lines, re-created (only ever inside an undone
-- subtransaction). Refuses unless the definition carries tagged lines.
create function pg_temp.unpatch(p_k text) returns void language plpgsql as $$
declare
  f cae_fn%rowtype;
  v_def text;
begin
  select * into strict f from cae_fn where k = p_k;
  v_def := pg_get_functiondef(to_regprocedure(f.sig));
  if position('-- ' || f.tag || E'\n' in v_def) = 0 then
    raise exception 'unpatch: % does not carry its % lines', p_k, f.tag;
  end if;
  execute pg_temp.cae_strip(v_def, f.tag);
end $$;
-- Statements that put back the state before this migration: the four bodies
-- named in p_keys unpatched and, when p_new, the trigger and the seven new
-- functions dropped.
create function pg_temp.pre(p_keys text[], p_new boolean default false) returns text language sql immutable as $$
  select coalesce((select string_agg(format('select pg_temp.unpatch(%L)', k), E';\n') from unnest(p_keys) k), 'select 1')
      || case when p_new then $d$;
  drop trigger trg_zz_cycle_counts_zz_assignee_guard on public.cycle_counts;
  drop function public.tg_cycle_counts_assignee_guard();
  drop function public.cycle_count_assignee_options(uuid, uuid, uuid[], boolean);
  drop function public.cycle_count_assignee_block(uuid, uuid, uuid, uuid[], boolean);
  drop function public._assert_cycle_count_assignee(uuid, uuid);
  drop function public._cycle_count_scope(uuid);
  drop function public._cycle_count_assignee_block(uuid, uuid, uuid[], boolean);
  drop function public._member_has_permission(uuid, uuid, text)$d$ else '' end
$$;
-- The migration's preflight as the CLI recorded it (found by its dollar tag),
-- run after p_prep inside a subtransaction that is ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:' and its message.
create function pg_temp.try_pre(p_prep text) returns text language plpgsql as $$
declare v_stmt text; v_state text; v_msg text; v_hint text;
begin
  select string_agg(st, E';\n') into v_stmt
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where position('$cae_pre$' in st) > 0;
  if v_stmt is null then
    return 'the assignee rule preflight is not recorded';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_stmt;
    raise exception using errcode = 'XXCAE', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXCAE' then
    return 'ok';
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- As the manager: assign count p_count to p_who; the assignee read back.
create function pg_temp.assign(p_count uuid, p_who uuid) returns text language sql immutable as $$
  select format('select (public.assign_cycle_count(%L, %L)).assigned_to::text', p_count, p_who)
$$;
create function pg_temp.force(p_count uuid, p_who uuid) returns text language sql immutable as $$
  select format('select (public.force_reassign_cycle_count(%L, %L, %L)).assigned_to::text', p_count, p_who, 'cover')
$$;
-- A direct write of the assignee; the assignee read back ('no row' when the
-- write changed nothing).
create function pg_temp.patch(p_count uuid, p_who uuid) returns text language sql immutable as $$
  select format('with u as (update public.cycle_counts set assigned_to = %L where id = %L returning assigned_to)
                 select coalesce((select coalesce(assigned_to::text, ''null'') from u), ''no row'')', p_who, p_count)
$$;
-- A persona's line in the options read for a scope: 'k=reason' or 'k=ok'.
create function pg_temp.options(p_args text) returns text language sql immutable as $$
  select format('select string_agg(pg_temp.lbl(o.user_id::text) || ''='' || coalesce(o.blocked, ''ok''), '' ''
                                   order by pg_temp.lbl(o.user_id::text))
                   from public.cycle_count_assignee_options(%s) o', p_args)
$$;
-- As the manager: set the request's local owner to p_who; the owner read back.
create function pg_temp.set_owner(p_who uuid) returns text language sql immutable as $$
  select format('with u as (update public.maintenance_requests set local_owner_user_id = %L
                             where id = %L returning local_owner_user_id)
                 select local_owner_user_id::text from u', p_who, '52400000-0000-0000-0000-000000000401')
$$;
-- A rental of one unit to borrower p_who (null for one who is not a
-- member); 'created' when it returns an id.
create function pg_temp.rent(p_who uuid) returns text language sql immutable as $$
  select format('select case when public.create_rental(%L, %L, %L, null, now() + interval ''3 days'', null,
                                                       %L::jsonb) is not null then ''created'' end',
                '52400000-0000-0000-0000-0000000000d1', p_who, 'Borrower',
                '[{"item_id": "52400000-0000-0000-0000-0000000000e4", "quantity": 1}]')
$$;

-- ══ A. assign_cycle_count on a one-warehouse count, per persona ═══════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :st1)), 'st1',
  'A1: staff of the count''s warehouse is assigned');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :own)) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :adm)) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :mgr)) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :s12)),
  'own adm mgr s12',
  'A2: the owner, an admin, a manager and staff of both warehouses are assigned');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :st2)),
  'P0001:no_warehouse_access:invalid_assignee',
  'A3: staff of another warehouse of the organization is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :stn)),
  'P0001:no_warehouse_access:invalid_assignee',
  'A4: staff of no warehouse is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :vw1)),
  'P0001:view_only:invalid_assignee',
  'A5: a viewer of the warehouse is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :vwa)),
  'P0001:view_only:invalid_assignee',
  'A6: a viewer granted stock:adjust is refused (recording asks staff or above)');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :sna)),
  'P0001:no_stock_adjust:invalid_assignee',
  'A7: staff of the warehouse with stock:adjust switched off is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :mg2)),
  'P0001:no_stock_adjust:invalid_assignee',
  'A8: a manager with stock:adjust switched off is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :dis)),
  'P0001:disabled:invalid_assignee',
  'A9: a disabled account is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :exp)),
  'P0001:act_as:invalid_assignee',
  'A10: an act-as seat that has ended is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :liv)),
  'P0001:act_as:invalid_assignee',
  'A11: an act-as seat that has not ended is refused too');
select is(pg_temp.value('authenticated', :own, pg_temp.assign(:c1, :st2)) || ' '
          || pg_temp.value('authenticated', :adm, pg_temp.assign(:c1, :vw1)),
  'P0001:no_warehouse_access:invalid_assignee P0001:view_only:invalid_assignee',
  'A12: the owner and an admin are held to the same rule as a manager');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :gon)),
  'P0001:-:invalid_assignee',
  'A13: an account with no membership (a removed member) is refused as before, with no HINT');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :pnd)),
  'P0001:-:invalid_assignee',
  'A14: a member whose invitation is not accepted is refused as before, with no HINT');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :xb)),
  'P0001:-:invalid_assignee',
  'A15: a member of another organization is refused as before, with no HINT');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:cv, :st1)), 'st1',
  'A16: a count assigned to a viewer before this rule can be assigned to someone who can count it');

-- ══ B. force_reassign_cycle_count ═════════════════════════════════════════
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.force(:c1, w.id)), E'\n' order by w.k)
     from who w),
  E'adm=adm\n'
  'dis=P0001:disabled:invalid_assignee\n'
  'exp=P0001:act_as:invalid_assignee\n'
  'gon=P0001:-:invalid_assignee\n'
  'liv=P0001:act_as:invalid_assignee\n'
  'mg2=P0001:no_stock_adjust:invalid_assignee\n'
  'mgo=P0001:no_stock_adjust:invalid_assignee\n'
  'mgr=mgr\n'
  'own=own\n'
  'pnd=P0001:-:invalid_assignee\n'
  's12=s12\n'
  'sna=P0001:no_stock_adjust:invalid_assignee\n'
  'st1=st1\n'
  'st2=P0001:no_warehouse_access:invalid_assignee\n'
  'stn=P0001:no_warehouse_access:invalid_assignee\n'
  'vw1=P0001:view_only:invalid_assignee\n'
  'vwa=P0001:view_only:invalid_assignee\n'
  'xb=P0001:-:invalid_assignee',
  'B1: force_reassign_cycle_count gives every persona the answer assign_cycle_count gives');

-- ══ W. Across warehouses, and a line with no warehouse ════════════════════
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.assign(:c12, w.id)), ' ' order by w.k)
     from who w where w.k in ('mgr', 's12', 'st1', 'st2', 'stn')),
  'mgr=mgr s12=s12 st1=P0001:no_warehouse_access:invalid_assignee st2=P0001:no_warehouse_access:invalid_assignee '
  'stn=P0001:no_warehouse_access:invalid_assignee',
  'W1: a count with lines in two warehouses goes to a manager or to staff of both, not to staff of one');
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.assign(:cn, w.id)), ' ' order by w.k)
     from who w where w.k in ('adm', 'mgr', 'own', 's12', 'st1', 'mg2')),
  'adm=adm mg2=P0001:no_stock_adjust:invalid_assignee mgr=mgr own=own s12=P0001:needs_manager:invalid_assignee '
  'st1=P0001:needs_manager:invalid_assignee',
  'W2: a count with a line that has no warehouse goes only to a manager or above');

-- ══ E. Every earlier refusal is the one it was, and comes first ═══════════
select is(pg_temp.value('authenticated', :st1, pg_temp.assign(:c1, :vw1)) || ' '
          || pg_temp.value('authenticated', :st1, pg_temp.assign(:c1, :st1)),
  '42501:-:forbidden 42501:-:forbidden',
  'E1: a caller below manager is refused as forbidden whoever is named');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:cb, :vw1)) || ' '
          || pg_temp.value('authenticated', :xb, pg_temp.assign(:c1, :vw1)),
  'P0002:-:cycle_count_not_found P0002:-:cycle_count_not_found',
  'E2: another organization''s count is not found, whoever is named');
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:cd, :vw1)),
  'P0001:-:invalid_status_transition',
  'E3: a completed count answers invalid_status_transition before the assignee is looked at');
select is(pg_temp.value('authenticated', :mgo, pg_temp.assign(:c1, :vw1)) || ' '
          || pg_temp.value('authenticated', :mgo, pg_temp.force(:c1, :st2)),
  'P0002:-:cycle_count_not_found P0002:-:cycle_count_not_found',
  'E4: a manager who does not read the count is told it is not found, and nothing about the person named');

-- ══ T. The assignee guard on direct writes ════════════════════════════════
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.patch(:c1, w.id)), ' ' order by w.k)
     from who w where w.k in ('dis', 'exp', 'gon', 'sna', 'st2', 'vw1', 'xb')),
  'dis=P0001:disabled:invalid_assignee exp=P0001:act_as:invalid_assignee gon=P0001:not_member:invalid_assignee '
  'sna=P0001:no_stock_adjust:invalid_assignee st2=P0001:no_warehouse_access:invalid_assignee '
  'vw1=P0001:view_only:invalid_assignee xb=P0001:not_member:invalid_assignee',
  'T1: a manager''s direct write of the assignee is refused for the people the functions refuse');
select is(pg_temp.value('authenticated', :mgr, format(
            'with n as (insert into public.cycle_counts (organization_id, warehouse_id, scope, assigned_to)
                        values (%L, %L, ''warehouse'', %L) returning assigned_to)
             select assigned_to::text from n', :org, :w1, :st2)),
  'P0001:no_warehouse_access:invalid_assignee',
  'T2: a direct insert of a count naming staff of another warehouse is refused');
select is(pg_temp.value('authenticated', :mgr, pg_temp.patch(:c1, :st1)) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.patch(:cv, null)) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.patch(:cv, :vw1)) || ' '
          || pg_temp.value('authenticated', :mgr, format(
               'with n as (insert into public.cycle_counts (organization_id, warehouse_id, scope, assigned_to)
                           values (%L, %L, ''warehouse'', %L) returning assigned_to)
                select assigned_to::text from n', :org, :w1, :st1)),
  'st1 null vw1 st1',
  'T3: an eligible assignee, Unassigned, an unchanged assignee and an insert naming an eligible person pass');
select is(pg_temp.value(null, null, pg_temp.patch(:c1, :vw1)) || ' '
          || pg_temp.value('service_role', null, pg_temp.patch(:c1, :vw1)) || ' '
          || pg_temp.value('authenticated', :st1, pg_temp.patch(:c1, :st1)) || ' '
          || pg_temp.value('authenticated', :mgr, format(
               'with u as (update public.cycle_counts set notes = ''recount aisle 3'' where id = %L returning assigned_to)
                select assigned_to::text from u', :cv)),
  'vw1 vw1 no row vw1',
  'T4: the owner role and service_role are not policed, staff still change no row, and a write that does not name the assignee is untouched');

-- ══ O. The two reads ══════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, %L', :org, :c1))),
  'adm=ok dis=disabled mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok s12=ok sna=no_stock_adjust st1=ok '
  'st2=no_warehouse_access stn=no_warehouse_access vw1=view_only vwa=view_only',
  'O1: the options for a one-warehouse count: every accepted member who is not a seat, with the reason or ok');
select is(pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, null, array[%L, %L]::uuid[]', :org, :w1, :w2)))
          || E'\n' || pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, %L', :org, :c12)))
          || E'\n' || pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, %L', :org, :cn)))
          || E'\n' || pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, null, array[%L]::uuid[], true', :org, :w1))),
  E'adm=ok dis=disabled mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok s12=ok sna=no_stock_adjust '
  'st1=no_warehouse_access st2=no_warehouse_access stn=no_warehouse_access vw1=view_only vwa=view_only\n'
  'adm=ok dis=disabled mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok s12=ok sna=no_stock_adjust '
  'st1=no_warehouse_access st2=no_warehouse_access stn=no_warehouse_access vw1=view_only vwa=view_only\n'
  'adm=ok dis=disabled mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok s12=needs_manager sna=no_stock_adjust '
  'st1=needs_manager st2=needs_manager stn=needs_manager vw1=view_only vwa=view_only\n'
  'adm=ok dis=disabled mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok s12=needs_manager sna=no_stock_adjust '
  'st1=needs_manager st2=needs_manager stn=needs_manager vw1=view_only vwa=view_only',
  'O2: the options for two named warehouses equal those of the count that spans them, and those for a line with no warehouse equal the named form');
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, format(
            'select coalesce(public.cycle_count_assignee_block(%L, %L, %L), ''ok'')', :org, w.id, :c1)), ' ' order by w.k)
     from who w),
  'adm=ok dis=disabled exp=act_as gon=not_member liv=act_as mg2=no_stock_adjust mgo=no_stock_adjust mgr=ok own=ok '
  'pnd=not_member s12=ok sna=no_stock_adjust st1=ok st2=no_warehouse_access stn=no_warehouse_access vw1=view_only '
  'vwa=view_only xb=not_member',
  'O3: the one-member read gives every persona the reason the functions refuse with');
select is(
  pg_temp.value('authenticated', :st1, pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || pg_temp.value('authenticated', :vw1, format('select public.cycle_count_assignee_block(%L, %L, %L)', :org, :st1, :c1))
  || E'\n' || pg_temp.value('authenticated', :xb,  pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || pg_temp.value('authenticated', :dis, pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || pg_temp.value('authenticated', :exp, pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, %L', :org, :cb)))
  || E'\n' || pg_temp.value('authenticated', :mgr, format('select public.cycle_count_assignee_block(%L, %L, %L)', :org, :st1, :cb))
  || E'\n' || pg_temp.value('authenticated', :mgo, pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || pg_temp.value('authenticated', :mgr, pg_temp.options(format('%L, null, array[%L]::uuid[]', :org, :wb)))
  || E'\n' || pg_temp.value('authenticated', :mgr, format('select public.cycle_count_assignee_block(%L, %L, null, array[%L]::uuid[])', :org, :st1, :wb))
  || E'\n' || pg_temp.value('authenticated', null, pg_temp.options(format('%L, %L', :org, :c1)))
  || E'\n' || left(pg_temp.value('anon', null, pg_temp.options(format('%L, %L', :org, :c1))), 49)
  || E'\n' || left(pg_temp.value('anon', null, format('select public.cycle_count_assignee_block(%L, %L, %L)', :org, :st1, :c1)), 49),
  E'42501:-:forbidden\n'
  '42501:-:forbidden\n'
  '42501:-:forbidden\n'
  '42501:-:forbidden\n'
  '42501:-:forbidden\n'
  'P0002:-:cycle_count_not_found\n'
  'P0002:-:cycle_count_not_found\n'
  'P0002:-:cycle_count_not_found\n'
  '22023:-:invalid_warehouse\n'
  '22023:-:invalid_warehouse\n'
  '42501:-:unauthenticated\n'
  '42501:-:permission denied for function cycle_coun\n'
  '42501:-:permission denied for function cycle_coun',
  'O4: both reads refuse staff, a viewer, another organization''s member, a disabled manager and an ended seat (forbidden), another organization''s count and a count the caller does not read (not found), another organization''s warehouse, a caller with no user, and anon');

-- ══ H. has_permission for a named member ══════════════════════════════════
select is(
  (select replace(h.prosrc, 'auth.uid()', 'p_user_id') = m.prosrc
          and (select count(*) from regexp_matches(h.prosrc, 'auth\.uid\(\)', 'g')) = 2
     from pg_proc h, pg_proc m
    where h.oid = to_regprocedure('public.has_permission(uuid,text)')
      and m.oid = to_regprocedure('public._member_has_permission(uuid,uuid,text)')),
  true,
  'H1: _member_has_permission''s body is has_permission''s with auth.uid() replaced by the named member, and nothing else');
select is(
  (select string_agg(w.k || ':' || p.perm || '=' || public._member_has_permission(:org, w.id, p.perm)::text, ' '
                     order by w.k, p.perm)
     from who w, (values ('stock:adjust'), ('cycle_counts:read'), ('orders:approve'), ('no:such')) p(perm)),
  (select string_agg(w.k || ':' || p.perm || '='
                     || pg_temp.value('authenticated', w.id, format('select public.has_permission(%L, %L)::text', :org, p.perm)),
                     ' ' order by w.k, p.perm)
     from who w, (values ('stock:adjust'), ('cycle_counts:read'), ('orders:approve'), ('no:such')) p(perm)),
  'H2: for every persona and four permissions it answers what has_permission answers that persona');

-- ══ L. The rule equals what recording every line asks ═════════════════════
-- For each persona and each open count of A, as that persona through the
-- Data API role: record every line of the count (the count assigned to
-- them first, by the test superuser). The rule accepts exactly the people
-- for whom every line is written. The one exception, by design: a seat that
-- has not ended could record, and is not assigned.
select is(
  (select string_agg(c.k || ':' || w.k || '='
                     || (public._cycle_count_assignee_block(:org, w.id, s.o_warehouse_ids, s.o_unwarehoused) is null)::text,
                     ' ' order by c.k, w.k)
     from who w,
          (values ('c1', :c1::uuid), ('c12', :c12::uuid), ('cn', :cn::uuid)) c(k, id),
          lateral public._cycle_count_scope(c.id) s
    where w.k <> 'liv'),
  (select string_agg(c.k || ':' || w.k || '='
                     || (pg_temp.value('authenticated', w.id,
                           format('with u as (update public.cycle_count_lines set counted_quantity = 4
                                               where cycle_count_id = %L returning 1)
                                   select count(*)::text from u', c.id),
                           format('update public.cycle_counts set assigned_to = %L where id = %L', w.id, c.id))
                         = c.n)::text,
                     ' ' order by c.k, w.k)
     from who w,
          (values ('c1', :c1::uuid, '1'), ('c12', :c12::uuid, '2'), ('cn', :cn::uuid, '2')) c(k, id, n)
    where w.k <> 'liv'),
  'L1: for every persona and count shape, the rule accepts exactly those who can record every line of the count');
select is(pg_temp.value('authenticated', :st1,
            format('with u as (update public.cycle_count_lines set counted_quantity = 4
                                where cycle_count_id = %L returning 1) select count(*)::text from u', :c1),
            format('update public.cycle_counts set assigned_to = %L where id = %L', :st1, :c1))
          || ' ' || pg_temp.value('authenticated', :vw1,
            format('with u as (update public.cycle_count_lines set counted_quantity = 4
                                where cycle_count_id = %L returning 1) select count(*)::text from u', :cv)),
  '1 0',
  'L2: the comparison is real: staff of the warehouse record the line, the viewer a count was assigned to records none');

-- ══ D. A disabled account as local owner or member borrower ═══════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:dis)),
  '42501:-:That user is not an active member of this organization.',
  'D1: a disabled account is refused as a maintenance request''s local owner, in the guard''s existing words');
select is(pg_temp.value('authenticated', :mgr, pg_temp.rent(:dis)),
  '22023:-:borrower_not_member',
  'D2: a disabled account is refused as a member borrower (borrower_not_member)');

-- ══ C. Controls ═══════════════════════════════════════════════════════════
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.set_owner(w.id)), ' ' order by w.k)
     from who w where w.k in ('exp', 'gon', 'liv', 'pnd', 'st1', 'st2', 'vw1', 'xb')),
  'exp=42501:-:That user is not an active member of this organization. '
  'gon=42501:-:That user is not an active member of this organization. liv=liv '
  'pnd=42501:-:That user is not an active member of this organization. st1=st1 st2=st2 vw1=vw1 '
  'xb=42501:-:That user is not an active member of this organization.',
  'C1: as local owner, staff of any warehouse, a viewer and a live seat are still accepted; an ended seat, a pending invitation, a removed member and another organization''s member are still refused');
select is(
  (select string_agg(w.k || '=' || pg_temp.value('authenticated', :mgr, pg_temp.rent(w.id)), ' ' order by w.k)
     from who w where w.k in ('exp', 'gon', 'liv', 'pnd', 'st1', 'st2', 'vw1', 'xb'))
  || ' none=' || pg_temp.value('authenticated', :mgr, pg_temp.rent(null)),
  'exp=22023:-:borrower_not_member gon=22023:-:borrower_not_member liv=created pnd=22023:-:borrower_not_member '
  'st1=created st2=created vw1=created xb=22023:-:borrower_not_member none=created',
  'C2: as member borrower the same people are accepted and refused as before, and a borrower who is not a member still is');
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(null)) || ' '
          || pg_temp.value('authenticated', :st1, pg_temp.set_owner(:st1)) || ' '
          || pg_temp.value('authenticated', :st2, pg_temp.rent(:st1)),
  'null 42501:-:Only a maintenance manager can assign a local owner. 42501:-:forbidden',
  'C3: clearing the local owner works, and the caller checks of both functions are the ones they were');

-- ══ R. The restated bodies ════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || (md5(pg_temp.cae_strip(p.prosrc, f.tag)) = f.old_md5)::text
                     || '/' || (select count(*) from regexp_matches(p.prosrc, '-- ' || f.tag || E'(?=\n)', 'g'))::text,
                     ', ' order by f.k)
     from cae_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'assign=true/6, force=true/6, guard=true/2, rental=true/2',
  'R1: each body without its tagged lines is the body it replaced exactly (0513''s for the two assignment functions, 0509''s for the guard and create_rental)');
select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k)
     from cae_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  (select string_agg(f.k || '=' || f.new_md5, ', ' order by f.k) from cae_fn f),
  'R2: the new bodies (md5)');
select is(
  (select string_agg(f.k || '=' || (
            p.prosrc ~ E'  end if; +-- S101\n  -- The person assigned must be able to count every line of this count: +-- B93\n'
            and p.prosrc ~ E'\n  perform public\\._assert_cycle_count_assignee\\(v_count\\.id, p_user_id\\); +-- B93\n  update public\\.cycle_counts\n    set assigned_to           = p_user_id,')::text,
                     ', ' order by f.k)
     from cae_fn f join pg_proc p on p.oid = to_regprocedure(f.sig) where f.tag = 'B93'),
  'assign=true, force=true',
  'R3: the added block sits after every check the two functions had and immediately before the update');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || p.prosecdef::text || '/' || p.provolatile::text || '/'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || '/' || pg_get_userbyid(p.proowner) || '/'
                     || coalesce((select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text, '-') || '/'
                     || coalesce(md5(obj_description(p.oid, 'pg_proc')), '-'),
                     ', ' order by f.k)
     from cae_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'assign=true/v/search_path=public/postgres/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}/-, '
  'force=true/v/search_path=public/postgres/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}/-, '
  'guard=false/v/search_path=public/postgres/{postgres=X/postgres,service_role=X/postgres}/acf996a01784eff52b7e957a19f51f26, '
  'rental=true/v/search_path=public/postgres/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}/39816eacbbd8b1d4d981d912280adffc',
  'P1: for the four restated functions SECURITY mode, volatility, search_path, owner, EXECUTE and comment are unchanged');
select is(
  (select string_agg(v.sig || '=' || case when p.oid is null then 'missing' else
                       p.prosecdef::text || '/' || p.provolatile::text || '/'
                       || coalesce(array_to_string(p.proconfig, ';'), '') || '/' || pg_get_userbyid(p.proowner) || '/'
                       || coalesce((select string_agg(r, ',' order by r)
                                      from unnest(array['anon', 'authenticated', 'public', 'service_role']) r
                                     where has_function_privilege(r, p.oid, 'execute')), 'none') end,
                     E'\n' order by v.sig)
     from (values ('_member_has_permission(uuid,uuid,text)'),
                  ('_cycle_count_assignee_block(uuid,uuid,uuid[],boolean)'),
                  ('_cycle_count_scope(uuid)'),
                  ('_assert_cycle_count_assignee(uuid,uuid)'),
                  ('cycle_count_assignee_block(uuid,uuid,uuid,uuid[],boolean)'),
                  ('cycle_count_assignee_options(uuid,uuid,uuid[],boolean)'),
                  ('tg_cycle_counts_assignee_guard()')) v(sig)
     left join pg_proc p on p.oid = to_regprocedure('public.' || v.sig)),
  E'_assert_cycle_count_assignee(uuid,uuid)=true/s/search_path=public/postgres/none\n'
  '_cycle_count_assignee_block(uuid,uuid,uuid[],boolean)=true/s/search_path=public/postgres/none\n'
  '_cycle_count_scope(uuid)=true/s/search_path=public/postgres/none\n'
  '_member_has_permission(uuid,uuid,text)=true/s/search_path=public/postgres/none\n'
  'cycle_count_assignee_block(uuid,uuid,uuid,uuid[],boolean)=true/s/search_path=public/postgres/authenticated,service_role\n'
  'cycle_count_assignee_options(uuid,uuid,uuid[],boolean)=true/s/search_path=public/postgres/authenticated,service_role\n'
  'tg_cycle_counts_assignee_guard()=false/v/search_path=public/postgres/service_role',
  'P2: the four helpers are SECURITY DEFINER with no EXECUTE for any API role, the two reads are for authenticated and service_role only, and the guard is SECURITY INVOKER');
select is(
  (select string_agg(t.tgname || ' ' || t.tgenabled::text || ' ' || t.tgtype::text || ' '
                     || (select string_agg(a.attname, ',' order by a.attname) from pg_attribute a
                          where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[]))
                     || ' ' || t.tgfoid::regprocedure::text, ' | ' order by t.tgname)
     from pg_trigger t
    where t.tgrelid = 'public.cycle_counts'::regclass and not t.tgisinternal and t.tgname like 'trg_zz_%'
      and t.tgname <> 'trg_zz_cycle_counts_status_guard')
  || ' | after ' || (select max(t.tgname) from pg_trigger t
                      where t.tgrelid = 'public.cycle_counts'::regclass and not t.tgisinternal
                        and t.tgtype & 2 = 2 and t.tgname < 'trg_zz_cycle_counts_zz_assignee_guard'),
  -- 0536 adds the filtered count guard, also after the status guard.
  'trg_zz_cycle_counts_zz_assignee_guard O 23 assigned_to tg_cycle_counts_assignee_guard() | '
  'trg_zz_cycle_counts_zz_filter_guard O 23 filter_criteria,scope,warehouse_id tg_cycle_counts_filter_guard() | after trg_zz_cycle_counts_status_guard',
  'P3: the guards'' triggers (0524 assignee, 0536 filter): each row, before insert or update of their columns, enabled, firing after the status guard');

-- ══ Q. The preflight ══════════════════════════════════════════════════════
select ok(pg_temp.try_pre(null) like '55000:cae_pre:%drifted%already exists%',
  'Q1: the preflight refuses a second run (55000, hint cae_pre)');
select is(pg_temp.try_pre(pg_temp.pre(array['assign', 'force', 'guard', 'rental'], true)), 'ok',
  'Q2: the preflight passes on the state before this migration');
select ok((select v like '55000:cae_pre:%create_rental%drifted%'
                and v not like '%assign_cycle_count%' and v not like '%tg_maintenance_requests_guard%'
                and v not like '%already exists%'
             from pg_temp.try_pre(pg_temp.pre(array['assign', 'force', 'guard'], true)) v),
  'Q3: the preflight names a body that drifted, and only that one');

-- ══ X. Mutations ══════════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :vw1), pg_temp.pre(array['assign'])) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.assign(:c1, :st2), pg_temp.pre(array['assign'])) || ' '
          || pg_temp.value('authenticated', :mgr, pg_temp.force(:c1, :dis), pg_temp.pre(array['force'])),
  'vw1 st2 dis',
  'X1: without their tagged lines the two functions assign a viewer, staff of another warehouse and a disabled account again');
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:dis), pg_temp.pre(array['guard'])),
  'dis',
  'X2: the guard without its lines takes the disabled account as local owner again');
select is(pg_temp.value('authenticated', :mgr, pg_temp.rent(:dis), pg_temp.pre(array['rental'])),
  'created',
  'X3: create_rental without its lines takes the disabled account as borrower again');

-- ══ Z. Nothing leaked ═════════════════════════════════════════════════════
select is(
  (select string_agg(coalesce(pg_temp.lbl(c.assigned_to::text), 'none') || '/' || c.assignment_version::text, ' ' order by c.id)
     from public.cycle_counts c where c.organization_id in (:org, :orgb))
  || ' ' || (select count(*) from public.cycle_counts where organization_id in (:org, :orgb))::text
  || ' ' || (select coalesce(local_owner_user_id::text, 'none') from public.maintenance_requests where id = :mr)
  || ' ' || (select count(*) from public.rentals where organization_id = :org)::text
  || ' ' || (select count(*) from public.cycle_count_lines l join public.cycle_counts c on c.id = l.cycle_count_id
              where c.organization_id = :org and l.counted_quantity is not null)::text,
  'none/0 none/0 none/0 vw1/0 none/0 none/0 6 none 0 0',
  'Z1: every probe above was undone: no count assigned or added, no local owner, no rental, no line recorded');

select * from finish();
rollback;
