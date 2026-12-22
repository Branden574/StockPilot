-- supabase/tests/0623_procedure_video_rows_name_paths_of_their_own_procedure.test.sql
-- Proves migration 0623 (a procedure video row holds the paths of its own
-- organization and procedure).
--
-- The new row of every insert and update on public.procedure_videos holds a
-- storage_path, and a thumbnail_path when it is not null, of the form
-- {organization_id}/{procedure_id}/{file}, with the row's own two ids and a
-- file name of the shape the web writes (lib/storage-path.ts
-- procedureVideoPathShape). Reads, deletes, every grant, the constraints and
-- the session rule are unchanged; there is no trigger.
--
-- PART K  (K1-K9)    Kept working: every default role that writes today
--                    (owner, admin, manager, a member granted categories:manage
--                    for the person, a live Act-as seat), a manager of two
--                    organizations in its own place, and the service role, over
--                    the seven write shapes; the exact paths the web mints.
-- PART R  (R1-R6)    Refused as before: viewer, staff without the permission,
--                    a manager of another organization, a non-member, anon, an
--                    expired Act-as seat.
-- PART C  (C1-C7)    Paths that are not the row's own (another organization,
--                    another procedure, another shape) are refused on insert
--                    and on update, for the video and for the poster, for a
--                    manager of one organization and for a manager of both;
--                    paths of the form that fit are accepted.
-- PART L  (L1-L4)    Rows that already hold another path: still readable and
--                    removable, a change to them is judged by the new terms,
--                    and the way out (setting a path that fits) lands.
-- PART S  (S1-S2)    Reads are unchanged.
-- PART T  (T1-T6)    The rules as the catalog deparses them, rule names,
--                    helpers, constraints, triggers, grants, comments.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X9)    Mutation controls: each term and clause is the one that
--                    refuses (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace a1380000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(56);

\set orgA  '\'a1380000-0000-4000-8000-00000000000a\''
\set orgB  '\'a1380000-0000-4000-8000-00000000000b\''
\set u_own '\'a1380000-0000-4000-8000-0000000000a1\''
\set u_adm '\'a1380000-0000-4000-8000-0000000000a2\''
\set u_mgr '\'a1380000-0000-4000-8000-0000000000a3\''
\set u_stg '\'a1380000-0000-4000-8000-0000000000a4\''
\set u_st  '\'a1380000-0000-4000-8000-0000000000a5\''
\set u_vw  '\'a1380000-0000-4000-8000-0000000000a6\''
\set u_liv '\'a1380000-0000-4000-8000-0000000000a7\''
\set u_exp '\'a1380000-0000-4000-8000-0000000000a8\''
\set u_mab '\'a1380000-0000-4000-8000-0000000000a9\''
\set u_mb  '\'a1380000-0000-4000-8000-0000000000b1\''
\set u_non '\'a1380000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s138.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_mgr, :u_stg, :u_st, :u_vw, :u_liv, :u_exp, :u_mab, :u_mb, :u_non]::uuid[])
       with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S138 Org A', 's138-org-a'), (:orgB, 'S138 Org B', 's138-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_adm, 'admin', now()), (:orgA, :u_mgr, 'manager', now()),
  (:orgA, :u_stg, 'staff', now()), (:orgA, :u_st, 'staff', now()), (:orgA, :u_vw, 'viewer', now()),
  (:orgA, :u_mab, 'manager', now()), (:orgB, :u_mab, 'manager', now()),
  (:orgB, :u_mb, 'manager', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_stg, 'categories:manage', true);
update public.organization_modules set enabled = true
 where organization_id in (:orgA, :orgB) and module_id = 'procedures';

-- Per organization: two procedures and two videos on the first (the first with
-- a poster), each at the path the web writes.
create temp table fx (org uuid, owner uuid, p1 uuid, p2 uuid, v1 uuid, v2 uuid);
insert into fx
select o.org, o.owner,
       md5('s138-p1-' || o.org)::uuid, md5('s138-p2-' || o.org)::uuid,
       md5('s138-v1-' || o.org)::uuid, md5('s138-v2-' || o.org)::uuid
  from (values (:orgA::uuid, :u_own::uuid), (:orgB::uuid, :u_mb::uuid)) o(org, owner);
insert into public.procedures (id, organization_id, title, created_by)
select p1, org, 'S138 procedure one ' || right(org::text, 1), owner from fx
union all select p2, org, 'S138 procedure two ' || right(org::text, 1), owner from fx;
insert into public.procedure_videos (id, procedure_id, organization_id, storage_path, thumbnail_path, order_idx)
select v1, p1, org, org || '/' || p1 || '/' || md5('s138-f1-' || org)::uuid || '.mp4',
       org || '/' || p1 || '/' || md5('s138-f1-' || org)::uuid || '.poster.jpg', 1 from fx
union all
select v2, p1, org, org || '/' || p1 || '/' || md5('s138-f2-' || org)::uuid || '.webm', null, 2 from fx;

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
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS138', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS138' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule or
-- the privilege (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- The seven write shapes of the Data API against one organization's own rows
-- (fx), as p_as with p_sub's claims, joined with '/': insert with a poster,
-- insert without one, update of both paths to others that fit, update of the
-- title only, update of the order only, move to the organization's other
-- procedure (paths of that procedure), delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, thumbnail_path, order_idx) values (%L, %L, %L, %L, 9)$q$,
             f.p1, f.org, f.org || '/' || f.p1 || '/' || gen_random_uuid() || '.mp4', f.org || '/' || f.p1 || '/' || gen_random_uuid() || '.poster.jpg'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 9)$q$,
             f.p1, f.org, f.org || '/' || f.p1 || '/' || gen_random_uuid() || '.mov'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_videos set storage_path = %L, thumbnail_path = %L where id = %L$q$,
             f.org || '/' || f.p1 || '/' || gen_random_uuid() || '.mp4', f.org || '/' || f.p1 || '/' || gen_random_uuid() || '.poster.jpg', f.v1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_videos set title = 'S138 title' where id = %L$q$, f.v1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_videos set order_idx = 5 where id = %L$q$, f.v2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_videos set procedure_id = %L, storage_path = %L, thumbnail_path = null, order_idx = 6 where id = %L$q$,
             f.p2, f.org || '/' || f.p2 || '/' || gen_random_uuid() || '.mp4', f.v2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.procedure_videos where id = %L$q$, f.v2));
end $$;

-- One attempt after p_prep, ALWAYS undone, in short form.
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  return v;
end $$;

-- The same for a function that returns a text, after p_prep.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  return v;
end $$;

-- A select that returns one text value, as p_as with p_sub's claims.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session), the session
-- rule left out.
create function pg_temp.pols() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass('public.procedure_videos') and pol.polname not like 'aal2\_gate%';
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'procedure_video_rows_name_paths_of_their_own_procedure' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'procedure_video_rows_name_paths_of_their_own_procedure' and position(p_tag in st) > 0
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
    raise exception using errcode = 'XS138', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS138' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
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
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  return v;
end $$;

-- The two rules as they stood before the migration, restated in an undone
-- block (so it also runs on the state after), and the comments put back.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
alter policy procedure_videos_update on public.procedure_videos
  using (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures')))
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
comment on policy procedure_videos_insert on public.procedure_videos is 'S11-D: a member who holds categories:manage adds a procedure video while the procedures module is on; the procedure named is the organization''s.';
comment on policy procedure_videos_update on public.procedure_videos is 'S11-D: a member who holds categories:manage changes a procedure video while the procedures module is on; the changed row names a procedure of the organization.'
$p$
$f$;

-- The path cases for organization A's first procedure (p1): label, the video
-- path, the poster path (or null) and the expected short result (1 lands,
-- E refused by the rule). {A} {p1} {p2} are the organization's own ids; {B}
-- and {q1} are the other organization's.
create temp table cs (n int, label text, storage text, thumb text, expect text);
insert into cs
select row_number() over (), c.label, c.storage, c.thumb, c.expect
from fx a, fx b, lateral (values
  ('ok: video only',                       a.org || '/' || a.p1 || '/' || md5('c1')::uuid || '.mp4',             null::text, '1'),
  ('ok: video and poster',                 a.org || '/' || a.p1 || '/' || md5('c2')::uuid || '.mp4',             a.org || '/' || a.p1 || '/' || md5('c2')::uuid || '.poster.jpg', '1'),
  ('ok: the web''s five-letter extension', a.org || '/' || a.p1 || '/' || md5('c3')::uuid || '.webm',            null, '1'),
  ('ok: phone style name',                 a.org || '/' || a.p1 || '/k3x9a7b2m1qz.mov',                           a.org || '/' || a.p1 || '/k3x9a7b2m1qz-thumb.jpg', '1'),
  ('ok: underscore and hyphen',            a.org || '/' || a.p1 || '/a_b-c.mp4',                                  null, '1'),
  ('ok: three extensions',                 a.org || '/' || a.p1 || '/a.b.c.d',                                    null, '1'),
  ('ok: name of 120 characters',           a.org || '/' || a.p1 || '/' || repeat('a', 120) || '.mp4',             null, '1'),
  ('no: name of 121 characters',           a.org || '/' || a.p1 || '/' || repeat('a', 121) || '.mp4',             null, 'E'),
  ('no: four extensions',                  a.org || '/' || a.p1 || '/a.b.c.d.e',                                  null, 'E'),
  ('no: no extension',                     a.org || '/' || a.p1 || '/abc',                                        null, 'E'),
  ('no: extension of 11 characters',       a.org || '/' || a.p1 || '/a.abcdefghijk',                              null, 'E'),
  ('no: empty name',                       a.org || '/' || a.p1 || '/.mp4',                                       null, 'E'),
  ('no: plus sign in the name',            a.org || '/' || a.p1 || '/a+b.mp4',                                    null, 'E'),
  ('no: space in the name',                a.org || '/' || a.p1 || '/a b.mp4',                                    null, 'E'),
  ('no: another organization',             b.org || '/' || b.p1 || '/' || md5('c4')::uuid || '.mp4',             null, 'E'),
  ('no: another organization, own procedure', b.org || '/' || a.p1 || '/' || md5('c5')::uuid || '.mp4',         null, 'E'),
  ('no: own organization, other organization''s procedure', a.org || '/' || b.p1 || '/' || md5('c6')::uuid || '.mp4', null, 'E'),
  ('no: own organization, own other procedure', a.org || '/' || a.p2 || '/' || md5('c7')::uuid || '.mp4',       null, 'E'),
  ('no: a further folder',                 a.org || '/' || a.p1 || '/x/' || md5('c8')::uuid || '.mp4',           null, 'E'),
  ('no: organization only',                a.org || '/' || md5('c9')::uuid || '.mp4',                            null, 'E'),
  ('no: leading slash',                    '/' || a.org || '/' || a.p1 || '/' || md5('c10')::uuid || '.mp4',     null, 'E'),
  ('no: trailing slash',                   a.org || '/' || a.p1 || '/' || md5('c11')::uuid || '.mp4/',           null, 'E'),
  ('no: upper case organization',          upper(a.org::text) || '/' || a.p1 || '/' || md5('c12')::uuid || '.mp4', null, 'E'),
  ('no: upper case procedure',             a.org || '/' || upper(a.p1::text) || '/' || md5('c13')::uuid || '.mp4', null, 'E'),
  ('no: text before the organization',     'x' || a.org || '/' || a.p1 || '/' || md5('c14')::uuid || '.mp4',     null, 'E'),
  ('no: doubled slash',                    a.org || '/' || a.p1 || '//' || md5('c15')::uuid || '.mp4',           null, 'E'),
  ('no: a dot segment',                    a.org || '/' || a.p1 || '/../' || md5('c16')::uuid || '.mp4',         null, 'E'),
  ('no: a percent sign',                   a.org || '/' || a.p1 || '/a%2e.mp4',                                   null, 'E'),
  ('no: a backslash',                      a.org || '/' || a.p1 || E'/a\\b.mp4',                                  null, 'E'),
  ('no: poster of another organization',   a.org || '/' || a.p1 || '/' || md5('c17')::uuid || '.mp4',            b.org || '/' || b.p1 || '/' || md5('c17')::uuid || '.poster.jpg', 'E'),
  ('no: poster of the other procedure',    a.org || '/' || a.p1 || '/' || md5('c18')::uuid || '.mp4',            a.org || '/' || a.p2 || '/' || md5('c18')::uuid || '.poster.jpg', 'E'),
  ('no: poster of another shape',          a.org || '/' || a.p1 || '/' || md5('c19')::uuid || '.mp4',            a.org || '/' || a.p1 || '/x/' || md5('c19')::uuid || '.poster.jpg', 'E'),
  ('no: poster with no extension',         a.org || '/' || a.p1 || '/' || md5('c20')::uuid || '.mp4',            a.org || '/' || a.p1 || '/poster', 'E'),
  ('no: both of another organization',     b.org || '/' || b.p1 || '/' || md5('c21')::uuid || '.mp4',            b.org || '/' || b.p1 || '/' || md5('c21')::uuid || '.poster.jpg', 'E')
) c(label, storage, thumb, expect)
where a.org = :orgA and b.org = :orgB;

-- The labels of the cases whose result is not the expected one, for an insert
-- (p_kind 'i') or an update of the row v2 (p_kind 'u'), as p_as with p_sub's
-- claims. An empty string is the result wanted.
create function pg_temp.case_diff(p_kind text, p_as text, p_sub uuid) returns text language plpgsql as $$
declare f fx%rowtype; v text;
begin
  select * into f from fx where org = 'a1380000-0000-4000-8000-00000000000a';
  select coalesce(string_agg(c.label, ' | ' order by c.n), '') into v
    from cs c
   where pg_temp.sh(p_as, p_sub,
           case p_kind
             when 'i' then format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, thumbnail_path, order_idx) values (%L, %L, %L, %L, 9)$q$,
                                  f.p1, f.org, c.storage, c.thumb)
             else format($q$update public.procedure_videos set storage_path = %L, thumbnail_path = %L where id = %L$q$,
                         c.storage, c.thumb, f.v1)
           end) <> c.expect;
  return v;
end $$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_own, :orgA), '1/1/1/1/1/1/1',
  'K1: the owner writes videos with paths of the organization and procedure of the row');
select is(pg_temp.shapes('authenticated', :u_adm, :orgA), '1/1/1/1/1/1/1',
  'K2: an admin does the same');
select is(pg_temp.shapes('authenticated', :u_mgr, :orgA), '1/1/1/1/1/1/1',
  'K3: a manager does the same');
select is(pg_temp.shapes('authenticated', :u_stg, :orgA), '1/1/1/1/1/1/1',
  'K4: staff granted categories:manage for the person do the same');
select is(pg_temp.shapes('authenticated', :u_liv, :orgA), '1/1/1/1/1/1/1',
  'K5: a live Act-as seat does the same');
select is(pg_temp.shapes('authenticated', :u_mab, :orgA) || ' ' || pg_temp.shapes('authenticated', :u_mab, :orgB),
  '1/1/1/1/1/1/1 1/1/1/1/1/1/1',
  'K6: a manager of two organizations writes the rows of each, with that organization''s own paths');
select is(pg_temp.shapes('service_role', null, :orgA), '1/1/1/1/1/1/1',
  'K7: the service role is not row-secured');
select is(pg_temp.case_diff('i', 'authenticated', :u_mgr), '',
  'K8: a manager''s insert lands for every path of the form {organization}/{procedure}/{file} (one name of 1 to 120 characters, one to three extensions: the web''s uuid.mp4 and uuid.poster.jpg, the phone''s names, 120 characters) and for no other (cases of part C)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.procedure_videos (procedure_id, organization_id, title, storage_path, thumbnail_path, duration_seconds, size_bytes, mime_type, order_idx, uploaded_by)
    values (%L, %L, 'S138 clip', %L, %L, 12, 2048, 'video/mp4', 3, %L)$q$,
    md5('s138-p1-' || :orgA::text)::uuid, :orgA, :orgA || '/' || md5('s138-p1-' || :orgA::text)::uuid || '/' || md5('s138-new')::uuid || '.mov',
    :orgA || '/' || md5('s138-p1-' || :orgA::text)::uuid || '/' || md5('s138-new')::uuid || '.poster.jpg', :u_mgr)),
  '1',
  'K9: the whole row the web''s record() inserts (title, both paths minted by the upload action, duration, size, type, order and uploader) lands');

-- ═══ PART R: refused as before ═════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_vw, :orgA), 'E/E/0/0/0/0/0',
  'R1: a viewer reads but writes nothing');
select is(pg_temp.shapes('authenticated', :u_st, :orgA), 'E/E/0/0/0/0/0',
  'R2: staff without categories:manage write nothing');
select is(pg_temp.shapes('authenticated', :u_mb, :orgA), 'E/E/0/0/0/0/0',
  'R3: a manager of another organization writes nothing here');
select is(pg_temp.shapes('authenticated', :u_non, :orgA), 'E/E/0/0/0/0/0',
  'R4: a person who belongs to no organization writes nothing');
select is(pg_temp.shapes('anon', null, :orgA), 'E/E/0/0/0/0/0',
  'R5: a signed-out caller writes nothing');
select is(pg_temp.shapes('authenticated', :u_exp, :orgA), 'E/E/0/0/0/0/0',
  'R6: an expired Act-as seat writes nothing');

-- ═══ PART C: paths that are not the row's own ══════════════════════════════
select is(pg_temp.case_diff('i', 'authenticated', :u_own) || pg_temp.case_diff('i', 'authenticated', :u_adm),
  '', 'C1: the owner and an admin: the cases land or are refused as listed, on insert');
select is(pg_temp.case_diff('u', 'authenticated', :u_mgr), '',
  'C2: a manager''s update of the paths of a video: the same cases land or are refused as listed');
select is(pg_temp.case_diff('i', 'authenticated', :u_mab) || pg_temp.case_diff('u', 'authenticated', :u_mab),
  '', 'C3: a manager of both organizations meets the same refusals on insert and update, naming organization A''s row');
select is(
  pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 9)$q$,
      md5('s138-p1-' || :orgB::text)::uuid, :orgA, :orgA || '/' || md5('s138-p1-' || :orgB::text)::uuid || '/' || md5('s138-x1')::uuid || '.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 9)$q$,
      md5('s138-p1-' || :orgA::text)::uuid, :orgB, :orgA || '/' || md5('s138-p1-' || :orgA::text)::uuid || '/' || md5('s138-x2')::uuid || '.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 9)$q$,
      md5('s138-p1-' || :orgB::text)::uuid, :orgB, :orgB || '/' || md5('s138-p1-' || :orgB::text)::uuid || '/' || md5('s138-x3')::uuid || '.mp4')),
  'E/E/1',
  'C4: a row of one organization naming the other organization''s procedure, or the other organization''s folder, is refused; the row''s own folder lands');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set storage_path = %L where id = %L$q$,
      :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/' || md5('s138-y1')::uuid || '.mp4', md5('s138-v1-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set thumbnail_path = %L where id = %L$q$,
      :orgB || '/' || md5('s138-p1-' || :orgB::text)::uuid || '/' || md5('s138-y2')::uuid || '.poster.jpg', md5('s138-v1-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set procedure_id = %L where id = %L$q$,
      md5('s138-p2-' || :orgA::text)::uuid, md5('s138-v2-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set thumbnail_path = null where id = %L$q$, md5('s138-v1-' || :orgA::text)::uuid)),
  'E/E/E/1',
  'C5: an update that points the video at another procedure''s folder, the poster at another organization''s folder, or the row at another procedure while its paths stay, is refused; taking the poster off lands');

-- ═══ PART L: rows that already hold another path ═══════════════════════════
create temp table lg (id uuid, org uuid);
insert into lg values (md5('s138-legacy-a')::uuid, :orgA);
insert into public.procedure_videos (id, procedure_id, organization_id, storage_path, thumbnail_path, order_idx)
select id, md5('s138-p2-' || :orgA::text)::uuid, :orgA, 'someone/else/old.mp4', 'someone/else/old.poster.jpg', 7 from lg;
select is(
  pg_temp.val('authenticated', :u_mgr, format($q$select count(*)::text from public.procedure_videos where id = %L$q$, md5('s138-legacy-a')::uuid))
  || '/' || pg_temp.val('authenticated', :u_vw, format($q$select count(*)::text from public.procedure_videos where id = %L$q$, md5('s138-legacy-a')::uuid))
  || '/' || pg_temp.val('authenticated', :u_mb, format($q$select count(*)::text from public.procedure_videos where id = %L$q$, md5('s138-legacy-a')::uuid)),
  '1/1/0',
  'L1: a stored row with another path is still read by the members of its organization and by no one else');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.procedure_videos where id = %L$q$, md5('s138-legacy-a')::uuid)),
  '1',
  'L2: and removed by the people who could remove it before');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set title = 'S138 retitled' where id = %L$q$, md5('s138-legacy-a')::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set storage_path = %L where id = %L$q$,
      :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/' || md5('s138-z1')::uuid || '.mp4', md5('s138-legacy-a')::uuid)),
  'E/E',
  'L3: a change to it is judged by the new terms: a title change or a path that fits with the poster still holding another path is refused');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.procedure_videos set storage_path = %L, thumbnail_path = null where id = %L$q$,
      :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/' || md5('s138-z2')::uuid || '.mp4', md5('s138-legacy-a')::uuid)),
  '1',
  'L4: the way out lands: both paths set to ones that fit the row (or the poster taken off)');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_vw, $q$select count(*)::text from public.procedure_videos where organization_id in ('a1380000-0000-4000-8000-00000000000a', 'a1380000-0000-4000-8000-00000000000b')$q$)
  || '/' || pg_temp.val('authenticated', :u_mb, $q$select count(*)::text from public.procedure_videos where organization_id in ('a1380000-0000-4000-8000-00000000000a', 'a1380000-0000-4000-8000-00000000000b')$q$)
  || '/' || pg_temp.val('authenticated', :u_mab, $q$select count(*)::text from public.procedure_videos where organization_id in ('a1380000-0000-4000-8000-00000000000a', 'a1380000-0000-4000-8000-00000000000b')$q$)
  || '/' || pg_temp.val('authenticated', :u_non, $q$select count(*)::text from public.procedure_videos where organization_id in ('a1380000-0000-4000-8000-00000000000a', 'a1380000-0000-4000-8000-00000000000b')$q$)
  || '/' || pg_temp.val('anon', null, $q$select count(*)::text from public.procedure_videos$q$),
  '3/2/5/0/0',
  'S1: members read the rows of their organizations (the legacy row included), a person of no organization and a signed-out caller read none');
select is(
  pg_temp.val('service_role', null, $q$select count(*)::text from public.procedure_videos where organization_id in ('a1380000-0000-4000-8000-00000000000a', 'a1380000-0000-4000-8000-00000000000b')$q$),
  '5',
  'S2: the service role reads every row');

-- The stored row with another path is taken out again, so the migration's own
-- preflight (part P) meets only rows that fit.
delete from public.procedure_videos where id = md5('s138-legacy-a')::uuid;

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(pg_temp.pols(),
$q$procedure_videos_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedure_videos_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))
procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))$q$,
  'T1: the four rules as the catalog deparses them: delete and select as before, insert and update add the two path terms to WITH CHECK only (USING of update as it was)');
select is(
  (select string_agg(polname || ':' || polcmd::text || ':' || polpermissive::text, ',' order by polname collate "C")
     from pg_policy where polrelid = 'public.procedure_videos'::regclass),
  'aal2_gate:*:false,procedure_videos_delete:d:true,procedure_videos_insert:a:true,procedure_videos_select:r:true,procedure_videos_update:w:true',
  'T2: the table holds exactly its four rules and the session rule; none was added or removed');
select is(
  (select pg_get_expr(polqual, polrelid) || '|' || pg_get_expr(polwithcheck, polrelid) || '|' || polroles::regrole[]::text || '|' || polcmd::text
     from pg_policy where polrelid = 'public.procedure_videos'::regclass and polname = 'aal2_gate'),
  '( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|{authenticated}|*',
  'T3: the session rule is untouched');
select is(
  (select string_agg(c.conname || ':' || c.convalidated::text || ':' || pg_get_constraintdef(c.oid), ' ' order by c.conname collate "C")
     from pg_constraint c where c.conrelid = 'public.procedure_videos'::regclass and c.contype = 'c'),
  $q$procedure_videos_storage_path_safe:true:CHECK ((((length(storage_path) >= 1) AND (length(storage_path) <= 400)) AND (POSITION(('..'::text) IN (storage_path)) = 0) AND (POSITION(('%'::text) IN (storage_path)) = 0) AND (POSITION(('\'::text) IN (storage_path)) = 0) AND (POSITION(('//'::text) IN (storage_path)) = 0) AND (storage_path !~~ '/%'::text) AND (storage_path !~ '[[:cntrl:]]'::text))) procedure_videos_thumbnail_path_safe:true:CHECK (((thumbnail_path IS NULL) OR (((length(thumbnail_path) >= 1) AND (length(thumbnail_path) <= 400)) AND (POSITION(('..'::text) IN (thumbnail_path)) = 0) AND (POSITION(('%'::text) IN (thumbnail_path)) = 0) AND (POSITION(('\'::text) IN (thumbnail_path)) = 0) AND (POSITION(('//'::text) IN (thumbnail_path)) = 0) AND (thumbnail_path !~~ '/%'::text) AND (thumbnail_path !~ '[[:cntrl:]]'::text))))$q$,
  'T4: the two path constraints of 0323 are as they were and validated');
select is(
  (select string_agg(x.k || '=' || x.v, ' ' order by x.k collate "C") from (
     select 'comments' as k, (select count(*)::text from pg_policy where obj_description(oid, 'pg_policy') like 'S138:%') as v
     union all select 'grants', (select string_agg(r2.role || '.' || c.t || '='
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end, ' ' order by c.t collate "C", r2.role collate "C")
         from (values ('anon'), ('authenticated'), ('service_role')) r2(role), (values ('procedure_videos')) c(t))
     union all select 'helpers', (select string_agg(p.proname || ':' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || p.proconfig::text, ',' order by p.proname collate "C")
         from pg_proc p where p.oid in ('public.rls_orgs_with_permission(text)'::regprocedure, 'public.rls_orgs_with_module(text)'::regprocedure, 'public.is_org_member(uuid)'::regprocedure))
     union all select 'triggers', coalesce((select string_agg(t.tgname, ',') from pg_trigger t where not t.tgisinternal and t.tgrelid = 'public.procedure_videos'::regclass), 'none')
   ) x),
  'comments=2 grants=anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt '
  'helpers=is_org_member:76492a6556e9f6a7c33d942aa9726f9f:true:{search_path=public},rls_orgs_with_module:ffe58d14e55e62bf5c8e98e67b1d3659:true:{"search_path=\"\""},rls_orgs_with_permission:c346a5c3447b75be554030c0e505a497:true:{"search_path=\"\""} '
  'triggers=none',
  'T5: two comments, every grant, the helpers the rules call and the absence of any trigger are as before');
select is(
  (select md5(pg_temp.pols())) || '/' || (select count(*)::text from supabase_migrations.schema_migrations where name = 'procedure_video_rows_name_paths_of_their_own_procedure'),
  md5($q$procedure_videos_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedure_videos_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))
procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))$q$) || '/1',
  'T6: the migration is recorded once, and the rules'' text has the pinned md5');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s138$')::text || '/' || pg_temp.mig_count('$lock_s138$')::text || '/' || pg_temp.mig_count('$post_s138$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s138$', null),
  '55000:s138_preflight:procedure_videos(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it restates');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.procedure_videos for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
drop policy procedure_videos_select on public.procedure_videos$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
alter policy procedure_videos_delete on public.procedure_videos using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
alter policy procedure_videos_update on public.procedure_videos using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
drop policy aal2_gate on public.procedure_videos$x$),
  '55000:s138_preflight:procedure_videos(policies) drifted, procedure_videos(rule_names) drifted / '
  '55000:s138_preflight:procedure_videos(policies) drifted, procedure_videos(rule_names) drifted / '
  '55000:s138_preflight:procedure_videos(policies) drifted / '
  '55000:s138_preflight:procedure_videos(policies) drifted / '
  '55000:s138_preflight:procedure_videos(rule_names) drifted',
  'P3: an extra rule, a missing rule, a changed delete rule, a changed USING of update or a missing session rule stops the preflight');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;
create or replace function public.rls_orgs_with_module(p_module text) returns setof uuid language sql stable security definer set search_path = '' as $f$ select null::uuid where false $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_permission(text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter function public.is_org_member(uuid) set search_path = ''$x$),
  '55000:s138_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:s138_preflight:public.rls_orgs_with_permission(text) drifted / '
  '55000:s138_preflight:public.is_org_member(uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'categories:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'categories:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('staff', 'categories:manage')$x$),
  '55000:s138_preflight:role_default_permissions drifted / 55000:s138_preflight:role_default_permissions drifted / '
  '55000:s138_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin and manager hold categories:manage by default and no other role does (the guard against leaving a default role without it)');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter table public.procedure_videos force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter table public.procedure_videos disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter table public.procedures disable row level security$x$),
  '55000:s138_preflight:public.procedure_videos(rls) drifted / 55000:s138_preflight:public.procedure_videos(rls) drifted / '
  '55000:s138_preflight:public.procedures(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.procedure_videos for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;revoke delete on public.procedure_videos from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;revoke insert on public.procedure_videos from anon$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter table public.procedure_videos drop constraint procedure_videos_thumbnail_path_safe$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;alter table public.procedure_videos add constraint zz_probe check (order_idx < 1000) not valid$x$),
  '55000:s138_preflight:triggers drifted / 55000:s138_preflight:privileges drifted / 55000:s138_preflight:privileges drifted / '
  '55000:s138_preflight:constraints drifted / 55000:s138_preflight:constraints drifted',
  'P7: an extra trigger, privileges other than the ones this migration expects, and a missing or extra constraint stop the preflight');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_permission(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;revoke execute on function public.is_org_member(uuid) from public, authenticated$x$),
  '55000:s138_preflight:public.rls_orgs_with_permission(text) drifted / 55000:s138_preflight:public.is_org_member(uuid) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || format($x$;insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, 'someone/else/old.mp4', 20)$x$,
      md5('s138-p2-' || :orgA::text)::uuid, :orgA))
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || format($x$;insert into public.procedure_videos (procedure_id, organization_id, storage_path, thumbnail_path, order_idx) values (%L, %L, %L, 'someone/else/old.poster.jpg', 20)$x$,
      md5('s138-p2-' || :orgA::text)::uuid, :orgA, :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/ok.mp4'))
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || format($x$;insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 20)$x$,
      md5('s138-p2-' || :orgA::text)::uuid, :orgA, :orgB || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/ok.mp4'))
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || format($x$;insert into public.procedure_videos (procedure_id, organization_id, storage_path, thumbnail_path, order_idx) values (%L, %L, %L, %L, 20)$x$,
      md5('s138-p2-' || :orgA::text)::uuid, :orgA, :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/ok.mp4', :orgA || '/' || md5('s138-p2-' || :orgA::text)::uuid || '/ok.poster.jpg'))
  || ' / ' || pg_temp.try_block('$pre_s138$', pg_temp.pre_state() || $x$;comment on table public.procedure_videos is 'unrelated change'$x$),
  '55000:s138_preflight:existing_rows exists / 55000:s138_preflight:existing_rows exists / 55000:s138_preflight:existing_rows exists / ok / ok',
  'P9: a stored video or poster path that does not fit its row stops the preflight (nothing is changed for it); rows that fit, and a change the rules do not depend on, do not');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s138$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.procedure_videos') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the table and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s138$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s138$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s138$', $$revoke delete on public.procedure_videos from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s138$', $$comment on policy procedure_videos_insert on public.procedure_videos is null$$)
  || ' / ' || pg_temp.try_block('$post_s138$', $y$create or replace function public.rls_orgs_with_module(p_module text) returns setof uuid language sql stable security definer set search_path = '' as $f$ select null::uuid where false $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s138$', $$create trigger zz_probe before insert on public.procedure_videos for each row execute function public.tg_set_updated_at()$$)
  || ' / ' || pg_temp.try_block('$post_s138$', $$alter policy procedure_videos_delete on public.procedure_videos using (true)$$)
  || ' / ' || pg_temp.try_block('$post_s138$', $$alter table public.procedure_videos drop constraint procedure_videos_storage_path_safe$$),
  '55000:s138_postcheck:comments drifted, procedure_videos(policies) drifted / '
  '55000:s138_postcheck:privileges drifted / '
  '55000:s138_postcheck:comments drifted / '
  '55000:s138_postcheck:public.rls_orgs_with_module(text) drifted / '
  '55000:s138_postcheck:triggers drifted / '
  '55000:s138_postcheck:procedure_videos(policies) drifted / '
  '55000:s138_postcheck:constraints drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, a trigger, a constraint or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration;
-- the result is the labels of the cases (insert, as a manager) that no longer
-- give the listed result. The expected labels are taken from the case list.
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    )$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where expect = 'E'),
  'X1: a mutant insert rule without the path terms accepts, or lets through to the constraints, every case that must be refused');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label like 'no: poster%'),
  'X2: a mutant insert rule without the poster term accepts exactly the cases whose only fault is the poster');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_update on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id))$x$,
    format($c$select pg_temp.case_diff('u', 'authenticated', %L) || '#' || pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where expect = 'E') || '#',
  'X3: a mutant update rule without the path terms accepts, or lets through to the constraints, every case that must be refused on update, while insert still refuses them');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || '[0-9a-f-]{36}' || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/' || '[0-9a-f-]{36}' || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label in ('no: own organization, other organization''s procedure', 'no: own organization, own other procedure', 'no: poster of the other procedure')),
  'X4: a mutant that asks for any procedure folder (not the row''s own) accepts exactly the cases in another procedure''s folder');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || '[0-9a-f-]{36}' || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || '[0-9a-f-]{36}' || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label = 'no: another organization, own procedure'),
  'X5: a mutant that asks for any organization folder (not the row''s own) accepts exactly the case in another organization''s folder with the row''s procedure id');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label in ('no: four extensions', 'no: extension of 11 characters', 'no: trailing slash')),
  'X6: a mutant without the end anchor accepts the names with a fourth extension, an extension of 11 characters or a trailing slash');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ (procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ (procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label in ('no: leading slash', 'no: text before the organization')),
  'X7: a mutant without the start anchor accepts the names with text or a slash before the organization');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,5}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,5}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where label = 'no: four extensions'),
  'X8: a mutant that allows five extensions accepts the name with four');
select is(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is not null
         and procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  (select string_agg(label, ' | ' order by n) from cs where expect = '1' and thumb is null),
  'X9: a mutant that requires a poster refuses every case without one');
select isnt(
  pg_temp.txt_after($x$
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id)
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}(.[A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/' || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}(.[A-Za-z0-9]{1,10}){1,3}$')))$x$,
    format($c$select pg_temp.case_diff('i', 'authenticated', %L)$c$, :u_mgr)),
  '',
  'X10: a mutant whose extension separator is any character accepts names that the form refuses (no extension, signs and spaces in the name)');

-- ═══ PART Z: nothing was changed by any undone attempt ═════════════════════
select is(
  (select count(*)::text from public.procedure_videos where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.procedure_videos where title is not null)
  || '/' || (select string_agg(storage_path, ',' order by id) from public.procedure_videos where id in (md5('s138-v1-' || :orgA::text)::uuid, md5('s138-v2-' || :orgA::text)::uuid)),
  '4/0/' || (select string_agg(storage_path, ',' order by id) from (
      select id, :orgA || '/' || md5('s138-p1-' || :orgA::text)::uuid || '/' || md5('s138-f' || n || '-' || :orgA)::uuid || e as storage_path
        from (values (md5('s138-v1-' || :orgA::text)::uuid, 1, '.mp4'), (md5('s138-v2-' || :orgA::text)::uuid, 2, '.webm')) v(id, n, e)) w),
  'Z1: after every attempt the fixture rows are as they were planted');

select * from finish();
rollback;
