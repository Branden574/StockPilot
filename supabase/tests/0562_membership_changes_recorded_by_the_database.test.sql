-- supabase/tests/0562_membership_changes_recorded_by_the_database.test.sql
-- pgTAP proof for the migration that records, in audit_logs and in the
-- transaction of the change, every change a signed-in member makes to a
-- membership (removal, delivery driver flag, all warehouses flag), to a
-- member's warehouse assignments and to a member's permission exceptions,
-- whichever client made it (docket S107). Every line states what the database
-- does with the migration applied. Made-up data only; namespace 62000000;
-- begin/rollback.
--
-- D.  Membership removal: one row per membership removed, a member leaving
--     included; the owner's row stays refused; nothing for a delete that
--     matches no row.
-- V.  Flags: the delivery driver flag and the all warehouses flag, one row
--     each; a save that changes nothing writes nothing; the role recorder of
--     the earlier migration still writes its one row.
-- W.  Who is recorded: the member's own role only. The service role, direct
--     SQL, a stored function running as its owner and every cascade
--     (organization, account, warehouse) leave no row of these recorders and
--     are never blocked.
-- A.  Warehouse assignments: one row per member per statement, with counts
--     and ids; stamps alone write nothing.
-- O.  Permission exceptions: one row per member per statement, with the
--     first fifty permission names and their state.
-- F.  The web's own row: the driver pair is folded (one row per change); the
--     role fold still works; rows of other events and rows the database did
--     not record are stored as sent.
-- X.  A change whose audit row cannot be written is refused and does not land.
-- P.  Posture: the triggers, the functions, their grants and comments.
-- Q.  The migration's preflight, post-check and lock prelude, replayed.
-- M.  Mutation controls: each guard cut inside an undone block lets the
--     write it guards through.
-- K.  Kept working.

begin;

select plan(88);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.audit_logs'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'62000000-0000-0000-0000-00000000000a\''
\set orgZ '\'62000000-0000-0000-0000-00000000000f\''
\set adm  '\'62000000-0000-0000-0000-0000000000a1\''
\set stf  '\'62000000-0000-0000-0000-0000000000a2\''
\set st2  '\'62000000-0000-0000-0000-0000000000a3\''
\set own  '\'62000000-0000-0000-0000-0000000000a4\''
\set st3  '\'62000000-0000-0000-0000-0000000000a5\''
\set st4  '\'62000000-0000-0000-0000-0000000000a6\''
\set zad  '\'62000000-0000-0000-0000-0000000000f1\''
\set zst  '\'62000000-0000-0000-0000-0000000000f2\''
\set mAdm '\'62000000-0000-0000-0000-000000000101\''
\set mStf '\'62000000-0000-0000-0000-000000000102\''
\set mSt2 '\'62000000-0000-0000-0000-000000000103\''
\set mOwn '\'62000000-0000-0000-0000-000000000104\''
\set mSt3 '\'62000000-0000-0000-0000-000000000105\''
\set mSt4 '\'62000000-0000-0000-0000-000000000106\''
\set whA  '\'62000000-0000-0000-0000-0000000000d1\''
\set whB  '\'62000000-0000-0000-0000-0000000000d2\''
\set whC  '\'62000000-0000-0000-0000-0000000000d3\''
\set whZ  '\'62000000-0000-0000-0000-0000000000d9\''

-- ══ Fixtures (by the superuser: past the member's rules, and not recorded) ═
insert into auth.users (id, email, raw_user_meta_data) values
  (:adm, 's107-adm@s107.test', '{}'::jsonb),
  (:stf, 's107-stf@s107.test', '{}'::jsonb),
  (:st2, 's107-st2@s107.test', '{}'::jsonb),
  (:own, 's107-own@s107.test', '{}'::jsonb),
  (:st3, 's107-st3@s107.test', '{}'::jsonb),
  (:st4, 's107-st4@s107.test', '{}'::jsonb),
  (:zad, 's107-zad@s107.test', '{}'::jsonb),
  (:zst, 's107-zst@s107.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S107 Org A', 's107-org-a'),
  (:orgZ, 'S107 Org Z', 's107-org-z');
insert into public.organization_members (id, organization_id, user_id, role, accepted_at, all_warehouses) values
  (:mAdm, :orgA, :adm, 'admin', now(), true),
  (:mStf, :orgA, :stf, 'staff', now(), false),
  (:mSt2, :orgA, :st2, 'staff', now(), false),
  (:mOwn, :orgA, :own, 'owner', now(), true),
  (:mSt3, :orgA, :st3, 'staff', now(), false),
  (:mSt4, :orgA, :st4, 'staff', now(), false),
  ('62000000-0000-0000-0000-000000000191', :orgZ, :zad, 'admin', now(), true),
  ('62000000-0000-0000-0000-000000000192', :orgZ, :zst, 'staff', now(), false);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'S107 Main',  'WH-S107A', 'active'),
  (:whB, :orgA, 'S107 Annex', 'WH-S107B', 'active'),
  (:whC, :orgA, 'S107 Dock',  'WH-S107C', 'active'),
  (:whZ, :orgZ, 'S107 Other', 'WH-S107Z', 'active');
insert into public.warehouses (organization_id, name, code, status)
  select :orgA, 'S107 Bulk ' || g, 'WH-S107-' || lpad(g::text, 2, '0'), 'active' from generate_series(1, 25) g;
insert into public.user_warehouse_assignments (id, organization_id, user_id, warehouse_id, is_primary) values
  ('62000000-0000-0000-0000-000000000201', :orgA, :stf, :whA, true),
  ('62000000-0000-0000-0000-000000000202', :orgA, :stf, :whB, false),
  ('62000000-0000-0000-0000-000000000203', :orgA, :st2, :whA, true),
  ('62000000-0000-0000-0000-000000000204', :orgZ, :zst, :whZ, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :stf, 'schedule:manage', true),
  (:orgA, :stf, 'items:export', false),
  (:orgZ, :zst, 'items:export', false);

-- A stored function that runs as its owner and writes all three tables: the
-- shape of the functions the app runs for a change that has its own records.
create function public.s107_probe_writer() returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000106';
  update public.organization_members set all_warehouses = true where id = '62000000-0000-0000-0000-000000000106';
  insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
    values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', '62000000-0000-0000-0000-0000000000d1', true);
  update public.user_warehouse_assignments set is_primary = false where user_id = '62000000-0000-0000-0000-0000000000a6';
  delete from public.user_warehouse_assignments where user_id = '62000000-0000-0000-0000-0000000000a6';
  insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
    values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', 'items:export', false);
  update public.user_permission_overrides set granted = true where user_id = '62000000-0000-0000-0000-0000000000a6';
  delete from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000a6';
  delete from public.organization_members where id = '62000000-0000-0000-0000-000000000106';
end $$;
grant execute on function public.s107_probe_writer() to authenticated;

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- p_prep as the test's own role, then p_sql as p_role (authenticated: p_uid;
-- service_role: no subject), then p_probe as the test's own role.
-- ALWAYS undone: the probe's text, or '<sqlstate>|<message>'.
create function pg_temp.as_(p_uid uuid, p_sql text, p_probe text, p_prep text default null, p_role text default 'authenticated')
returns text language plpgsql as $$
declare v_state text; v_msg text; v_probe text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claim.role', p_role, true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role, 'aal', 'aal1')::text, true);
    execute 'set local role ' || quote_ident(p_role);
    execute p_sql;
    execute 'reset role';
    execute p_probe into v_probe;
    raise exception using errcode = 'XXS07', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXS07' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

-- This recorder's audit rows for organization A, one line each:
-- '<user>|<event>|<entity>|<target>|<made_as>|<aal>'; p_like picks the events.
create function pg_temp.rows(p_like text) returns text language sql stable as $$
  select coalesce(string_agg(x, E'\n' order by x collate "C"), 'none') from (
    select coalesce(a.user_id::text, '-') || '|' || a.event || '|' || coalesce(a.metadata ->> 'entity_id', '-')
           || '|' || coalesce(a.metadata ->> 'target_user_id', '-')
           || '|' || coalesce(a.metadata ->> 'made_as', '-') || '|' || coalesce(a.metadata ->> 'aal', '-')
      from public.audit_logs a
     where a.organization_id = '62000000-0000-0000-0000-00000000000a'
       and a.metadata ->> 'source' = 'database' and a.event like p_like) t(x)
$$;
-- The number of database rows of these events (both organizations).
create function pg_temp.n(p_like text) returns bigint language sql stable as $$
  select count(*) from public.audit_logs a
   where a.organization_id in ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-00000000000f')
     and a.metadata ->> 'source' = 'database' and a.event like p_like
$$;
-- The number of rows of an event whatever their source (both organizations).
create function pg_temp.n_any(p_event text) returns bigint language sql stable as $$
  select count(*) from public.audit_logs a
   where a.organization_id in ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-00000000000f')
     and a.event = p_event
$$;
-- One field of the one row of an event (text), or 'none' / 'many'.
create function pg_temp.field(p_event text, p_path text[]) returns text language sql stable as $$
  select case count(*) when 0 then 'none' when 1 then coalesce(max(a.metadata #>> p_path), 'null') else 'many' end
    from public.audit_logs a
   where a.organization_id = '62000000-0000-0000-0000-00000000000a'
     and a.metadata ->> 'source' = 'database' and a.event = p_event
$$;
-- True when no database row of these events holds p_text anywhere.
create function pg_temp.clean(p_like text, p_text text) returns boolean language sql stable as $$
  select not exists (select 1 from public.audit_logs a
                      where a.organization_id in ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-00000000000f')
                        and a.metadata ->> 'source' = 'database' and a.event like p_like
                        and a.metadata::text like '%' || p_text || '%')
$$;

-- The statements the CLI recorded for the migration, by its name.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'membership_changes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'membership_changes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
-- A recorded block run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XXS07', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS07' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- Re-pinned by 0566: the permission guard trigger 0566 added to organization_members is dropped too, and the census below lists it.
-- The state before the migration, rebuilt in an undone subtransaction: the
-- recording triggers and the three functions gone and the fold trigger with
-- its first two events (a test may drop; the migration never does).
create function pg_temp.pre_state() returns text language plpgsql as $$
declare r record; v text := '';
begin
  for r in select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
            where t.tgname in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                               'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                               'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                               'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed')
              and not t.tgisinternal loop
    v := v || format('drop trigger %I on public.%I;', r.tgname, r.relname);
  end loop;
  v := v || 'drop trigger if exists trg_zz_organization_members_permission_guard on public.organization_members;';
  return v || 'drop function public.tg_record_member_change(); drop function public.tg_record_assignment_change();'
           || 'drop function public.tg_record_override_change();'
           || 'create or replace trigger zz_fold_app_copy before insert on public.audit_logs for each row '
           || 'when (new.event in (''user.role.changed'', ''organization.mfa_policy.changed'')) '
           || 'execute function public.tg_audit_logs_fold_app_copy();';
end $$;
-- The triggers of the four tables that are not this migration's, as the
-- preflight reads them (the census; RE-PIN here with the migration's census
-- when another migration adds, renames or removes one of them).
create function pg_temp.others() returns text language sql stable as $$
  select coalesce(string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname), '')
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
     and t.tgname not in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                          'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                          'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                          'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed')
     and c.relname in ('organization_members', 'user_warehouse_assignments', 'user_permission_overrides', 'audit_logs')
$$;
-- The web's own audit row, sent as the service role (its audit writer): the
-- statements to append to a member's change.
create function pg_temp.web_sql(p_event text, p_entity text, p_user text, p_before text, p_after text) returns text language sql as $$
  select format('set local role service_role; insert into public.audit_logs (organization_id, user_id, event, metadata) values (%L, %L, %L, jsonb_build_object(%L, %L, %L, %L, %L, %L::jsonb, %L, %L::jsonb))',
                '62000000-0000-0000-0000-00000000000a', p_user, p_event, 'entity_type', 'organization_member', 'entity_id', p_entity,
                'before', p_before, 'after', p_after)
$$;

select is(pg_temp.n('%'), 0::bigint, 'D0: the fixture, written by the superuser, leaves no row of these recorders');

-- ══ D. Membership removal ═════════════════════════════════════════════════
select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000103'$q$,
    $p$select pg_temp.rows('organization_member.%')$p$),
  '62000000-0000-0000-0000-0000000000a1|organization_member.row.deleted|62000000-0000-0000-0000-000000000103|62000000-0000-0000-0000-0000000000a3|authenticated|aal1',
  'D1: a membership an admin removes leaves one row: the admin, the membership, the member removed, made_as authenticated, the token''s aal');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000103'$q$,
    $p$select pg_temp.field('organization_member.row.deleted', '{before,role}') || '|' || pg_temp.field('organization_member.row.deleted', '{before,is_delivery_driver}')
              || '|' || pg_temp.field('organization_member.row.deleted', '{before,all_warehouses}') || '|' || pg_temp.field('organization_member.row.deleted', '{before,pending}')
              || '|' || pg_temp.field('organization_member.row.deleted', '{before,act_as_seat}') || '|' || pg_temp.field('organization_member.row.deleted', '{after}')
              || '|' || pg_temp.field('organization_member.row.deleted', '{entity_type}') || '|' || pg_temp.field('organization_member.row.deleted', '{reason}')$p$),
  'staff|false|false|false|false|null|organization_member|null',
  'D2: the row holds the role, the two flags, whether the invitation was pending or an Act-as seat, no after');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000103'$q$,
    $p$select pg_temp.clean('organization_member.%', 's107-st2') || '|' || pg_temp.clean('organization_member.%', '@') || '|' || pg_temp.clean('organization_member.%', 'S107')$p$),
  'true|true|true',
  'D3: the row holds no address, no email and no name');

select is(
  pg_temp.as_(:st3, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000105'$q$,
    $p$select pg_temp.rows('organization_member.%')$p$),
  '62000000-0000-0000-0000-0000000000a5|organization_member.row.deleted|62000000-0000-0000-0000-000000000105|62000000-0000-0000-0000-0000000000a5|authenticated|aal1',
  'D4: a member who leaves (removes their own membership) is recorded, as the member');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000104'$q$,
    $p$select 'landed'$p$),
  '42501|cannot remove the owner via direct delete',
  'D5: the owner''s membership is still refused (the guard comes first)');
select is(
  pg_temp.as_(:adm, $q$do $d$ begin begin delete from public.organization_members where id = '62000000-0000-0000-0000-000000000104'; exception when insufficient_privilege then null; end; end $d$$q$,
    $p$select pg_temp.n('organization_member.%')::text$p$),
  '0',
  'D5b: and the refused removal leaves no row');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-0000000000ff'$q$,
    $p$select pg_temp.n('organization_member.%')::text$p$),
  '0',
  'D6: a delete that matches no membership writes no row');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id in ('62000000-0000-0000-0000-000000000102', '62000000-0000-0000-0000-000000000103', '62000000-0000-0000-0000-000000000106')$q$,
    $p$select pg_temp.n('organization_member.%')::text$p$),
  '3',
  'D7: three memberships removed by one statement leave three rows, one each');

select is(
  pg_temp.as_(:zad, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000191'$q$,
    $p$select pg_temp.n('organization_member.%')::text$p$),
  '1',
  'D8: an admin of another organization removing their own membership there is recorded in that organization');

-- ══ V. The flags ══════════════════════════════════════════════════════════
select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.rows('user.driver.%') || '#' || pg_temp.field('user.driver.marked', '{before}') || '>' || pg_temp.field('user.driver.marked', '{after}')$p$),
  '62000000-0000-0000-0000-0000000000a1|user.driver.marked|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1#{"is_delivery_driver": false}>{"is_delivery_driver": true}',
  'V1: marking a delivery driver leaves one row (the web''s event name) with the flag before and after');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = false where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.rows('user.driver.%')$p$,
    $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000102'$q$),
  '62000000-0000-0000-0000-0000000000a1|user.driver.unmarked|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1',
  'V2: unmarking leaves one unmarked row');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = false, all_warehouses = false where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.n('%')::text$p$),
  '0',
  'V3: a save that leaves both flags as they were writes no row');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set all_warehouses = true where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.rows('organization_member.all_warehouses.%') || '#' || pg_temp.field('organization_member.all_warehouses.changed', '{before}') || '>' || pg_temp.field('organization_member.all_warehouses.changed', '{after}')$p$),
  '62000000-0000-0000-0000-0000000000a1|organization_member.all_warehouses.changed|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1#{"all_warehouses": false}>{"all_warehouses": true}',
  'V4: a change of the all warehouses flag leaves one row with the flag before and after');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set role = 'viewer', is_delivery_driver = true, all_warehouses = true where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.rows('%')$p$),
  E'62000000-0000-0000-0000-0000000000a1|organization_member.all_warehouses.changed|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1\n'
  || E'62000000-0000-0000-0000-0000000000a1|user.driver.marked|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1\n'
  || '62000000-0000-0000-0000-0000000000a1|user.role.changed|62000000-0000-0000-0000-000000000102|62000000-0000-0000-0000-0000000000a2|authenticated|aal1',
  'V5: a role, the driver flag and the all warehouses flag changed together leave three rows, the role''s from the earlier recorder, once');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set role = 'viewer' where id = '62000000-0000-0000-0000-000000000102'$q$,
    $p$select pg_temp.n_any('user.role.changed')::text$p$),
  '1',
  'V6: a role change alone still leaves exactly one row');

select is(
  pg_temp.as_(:adm, $q$insert into public.organization_members (organization_id, user_id, role) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000f2', 'staff')$q$,
    $p$select 'landed'$p$),
  '42501|permission denied for table organization_members',
  'V7: adding a membership through the Data API stays refused (nothing is recorded because nothing lands)');

-- ══ W. Who is recorded ════════════════════════════════════════════════════
select is(
  pg_temp.as_(null, $q$update public.organization_members set is_delivery_driver = true, all_warehouses = true where id = '62000000-0000-0000-0000-000000000105';
                       delete from public.organization_members where id = '62000000-0000-0000-0000-000000000105'$q$,
    $p$select pg_temp.n('%')::text$p$, null, 'service_role'),
  '0',
  'W1: the service role''s flag changes and removals leave no row of these recorders');

select is(
  pg_temp.as_(null, $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', '62000000-0000-0000-0000-0000000000d1', true), ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', '62000000-0000-0000-0000-0000000000d2', false);
                       update public.user_warehouse_assignments set is_primary = false where user_id = '62000000-0000-0000-0000-0000000000a6';
                       delete from public.user_warehouse_assignments where user_id = '62000000-0000-0000-0000-0000000000a6';
                       insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', 'items:export', true);
                       update public.user_permission_overrides set granted = false where user_id = '62000000-0000-0000-0000-0000000000a6';
                       delete from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000a6'$q$,
    $p$select pg_temp.n('%')::text$p$, null, 'service_role'),
  '0',
  'W2: the service role''s assignment and exception inserts, updates and deletes leave no row of these recorders');

select is(
  pg_temp.as_(:adm, $q$select public.s107_probe_writer()$q$, $p$select pg_temp.n('%')::text$p$),
  '0',
  'W3: a stored function that runs as its owner and writes the three tables leaves no row of these recorders');

select is(
  pg_temp.as_(null, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000105';
                       delete from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000a2' and permission = 'items:export'$q$,
    $p$select pg_temp.n('%')::text$p$, null, 'postgres'),
  '0',
  'W4: direct SQL by the owner writes freely and leaves no row of these recorders');

select is(
  pg_temp.as_(null, $q$delete from public.warehouses where id = '62000000-0000-0000-0000-0000000000d2'$q$,
    $p$select (select count(*) from public.user_warehouse_assignments where warehouse_id = '62000000-0000-0000-0000-0000000000d2')::text || ':' || pg_temp.n('%')::text$p$, null, 'postgres'),
  '0:0',
  'W5: a warehouse that is deleted takes its assignments with it, and the cascade writes no row and is not blocked');

select is(
  pg_temp.as_(null, $q$delete from auth.users where id = '62000000-0000-0000-0000-0000000000a2'$q$,
    $p$select ((select count(*) from public.organization_members where user_id = '62000000-0000-0000-0000-0000000000a2')
             + (select count(*) from public.user_warehouse_assignments where user_id = '62000000-0000-0000-0000-0000000000a2')
             + (select count(*) from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000a2'))::text
             || ':' || pg_temp.n('%')::text$p$, null, 'postgres'),
  '0:0',
  'W6: deleting an account that holds a membership, assignments and exceptions works, takes them all with it and writes no row of these recorders');

-- ══ A. Warehouse assignments ══════════════════════════════════════════════
select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1', true),
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d3', false)$q$,
    $p$select pg_temp.rows('user_warehouse_assignment.%') || '#' || pg_temp.field('user_warehouse_assignment.row.created', '{after,count}')
              || '#' || pg_temp.field('user_warehouse_assignment.row.created', '{after,warehouse_ids}')
              || '#' || pg_temp.field('user_warehouse_assignment.row.created', '{before}') || '#' || pg_temp.field('user_warehouse_assignment.row.created', '{warehouse_id}')$p$),
  '62000000-0000-0000-0000-0000000000a1|user_warehouse_assignment.row.created|62000000-0000-0000-0000-0000000000a5|62000000-0000-0000-0000-0000000000a5|authenticated|aal1#2#["62000000-0000-0000-0000-0000000000d1", "62000000-0000-0000-0000-0000000000d3"]#null#null',
  'A1: two assignments added by one statement leave one row for the member: the count and both warehouse ids, no before, no single warehouse');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1', true)$q$,
    $p$select pg_temp.field('user_warehouse_assignment.row.created', '{warehouse_id}')$p$,
    null),
  '62000000-0000-0000-0000-0000000000d1',
  'A2: one assignment names its warehouse');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
         select '62000000-0000-0000-0000-00000000000a', u, '62000000-0000-0000-0000-0000000000d3', false
           from (values ('62000000-0000-0000-0000-0000000000a5'::uuid), ('62000000-0000-0000-0000-0000000000a6'::uuid)) v(u)$q$,
    $p$select pg_temp.n('user_warehouse_assignment.row.created')::text$p$),
  '2',
  'A3: assignments for two members in one statement leave two rows, one per member');

select is(
  pg_temp.as_(:adm,
    $q$update public.user_warehouse_assignments set is_primary = not is_primary where id = '62000000-0000-0000-0000-000000000203'$q$,
    $p$select pg_temp.rows('user_warehouse_assignment.%') || '#' || pg_temp.field('user_warehouse_assignment.row.changed', '{changed_keys}')
              || '#' || pg_temp.field('user_warehouse_assignment.row.changed', '{warehouse_id}')$p$),
  '62000000-0000-0000-0000-0000000000a1|user_warehouse_assignment.row.changed|62000000-0000-0000-0000-0000000000a3|62000000-0000-0000-0000-0000000000a3|authenticated|aal1#["is_primary"]#62000000-0000-0000-0000-0000000000d1',
  'A4: a change of the primary flag leaves one row naming is_primary');

select is(
  pg_temp.as_(:adm,
    $q$update public.user_warehouse_assignments set warehouse_id = '62000000-0000-0000-0000-0000000000d3' where id = '62000000-0000-0000-0000-000000000203'$q$,
    $p$select pg_temp.field('user_warehouse_assignment.row.changed', '{changed_keys}') || '#' || pg_temp.field('user_warehouse_assignment.row.changed', '{before,warehouse_ids}')
              || '#' || pg_temp.field('user_warehouse_assignment.row.changed', '{after,warehouse_ids}')$p$),
  '["warehouse_id"]#["62000000-0000-0000-0000-0000000000d1"]#["62000000-0000-0000-0000-0000000000d3"]',
  'A5: moving an assignment to another warehouse names warehouse_id with the warehouse before and after');

select is(
  pg_temp.as_(:adm,
    $q$update public.user_warehouse_assignments set assigned_at = now() + interval '1 day', is_primary = is_primary where id = '62000000-0000-0000-0000-000000000203'$q$,
    $p$select pg_temp.n('user_warehouse_assignment.%')::text$p$),
  '0',
  'A6: a stamp alone (assigned_at) writes no row');

select is(
  pg_temp.as_(:adm,
    $q$delete from public.user_warehouse_assignments where user_id = '62000000-0000-0000-0000-0000000000a3'$q$,
    $p$select pg_temp.rows('user_warehouse_assignment.%') || '#' || pg_temp.field('user_warehouse_assignment.row.deleted', '{before,count}')
              || '#' || pg_temp.field('user_warehouse_assignment.row.deleted', '{after}')$p$),
  '62000000-0000-0000-0000-0000000000a1|user_warehouse_assignment.row.deleted|62000000-0000-0000-0000-0000000000a3|62000000-0000-0000-0000-0000000000a3|authenticated|aal1#1#null',
  'A7: removing an assignment leaves one row with the count before and no after');

select is(
  pg_temp.as_(:adm,
    $q$delete from public.user_warehouse_assignments where user_id = '62000000-0000-0000-0000-0000000000ee';
       insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) select '62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1' where false;
       update public.user_warehouse_assignments set is_primary = true where user_id = '62000000-0000-0000-0000-0000000000ee'$q$,
    $p$select pg_temp.n('user_warehouse_assignment.%')::text$p$),
  '0',
  'A8: statements that touch no row (delete, insert, update) write no row');

select is(
  pg_temp.as_(:adm,
    $q$delete from public.user_warehouse_assignments where user_id in ('62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000a6')$q$,
    $p$select pg_temp.n('user_warehouse_assignment.row.deleted')::text || ':' || (select count(*) from public.user_warehouse_assignments where user_id in ('62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000a6'))::text$p$,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1', true), ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', '62000000-0000-0000-0000-0000000000d1', true)$q$),
  '2:0',
  'A9: one delete statement over two members leaves two rows');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
         select '62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', w.id, false
           from public.warehouses w where w.code like 'WH-S107-%'$q$,
    $p$select pg_temp.n('user_warehouse_assignment.row.created')::text || ':' || pg_temp.field('user_warehouse_assignment.row.created', '{after,count}')
              || ':' || jsonb_array_length((select a.metadata #> '{after,warehouse_ids}' from public.audit_logs a where a.event = 'user_warehouse_assignment.row.created' and a.metadata ->> 'entity_id' = '62000000-0000-0000-0000-0000000000a5'))::text$p$),
  '1:25:20',
  'A11: twenty-five assignments added by one statement leave one row: the count 25 and the first twenty warehouse ids');

select is(
  pg_temp.as_(:st3,
    $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1', true)$q$,
    $p$select 'landed'$p$),
  '42501|new row violates row-level security policy for table "user_warehouse_assignments"',
  'A10: a member who is not an admin still cannot add an assignment (refused, nothing recorded)');

-- ══ O. Permission exceptions ══════════════════════════════════════════════
select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false),
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'schedule:manage', false)$q$,
    $p$select pg_temp.rows('user_permission_override.%') || '#' || pg_temp.field('user_permission_override.row.created', '{after}')
              || '#' || pg_temp.field('user_permission_override.row.created', '{before}')$p$),
  '62000000-0000-0000-0000-0000000000a1|user_permission_override.row.created|62000000-0000-0000-0000-0000000000a5|62000000-0000-0000-0000-0000000000a5|authenticated|aal1#{"count": 2, "permissions": {"items:export": "deny", "schedule:manage": "deny"}}#{"count": 2, "permissions": {"items:export": "default", "schedule:manage": "default"}}',
  'O1: two restrictions added by one statement leave one row for the member: the permission names, deny after, default before');

select is(
  pg_temp.as_(:adm,
    $q$update public.user_permission_overrides set granted = true where user_id = '62000000-0000-0000-0000-0000000000a5' and permission = 'items:export'$q$,
    $p$select pg_temp.field('user_permission_override.row.changed', '{before}') || '>' || pg_temp.field('user_permission_override.row.changed', '{after}')$p$,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false), ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'schedule:manage', false)$q$),
  '{"count": 1, "permissions": {"items:export": "deny"}}>{"count": 1, "permissions": {"items:export": "allow"}}',
  'O2: lifting a restriction into a grant leaves one row naming the permission, deny before and allow after');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted, updated_at) values
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false, now() + interval '1 hour')
       on conflict (organization_id, user_id, permission) do update set granted = excluded.granted, updated_at = excluded.updated_at$q$,
    $p$select pg_temp.n('user_permission_override.%')::text$p$,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false)$q$),
  '0',
  'O3: an upsert that sets the same restriction again writes no row (updated_at alone)');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
         ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', true)
       on conflict (organization_id, user_id, permission) do update set granted = excluded.granted$q$,
    $p$select pg_temp.rows('user_permission_override.%') || '#' || pg_temp.field('user_permission_override.row.changed', '{after}')$p$,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false)$q$),
  '62000000-0000-0000-0000-0000000000a1|user_permission_override.row.changed|62000000-0000-0000-0000-0000000000a5|62000000-0000-0000-0000-0000000000a5|authenticated|aal1#{"count": 1, "permissions": {"items:export": "allow"}}',
  'O4: the web''s upsert that changes a restriction leaves one changed row (and no created row)');

select is(
  pg_temp.as_(:adm,
    $q$delete from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000a5'$q$,
    $p$select pg_temp.rows('user_permission_override.%') || '#' || pg_temp.field('user_permission_override.row.deleted', '{before}') || '>' || pg_temp.field('user_permission_override.row.deleted', '{after}')$p$,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false)$q$),
  '62000000-0000-0000-0000-0000000000a1|user_permission_override.row.deleted|62000000-0000-0000-0000-0000000000a5|62000000-0000-0000-0000-0000000000a5|authenticated|aal1#{"count": 1, "permissions": {"items:export": "deny"}}>{"count": 1, "permissions": {"items:export": "default"}}',
  'O5: removing a restriction leaves one row with deny before and default after');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
         select '62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', 'x:p' || lpad(g::text, 2, '0'), false from generate_series(1, 60) g$q$,
    $p$select pg_temp.n('user_permission_override.%')::text || ':' || pg_temp.field('user_permission_override.row.created', '{after,count}')
              || ':' || (select count(*) from public.audit_logs a, jsonb_object_keys(a.metadata #> '{after,permissions}') k where a.event = 'user_permission_override.row.created' and a.metadata ->> 'entity_id' = '62000000-0000-0000-0000-0000000000a6')::text$p$),
  '1:60:50',
  'O6: sixty restrictions added by one statement leave one row: the count 60 and the first fifty permission names');

select is(
  pg_temp.as_(:adm,
    $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a6', 'orders:manage_catalog_visibility', false)$q$,
    $p$select 'landed'$p$),
  '42501|This permission is managed by StockPilot support.',
  'O7: a permission that support manages stays refused (and nothing is recorded)');

select is(
  pg_temp.as_(:adm,
    $q$delete from public.user_permission_overrides where user_id = '62000000-0000-0000-0000-0000000000ee';
       update public.user_permission_overrides set granted = false where user_id = '62000000-0000-0000-0000-0000000000ee'$q$,
    $p$select pg_temp.n('user_permission_override.row.d%')::text || pg_temp.n('user_permission_override.row.c%')::text$p$),
  '00',
  'O8: statements that touch no exception row write no row');

-- ══ F. The web's own row ══════════════════════════════════════════════════
-- Each case changes the flag as the admin (the database records it), then
-- sends the web's own row as the service role, which is how the app writes.
select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000104'$q$ || '; '
      || pg_temp.web_sql('user.driver.marked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": false}', '{"is_delivery_driver": true}'),
    $p$select pg_temp.n_any('user.driver.marked')::text$p$),
  '1',
  'F1: the web''s own row for a driver change the database recorded is not stored: one row for the change');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000104'$q$ || '; '
      || pg_temp.web_sql('user.driver.marked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": false}', '{"is_delivery_driver": true}') || '; '
      || pg_temp.web_sql('user.driver.marked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": false}', '{"is_delivery_driver": true}'),
    $p$select pg_temp.n_any('user.driver.marked')::text$p$),
  '1',
  'F2: the same copy sent again (a retry) is not stored either and does not fail');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000104'$q$ || '; '
      || pg_temp.web_sql('user.driver.marked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a4', '{"is_delivery_driver": false}', '{"is_delivery_driver": true}'),
    $p$select pg_temp.n_any('user.driver.marked')::text$p$),
  '2',
  'F3: a copy whose actor differs from the recorded one is stored as sent');

select is(
  pg_temp.as_(:adm, pg_temp.web_sql('user.driver.unmarked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": true}', '{"is_delivery_driver": false}'),
    $p$select pg_temp.n_any('user.driver.unmarked')::text$p$),
  '1',
  'F4: a web row for a change the database did not record (none was made) is stored as sent');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000104'$q$ || '; '
      || pg_temp.web_sql('user.driver.unmarked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": true}', '{"is_delivery_driver": false}'),
    $p$select pg_temp.n_any('user.driver.unmarked')::text$p$),
  '1',
  'F5: the unmarked event is judged on its own: a copy for an unmarking is not mistaken for the marking''s record');

select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000103'$q$ || '; '
      || pg_temp.web_sql('user.deactivated', '62000000-0000-0000-0000-000000000103', '62000000-0000-0000-0000-0000000000a1', '{"role": "staff"}', '{}'),
    $p$select pg_temp.n_any('user.deactivated')::text || ':' || pg_temp.n_any('organization_member.row.deleted')::text$p$),
  '1:1',
  'F6: the web''s removal row is a different event: it is stored beside the database''s removal row, nothing of the web''s is dropped');

select is(
  pg_temp.as_(:adm, $q$update public.organization_members set role = 'viewer' where id = '62000000-0000-0000-0000-000000000102'$q$ || '; '
      || pg_temp.web_sql('user.role.changed', '62000000-0000-0000-0000-000000000102', '62000000-0000-0000-0000-0000000000a1', '{"role": "staff"}', '{"role": "viewer"}'),
    $p$select pg_temp.n_any('user.role.changed')::text$p$),
  '1',
  'F7: the role fold of the earlier migration still keeps one row per role change');

select is(
  pg_temp.as_(:adm, pg_temp.web_sql('user.warehouse.changed', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000a1', '{"allWarehouses": false}', '{"allWarehouses": true}') || '; '
      || pg_temp.web_sql('permissions.user_override', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000a1', 'null', 'null'),
    $p$select pg_temp.n_any('user.warehouse.changed')::text || ':' || pg_temp.n_any('permissions.user_override')::text$p$),
  '1:1',
  'F8: the web''s warehouse and permission rows are stored as sent');

-- ══ X. A change whose audit row cannot be written is refused ═════════════
select is(
  pg_temp.as_(:adm, $q$delete from public.organization_members where id = '62000000-0000-0000-0000-000000000105'$q$,
    $p$select 'landed'$p$,
    $q$alter table public.audit_logs add constraint s107_refuse check (event not like 'organization\_member.%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s107_refuse"',
  'X1: when the audit row cannot be written the removal is refused');
select is(
  pg_temp.as_(:adm, $q$do $d$ begin
                          begin delete from public.organization_members where id = '62000000-0000-0000-0000-000000000105';
                          exception when check_violation then null; end;
                        end $d$$q$,
    $p$select (select count(*) from public.organization_members where id = '62000000-0000-0000-0000-000000000105')::text$p$,
    $q$alter table public.audit_logs add constraint s107_refuse check (event not like 'organization\_member.%') not valid$q$),
  '1',
  'X2: and the membership is still there');
select is(
  pg_temp.as_(:adm, $q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', '62000000-0000-0000-0000-0000000000d1', true)$q$,
    $p$select 'landed'$p$,
    $q$alter table public.audit_logs add constraint s107_refuse check (event not like 'user\_warehouse\_assignment.%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s107_refuse"',
  'X3: the same for an assignment');
select is(
  pg_temp.as_(:adm, $q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('62000000-0000-0000-0000-00000000000a', '62000000-0000-0000-0000-0000000000a5', 'items:export', false)$q$,
    $p$select 'landed'$p$,
    $q$alter table public.audit_logs add constraint s107_refuse check (event not like 'user\_permission\_override.%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s107_refuse"',
  'X4: the same for a permission exception');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                       'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                       'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                       'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed')
      and not t.tgisinternal),
  'organization_members:trg_zz_record_member_flags_changed:17:O organization_members:trg_zz_record_member_removed:9:O user_permission_overrides:trg_zz_record_overrides_added:4:O user_permission_overrides:trg_zz_record_overrides_changed:16:O user_permission_overrides:trg_zz_record_overrides_removed:8:O user_warehouse_assignments:trg_zz_record_assignments_added:4:O user_warehouse_assignments:trg_zz_record_assignments_changed:16:O user_warehouse_assignments:trg_zz_record_assignments_removed:8:O',
  'P1: the three tables carry exactly the eight recording triggers (row or statement, insert, update or delete as named), all enabled');

select is(
  pg_temp.others(),
  'audit_logs:zz_fold_app_copy:7:O audit_logs:zzz_deleted_users_ins:7:O audit_logs:zzz_deleted_users_upd:19:O organization_members:organization_members_role_guard:31:O organization_members:trg_organization_members_release_open_work:9:O organization_members:trg_zz_forget_draw_scope:60:O organization_members:trg_zz_organization_members_added_by_server:7:O organization_members:trg_zz_organization_members_permission_guard:19:O organization_members:trg_zz_record_member_role_change:17:O user_permission_overrides:trg_zz_platform_managed_permission_guard:31:O user_warehouse_assignments:trg_zz_forget_draw_scope:60:O',
  'P2: the other triggers of the four tables are as before (the census; RE-PIN here with the migration''s census)');

select is(
  (select count(*)::int from pg_trigger t
    where t.tgname in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                       'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                       'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                       'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed')
      and pg_get_triggerdef(t.oid) like '%CURRENT_USER = ''authenticated''::name%'),
  8,
  'P3: every recording trigger runs only when the statement''s own role is authenticated');

select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ' ' order by t.tgname) from pg_trigger t
    where t.tgrelid = 'public.audit_logs'::regclass and not t.tgisinternal),
  'zz_fold_app_copy:O zzz_deleted_users_ins:O zzz_deleted_users_upd:O',
  'P4: audit_logs carries the same three triggers by name');

select is(
  (select substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) EXECUTE') from pg_trigger t
    where t.tgrelid = 'public.audit_logs'::regclass and t.tgname = 'zz_fold_app_copy'),
  '(new.event = ANY (ARRAY[''user.role.changed''::text, ''organization.mfa_policy.changed''::text, ''user.driver.marked''::text, ''user.driver.unmarked''::text]))',
  'P4b: the fold trigger judges the four events, and only those');

select is(
  (select md5(prosrc) from pg_proc where oid = 'public.tg_audit_logs_fold_app_copy()'::regprocedure) || '/'
  || (select md5(prosrc) from pg_proc where oid = 'public.tg_record_member_role_change()'::regprocedure),
  '40649a4104e742a7279becac17be93e0/01c462764e39a56b9b7fd5a7490e5cfd',
  'P4c: the earlier migration''s two functions are untouched');

select is(
  (select string_agg(p.proname || ':' || pg_get_userbyid(p.proowner) || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '')
                     || ':' || (has_function_privilege('public', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')
                                or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))::text
                     || ':' || (obj_description(p.oid, 'pg_proc') is not null)::text, ' ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_record_member_change', 'tg_record_assignment_change', 'tg_record_override_change')),
  'tg_record_assignment_change:postgres:true:search_path="":false:true tg_record_member_change:postgres:true:search_path="":false:true tg_record_override_change:postgres:true:search_path="":false:true',
  'P5: the three recorders are owned by postgres, run as their owner with an empty search path, no API role (nor public) may execute them, and each carries a comment');

select is(
  (select count(*)::int from pg_trigger t
    where t.tgname like 'trg\_zz\_record\_%' and t.tgrelid in ('public.organization_members'::regclass, 'public.user_warehouse_assignments'::regclass, 'public.user_permission_overrides'::regclass)
      and obj_description(t.oid, 'pg_trigger') is not null),
  9,
  'P6: each recording trigger carries a comment (the earlier role recorder''s too)');

select is(
  (select count(*)::int from pg_proc p where p.proname in ('tg_record_member_change', 'tg_record_assignment_change', 'tg_record_override_change') and p.prosrc ~ '[0-9]{4}_'),
  0,
  'P7: no recorder''s body names a migration number');

select is(
  (select count(*)::int from pg_proc p where p.proname in ('tg_record_member_change', 'tg_record_assignment_change', 'tg_record_override_change')
      and p.prosrc ~* '(update|delete[[:space:]]+from)[[:space:]]+public\.audit_logs'),
  0,
  'P8: no recorder updates or deletes a stored audit row');

-- ══ Q. The migration's blocks, replayed ═══════════════════════════════════
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXS07', message = 'undo';
  exception when sqlstate 'XXS07' then
    null;
  end;
  return v;
end $$;

select is(
  pg_temp.mig_count('$s107_pre$')::text || '/' || pg_temp.mig_count('$s107_lock$')::text || '/' || pg_temp.mig_count('$s107_post$')::text,
  '1/1/1',
  'Q1: the recorded migration holds one preflight, one lock prelude and one post-check');
select is(
  pg_temp.mig_count('$s107_priv$')::text || '/' || pg_temp.try_block('$s107_priv$', null),
  '1/ok',
  'Q1b: the second preflight block (this role may call auth.uid() and auth.jwt()) is recorded once and passes');
select is(
  left(pg_temp.try_block('$s107_pre$', null), 15),
  '55000:s107_pre:',
  'Q2: a second run of the preflight stops (55000, hint s107_pre)');
select is(
  pg_temp.try_block('$s107_pre$', pg_temp.pre_state()),
  'ok',
  'Q3: on the state before the migration the preflight passes');
select is(
  left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'create function pg_temp.s107_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger s107_extra after update on public.user_permission_overrides for each row execute function pg_temp.s107_x()'), 15),
  '55000:s107_pre:',
  'Q4: a trigger the census does not know on one of the four tables stops the preflight');
select is(
  left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'alter table public.organization_members disable trigger trg_zz_organization_members_added_by_server'), 15),
  '55000:s107_pre:',
  'Q5: a disabled trigger of the census stops the preflight');
select is(
  left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'alter table public.user_permission_overrides rename column granted to granted_x'), 15),
  '55000:s107_pre:',
  'Q6: a missing column stops the preflight');
select is(
  left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'alter table public.audit_logs force row level security'), 15) || ' / '
  || left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'create policy s107_ins on public.audit_logs for insert with check (true)'), 15),
  '55000:s107_pre: / 55000:s107_pre:',
  'Q7: an audit_logs that is forced or has an insert rule stops the preflight');
select is(
  left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || $q$create or replace function public.tg_audit_logs_fold_app_copy() returns trigger language plpgsql security invoker set search_path = '' as $f$ begin return new; end $f$$q$), 15) || ' / '
  || left(pg_temp.try_block('$s107_pre$', pg_temp.pre_state() || 'create or replace trigger zz_fold_app_copy before insert on public.audit_logs for each row when (new.event in (''user.role.changed'')) execute function public.tg_audit_logs_fold_app_copy()'), 15),
  '55000:s107_pre: / 55000:s107_pre:',
  'Q7b: a fold function or fold trigger that is not the earlier migration''s stops the preflight');
select is(
  pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', pg_temp.others(), true)$q$),
  'ok',
  'Q8: the post-check passes on the migrated state, given the census the preflight saw');
select is(
  left(pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', 'x', true)$q$), 15) || ' / '
  || left(pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', pg_temp.others(), true); alter table public.organization_members disable trigger trg_zz_record_member_removed$q$), 15) || ' / '
  || left(pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', pg_temp.others(), true); alter function public.tg_record_member_change() set search_path = public$q$), 15) || ' / '
  || left(pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', pg_temp.others(), true); grant execute on function public.tg_record_override_change() to authenticated$q$), 15),
  '55000:s107_post / 55000:s107_post / 55000:s107_post / 55000:s107_post',
  'Q9: a changed census, a disabled recording trigger, a changed function setting and an executable recorder each stop the post-check');
select is(
  left(pg_temp.try_block('$s107_post$', $q$select set_config('s107.census', pg_temp.others(), true); create or replace trigger zz_fold_app_copy before insert on public.audit_logs for each row when (new.event in ('user.role.changed', 'organization.mfa_policy.changed')) execute function public.tg_audit_logs_fold_app_copy()$q$), 15),
  '55000:s107_post',
  'Q9b: a fold trigger that lost the driver events stops the post-check');
select is(
  pg_temp.locks_after(pg_temp.mig('$s107_lock$')),
  'public.audit_logs=ShareRowExclusiveLock, public.organization_members=ShareRowExclusiveLock, public.user_permission_overrides=ShareRowExclusiveLock, public.user_warehouse_assignments=ShareRowExclusiveLock',
  'Q10: the lock prelude takes the four tables SHARE ROW EXCLUSIVE and no other table lock of that strength');

-- ══ M. Mutation controls ══════════════════════════════════════════════════
select is(
  pg_temp.as_(null, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000106'$q$,
    $p$select pg_temp.n('user.driver.%')::text$p$,
    $q$create or replace trigger trg_zz_record_member_flags_changed after update on public.organization_members for each row when ((old.is_delivery_driver, old.all_warehouses) is distinct from (new.is_delivery_driver, new.all_warehouses)) execute function public.tg_record_member_change()$q$,
    'service_role'),
  '1',
  'M1: with the role test cut from the flags trigger, the service role''s change is recorded (W1 shows none with it)');
select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = is_delivery_driver where id = '62000000-0000-0000-0000-000000000106'$q$,
    $p$select pg_temp.n('user.driver.%')::text$p$,
    $q$create or replace trigger trg_zz_record_member_flags_changed after update on public.organization_members for each row when (current_user = 'authenticated') execute function public.tg_record_member_change()$q$),
  '0',
  'M2: with the column comparison cut from the flags trigger, a save that changes nothing still writes nothing, because the function writes only for a changed flag');
select is(
  pg_temp.as_(:adm, $q$update public.user_warehouse_assignments set assigned_at = now() + interval '1 day' where id = '62000000-0000-0000-0000-000000000201'$q$,
    $p$select pg_temp.n('user_warehouse_assignment.%')::text$p$,
    $q$create or replace function public.tg_record_assignment_change() returns trigger language plpgsql security definer set search_path = '' as $f$ begin insert into public.audit_logs (organization_id, event, metadata) select distinct n.organization_id, 'user_warehouse_assignment.row.changed', jsonb_build_object('source', 'database') from new_rows n; return null; end $f$$q$),
  '1',
  'M3: a recorder that does not compare the old and new rows records a stamp alone (A6 shows none with the comparison)');
select is(
  pg_temp.as_(:adm, $q$select public.s107_probe_writer()$q$, $p$select pg_temp.n('%')::text$p$,
    $q$create or replace trigger trg_zz_record_assignments_added after insert on public.user_warehouse_assignments referencing new table as new_rows for each statement execute function public.tg_record_assignment_change()$q$),
  '1',
  'M4: with the role test cut from an assignment trigger, the stored function''s insert is recorded (W3 shows none with it)');
select is(
  pg_temp.as_(:adm, $q$update public.organization_members set is_delivery_driver = true where id = '62000000-0000-0000-0000-000000000104'$q$ || '; '
      || pg_temp.web_sql('user.driver.marked', '62000000-0000-0000-0000-000000000104', '62000000-0000-0000-0000-0000000000a1', '{"is_delivery_driver": false}', '{"is_delivery_driver": true}'),
    $p$select pg_temp.n_any('user.driver.marked')::text$p$,
    $q$create or replace trigger zz_fold_app_copy before insert on public.audit_logs for each row when (new.event in ('user.role.changed', 'organization.mfa_policy.changed')) execute function public.tg_audit_logs_fold_app_copy()$q$),
  '2',
  'M5: with the fold trigger back at its earlier events, the web''s driver row is stored beside the database''s (F1 shows one with the new list)');
select is(
  pg_temp.as_(null, $q$delete from public.organizations where id = '62000000-0000-0000-0000-00000000000f'$q$, $p$select 'deleted'$p$,
    $q$create or replace trigger trg_zz_record_member_removed after delete on public.organization_members for each row execute function public.tg_record_member_change()$q$, 'postgres'),
  'deleted',
  'M6: with the role test cut from the removal trigger, deleting an organization that holds members still works (the recorder writes nothing for a row whose organization is gone)');
select is(
  left(pg_temp.as_(null, $q$delete from public.organizations where id = '62000000-0000-0000-0000-00000000000f'$q$, $p$select 'deleted'$p$,
    $q$create or replace trigger trg_zz_record_member_removed after delete on public.organization_members for each row execute function public.tg_record_member_change();
       do $d$ begin execute replace(pg_get_functiondef('public.tg_record_member_change()'::regprocedure), 'and not exists (select 1 from public.organizations o where o.id = old.organization_id)', 'and false'); end $d$$q$, 'postgres'), 6),
  '23503|',
  'M7: with that guard cut as well, the same deletion is refused by the audit row''s foreign key (23503): the guard is what lets it through');
select is(
  pg_temp.as_(null, $q$delete from public.organizations where id = '62000000-0000-0000-0000-00000000000f'$q$, $p$select 'deleted'$p$,
    $q$create or replace trigger trg_zz_record_assignments_removed after delete on public.user_warehouse_assignments referencing old table as old_rows for each statement execute function public.tg_record_assignment_change();
       create or replace trigger trg_zz_record_overrides_removed after delete on public.user_permission_overrides referencing old table as old_rows for each statement execute function public.tg_record_override_change()$q$, 'postgres'),
  'deleted',
  'M8: with the role test cut from both statement deletion triggers, deleting an organization that holds assignments and exceptions still works (the join to the organization drops its rows)');

-- ══ K. Kept working: deletions that cascade ═══════════════════════════════
select lives_ok(
  $$ delete from public.organizations where id = '62000000-0000-0000-0000-00000000000f' $$,
  'K1: deleting an organization that holds members, assignments and exceptions still works');
select is(
  (select count(*)::int from public.organization_members where organization_id = '62000000-0000-0000-0000-00000000000f')
  + (select count(*)::int from public.user_warehouse_assignments where organization_id = '62000000-0000-0000-0000-00000000000f')
  + (select count(*)::int from public.user_permission_overrides where organization_id = '62000000-0000-0000-0000-00000000000f'),
  0,
  'K2: the organization''s rows went with it');
select is(
  pg_temp.as_(null, $q$delete from public.organizations where id = '62000000-0000-0000-0000-00000000000a'$q$,
    $p$select ((select count(*) from public.organization_members where organization_id = '62000000-0000-0000-0000-00000000000a')
             + (select count(*) from public.user_warehouse_assignments where organization_id = '62000000-0000-0000-0000-00000000000a')
             + (select count(*) from public.user_permission_overrides where organization_id = '62000000-0000-0000-0000-00000000000a'))::text
             || ':' || pg_temp.n('%')::text$p$, null, 'service_role'),
  '0:0',
  'K3: the server deleting an organization (the service role) works, its rows go with it and no row of these recorders is written');

select * from finish();
rollback;
