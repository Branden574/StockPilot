-- supabase/tests/0550_default_organization_must_be_a_membership.test.sql
-- Proves migration 0550 (the default organization must be a membership).
--
-- A signed-in account sets its default organization only to an organization
-- it holds an accepted membership in, or clears it. The completed-change row
-- 'user.email.changed' is filed under the account's audit organization: the
-- default when it is an accepted membership with no end time, else the oldest
-- such membership, else none.
--
-- PART S  Structure: pinned bodies, the trigger, the census, grants, policies.
-- PART K  Kept working: every write the app makes today.
-- PART R  Refused: a default organization the caller does not belong to.
-- PART U  The audit organization helper, case by case.
-- PART E  The email-change flow end to end, as the web runs it.
-- PART P  The migration's own preflight, replayed from the recorded statements.
-- PART A  The lock prelude and the post-check, replayed the same way.
-- PART X  Mutation controls, each built in an undone block.
-- PART Z  Every undone attempt changed nothing.
--
-- Every attempt as an API role runs through pg_temp.att, which switches role
-- and claims inside a subtransaction that is always undone. Namespace 05500000.
-- Run via `supabase test db` after `supabase db reset`.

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
  'public.user_profiles'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'05500000-0000-4000-8000-00000000000a\''
\set orgB '\'05500000-0000-4000-8000-00000000000b\''
\set orgC '\'05500000-0000-4000-8000-00000000000c\''
\set orgD '\'05500000-0000-4000-8000-00000000000d\''
\set orgE '\'05500000-0000-4000-8000-00000000000e\''
\set orgF '\'05500000-0000-4000-8000-00000000000f\''
\set orgT1 '\'05500000-0000-4000-8000-000000000011\''
\set orgT2 '\'05500000-0000-4000-8000-000000000012\''
\set u_mem  '\'05500000-0000-4000-8000-0000000000a1\''
\set u_non  '\'05500000-0000-4000-8000-0000000000a2\''
\set u_pend '\'05500000-0000-4000-8000-0000000000a3\''
\set u_seat '\'05500000-0000-4000-8000-0000000000a4\''
\set u_sonly '\'05500000-0000-4000-8000-0000000000a5\''
\set u_tie  '\'05500000-0000-4000-8000-0000000000a6\''
\set u_exp  '\'05500000-0000-4000-8000-0000000000a7\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:u_mem, 'mem@s74.invalid', '{}'), (:u_non, 'non@s74.invalid', '{}'), (:u_pend, 'pend@s74.invalid', '{}'),
  (:u_seat, 'seat@s74.invalid', '{}'), (:u_sonly, 'sonly@s74.invalid', '{}'), (:u_tie, 'tie@s74.invalid', '{}'),
  (:u_exp, 'exp@s74.invalid', '{}');
insert into public.organizations (id, name, slug) values
  (:orgA, 'S74 Org A', 's74-a'), (:orgB, 'S74 Org B', 's74-b'), (:orgC, 'S74 Org C', 's74-c'),
  (:orgD, 'S74 Org D', 's74-d'), (:orgE, 'S74 Org E', 's74-e'), (:orgF, 'S74 Org F', 's74-f'),
  (:orgT1, 'S74 Org T1', 's74-t1'), (:orgT2, 'S74 Org T2', 's74-t2');
insert into public.organization_members (organization_id, user_id, role, accepted_at, created_at) values
  (:orgA, :u_mem, 'staff', now(), now() - interval '10 days'),
  (:orgB, :u_mem, 'staff', now(), now() - interval '5 days'),
  (:orgA, :u_seat, 'staff', now(), now() - interval '10 days'),
  (:orgT2, :u_tie, 'staff', now(), '2026-01-01 00:00:00+00'),
  (:orgT1, :u_tie, 'staff', now(), '2026-01-01 00:00:00+00'),
  (:orgA, :u_exp, 'staff', now(), now() - interval '10 days');
insert into public.organization_members (organization_id, user_id, role, accepted_at, created_at) values
  (:orgC, :u_mem, 'staff', null, now()), (:orgC, :u_pend, 'staff', null, now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, created_at, impersonation_expires_at) values
  (:orgD, :u_mem, 'owner', now(), now() - interval '1 day', now() + interval '1 hour'),
  (:orgD, :u_seat, 'owner', now(), now() - interval '1 day', now() + interval '1 hour'),
  (:orgD, :u_sonly, 'owner', now(), now() - interval '1 day', now() + interval '1 hour'),
  (:orgE, :u_mem, 'owner', now(), now() - interval '20 days', now() - interval '1 hour'),
  (:orgE, :u_exp, 'owner', now(), now() - interval '20 days', now() - interval '1 hour');

create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX550', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX550' then return 'ok:' || substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- p_prep as the superuser, then one attempt, ALWAYS undone.
create function pg_temp.att_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.att(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
  end;
  return v;
end $$;

-- The default organization of p_who after one statement as p_as (errors
-- swallowed), after p_prep, ALWAYS undone: '<org>' or '-' for null.
create function pg_temp.def_after(p_prep text, p_as text, p_sub uuid, p_sql text, p_who uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    begin
      perform set_config('role', p_as, true);
      execute p_sql;
    exception when others then null;
    end;
    perform set_config('role', 'postgres', true);
    select coalesce(default_organization_id::text, '-') into v from public.user_profiles where id = p_who;
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
  end;
  return v;
end $$;

-- The organization of the user.email.changed row after an email change run as
-- p_as (GoTrue's role), after p_prep, ALWAYS undone: '<org>', 'null' or 'no row'.
create function pg_temp.audit_org_after(p_prep text, p_as text, p_user uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('role', p_as, true);
    update auth.users set email = 'changed-' || id::text || '@s74.invalid' where id = p_user;
    perform set_config('role', 'postgres', true);
    select coalesce(organization_id::text, 'null') into v
      from public.audit_logs where user_id = p_user and event = 'user.email.changed'
     order by created_at desc limit 1;
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
    when others then v := 'ERR:' || sqlstate;
  end;
  return coalesce(v, 'no row');
end $$;

create function pg_temp.fdef(p_sig text, p_from text, p_to text) returns text language plpgsql as $$
begin
  return replace(pg_get_functiondef(p_sig::regprocedure), p_from, p_to);
exception when others then
  return 'select 1';
end $$;

create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;

-- A block of recorded statements run after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message tail>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig('0550', p_tag);
    raise exception using errcode = 'XX550', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX550' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || coalesce(v_msg, '');
end $$;

-- The state before 0550 (statements, as the superuser).
-- Re-pinned by 0564: the last statement puts back the four privileges 0550's preflight pins on user_profiles.
create function pg_temp.pre_state() returns text language sql as $$
select $s$
drop trigger trg_zz_user_profile_default_org on public.user_profiles;
drop function public.tg_user_profile_default_org_member();
drop function public._account_audit_organization(uuid);
create or replace function public.tg_sync_profile_email_from_auth()
returns trigger
language plpgsql
security definer
set search_path = public
as $f$
declare
  v_org uuid;
begin
  update public.user_profiles
     set email = new.email
   where id = new.id
     and lower(email::text) is distinct from lower(new.email);

  if found then
    select default_organization_id into v_org
      from public.user_profiles
     where id = new.id;

    -- The audit row is written here, not by the app, so it exists whichever
    -- path applied the change (self-service confirmation, an admin update,
    -- a future support tool) and exactly once per real change.
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      v_org,
      new.id,
      'user.email.changed',
      jsonb_build_object(
        'entity_type', 'user',
        'entity_id',   new.id,
        'warehouse_id', null,
        'before',      old.email,
        'after',       new.email,
        'reason',      null,
        'source',      'auth_email_updated'
      )
    );
  end if;

  return new;
end;
$f$;
grant truncate, references, trigger, maintain on table public.user_profiles to anon, authenticated
$s$
$$;

-- ═══ PART S: structure ═════════════════════════════════════════════════════
select is(
  (select string_agg(p.proname || ':' || md5(p.prosrc) || ':' || p.prosecdef::text, ',' order by p.proname)
     from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_sync_profile_email_from_auth', '_account_audit_organization', 'tg_user_profile_default_org_member')),
  '_account_audit_organization:604b5976ebdcd54bc20a1a9fa42f0145:true,tg_sync_profile_email_from_auth:c4d28d8128cdafad03a839af7b5bb3b2:true,tg_user_profile_default_org_member:55e2b811eade2b4a8af77cdefea1db30:false',
  'S1: the three bodies are the pinned ones, the helper and the recorder definer, the guard invoker');
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t where t.tgrelid = 'public.user_profiles'::regclass and t.tgname = 'trg_zz_user_profile_default_org'),
  'CREATE TRIGGER trg_zz_user_profile_default_org BEFORE UPDATE ON public.user_profiles FOR EACH ROW WHEN ((new.default_organization_id IS DISTINCT FROM old.default_organization_id)) EXECUTE FUNCTION tg_user_profile_default_org_member()',
  'S2: the guard trigger fires before update, per row, only when the column changes');
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.user_profiles'::regclass and not t.tgisinternal),
  'pin_user_profile_disable_flags:O,pin_user_profile_email:O,trg_zz_forget_draw_scope:O,trg_zz_user_profile_default_org:O,user_profiles_set_updated_at:O',
  'S3: the triggers on user_profiles are the four known and the new one, all enabled');
select is(
  (select count(*) filter (where to_regprocedure(f) is null)::text || '/'
          || count(*) filter (where to_regprocedure(f) is not null and (has_function_privilege('anon', to_regprocedure(f), 'execute')
               or has_function_privilege('authenticated', to_regprocedure(f), 'execute')
               or has_function_privilege('service_role', to_regprocedure(f), 'execute')))::text
     from unnest(array['public._account_audit_organization(uuid)', 'public.tg_user_profile_default_org_member()', 'public.tg_sync_profile_email_from_auth()']) f),
  '0/0', 'S4: the three functions exist and no API role and not the service role can execute them');
select is(
  (select md5(string_agg(polname || '|' || polcmd::text || '|' || coalesce(pg_get_expr(polqual, polrelid), '') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '') || '|' || polroles::regrole[]::text, E'\n' order by polname collate "C"))
     from pg_policy where polrelid = 'public.user_profiles'::regclass and polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'a937bf3eedcbbdb46a23c962641ef091', 'S5: the three policies of user_profiles are unchanged');
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgname = 'on_auth_user_email_updated'),
  'CREATE TRIGGER on_auth_user_email_updated AFTER UPDATE OF email ON auth.users FOR EACH ROW WHEN (((old.email)::text IS DISTINCT FROM (new.email)::text)) EXECUTE FUNCTION tg_sync_profile_email_from_auth()',
  'S6: the trigger on auth.users is the one of 0345');

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(pg_temp.att('authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgA, :u_mem)), 'ok:1',
  'K1: a member sets the default to an organization of their own accepted membership');
select is(pg_temp.def_after(null, 'authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgB, :u_mem), :u_mem::uuid), :orgB::text,
  'K2: the value is stored (a second membership)');
select is(pg_temp.att('authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgD, :u_mem)), 'ok:1',
  'K3: a live Act-as seat is accepted (the switcher lists it)');
select is(pg_temp.att_after(format('update public.user_profiles set default_organization_id = %L where id = %L', :orgA, :u_mem), 'authenticated', :u_mem::uuid,
  format('update public.user_profiles set default_organization_id = null where id = %L', :u_mem)), 'ok:1',
  'K4: clearing the default is accepted');
select is(pg_temp.att_after(format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_non), 'authenticated', :u_non::uuid,
  format($q$update public.user_profiles set full_name = 'Renamed' where id = %L$q$, :u_non)), 'ok:1',
  'K5: a profile edit that leaves the default alone is not checked');
select is(pg_temp.att('service_role', null, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_non)), 'ok:1',
  'K6: the service role sets any default (the web server writes)');
select is(pg_temp.att('postgres', null, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_non)), 'ok:1',
  'K7: the owner role sets any default');
create function pg_temp.definer_write() returns void language plpgsql security definer as $$
begin
  update public.user_profiles set default_organization_id = '05500000-0000-4000-8000-00000000000f' where id = '05500000-0000-4000-8000-0000000000a2';
end $$;
select is(pg_temp.att('authenticated', :u_non::uuid, 'select pg_temp.definer_write()'), 'ok:1',
  'K8: a definer body that writes the column is not checked');
select is(
  (select pg_temp.def_after(format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_non), 'postgres', null, format('delete from public.organizations where id = %L', :orgF), :u_non::uuid)),
  '-', 'K9: removing an organization clears the default of its members (the foreign key action)');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(pg_temp.att('authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_mem)),
  'ERR:42501:The default organization must be one you belong to.', 'R1: an organization the account is not a member of is refused (42501)');
select is(pg_temp.def_after(null, 'authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_mem), :u_mem::uuid), '-',
  'R2: the value stays');
select is(pg_temp.att('authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgC, :u_mem)),
  'ERR:42501:The default organization must be one you belong to.', 'R3: a pending membership is refused');
select is(pg_temp.att('authenticated', :u_non::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgA, :u_non)),
  'ERR:42501:The default organization must be one you belong to.', 'R4: an account with no membership is refused');
select is(pg_temp.att('authenticated', :u_exp::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgE, :u_exp)),
  'ERR:42501:The default organization must be one you belong to.', 'R5: an expired Act-as seat is refused (the account cannot see it)');
select is(pg_temp.att('authenticated', :u_mem::uuid, format($q$update public.user_profiles set full_name = 'X', default_organization_id = %L where id = %L$q$, :orgF, :u_mem)),
  'ERR:42501:The default organization must be one you belong to.', 'R6: a mixed update is refused whole');
select is(pg_temp.att('anon', null, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgA, :u_mem)), 'ok:0',
  'R7: a signed-out caller reaches no row');

-- ═══ PART U: the audit organization helper ═════════════════════════════════
create function pg_temp.aud(p_prep text, p_user uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    select coalesce(public._account_audit_organization(p_user)::text, 'null') into v;
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
    when others then v := 'ERR:' || sqlstate;
  end;
  return v;
end $$;
create function pg_temp.setdef(p_user uuid, p_org uuid) returns text language sql as $$
  select format('update public.user_profiles set default_organization_id = %L where id = %L', p_org, p_user)
$$;

select is(
  pg_temp.aud(pg_temp.setdef(:u_mem, :orgB), :u_mem) || '/' || pg_temp.aud(pg_temp.setdef(:u_mem, :orgA), :u_mem),
  :orgB::text || '/' || :orgA::text,
  'U1: a default that is an accepted membership is the audit organization');
select is(
  pg_temp.aud(pg_temp.setdef(:u_mem, :orgF), :u_mem) || '/' || pg_temp.aud(pg_temp.setdef(:u_mem, :orgC), :u_mem) || '/' || pg_temp.aud(pg_temp.setdef(:u_mem, null), :u_mem),
  :orgA::text || '/' || :orgA::text || '/' || :orgA::text,
  'U2: a default that is not a membership, a pending one, or none gives the oldest accepted membership');
select is(
  pg_temp.aud(pg_temp.setdef(:u_mem, :orgD), :u_mem) || '/' || pg_temp.aud(pg_temp.setdef(:u_mem, :orgE), :u_mem) || '/' || pg_temp.aud(pg_temp.setdef(:u_seat, :orgD), :u_seat),
  :orgA::text || '/' || :orgA::text || '/' || :orgA::text,
  'U3: an Act-as seat, live or expired, is never the audit organization; the real membership is');
select is(
  pg_temp.aud(pg_temp.setdef(:u_sonly, :orgD), :u_sonly) || '/' || pg_temp.aud(null, :u_non) || '/' || pg_temp.aud(null, :u_pend) || '/' || pg_temp.aud(null, '05500000-0000-4000-8000-0000000000ff'),
  'null/null/null/null',
  'U4: a seat only, no membership, a pending one only, or an unknown account gives no organization');
select is(pg_temp.aud(null, :u_tie), :orgT1::text,
  'U5: memberships created at the same instant: the lower organization id first');

-- ═══ PART E: the email-change flow end to end ══════════════════════════════
select is(
  pg_temp.audit_org_after(pg_temp.setdef(:u_mem, :orgB), 'postgres', :u_mem),
  :orgB::text, 'E1: the completed-change row, written by the trigger, lands in the default membership');
select is(
  pg_temp.audit_org_after(pg_temp.setdef(:u_mem, :orgF), 'postgres', :u_mem),
  :orgA::text, 'E2: a default that is not a membership: the oldest membership');
select is(
  pg_temp.audit_org_after(pg_temp.setdef(:u_seat, :orgD), 'postgres', :u_seat),
  :orgA::text, 'E3: a default that is an Act-as seat: the real membership, never the seat organization');
select is(
  pg_temp.audit_org_after(pg_temp.setdef(:u_non, :orgF), 'postgres', :u_non) || '/' || pg_temp.audit_org_after(pg_temp.setdef(:u_sonly, :orgD), 'postgres', :u_sonly),
  'null/null', 'E4: no membership (or a seat only): the row is still written, in no organization');
select is(
  pg_temp.audit_org_after(null, 'postgres', :u_tie) || '/' || pg_temp.audit_org_after(pg_temp.setdef(:u_mem, :orgB), 'postgres', :u_mem),
  :orgT1::text || '/' || :orgB::text, 'E5: oldest-first on a tie, and the default when it is a membership (the recorder is definer: the auth server''s role does not matter)');
create function pg_temp.flow(p_user uuid) returns text language plpgsql as $$
declare v text; v_cancel text; v_new text := 'flow-' || p_user::text || '@s74.invalid';
begin
  begin
    perform set_config('role', 'postgres', true);
    update auth.users set email_change = v_new, email_change_token_new = 'tok', email_change_sent_at = now(), email_change_confirm_status = 1 where id = p_user;
    update auth.users set email = v_new, email_change = '', email_change_token_new = '', email_change_confirm_status = 0 where id = p_user;
    perform set_config('role', 'postgres', true);
    select (select email::text from public.user_profiles where id = p_user) || '|' || (a.metadata->>'before') || '|' || (a.metadata->>'after') || '|' || (a.metadata->>'source')
      into v from public.audit_logs a where a.user_id = p_user and a.event = 'user.email.changed';
    -- a second pending change, abandoned through the service role
    update auth.users set email_change = 'again@s74.invalid', email_change_token_new = 'tok2', email_change_confirm_status = 1 where id = p_user;
    perform set_config('role', 'service_role', true);
    v_cancel := public.cancel_pending_email_change(p_user)::text;
    perform set_config('role', 'postgres', true);
    v := v || '|' || v_cancel;
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
    when others then v := 'ERR:' || sqlstate;
  end;
  return v;
end $$;
select is(pg_temp.flow(:u_mem),
  'flow-' || :u_mem || '@s74.invalid|mem@s74.invalid|flow-' || :u_mem || '@s74.invalid|auth_email_updated|true',
  'E6: request, confirmation and cancel as the web runs them: the profile follows, the row carries both addresses, the cancel works');
select is(
  (select count(*)::int from public.audit_logs where event = 'user.email.changed' and user_id in (:u_mem, :u_non, :u_seat, :u_tie, :u_sonly)), 0,
  'E7: the attempts left no audit row behind');
select is(
  (select string_agg(coalesce(default_organization_id::text, '-'), ',' order by id) from public.user_profiles where id in (:u_mem, :u_non, :u_seat, :u_sonly)),
  '-,-,-,-', 'E8: the stored defaults were not rewritten by any flow');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
create function pg_temp.short(p text) returns text language sql as $$
  select regexp_replace(p, '^([^:]+:[^:]*):.*$', '\1', 's')
$$;
select is(pg_temp.try_block('$pre550$', pg_temp.pre_state()), 'ok', 'P1: the preflight passes on the state before 0550');
select is(pg_temp.short(pg_temp.try_block('$pre550$', null)), '55000:s74_preflight', 'P2: a second run is refused (the names exist)');
select is(
  pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';alter function public.tg_pin_user_profile_email() set search_path = public, pg_temp'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';alter table public.user_profiles disable trigger pin_user_profile_email'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';create trigger zz_probe before insert on public.user_profiles for each row execute function public.tg_set_updated_at()'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';create policy zz_probe on public.user_profiles for select to authenticated using (true)')),
  '55000:s74_preflight 55000:s74_preflight 55000:s74_preflight 55000:s74_preflight',
  'P3: a changed trigger function, a disabled or extra trigger, an extra policy stop the preflight');
select is(
  pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';grant select on public.user_profiles to authenticated'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';revoke select (default_organization_id) on public.user_profiles from anon'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || ';alter table public.user_profiles force row level security'))
  || ' ' || pg_temp.short(pg_temp.try_block('$pre550$', pg_temp.pre_state() || $x$;create or replace function public.tg_sync_profile_email_from_auth() returns trigger language plpgsql security definer set search_path = public as $f$ begin return new; end $f$$x$)),
  '55000:s74_preflight 55000:s74_preflight 55000:s74_preflight 55000:s74_preflight',
  'P4: changed table or column privileges, forced row security or a changed recorder stop the preflight');

-- ═══ PART A: lock prelude and post-check ═══════════════════════════════════
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then execute p_sql; end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.granted and c.relkind = 'r' and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ShareLock', 'ExclusiveLock', 'AccessExclusiveLock');
    raise exception using errcode = 'XX550', message = 'undo';
  exception when sqlstate 'XX550' then null;
  end;
  return v;
end $$;
select is(pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig('0550', '$lock550$')),
  'none / public.user_profiles=ShareRowExclusiveLock', 'A1: the lock prelude takes SHARE ROW EXCLUSIVE on user_profiles and no other table');
select is(pg_temp.try_block('$post550$', null), 'ok', 'A2: the post-check passes on the state 0550 leaves');
select is(
  pg_temp.short(pg_temp.try_block('$post550$', pg_temp.pre_state()))
  || ' ' || pg_temp.short(pg_temp.try_block('$post550$', 'alter table public.user_profiles disable trigger trg_zz_user_profile_default_org'))
  || ' ' || pg_temp.short(pg_temp.try_block('$post550$', 'grant execute on function public._account_audit_organization(uuid) to authenticated'))
  || ' ' || pg_temp.short(pg_temp.try_block('$post550$', 'grant execute on function public.tg_sync_profile_email_from_auth() to service_role'))
  || ' ' || pg_temp.short(pg_temp.try_block('$post550$', pg_temp.fdef('public.tg_user_profile_default_org_member()', 'new.id', 'old.id'))),
  '55000:s74_postcheck 55000:s74_postcheck 55000:s74_postcheck 55000:s74_postcheck 55000:s74_postcheck',
  'A3: the post-check stops the file when a body, a trigger or a grant is not as 0550 leaves it');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════

select is(pg_temp.att_after(pg_temp.fdef('public.tg_user_profile_default_org_member()', 'if not exists (select 1', 'if false and not exists (select 1'),
  'authenticated', :u_mem::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_mem)), 'ok:1',
  'X1: without the membership test every organization is accepted (R1 is what refuses)');
select is(
  pg_temp.att_after($x$create policy zz_probe on public.organization_members for select to authenticated using (user_id = auth.uid())$x$,
    'authenticated', :u_pend::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgC, :u_pend))
  || ' / ' ||
  pg_temp.att_after($x$create policy zz_probe on public.organization_members for select to authenticated using (user_id = auth.uid())$x$ || ';'
    || pg_temp.fdef('public.tg_user_profile_default_org_member()', 'and m.accepted_at is not null) then', 'and true) then'),
    'authenticated', :u_pend::uuid, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgC, :u_pend)),
  'ERR:42501:The default organization must be one you belong to. / ok:1',
  'X2: with the pending row made visible, only the accepted test refuses it (without it the pending membership is accepted)');
select is(pg_temp.att_after(pg_temp.fdef('public.tg_user_profile_default_org_member()', $$if current_user not in ('authenticated', 'anon') then$$, 'if false then'),
  'service_role', null, format('update public.user_profiles set default_organization_id = %L where id = %L', :orgF, :u_non)), 'ERR:42501:The default organization must be one you belong to.',
  'X3: applied to every role, the service role is refused (K6 is what passes it)');
select is(pg_temp.att_after(pg_temp.setdef(:u_non, :orgF) || $x$;create or replace trigger trg_zz_user_profile_default_org before update on public.user_profiles for each row execute function public.tg_user_profile_default_org_member()$x$,
  'authenticated', :u_non::uuid, format($q$update public.user_profiles set full_name = 'Renamed' where id = %L$q$, :u_non)), 'ERR:42501:The default organization must be one you belong to.',
  'X4: without the WHEN clause a profile edit is checked (K5 is what passes it)');
select is(pg_temp.aud(pg_temp.fdef('public._account_audit_organization(uuid)', 'and m.accepted_at is not null', 'and true') || ';' || pg_temp.setdef(:u_pend, :orgC), :u_pend), :orgC::text,
  'X5: without the accepted test a pending membership is filed under (U4 is what refuses)');
select is(pg_temp.aud(pg_temp.fdef('public._account_audit_organization(uuid)', 'and m.impersonation_expires_at is null', 'and true') || ';' || pg_temp.setdef(:u_sonly, :orgD), :u_sonly), :orgD::text,
  'X6: without the Act-as exclusion the seat organization is filed under (U3 and U4 refuse)');
select is(pg_temp.aud(pg_temp.fdef('public._account_audit_organization(uuid)', 'order by m.created_at, m.organization_id', 'order by m.created_at desc, m.organization_id'), :u_mem), :orgB::text,
  'X7: with the order reversed the newest membership is chosen (U2 is what pins oldest first)');
select is(pg_temp.aud(pg_temp.fdef('public._account_audit_organization(uuid)', 'on m.organization_id = p.default_organization_id', 'on false and m.organization_id = p.default_organization_id') || ';' || pg_temp.setdef(:u_mem, :orgB), :u_mem), :orgA::text,
  'X8: without the default first the oldest always answers (U1 is what pins the default)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.audit_logs where user_id in (:u_mem, :u_non, :u_pend, :u_seat, :u_sonly, :u_tie, :u_exp))
  || '/' || (select count(*)::text from public.organization_members where user_id in (:u_mem, :u_non, :u_pend, :u_seat, :u_sonly, :u_tie, :u_exp))
  || '/' || (select count(*)::text from public.organizations where id in (:orgA, :orgB, :orgC, :orgD, :orgE, :orgF, :orgT1, :orgT2)),
  '0/13/8', 'Z1: the undone attempts changed no row');

select * from finish();
rollback;
