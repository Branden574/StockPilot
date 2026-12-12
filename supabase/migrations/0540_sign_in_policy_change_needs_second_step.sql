-- 0540_sign_in_policy_change_needs_second_step.sql
--
-- The organization's sign-in policy (organizations.mfa_policy) is changed by a
-- signed-in member only from a session at the second sign-in level (aal2),
-- the same thing the web action already asks. This file makes the rule hold in
-- the database:
--
--   * a BEFORE UPDATE OF mfa_policy row trigger on public.organizations
--     (organizations_mfa_policy_guard, function tg_organizations_mfa_policy_guard)
--     refuses a change of the column by anon or a signed-in user (current_user
--     authenticated or anon) whose session is not at the second level: 42501,
--     hint aal2_required. A change in either direction is held (the web asks
--     the second level for any change); a write that leaves the value as it
--     was is not a change and passes.
--   * service_role, the owner (postgres) and SECURITY DEFINER bodies are not
--     held: none of them is authenticated or anon at current_user. Who is held
--     is read from current_user, never from the token (a SECURITY DEFINER body
--     still carries the caller's token; see tg_ledger_only_guard, 0538). The
--     level is read from the token the way the database functions that check
--     it read it (auth.jwt() ->> 'aal'; a missing level counts as the first).
--   * An insert is not held: authenticated and anon have no INSERT policy on
--     organizations (0138), so only service_role and the owner create
--     organizations, and a new organization starts at the column default.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight: refuse (55000, hint s113db_preflight, nothing applied)
--      unless the functions this file sits beside are the pinned bodies (md5,
--      security mode, search_path, owner), the triggers on organizations are
--      exactly the five found, all enabled, the new trigger and function are
--      not there yet, the table has row level security on and no INSERT
--      policy, authenticated and anon hold INSERT and UPDATE, and
--      auth.jwt() exists.
--   1. Lock prelude: SHARE ROW EXCLUSIVE on organizations, NOWAIT, up to 40
--      tries (see LOCKS).
--   2. The function (SECURITY INVOKER, search_path pinned, execute revoked
--      from public, anon, authenticated and service_role: a trigger function
--      is run by the trigger, not called).
--   3. CREATE OR REPLACE TRIGGER organizations_mfa_policy_guard (BEFORE UPDATE
--      OF mfa_policy, FOR EACH ROW, WHEN the value changes). It sorts after
--      organizations_logo_guard and before organizations_set_updated_at.
--   4. Post-check (55000, hint s113db_postcheck), comments, lock_timeout reset.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION takes no table lock; creating a trigger takes
-- SHARE ROW EXCLUSIVE on organizations (organization writes wait the
-- milliseconds it is held; readers do not). The prelude takes that lock
-- first, NOWAIT, 40 tries 50 to 150 ms apart, so the file never queues behind
-- a long writer; after the 40th busy try it raises 55P03 and nothing is
-- applied. lock_timeout 900ms bounds anything unforeseen. The trigger is
-- never dropped and re-created: under supautils a DROP TRIGGER locks the
-- auth, storage and realtime tables (0373). Proof:
-- scripts/db-concurrency/0540_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s113db_preflight: drift, a second run; nothing applied.
-- 55000 hint s113db_postcheck: the file did not leave the intended state;
--   nothing applied.
-- 55P03: the table stayed busy (or the 900 ms cap); run it again.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0138 (no INSERT policy), 0218 (billing guard), 0467 (the recorded
-- change) and 0504 (the logo guard).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre540$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  -- The functions of the triggers already on the table.
  for r in
    select v.sig, v.want_md5, v.want_definer, v.want_config, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig::text as config, pg_get_userbyid(p.proowner) as owner
      from (values
        ('public._guard_org_billing_columns()',  '70bdecc00b8bbc054e98224e22f988dc', false, '{search_path=public}'),
        ('public._guard_org_logo_url()',         '9b055f04f588e041412867048224f156', false, '{search_path=public}'),
        ('public.tg_set_updated_at()',           '9b1889f56258bf9d6554213c05019c76', false, '{search_path=public}'),
        ('public.seed_org_modules()',            '73040eed7ae3d6a1ce47ce9e189769f3', true,  '{search_path=public}'),
        ('public.tg_record_mfa_policy_change()', 'dca034c839bbca9977f70f257798e745', true,  '{"search_path=\"\""}')
      ) v(sig, want_md5, want_definer, want_config)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want_md5
          or r.prosecdef <> r.want_definer
          or r.config is distinct from r.want_config
          or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, config %s, owner %s);',
                               r.sig, r.got, r.prosecdef, r.config, r.owner);
    end if;
  end loop;

  -- The triggers on the table: the five found, enabled; the new one not there.
  select string_agg(t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid), E'\n' order by t.tgname collate "C")
    into v_txt
    from pg_trigger t
   where t.tgrelid = 'public.organizations'::regclass and not t.tgisinternal;
  if v_txt is distinct from
       'organizations_billing_guard|O|CREATE TRIGGER organizations_billing_guard BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION _guard_org_billing_columns()' || E'\n' ||
       'organizations_logo_guard|O|CREATE TRIGGER organizations_logo_guard BEFORE INSERT OR UPDATE OF logo_url ON public.organizations FOR EACH ROW EXECUTE FUNCTION _guard_org_logo_url()' || E'\n' ||
       'organizations_set_updated_at|O|CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION tg_set_updated_at()' || E'\n' ||
       'trg_seed_org_modules|O|CREATE TRIGGER trg_seed_org_modules AFTER INSERT ON public.organizations FOR EACH ROW EXECUTE FUNCTION seed_org_modules()' || E'\n' ||
       'trg_zz_record_mfa_policy_change|O|CREATE TRIGGER trg_zz_record_mfa_policy_change AFTER UPDATE ON public.organizations FOR EACH ROW WHEN ((old.mfa_policy IS DISTINCT FROM new.mfa_policy)) EXECUTE FUNCTION tg_record_mfa_policy_change()' then
    v_bad := v_bad || format(' organizations triggers drifted (found %s);', replace(coalesce(v_txt, 'none'), E'\n', ' / '));
  end if;
  if exists (select 1 from pg_trigger t
              where t.tgrelid = 'public.organizations'::regclass
                and t.tgname = 'organizations_mfa_policy_guard') then
    v_bad := v_bad || ' organizations_mfa_policy_guard exists;';
  end if;
  if to_regprocedure('public.tg_organizations_mfa_policy_guard()') is not null then
    v_bad := v_bad || ' public.tg_organizations_mfa_policy_guard() exists;';
  end if;

  -- The rules of the table this file relies on: row level security on, and no
  -- INSERT policy (so an API role cannot create an organization).
  select string_agg(po.polname || ':' || po.polcmd::text, ',' order by po.polname collate "C")
    into v_txt
    from pg_policy po where po.polrelid = 'public.organizations'::regclass;
  if v_txt is distinct from 'organizations_delete:d,organizations_select:r,organizations_update:w' then
    v_bad := v_bad || format(' organizations policies drifted (found %s);', coalesce(v_txt, 'none'));
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.organizations'::regclass) then
    v_bad := v_bad || ' organizations row level security drifted;';
  end if;
  if not (has_table_privilege('authenticated', 'public.organizations', 'insert')
          and has_table_privilege('authenticated', 'public.organizations', 'update')
          and has_table_privilege('anon', 'public.organizations', 'insert')
          and has_table_privilege('anon', 'public.organizations', 'update')) then
    v_bad := v_bad || ' organizations.privileges drifted (authenticated and anon need INSERT and UPDATE);';
  end if;

  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.organizations'::regclass and a.attname = 'mfa_policy'
                    and a.atttypid = 'text'::regtype and a.attnotnull and not a.attisdropped) then
    v_bad := v_bad || ' organizations.mfa_policy drifted;';
  end if;
  if to_regprocedure('auth.jwt()') is null then
    v_bad := v_bad || ' auth.jwt() missing;';
  end if;

  if v_bad <> '' then
    raise exception 'S113 database preflight refused:%', v_bad
      using errcode = '55000', hint = 's113db_preflight';
  end if;
end;
$pre540$;

-- ═══ 1. Lock prelude (see LOCKS) ═══════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits.
do $lock540$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock540$;

-- ═══ 2. The function ═══════════════════════════════════════════════════════
create function public.tg_organizations_mfa_policy_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_aal text;
begin
  -- Only the API roles are held. SECURITY DEFINER bodies run as postgres,
  -- service_role is the server's own client, and the owner is the owner, so
  -- none of them is 'authenticated' or 'anon' here. Never key who is held on
  -- auth.uid() or the token's claims: a SECURITY DEFINER body still carries
  -- the caller's token. Only the level is read from the token.
  if current_user in ('authenticated', 'anon')
     and new.mfa_policy is distinct from old.mfa_policy then
    -- A token whose claims are not JSON has no level.
    begin
      v_aal := auth.jwt() ->> 'aal';
    exception when invalid_text_representation then
      v_aal := null;
    end;
    if coalesce(v_aal, 'aal1') <> 'aal2' then
      raise exception 'The sign-in policy changes only from a session at the second sign-in level.'
        using errcode = '42501', hint = 'aal2_required';
    end if;
  end if;
  return new;
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new public function to
-- anon, authenticated and service_role, and Postgres grants it to PUBLIC. A
-- trigger function is run by its trigger, not called.
revoke all on function public.tg_organizations_mfa_policy_guard() from public, anon, authenticated, service_role;

comment on function public.tg_organizations_mfa_policy_guard() is
  'BEFORE UPDATE OF mfa_policy row trigger function on organizations (0540): for anon or a signed-in user (current_user), a change of the sign-in policy, in either direction, is refused unless the session is at the second sign-in level (auth.jwt() aal = aal2): 42501, hint aal2_required. service_role, the owner and SECURITY DEFINER bodies are not held. SECURITY INVOKER on purpose (a DEFINER trigger sees the owner and never enforces).';

-- ═══ 3. The trigger ════════════════════════════════════════════════════════
-- CREATE OR REPLACE TRIGGER, never DROP TRIGGER (see LOCKS).
create or replace trigger organizations_mfa_policy_guard
  before update of mfa_policy on public.organizations
  for each row
  when (old.mfa_policy is distinct from new.mfa_policy)
  execute function public.tg_organizations_mfa_policy_guard();

comment on trigger organizations_mfa_policy_guard on public.organizations is
  'Sign-in policy guard (0540): a change of mfa_policy by anon or a signed-in user is refused (42501, aal2_required) unless the session is at the second sign-in level. The owner, service_role and SECURITY DEFINER bodies are not held. Sorts after organizations_logo_guard and before organizations_set_updated_at.';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $post540$
declare
  v_bad  text := '';
  v_trig text;
begin
  select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || n.nspname || '.' || p.proname, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace n on n.oid = p.pronamespace
   where t.tgrelid = 'public.organizations'::regclass and not t.tgisinternal;
  if v_trig is distinct from 'organizations_billing_guard:O:public._guard_org_billing_columns,'
                          || 'organizations_logo_guard:O:public._guard_org_logo_url,'
                          || 'organizations_mfa_policy_guard:O:public.tg_organizations_mfa_policy_guard,'
                          || 'organizations_set_updated_at:O:public.tg_set_updated_at,'
                          || 'trg_seed_org_modules:O:public.seed_org_modules,'
                          || 'trg_zz_record_mfa_policy_change:O:public.tg_record_mfa_policy_change' then
    v_bad := v_bad || format(' triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;

  -- The new trigger: before, for each row, update of mfa_policy only, with
  -- the change condition.
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.organizations'::regclass
                    and t.tgname = 'organizations_mfa_policy_guard'
                    and pg_get_triggerdef(t.oid) =
                        'CREATE TRIGGER organizations_mfa_policy_guard BEFORE UPDATE OF mfa_policy ON public.organizations FOR EACH ROW WHEN ((old.mfa_policy IS DISTINCT FROM new.mfa_policy)) EXECUTE FUNCTION tg_organizations_mfa_policy_guard()') then
    v_bad := v_bad || ' organizations_mfa_policy_guard drifted;';
  end if;

  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.tg_organizations_mfa_policy_guard()')
                    and md5(p.prosrc) = 'b53b1e30b37423d173f4705f18cb3ac0'
                    and not p.prosecdef
                    and p.proconfig = array['search_path=""']
                    and pg_get_userbyid(p.proowner) = 'postgres'
                    and p.prorettype = 'trigger'::regtype) then
    v_bad := v_bad || ' public.tg_organizations_mfa_policy_guard() drifted;';
  end if;
  if exists (select 1
               from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              where p.oid = to_regprocedure('public.tg_organizations_mfa_policy_guard()')
                and (a.grantee = 0
                     or a.grantee in (select o.oid from pg_roles o
                                       where o.rolname in ('anon', 'authenticated', 'service_role')))) then
    v_bad := v_bad || ' public.tg_organizations_mfa_policy_guard() executable;';
  end if;

  if v_bad <> '' then
    raise exception 'S113 database post-check refused:%', v_bad
      using errcode = '55000', hint = 's113db_postcheck';
  end if;
end;
$post540$;

reset lock_timeout;
