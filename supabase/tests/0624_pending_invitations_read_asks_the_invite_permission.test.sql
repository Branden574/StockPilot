-- supabase/tests/0624_pending_invitations_read_asks_the_invite_permission.test.sql
-- Proves migration 0624 (reading an organization's invitations asks the admin
-- role and the members:invite permission).
--
-- organization_invites_select asks what the table's insert, update and delete
-- rules ask: admin of the organization and members:invite. The owner, and an
-- owner-level Act-as seat, hold every permission by role. Members below admin
-- read none of it, with or without the permission: the role floor stays. The
-- service role and SECURITY DEFINER code are not touched by the rule. Writes,
-- grants and triggers are unchanged.
--
-- PART K  (K1-K8)   Kept working: every default role that reads today (owner,
--                   admin, a live Act-as seat), an admin whose own setting
--                   grants the permission while the role's is off, the service
--                   role, the whole Team page flow of an admin who holds the
--                   permission, and the SECURITY DEFINER removal count.
-- PART R  (R1-R4)   Read none: an admin without the permission (per person and
--                   per role), members below admin (also when granted the
--                   permission), a disabled account, an expired Act-as seat,
--                   another organization, a non-member, the invited person's
--                   own account, anon.
-- PART S  (S1-S2)   The count read of the Admin overview (the page's own
--                   filters, a head count whose error is ignored) answers 0,
--                   without an error, for an admin without the permission and
--                   the true count for one who holds it: the page asks the
--                   permission before it reads, and the web change that does
--                   so goes live before this migration is applied.
-- PART T  (T1-T3)   The rules as the catalog deparses them, the bystander
--                   rules, helpers, triggers, grants, comments.
-- PART P  (P0-P8)   The migration's own preflight, replayed from the
--                   statements the CLI recorded.
-- PART A  (A1-A3)   The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X8)   Mutation controls (every mutant is built in an undone
--                   block): each term of the rule is the one that refuses.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att or pg_temp.cnt, which switch role and claims inside a
-- subtransaction that is always undone, so pgTAP's own statements never run
-- as an API role. The invitation rows are made with computed link values (no
-- literal), and read through the row. Namespace 62400000.
-- Run via `supabase test db` after `supabase db reset`.

begin;
select plan(38);

\set orgA  '\'62400000-0000-4000-8000-00000000000a\''
\set orgB  '\'62400000-0000-4000-8000-00000000000b\''
\set orgC  '\'62400000-0000-4000-8000-00000000000c\''
\set u_own '\'62400000-0000-4000-8000-0000000000a1\''
\set u_ad  '\'62400000-0000-4000-8000-0000000000a2\''
\set u_adx '\'62400000-0000-4000-8000-0000000000a3\''
\set u_mg  '\'62400000-0000-4000-8000-0000000000a4\''
\set u_mgg '\'62400000-0000-4000-8000-0000000000a5\''
\set u_sg  '\'62400000-0000-4000-8000-0000000000a6\''
\set u_vw  '\'62400000-0000-4000-8000-0000000000a7\''
\set u_dis '\'62400000-0000-4000-8000-0000000000a8\''
\set u_exp '\'62400000-0000-4000-8000-0000000000a9\''
\set u_liv '\'62400000-0000-4000-8000-0000000000aa\''
\set u_bo  '\'62400000-0000-4000-8000-0000000000b1\''
\set u_bad '\'62400000-0000-4000-8000-0000000000b2\''
\set u_bag '\'62400000-0000-4000-8000-0000000000b3\''
\set u_cad '\'62400000-0000-4000-8000-0000000000c1\''
\set u_non '\'62400000-0000-4000-8000-0000000000d1\''
\set u_inv '\'62400000-0000-4000-8000-0000000000d2\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s149.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_ad, :u_adx, :u_mg, :u_mgg, :u_sg, :u_vw, :u_dis, :u_exp, :u_liv, :u_bo, :u_bad, :u_bag,
                    :u_cad, :u_non, :u_inv]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S149 Org A', 's149-org-a'), (:orgB, 'S149 Org B', 's149-org-b'), (:orgC, 'S149 Org C', 's149-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_ad, 'admin', now()), (:orgA, :u_adx, 'admin', now()),
  (:orgA, :u_mg, 'manager', now()), (:orgA, :u_mgg, 'manager', now()), (:orgA, :u_sg, 'staff', now()),
  (:orgA, :u_vw, 'viewer', now()), (:orgA, :u_dis, 'admin', now()),
  (:orgB, :u_bo, 'owner', now()), (:orgB, :u_bad, 'admin', now()), (:orgB, :u_bag, 'admin', now()),
  (:orgC, :u_cad, 'admin', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_adx, 'members:invite', false),        -- an admin whose own setting is off
  (:orgA, :u_mgg, 'members:invite', true),         -- a manager granted it: the role floor refuses
  (:orgA, :u_own, 'members:invite', false),        -- a stray row on the owner
  (:orgB, :u_bag, 'members:invite', true);         -- an admin granted it while the role's is off
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'admin', 'members:invite', false);       -- admins of B revoked role-wide

-- Four invitations in A (two pending, one accepted, one withdrawn), two pending
-- in B, one in C. The link values are computed, never typed.
insert into public.organization_invites (id, organization_id, email, role, token, expires_at, invited_by, created_at, accepted_at, revoked_at)
select md5('s149-iv-' || n)::uuid, o, 'inv-' || n || '@s149.invalid', 'staff', md5('s149-link-' || n),
       case when n = 'a4' then now() - interval '1 day' else now() + interval '3 days' end, by_user,
       now() - (ord || ' hours')::interval,
       case when n = 'a3' then now() else null end, case when n = 'a4' then now() else null end
  from (values (1, 'a1', :orgA::uuid, :u_ad::uuid), (2, 'a2', :orgA::uuid, :u_adx::uuid), (3, 'a3', :orgA::uuid, :u_ad::uuid),
               (4, 'a4', :orgA::uuid, :u_ad::uuid), (5, 'b1', :orgB::uuid, :u_bo::uuid), (6, 'b2', :orgB::uuid, :u_bo::uuid),
               (7, 'c1', :orgC::uuid, :u_cad::uuid)) v(ord, n, o, by_user);

create temp table fx (org uuid, usr uuid);
insert into fx values (:orgA, :u_ad), (:orgB, :u_bo);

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
    raise exception using errcode = 'XS149', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS149' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows touched, E for a refusal (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- A select that returns one text value, as p_as with p_sub's claims, always
-- undone: the value, or ERR:<sqlstate> when it raised.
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
    raise exception using errcode = 'XS149', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> 'XS149' then v := 'ERR:' || v_state; end if;
  end;
  return v;
end $$;

-- The number of invitations of p_org that p_as can read (every row, any state).
create function pg_temp.rd(p_as text, p_sub uuid, p_org uuid) returns text language sql as $$
  select pg_temp.cnt(p_as, p_sub, format('select count(*)::text from public.organization_invites where organization_id = %L', p_org))
$$;

-- The Admin overview's count read: the page's own filters, a head count.
create function pg_temp.overview(p_as text, p_sub uuid, p_org uuid) returns text language sql as $$
  select pg_temp.cnt(p_as, p_sub, format($q$select count(id)::text from public.organization_invites
      where organization_id = %L and accepted_at is null and revoked_at is null and expires_at > now()$q$, p_org))
$$;

-- One attempt after p_prep, ALWAYS undone, as the text of a cnt read.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XS149', message = 'undo';
  exception when sqlstate 'XS149' then
    null;
  end;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XS149', message = 'undo';
  exception when sqlstate 'XS149' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration (by name, so a renumbering
-- does not touch this file) that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'pending_invitations_read_asks_the_invite_permission' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'pending_invitations_read_asks_the_invite_permission' and position(p_tag in st) > 0
$$;

-- The read rule as it stood before the migration, restated in an undone block
-- (so it also runs on the state after); its comment goes with the dropped rule.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ))
$p$
$f$;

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
    raise exception using errcode = 'XS149', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS149' then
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
    raise exception using errcode = 'XS149', message = 'undo';
  exception when sqlstate 'XS149' then
    null;
  end;
  return v;
end $$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(
  pg_temp.rd('authenticated', :u_own, :orgA) || '/' || pg_temp.rd('authenticated', :u_ad, :orgA)
  || '/' || pg_temp.rd('authenticated', :u_liv, :orgA),
  '4/4/4',
  'K1: the owner (also with a stray setting row), a default admin and a live Act-as seat read every invitation of their organization');
select is(
  pg_temp.rd('authenticated', :u_bag, :orgB) || '/' || pg_temp.rd('authenticated', :u_bo, :orgB),
  '2/2',
  'K2: an admin whose own setting grants the permission while the role''s is off reads, and so does the owner of that organization');
select is(
  pg_temp.rd('service_role', null, :orgA) || '/' || pg_temp.rd('service_role', null, :orgB) || '/' || pg_temp.rd('service_role', null, :orgC),
  '4/2/1',
  'K3: the service role (the invited person''s page, the sign-up and accept paths) reads every organization''s invitations');
select is(
  pg_temp.cnt('authenticated', :u_ad, format($q$select string_agg(email::text, ',' order by created_at desc) from public.organization_invites
      where organization_id = %L and accepted_at is null and revoked_at is null and expires_at > now()$q$, :orgA)),
  'inv-a1@s149.invalid,inv-a2@s149.invalid',
  'K4: the Pending invites list of an admin who holds the permission (the service''s own filters and order) shows both open invitations');
select is(
  pg_temp.sh('authenticated', :u_ad, format($q$select id from public.organization_invites where organization_id = %L and email = 'inv-a1@s149.invalid'
      and accepted_at is null and revoked_at is null and expires_at > now()$q$, :orgA))
  || '/' || pg_temp.sh('authenticated', :u_ad, format($q$insert into public.organization_invites (organization_id, email, role, token, expires_at, invited_by)
      values (%L, 'new@s149.invalid', 'staff', md5('s149-new'), now() + interval '3 days', %L) returning id$q$, :orgA, :u_ad))
  || '/' || pg_temp.sh('authenticated', :u_ad, format($q$update public.organization_invites set expires_at = now() + interval '7 days'
      where organization_id = %L and id = %L and accepted_at is null and revoked_at is null returning id, expires_at$q$, :orgA, md5('s149-iv-a1')::uuid))
  || '/' || pg_temp.sh('authenticated', :u_ad, format($q$delete from public.organization_invites where organization_id = %L and id = %L returning id, email, role$q$,
      :orgA, md5('s149-iv-a2')::uuid)),
  '1/1/1/1',
  'K5: the duplicate check, the invite with its read-back, the resend renewal with its read-back and the revoke with its read-back all land for an admin who holds the permission');
select is(
  pg_temp.sh('authenticated', :u_ad, format($q$select i.id, o.name from public.organization_invites i join public.organizations o on o.id = i.organization_id
      where i.organization_id = %L and i.id = %L$q$, :orgA, md5('s149-iv-a1')::uuid)),
  '1',
  'K6: the resend fetch with the organization name joined finds the invitation for an admin who holds the permission');
select is(
  pg_temp.cnt('authenticated', :u_ad, format($q$select (public.member_open_work(%L)->>'pendingInvites')$q$,
      (select id from public.organization_members where organization_id = :orgA and user_id = :u_ad)))
  || '/' || pg_temp.cnt('authenticated', :u_adx, format($q$select (public.member_open_work(%L)->>'pendingInvites')$q$,
      (select id from public.organization_members where organization_id = :orgA and user_id = :u_ad))),
  '1/1',
  'K7: the Remove dialog''s count of open invitations (SECURITY DEFINER code) is the same for an admin without the permission as for one who holds it');
select is(
  (select string_agg(x, ',' order by x) from (select email::text as x from public.organization_invites where organization_id = :orgA) q),
  'inv-a1@s149.invalid,inv-a2@s149.invalid,inv-a3@s149.invalid,inv-a4@s149.invalid',
  'K8: the table holds the fixture''s four invitations of A as the test superuser sees them (control for the counts above)');

-- ═══ PART R: read none ═════════════════════════════════════════════════════
select is(
  pg_temp.rd('authenticated', :u_adx, :orgA) || '/' || pg_temp.rd('authenticated', :u_bad, :orgB),
  '0/0',
  'R1: an admin whose own setting is off, and an admin of an organization whose admin role has it off, read no invitation');
select is(
  pg_temp.rd('authenticated', :u_mg, :orgA) || '/' || pg_temp.rd('authenticated', :u_mgg, :orgA) || '/'
  || pg_temp.rd('authenticated', :u_sg, :orgA) || '/' || pg_temp.rd('authenticated', :u_vw, :orgA),
  '0/0/0/0',
  'R2: a manager, a manager granted the permission, a staff member and a viewer read none (the role floor stays)');
select is(
  pg_temp.rd('authenticated', :u_dis, :orgA) || '/' || pg_temp.rd('authenticated', :u_exp, :orgA) || '/'
  || pg_temp.rd('authenticated', :u_cad, :orgA) || '/' || pg_temp.rd('authenticated', :u_non, :orgA),
  '0/0/0/0',
  'R3: a disabled admin, an expired Act-as seat, an admin of another organization and a non-member read none');
select is(
  pg_temp.rd('authenticated', :u_inv, :orgA) || '/' || pg_temp.rd('anon', null, :orgA),
  '0/0',
  'R4: the invited person''s own signed-in account and the anon role read none (the invite page reads through the service role)');

-- ═══ PART S: the Admin overview's count read ═══════════════════════════════
select is(
  pg_temp.overview('authenticated', :u_adx, :orgA) || '/' || pg_temp.overview('authenticated', :u_bad, :orgB),
  '0/0',
  'S1: the count read of the Admin overview answers 0 and no error for an admin without the permission (so the page asks the permission before it reads, and that web change is live before this migration is applied)');
select is(
  pg_temp.overview('authenticated', :u_ad, :orgA) || '/' || pg_temp.overview('authenticated', :u_own, :orgA)
  || '/' || pg_temp.overview('authenticated', :u_bag, :orgB),
  '2/2/2',
  'S2: the same read answers the true count of open invitations for an admin who holds the permission, for the owner, and for an admin granted it by their own setting');

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(pg_temp.pols('public.organization_invites'),
$q$aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
organization_invites_delete|d|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission))|-
organization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1
   FROM unnest(organization_invites.charter_ids) c(id)
  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))
organization_invites_select|r|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission))|-
organization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1
   FROM unnest(organization_invites.charter_ids) c(id)
  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))$q$,
  'T1: the five rules of the table as the catalog deparses them: the read rule asks admin and members:invite, the other four are as they were');
select is(
  (select string_agg(polname || ':' || polcmd::text || ':' || polpermissive::text, ',' order by polname)
     from pg_policy where polrelid = 'public.organization_invites'::regclass),
  'aal2_gate:*:false,organization_invites_delete:d:true,organization_invites_insert:a:true,organization_invites_select:r:true,organization_invites_update:w:true',
  'T2: the table holds exactly the session rule and one rule per statement (no rule was added or removed)');
select is(
  (select string_agg(x.k || '=' || x.v, ' ' order by x.k collate "C") from (
     select 'comments' as k, (select string_agg(polname || ':' || split_part(obj_description(oid, 'pg_policy'), ' ', 1), ',' order by polname)
                                from pg_policy where polrelid = 'public.organization_invites'::regclass
                                 and obj_description(oid, 'pg_policy') is not null) as v
     union all select 'grants', (select string_agg(r2.role || '=' ||
         case when has_table_privilege(r2.role, 'public.organization_invites', 'select') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.organization_invites', 'insert') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.organization_invites', 'update') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.organization_invites', 'delete') then 't' else 'f' end, ' ' order by r2.role)
         from (values ('anon'), ('authenticated'), ('service_role')) r2(role))
     union all select 'has_org_role', md5(prosrc) || ':' || prosecdef::text || ':' || proconfig::text from pg_proc where oid = 'public.has_org_role(uuid,text)'::regprocedure
     union all select 'has_permission', md5(prosrc) || ':' || prosecdef::text || ':' || proconfig::text from pg_proc where oid = 'public.has_permission(uuid,text)'::regprocedure
     union all select 'triggers', (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
         from pg_trigger t where not t.tgisinternal and t.tgrelid = 'public.organization_invites'::regclass)
     union all select 'defaults', (select string_agg(role, ',' order by role) from public.role_default_permissions where permission = 'members:invite')
   ) x),
  'comments=organization_invites_delete:admin-writes:,organization_invites_insert:admin-writes:,organization_invites_select:invite-reads:,organization_invites_update:S11-A:'
  ' defaults=admin grants=anon=tttt authenticated=tttt service_role=tttt'
  ' has_org_role=10422b29a6e15acd003d4f11ed28e90c:true:{search_path=public}'
  ' has_permission=cc0accdad7e2fdf4f88aa82aa887e85f:true:{search_path=public}'
  ' triggers=trg_zz_organization_invites_pin:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O',
  'T3: the comments, every grant, the two helpers, the triggers and the default holders of the permission are as intended');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre149$')::text || '/' || pg_temp.mig_count('$lock149$')::text || '/' || pg_temp.mig_count('$post149$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre149$', null),
  '55000:s149_preflight:public.organization_invites(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the read rule is no longer the one it restates');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state()),
  'ok',
  'P2: on the rule before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.organization_invites for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;
drop policy organization_invites_insert on public.organization_invites$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;
alter policy organization_invites_update on public.organization_invites using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;
drop policy aal2_gate on public.organization_invites$x$),
  '55000:s149_preflight:public.organization_invites(policies) drifted / '
  '55000:s149_preflight:public.organization_invites(policies) drifted / '
  '55000:s149_preflight:public.organization_invites(policies) drifted / '
  '55000:s149_preflight:public.organization_invites(policies) drifted',
  'P3: an extra rule, a missing rule, a changed write rule or a missing session rule stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;alter function public.tg_organization_invites_pin() set search_path = public$x$),
  '55000:s149_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s149_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s149_preflight:public.tg_organization_invites_pin() drifted',
  'P4: a changed body, security mode or search_path on a helper or the pin function stops the preflight');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'members:invite'$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('manager', 'members:invite')$x$),
  '55000:s149_preflight:role_default_permissions drifted / 55000:s149_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless the admin role holds members:invite by default and no other role does (the guard against locking out a default role)');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;alter table public.organization_invites force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;alter table public.organization_invites disable row level security$x$),
  '55000:s149_preflight:public.organization_invites(rls) drifted / 55000:s149_preflight:public.organization_invites(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.organization_invites for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;alter table public.organization_invites disable trigger trg_zz_organization_invites_pin$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;revoke delete on public.organization_invites from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;revoke select on public.organization_invites from anon$x$),
  '55000:s149_preflight:triggers drifted / 55000:s149_preflight:triggers drifted / 55000:s149_preflight:privileges drifted / '
  '55000:s149_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;revoke execute on function public.has_permission(uuid, text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre149$', pg_temp.pre_state() || $x$;revoke execute on function public.has_org_role(uuid, text) from public, authenticated$x$),
  '55000:s149_preflight:public.has_permission(uuid,text) drifted / 55000:s149_preflight:public.has_org_role(uuid,text) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rule runs as the reader)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock149$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.organization_invites') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the table and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post149$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post149$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post149$', $$revoke delete on public.organization_invites from authenticated$$)
  || ' / ' || pg_temp.try_block('$post149$', $$comment on policy organization_invites_select on public.organization_invites is null$$)
  || ' / ' || pg_temp.try_block('$post149$', $y$create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post149$', $$alter table public.organization_invites disable trigger trg_zz_organization_invites_pin$$)
  || ' / ' || pg_temp.try_block('$post149$', $$alter policy organization_invites_update on public.organization_invites using (true)$$),
  '55000:s149_postcheck:comments drifted, public.organization_invites(policies) drifted / '
  '55000:s149_postcheck:privileges drifted / '
  '55000:s149_postcheck:comments drifted / '
  '55000:s149_postcheck:public.has_permission(uuid,text) drifted / '
  '55000:s149_postcheck:triggers drifted / '
  '55000:s149_postcheck:public.organization_invites(policies) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, a trigger or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ))$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L)$c$, :u_adx, :orgA)),
  '4',
  'X1: a mutant read rule without the permission term lets an admin without the permission read (R1 proves the term)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_permission(organization_invites.organization_id, 'members:invite') ))$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L)$c$, :u_mgg, :orgA)),
  '4',
  'X2: a mutant read rule without the admin role term lets a manager granted the permission read (R2 proves the role floor)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') )
      or ( select public.has_permission(organization_invites.organization_id, 'members:invite') ))$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L) || '/' || pg_temp.rd('authenticated', %L, %L)$c$, :u_adx, :orgA, :u_mgg, :orgA)),
  '4/4',
  'X3: a mutant that joins the two terms with OR lets both people in (the two terms are both required)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') )
     and ( select public.has_permission(organization_invites.organization_id, 'members:remove') ))$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L)$c$, :u_adx, :orgA)),
  '4',
  'X4: a mutant that asks another permission lets an admin without members:invite read (the key is the one the table''s write rules ask)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'manager') )
     and ( select public.has_permission(organization_invites.organization_id, 'members:invite') ))$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L)$c$, :u_mgg, :orgA)),
  '4',
  'X5: a mutant with the role floor at manager lets a manager granted the permission read (the floor is admin)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (true)$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L) || '/' || pg_temp.rd('authenticated', %L, %L)$c$, :u_non, :orgA, :u_cad, :orgA)),
  '4/4',
  'X6: a mutant read rule that accepts everyone shows a non-member and another organization''s admin the rows (R3 proves the rule)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (false)$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L) || '/' || pg_temp.rd('authenticated', %L, %L)$c$, :u_ad, :orgA, :u_own, :orgA)),
  '0/0',
  'X7: a mutant read rule that accepts no one hides the rows from a default admin and the owner (K1 proves the people who must still read)');
select is(
  pg_temp.txt_after($x$
drop policy organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') )
     and ( select public.has_permission(organization_invites.organization_id, 'members:invite') )
     and organization_invites.accepted_at is null)$x$,
    format($c$select pg_temp.rd('authenticated', %L, %L)$c$, :u_ad, :orgA)),
  '3',
  'X8: a mutant that adds a row term (not accepted) hides the accepted row from a default admin (K1 proves every row of the organization is read)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.organization_invites where organization_id in (:orgA, :orgB, :orgC)),
  '7',
  'Z1: the undone attempts changed no row (the rows left are the fixture''s seven)');

select * from finish();
rollback;
