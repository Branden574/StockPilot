-- supabase/tests/0504_org_logo_own_storage.test.sql
-- pgTAP proof for 0504 (docket S18): an organization's logo link, written by
-- a signed-in person, is empty or names one file in that organization's own
-- folder of this project's logo bucket. The project's address is the one the
-- person's sign-in token was issued by (its iss claim, '<address>/auth/v1').
-- The service role, the database's own functions and links already stored
-- are not checked. Made-up data only; namespace 50400000; begin/rollback.

begin;

select plan(16);

\set orgA '\'50400000-0000-0000-0000-00000000000a\''
\set orgB '\'50400000-0000-0000-0000-00000000000b\''
\set adm  '\'50400000-0000-0000-0000-0000000000a1\''
\set own  '\'50400000-0000-0000-0000-0000000000a2\''
\set stf  '\'50400000-0000-0000-0000-0000000000a3\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:adm, 's18-adm@s18.test', '{}'::jsonb),
  (:own, 's18-own@s18.test', '{}'::jsonb),
  (:stf, 's18-stf@s18.test', '{}'::jsonb)
  on conflict (id) do nothing;
-- Organization B stores a link from before 0504 that is not its own folder.
insert into public.organizations (id, name, slug, logo_url) values
  (:orgA, 'S18 Org A', 's18-org-a', null),
  (:orgB, 'S18 Org B', 's18-org-b', 'https://elsewhere.example/old.png');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :adm, 'admin', now()),
  (:orgB, :own, 'owner', now()),
  (:orgA, :stf, 'staff', now());

-- One statement as p_uid (authenticated, token issued by p_iss), always
-- undone: 'ok:<rows>' or '<sqlstate>|<message>'.
create function pg_temp.as_(p_uid uuid, p_sql text, p_iss text default 'https://proj.example.test/auth/v1') returns text
language plpgsql as $$
declare v_state text; v_msg text; v_n bigint;
begin
  begin
    perform set_config('request.jwt.claims',
                       (jsonb_build_object('sub', p_uid, 'role', 'authenticated')
                        || case when p_iss is null then '{}'::jsonb else jsonb_build_object('iss', p_iss) end)::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XXS18', message = 'ok:' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXS18' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

create function pg_temp.set_logo(p_org uuid, p_url text) returns text language sql as $$
  select format('update public.organizations set logo_url = %L where id = %L', p_url, p_org);
$$;

\set refused '42501|The logo must be a file in this organization''s own logo folder.'

-- == Refused ===============================================================
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://elsewhere.example/logo.png')),
  :'refused',
  'L1: an admin cannot point the logo at another address');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000b/logo-1.png')),
  :'refused',
  'L2: nor at another organization''s logo folder');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://other.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1.png')),
  :'refused',
  'L3: nor at the same folder on another host');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/item-images/50400000-0000-0000-0000-00000000000a/logo-1.png')),
  :'refused',
  'L4: nor at another bucket');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/sub/logo-1.png'))
  || ' / ' ||
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/../x/logo-1.png'))
  || ' / ' ||
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1.png?x=1')),
  :'refused' || ' / ' || :'refused' || ' / ' || :'refused',
  'L5: nor at a nested path, a path that steps out of the folder, or a link with a query');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1.png'), null),
  :'refused',
  'L6: a token without an issuer gives no project address: refused');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1.png'), 'supabase'),
  :'refused',
  'L7: nor does an issuer that is not an Auth address');
select is(
  pg_temp.as_(:own, pg_temp.set_logo(:orgB, 'https://elsewhere.example/new.png')),
  :'refused',
  'L8: a stored link from before 0504 does not let a new outside link in');

-- == Allowed ===============================================================
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'https://proj.example.test/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1733270400000.png')),
  'ok:1',
  'A1: the organization''s own logo file, as the app saves it, is accepted');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, 'http://127.0.0.1:54321/storage/v1/object/public/org-logos/50400000-0000-0000-0000-00000000000a/logo-1.webp'),
              'http://127.0.0.1:54321/auth/v1'),
  'ok:1',
  'A2: the address is the token''s issuer (the local stack''s here)');
select is(
  pg_temp.as_(:adm, pg_temp.set_logo(:orgA, null)),
  'ok:1',
  'A3: removing the logo is accepted');
select is(
  pg_temp.as_(:own, $q$update public.organizations set name = 'S18 Org B renamed' where id = '50400000-0000-0000-0000-00000000000b'$q$),
  'ok:1',
  'A4: a row whose stored link predates 0504 still saves other changes (the link is checked only when it changes)');
select is(
  pg_temp.as_(:stf, pg_temp.set_logo(:orgA, 'https://elsewhere.example/logo.png')),
  'ok:0',
  'A5: control: a staff member still changes no organization row (the update rule, unchanged)');
select lives_ok(
  $q$update public.organizations set logo_url = 'https://elsewhere.example/by-service.png' where id = '50400000-0000-0000-0000-00000000000a'$q$,
  'A6: the database''s own writers (not an API role) are not checked');

-- == Structure =============================================================
select is(
  (select string_agg(pg_get_triggerdef(t.oid), E'\n' order by t.tgname) from pg_trigger t
    where t.tgrelid = 'public.organizations'::regclass and t.tgname = 'organizations_logo_guard'),
  'CREATE TRIGGER organizations_logo_guard BEFORE INSERT OR UPDATE OF logo_url ON public.organizations FOR EACH ROW EXECUTE FUNCTION _guard_org_logo_url()',
  'S1: the guard fires BEFORE INSERT OR UPDATE OF logo_url, FOR EACH ROW');
select is(
  (select p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '-') || ':' || pg_get_userbyid(p.proowner)
          || ':' || (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text
     from pg_proc p where p.oid = to_regprocedure('public._guard_org_logo_url()')),
  'false:search_path=public:postgres:{postgres=X/postgres,service_role=X/postgres}',
  'S2: the guard''s function runs as the caller, pins search_path, and only service_role holds EXECUTE');

select * from finish();
rollback;
