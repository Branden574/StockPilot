-- 0504_org_logo_own_storage.sql
--
-- An organization's logo link is its own stored logo (docket S18). No row of
-- any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s18_pre$): the organizations table, its triggers and
--    its privileges are the ones this file was written against, and the two
--    names it creates are free; else 55000 (hint s18_pre) before anything
--    changes. A second run stops here too.
-- 1. A BEFORE INSERT OR UPDATE OF logo_url trigger on public.organizations,
--    organizations_logo_guard, and its function public._guard_org_logo_url()
--    (SECURITY INVOKER, modelled on 0218's billing guard). When a signed-in
--    or signed-out API role (current_user authenticated or anon) writes a
--    logo link that differs from the stored one, the link must be empty or
--      <project address>/storage/v1/object/public/org-logos/<this organization's id>/<file>
--    with <file> one name of the app's form (letters, digits, '_' and '-',
--    then one to three extensions; no folder, no query). The project address
--    is the one the caller's sign-in token was issued by: its iss claim is
--    '<project address>/auth/v1', the address the app's own storage links
--    start with. A token without such an issuer is refused. Otherwise 42501
--    'The logo must be a file in this organization's own logo folder.'
--    The service role, the database's own functions (they run as their
--    owner) and migrations are not checked. A link stored before this file
--    is not checked until it is changed, so every other change to such a row
--    saves as before.
-- 2. Post-check (block $s18_post$): the trigger and the function are this
--    file's, or 55000.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- public._guard_org_logo_url() (new): REVOKE ALL FROM PUBLIC, anon,
-- authenticated; GRANT EXECUTE TO service_role (a trigger function is never
-- an RPC; the same posture as the other guards). No other privilege changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody the apps serve: the web saves only its own logo link (Settings >
-- Organization checks the same prefix first) and the phone writes no logo.
-- A Data API write of another link is refused (42501).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on public.organizations, held to
-- commit: reads go on; a write to an organization row waits the few
-- milliseconds left of the file. The prelude takes it at once, NOWAIT,
-- retrying up to 40 times with a 50 to 150 ms pause that holds nothing, and
-- nothing later takes a stronger lock (CREATE FUNCTION of a PL/pgSQL body
-- locks no table). lock_timeout 900ms ends the file with 55P03 and nothing
-- applied if the table stays busy; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: one new trigger and its function. No row written; nothing dropped.
-- Before the push, the rollout kit's read-only STOP gate counts stored links
-- outside the organization's own folder (expected 0). Revert: rollout kit
-- revert/0504.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s18_pre$
declare
  v_bad text := '';
  v_txt text;
begin
  if to_regclass('public.organizations') is null then
    raise exception 's18_pre: public.organizations missing' using errcode = '55000', hint = 's18_pre';
  end if;

  select string_agg(t.tgname || '|' || pg_get_triggerdef(t.oid), E'\n' order by t.tgname)
    into v_txt
    from pg_trigger t
   where t.tgrelid = 'public.organizations'::regclass and not t.tgisinternal;
  if v_txt is distinct from
       'organizations_billing_guard|CREATE TRIGGER organizations_billing_guard BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION _guard_org_billing_columns()' || E'\n' ||
       'organizations_set_updated_at|CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION tg_set_updated_at()' || E'\n' ||
       'trg_seed_org_modules|CREATE TRIGGER trg_seed_org_modules AFTER INSERT ON public.organizations FOR EACH ROW EXECUTE FUNCTION seed_org_modules()' || E'\n' ||
       'trg_zz_record_mfa_policy_change|CREATE TRIGGER trg_zz_record_mfa_policy_change AFTER UPDATE ON public.organizations FOR EACH ROW WHEN ((old.mfa_policy IS DISTINCT FROM new.mfa_policy)) EXECUTE FUNCTION tg_record_mfa_policy_change()' then
    v_bad := v_bad || format(' the organizations triggers differ (%s);', coalesce(v_txt, 'none'));
  end if;

  select (select array_agg(a::text order by a::text) from unnest(c.relacl) a)::text
    into v_txt
    from pg_class c where c.oid = 'public.organizations'::regclass;
  if v_txt is distinct from '{anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}' then
    v_bad := v_bad || format(' the organizations privileges differ (%s);', coalesce(v_txt, 'none'));
  end if;

  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.organizations'::regclass and a.attname = 'logo_url'
                    and a.atttypid = 'text'::regtype and not a.attisdropped) then
    v_bad := v_bad || ' organizations.logo_url is not a text column;';
  end if;

  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '_guard_org_logo_url') then
    v_bad := v_bad || ' _guard_org_logo_url exists already;';
  end if;

  if v_bad <> '' then
    raise exception 's18_pre:%', v_bad using errcode = '55000', hint = 's18_pre';
  end if;
end
$s18_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the lock lasts until the batch commits.
do $s18_lock$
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
end $s18_lock$;

-- ═══ 1. The logo guard ═════════════════════════════════════════════════════
-- SECURITY INVOKER on purpose (as 0218): current_user tells an API role from
-- the service role and the database's own definer functions.
create function public._guard_org_logo_url()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_iss    text;
  v_prefix text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.logo_url is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.logo_url is not distinct from old.logo_url then
    return new;
  end if;

  v_iss := auth.jwt() ->> 'iss';
  if v_iss is not null and v_iss ~ '^https?://[^/?#@]+/auth/v1$' then
    v_prefix := left(v_iss, -length('/auth/v1')) || '/storage/v1/object/public/org-logos/' || new.id::text || '/';
    if starts_with(new.logo_url, v_prefix)
       and substr(new.logo_url, length(v_prefix) + 1) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$' then
      return new;
    end if;
  end if;

  raise exception 'The logo must be a file in this organization''s own logo folder.'
    using errcode = '42501';
end;
$$;

revoke all on function public._guard_org_logo_url() from public, anon, authenticated;
grant execute on function public._guard_org_logo_url() to service_role;

comment on function public._guard_org_logo_url() is
  'BEFORE INSERT OR UPDATE OF logo_url guard on organizations (0504, docket S18): an API role writes an empty logo '
  'link or one file in this organization''s own folder of the logo bucket, at the address its sign-in token was '
  'issued by (iss minus /auth/v1). Unchanged links, the service role and definer functions are not checked.';

create trigger organizations_logo_guard
  before insert or update of logo_url on public.organizations
  for each row execute function public._guard_org_logo_url();

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $s18_post$
declare
  v_txt text;
begin
  select pg_get_triggerdef(t.oid) into v_txt
    from pg_trigger t
   where t.tgrelid = 'public.organizations'::regclass and t.tgname = 'organizations_logo_guard';
  if v_txt is distinct from
       'CREATE TRIGGER organizations_logo_guard BEFORE INSERT OR UPDATE OF logo_url ON public.organizations FOR EACH ROW EXECUTE FUNCTION _guard_org_logo_url()' then
    raise exception 's18_post: the trigger is not this file''s (%)', coalesce(v_txt, 'none') using errcode = '55000', hint = 's18_post';
  end if;

  select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
         || pg_get_userbyid(p.proowner) || '|' || (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text
    into v_txt
    from pg_proc p where p.oid = to_regprocedure('public._guard_org_logo_url()');
  if v_txt is distinct from '9b055f04f588e041412867048224f156|false|search_path=public|postgres|{postgres=X/postgres,service_role=X/postgres}' then
    raise exception 's18_post: the function is not this file''s (%)', coalesce(v_txt, 'none') using errcode = '55000', hint = 's18_post';
  end if;
end
$s18_post$;
