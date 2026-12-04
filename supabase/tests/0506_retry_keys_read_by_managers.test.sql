-- supabase/tests/0506_retry_keys_read_by_managers.test.sql
-- pgTAP proof for 0506 (docket S104): an organization's retry-key rows
-- (idempotency_keys) are read through the Data API by its managers, admins
-- and owner only; staff and viewers read none, a member of another
-- organization reads none, and nobody signed out reads any. The two
-- functions that read the table as the caller already require a manager, and
-- the definer functions read it as their owner, so no app flow changes.
-- Made-up data only; namespace 50600000; begin/rollback.

begin;

select plan(9);

\set orgA '\'50600000-0000-0000-0000-00000000000a\''
\set orgB '\'50600000-0000-0000-0000-00000000000b\''
\set own  '\'50600000-0000-0000-0000-0000000000a1\''
\set mgr  '\'50600000-0000-0000-0000-0000000000a2\''
\set stf  '\'50600000-0000-0000-0000-0000000000a3\''
\set vwr  '\'50600000-0000-0000-0000-0000000000a4\''
\set mgB  '\'50600000-0000-0000-0000-0000000000a5\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 's104-own@s104.test', '{}'::jsonb),
  (:mgr, 's104-mgr@s104.test', '{}'::jsonb),
  (:stf, 's104-stf@s104.test', '{}'::jsonb),
  (:vwr, 's104-vwr@s104.test', '{}'::jsonb),
  (:mgB, 's104-mgb@s104.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S104 Org A', 's104-org-a'),
  (:orgB, 'S104 Org B', 's104-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner',   now()),
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :stf, 'staff',   now()),
  (:orgA, :vwr, 'viewer',  now()),
  (:orgB, :mgB, 'manager', now());
insert into public.idempotency_keys (organization_id, scope, key, request_hash, status) values
  (:orgA, 's104.test', 'k1', 'h1', 'completed'),
  (:orgA, 's104.test', 'k2', 'h2', 'in_progress'),
  (:orgB, 's104.test', 'k3', 'h3', 'completed');

-- The rows of orgA and orgB p_uid reads (role p_role), as 'A/B'.
create function pg_temp.reads(p_uid uuid, p_role text default 'authenticated') returns text language plpgsql as $$
declare v_out text;
begin
  begin
    perform set_config('request.jwt.claims',
                       case when p_uid is null then json_build_object('role', p_role)::text
                            else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
    perform set_config('role', p_role, true);
    select (select count(*) from public.idempotency_keys where organization_id = '50600000-0000-0000-0000-00000000000a')::text
           || '/' ||
           (select count(*) from public.idempotency_keys where organization_id = '50600000-0000-0000-0000-00000000000b')::text
      into v_out;
    raise exception using errcode = 'XX104', message = v_out;
  exception
    when sqlstate 'XX104' then null;
    when others then v_out := sqlstate || '|' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v_out;
end $$;

select is(pg_temp.reads(:stf), '0/0', 'K1: staff read none of their organization''s retry keys');
select is(pg_temp.reads(:vwr), '0/0', 'K2: viewers read none');
select is(pg_temp.reads(:own), '2/0', 'K3: control: the owner reads their organization''s, not another''s');
select is(pg_temp.reads(:mgr), '2/0', 'K4: control: a manager reads their organization''s');
select is(pg_temp.reads(:mgB), '0/1', 'K5: control: a manager of another organization reads only theirs');
select is(pg_temp.reads(null, 'anon'), '42501|permission denied for table idempotency_keys',
          'K6: control: signed out, the table is not readable at all');

select is(
  (select polname || '|' || polcmd::text || '|' || polroles::regrole[]::text || '|' || pg_get_expr(polqual, polrelid)
     from pg_policy where polrelid = 'public.idempotency_keys'::regclass and polname = 'idempotency_keys_select'),
  'idempotency_keys_select|r|{authenticated}|( SELECT has_org_role(idempotency_keys.organization_id, ''manager''::text) AS has_org_role)',
  'S1: the read rule: signed-in managers and above of the row''s organization');
select is(
  (select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.idempotency_keys'::regclass),
  'idempotency_keys_select,idempotency_keys_write',
  'S2: control: the table keeps its two rules');
select is(
  (select array_agg(a::text order by a::text) from pg_class c, unnest(c.relacl) a where c.oid = 'public.idempotency_keys'::regclass)::text,
  '{authenticated=arw/postgres,postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}',
  'S3: control: table privileges unchanged');

select * from finish();
rollback;
