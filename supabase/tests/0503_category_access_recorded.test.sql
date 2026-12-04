-- supabase/tests/0503_category_access_recorded.test.sql
-- pgTAP proof for 0503 (docket S111): a change of category access writes
-- its own audit row, in the transaction of the change, whichever way it is
-- made: a direct write through the Data API (insert, delete, update) or
-- set_user_category_access. One row per grant given or taken away:
--   event         user.category_access.changed
--   user_id       the signed-in person (null for the service role)
--   metadata      entity_type user_category_assignment, entity_id the
--                 grant's id, target_user_id, category_id, before / after,
--                 source database, made_as, aal
-- set_user_category_access writes only the grants that change, so a
-- replace that keeps a grant leaves that grant (and its audit trail) alone.
-- A grant removed as the follow-on of deleting its category, its member or
-- its organization is not recorded here (that deletion is the event).
-- Made-up data only; namespace 53000000; begin/rollback.

begin;

select plan(12);

\set orgA '\'53000000-0000-0000-0000-00000000000a\''
\set orgZ '\'53000000-0000-0000-0000-00000000000f\''
\set mgr  '\'53000000-0000-0000-0000-0000000000a1\''
\set tgt  '\'53000000-0000-0000-0000-0000000000a2\''
\set gone '\'53000000-0000-0000-0000-0000000000a3\''
\set c1   '\'53000000-0000-0000-0000-0000000000c1\''
\set c2   '\'53000000-0000-0000-0000-0000000000c2\''
\set c3   '\'53000000-0000-0000-0000-0000000000c3\''
\set cZ   '\'53000000-0000-0000-0000-0000000000c9\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,  's111-mgr@s111.test',  '{}'::jsonb),
  (:tgt,  's111-tgt@s111.test',  '{}'::jsonb),
  (:gone, 's111-gone@s111.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S111 Org A', 's111-org-a'),
  (:orgZ, 'S111 Org Z', 's111-org-z');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr,  'manager', now()),
  (:orgA, :tgt,  'staff',   now()),
  (:orgA, :gone, 'staff',   now()),
  (:orgZ, :tgt,  'staff',   now());
insert into public.categories (id, organization_id, name) values
  (:c1, :orgA, 'S111 One'),
  (:c2, :orgA, 'S111 Two'),
  (:c3, :orgA, 'S111 Three'),
  (:cZ, :orgZ, 'S111 Zed');

-- Runs p_sql as p_uid (authenticated), then as the test's own role p_probe,
-- always undone: the probe's text, or '<sqlstate>|<message>'.
create function pg_temp.as_(p_uid uuid, p_sql text, p_probe text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_probe text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_uid::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    perform set_config('role', 'none', true);
    execute p_probe into v_probe;
    raise exception using errcode = 'XXS11', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXS11' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

-- The audit rows of this file's organizations, one line each, sorted:
-- '<user_id or ->|<event>|<category>|<before>|<after>|<source>|<made_as>|<aal>|<target>'.
-- Rows the test's own SQL writes (made_as direct) are left out unless p_all.
create function pg_temp.rows_text(p_all boolean default false) returns text language sql stable as $$
  select coalesce(string_agg(x, E'\n' order by x collate "C"), 'none') from (
    select coalesce(a.user_id::text, '-') || '|' || a.event || '|' || coalesce(a.metadata ->> 'category_id', '-')
           || '|' || coalesce(a.metadata -> 'before' ->> 'category_id', '-')
           || '|' || coalesce(a.metadata -> 'after' ->> 'category_id', '-')
           || '|' || coalesce(a.metadata ->> 'source', '-') || '|' || coalesce(a.metadata ->> 'made_as', '-')
           || '|' || coalesce(a.metadata ->> 'aal', '-') || '|' || coalesce(a.metadata ->> 'target_user_id', '-')
      from public.audit_logs a
     where a.organization_id in ('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-00000000000f')
       and a.event like 'user.category_access.%'
       and (p_all or a.metadata ->> 'made_as' is distinct from 'direct')) t(x)
$$;

-- Two grants held before each case: c1 and c2 for the target in A.
insert into public.user_category_assignments (organization_id, user_id, category_id, assigned_by, assigned_at) values
  (:orgA, :tgt, :c1, :mgr, '2026-01-01T00:00:00Z'),
  (:orgA, :tgt, :c2, :mgr, '2026-01-01T00:00:00Z');

select is(pg_temp.rows_text(true),
  '-|user.category_access.changed|53000000-0000-0000-0000-0000000000c1|-|53000000-0000-0000-0000-0000000000c1|database|direct|-|53000000-0000-0000-0000-0000000000a2' || E'\n' ||
  '-|user.category_access.changed|53000000-0000-0000-0000-0000000000c2|-|53000000-0000-0000-0000-0000000000c2|database|direct|-|53000000-0000-0000-0000-0000000000a2',
  'R0: grants written by direct SQL (the fixture) are recorded too, with no actor and made_as direct');

select is(
  pg_temp.as_(:mgr,
    $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values ('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000c3')$q$,
    'select pg_temp.rows_text()'),
  '53000000-0000-0000-0000-0000000000a1|user.category_access.changed|53000000-0000-0000-0000-0000000000c3|-|53000000-0000-0000-0000-0000000000c3|database|authenticated|aal1|53000000-0000-0000-0000-0000000000a2',
  'R1: a grant inserted through the Data API writes one audit row: the manager, the member, the category, after only');

select is(
  pg_temp.as_(:mgr,
    $q$delete from public.user_category_assignments where user_id = '53000000-0000-0000-0000-0000000000a2' and category_id = '53000000-0000-0000-0000-0000000000c1'$q$,
    'select pg_temp.rows_text()'),
  '53000000-0000-0000-0000-0000000000a1|user.category_access.changed|53000000-0000-0000-0000-0000000000c1|53000000-0000-0000-0000-0000000000c1|-|database|authenticated|aal1|53000000-0000-0000-0000-0000000000a2',
  'R2: a grant deleted through the Data API writes one audit row, before only');

select is(
  pg_temp.as_(:mgr,
    $q$update public.user_category_assignments set category_id = '53000000-0000-0000-0000-0000000000c3' where user_id = '53000000-0000-0000-0000-0000000000a2' and category_id = '53000000-0000-0000-0000-0000000000c1'$q$,
    'select pg_temp.rows_text()'),
  '53000000-0000-0000-0000-0000000000a1|user.category_access.changed|53000000-0000-0000-0000-0000000000c3|53000000-0000-0000-0000-0000000000c1|53000000-0000-0000-0000-0000000000c3|database|authenticated|aal1|53000000-0000-0000-0000-0000000000a2',
  'R3: a grant moved to another category through the Data API writes one audit row, before and after');

select is(
  pg_temp.as_(:mgr,
    $q$update public.user_category_assignments set assigned_at = now() where user_id = '53000000-0000-0000-0000-0000000000a2'$q$,
    'select pg_temp.rows_text()'),
  'none',
  'R4: an update that changes no member, category or organization writes no row');

select is(
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000a1', array['53000000-0000-0000-0000-0000000000c2', '53000000-0000-0000-0000-0000000000c3']::uuid[])$q$,
    'select pg_temp.rows_text()'),
  '53000000-0000-0000-0000-0000000000a1|user.category_access.changed|53000000-0000-0000-0000-0000000000c1|53000000-0000-0000-0000-0000000000c1|-|database|authenticated|aal1|53000000-0000-0000-0000-0000000000a2' || E'\n' ||
  '53000000-0000-0000-0000-0000000000a1|user.category_access.changed|53000000-0000-0000-0000-0000000000c3|-|53000000-0000-0000-0000-0000000000c3|database|authenticated|aal1|53000000-0000-0000-0000-0000000000a2',
  'R5: set_user_category_access from {c1, c2} to {c2, c3} writes two rows: c1 taken away, c3 given; c2 is not touched');

select is(
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000a1', array['53000000-0000-0000-0000-0000000000c2', '53000000-0000-0000-0000-0000000000c3']::uuid[])$q$,
    $p$select string_agg(category_id::text || '@' || to_char(assigned_at at time zone 'UTC', 'YYYY-MM-DD'), ',' order by category_id) from public.user_category_assignments where user_id = '53000000-0000-0000-0000-0000000000a2' and organization_id = '53000000-0000-0000-0000-00000000000a'$p$),
  '53000000-0000-0000-0000-0000000000c2@2026-01-01,53000000-0000-0000-0000-0000000000c3@' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'),
  'R6: the replace leaves the member exactly the list given; the grant kept keeps its date');

select is(
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000a1', null)$q$,
    $p$select (select count(*) from public.user_category_assignments where user_id = '53000000-0000-0000-0000-0000000000a2' and organization_id = '53000000-0000-0000-0000-00000000000a')
              || ':' || (select count(*) from public.audit_logs where organization_id = '53000000-0000-0000-0000-00000000000a' and event = 'user.category_access.changed' and metadata ->> 'made_as' = 'authenticated')$p$),
  '0:2',
  'R7: an empty list clears every grant of the member in that organization and records each');

select is(
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000a1', array['53000000-0000-0000-0000-0000000000c2', null]::uuid[])$q$,
    'select pg_temp.rows_text()')
  || ' / ' ||
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000a1', array['53000000-0000-0000-0000-0000000000c9']::uuid[])$q$,
    'select pg_temp.rows_text()'),
  '23502|null value in column "category_id" of relation "user_category_assignments" violates not-null constraint / '
  '42501|A category is not part of this organization.',
  'R8: a null element and another organization''s category are refused as before, and nothing is recorded');

-- Follow-on deletions: the member's account, the category, the organization.
select is(
  pg_temp.as_(:mgr, 'select 1',
    $p$select (select count(*) from (select 1 from public.user_category_assignments where user_id = '53000000-0000-0000-0000-0000000000a2') t)::text$p$),
  '2',
  'R9: (fixture) the member holds two grants');
select lives_ok(
  $$ do $d$ begin
       insert into public.user_category_assignments (organization_id, user_id, category_id) values
         ('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-0000000000a3', '53000000-0000-0000-0000-0000000000c1'),
         ('53000000-0000-0000-0000-00000000000f', '53000000-0000-0000-0000-0000000000a2', '53000000-0000-0000-0000-0000000000c9');
       delete from public.categories where id = '53000000-0000-0000-0000-0000000000c2';
       delete from auth.users where id = '53000000-0000-0000-0000-0000000000a3';
       delete from public.organizations where id = '53000000-0000-0000-0000-00000000000f';
     end $d$ $$,
  'R10: deleting a category, an account and an organization that hold grants still works');
select is(
  (select count(*)::int from public.audit_logs
    where organization_id in ('53000000-0000-0000-0000-00000000000a', '53000000-0000-0000-0000-00000000000f')
      and event = 'user.category_access.changed' and metadata -> 'before' is not null and metadata -> 'before' <> 'null'::jsonb),
  0,
  'R11: those follow-on removals write no category access row (the deletion is the event)');

select * from finish();
rollback;
