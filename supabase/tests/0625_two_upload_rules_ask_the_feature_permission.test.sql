-- supabase/tests/0625_two_upload_rules_ask_the_feature_permission.test.sql
-- Proves migration 0625 (the insert rules of the maintenance-photos and
-- exception-evidence buckets ask what the feature that owns the bucket asks).
--
-- "maintenance-photos org write": the first folder of the name is an
-- organization in which the caller holds maintenance_requests:submit and the
-- maintenance_requests module is on, and the account is not disabled.
-- "exception-evidence org write": the whole name is {uuid}/{uuid}/{uuid}.ext as
-- before, the first folder is an organization in which the caller holds
-- items:read and stock:adjust, and the account is not disabled (no module term,
-- no warehouse term). A first folder that is not a uuid is a plain refusal in
-- both. The session rule aal2_gate is untouched. Reads, updates and deletes of
-- both buckets have no rule.
--
-- PART K  (K1-K7)   Kept working: owner, admin, manager, staff (and viewer for
--                   maintenance) for both buckets, a per-person grant, a live
--                   Act-as seat, the server's thumbnail name, an organization
--                   whose maintenance module is off for exceptions, the
--                   service role.
-- PART R  (R1-R9)   Refused: a viewer without stock:adjust (exceptions), a
--                   member of a module-off organization and a member whose
--                   permission is switched off (maintenance), an expired
--                   Act-as seat, a disabled account, a pending member,
--                   another organization's folder, a non-uuid first folder
--                   (a plain refusal, no error), anon, a name shape the
--                   exception rule does not accept, another bucket under
--                   either rule's name shape.
-- PART T  (T1-T4)   The rules as the catalog deparses them, every other rule
--                   of the table, the helpers and their grants, no read,
--                   update or delete rule for the two buckets.
-- PART P  (P0-P8)   The migration's own preflight, replayed from the
--                   statements the CLI recorded.
-- PART A  (A1-A3)   The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X11)  Mutation controls (every mutant is built in an undone
--                   block): each term of each rule is the one that refuses.
-- PART Z  (Z1)      Every undone attempt wrote nothing.
--
-- Fixtures as the test superuser. Every attempt as an API role runs through
-- pg_temp.att or pg_temp.cnt, which switch role and claims inside a
-- subtransaction that is always undone. Namespace 62500000.
-- Run via `supabase test db` after `supabase db reset`.

begin;
select plan(44);

\set orgA  '\'62500000-0000-4000-8000-00000000000a\''
\set orgB  '\'62500000-0000-4000-8000-00000000000b\''
\set orgC  '\'62500000-0000-4000-8000-00000000000c\''
\set orgE  '\'62500000-0000-4000-8000-00000000000e\''
\set u_own '\'62500000-0000-4000-8000-0000000000a1\''
\set u_ad  '\'62500000-0000-4000-8000-0000000000a2\''
\set u_mg  '\'62500000-0000-4000-8000-0000000000a3\''
\set u_st  '\'62500000-0000-4000-8000-0000000000a4\''
\set u_vw  '\'62500000-0000-4000-8000-0000000000a5\''
\set u_vwg '\'62500000-0000-4000-8000-0000000000a6\''
\set u_stn '\'62500000-0000-4000-8000-0000000000a7\''
\set u_sta '\'62500000-0000-4000-8000-0000000000a8\''
\set u_str '\'62500000-0000-4000-8000-0000000000a9\''
\set u_dis '\'62500000-0000-4000-8000-0000000000aa\''
\set u_pen '\'62500000-0000-4000-8000-0000000000ab\''
\set u_exp '\'62500000-0000-4000-8000-0000000000ac\''
\set u_liv '\'62500000-0000-4000-8000-0000000000ad\''
\set u_bo  '\'62500000-0000-4000-8000-0000000000b1\''
\set u_bst '\'62500000-0000-4000-8000-0000000000b2\''
\set u_cst '\'62500000-0000-4000-8000-0000000000c1\''
\set u_evo '\'62500000-0000-4000-8000-0000000000e1\''
\set u_evp '\'62500000-0000-4000-8000-0000000000e2\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s143.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_ad, :u_mg, :u_st, :u_vw, :u_vwg, :u_stn, :u_sta, :u_str, :u_dis, :u_pen, :u_exp, :u_liv,
                    :u_bo, :u_bst, :u_cst, :u_evo, :u_evp]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S143 Org A', 's143-org-a'), (:orgB, 'S143 Org B', 's143-org-b'),
  (:orgC, 'S143 Org C', 's143-org-c'), (:orgE, 'S143 Org E', 's143-org-e');
-- The maintenance module: on in A, C and E; off in B (the organizations start with it off).
update public.organization_modules set enabled = true
 where organization_id in (:orgA, :orgC, :orgE) and module_id = 'maintenance_requests';
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_ad, 'admin', now()), (:orgA, :u_mg, 'manager', now()),
  (:orgA, :u_st, 'staff', now()), (:orgA, :u_vw, 'viewer', now()), (:orgA, :u_vwg, 'viewer', now()),
  (:orgA, :u_stn, 'staff', now()), (:orgA, :u_sta, 'staff', now()), (:orgA, :u_str, 'staff', now()),
  (:orgA, :u_dis, 'admin', now()),
  (:orgB, :u_bo, 'owner', now()), (:orgB, :u_bst, 'staff', now()),
  (:orgC, :u_cst, 'staff', now()),
  (:orgE, :u_evo, 'viewer', now()), (:orgE, :u_evp, 'viewer', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_pen, 'staff', null);
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_vwg, 'stock:adjust', true),                -- a viewer granted stock:adjust by person
  (:orgA, :u_stn, 'maintenance_requests:submit', false), -- a staff member whose own maintenance setting is off
  (:orgA, :u_sta, 'stock:adjust', false),               -- a staff member whose own stock:adjust is off
  (:orgA, :u_str, 'items:read', false),                 -- a staff member whose own items:read is off
  (:orgE, :u_evp, 'maintenance_requests:submit', true); -- a viewer granted it by person while the role's is off
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgE, 'viewer', 'maintenance_requests:submit', false);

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
    raise exception using errcode = 'XS143', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS143' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows touched, E for a refusal (42501), or the sqlstate of any other error.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- A maintenance photo name, a thumbnail name and an exception photo name for an organization.
create function pg_temp.mp(p_org text, p_n int) returns text language sql as $$
  select p_org || '/62500000-0000-4000-8000-0000000000c1/' || md5('s143-m-' || p_n)::uuid || '.png' $$;
create function pg_temp.mt(p_org text, p_n int) returns text language sql as $$
  select p_org || '/62500000-0000-4000-8000-0000000000c1/' || md5('s143-m-' || p_n)::uuid || '-thumb.webp' $$;
create function pg_temp.ep(p_org text, p_n int) returns text language sql as $$
  select p_org || '/62500000-0000-4000-8000-0000000000d1/' || md5('s143-e-' || p_n)::uuid || '.jpg' $$;

-- An upload of one object into a bucket as the member: rows written, E, or an error code.
create function pg_temp.up(p_sub uuid, p_bucket text, p_name text) returns text language sql as $$
  select pg_temp.sh('authenticated', p_sub, format('insert into storage.objects (bucket_id, name) values (%L, %L)', p_bucket, p_name))
$$;
create function pg_temp.upm(p_sub uuid, p_org uuid, p_n int) returns text language sql as $$
  select pg_temp.up(p_sub, 'maintenance-photos', pg_temp.mp(p_org::text, p_n)) $$;
create function pg_temp.upe(p_sub uuid, p_org uuid, p_n int) returns text language sql as $$
  select pg_temp.up(p_sub, 'exception-evidence', pg_temp.ep(p_org::text, p_n)) $$;

-- A select that returns one text value, as p_as with p_sub's claims, always undone.
create function pg_temp.cnt(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS143', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> 'XS143' then v := 'ERR:' || v_state; end if;
  end;
  return v;
end $$;

-- One attempt after p_prep, ALWAYS undone, as the text of an expression.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XS143', message = 'undo';
  exception when sqlstate 'XS143' then
    null;
  end;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block): the lines of the names in p_names (or of every rule but
-- p_names when p_not), in the order the migration uses.
create function pg_temp.pols(p_names text[], p_not boolean) returns text language plpgsql as $$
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
     where pol.polrelid = to_regclass('storage.objects')
       and ((pol.polname = any (p_names)) <> p_not);
    raise exception using errcode = 'XS143', message = 'undo';
  exception when sqlstate 'XS143' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration (by name, so a renumbering
-- does not touch this file) that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'two_upload_rules_ask_the_feature_permission' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'two_upload_rules_ask_the_feature_permission' and position(p_tag in st) > 0
$$;

-- The two rules as they stood before the migration (0315 and 0375), restated
-- in an undone block (so it also runs on the state after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists "maintenance-photos org write" on storage.objects;
create policy "maintenance-photos org write" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'maintenance-photos'
    and (storage.foldername(name))[1]::uuid in (
      select organization_id from public.organization_members
       where user_id = (select auth.uid()) and accepted_at is not null
    )
    and not exists (
      select 1 from public.user_profiles up
       where up.id = (select auth.uid()) and up.disabled_at is not null
    )
  );
drop policy if exists "exception-evidence org write" on storage.objects;
create policy "exception-evidence org write" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'exception-evidence'
    and name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '\.(jpg|jpeg|png|webp)$')
    and (storage.foldername(name))[1] in (
      select m.organization_id::text
        from public.organization_members m
       where m.user_id = (select auth.uid()) and m.accepted_at is not null
    )
    and not exists (
      select 1 from public.user_profiles up
       where up.id = (select auth.uid()) and up.disabled_at is not null
    )
  )
$p$
$f$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'. For the post-check the setting the
-- preflight keeps (every other rule's md5) is set first, from the state before p_prep.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_tag like '$post%' then
      perform set_config('sp.upload_rules_rest_before', md5(pg_temp.pols(array['maintenance-photos org write', 'exception-evidence org write'], true)), true);
    end if;
    if p_prep is not null then
      execute p_prep;
    end if;
    if p_tag like '$post%' then
      execute pg_temp.mig(p_tag);
      -- the file's own last statement: the bucket update that calls the post-check
      execute pg_temp.mig('update storage.buckets set public = public');
    else
      execute pg_temp.mig(p_tag);
    end if;
    raise exception using errcode = 'XS143', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS143' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(replace(v_msg, ' org write)', '_org_write)'), '([^ ;]+) (drifted|missing)', 'g') m), v_msg);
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
    raise exception using errcode = 'XS143', message = 'undo';
  exception when sqlstate 'XS143' then
    null;
  end;
  return v;
end $$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(
  pg_temp.upm(:u_own, :orgA, 1) || '/' || pg_temp.upm(:u_ad, :orgA, 2) || '/' || pg_temp.upm(:u_mg, :orgA, 3)
  || '/' || pg_temp.upm(:u_st, :orgA, 4) || '/' || pg_temp.upm(:u_vw, :orgA, 5),
  '1/1/1/1/1',
  'K1: owner, admin, manager, staff and viewer (every default role holds the submit permission) upload a maintenance photo under their organization, the module being on');
select is(
  pg_temp.upm(:u_evp, :orgE, 6) || '/' || pg_temp.upm(:u_liv, :orgA, 7),
  '1/1',
  'K2: a viewer granted the submit permission by person while the role''s setting is off, and a live Act-as seat, upload a maintenance photo');
select is(
  pg_temp.up(:u_st, 'maintenance-photos', pg_temp.mt(:orgA, 8)) || '/'
  || pg_temp.up(:u_st, 'maintenance-photos', :orgA || '/62500000-0000-4000-8000-0000000000c1/' || md5('s143-m-9')::uuid || '.webp'),
  '1/1',
  'K3: the two names the service mints for a maintenance photo (the photo and its -thumb.webp) are both accepted under the organization');
select is(
  pg_temp.upe(:u_own, :orgA, 1) || '/' || pg_temp.upe(:u_ad, :orgA, 2) || '/' || pg_temp.upe(:u_mg, :orgA, 3)
  || '/' || pg_temp.upe(:u_st, :orgA, 4),
  '1/1/1/1',
  'K4: owner, admin, manager and staff (items:read and stock:adjust by default) upload an exception photo under their organization');
select is(
  pg_temp.upe(:u_vwg, :orgA, 5) || '/' || pg_temp.upe(:u_liv, :orgA, 6),
  '1/1',
  'K5: a viewer granted stock:adjust by person, and a live Act-as seat, upload an exception photo');
select is(
  pg_temp.upe(:u_bst, :orgB, 7) || '/' || pg_temp.upe(:u_bo, :orgB, 8),
  '1/1',
  'K6: members of an organization whose maintenance module is off upload an exception photo (exceptions have no module term)');
select is(
  pg_temp.sh('service_role', null, format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'maintenance-photos', pg_temp.mt(:orgB, 10)))
  || '/' || pg_temp.sh('service_role', null, format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'exception-evidence', pg_temp.ep(:orgB, 11))),
  '1/1',
  'K7: the service role (finalize, thumbnails) writes both buckets, including an organization whose module is off');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(
  pg_temp.upm(:u_bst, :orgB, 20) || '/' || pg_temp.upm(:u_bo, :orgB, 21),
  'E/E',
  'R1: a member and the owner of an organization whose maintenance module is off cannot upload a maintenance photo');
select is(
  pg_temp.upm(:u_stn, :orgA, 22) || '/' || pg_temp.upm(:u_evo, :orgE, 23),
  'E/E',
  'R2: a staff member whose own submit setting is off, and a viewer whose role''s setting is off, cannot upload a maintenance photo');
select is(
  pg_temp.upe(:u_vw, :orgA, 24) || '/' || pg_temp.upe(:u_sta, :orgA, 25) || '/' || pg_temp.upe(:u_str, :orgA, 26),
  'E/E/E',
  'R3: a viewer without stock:adjust, a staff member whose own stock:adjust is off and one whose own items:read is off cannot upload an exception photo');
select is(
  pg_temp.upm(:u_exp, :orgA, 27) || '/' || pg_temp.upe(:u_exp, :orgA, 28),
  'E/E',
  'R4: an expired Act-as seat uploads neither');
select is(
  pg_temp.upm(:u_dis, :orgA, 29) || '/' || pg_temp.upe(:u_dis, :orgA, 30)
  || '/' || pg_temp.upm(:u_pen, :orgA, 31) || '/' || pg_temp.upe(:u_pen, :orgA, 32),
  'E/E/E/E',
  'R5: a disabled admin and a member who has not accepted uploads neither');
select is(
  pg_temp.upm(:u_st, :orgC, 33) || '/' || pg_temp.upe(:u_st, :orgC, 34)
  || '/' || pg_temp.upm(:u_cst, :orgA, 35) || '/' || pg_temp.upe(:u_cst, :orgA, 36),
  'E/E/E/E',
  'R6: a member cannot upload under another organization''s folder, in either direction');
select is(
  pg_temp.up(:u_st, 'maintenance-photos', 'not-a-uuid/x/y.png') || '/' || pg_temp.up(:u_st, 'exception-evidence', 'not-a-uuid/x/y.jpg')
  || '/' || pg_temp.up(:u_st, 'maintenance-photos', 'x') || '/' || pg_temp.up(:u_st, 'exception-evidence', ''),
  'E/E/E/E',
  'R7: a first folder that is not a uuid is a plain refusal in both rules (42501, no cast error), also a name with no folder');
select is(
  pg_temp.sh('anon', null, format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'maintenance-photos', pg_temp.mp(:orgA, 40)))
  || '/' || pg_temp.sh('anon', null, format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'exception-evidence', pg_temp.ep(:orgA, 41)))
  || '/' || pg_temp.up(:u_st, 'exception-evidence', pg_temp.ep(:orgA, 42) || 'x')
  || '/' || pg_temp.up(:u_st, 'exception-evidence', replace(pg_temp.ep(:orgA, 43), '.jpg', '-thumb.webp'))
  || '/' || pg_temp.up(:u_st, 'exception-evidence', replace(pg_temp.ep(:orgA, 44), '.jpg', '.gif'))
  || '/' || pg_temp.up(:u_st, 'exception-evidence', :orgA || '/62500000-0000-4000-8000-0000000000d1/x/' || md5('s143-e-45')::uuid || '.jpg'),
  'E/E/E/E/E/E',
  'R8: anon, and a staff member with a name the exception rule does not accept (extra characters, a thumbnail name, another extension, a nested folder), are refused');

select is(
  pg_temp.up(:u_st, 'procedure-videos', pg_temp.mp(:orgA, 46)) || '/' || pg_temp.up(:u_st, 'procedure-videos', pg_temp.ep(:orgA, 47))
  || '/' || pg_temp.up(:u_vw, 'item-images', pg_temp.mp(:orgA, 48)),
  'E/E/E',
  'R9: the rules are bound to their bucket: a member who may upload to both cannot write another bucket under either name shape');

-- ═══ PART T: the rules as they are ═════════════════════════════════════════
select is(
  md5(pg_temp.pols(array['maintenance-photos org write'], false)) || '/' || md5(pg_temp.pols(array['exception-evidence org write'], false)),
  '195a5e998255554930ec8e65d5f22be3/f6c761f0328c132b346ca5cfed7a2246',
  'T1: the two rules are exactly the new text, as the catalog deparses them (one INSERT rule for authenticated each)');
select is(
  md5(pg_temp.pols(array['maintenance-photos org write', 'exception-evidence org write'], true))
  || ' ' || (select count(*)::text from pg_policy where polrelid = to_regclass('storage.objects'))
  || ' ' || (select string_agg(polname, ',' order by polname) from pg_policy where polrelid = to_regclass('storage.objects') and not polpermissive)
  || ' ' || (select string_agg(polcmd::text || ':' || polname, ',' order by polname) from pg_policy
              where polrelid = to_regclass('storage.objects') and polname in ('maintenance-photos org write', 'exception-evidence org write')),
  'd824c83bbcfc582d0523ca3d4a18e3f1 34 aal2_gate a:exception-evidence org write,a:maintenance-photos org write',
  'T2: the other 32 rules of the table are as before (md5), the session rule aal2_gate is the only restrictive one and the two rules are INSERT only');
select is(
  (select string_agg(p.proname || '=' || md5(p.prosrc) || ':' || has_function_privilege('authenticated', p.oid, 'execute')::text
                          || ':' || has_function_privilege('anon', p.oid, 'execute')::text || ':' || has_function_privilege('service_role', p.oid, 'execute')::text, ' ' order by p.proname)
     from pg_proc p
    where p.oid in ('public.rls_orgs_with_permission(text)'::regprocedure, 'public.rls_orgs_with_module(text)'::regprocedure,
                    'public.has_permission(uuid,text)'::regprocedure, 'public.module_enabled(uuid,text)'::regprocedure,
                    'public.is_org_member(uuid)'::regprocedure)),
  'has_permission=cc0accdad7e2fdf4f88aa82aa887e85f:true:true:true is_org_member=76492a6556e9f6a7c33d942aa9726f9f:true:true:true '
  'module_enabled=df3260cbcd15f986798e5377d1e95dce:true:false:true rls_orgs_with_module=ffe58d14e55e62bf5c8e98e67b1d3659:true:false:false '
  'rls_orgs_with_permission=c346a5c3447b75be554030c0e505a497:true:false:true',
  'T3: the five helpers the rules and the helpers call are the pinned bodies with the execute grants they have (authenticated, anon, service_role)');
select is(
  (select count(*)::text from pg_policy
    where polrelid = to_regclass('storage.objects') and polcmd <> 'a'
      and (polname like '%maintenance-photos%' or polname like '%exception-evidence%'
           or pg_get_expr(polqual, polrelid) like '%maintenance-photos%' or pg_get_expr(polqual, polrelid) like '%exception-evidence%'
           or pg_get_expr(polwithcheck, polrelid) like '%maintenance-photos%' or pg_get_expr(polwithcheck, polrelid) like '%exception-evidence%'))
  || '/' || pg_temp.cnt('authenticated', :u_own, $q$select count(*)::text from storage.objects where bucket_id in ('maintenance-photos', 'exception-evidence')$q$)
  || '/' || pg_temp.sh('authenticated', :u_own, $q$update storage.buckets set public = public where id in ('maintenance-photos', 'exception-evidence')$q$)
  || '/' || pg_temp.sh('authenticated', :u_own, $q$delete from storage.buckets where id in ('maintenance-photos', 'exception-evidence')$q$),
  '0/0/0/E',
  'T4: no select, update or delete rule names either bucket: a member reads no object of them, an update of a bucket row touches none, and a delete is refused');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_upload_rules_a$')::text || '/' || pg_temp.mig_count('$pre_upload_rules_b$')::text || '/'
  || pg_temp.mig_count('$lock_upload_rules$')::text || '/' || pg_temp.mig_count('$post_upload_rules')::text,
  '1/1/1/3',
  'P0: the CLI recorded the migration''s two preflight blocks, its lock prelude and its three post-check functions (this file runs that text)');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', null),
  '55000:upload_rules_preflight:storage.objects(exception-evidence_org_write) drifted, storage.objects(maintenance-photos_org_write) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): both rules are no longer the ones it restates');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state()) || '/' || pg_temp.try_block('$pre_upload_rules_b$', pg_temp.pre_state()),
  'ok/ok',
  'P2: on the two rules before the migration both preflight blocks pass');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
create policy zz_probe on storage.objects for select to authenticated using (bucket_id = 'maintenance-photos')$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
create policy zz_probe on storage.objects for update to authenticated using (true) with check (bucket_id = 'exception-evidence')$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
drop policy aal2_gate on storage.objects$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
create policy zz_probe on storage.objects as restrictive for all to authenticated using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
drop policy "exception-evidence org write" on storage.objects$x$),
  '55000:upload_rules_preflight:storage.objects(other_rules) drifted / '
  '55000:upload_rules_preflight:storage.objects(other_rules) drifted / '
  '55000:upload_rules_preflight:storage.objects(restrictive_rules) drifted, storage.objects(session_rule) drifted / '
  '55000:upload_rules_preflight:storage.objects(restrictive_rules) drifted / '
  '55000:upload_rules_preflight:storage.objects(exception-evidence_org_write) drifted',
  'P3: another rule naming either bucket, no session rule, a second restrictive rule, or a missing rule stops the preflight');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
create or replace function public.rls_orgs_with_permission(p_permission text) returns setof uuid language sql stable security definer set search_path = '' as $f$ select organization_id from public.organization_members $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_module(text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;alter function public.has_permission(uuid, text) set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;alter function public.module_enabled(uuid, text) volatile$x$),
  '55000:upload_rules_preflight:public.rls_orgs_with_permission(text) drifted / '
  '55000:upload_rules_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:upload_rules_preflight:public.has_permission(uuid,text) drifted / '
  '55000:upload_rules_preflight:public.module_enabled(uuid,text) drifted',
  'P4: a changed body, security mode, search_path or volatility on a helper stops the preflight and names it');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'staff' and permission = 'stock:adjust'$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'viewer' and permission = 'maintenance_requests:submit'$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('viewer', 'stock:adjust')$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'items:read'$x$),
  '55000:upload_rules_preflight:role_default_permissions drifted / 55000:upload_rules_preflight:role_default_permissions drifted / '
  '55000:upload_rules_preflight:role_default_permissions drifted / 55000:upload_rules_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless the default holders of the three permissions are the ones the rules rely on (the guard against locking out a default role)');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;
create policy zz_probe on storage.objects for select to authenticated using (bucket_id = 'item-images')$x$),
  'ok',
  'P6: a rule of another bucket does not stop the preflight (the file owns its two rules only; the post-check A3 stops it if the other rules change)');
select is(
  pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;update storage.buckets set public = true where id = 'exception-evidence'$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_a$', pg_temp.pre_state() || $x$;update storage.buckets set public = true where id = 'maintenance-photos'$x$),
  '55000:upload_rules_preflight:storage.buckets drifted / 55000:upload_rules_preflight:storage.buckets drifted',
  'P7: a public bucket stops the preflight');
select is(
  pg_temp.try_block('$pre_upload_rules_b$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_permission(text) from public, anon, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_upload_rules_b$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_module(text) from public, anon, authenticated$x$)
  ,
  '55000:upload_rules_preflight:public.rls_orgs_with_permission(text) drifted / 55000:upload_rules_preflight:public.rls_orgs_with_module(text) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer; the grants on the storage schema belong to the storage admin and are not changed from a test)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_upload_rules$'), array['public', 'auth', 'storage', 'realtime'])
  || ' / ' || (position('lock table only public.user_profiles' in pg_temp.mig('$lock_upload_rules$')) > 0)::text,
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'storage.objects') l))
  || ' / true',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on storage.objects and every existing table supautils.policy_grants lists for the role, ACCESS SHARE on public.user_profiles (the guard''s table), and nothing before it');
select is(
  pg_temp.try_block('$post_upload_rules', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_upload_rules', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$alter policy "exception-evidence org write" on storage.objects with check (bucket_id = 'exception-evidence')$x$)
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$create policy zz_probe on storage.objects for select to authenticated using (bucket_id = 'item-images')$x$)
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$drop policy "maintenance-photos org write" on storage.objects$x$)
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$revoke execute on function public.rls_orgs_with_module(text) from public, anon, authenticated$x$)
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$drop policy aal2_gate on storage.objects$x$)
  || ' / ' || pg_temp.try_block('$post_upload_rules', $x$revoke execute on function public.rls_orgs_with_permission(text) from public, anon, authenticated$x$),
  '55000:upload_rules_postcheck:storage.objects(exception-evidence_org_write) drifted, storage.objects(maintenance-photos_org_write) drifted / '
  '55000:upload_rules_postcheck:storage.objects(exception-evidence_org_write) drifted / '
  '55000:upload_rules_postcheck:storage.objects(policies) drifted / '
  '55000:upload_rules_postcheck:storage.objects(maintenance-photos_org_write) drifted / '
  '55000:upload_rules_postcheck:helpers drifted / '
  '55000:upload_rules_postcheck:storage.objects(policies) drifted / '
  '55000:upload_rules_postcheck:helpers drifted',
  'A3: the post-check, called by the last statement of the file, stops the file when a rule is the old text, another text, missing, or an extra rule appears, or the session rule is gone, or a helper is not callable as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
create function pg_temp.mut_m(p_check text) returns text language sql as $f$
  select format($p$
drop policy "maintenance-photos org write" on storage.objects;
create policy "maintenance-photos org write" on storage.objects for insert to authenticated
  with check (%s)$p$, p_check)
$f$;
create function pg_temp.mut_e(p_check text) returns text language sql as $f$
  select format($p$
drop policy "exception-evidence org write" on storage.objects;
create policy "exception-evidence org write" on storage.objects for insert to authenticated
  with check (%s)$p$, p_check)
$f$;
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$objects.bucket_id = 'maintenance-photos'
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.upm(%L, %L, 50) || '/' || pg_temp.upm(%L, %L, 51)$q$, :u_stn, :orgA, :u_evo, :orgE)),
  '1/1',
  'X1: a mutant maintenance rule without the permission term lets in the staff member and the viewer whose setting is off (R2 proves the term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$objects.bucket_id = 'maintenance-photos'
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('maintenance_requests:submit') o)$c$),
    format($q$select pg_temp.upm(%L, %L, 52)$q$, :u_bst, :orgB)),
  '1',
  'X2: a mutant maintenance rule without the module term lets in a member of the module-off organization (R1 proves the term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$objects.bucket_id = 'maintenance-photos'
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.upm(%L, %L, 53)$q$, :u_stn, :orgA)),
  '1',
  'X3: a mutant maintenance rule that asks another permission lets in a staff member whose submit setting is off (the key is maintenance_requests:submit)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$objects.bucket_id = 'maintenance-photos'
      and (storage.foldername(objects.name))[1]::uuid in (select o from public.rls_orgs_with_permission('maintenance_requests:submit') o)
      and (storage.foldername(objects.name))[1]::uuid in (select o from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.up(%L, 'maintenance-photos', 'not-a-uuid/x/y.png')$q$, :u_st)),
  'ERR:22P02',
  'X4: a mutant that compares the first folder as a uuid raises a cast error for a non-uuid folder (R7 proves the plain refusal)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$(storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('maintenance_requests:submit') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.up(%L, 'maintenance-photos', %L) || '/' || pg_temp.up(%L, 'maintenance-photos', %L)$q$,
           :u_st, pg_temp.mp(:orgA, 54), :u_dis, pg_temp.mp(:orgA, 55))),
  '1/E',
  'X5: a mutant without the not-disabled guard behaves the same (the helpers already refuse a disabled account: the guard is kept as a deliberate hedge and is pinned by the rule text T1 and the post-check A3, not by behaviour)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_e($c$objects.bucket_id = 'exception-evidence'
      and objects.name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)$c$),
    format($q$select pg_temp.upe(%L, %L, 56) || '/' || pg_temp.upe(%L, %L, 57)$q$, :u_vw, :orgA, :u_sta, :orgA)),
  '1/1',
  'X6: a mutant exception rule without the stock:adjust term lets in a viewer and a staff member whose stock:adjust is off (R3 proves the term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_e($c$objects.bucket_id = 'exception-evidence'
      and objects.name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('stock:adjust') o)$c$),
    format($q$select pg_temp.upe(%L, %L, 58)$q$, :u_str, :orgA)),
  '1',
  'X7: a mutant exception rule without the items:read term lets in a staff member whose items:read is off (R3 proves the term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_e($c$objects.bucket_id = 'exception-evidence'
      and objects.name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('stock:adjust') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.upe(%L, %L, 59)$q$, :u_bst, :orgB)),
  'E',
  'X8: a mutant exception rule that also asks the maintenance module refuses the module-off organization (K6 proves the rule has no module term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_e($c$objects.bucket_id = 'exception-evidence'
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('stock:adjust') o)$c$),
    format($q$select pg_temp.up(%L, 'exception-evidence', %L) || '/' || pg_temp.up(%L, 'exception-evidence', %L)$q$,
           :u_st, replace(pg_temp.ep(:orgA, 60), '.jpg', '-thumb.webp'), :u_st, replace(pg_temp.ep(:orgA, 61), '.jpg', '.gif'))),
  '1/1',
  'X9: a mutant exception rule without the name shape accepts a thumbnail name and another extension (R8 proves the shape is kept)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_m($c$(storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('maintenance_requests:submit') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)$c$),
    format($q$select pg_temp.up(%L, 'procedure-videos', %L)$q$, :u_st, pg_temp.mp(:orgA, 62))),
  '1',
  'X10: a mutant maintenance rule without the bucket term lets a staff member write another bucket (R9 proves the term)');
select is(
  pg_temp.txt_after(
    pg_temp.mut_e($c$objects.name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)
      and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('stock:adjust') o)$c$),
    format($q$select pg_temp.up(%L, 'procedure-videos', %L)$q$, :u_st, pg_temp.ep(:orgA, 63))),
  '1',
  'X11: a mutant exception rule without the bucket term lets a staff member write another bucket (R9 proves the term)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from storage.objects where bucket_id in ('maintenance-photos', 'exception-evidence')),
  '0',
  'Z1: the undone attempts wrote nothing');

select * from finish();
rollback;
