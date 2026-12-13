-- 0550_default_organization_must_be_a_membership.sql
--
-- Two rules about the organization an account points at by default
-- (user_profiles.default_organization_id). No stored row is changed.
--
--   * A signed-in account (or a signed-out API caller) can set its default
--     organization only to an organization it holds an accepted membership in,
--     or clear it. The check is a BEFORE UPDATE row trigger that fires only
--     when the column changes. Writes by the service role, by the owner
--     role and by SECURITY DEFINER bodies (the web's server writes, the
--     foreign key's clear on organization removal) are not API roles and are
--     not checked.
--   * The completed-change row 'user.email.changed', written by the trigger
--     function of 0345 (tg_sync_profile_email_from_auth), is filed under the
--     account's audit organization: its default organization when that is an
--     accepted membership with no end time (impersonation_expires_at null),
--     else its oldest such membership (created_at, then organization_id),
--     else no organization. This is the rule the web's sign-in and
--     email-change rows use (resolveDefaultOrgAndRole). The rule sits in one
--     helper, public._account_audit_organization(uuid), so every database
--     recorder of account events can share it.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight: refuse (55000, hint s74_preflight, nothing applied) unless
--      the pinned bodies (md5, security mode, search_path, owner) of
--      tg_sync_profile_email_from_auth, tg_pin_user_profile_email and
--      tg_pin_user_profile_disable_flags are the live ones; the trigger on
--      auth.users is the 0345 one; the triggers on user_profiles are exactly
--      the four known, all enabled; the three policies of user_profiles, its
--      table and column privileges and its row security are as pinned; the
--      columns the helper reads exist; and none of the new names exists.
--   1. Lock prelude: SHARE ROW EXCLUSIVE on user_profiles, NOWAIT, up to 40
--      tries (see LOCKS).
--   2. The helper public._account_audit_organization(uuid).
--   3. tg_sync_profile_email_from_auth restated from 0345: one statement
--      changes (the organization of the audit row comes from the helper).
--   4. tg_user_profile_default_org_member() and CREATE OR REPLACE TRIGGER
--      trg_zz_user_profile_default_org (BEFORE UPDATE, WHEN the column changes).
--   5. Grants: EXECUTE on the three functions is revoked from PUBLIC, anon,
--      authenticated and service_role (a trigger function needs none; the
--      helper is called by a definer body running as its owner).
--   6. Post-check (55000, hint s74_postcheck), comments, lock_timeout reset.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION and REVOKE take no table lock; creating a trigger
-- takes SHARE ROW EXCLUSIVE on user_profiles (profile writes wait the
-- milliseconds it is held; reads do not). The prelude takes that lock first,
-- NOWAIT, 40 tries 50 to 150 ms apart, so the file never queues behind a long
-- writer; after the 40th busy try it raises 55P03 and nothing is applied.
-- lock_timeout 900ms bounds anything unforeseen. The trigger on auth.users is
-- not touched, and no trigger is ever dropped and created again.
-- Proof: scripts/db-concurrency/0550_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s74_preflight: drift, or a second run; nothing applied.
-- 55000 hint s74_postcheck: the file did not leave the intended state.
-- 55P03: the table stayed busy (or the 900 ms cap); run it again.
-- 42501 hint default_organization: the new rule refusing a write.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0345 (the function it restates), 0003 (the policies), 0309 (the
-- sibling guard), 0329 (trigger function grants) and 0402 (privileges).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Catalog reads only (no dynamic SQL beside a catalog read).
do $pre550$
declare
  v_bad  text := '';
  v_trig text;
  v_text text;
  r      record;
begin
  -- The three pinned trigger functions.
  for r in
    select v.sig, v.want_md5, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.tg_sync_profile_email_from_auth()',   '77de01d86a4c0c7954046bf75af6241d'),
        ('public.tg_pin_user_profile_email()',         '4c5b5d8c3f2aa6cca89247ac8332cdc8'),
        ('public.tg_pin_user_profile_disable_flags()', 'acc742d7616588988ea195c9e0c4ce0c')
      ) v(sig, want_md5)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want_md5
          or r.prosecdef is distinct from (r.sig not like '%disable_flags%')
          or r.proconfig is distinct from array['search_path=public']
          or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, config %s, owner %s);',
                               r.sig, r.got, r.prosecdef, r.proconfig, r.owner);
    end if;
  end loop;

  -- The trigger on auth.users that calls the function this file restates:
  -- enabled, AFTER UPDATE OF email, FOR EACH ROW with a WHEN clause, calling
  -- that function. Read from pg_trigger only: a deparse of the trigger would
  -- take a lock on auth.users, and this file takes none there.
  if not coalesce((select t.tgenabled = 'O' and t.tgtype = 17
                and t.tgfoid = to_regprocedure('public.tg_sync_profile_email_from_auth()')::oid
                and t.tgqual is not null
                and (select string_agg(a.attname::text, ',' order by a.attnum) from pg_attribute a
                      where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])) = 'email'
           from pg_trigger t
          where t.tgrelid = 'auth.users'::regclass and t.tgname = 'on_auth_user_email_updated'), false) then
    v_bad := v_bad || ' on_auth_user_email_updated drifted;';
  end if;

  -- The triggers on user_profiles: the four known, enabled; the new one absent.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = 'public.user_profiles'::regclass and not t.tgisinternal;
  if v_trig is distinct from 'pin_user_profile_disable_flags:O,pin_user_profile_email:O,trg_zz_forget_draw_scope:O,user_profiles_set_updated_at:O' then
    v_bad := v_bad || format(' user_profiles triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;

  -- The policies, row security and privileges of user_profiles.
  -- The expression of the self-update rule is pinned; the two read rules by
  -- name, command and roles only (deparsing a rule that names another table
  -- would lock that table, and this file takes no lock there).
  select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|'
                        || case when pol.polname = 'user_profiles_update_self'
                                then coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || '|'
                                     || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')
                                else '' end
                        || '|' || pol.polroles::regrole[]::text, E'\n' order by pol.polname collate "C"))
    into v_text
    from pg_policy pol where pol.polrelid = 'public.user_profiles'::regclass;
  if v_text is distinct from 'afa1db08b663dff26a98b011cc69a0f3' then
    v_bad := v_bad || format(' user_profiles policies drifted (found %s);', coalesce(v_text, 'none'));
  end if;
  if not exists (select 1 from pg_class c
                  where c.oid = 'public.user_profiles'::regclass
                    and c.relrowsecurity and not c.relforcerowsecurity
                    and pg_get_userbyid(c.relowner) = 'postgres') then
    v_bad := v_bad || ' user_profiles row security or owner drifted;';
  end if;
  select md5(string_agg(x.g || '|' || x.p, ',' order by x.g, x.p))
    into v_text
    from (select a.grantee::regrole::text as g, a.privilege_type as p
            from pg_class c, aclexplode(c.relacl) a
           where c.oid = 'public.user_profiles'::regclass) x;
  if v_text is distinct from '32cfebebf590970d09b7a121661c3e1b' then
    v_bad := v_bad || format(' user_profiles table privileges drifted (found %s);', coalesce(v_text, 'none'));
  end if;
  select md5(string_agg(x.g || '|' || x.p, ',' order by x.g, x.p))
    into v_text
    from (select a.grantee::regrole::text as g, a.privilege_type as p
            from pg_attribute c, aclexplode(c.attacl) a
           where c.attrelid = 'public.user_profiles'::regclass
             and c.attname = 'default_organization_id') x;
  if v_text is distinct from '8d0dd7c9c18787fecf393e2508bf10c0' then
    v_bad := v_bad || format(' user_profiles.default_organization_id privileges drifted (found %s);', coalesce(v_text, 'none'));
  end if;

  -- The columns the helper and the guard read.
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'organization_members'
         and column_name in ('user_id', 'organization_id', 'accepted_at',
                             'impersonation_expires_at', 'created_at')) <> 5
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'user_profiles'
                       and column_name = 'default_organization_id') then
    v_bad := v_bad || ' the columns the new rules read drifted;';
  end if;

  -- The new names are free (a second run is refused here).
  if to_regprocedure('public._account_audit_organization(uuid)') is not null
     or to_regprocedure('public.tg_user_profile_default_org_member()') is not null
     or exists (select 1 from pg_trigger t
                 where t.tgrelid = 'public.user_profiles'::regclass
                   and t.tgname = 'trg_zz_user_profile_default_org') then
    v_bad := v_bad || ' a new name already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'S74 preflight refused:%', v_bad
      using errcode = '55000', hint = 's74_preflight';
  end if;
end;
$pre550$;

-- ═══ 1. Lock prelude (see LOCKS) ═══════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block; the lock lasts
-- until the batch commits.
do $lock550$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.user_profiles in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock550$;

-- ═══ 2. The account's audit organization, in one place ═════════════════════
create or replace function public._account_audit_organization(p_user uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return coalesce(
    (select m.organization_id
       from public.user_profiles p
       join public.organization_members m
         on m.organization_id = p.default_organization_id
        and m.user_id = p.id
      where p.id = p_user
        and m.accepted_at is not null
        and m.impersonation_expires_at is null),
    (select m.organization_id
       from public.organization_members m
      where m.user_id = p_user
        and m.accepted_at is not null
        and m.impersonation_expires_at is null
      order by m.created_at, m.organization_id
      limit 1));
end;
$$;

comment on function public._account_audit_organization(uuid) is
  'The organization an audit row about an account is filed under: the account''s default organization when it is an accepted membership with no end time (impersonation_expires_at null), else its oldest such membership (created_at, organization_id), else null. SECURITY DEFINER, no EXECUTE for any API role; called by definer trigger functions.';

-- ═══ 3. tg_sync_profile_email_from_auth: the audit row follows that rule ═══
-- 0345's body, one statement changed (the lines marked "account audit
-- organization"). The post-check proves the rest is the live text.
create or replace function public.tg_sync_profile_email_from_auth()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
begin
  update public.user_profiles
     set email = new.email
   where id = new.id
     and lower(email::text) is distinct from lower(new.email);

  if found then
    -- account audit organization: filed under a real membership of the account.
    v_org := public._account_audit_organization(new.id); -- account audit organization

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
$$;

-- ═══ 4. A default organization must be a membership ═══════════════════════
create or replace function public.tg_user_profile_default_org_member()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- SECURITY INVOKER on purpose (as 0218): current_user tells an API role from
  -- the service role, the owner and a definer body, which are not checked.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  -- Clearing the default is always allowed.
  if new.default_organization_id is null then
    return new;
  end if;

  -- The membership is read the way the organization switcher reads it: the
  -- account's own accepted membership, under the caller's row visibility.
  if not exists (select 1
                   from public.organization_members m
                  where m.user_id = new.id
                    and m.organization_id = new.default_organization_id
                    and m.accepted_at is not null) then
    raise exception 'The default organization must be one you belong to.'
      using errcode = '42501', hint = 'default_organization';
  end if;

  return new;
end;
$$;

comment on function public.tg_user_profile_default_org_member() is
  'BEFORE UPDATE guard on user_profiles.default_organization_id: for an API role (anon, authenticated) a new non-null value must be an organization where the account holds an accepted membership (42501, hint default_organization); clearing it is allowed; the service role, the owner and definer bodies are not checked. SECURITY INVOKER on purpose.';

-- CREATE OR REPLACE TRIGGER, never DROP TRIGGER (see LOCKS). Fires only when
-- the column changes. The name sorts after the other row triggers of the
-- table that guard the row.
create or replace trigger trg_zz_user_profile_default_org
  before update on public.user_profiles
  for each row
  when (new.default_organization_id is distinct from old.default_organization_id)
  execute function public.tg_user_profile_default_org_member();

comment on trigger trg_zz_user_profile_default_org on public.user_profiles is
  'Default organization guard: a signed-in or signed-out API caller sets default_organization_id only to an organization of its own accepted membership, or clears it (42501). Not applied to the service role, the owner or definer bodies.';

-- ═══ 5. Grants ═════════════════════════════════════════════════════════════
-- Trigger functions and the helper need no EXECUTE for any role.
revoke all on function public._account_audit_organization(uuid) from public, anon, authenticated, service_role;
revoke all on function public.tg_user_profile_default_org_member() from public, anon, authenticated, service_role;
revoke all on function public.tg_sync_profile_email_from_auth() from public, anon, authenticated, service_role;

-- ═══ 6. Post-check ═════════════════════════════════════════════════════════
do $post550$
declare
  v_bad  text := '';
  v_trig text;
  v_src  text;
  v_sig  text;
begin
  -- The restated function: pinned, and equal to the live text but for the one
  -- changed statement (its marked lines put back).
  select p.prosrc into v_src from pg_proc p
   where p.oid = to_regprocedure('public.tg_sync_profile_email_from_auth()')
     and p.prosecdef and p.proconfig = array['search_path=public']
     and pg_get_userbyid(p.proowner) = 'postgres';
  if v_src is null or md5(v_src) <> 'c4d28d8128cdafad03a839af7b5bb3b2' then
    v_bad := v_bad || ' tg_sync_profile_email_from_auth() drifted;';
  elsif md5(replace(
            regexp_replace(v_src, E'\n[ ]*-- account audit organization:[^\n]*', '', 'g'),
            '    v_org := public._account_audit_organization(new.id); -- account audit organization',
            E'    select default_organization_id into v_org\n      from public.user_profiles\n     where id = new.id;'))
        <> '77de01d86a4c0c7954046bf75af6241d' then
    v_bad := v_bad || ' tg_sync_profile_email_from_auth() is not the live text but for the marked lines;';
  end if;

  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public._account_audit_organization(uuid)')
                    and md5(p.prosrc) = '604b5976ebdcd54bc20a1a9fa42f0145'
                    and p.prosecdef and p.provolatile = 's'
                    and p.proconfig = array['search_path=""']
                    and pg_get_userbyid(p.proowner) = 'postgres') then
    v_bad := v_bad || ' public._account_audit_organization(uuid) drifted;';
  end if;
  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.tg_user_profile_default_org_member()')
                    and md5(p.prosrc) = '55e2b811eade2b4a8af77cdefea1db30'
                    and not p.prosecdef
                    and p.proconfig = array['search_path=""']
                    and pg_get_userbyid(p.proowner) = 'postgres') then
    v_bad := v_bad || ' public.tg_user_profile_default_org_member() drifted;';
  end if;

  select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || p.proname, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
   where t.tgrelid = 'public.user_profiles'::regclass and not t.tgisinternal;
  if v_trig is distinct from 'pin_user_profile_disable_flags:O:tg_pin_user_profile_disable_flags,'
                          || 'pin_user_profile_email:O:tg_pin_user_profile_email,'
                          || 'trg_zz_forget_draw_scope:O:tg_forget_draw_scope,'
                          || 'trg_zz_user_profile_default_org:O:tg_user_profile_default_org_member,'
                          || 'user_profiles_set_updated_at:O:tg_set_updated_at' then
    v_bad := v_bad || format(' user_profiles triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;
  if (select pg_get_triggerdef(t.oid) from pg_trigger t
       where t.tgrelid = 'public.user_profiles'::regclass and t.tgname = 'trg_zz_user_profile_default_org')
     is distinct from 'CREATE TRIGGER trg_zz_user_profile_default_org BEFORE UPDATE ON public.user_profiles FOR EACH ROW WHEN ((new.default_organization_id IS DISTINCT FROM old.default_organization_id)) EXECUTE FUNCTION tg_user_profile_default_org_member()' then
    v_bad := v_bad || ' trg_zz_user_profile_default_org drifted;';
  end if;
  if not coalesce((select t.tgenabled = 'O' and t.tgtype = 17
                and t.tgfoid = to_regprocedure('public.tg_sync_profile_email_from_auth()')::oid
                and t.tgqual is not null
                and (select string_agg(a.attname::text, ',' order by a.attnum) from pg_attribute a
                      where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])) = 'email'
           from pg_trigger t
          where t.tgrelid = 'auth.users'::regclass and t.tgname = 'on_auth_user_email_updated'), false) then
    v_bad := v_bad || ' on_auth_user_email_updated changed;';
  end if;

  -- Nobody holds the right to run the three functions: no PUBLIC entry, and
  -- none for anon, authenticated or service_role, read from the ACL.
  for v_sig in select unnest(array['public._account_audit_organization(uuid)',
                                   'public.tg_user_profile_default_org_member()',
                                   'public.tg_sync_profile_email_from_auth()'])
  loop
    if to_regprocedure(v_sig) is null then
      v_bad := v_bad || format(' %s missing;', v_sig);
    elsif exists (select 1
                    from pg_proc p,
                         aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where p.oid = to_regprocedure(v_sig)
                     and (a.grantee = 0
                          or a.grantee in (select o.oid from pg_roles o
                                            where o.rolname in ('anon', 'authenticated', 'service_role')))) then
      v_bad := v_bad || format(' %s is runnable by a role it should not be;', v_sig);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'S74 post-check refused:%', v_bad
      using errcode = '55000', hint = 's74_postcheck';
  end if;
end;
$post550$;

reset lock_timeout;
