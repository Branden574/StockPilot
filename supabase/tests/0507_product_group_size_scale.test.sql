-- supabase/tests/0507_product_group_size_scale.test.sql
-- pgTAP proof for 0507: a product group names no size scale, a system scale
-- (no organization) or a scale of its own organization (the 0502 category
-- term, for product groups). An update may keep the scale the row already
-- stores, so a group saved earlier with another organization's scale still
-- saves other changes; changing the scale is checked. The scale is read under
-- the caller's own rules, so a scale the caller cannot see is refused like a
-- missing one. Each write runs as the person (authenticated) and is always
-- undone. Made-up data only; namespace 50700000; begin/rollback.

begin;

select plan(14);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.product_groups'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'50700000-0000-0000-0000-00000000000a\''
\set orgB '\'50700000-0000-0000-0000-00000000000b\''
\set mgr  '\'50700000-0000-0000-0000-0000000000a1\''
\set two  '\'50700000-0000-0000-0000-0000000000a2\''
\set vwr  '\'50700000-0000-0000-0000-0000000000a3\''
\set sA   '\'50700000-0000-0000-0000-0000000000d1\''
\set sB   '\'50700000-0000-0000-0000-0000000000d2\''
\set sSys '\'50700000-0000-0000-0000-0000000000d3\''
\set sB2  '\'50700000-0000-0000-0000-0000000000d4\''
\set gA   '\'50700000-0000-0000-0000-0000000000e1\''
\set gL   '\'50700000-0000-0000-0000-0000000000e2\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 'pg-mgr@pg.test', '{}'::jsonb),
  (:two, 'pg-two@pg.test', '{}'::jsonb),
  (:vwr, 'pg-vwr@pg.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'PG Org A', 'pg-org-a'),
  (:orgB, 'PG Org B', 'pg-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :two, 'manager', now()),
  (:orgB, :two, 'manager', now()),
  (:orgA, :vwr, 'viewer',  now());
insert into public.size_scales (id, organization_id, key, name, kind) values
  (:sA,   :orgA, 'pg-a',   'PG Scale A',  'custom'),
  (:sB,   :orgB, 'pg-b',   'PG Scale B',  'custom'),
  (:sSys, null,  'pg-sys', 'PG System',   'custom'),
  (:sB2,  :orgB, 'pg-b2',  'PG Scale B2', 'custom');
insert into public.product_groups (id, organization_id, name, group_key, size_scale_id) values
  (:gA, :orgA, 'PG Group A', 'pg-a', :sA);
-- A group saved before 0507 with another organization's scale (written here
-- by the test as the table's owner).
insert into public.product_groups (id, organization_id, name, group_key, size_scale_id) values
  (:gL, :orgA, 'PG Group legacy', 'pg-legacy', :sB);

create function pg_temp.as_(p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_n bigint;
begin
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XXPG7', message = 'ok:' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXPG7' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

\set rls '\'42501|new row violates row-level security policy for table "product_groups"\''

-- == Refused ===============================================================
select is(
  pg_temp.as_(:mgr, $q$insert into public.product_groups (organization_id, name, group_key, size_scale_id)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-x1', '50700000-0000-0000-0000-0000000000d2')$q$),
  :rls,
  'G1: a manager cannot save a new group with another organization''s scale');
select is(
  pg_temp.as_(:two, $q$insert into public.product_groups (organization_id, name, group_key, size_scale_id)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-x2', '50700000-0000-0000-0000-0000000000d2')$q$),
  :rls,
  'G2: nor a manager of both organizations (the scale belongs to the other one)');
select is(
  pg_temp.as_(:mgr, $q$update public.product_groups set size_scale_id = '50700000-0000-0000-0000-0000000000d2'
                       where id = '50700000-0000-0000-0000-0000000000e1'$q$),
  :rls,
  'G3: nor move a group to another organization''s scale');
select is(
  pg_temp.as_(:mgr, $q$update public.product_groups set size_scale_id = '50700000-0000-0000-0000-0000000000d4'
                       where id = '50700000-0000-0000-0000-0000000000e2'$q$),
  :rls,
  'G4: a legacy group cannot change to another outside scale either');
select is(
  pg_temp.as_(:mgr, $q$insert into public.product_groups (organization_id, name, group_key, size_scale_id)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-x3', '50700000-0000-0000-0000-0000000000ff')$q$),
  :rls,
  'G5: a scale that does not exist is refused the same way as another organization''s (no difference to read)');

-- == Allowed ===============================================================
select is(
  pg_temp.as_(:mgr, $q$insert into public.product_groups (organization_id, name, group_key, size_scale_id)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-ok1', '50700000-0000-0000-0000-0000000000d1')$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$insert into public.product_groups (organization_id, name, group_key, size_scale_id)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-ok2', '50700000-0000-0000-0000-0000000000d3')$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$insert into public.product_groups (organization_id, name, group_key)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-ok3')$q$),
  'ok:1 / ok:1 / ok:1',
  'A1: its own scale, a system scale and no scale are accepted');
select is(
  pg_temp.as_(:mgr, $q$update public.product_groups set size_scale_id = '50700000-0000-0000-0000-0000000000d3'
                       where id = '50700000-0000-0000-0000-0000000000e1'$q$),
  'ok:1',
  'A2: moving to a system scale is accepted');
select is(
  pg_temp.as_(:mgr, $q$update public.product_groups set name = 'PG legacy renamed', status = 'archived'
                       where id = '50700000-0000-0000-0000-0000000000e2'$q$),
  'ok:1',
  'A3: a legacy group keeps its stored scale and still saves other changes');
select is(
  pg_temp.as_(:mgr, $q$update public.product_groups set size_scale_id = '50700000-0000-0000-0000-0000000000d1'
                       where id = '50700000-0000-0000-0000-0000000000e2'$q$),
  'ok:1',
  'A4: a legacy group can move to its own organization''s scale');
select is(
  pg_temp.as_(:vwr, $q$insert into public.product_groups (organization_id, name, group_key)
                       values ('50700000-0000-0000-0000-00000000000a', 'x', 'pg-vwr')$q$),
  :rls,
  'A5: control: a viewer still saves no group (the rule''s other terms, unchanged)');

-- == Structure =============================================================
select is(
  (select p.prosecdef::text || ':' || p.provolatile::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '-')
          || ':' || pg_get_userbyid(p.proowner) || ':' || (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text
     from pg_proc p where p.oid = to_regprocedure('public.product_group_size_scale_allowed(uuid,uuid,uuid)')),
  'true:s:search_path=public:postgres:{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}',
  'S1: the rule helper is SECURITY DEFINER, stable, pins search_path, owned by postgres; EXECUTE for authenticated and service_role only');
select is(
  public.product_group_size_scale_allowed(:gA, :sA, :orgA),
  false,
  'S2: the helper answers false for someone who is not a member (here: no signed-in person)');
select ok(
  (select bool_and(position('product_group_size_scale_allowed(product_groups.id, product_groups.size_scale_id, product_groups.organization_id)'
                            in pg_get_expr(p.polwithcheck, p.polrelid)) > 0)
     from pg_policy p
    where p.polrelid = 'public.product_groups'::regclass and p.polname in ('product_groups_insert', 'product_groups_update'))
  and (select count(*) from pg_policy p
        where p.polrelid = 'public.product_groups'::regclass and p.polname in ('product_groups_insert', 'product_groups_update')) = 2,
  'S3: both write rules carry the scale term');
select is(
  (select count(*)::int from pg_policy p where p.polrelid = 'public.product_groups'::regclass),
  4,
  'S4: control: product_groups still has its four rules');

select * from finish();
rollback;
