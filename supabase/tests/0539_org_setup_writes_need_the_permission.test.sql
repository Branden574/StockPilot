-- supabase/tests/0539_org_setup_writes_need_the_permission.test.sql
-- Proves migration 0539 (organization setup writes need the permission).
--
-- An admin writes warehouses, charters and their links only while holding
-- organization:update, the permission the app asks before every such write.
-- The three write rules (warehouses_admin_write, charters_admin_write,
-- wc_admin_write) ask the admin role and the permission, in USING and in
-- WITH CHECK. The owner, and an owner-level Act-as seat, hold the permission
-- by role. Reads, the organizations rule and every grant are unchanged.
--
-- PART K  (K1-K5)    Kept working: every write shape lands for the owner, an
--                    admin with the default permission, an admin whose role
--                    revoke is overridden for the person, a live Act-as seat,
--                    and the service role.
-- PART R  (R1-R12)   Refused: an admin without the permission (per person,
--                    per role), members below admin with or without the
--                    permission, a disabled account, an expired Act-as seat,
--                    an admin of another organization, a non-member, anon.
-- PART S  (S1-S4)    Reads are unchanged.
-- PART D  (D1-D2)    The organizations rule and the industry template apply
--                    function are unchanged.
-- PART T  (T1-T10)   The rules as the catalog deparses them, the pinned
--                    helper bodies, triggers, grants, comments, and the
--                    conjuncts of wc_admin_write that are kept.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X7)    Mutation controls: each term and clause is the one that
--                    refuses (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 05390000. Run via `supabase test db` after `supabase db reset`.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(54);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.charters',
  'public.organizations',
  'public.warehouse_charters',
  'public.warehouses'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'05390000-0000-4000-8000-00000000000a\''
\set orgB  '\'05390000-0000-4000-8000-00000000000b\''
\set orgC  '\'05390000-0000-4000-8000-00000000000c\''
\set u_own '\'05390000-0000-4000-8000-0000000000a1\''
\set u_a1  '\'05390000-0000-4000-8000-0000000000a2\''
\set u_a2  '\'05390000-0000-4000-8000-0000000000a3\''
\set u_mg  '\'05390000-0000-4000-8000-0000000000a4\''
\set u_m0  '\'05390000-0000-4000-8000-0000000000a5\''
\set u_sg  '\'05390000-0000-4000-8000-0000000000a6\''
\set u_vw  '\'05390000-0000-4000-8000-0000000000a7\''
\set u_dis '\'05390000-0000-4000-8000-0000000000a8\''
\set u_exp '\'05390000-0000-4000-8000-0000000000a9\''
\set u_liv '\'05390000-0000-4000-8000-0000000000aa\''
\set u_bo  '\'05390000-0000-4000-8000-0000000000b1\''
\set u_a3  '\'05390000-0000-4000-8000-0000000000b2\''
\set u_a4  '\'05390000-0000-4000-8000-0000000000b3\''
\set u_s0  '\'05390000-0000-4000-8000-0000000000b4\''
\set u_cad '\'05390000-0000-4000-8000-0000000000c1\''
\set u_non '\'05390000-0000-4000-8000-0000000000d1\''
\set whA   '\'05390000-0000-4000-8000-0000000000e1\''
\set whA2  '\'05390000-0000-4000-8000-0000000000e2\''
\set whB   '\'05390000-0000-4000-8000-0000000000e3\''
\set whC   '\'05390000-0000-4000-8000-0000000000e4\''
\set chA1  '\'05390000-0000-4000-8000-0000000000f1\''
\set chA2  '\'05390000-0000-4000-8000-0000000000f2\''
\set chB1  '\'05390000-0000-4000-8000-0000000000f3\''
\set chB2  '\'05390000-0000-4000-8000-0000000000f4\''
\set chC1  '\'05390000-0000-4000-8000-0000000000f5\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_own, 'own@s54.invalid', '{}'), (:u_a1, 'a1@s54.invalid', '{}'), (:u_a2, 'a2@s54.invalid', '{}'),
  (:u_mg, 'mg@s54.invalid', '{}'), (:u_m0, 'm0@s54.invalid', '{}'), (:u_sg, 'sg@s54.invalid', '{}'),
  (:u_vw, 'vw@s54.invalid', '{}'), (:u_dis, 'dis@s54.invalid', '{}'), (:u_exp, 'exp@s54.invalid', '{}'),
  (:u_liv, 'liv@s54.invalid', '{}'), (:u_bo, 'bo@s54.invalid', '{}'), (:u_a3, 'a3@s54.invalid', '{}'),
  (:u_a4, 'a4@s54.invalid', '{}'), (:u_s0, 's0@s54.invalid', '{}'), (:u_cad, 'cad@s54.invalid', '{}'),
  (:u_non, 'non@s54.invalid', '{}');
insert into public.organizations (id, name, slug) values
  (:orgA, 'S54 Org A', 's54-org-a'), (:orgB, 'S54 Org B', 's54-org-b'), (:orgC, 'S54 Org C', 's54-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_a1, 'admin', now()),   (:orgA, :u_a2, 'admin', now()),
  (:orgA, :u_mg, 'manager', now()),  (:orgA, :u_m0, 'manager', now()), (:orgA, :u_sg, 'staff', now()),
  (:orgA, :u_vw, 'viewer', now()),   (:orgA, :u_dis, 'admin', now()),
  (:orgB, :u_bo, 'owner', now()),    (:orgB, :u_a3, 'admin', now()),   (:orgB, :u_a4, 'admin', now()),
  (:orgB, :u_s0, 'staff', now()),    (:orgC, :u_cad, 'admin', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_a2,  'organization:update', false),   -- per-person revoke
  (:orgA, :u_mg,  'organization:update', true),    -- a manager granted the permission
  (:orgA, :u_own, 'organization:update', false),   -- a stray row on the owner
  (:orgB, :u_a4,  'organization:update', true);    -- a person grant over the role revoke
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgA, 'staff', 'organization:update', true),   -- staff granted the permission role-wide
  (:orgB, 'admin', 'organization:update', false);  -- admins revoked role-wide
insert into public.charters (id, organization_id, name, code) values
  (:chA1, :orgA, 'S54 Charter A1', 'S54CA1'), (:chA2, :orgA, 'S54 Charter A2', 'S54CA2'),
  (:chB1, :orgB, 'S54 Charter B1', 'S54CB1'), (:chB2, :orgB, 'S54 Charter B2', 'S54CB2'),
  (:chC1, :orgC, 'S54 Charter C1', 'S54CC1');
insert into public.warehouses (id, organization_id, name, code) values
  (:whA, :orgA, 'S54 Depot A', 'S54WA'), (:whA2, :orgA, 'S54 Depot A2', 'S54WA2'),
  (:whB, :orgB, 'S54 Depot B', 'S54WB'), (:whC, :orgC, 'S54 Depot C', 'S54WC');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :whA, :chA1), (:orgB, :whB, :chB1);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id)
  values (:orgA, :u_sg, :whA) on conflict do nothing;

create temp table fx (org uuid, wh uuid, c1 uuid, c2 uuid, other_wh uuid, other_org uuid);
insert into fx values
  (:orgA, :whA, :chA1, :chA2, :whC, :orgC),
  (:orgB, :whB, :chB1, :chB2, :whC, :orgC);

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
    raise exception using errcode = 'XX539', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX539' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, or E for a refusal by the rule (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- The eleven write shapes of the Data API against one organization's rows
-- (fx), as p_as with p_sub's claims, joined with '/':
--   warehouses insert, update name, update status, update is_public_orderable,
--   charters insert, update, delete, links insert, delete, update, warehouses delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.warehouses (organization_id, name, code) values (%L, 'Depot New', 'ZN') returning id$q$, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.warehouses set name = 'Renamed' where id = %L$q$, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.warehouses set status = 'archived' where id = %L$q$, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.warehouses set is_public_orderable = true where id = %L$q$, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.charters (organization_id, name, code) values (%L, 'Charter New', 'ZC') returning id$q$, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.charters set name = 'Renamed' where id = %L$q$, f.c1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.charters where id = %L$q$, f.c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (%L, %L, %L) returning warehouse_id$q$, f.org, f.wh, f.c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.warehouse_charters where warehouse_id = %L and charter_id = %L$q$, f.wh, f.c1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.warehouse_charters set created_at = created_at where warehouse_id = %L and charter_id = %L$q$, f.wh, f.c1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.warehouses where id = %L$q$, f.wh));
end $$;

-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.shapes_after(p_prep text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.shapes(p_as, p_sub, p_org);
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  return v;
end $$;

-- One attempt after p_prep, ALWAYS undone.
create function pg_temp.att_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.att(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  return v;
end $$;

-- The rules of one table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    -- Re-pinned by 0540: T6 lists the sign-in policy guard it adds; the replays run on the organizations triggers this file's preflight pinned, so try_block drops the guard first (inside its undone block).
    execute 'drop trigger organizations_mfa_policy_guard on public.organizations';
    -- Re-pinned by 0620: the whole-table SELECT of authenticated on organizations is put back inside each undone block (the blocks pin the state before it).
    execute 'grant select on public.organizations to authenticated';
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0539', p_tag);
    raise exception using errcode = 'XX539', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX539' then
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
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  return v;
end $$;

-- The rules before 0539, restated in an undone block.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses for all to authenticated
  using ((select public.has_org_role(organization_id, 'admin')))
  with check ((select public.has_org_role(organization_id, 'admin')));
drop policy if exists charters_admin_write on public.charters;
create policy charters_admin_write on public.charters for all to authenticated
  using ((select public.has_org_role(organization_id, 'admin')))
  with check ((select public.has_org_role(organization_id, 'admin')));
drop policy if exists wc_admin_write on public.warehouse_charters;
create policy wc_admin_write on public.warehouse_charters for all to authenticated
  using (
    exists (
      select 1
      from public.charters c
      where c.id = warehouse_charters.charter_id
        and ( select public.has_org_role(c.organization_id, 'admin') )
    )
  )
  with check (
    exists (
      select 1
      from public.charters c
      where c.id = warehouse_charters.charter_id
        and ( select public.has_org_role(c.organization_id, 'admin') )
    )
    and ( select public.warehouse_in_org(
            warehouse_charters.warehouse_id,
            (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id)
          ) )
    and warehouse_charters.organization_id = (
      select c.organization_id
      from public.charters c
      where c.id = warehouse_charters.charter_id
    )
  )
$p$
$f$;

-- ── The rules, as the catalog deparses them ─────────────────────────────────
create function pg_temp.old_select_w() returns text language sql as $$ select $t$warehouses_select|r|true|authenticated|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), id, 'read'::text)))|-$t$ $$;
create function pg_temp.perm_w() returns text language sql as $$ select $t$(( SELECT has_org_role(warehouses.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, 'organization:update'::text) AS has_permission))$t$ $$;
create function pg_temp.perm_c() returns text language sql as $$ select $t$(( SELECT has_org_role(charters.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, 'organization:update'::text) AS has_permission))$t$ $$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_own, :orgA), '1/1/1/1/1/1/1/1/1/1/E',
  'K1: the owner (with a stray override row of granted=false) lands every write shape; a warehouse DELETE has no privilege (42501)');
select is(pg_temp.shapes('authenticated', :u_a1, :orgA), '1/1/1/1/1/1/1/1/1/1/E',
  'K2: an admin holding the default permission lands every write shape, RETURNING included');
select is(pg_temp.shapes('authenticated', :u_a4, :orgB), '1/1/1/1/1/1/1/1/1/1/E',
  'K3: an admin under a role-wide revoke but granted the permission for the person lands every write shape (the person wins)');
select is(pg_temp.shapes('authenticated', :u_liv, :orgA), '1/1/1/1/1/1/1/1/1/1/E',
  'K4: a live Act-as owner seat lands every write shape');
select is(pg_temp.shapes('service_role', null, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K5: the service role lands every write shape, and its warehouse DELETE too');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_a2, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R1: an admin whose permission is revoked for the person: inserts are refused (42501), updates and deletes change 0 rows');
select is(pg_temp.shapes('authenticated', :u_a3, :orgB), 'E/0/0/0/E/0/0/E/0/0/E',
  'R2: an admin under a role-wide revoke: the same refusals');
select is(pg_temp.shapes('authenticated', :u_mg, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R3: a manager granted the permission for the person is refused (the role floor)');
select is(pg_temp.shapes('authenticated', :u_sg, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R4: staff granted the permission role-wide are refused');
select is(pg_temp.shapes('authenticated', :u_m0, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R5: a manager without the grant is refused');
select is(pg_temp.shapes('authenticated', :u_s0, :orgB), 'E/0/0/0/E/0/0/E/0/0/E',
  'R6: staff without the grant are refused');
select is(pg_temp.shapes('authenticated', :u_vw, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R7: a viewer is refused');
select is(pg_temp.shapes('authenticated', :u_dis, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R8: a disabled admin is refused');
select is(pg_temp.shapes('authenticated', :u_exp, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R9: an expired Act-as owner seat is refused');
select is(pg_temp.shapes('authenticated', :u_cad, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R10: an admin of another organization is refused');
select is(pg_temp.shapes('authenticated', :u_non, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R11: a signed-in person who is a member of nothing is refused');
select is(pg_temp.shapes('anon', null, :orgA), 'E/0/0/0/E/0/0/E/0/0/E',
  'R12: anon is refused');

-- ═══ PART S: reads are unchanged ════════════════════════════════════════════
create function pg_temp.counts(p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text; v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    select (select count(*) from public.warehouses where organization_id = p_org)::text
        || '/' || (select count(*) from public.charters where organization_id = p_org)::text
        || '/' || (select count(*) from public.warehouse_charters where organization_id = p_org)::text into v;
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.counts(:u_a2, :orgA), pg_temp.counts(:u_a1, :orgA),
  'S1: an admin whose permission is revoked for the person reads as many warehouses, charters and links as an admin who holds it');
select is(pg_temp.counts(:u_a3, :orgB), pg_temp.counts(:u_bo, :orgB),
  'S2: an admin under a role-wide revoke reads as many as the owner of the organization');
select is(pg_temp.counts(:u_sg, :orgA), '1/2/1',
  'S3: staff (granted the permission role-wide) read their one assigned warehouse, both charters and the link');
select is(pg_temp.counts(:u_vw, :orgA), '0/2/1',
  'S4: a viewer reads the charters and links, and no unassigned warehouse');

-- ═══ PART D: what does not change ═══════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_a2, $q$update public.organizations set public_request_blurb = 'S54 blurb' where id = '05390000-0000-4000-8000-00000000000a'$q$)
  || '/' || pg_temp.att('authenticated', :u_a3, $q$update public.organizations set public_request_blurb = 'S54 blurb' where id = '05390000-0000-4000-8000-00000000000b'$q$),
  'ok:1/ok:1',
  'D1: the organizations rule is unchanged: an admin whose permission is revoked updates the organization row');
select is(
  pg_temp.att('authenticated', :u_a2, $q$select public.apply_industry_pack('05390000-0000-4000-8000-00000000000a', 'distribution', '[]'::jsonb, '{}'::jsonb)$q$),
  'ok:1',
  'D2: the industry template function, which asks the admin role and the organizations rule, runs for an admin whose permission is revoked');

-- ═══ PART T: the rules, the helpers, triggers, grants, comments ═════════════
select is(pg_temp.pols('public.warehouses'),
  'warehouses_admin_write|*|true|authenticated|' || pg_temp.perm_w() || '|' || pg_temp.perm_w() || E'\n' || pg_temp.old_select_w(),
  'T1: warehouses_admin_write is FOR ALL TO authenticated with the role and the permission in USING and in WITH CHECK; warehouses_select is unchanged');
select is(pg_temp.pols('public.charters'),
  'charters_admin_write|*|true|authenticated|' || pg_temp.perm_c() || '|' || pg_temp.perm_c() || E'\n'
  || $t$charters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-$t$,
  'T2: charters_admin_write likewise; charters_select is unchanged');
select is(pg_temp.pols('public.warehouse_charters'),
  $t$wc_admin_write|*|true|authenticated|(EXISTS ( SELECT 1
   FROM charters c
  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, 'organization:update'::text) AS has_permission))))|((EXISTS ( SELECT 1
   FROM charters c
  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, 'organization:update'::text) AS has_permission)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id
           FROM charters c
          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id
   FROM charters c
  WHERE (c.id = warehouse_charters.charter_id))))
wc_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-$t$,
  'T3: wc_admin_write asks the role and the permission in USING and in the first conjunct of WITH CHECK, and keeps the warehouse and stamp conjuncts word for word; wc_select is unchanged');
select is(pg_temp.pols('public.organizations'),
  $t$organizations_delete|d|true|authenticated|( SELECT has_org_role(organizations.id, 'owner'::text) AS has_org_role)|-
organizations_select|r|true|authenticated|( SELECT is_org_member(organizations.id) AS is_org_member)|-
organizations_update|w|true|authenticated|( SELECT has_org_role(organizations.id, 'admin'::text) AS has_org_role)|( SELECT has_org_role(organizations.id, 'admin'::text) AS has_org_role)$t$,
  'T4: the organizations rules are unchanged');
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner) || ':' || p.proconfig::text, E'\n' order by p.oid::regprocedure::text)
     from pg_proc p
    where p.oid in ('public.has_org_role(uuid,text)'::regprocedure, 'public.has_permission(uuid,text)'::regprocedure,
                    'public.is_org_member(uuid)'::regprocedure, 'public.warehouse_in_org(uuid,uuid)'::regprocedure)),
  E'has_org_role(uuid,text)=10422b29a6e15acd003d4f11ed28e90c:true:postgres:{search_path=public}\n'
  'has_permission(uuid,text)=cc0accdad7e2fdf4f88aa82aa887e85f:true:postgres:{search_path=public}\n'
  'is_org_member(uuid)=76492a6556e9f6a7c33d942aa9726f9f:true:postgres:{search_path=public}\n'
  'warehouse_in_org(uuid,uuid)=f2be5534bb6d64be28a9ee2dacc3d46d:true:postgres:{search_path=public}',
  'T5: the four helper bodies the rules call are the ones this migration was written against (md5, definer, owner, search_path)');
select is(
  (select string_agg(c.relname || '=' || x.trg, E'\n' order by c.relname)
     from (select t.tgrelid, string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C") as trg
             from pg_trigger t where not t.tgisinternal group by t.tgrelid) x
     join pg_class c on c.oid = x.tgrelid
    where c.oid in ('public.warehouses'::regclass, 'public.charters'::regclass, 'public.warehouse_charters'::regclass, 'public.organizations'::regclass)),
  E'charters=charters_set_updated_at:O,trg_zz_charters_organization_fixed:O\n'
  'organizations=organizations_billing_guard:O,organizations_logo_guard:O,organizations_mfa_policy_guard:O,organizations_set_updated_at:O,trg_seed_org_modules:O,trg_zz_record_mfa_policy_change:O\n'
  'warehouses=trg_seed_warehouse_locations:O,trg_warehouses_all_warehouse_access:O,trg_zz_forget_draw_scope:O,trg_zz_warehouses_organization_fixed:O,warehouses_set_updated_at:O',
  'T6: the triggers of the four tables are unchanged (warehouse_charters has none)');
select is(
  (select string_agg(r.role || '.' || c.t || '=' || has_table_privilege(r.role, 'public.' || c.t, 'select')::text || has_table_privilege(r.role, 'public.' || c.t, 'insert')::text
                     || has_table_privilege(r.role, 'public.' || c.t, 'update')::text || has_table_privilege(r.role, 'public.' || c.t, 'delete')::text, ' ' order by c.t, r.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r(role), (values ('warehouses'), ('charters'), ('warehouse_charters'), ('organizations')) c(t)),
  'anon.charters=truetruetruetrue authenticated.charters=truetruetruetrue service_role.charters=truetruetruetrue '
  'anon.organizations=truetruetruetrue authenticated.organizations=falsetruetruetrue service_role.organizations=truetruetruetrue '
  'anon.warehouse_charters=truetruetruetrue authenticated.warehouse_charters=truetruetruetrue service_role.warehouse_charters=truetruetruetrue '
  'anon.warehouses=truetruetruefalse authenticated.warehouses=truetruetruefalse service_role.warehouses=truetruetruetrue',
  'T7: the privileges of anon, authenticated and service_role on the four tables are unchanged');
select is(
  (select string_agg(c.relname || '.' || pol.polname, ', ' order by c.relname, pol.polname)
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
     join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where c.oid in ('public.warehouses'::regclass, 'public.charters'::regclass, 'public.warehouse_charters'::regclass)),
  'charters.charters_admin_write, warehouse_charters.wc_admin_write, warehouses.warehouses_admin_write',
  'T8: each of the three write rules carries its comment');
-- The kept conjuncts of the link rule.
select is(
  pg_temp.att('authenticated', :u_a1, format($q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (%L, %L, %L)$q$,
    '05390000-0000-4000-8000-00000000000c'::uuid, '05390000-0000-4000-8000-0000000000e1'::uuid, '05390000-0000-4000-8000-0000000000f2'::uuid))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (%L, %L, %L)$q$,
    '05390000-0000-4000-8000-00000000000a'::uuid, '05390000-0000-4000-8000-0000000000e4'::uuid, '05390000-0000-4000-8000-0000000000f2'::uuid)),
  'ERR:42501:new row violates row-level security policy for table "warehouse_charters" / ERR:42501:new row violates row-level security policy for table "warehouse_charters"',
  'T9: an admin who holds the permission cannot insert a link stamped with another organization, or one naming another organization''s warehouse');
-- A row stamped with the wrong organization stays removable (USING has no stamp term).
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (:orgC, :whA, :chA2);
select is(
  pg_temp.att('authenticated', :u_a1, $q$delete from public.warehouse_charters where warehouse_id = '05390000-0000-4000-8000-0000000000e1' and charter_id = '05390000-0000-4000-8000-0000000000f2'$q$),
  'ok:1',
  'T10: a link row that carries the wrong organization stamp can be deleted by an admin who holds the permission (USING has no stamp term)');
delete from public.warehouse_charters where warehouse_id = :whA and charter_id = :chA2;

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('0539', '$pre539$')::text || '/' || pg_temp.mig_count('0539', '$lock539$')::text || '/' || pg_temp.mig_count('0539', '$post539$')::text,
  '2/1/1',
  'P0: the CLI recorded 0539''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre539$', null),
  '55000:s54_preflight:public.charters(policies) drifted, public.warehouse_charters(policies) drifted, public.warehouses(policies) drifted',
  'P1: run again after 0539, the preflight stops before changing anything (55000): the three rule sets are no longer the ones it replaces');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before 0539 the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;
drop policy warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses for all to authenticated
  using ((select public.has_org_role(organization_id, 'manager'))) with check ((select public.has_org_role(organization_id, 'admin')))$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.charters for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;
drop policy organizations_update on public.organizations;
create policy organizations_update on public.organizations for update to authenticated
  using ((select public.has_org_role(id, 'admin')) and (select public.has_permission(id, 'organization:update')))
  with check ((select public.has_org_role(id, 'admin')))$x$),
  '55000:s54_preflight:public.warehouses(policies) drifted / '
  '55000:s54_preflight:public.charters(policies) drifted / '
  '55000:s54_preflight:public.organizations(policies) drifted',
  'P3: a changed expression, an extra rule, or a changed organizations rule stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;alter function public.warehouse_in_org(uuid, uuid) set search_path = public, pg_temp$x$),
  '55000:s54_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s54_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s54_preflight:public.warehouse_in_org(uuid,uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'organization:update'$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'organization:update')$x$),
  '55000:s54_preflight:role_default_permissions drifted / 55000:s54_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless the admin role holds organization:update by default (the guard against locking every admin out)');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;alter table public.warehouses force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;alter table public.charters disable row level security$x$),
  '55000:s54_preflight:public.warehouses(rls) drifted / 55000:s54_preflight:public.charters(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.warehouse_charters for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;alter table public.charters disable trigger charters_set_updated_at$x$),
  '55000:s54_preflight:triggers drifted / 55000:s54_preflight:triggers drifted',
  'P7: an extra or a disabled trigger on the tables stops the preflight');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;revoke insert on public.charters from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;grant delete on public.warehouses to authenticated$x$),
  '55000:s54_preflight:privileges drifted / 55000:s54_preflight:privileges drifted',
  'P8: privileges other than the ones this migration expects stop the preflight');
select is(
  pg_temp.try_block('$pre539$', pg_temp.pre_state() || $x$;revoke execute on function public.warehouse_in_org(uuid, uuid) from authenticated$x$),
  '55000:s54_preflight:public.warehouse_in_org(uuid,uuid) drifted',
  'P9: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('0539', '$lock539$'), array['public']),
  'none / public.charters=AccessExclusiveLock, public.warehouse_charters=AccessExclusiveLock, public.warehouses=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the three tables and on no other public table');
select is(
  pg_temp.try_block('$post539$', null),
  'ok',
  'A2: the post-check passes on the state 0539 leaves');
select is(
  pg_temp.try_block('$post539$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post539$', $$grant delete on public.warehouses to authenticated$$)
  || ' / ' || pg_temp.try_block('$post539$', $$comment on policy wc_admin_write on public.warehouse_charters is null$$)
  || ' / ' || pg_temp.try_block('$post539$', $y$create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post539$', $$alter table public.charters disable trigger charters_set_updated_at$$)
  || ' / ' || pg_temp.try_block('$post539$', $$drop policy organizations_update on public.organizations$$),
  '55000:s54_postcheck:comments drifted, public.charters(policies) drifted, public.warehouse_charters(policies) drifted, public.warehouses(policies) drifted / '
  '55000:s54_postcheck:privileges drifted / '
  '55000:s54_postcheck:comments drifted / '
  '55000:s54_postcheck:public.has_permission(uuid,text) drifted / '
  '55000:s54_postcheck:triggers drifted / '
  '55000:s54_postcheck:public.organizations(policies) drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a helper, a trigger or the organizations rules are not as 0539 intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after 0539.
select is(
  pg_temp.shapes_after($x$
drop policy warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses for all to authenticated
  using ((select public.has_org_role(warehouses.organization_id, 'admin')))
  with check ((select public.has_org_role(warehouses.organization_id, 'admin')))$x$, 'authenticated', :u_a2, :orgA),
  '1/1/1/1/E/0/0/E/0/0/E',
  'X1: a mutant without the permission term in warehouses_admin_write lets the revoked admin write warehouses (the term is what refuses)');
select is(
  pg_temp.shapes_after($x$
drop policy charters_admin_write on public.charters;
create policy charters_admin_write on public.charters for all to authenticated
  using ((select public.has_org_role(charters.organization_id, 'admin')))
  with check ((select public.has_org_role(charters.organization_id, 'admin')))$x$, 'authenticated', :u_a2, :orgA),
  'E/0/0/0/1/1/1/E/0/0/E',
  'X2: a mutant without the permission term in charters_admin_write lets the revoked admin write charters');
select is(
  pg_temp.shapes_after($x$
drop policy wc_admin_write on public.warehouse_charters;
create policy wc_admin_write on public.warehouse_charters for all to authenticated
  using (exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
                   and (select public.has_org_role(c.organization_id, 'admin'))))
  with check (
    exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
              and (select public.has_org_role(c.organization_id, 'admin'))
              and (select public.has_permission(c.organization_id, 'organization:update')))
    and (select public.warehouse_in_org(warehouse_charters.warehouse_id,
           (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id)))
    and warehouse_charters.organization_id = (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id))$x$,
    'authenticated', :u_a2, :orgA),
  'E/0/0/0/E/0/0/E/1/E/E',
  'X3: a mutant without the permission term in the link rule''s USING lets the revoked admin delete links (the insert and the update stay refused by WITH CHECK)');
select is(
  pg_temp.shapes_after($x$
drop policy wc_admin_write on public.warehouse_charters;
create policy wc_admin_write on public.warehouse_charters for all to authenticated
  using (exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
                   and (select public.has_org_role(c.organization_id, 'admin'))
                   and (select public.has_permission(c.organization_id, 'organization:update'))))
  with check (
    exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
              and (select public.has_org_role(c.organization_id, 'admin')))
    and (select public.warehouse_in_org(warehouse_charters.warehouse_id,
           (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id)))
    and warehouse_charters.organization_id = (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id))$x$,
    'authenticated', :u_a2, :orgA),
  'E/0/0/0/E/0/0/1/0/0/E',
  'X4: a mutant without the permission term in the link rule''s WITH CHECK lets the revoked admin insert links (USING alone does not refuse the insert: both clauses are needed)');
select is(
  pg_temp.att_after($x$
drop policy wc_admin_write on public.warehouse_charters;
create policy wc_admin_write on public.warehouse_charters for all to authenticated
  using (exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
                   and (select public.has_org_role(c.organization_id, 'admin'))
                   and (select public.has_permission(c.organization_id, 'organization:update'))))
  with check (
    exists (select 1 from public.charters c where c.id = warehouse_charters.charter_id
              and (select public.has_org_role(c.organization_id, 'admin'))
              and (select public.has_permission(c.organization_id, 'organization:update')))
    and (select public.warehouse_in_org(warehouse_charters.warehouse_id,
           (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id))))$x$,
    'authenticated', :u_a1, format($q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (%L, %L, %L)$q$,
      '05390000-0000-4000-8000-00000000000c'::uuid, '05390000-0000-4000-8000-0000000000e1'::uuid, '05390000-0000-4000-8000-0000000000f2'::uuid)),
  'ok:1',
  'X5: a mutant without the stamp conjunct lands a link stamped with another organization (T9 proves the conjunct is kept)');
select is(
  pg_temp.shapes_after($x$
drop policy warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses for all to authenticated
  using ((select public.has_permission(warehouses.organization_id, 'organization:update')))
  with check ((select public.has_permission(warehouses.organization_id, 'organization:update')))$x$, 'authenticated', :u_mg, :orgA),
  '1/1/1/1/E/0/0/E/0/0/E',
  'X6: a mutant without the role term lets a manager who holds the permission write warehouses (the role floor is what refuses R3)');
select is(
  pg_temp.att_after(pg_temp.pre_state() || $x$;
alter policy charters_admin_write on public.charters
  with check ((select public.has_org_role(charters.organization_id, 'admin')) and (select public.has_permission(charters.organization_id, 'organization:update')))$x$,
    'authenticated', :u_a2, format($q$delete from public.charters where id = %L$q$, '05390000-0000-4000-8000-0000000000f2'::uuid)),
  'ok:1',
  'X7: restating only WITH CHECK (an ALTER POLICY) leaves USING as it was, so the revoked admin deletes a charter (each clause is restated whole)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.warehouses where organization_id in (:orgA, :orgB, :orgC))
  || '/' || (select count(*)::text from public.charters where organization_id in (:orgA, :orgB, :orgC))
  || '/' || (select count(*)::text from public.warehouse_charters where organization_id in (:orgA, :orgB, :orgC))
  || '/' || (select coalesce(public_request_blurb, '-') from public.organizations where id = :orgA),
  '4/5/2/-',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
