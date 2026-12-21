-- supabase/tests/0566_member_writes_follow_permission.test.sql
-- Proves migration 0566 (membership write rules follow the app's permission checks).
--
-- Changing a membership row (role, delivery-driver flag, warehouse access) and
-- removing a member ask the database for the permission the app asks
-- (members:update_role, members:invite, members:remove), on top of the role
-- the rules already asked for. The owner, and an owner-level Act-as seat,
-- hold every permission by role. Members below admin write nothing here, with
-- or without the permission: the role floor stays. A member may still remove
-- their own row. Reads and every grant are unchanged.
--
-- PART K  (K1-K9)    Kept working: every default role, the service role, the
--                    person's own removal, and the paths that run as the
--                    table's owner or in SECURITY DEFINER code.
-- PART R  (R1-R10)   Refused: an admin without the permission (per person and
--                    per role), the role floor for members below admin, a
--                    disabled account, an expired Act-as seat, another
--                    organization, a non-member, anon; the guard's sentences;
--                    the 0393 guard's own refusals still hold.
-- PART S  (S1)       Reads are unchanged.
-- PART T  (T1-T6)    The rules as the catalog deparses them, the bystander
--                    rules, the function's posture, the triggers, the grants,
--                    the comments.
-- PART P  (P0-P8)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X7)    Mutation controls (every mutant is built in an undone
--                    block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 61620000. Run via `supabase test db` after `supabase db reset`.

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
end $$;
select plan(51);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.organization_members'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'61620000-0000-4000-8000-00000000000a\''
\set orgB  '\'61620000-0000-4000-8000-00000000000b\''
\set orgC  '\'61620000-0000-4000-8000-00000000000c\''
\set u_own '\'61620000-0000-4000-8000-0000000000a1\''
\set u_a1  '\'61620000-0000-4000-8000-0000000000a2\''
\set u_a2  '\'61620000-0000-4000-8000-0000000000a3\''
\set u_a3  '\'61620000-0000-4000-8000-0000000000a4\''
\set u_a4  '\'61620000-0000-4000-8000-0000000000a5\''
\set u_a5  '\'61620000-0000-4000-8000-0000000000a6\''
\set u_a6  '\'61620000-0000-4000-8000-0000000000a7\''
\set u_mg  '\'61620000-0000-4000-8000-0000000000a8\''
\set u_m0  '\'61620000-0000-4000-8000-0000000000a9\''
\set u_sg  '\'61620000-0000-4000-8000-0000000000aa\''
\set u_sg2 '\'61620000-0000-4000-8000-0000000000ab\''
\set u_vw  '\'61620000-0000-4000-8000-0000000000ac\''
\set u_dis '\'61620000-0000-4000-8000-0000000000ad\''
\set u_exp '\'61620000-0000-4000-8000-0000000000ae\''
\set u_liv '\'61620000-0000-4000-8000-0000000000af\''
\set u_ab  '\'61620000-0000-4000-8000-0000000000b0\''
\set u_bo  '\'61620000-0000-4000-8000-0000000000b1\''
\set u_ba  '\'61620000-0000-4000-8000-0000000000b2\''
\set u_bg  '\'61620000-0000-4000-8000-0000000000b3\''
\set u_bs  '\'61620000-0000-4000-8000-0000000000b4\''
\set u_bs2 '\'61620000-0000-4000-8000-0000000000b5\''
\set u_cad '\'61620000-0000-4000-8000-0000000000c1\''
\set u_non '\'61620000-0000-4000-8000-0000000000d2\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s61b.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_a1, :u_a2, :u_a3, :u_a4, :u_a5, :u_a6, :u_mg, :u_m0, :u_sg, :u_sg2, :u_vw, :u_dis, :u_exp,
                    :u_liv, :u_ab, :u_bo, :u_ba, :u_bg, :u_bs, :u_bs2, :u_cad, :u_non]::uuid[]) u;
insert into public.organizations (id, name, slug, plan, access_tier, all_modules_comp) values
  (:orgA, 'S61b Org A', 's61b-org-a', 'free', null, true), (:orgB, 'S61b Org B', 's61b-org-b', 'free', null, true),
  (:orgC, 'S61b Org C', 's61b-org-c', 'free', null, false);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_a1, 'admin', now()),   (:orgA, :u_a2, 'admin', now()),
  (:orgA, :u_a3, 'admin', now()),    (:orgA, :u_a4, 'admin', now()),   (:orgA, :u_a5, 'admin', now()),
  (:orgA, :u_a6, 'admin', now()),    (:orgA, :u_mg, 'manager', now()), (:orgA, :u_m0, 'manager', now()),
  (:orgA, :u_sg, 'staff', now()),    (:orgA, :u_sg2, 'staff', now()),  (:orgA, :u_vw, 'viewer', now()),
  (:orgA, :u_dis, 'admin', now()),   (:orgA, :u_ab, 'admin', now()),
  (:orgB, :u_bo, 'owner', now()),    (:orgB, :u_ba, 'admin', now()),   (:orgB, :u_bg, 'admin', now()),
  (:orgB, :u_ab, 'admin', now()),    (:orgB, :u_bs, 'staff', now()),   (:orgB, :u_bs2, 'staff', now()),
  (:orgC, :u_cad, 'admin', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_a2, 'members:update_role', false), (:orgA, :u_a2, 'members:invite', false), (:orgA, :u_a2, 'members:remove', false),
  (:orgA, :u_a3, 'members:update_role', false),   -- keeps members:invite and members:remove
  (:orgA, :u_a4, 'members:invite', false),        -- keeps members:update_role and members:remove
  (:orgA, :u_a5, 'members:remove', false),        -- keeps both of the others
  (:orgA, :u_a6, 'members:update_role', false), (:orgA, :u_a6, 'members:invite', false),   -- keeps members:remove
  (:orgA, :u_mg, 'members:update_role', true), (:orgA, :u_mg, 'members:invite', true), (:orgA, :u_mg, 'members:remove', true),
  (:orgA, :u_own, 'members:update_role', false), (:orgA, :u_own, 'members:remove', false), -- stray rows on the owner
  (:orgB, :u_bg, 'members:update_role', true), (:orgB, :u_bg, 'members:invite', true), (:orgB, :u_bg, 'members:remove', true);
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'admin', 'members:update_role', false), (:orgB, 'admin', 'members:invite', false),
  (:orgB, 'admin', 'members:remove', false);   -- admins of B revoked role-wide

create temp table fx (org uuid, tgt uuid, tgt2 uuid);
insert into fx values (:orgA, :u_sg, :u_sg2), (:orgB, :u_bs, :u_bs2);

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
    raise exception using errcode = 'XX61B', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX61B' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, or E for a refusal (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- p_prep as the current role, then one attempt, ALWAYS undone.
create function pg_temp.att_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    v := pg_temp.att(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when others then
    if sqlstate <> 'XX61B' then v := 'PREPERR:' || sqlerrm; end if;
  end;
  return v;
end $$;

-- The five write shapes of the table, joined with '/':
--  1 role (staff to viewer)   2 delivery-driver flag   3 all_warehouses
--  4 role and all_warehouses in one statement   5 removal of another member
create function pg_temp.mem(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$update public.organization_members set role = 'viewer' where organization_id = %L and user_id = %L$q$, f.org, f.tgt))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, f.org, f.tgt))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.organization_members set all_warehouses = true where organization_id = %L and user_id = %L$q$, f.org, f.tgt))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.organization_members set role = 'viewer', all_warehouses = true where organization_id = %L and user_id = %L$q$, f.org, f.tgt))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, f.org, f.tgt2));
end $$;
-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.after(p_prep text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.mem(p_as, p_sub, p_org);
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when others then
    if sqlstate <> 'XX61B' then v := 'PREPERR:' || sqlerrm; end if;
  end;
  return v;
end $$;

-- The rules after p_prep, ALWAYS undone.
create function pg_temp.pols_after(p_prep text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.pols('public.organization_members');
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when others then
    if sqlstate <> 'XX61B' then v := 'PREPERR:' || sqlerrm; end if;
  end;
  return v;
end $$;
-- The rules of the table as the catalog deparses them (search_path pinned in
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
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when sqlstate 'XX61B' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration (by name, so a renumbering
-- does not touch this file) that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'member_writes_follow_permission' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX61B' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds after p_sql, ALWAYS undone.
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
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when sqlstate 'XX61B' then
    null;
  end;
  return v;
end $$;

-- The rules, the function and the trigger before this migration, restated in
-- an undone block (the rules of 0140).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop trigger if exists trg_zz_organization_members_permission_guard on public.organization_members;
drop function if exists public._guard_organization_member_permissions();
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ));
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (organization_members.user_id = auth.uid() or ( select public.has_org_role(organization_members.organization_id, 'admin') ))
$p$
$f$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(pg_temp.mem('authenticated', :u_own, :orgA), '1/1/1/1/1',
  'K1: the owner (with stray override rows of granted=false) lands every write shape');
select is(pg_temp.mem('authenticated', :u_a1, :orgA), '1/1/1/1/1',
  'K2: an admin holding the default permissions lands every write shape (role, driver flag, warehouse access, both, removal)');
select is(pg_temp.mem('authenticated', :u_bg, :orgB), '1/1/1/1/1',
  'K3: an admin under a role-wide revoke but granted the three permissions for the person lands every shape (the person wins)');
select is(pg_temp.mem('authenticated', :u_liv, :orgA), '1/1/1/1/1',
  'K4: a live Act-as owner seat lands every write shape');
select is(pg_temp.mem('service_role', null, :orgA), '1/1/1/1/1',
  'K5: the service role lands every write shape (invite acceptance, workspace set-up and the crons write as it)');
select is(pg_temp.mem('authenticated', :u_ab, :orgA) || ' // ' || pg_temp.mem('authenticated', :u_bo, :orgB),
  '1/1/1/1/1 // 1/1/1/1/1',
  'K6: an admin of two organizations keeps the default permissions in the first (the second one revoked them role-wide), and the owner of the second one writes everything there');
select is(
  pg_temp.sh('authenticated', :u_sg, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.sh('authenticated', :u_sg2, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.sh('authenticated', :u_vw, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :u_vw)),
  '1 / 0 / 1',
  'K7: a member removes their own row (a staff member and a viewer), and a staff member removes no other: leaving the workspace is kept');
-- Paths that run as the table's owner or in SECURITY DEFINER code.
create function public.zz_s61b_definer_write(p_org uuid, p_user uuid) returns void language sql security definer set search_path = public as $$
  update public.organization_members set role = 'viewer', is_delivery_driver = true, all_warehouses = true where organization_id = p_org and user_id = p_user;
  delete from public.organization_members where organization_id = p_org and user_id = p_user;
$$;
grant execute on function public.zz_s61b_definer_write(uuid, uuid) to authenticated;
select is(
  pg_temp.att('authenticated', :u_a2, format($q$select public.zz_s61b_definer_write(%L, %L)$q$, :orgA, :u_sg)),
  'ok:1',
  'K8: code that runs as the table''s owner (SECURITY DEFINER) changes and removes membership rows for any caller: the rules and the guard key on the role the statement runs as');
-- The phone's request (PATCH on organization_members, role, with a returning clause).
select is(
  pg_temp.att('authenticated', :u_a1, format($q$update public.organization_members set role = 'manager' where organization_id = %L and id = (select id from public.organization_members where organization_id = %L and user_id = %L) returning user_id$q$, :orgA, :orgA, :u_sg))
  || ' / ' || pg_temp.att('authenticated', :u_a4, format($q$update public.organization_members set role = 'manager' where organization_id = %L and id = (select id from public.organization_members where organization_id = %L and user_id = %L) returning user_id$q$, :orgA, :orgA, :u_sg)),
  'ok:1 / ok:1',
  'K9: the phone''s role request lands for an admin with the default permissions and for an admin who holds members:update_role without members:invite');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.mem('authenticated', :u_a2, :orgA), '0/0/0/0/0',
  'R1: an admin without members:update_role, members:invite and members:remove (revoked for the person) changes no membership row and removes no member');
select is(pg_temp.mem('authenticated', :u_ba, :orgB), '0/0/0/0/0',
  'R2: the same when the admin role was revoked the three permissions role-wide');
select is(pg_temp.mem('authenticated', :u_a3, :orgA), 'E/E/1/E/1',
  'R3: an admin without members:update_role only is refused the role and the driver flag (and a statement that carries one of them), and changes warehouse access and removes members');
select is(pg_temp.mem('authenticated', :u_a4, :orgA), '1/1/E/E/1',
  'R4: an admin without members:invite only is refused the warehouse-access flag (and a statement that carries it), and changes roles and the driver flag and removes members');
select is(pg_temp.mem('authenticated', :u_a5, :orgA), '1/1/1/1/0',
  'R5: an admin without members:remove only removes no member, and changes everything else');
select is(pg_temp.mem('authenticated', :u_a6, :orgA), '0/0/0/0/1',
  'R6: an admin without members:update_role and members:invite changes no membership row, and still removes members (members:remove)');
select is(pg_temp.mem('authenticated', :u_mg, :orgA), '0/0/0/0/0',
  'R7: a manager granted all three permissions is still refused every write (the role floor stays)');
select is(
  pg_temp.mem('authenticated', :u_m0, :orgA) || ' // ' || pg_temp.mem('authenticated', :u_vw, :orgA),
  '0/0/0/0/0 // 0/0/0/0/0',
  'R8: a manager and a viewer change no membership row and remove no other member');
select is(
  pg_temp.mem('authenticated', :u_dis, :orgA) || ' // ' || pg_temp.mem('authenticated', :u_exp, :orgA),
  '0/0/0/0/0 // 0/0/0/0/0',
  'R9: a disabled admin and an expired Act-as seat write nothing');
select is(
  pg_temp.mem('authenticated', :u_cad, :orgA) || ' // ' || pg_temp.mem('authenticated', :u_non, :orgA) || ' // ' || pg_temp.mem('anon', null, :orgA),
  '0/0/0/0/0 // 0/0/0/0/0 // 0/0/0/0/0',
  'R10: an admin of another organization, a non-member and anon write nothing');
select is(
  pg_temp.att('authenticated', :u_a3, format($q$update public.organization_members set role = 'viewer' where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.att('authenticated', :u_a3, format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.att('authenticated', :u_a4, format($q$update public.organization_members set all_warehouses = true where organization_id = %L and user_id = %L$q$, :orgA, :u_sg)),
  'ERR:42501:Your account is not allowed to change member roles. / ERR:42501:Your account is not allowed to change member roles. / ERR:42501:Your account is not allowed to change warehouse access.',
  'R11: a change the permission the person lacks decides is refused with one plain sentence, naming roles or warehouse access');
-- The refusals the table had before this migration still hold, for an admin with every permission.
select is(
  pg_temp.att('authenticated', :u_a1, format($q$update public.organization_members set role = 'owner' where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$update public.organization_members set role = 'staff' where organization_id = %L and user_id = %L$q$, :orgA, :u_own))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :u_own))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$update public.organization_members set accepted_at = null where organization_id = %L and user_id = %L$q$, :orgA, :u_sg))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :u_non)),
  'ERR:42501:cannot promote member to owner via direct update / ERR:42501:cannot demote the owner via direct update / ERR:42501:cannot remove the owner via direct delete / ERR:42501:only role, is_delivery_driver and all_warehouses can change on a membership / ERR:42501:permission denied for table organization_members',
  'R12: no promotion to owner, no demotion or removal of the owner, no change of another column and no insert, for an admin who holds every permission (the guards before this migration speak first)');

-- ═══ PART S: reads ══════════════════════════════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_a2, format($q$select 1 from public.organization_members where organization_id = %L$q$, :orgA))
  || ' / ' || pg_temp.sh('authenticated', :u_sg, format($q$select 1 from public.organization_members where organization_id = %L$q$, :orgA))
  || ' / ' || pg_temp.sh('authenticated', :u_cad, format($q$select 1 from public.organization_members where organization_id = %L$q$, :orgA))
  || ' / ' || pg_temp.sh('anon', null, format($q$select 1 from public.organization_members where organization_id = %L$q$, :orgA)),
  '16 / 16 / 0 / 0',
  'S1: reads are unchanged: every member of the organization reads its membership rows (a revoked admin included), another organization and anon read none');

-- ═══ PART T: the catalog ════════════════════════════════════════════════════
select is(pg_temp.pols('public.organization_members'), $t$organization_members_delete|d|true|authenticated|((user_id = ( SELECT auth.uid() AS uid)) OR (( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))|-
organization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role)
organization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-
organization_members_update|w|true|authenticated|(( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, 'members:update_role'::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, 'members:invite'::text) AS has_permission)))|(( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, 'members:update_role'::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, 'members:invite'::text) AS has_permission)))$t$,
  'T1: organization_members holds the select and insert rules as they were (the insert rule is not in use, 0473) and the update and delete rules as restated');
-- Re-pinned by 0562: the list holds the two recording triggers 0562 added to organization_members.
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.organization_members'::regclass and not t.tgisinternal),
  'organization_members_role_guard:O,trg_organization_members_release_open_work:O,trg_zz_forget_draw_scope:O,trg_zz_organization_members_added_by_server:O,trg_zz_organization_members_permission_guard:O,trg_zz_record_member_flags_changed:O,trg_zz_record_member_removed:O,trg_zz_record_member_role_change:O',
  'T2: the triggers of the table are the five of before, the two recorders of 0562 and the new one, all enabled');
select is(
  (select p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner) || '|' || md5(p.prosrc)
     from pg_proc p where p.oid = 'public._guard_organization_member_permissions()'::regprocedure),
  'false|{"search_path=\"\""}|postgres|c0ddc1c2fc733268c916fd98494ec448',
  'T3: the guard function is SECURITY INVOKER with an empty search_path, owned by postgres, with the body the migration pins');
select is(
  (select string_agg(q.role || '=' || has_function_privilege(q.role, 'public._guard_organization_member_permissions()'::regprocedure, 'execute')::text, ',' order by q.role)
     from (values ('anon'), ('authenticated'), ('service_role')) q(role)),
  'anon=false,authenticated=false,service_role=false',
  'T4: no API role may execute the guard function');
select is(
  (select string_agg(r2.role || '=' || case when has_table_privilege(r2.role, 'public.organization_members', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'delete') then 't' else 'f' end, ' ' order by r2.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r2(role)),
  'anon=tftt authenticated=tftt service_role=tttt',
  'T5: the table privileges are as before (no insert for the two API roles, 0473)');
select is(
  (select count(*) from pg_policy pol where pol.polrelid = 'public.organization_members'::regclass
      and pol.polname in ('organization_members_update', 'organization_members_delete')
      and obj_description(pol.oid, 'pg_policy') like 'member-writes:%')::text
  || '/' || (obj_description('public._guard_organization_member_permissions()'::regprocedure, 'pg_proc') is not null)::text
  || '/' || (select (obj_description(t.oid, 'pg_trigger') is not null)::text from pg_trigger t
              where t.tgrelid = 'public.organization_members'::regclass and t.tgname = 'trg_zz_organization_members_permission_guard'),
  '2/true/true',
  'T6: the two rules, the function and the trigger carry their comments');

-- ═══ PART P: the preflight ══════════════════════════════════════════════════
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state()),
  'ok',
  'P0: the preflight passes on the state before the migration');
select is(
  pg_temp.try_block('$pre_s61b$', null),
  '55000:s61b_preflight:public._guard_organization_member_permissions() exists, public.organization_members(policies) drifted, triggers drifted',
  'P1: run again on the state the migration leaves, the preflight stops it (a second run changes nothing)');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public.is_org_member(uuid) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public._guard_organization_member_changes() set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public.tg_membership_rows_added_by_server() security definer$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public.tg_record_member_role_change() security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter function public.tg_organization_members_release_open_work() set lock_timeout = '9s'$x$),
  '55000:s61b_preflight:public.has_permission(uuid,text) drifted / 55000:s61b_preflight:public.has_org_role(uuid,text) drifted / 55000:s61b_preflight:public.is_org_member(uuid) drifted / 55000:s61b_preflight:public._guard_organization_member_changes() drifted / 55000:s61b_preflight:public.tg_membership_rows_added_by_server() drifted / 55000:s61b_preflight:public.tg_record_member_role_change() drifted / 55000:s61b_preflight:public.tg_organization_members_release_open_work() drifted',
  'P2: a changed body, security mode or setting on a helper or on a function the table''s triggers run stops the preflight');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'members:update_role'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'members:invite'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'members:remove'$x$),
  '55000:s61b_preflight:role_default_permissions drifted / 55000:s61b_preflight:role_default_permissions drifted / 55000:s61b_preflight:role_default_permissions drifted',
  'P3: the preflight stops unless the admin role holds members:update_role, members:invite and members:remove by default (the guard against locking every admin out)');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter table public.organization_members force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter table public.organization_members disable row level security$x$),
  '55000:s61b_preflight:public.organization_members(rls) drifted / 55000:s61b_preflight:public.organization_members(rls) drifted',
  'P4: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;create trigger zz_probe before delete on public.organization_members for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;alter table public.organization_members disable trigger organization_members_role_guard$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;create trigger trg_zz_organization_members_permission_guard before update on public.organization_members for each row execute function public.tg_mark_deleted_users()$x$),
  '55000:s61b_preflight:triggers drifted / 55000:s61b_preflight:triggers drifted / 55000:s61b_preflight:triggers drifted',
  'P5: an extra or a disabled trigger on the table, or a trigger already named like the new one, stops the preflight');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;grant insert on public.organization_members to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;revoke delete on public.organization_members from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;revoke truncate, references, trigger, maintain on table public.organization_members from anon, authenticated$x$),
  '55000:s61b_preflight:privileges drifted / 55000:s61b_preflight:privileges drifted / ok',
  'P6: select, insert, update and delete privileges other than the ones the migration expects stop the preflight; the maintenance set is not read, so its clean-up may land before this migration');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;revoke execute on function public.has_permission(uuid, text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;
create function public._guard_organization_member_permissions() returns trigger language plpgsql as $f$ begin return new; end $f$$x$),
  '55000:s61b_preflight:public.has_permission(uuid,text) drifted / 55000:s61b_preflight:public._guard_organization_member_permissions() exists',
  'P7: a helper the signed-in role may not execute stops the preflight (the rules run as the writer); so does a function already named like the new one');
select is(
  pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;
drop policy organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') ) and ( select public.has_permission(organization_members.organization_id, 'members:update_role') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ))$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;drop policy organization_members_select on public.organization_members$x$)
  || ' / ' || pg_temp.try_block('$pre_s61b$', pg_temp.pre_state() || $x$;drop policy organization_members_insert on public.organization_members$x$),
  '55000:s61b_preflight:public.organization_members(policies) drifted / 55000:s61b_preflight:public.organization_members(policies) drifted / 55000:s61b_preflight:public.organization_members(policies) drifted',
  'P8: a change to any rule of the table stops the preflight');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('$lock_s61b$'), array['public']),
  'none / public.organization_members=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on organization_members and no other public table');
select is(
  pg_temp.try_block('$post_s61b$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s61b$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s61b$', $$grant insert on public.organization_members to authenticated$$ )
  || ' / ' || pg_temp.try_block('$post_s61b$', $$comment on policy organization_members_delete on public.organization_members is null$$)
  || ' / ' || pg_temp.try_block('$post_s61b$', $y$create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s61b$', $$alter table public.organization_members disable trigger trg_zz_organization_members_permission_guard$$)
  || ' / ' || pg_temp.try_block('$post_s61b$', $$grant execute on function public._guard_organization_member_permissions() to authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s61b$', $$comment on function public._guard_organization_member_permissions() is null$$)
  || ' / ' || pg_temp.try_block('$post_s61b$', $$create or replace trigger trg_zz_organization_members_permission_guard after update on public.organization_members for each row execute function public._guard_organization_member_permissions()$$),
  '55000:s61b_postcheck:comments drifted, comments drifted, definition drifted, public._guard_organization_member_permissions() drifted, public.organization_members(policies) drifted, triggers drifted / 55000:s61b_postcheck:privileges drifted / 55000:s61b_postcheck:comments drifted / 55000:s61b_postcheck:public.has_permission(uuid,text) drifted / 55000:s61b_postcheck:definition drifted, triggers drifted / 55000:s61b_postcheck:execute drifted / 55000:s61b_postcheck:comments drifted / 55000:s61b_postcheck:definition drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a helper, the trigger or the function''s EXECUTE is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.after($x$
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ))$x$,
    'authenticated', :u_a2, :orgA),
  'E/E/E/E/0',
  'X1: a mutant of the update rule without the permission terms answers the admin without any permission with the column guard''s refusal instead of the rule''s zero rows (R1 pins zero rows: the terms hide the rows, the guard is the second line)');
select is(
  pg_temp.after($x$
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:update_role') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:update_role') ))$x$,
    'authenticated', :u_a3, :orgA)
  || ' // ' ||
  pg_temp.after($x$
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:invite') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:invite') ))$x$,
    'authenticated', :u_a4, :orgA),
  '0/0/0/0/1 // 0/0/0/0/1',
  'X2: a mutant of the update rule that asks only one of the two permissions hides every row from the admin who holds only the other (R3 and R4 pin what each holder lands: the either-key form is what lets warehouse access change for the holder of members:invite alone, and roles for the holder of members:update_role alone)');
select isnt(
  pg_temp.pols_after($x$
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and (( select public.has_permission(organization_members.organization_id, 'members:update_role') )
      or ( select public.has_permission(organization_members.organization_id, 'members:invite') )))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ))$x$),
  pg_temp.pols('public.organization_members'),
  'X3: a mutant that restates only USING (WITH CHECK left as the role alone) is not the text T1 pins: each clause is restated whole');
select is(
  pg_temp.after($x$
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (organization_members.user_id = auth.uid() or ( select public.has_org_role(organization_members.organization_id, 'admin') ))$x$,
    'authenticated', :u_a5, :orgA),
  '1/1/1/1/1',
  'X4: a mutant of the delete rule without members:remove lets the admin without it remove a member (the term is what refuses R5)');
select is(
  pg_temp.after($x$
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:remove') ))$x$,
    'authenticated', :u_a1, :orgA)
  || ' // ' ||
  pg_temp.att_after($x$
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') )
    and ( select public.has_permission(organization_members.organization_id, 'members:remove') ))$x$,
    'authenticated', :u_sg, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :u_sg)),
  '1/1/1/1/1 // ok:0',
  'X5: a mutant of the delete rule without the member''s own-row term refuses a member leaving the workspace (the term is what keeps K7)');
select is(
  pg_temp.after($x$
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (organization_members.user_id = auth.uid() or ( select public.has_permission(organization_members.organization_id, 'members:remove') ))$x$,
    'authenticated', :u_mg, :orgA),
  '0/0/0/0/1',
  'X6: a mutant of the delete rule without the role term lets a manager who holds members:remove remove a member (the role floor is what refuses R7)');
select is(
  pg_temp.after($x$alter table public.organization_members disable trigger trg_zz_organization_members_permission_guard$x$,
    'authenticated', :u_a3, :orgA)
  || ' // ' ||
  pg_temp.after($x$alter table public.organization_members disable trigger trg_zz_organization_members_permission_guard$x$,
    'authenticated', :u_a4, :orgA),
  '1/1/1/1/1 // 1/1/1/1/1',
  'X7: with the trigger disabled the admin who holds only one of the two permissions changes every column (the trigger is what refuses R3 and R4)');
-- Function body mutants (the real function with one arm cut).
create function pg_temp.mut_fn(p_from text, p_to text) returns text language plpgsql as $$
declare v text := pg_get_functiondef('public._guard_organization_member_permissions()'::regprocedure);
begin
  if position(p_from in v) = 0 then raise exception 'mutation target not found: %', p_from; end if;
  return replace(v, p_from, p_to);
end $$;
select is(
  pg_temp.after(pg_temp.mut_fn('members:update_role', 'members:zz_none'), 'authenticated', :u_a4, :orgA)
  || ' // ' || pg_temp.after(pg_temp.mut_fn('members:invite', 'members:zz_none'), 'authenticated', :u_a3, :orgA),
  'E/E/E/E/1 // E/E/E/E/1',
  'X8: a function that asks the wrong key for either arm refuses the holder of the right key (K-shapes hold only because each arm asks its own key)');
select is(
  pg_temp.after(pg_temp.mut_fn('or new.is_delivery_driver is distinct from old.is_delivery_driver', 'or false'), 'authenticated', :u_a3, :orgA),
  'E/1/1/E/1',
  'X9: a function that leaves out the driver flag lets the admin without members:update_role mark a driver');
select is(
  pg_temp.after(pg_temp.mut_fn('if current_user not in (''authenticated'', ''anon'') then', 'if false then'), 'service_role', null, :orgA),
  'E/E/E/E/1',
  'X10: a function that judges every role refuses the service role (invite acceptance and the crons write as it): the exemption of other roles is what K5 relies on');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.organization_members where organization_id in (:orgA, :orgB, :orgC))
  || '/' || (select count(*)::text from public.organization_members where role = 'staff' and organization_id = :orgA and all_warehouses = false and is_delivery_driver = false),
  '23/2',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
