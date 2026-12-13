-- supabase/tests/0551_logo_bucket_read_rule.test.sql
-- Proves migration 0551 (the logo bucket's read rule).
--
-- The org-logos bucket has one read rule, "org-logos admin read": it lets a member
-- who holds the admin role (or above) in the organization named by the first
-- folder of the object name read that folder's objects. A first folder that is
-- not a uuid is read by nobody and raises nothing. The three write rules
-- (insert, update, delete: admin of the folder's organization) are unchanged.
-- The bucket stays public, so a logo is still served by its public address.
--
-- PART K  (K1-K5)   Kept working: the owner, an admin, a live Act-as seat and
--                   the service role land every logo write shape the product
--                   uses (a new name, an upload over an existing name,
--                   an update, a removal) and read their own folder.
-- PART R  (R1-R9)   Refused: anon, a viewer, staff, a manager, a disabled
--                   admin, an expired Act-as seat, a non-member, and the
--                   admin of another organization read nothing of this
--                   folder; staff and the other organization's admin still
--                   write nothing.
-- PART N  (N1-N3)   Names whose first folder is not a uuid read as nothing and
--                   break no one's list; a capitalised uuid folder reads like
--                   the lower case one (the write rules cast it the same way).
-- PART O  (O1-O3)   Other buckets are untouched.
-- PART T  (T1-T5)   The rules as the catalog deparses them, the one-bucket
--                   form (INV-42), the helper, the bucket.
-- PART P  (P0-P10)  The migration's own preflight, replayed from the
--                   statements the CLI recorded.
-- PART A  (A1-A4)   The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X5)   Mutation controls: each term of the rule is the one that
--                   refuses (every mutant is built in an undone block).
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Fixtures as the test superuser; every attempt as an API role runs through
-- pg_temp.att inside a subtransaction that is always undone. Namespace
-- 76000000. Made-up data only. Run via `supabase test db` after a reset.

begin;
select plan(46);

\set orgA  '\'76000000-0000-4000-8000-00000000000a\''
\set orgB  '\'76000000-0000-4000-8000-00000000000b\''
\set u_own '\'76000000-0000-4000-8000-0000000000a1\''
\set u_adm '\'76000000-0000-4000-8000-0000000000a2\''
\set u_mgr '\'76000000-0000-4000-8000-0000000000a3\''
\set u_stf '\'76000000-0000-4000-8000-0000000000a4\''
\set u_vwr '\'76000000-0000-4000-8000-0000000000a5\''
\set u_dis '\'76000000-0000-4000-8000-0000000000a6\''
\set u_exp '\'76000000-0000-4000-8000-0000000000a7\''
\set u_liv '\'76000000-0000-4000-8000-0000000000a8\''
\set u_bdm '\'76000000-0000-4000-8000-0000000000b1\''
\set u_non '\'76000000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s76.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_mgr, :u_stf, :u_vwr, :u_dis, :u_exp, :u_liv, :u_bdm, :u_non]::uuid[])
       with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S76 Org A', 's76-org-a'), (:orgB, 'S76 Org B', 's76-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),  (:orgA, :u_adm, 'admin', now()),  (:orgA, :u_mgr, 'manager', now()),
  (:orgA, :u_stf, 'staff', now()),  (:orgA, :u_vwr, 'viewer', now()), (:orgA, :u_dis, 'admin', now()),
  (:orgB, :u_bdm, 'admin', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;

-- Objects: two in each organization's folder (one to read and change, one to
-- remove), one with a first folder that is not a uuid, one in another bucket.
insert into storage.objects (bucket_id, name) values
  ('org-logos', '76000000-0000-4000-8000-00000000000a/logo-1.png'),
  ('org-logos', '76000000-0000-4000-8000-00000000000a/logo-2.png'),
  ('org-logos', '76000000-0000-4000-8000-00000000000b/logo-1.png'),
  ('org-logos', '76000000-0000-4000-8000-00000000000b/logo-2.png'),
  ('org-logos', 'not-a-uuid/logo-1.png'),
  ('item-images', '76000000-0000-4000-8000-00000000000a/pic-1.png');

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('storage.allow_delete_query', 'true', true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS76X', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS76X' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- Short form: the rows, E for a refusal by the rule (42501), else ERR:<state>.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- What the caller reads of the bucket: the objects of a folder the rule lets
-- through (a plain select, as the Storage API's list is).
create function pg_temp.lst(p_as text, p_sub uuid, p_org text) returns text language plpgsql as $$
begin
  return pg_temp.sh(p_as, p_sub,
    format($q$select 1 from storage.objects where bucket_id = 'org-logos' and name like %L$q$, p_org || '/%'));
end $$;
-- The whole bucket as one list.
create function pg_temp.lst_all(p_as text, p_sub uuid) returns text language plpgsql as $$
begin
  return pg_temp.sh(p_as, p_sub, $q$select 1 from storage.objects where bucket_id = 'org-logos'$q$);
end $$;

-- The four write shapes of the logo flow in one organization's folder, joined
-- with '/': a new name (insert, returning the row as the API does), an upload
-- over an existing name (insert ... on conflict do update ... returning), an
-- update of an object, a removal.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org text) returns text language plpgsql as $$
begin
  return pg_temp.sh(p_as, p_sub, format($q$insert into storage.objects (bucket_id, name) values ('org-logos', %L) returning id$q$, p_org || '/logo-new.png'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into storage.objects (bucket_id, name) values ('org-logos', %L) on conflict (bucket_id, name) do update set updated_at = now() returning id$q$, p_org || '/logo-1.png'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'org-logos' and name = %L$q$, p_org || '/logo-1.png'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from storage.objects where bucket_id = 'org-logos' and name = %L$q$, p_org || '/logo-2.png'));
end $$;

-- One statement as p_as after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when sqlstate 'XS76X' then
    null;
  end;
  return v;
end $$;

-- The statement lst, lst_all and a read of one bucket's folder run.
create function pg_temp.q_lst(p_org text) returns text language sql as $$
  select format($q$select 1 from storage.objects where bucket_id = 'org-logos' and name like %L$q$, p_org || '/%')
$$;
create function pg_temp.q_all() returns text language sql as $$
  select $q$select 1 from storage.objects where bucket_id = 'org-logos'$q$
$$;

-- The rules that name the bucket as the catalog deparses them (search_path
-- pinned in an undone block, so the text does not depend on the session).
create function pg_temp.pols() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = 'storage.objects'::regclass
       and (pol.polname like 'org-logos%'
            or pg_get_expr(pol.polqual, pol.polrelid) like '%org-logos%'
            or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%org-logos%');
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when sqlstate 'XS76X' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'logo_bucket_read_rule' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'logo_bucket_read_rule' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS76X' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The recorded preflight with p_from replaced by p_to, run ALWAYS undone
-- (a mutant of the preflight's own pins): 'ok' or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_pre_with(p_prep text, p_from text, p_to text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    execute p_prep;
    execute replace(pg_temp.mig('$pre_s76$'), p_from, p_to);
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS76X' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the auth, storage and realtime tables
-- after p_sql, ALWAYS undone.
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
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when sqlstate 'XS76X' then
    null;
  end;
  return v;
end $$;

-- The bucket's rules as they stood before the migration, restated (the new
-- rule dropped first, so it also runs on the state after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists "org-logos admin read" on storage.objects;
drop policy if exists "org-logos public read" on storage.objects;
create policy "org-logos public read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'org-logos')
$p$
$f$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_own, :orgA) || ' ' || pg_temp.lst('authenticated', :u_own, :orgA),
  '1/1/1/1 2',
  'K1: the owner lands a new name, an upload over an existing name, an update and a removal, and reads the folder (2 objects)');
select is(pg_temp.shapes('authenticated', :u_adm, :orgA) || ' ' || pg_temp.lst('authenticated', :u_adm, :orgA),
  '1/1/1/1 2',
  'K2: an admin lands the same four write shapes and reads the folder');
select is(pg_temp.shapes('authenticated', :u_liv, :orgA) || ' ' || pg_temp.lst('authenticated', :u_liv, :orgA),
  '1/1/1/1 2',
  'K3: a live Act-as owner seat lands the same four write shapes and reads the folder');
select is(pg_temp.shapes('service_role', null, :orgA) || ' ' || pg_temp.lst_all('service_role', null),
  '1/1/1/1 5',
  'K4: the service role lands the same four write shapes and reads the whole bucket (5 objects)');
select is(pg_temp.shapes('authenticated', :u_bdm, :orgB) || ' ' || pg_temp.lst('authenticated', :u_bdm, :orgB),
  '1/1/1/1 2',
  'K5: the admin of another organization lands them in their own folder and reads it');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.lst('anon', null, :orgA) || '/' || pg_temp.lst('anon', null, :orgB) || '/' || pg_temp.lst_all('anon', null),
  '0/0/0',
  'R1: anon reads nothing of the bucket, neither a folder nor the whole list (the privilege stays, no rule lets a row through)');
select is(pg_temp.lst('authenticated', :u_vwr, :orgA) || '/' || pg_temp.lst('authenticated', :u_stf, :orgA) || '/' || pg_temp.lst('authenticated', :u_mgr, :orgA),
  '0/0/0',
  'R2: a viewer, staff and a manager of the organization read none of its folder');
select is(pg_temp.lst('authenticated', :u_dis, :orgA) || '/' || pg_temp.lst('authenticated', :u_exp, :orgA) || '/' || pg_temp.lst('authenticated', :u_non, :orgA),
  '0/0/0',
  'R3: a disabled admin, an expired Act-as seat and a non-member read none of it');
select is(pg_temp.lst('authenticated', :u_bdm, :orgA) || '/' || pg_temp.lst_all('authenticated', :u_bdm),
  '0/2',
  'R4: the admin of another organization reads none of this folder and sees only their own folder in a whole-bucket list');
select is(pg_temp.shapes('authenticated', :u_stf, :orgA) || '/' || pg_temp.shapes('authenticated', :u_mgr, :orgA),
  'E/E/0/0/E/E/0/0',
  'R5: staff and a manager still write nothing (inserts refused, update and removal find no row)');
select is(pg_temp.shapes('authenticated', :u_bdm, :orgA),
  'E/E/0/0',
  'R6: the other organization''s admin still writes nothing here');
select is(pg_temp.shapes('authenticated', :u_vwr, :orgA) || '/' || pg_temp.shapes('authenticated', :u_non, :orgA),
  'E/E/0/0/E/E/0/0',
  'R7: a viewer and a non-member still write nothing');
select is(pg_temp.shapes('authenticated', :u_dis, :orgA) || '/' || pg_temp.shapes('authenticated', :u_exp, :orgA),
  'E/E/0/0/E/E/0/0',
  'R8: a disabled admin and an expired Act-as seat still write nothing');
select is(pg_temp.shapes('anon', null, :orgA),
  'E/E/0/0',
  'R9: anon still writes nothing');

-- ═══ PART N: first folders that are not a uuid ══════════════════════════════
select is(pg_temp.lst_all('authenticated', :u_adm) || '/' || pg_temp.lst('authenticated', :u_adm, 'not-a-uuid'),
  '2/0',
  'N1: with an object whose first folder is not a uuid in the bucket, an admin''s whole-bucket list still answers (2 objects of their folder), and that object reads as nothing');
select is(pg_temp.after($p$insert into storage.objects (bucket_id, name) values ('org-logos', upper('76000000-0000-4000-8000-00000000000a') || '/logo-up.png')$p$,
                        'authenticated', :u_adm, pg_temp.q_all()),
  '3',
  'N2: a folder named by the capitalised uuid of the organization reads like the lower case one (the write rules cast it the same way)');
select is(pg_temp.after($p$insert into storage.objects (bucket_id, name) values ('org-logos', '/logo-root.png'), ('org-logos', 'logo-bare.png')$p$,
                        'authenticated', :u_adm, pg_temp.q_all()),
  '2',
  'N3: objects with an empty or missing first folder read as nothing and break no list');

-- ═══ PART O: other buckets ═════════════════════════════════════════════════
select is(pg_temp.sh('anon', null, $q$select 1 from storage.objects where bucket_id = 'item-images'$q$)
          || '/' || pg_temp.sh('anon', null, $q$select 1 from storage.objects where bucket_id = 'user-avatars'$q$),
  '0/0',
  'O1: other buckets are read by anon as before (not at all)');
select is((select count(*)::text from pg_policy where polrelid = 'storage.objects'::regclass and polname like 'user-avatars%'),
  '4',
  'O2: the avatar rules are the four they were');
select is((select count(*)::text from pg_policy p where p.polrelid = 'storage.objects'::regclass
            and p.polname !~ '^org-logos' and pg_get_expr(p.polqual, p.polrelid) like '%org-logos%'),
  '0',
  'O3: no rule of another name reaches this bucket');

-- ═══ PART T: the rules as the catalog deparses them ═════════════════════════
select is(pg_temp.pols(), $t$org-logos admin delete|d|true|authenticated|((bucket_id = 'org-logos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'admin'::text) AS has_org_role))|-
org-logos admin read|r|true|authenticated|((bucket_id = 'org-logos'::text) AND ( SELECT
        CASE
            WHEN ((storage.foldername(objects.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) THEN has_org_role(((storage.foldername(objects.name))[1])::uuid, 'admin'::text)
            ELSE false
        END AS "case"))|-
org-logos admin update|w|true|authenticated|((bucket_id = 'org-logos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'admin'::text) AS has_org_role))|((bucket_id = 'org-logos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'admin'::text) AS has_org_role))
org-logos admin write|a|true|authenticated|-|((bucket_id = 'org-logos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'admin'::text) AS has_org_role))$t$,
  'T1: the bucket holds exactly the admin read rule and the three write rules, as deparsed');
select is((select count(*)::text from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'org-logos public read'),
  '0',
  'T2: "org-logos public read" is gone');
select ok((select p.qual ~ '^\(\(bucket_id = ''[a-z0-9_-]+''::text\) AND ' from pg_policies p
            where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname = 'org-logos admin read'),
  'T3: the read rule is limited to the one named bucket (the INV-42 form)');
select is((select md5(prosrc) || '/' || prosecdef::text || '/' || pg_get_userbyid(proowner)::text
             from pg_proc where oid = 'public.has_org_role(uuid,text)'::regprocedure),
  '10422b29a6e15acd003d4f11ed28e90c/true/postgres',
  'T4: has_org_role is the body the rules were written against');
select is((select public::text from storage.buckets where id = 'org-logos'),
  'true',
  'T5: the bucket is still public (a logo is served by its public address without any rule)');

-- ═══ PART P: the preflight, replayed ════════════════════════════════════════
select is(pg_temp.mig_count('$pre_s76$')::text || '/' || pg_temp.mig_count('$lock_s76$')::text || '/' || pg_temp.mig_count('post_s76')::text,
  '2/1/3',
  'P0: the CLI recorded the preflight as its two blocks, the prelude once, and the post-check as its three statements (the header that names it, the function, the call)');
select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state()), 'ok',
  'P1: on the state before the file, the preflight passes');
select is(pg_temp.try_block('$pre_s76$', null),
  '55000:s76_preflight:new_rules exists, org-logos(policies) drifted',
  'P2: on the state after the file (a second run), the preflight refuses and names the drift');
select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state() || $x$;
  create policy "org-logos extra read" on storage.objects for select to authenticated using (bucket_id = 'org-logos')$x$),
  '55000:s76_preflight:org-logos(policies) drifted',
  'P3: a fifth rule on the bucket stops the preflight');
select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state() || $x$;
  update storage.buckets set public = false where id = 'org-logos'$x$),
  '55000:s76_preflight:org-logos(bucket) drifted',
  'P4: a private bucket stops the preflight');
select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state() || $x$;
  create or replace function public.has_org_role(org_id uuid, min_role text) returns boolean language sql stable security definer set search_path = public as $b$ select true $b$$x$),
  '55000:s76_preflight:public.has_org_role(uuid,text) drifted',
  'P5: a changed has_org_role stops the preflight');
select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state() || $x$;
  drop policy "org-logos admin delete" on storage.objects$x$),
  '55000:s76_preflight:org-logos(policies) drifted',
  'P6: a missing write rule stops the preflight');

select is(pg_temp.try_pre_with(pg_temp.pre_state(), $$'supabase_storage_admin'$$, $$'nobody'$$),
  '55000:s76_preflight:storage.objects(owner) drifted',
  'P7: a different owner of storage.objects than the one the file was written against stops the preflight');

select is(pg_temp.try_block('$pre_s76$', pg_temp.pre_state() || $x$;
  revoke execute on function public.has_org_role(uuid, text) from authenticated, public$x$),
  '55000:s76_preflight:public.has_org_role(uuid,text) drifted',
  'P8: a has_org_role that authenticated may not call stops the preflight (its second block)');

-- The public read rule stored with its roles in the other order, and with a
-- third role: the catalog stores the order the rule was created with, so the
-- preflight reads the role list sorted.
select is(pg_temp.try_block('$pre_s76$', replace(pg_temp.pre_state(), 'to anon, authenticated', 'to authenticated, anon')),
  'ok',
  'P9: the public read rule stored with its roles as authenticated, anon still passes the preflight (the role list is read sorted)');
select is(pg_temp.try_block('$pre_s76$', replace(pg_temp.pre_state(), 'to anon, authenticated', 'to authenticated, anon, service_role')),
  '55000:s76_preflight:org-logos(policies) drifted',
  'P10: the same rule with a third role still stops the preflight');

-- ═══ PART A: the prelude and the post-check, replayed ═══════════════════════
select is(pg_temp.try_block('$lock_s76$', null), 'ok',
  'A1: the lock prelude runs');
select ok(pg_temp.locks_after(pg_temp.mig('$lock_s76$')) like '%storage.objects=AccessExclusiveLock%'
          and pg_temp.locks_after(pg_temp.mig('$lock_s76$')) like '%auth.users=AccessExclusiveLock%',
  'A2: the prelude takes ACCESS EXCLUSIVE on storage.objects and on the tables supautils lists for this role (auth.users among them)');
select is(pg_temp.try_block('post_s76', null), 'ok',
  'A3: the post-check passes on the state after the file');
select is(pg_temp.try_block('post_s76', $x$drop policy if exists "org-logos admin read" on storage.objects$x$)
          || ' / ' || pg_temp.try_block('post_s76', $x$create policy "org-logos reopened" on storage.objects for select to anon using (bucket_id = 'org-logos')$x$),
  '55000:s76_postcheck:org-logos(policies) unexpected / 55000:s76_postcheck:open_read exists, org-logos(policies) unexpected',
  'A4: the post-check refuses a bucket without the read rule and a read rule open to anon');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant replaces the read rule in an undone block; the property under
-- test must turn red (the result differs from the one the real rule gives).
select is(pg_temp.after($p$drop policy if exists "org-logos admin read" on storage.objects;
  create policy "org-logos admin read" on storage.objects for select to authenticated using (bucket_id = 'org-logos')$p$,
  'authenticated', :u_stf, pg_temp.q_lst(:orgA)),
  '2',
  'X1: control, without the admin term any signed-in caller reads the folder (the refusal in R2 is the admin term)');
select is(pg_temp.after($p$drop policy if exists "org-logos admin read" on storage.objects;
  create policy "org-logos admin read" on storage.objects for select to authenticated
  using (bucket_id = 'org-logos' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'admin')))$p$,
  'authenticated', :u_adm, pg_temp.q_all()),
  'ERR:22P02',
  'X2: control, a bare cast fails every signed-in caller''s whole-bucket list while a non-uuid folder exists (the guard in N1 is the case)');
select is(pg_temp.after($p$insert into storage.objects (bucket_id, name) values ('user-avatars', '76000000-0000-4000-8000-00000000000a/other.png');
  drop policy if exists "org-logos admin read" on storage.objects;
  create policy "org-logos admin read" on storage.objects for select to authenticated
  using ((select case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then public.has_org_role(((storage.foldername(name))[1])::uuid, 'admin') else false end))$p$,
  'authenticated', :u_adm, $q$select 1 from storage.objects where bucket_id = 'user-avatars'$q$)
  || '/' ||
  pg_temp.after($p$insert into storage.objects (bucket_id, name) values ('user-avatars', '76000000-0000-4000-8000-00000000000a/other.png')$p$,
  'authenticated', :u_adm, $q$select 1 from storage.objects where bucket_id = 'user-avatars'$q$),
  '1/0',
  'X3: control, without the bucket term an admin of the folder''s organization reads that folder of another bucket (with the term, they do not)');
select is(pg_temp.after(pg_temp.pre_state(), 'anon', null, pg_temp.q_lst(:orgA)),
  '2',
  'X4: control, with the old read rule back anon reads the folder (the result in R1 is the new rule)');
select is(pg_temp.after($p$drop policy if exists "org-logos admin read" on storage.objects;
  create policy "org-logos admin read" on storage.objects for select to authenticated
  using (bucket_id = 'org-logos' and (select case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager') else false end))$p$,
  'authenticated', :u_mgr, pg_temp.q_lst(:orgA)),
  '2',
  'X5: control, a lower role term lets a manager read the folder (the role named in the rule is the admin one)');

-- ═══ PART Z: nothing changed ═══════════════════════════════════════════════
select is((select count(*)::text from storage.objects where bucket_id = 'org-logos'), '5',
  'Z1: every undone attempt changed nothing (the bucket still holds its 5 fixture objects)');

select * from finish();
rollback;
