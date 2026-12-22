-- supabase/tests/0540_sign_in_policy_change_needs_second_step.test.sql
-- Proves migration 0540 (the sign-in policy changes only from the second level).
--
-- The organization's sign-in policy (organizations.mfa_policy) is changed by a
-- signed-in member only from a session at the second sign-in level (aal2), the
-- same thing the web action already asks. service_role, the owner (postgres)
-- and SECURITY DEFINER bodies are not held.
--
-- PART C  (C1-C4)    The trigger and its function, from the catalog.
-- PART R  (R1-R9)    Refusals at the first level (and with no level, no
--                    claims, an unreadable token, as anon): both directions,
--                    owner and admin, with other columns in the same update.
-- PART S  (S1-S4)    The same changes at the second level succeed; a member
--                    without the organization role is still refused by the row
--                    rule; a save of the same value changes nothing.
-- PART K  (K1-K6)    Kept working: other columns at the first level, the web's
--                    own path as it runs, service_role, the owner, a SECURITY
--                    DEFINER body, an insert by service_role.
-- PART I  (I1-I2)    An insert is not held because no API role can insert.
-- PART T  (T1-T5)    Every other trigger on organizations still fires.
-- PART M  (M1-M3)    Mutation controls: each mutant of the trigger lets the
--                    refused change through, so R1-R9 would fail on it.
-- PART P  (P0-P7)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A4)    The lock prelude and the post-check, replayed the same way.
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser (the guard keys on current_user, so
-- owner writes are not held). Every attempt as an API role runs through
-- pg_temp.att, which switches role and claims inside a subtransaction that is
-- always undone, so pgTAP's own statements never run as an API role.
-- Namespace 05400000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(46);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.organizations'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA    '\'05400000-0000-4000-8000-00000000000a\''
\set orgB    '\'05400000-0000-4000-8000-00000000000b\''
\set u_own   '\'05400000-0000-4000-8000-0000000000a1\''
\set u_adm   '\'05400000-0000-4000-8000-0000000000a2\''
\set u_stf   '\'05400000-0000-4000-8000-0000000000a3\''
\set u_ownB  '\'05400000-0000-4000-8000-0000000000b1\''

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims at level p_aal ('none': a token
-- with no level; 'unreadable': claims that are not JSON), then ALWAYS undone:
-- 'ok:<rows>' or 'ERR:<sqlstate>:<message>:<hint>'.
create function pg_temp.att(p_as text, p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_rows bigint; v_claims text;
begin
  begin
    v_claims := case p_aal
      when 'unreadable' then 'this is not json'
      when 'none' then jsonb_build_object('sub', p_sub, 'role', p_as)::text
      else jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', p_aal)::text end;
    perform pg_temp.s6p_gate_off();
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX540', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX540' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '') || ':' || coalesce(v_hint, '');
end $$;

-- The update the web action sends: the policy for the organization, returning its id.
create function pg_temp.set_policy(p_org uuid, p_policy text) returns text language sql as $$
  select format($q$update public.organizations set mfa_policy = %L where id = %L returning id$q$, p_policy, p_org)
$$;

-- The refusal as the database words it.
create function pg_temp.refused() returns text language sql as $$
  select 'ERR:42501:The sign-in policy changes only from a session at the second sign-in level.:aal2_required'
$$;

-- The policy of an organization as stored.
create function pg_temp.pol(p_org uuid) returns text language sql as $$
  select mfa_policy from public.organizations where id = p_org
$$;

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
-- 'ok', or '<sqlstate>:<hint>:<names>' (each "<subject> <verb>" the message reports, sorted).
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0540', p_tag);
    raise exception using errcode = 'XX540', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX540' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected|executable|absent|disabled)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on organizations and on the auth,
-- storage and realtime tables after p_sql, ALWAYS undone.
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
    raise exception using errcode = 'XX540', message = 'undo';
  exception when sqlstate 'XX540' then
    null;
  end;
  return v;
end $$;

-- The state before 0540, rebuilt in an undone subtransaction.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop trigger organizations_mfa_policy_guard on public.organizations;
drop function public.tg_organizations_mfa_policy_guard()
  $p$
$f$;

-- A mutant of the guard, run as one undone statement: p_mutant is SQL that
-- changes the guard, then the first-level lowering is tried.
create function pg_temp.mutant(p_mutant text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_mutant;
    v := pg_temp.att('authenticated', '05400000-0000-4000-8000-0000000000a1', 'aal1',
                     pg_temp.set_policy('05400000-0000-4000-8000-00000000000a', 'optional'));
    raise exception using errcode = 'XX540', message = 'undo';
  exception
    when sqlstate 'XX540' then
      null;
    when others then
      v := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  return v;
end $$;

-- ── Fixtures (as the owner) ─────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_own,  'own-0540@example.test',  '{"full_name": "Owner 0540"}'::jsonb),
  (:u_adm,  'adm-0540@example.test',  '{"full_name": "Admin 0540"}'::jsonb),
  (:u_stf,  'stf-0540@example.test',  '{"full_name": "Staff 0540"}'::jsonb),
  (:u_ownB, 'ownb-0540@example.test', '{"full_name": "Owner B 0540"}'::jsonb);

insert into public.organizations (id, name, slug, mfa_policy, updated_at) values
  (:orgA, 'Policy Org A 0540', 'policy-org-a-0540', 'admins_required', '2020-01-01'),
  (:orgB, 'Policy Org B 0540', 'policy-org-b-0540', 'admins_required', '2020-01-01');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own,  'owner', now()),
  (:orgA, :u_adm,  'admin', now()),
  (:orgA, :u_stf,  'staff', now()),
  (:orgB, :u_ownB, 'owner', now());

-- ═══ PART C: the trigger and its function, from the catalog ═════════════════
select is(
  (select t.tgenabled::text || '|' || t.tgtype::text || '|' || pg_get_triggerdef(t.oid)
     from pg_trigger t where t.tgrelid = 'public.organizations'::regclass and t.tgname = 'organizations_mfa_policy_guard'),
  'O|19|CREATE TRIGGER organizations_mfa_policy_guard BEFORE UPDATE OF mfa_policy ON public.organizations FOR EACH ROW WHEN ((old.mfa_policy IS DISTINCT FROM new.mfa_policy)) EXECUTE FUNCTION tg_organizations_mfa_policy_guard()',
  'C1: the guard is enabled, before update, for each row, on the mfa_policy column only, when the value changes (not an insert trigger)');
select is(
  (select p.prosecdef::text || '|' || array_to_string(p.proconfig, ',') || '|' || pg_get_userbyid(p.proowner) || '|' || p.prorettype::regtype::text
     from pg_proc p where p.oid = to_regprocedure('public.tg_organizations_mfa_policy_guard()')),
  'false|search_path=""|postgres|trigger',
  'C2: the guard function is SECURITY INVOKER (a DEFINER trigger sees the owner and never enforces), search_path pinned empty, owned by postgres');
select is(
  coalesce((select string_agg(r, ',' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r
    where has_function_privilege(r, to_regprocedure('public.tg_organizations_mfa_policy_guard()')::oid, 'execute')), '')
  || '|' || (select exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                             where p.oid = to_regprocedure('public.tg_organizations_mfa_policy_guard()') and a.grantee = 0))::text,
  '|false',
  'C3: no API role and not PUBLIC can execute the guard function');
select is(
  (select string_agg(t.tgname, ',' order by t.tgname collate "C") from pg_trigger t
    where t.tgrelid = 'public.organizations'::regclass and not t.tgisinternal),
  'organizations_billing_guard,organizations_logo_guard,organizations_mfa_policy_guard,organizations_set_updated_at,trg_seed_org_modules,trg_zz_record_mfa_policy_change',
  'C4: the triggers on organizations are the five that were there and the guard, in firing order for the before triggers');

-- ═══ PART R: refusals below the second level ════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_own, 'aal1', pg_temp.set_policy(:orgA::uuid, 'all_required')),
  pg_temp.refused() || ' / ' || pg_temp.refused(),
  'R1: an owner at the first level is refused in both directions (admins_required to optional, and to all_required)');
select is(
  pg_temp.att('authenticated', :u_adm, 'aal1', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_adm, 'aal1', pg_temp.set_policy(:orgA::uuid, 'all_required')),
  pg_temp.refused() || ' / ' || pg_temp.refused(),
  'R2: an admin at the first level is refused in both directions');
select is(
  pg_temp.att('authenticated', :u_own, 'none', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_adm, 'none', pg_temp.set_policy(:orgA::uuid, 'all_required')),
  pg_temp.refused() || ' / ' || pg_temp.refused(),
  'R3: a token with no level counts as the first level');
select is(
  pg_temp.att('authenticated', :u_own, 'unreadable', pg_temp.set_policy(:orgA::uuid, 'optional')),
  pg_temp.refused(),
  'R4: a token whose claims are not JSON has no level and is refused like the first level');
select is(
  pg_temp.att('anon', null, 'aal1', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('anon', null, 'aal2', pg_temp.set_policy(:orgA::uuid, 'optional')),
  'ok:0 / ok:0',
  'R5: anon changes nothing (the row rule gives it no row), at either level');
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', $$update public.organizations set name = 'Renamed 0540', mfa_policy = 'optional' where id = '05400000-0000-4000-8000-00000000000a'$$),
  pg_temp.refused(),
  'R6: a change of the policy together with other columns is refused at the first level');
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', $$update public.organizations set mfa_policy = 'optional' where id in ('05400000-0000-4000-8000-00000000000a', '05400000-0000-4000-8000-00000000000b')$$),
  pg_temp.refused(),
  'R7: a statement that would change the policy of several rows is refused as a whole');
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', $$insert into public.organizations (id, name, slug, mfa_policy) values ('05400000-0000-4000-8000-0000000000c1', 'Made 0540', 'made-0540', 'optional') on conflict (id) do update set mfa_policy = 'optional'$$),
  'ERR:42501:new row violates row-level security policy for table "organizations":',
  'R8: an upsert by a signed-in owner is stopped by the insert rule (no INSERT policy), whatever the policy value');
select is(
  pg_temp.pol(:orgA::uuid) || '|' || pg_temp.pol(:orgB::uuid),
  'admins_required|admins_required',
  'R9: nothing changed in any refused attempt');

-- ═══ PART S: the second level ═══════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_own, 'aal2', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_own, 'aal2', pg_temp.set_policy(:orgA::uuid, 'all_required')),
  'ok:1 / ok:1',
  'S1: an owner at the second level changes the policy in both directions');
select is(
  pg_temp.att('authenticated', :u_adm, 'aal2', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_adm, 'aal2', pg_temp.set_policy(:orgA::uuid, 'all_required')),
  'ok:1 / ok:1',
  'S2: an admin at the second level changes the policy in both directions');
select is(
  pg_temp.att('authenticated', :u_stf, 'aal2', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('authenticated', :u_ownB, 'aal2', pg_temp.set_policy(:orgA::uuid, 'optional')),
  'ok:0 / ok:0',
  'S3: a staff member and another organization''s owner, even at the second level, change nothing (the row rule is unchanged)');
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', pg_temp.set_policy(:orgA::uuid, 'admins_required'))
  || ' / ' || pg_temp.att('authenticated', :u_adm, 'none', pg_temp.set_policy(:orgA::uuid, 'admins_required')),
  'ok:1 / ok:1',
  'S4: a save of the policy the organization already has is not a change and passes at any level');

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', $$update public.organizations set name = 'Renamed 0540', timezone = 'UTC', terminology = '{}'::jsonb where id = '05400000-0000-4000-8000-00000000000a'$$)
  || ' / ' || pg_temp.att('authenticated', :u_adm, 'aal1', $$update public.organizations set dashboard_layout = '{}'::jsonb where id = '05400000-0000-4000-8000-00000000000a'$$),
  'ok:1 / ok:1',
  'K1: other columns of the organization row still update at the first level');
select is(
  pg_temp.att('authenticated', :u_own, 'aal2',
    $$with prev as (select mfa_policy from public.organizations where id = '05400000-0000-4000-8000-00000000000a')
      update public.organizations set mfa_policy = 'all_required' where id = '05400000-0000-4000-8000-00000000000a'
      returning id$$),
  'ok:1',
  'K2: the web action''s own path as it runs (the caller''s own token, role authenticated, the claims of a session at the second level; read the policy, then update it and return the id) succeeds');
select is(
  pg_temp.att('service_role', null, 'none', pg_temp.set_policy(:orgA::uuid, 'optional'))
  || ' / ' || pg_temp.att('service_role', null, 'none', pg_temp.set_policy(:orgA::uuid, 'all_required'))
  || ' / ' || pg_temp.att('service_role', null, 'aal1', $$update public.organizations set mfa_policy = 'optional' where id = '05400000-0000-4000-8000-00000000000a' and mfa_policy = 'admins_required'$$),
  'ok:1 / ok:1 / ok:1',
  'K3: service_role (the platform console''s client) still changes the policy, with no level and at the first level');
create function pg_temp.k4() returns text language plpgsql as $$
declare v text;
begin
  update public.organizations set mfa_policy = 'all_required' where id = '05400000-0000-4000-8000-00000000000a';
  v := pg_temp.pol('05400000-0000-4000-8000-00000000000a');
  update public.organizations set mfa_policy = 'admins_required' where id = '05400000-0000-4000-8000-00000000000a';
  return v || '|' || pg_temp.pol('05400000-0000-4000-8000-00000000000a');
end $$;
select is(pg_temp.k4(), 'all_required|admins_required',
  'K4: the owner of the table (a migration, an operator) still changes the policy');
create function public.zz_probe_definer_policy(p_org uuid, p_policy text) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.organizations set mfa_policy = p_policy where id = p_org;
end $$;
revoke all on function public.zz_probe_definer_policy(uuid, text) from public, anon;
grant execute on function public.zz_probe_definer_policy(uuid, text) to authenticated;
select is(
  pg_temp.att('authenticated', :u_own, 'aal1', $$select public.zz_probe_definer_policy('05400000-0000-4000-8000-00000000000a', 'optional')$$),
  'ok:1',
  'K5: a SECURITY DEFINER body is not held (it runs as the owner), even for a caller at the first level');
select is(
  pg_temp.att('service_role', null, 'none', $$insert into public.organizations (id, name, slug, mfa_policy) values ('05400000-0000-4000-8000-0000000000c2', 'Made 0540 B', 'made-0540-b', 'all_required')$$),
  'ok:1',
  'K6: service_role still creates an organization (the web''s create path), with any starting policy');

-- ═══ PART I: an insert is not held ══════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_own, 'aal2', $$insert into public.organizations (id, name, slug) values ('05400000-0000-4000-8000-0000000000c3', 'Made 0540 C', 'made-0540-c')$$)
  || ' / ' || pg_temp.att('anon', null, 'aal2', $$insert into public.organizations (id, name, slug) values ('05400000-0000-4000-8000-0000000000c4', 'Made 0540 D', 'made-0540-d')$$),
  'ERR:42501:new row violates row-level security policy for table "organizations": / ERR:42501:new row violates row-level security policy for table "organizations":',
  'I1: a signed-in user and anon cannot insert an organization at all (no INSERT policy), so an insert needs no rule of its own');
select is(
  (select string_agg(po.polname || ':' || po.polcmd::text, ',' order by po.polname collate "C") from pg_policy po where po.polrelid = 'public.organizations'::regclass and po.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete'))
  || '|' || (select relrowsecurity::text from pg_class where oid = 'public.organizations'::regclass),
  'organizations_delete:d,organizations_select:r,organizations_update:w|true',
  'I2: the policies on organizations are select, update and delete only, with row level security on');

-- ═══ PART T: every other trigger still fires ════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_own, 'aal2', $$update public.organizations set plan = 'enterprise' where id = '05400000-0000-4000-8000-00000000000a'$$),
  'ERR:42501:billing/entitlement columns are not user-writable:',
  'T1: the billing guard still refuses a billing column change at the second level');
select is(
  pg_temp.att('authenticated', :u_own, 'aal2', $$update public.organizations set logo_url = 'https://example.test/x.png' where id = '05400000-0000-4000-8000-00000000000a'$$),
  'ERR:42501:The logo must be a file in this organization''s own logo folder.:',
  'T2: the logo guard still refuses a logo that is not in the organization''s own folder');
create function pg_temp.t3() returns text language plpgsql as $$
declare v_before timestamptz; v_after timestamptz; v_rows text;
begin
  -- An old updated_at, set with triggers paused (now() is one value inside this transaction); no table lock is taken.
  set local session_replication_role = replica;
  update public.organizations set updated_at = '2020-01-01' where id = '05400000-0000-4000-8000-00000000000a';
  set local session_replication_role = origin;
  select updated_at into v_before from public.organizations where id = '05400000-0000-4000-8000-00000000000a';
  perform set_config('request.jwt.claim.sub', '05400000-0000-4000-8000-0000000000a1', true);
  perform set_config('request.jwt.claims', '{"sub": "05400000-0000-4000-8000-0000000000a1", "role": "authenticated", "aal": "aal2"}', true);
  perform set_config('role', 'authenticated', true);
  update public.organizations set mfa_policy = 'all_required' where id = '05400000-0000-4000-8000-00000000000a';
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  select updated_at into v_after from public.organizations where id = '05400000-0000-4000-8000-00000000000a';
  return (v_before = '2020-01-01')::text || '|' || (v_after > v_before)::text;
end $$;
select is(pg_temp.t3(), 'true|true',
  'T3: a change at the second level goes through the set-updated-at trigger as well (the row''s updated_at moved)');
select is(
  (select a.metadata ->> 'made_as' || '|' || (a.metadata ->> 'aal') || '|' || (a.metadata ->> 'source') || '|' || (a.metadata -> 'before' ->> 'mfa_policy') || '|' || (a.metadata -> 'after' ->> 'mfa_policy') || '|' || (a.user_id = :u_own::uuid)::text
     from public.audit_logs a
    where a.organization_id = :orgA and a.event = 'organization.mfa_policy.changed'
      and a.metadata ->> 'made_as' = 'authenticated' and a.metadata ->> 'aal' = 'aal2'
    order by a.created_at desc limit 1),
  'authenticated|aal2|database|admins_required|all_required|true',
  'T4: the change at the second level is still recorded by the database (0467), with the member, the level and both values');
select is(
  (select count(*)::text from public.organization_modules where organization_id = :orgA),
  '33',
  'T5: the module seeding trigger on insert still fired for the fixture organization (33 modules)');

-- ═══ PART M: mutation controls ══════════════════════════════════════════════
select is(
  pg_temp.mutant($$create or replace trigger organizations_mfa_policy_guard before update of mfa_policy on public.organizations for each row when (false) execute function public.tg_organizations_mfa_policy_guard()$$),
  'ok:1',
  'M1: with the trigger''s WHEN replaced by false the first-level lowering goes through (so R1 and R2 fail on that mutant)');
select is(
  pg_temp.mutant($x$create or replace function public.tg_organizations_mfa_policy_guard() returns trigger language plpgsql security invoker set search_path = '' as $f$ begin return new; end $f$$x$),
  'ok:1',
  'M2: with the level check removed the first-level lowering goes through');
select is(
  pg_temp.mutant($x$create or replace function public.tg_organizations_mfa_policy_guard() returns trigger language plpgsql security invoker set search_path = '' as $f$ begin if current_user in ('anon') and new.mfa_policy is distinct from old.mfa_policy and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then raise exception 'x' using errcode = '42501'; end if; return new; end $f$$x$),
  'ok:1',
  'M3: with the wrong role list (anon only) the first-level lowering by a signed-in user goes through');

-- ═══ PART P: the migration's preflight, replayed ════════════════════════════
select is(
  pg_temp.mig_count('0540', '$pre540$')::text || '/' || pg_temp.mig_count('0540', '$lock540$')::text || '/' || pg_temp.mig_count('0540', '$post540$')::text,
  '1/1/1',
  'P0: the CLI recorded 0540''s preflight, lock prelude and post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre540$', null),
  '55000:s113db_preflight:organizations_mfa_policy_guard exists, public.tg_organizations_mfa_policy_guard() exists, triggers drifted',
  'P1: run again after 0540, the preflight stops before changing anything (55000): the trigger and the function exist, and the trigger census differs');
select is(
  pg_temp.try_block('$pre540$', pg_temp.pre_state()),
  'ok',
  'P2: on the state before 0540 (the trigger and the function gone) the preflight passes');
select is(
  pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;create or replace function public._guard_org_billing_columns() returns trigger language plpgsql set search_path = public as $f$ begin return new; end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;alter function public.tg_record_mfa_policy_change() set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;alter function public.tg_set_updated_at() security definer$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;create or replace function public._guard_org_logo_url() returns trigger language plpgsql set search_path = public as $f$ begin return new; end $f$$x$),
  '55000:s113db_preflight:public._guard_org_billing_columns() drifted / '
  '55000:s113db_preflight:public.tg_record_mfa_policy_change() drifted / '
  '55000:s113db_preflight:public.tg_set_updated_at() drifted / '
  '55000:s113db_preflight:public._guard_org_logo_url() drifted',
  'P3: a changed body, search_path or security mode on a function of the triggers already on organizations stops the preflight and names it');
select is(
  pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;create trigger zz_probe before update on public.organizations for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;alter table public.organizations disable trigger organizations_billing_guard$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;drop trigger organizations_logo_guard on public.organizations$x$),
  '55000:s113db_preflight:triggers drifted / 55000:s113db_preflight:triggers drifted / 55000:s113db_preflight:triggers drifted',
  'P4: an extra, a disabled or a missing trigger on organizations stops the preflight (the census as found)');
select is(
  pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;create policy zz_probe_insert on public.organizations for insert to authenticated with check (true)$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;alter table public.organizations disable row level security$x$),
  '55000:s113db_preflight:policies drifted / 55000:s113db_preflight:security drifted',
  'P5: an INSERT policy on organizations (the rule that an insert needs no guard) or row level security switched off stops the preflight');
select is(
  pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;revoke update on public.organizations from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre540$', pg_temp.pre_state() || $x$;revoke insert on public.organizations from anon$x$),
  '55000:s113db_preflight:organizations.privileges drifted / 55000:s113db_preflight:organizations.privileges drifted',
  'P6: privileges other than the ones 0540 expects (authenticated and anon hold INSERT and UPDATE) stop the preflight');
select is(
  (select count(*)::text from pg_trigger where tgname = 'zz_probe')
  || '|' || (select count(*)::text from pg_policy where polname = 'zz_probe_insert'),
  '0|0',
  'P7: every planted probe was undone');

-- ═══ PART A: the lock prelude and the post-check ════════════════════════════
select is(
  pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig('0540', '$lock540$')),
  'none / public.organizations=ShareRowExclusiveLock',
  'A1: the lock prelude takes SHARE ROW EXCLUSIVE on organizations and no other table lock (nothing in auth, storage or realtime)');
select is(
  pg_temp.locks_after(
    pg_temp.mig('0540', '$lock540$') || E';\n' ||
    $$create or replace trigger organizations_mfa_policy_guard before update of mfa_policy on public.organizations
      for each row when (old.mfa_policy is distinct from new.mfa_policy) execute function public.tg_organizations_mfa_policy_guard()$$),
  'public.organizations=ShareRowExclusiveLock',
  'A2: after the prelude, CREATE OR REPLACE TRIGGER takes no further table lock (the trigger replaced in place)');
select is(
  pg_temp.try_block('$post540$', null),
  'ok',
  'A3: the post-check passes on the state 0540 leaves');
select is(
  pg_temp.try_block('$post540$', $$alter table public.organizations disable trigger organizations_mfa_policy_guard$$)
  || ' / ' || pg_temp.try_block('$post540$', $$alter trigger organizations_mfa_policy_guard on public.organizations rename to organizations_mfa_policy_guard2$$)
  || ' / ' || pg_temp.try_block('$post540$', $$grant execute on function public.tg_organizations_mfa_policy_guard() to authenticated$$)
  || ' / ' || pg_temp.try_block('$post540$', $$alter function public.tg_organizations_mfa_policy_guard() security definer$$)
  || ' / ' || pg_temp.try_block('$post540$', $x$create or replace function public.tg_organizations_mfa_policy_guard() returns trigger language plpgsql security invoker set search_path = '' as $f$ begin return new; end $f$$x$)
  || ' / ' || pg_temp.try_block('$post540$', $$create or replace trigger organizations_mfa_policy_guard before update of mfa_policy on public.organizations for each row when (false) execute function public.tg_organizations_mfa_policy_guard()$$),
  '55000:s113db_postcheck:triggers drifted / 55000:s113db_postcheck:organizations_mfa_policy_guard drifted, triggers drifted / '
  '55000:s113db_postcheck:public.tg_organizations_mfa_policy_guard() executable / '
  '55000:s113db_postcheck:public.tg_organizations_mfa_policy_guard() drifted / '
  '55000:s113db_postcheck:public.tg_organizations_mfa_policy_guard() drifted / '
  '55000:s113db_postcheck:organizations_mfa_policy_guard drifted',
  'A4: the post-check stops the file when the trigger is disabled, renamed or neutralised, or the function is executable by an API role, SECURITY DEFINER or another body');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.organizations where id in ('05400000-0000-4000-8000-0000000000c1', '05400000-0000-4000-8000-0000000000c3', '05400000-0000-4000-8000-0000000000c4'))
  || '|' || pg_temp.pol(:orgB::uuid),
  '0|admins_required',
  'Z1: the undone attempts left no organization row behind and no change');

select * from finish();
rollback;
