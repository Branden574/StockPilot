-- 0622_price_list_keeps_its_organization.sql
--
-- A price list stays in its organization: for the API roles an update that
-- changes organization_id is refused (42501). The guard is 0462's
-- tg_organization_id_fixed, unchanged, bound on public.price_lists the way 0463
-- binds it on public.customers. No row changes, no rule changes, no grant
-- changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- One BEFORE UPDATE FOR EACH ROW trigger, bound with WHEN
-- (new.organization_id is distinct from old.organization_id), so an ordinary
-- update (a rename, the same organization_id sent again) never enters the
-- function:
--   public.price_lists   trg_zz_price_lists_organization_fixed   'price list'
-- The message is "A price list cannot be moved to another organization."
-- tg_organization_id_fixed (0462) raises only for authenticated and anon;
-- service_role, SECURITY DEFINER bodies owned by postgres and foreign key
-- actions are not held (as for customers under 0463): they can still change
-- the column, and nothing in the application or in any SQL function does.
-- No application code and no SQL function sends a changed organization_id for
-- price_lists: the web inserts a list in the active organization
-- (createPriceList) and never updates one, the phone only reads, and an
-- organization is removed by delete (ON DELETE CASCADE).
--
-- The function is generic (it names no table; TG_ARGV[0] names the row), so no
-- second function is written. The trigger is named trg_zz_..., after the
-- table's updated_at trigger, as the 0463 triggers are; neither changes
-- organization_id, so their order does not matter.
--
--   0. Preflight: refuse (55000, hint price_list_org_fixed_preflight, nothing
--      applied) unless tg_organization_id_fixed is 0462's body (SECURITY
--      INVOKER, search_path public, owned by postgres, its access list naming
--      no role but the owner), public.price_lists has row level security on and exactly the
--      one trigger it has today (trg_price_lists_updated_at, enabled), and the
--      new trigger does not exist (a second run stops here). No rows are
--      read: a moved row cannot be told apart from any other, so nothing is
--      counted or changed.
--   1. The lock prelude (LOCKS below).
--   2. The trigger (CREATE OR REPLACE TRIGGER).
--   3. Post-check: the trigger is as intended, the table has exactly its two
--      triggers, the function is unchanged.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its table and no other table
-- lock: no rule statement runs, so supautils takes nothing. SHARE ROW
-- EXCLUSIVE lets reads (ACCESS SHARE), SELECT ... FOR UPDATE / FOR SHARE and
-- the foreign key checks a child row's write takes on its parent (ROW SHARE)
-- go on; it waits for, and holds back, writes (ROW EXCLUSIVE) on
-- public.price_lists. The preflight and post-check read only catalogs. So the
-- prelude takes the table, SHARE ROW EXCLUSIVE NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing (the 0390, 0395, 0420,
-- 0421, 0423, 0462 and 0463 pattern), and no later statement takes a new
-- table lock. From the prelude to the commit (milliseconds), writes to
-- price_lists wait for the hold; reads, sign-ins, and storage and realtime
-- requests do not. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint price_list_org_fixed_preflight (or _postcheck): drift, or a
-- second run; nothing applied. 55P03: busy after 40 attempts, or the 900 ms
-- cap; nothing applied, run it again. Afterwards an API-role update that
-- changes the organization of a price list gets 42501. Never 40001 or 40P01
-- (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0462 (it creates tg_organization_id_fixed) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_pl_org_fixed$
declare
  v_bad text := '';
  v_fn  oid := to_regprocedure('public.tg_organization_id_fixed()');
  v_rel oid := to_regclass('public.price_lists');
  r     record;
begin
  -- md5(prosrc) of 0462's tg_organization_id_fixed, written in two halves.
  if v_fn is null then
    v_bad := v_bad || ' public.tg_organization_id_fixed() missing;';
  else
    select md5(p.prosrc) as got, p.prosecdef, pg_get_userbyid(p.proowner) as owner,
           coalesce(array_to_string(p.proconfig, ','), '-') as cfg,
           -- Granted to nobody but its owner: no entry of the access list
           -- names another role, and the list is set (null is the default,
           -- which reaches every role).
           p.proacl is not null and not exists (select 1 from aclexplode(p.proacl) a where a.grantee <> p.proowner) as owner_only
      into r
      from pg_proc p where p.oid = v_fn;
    if r.got <> ('9054291fa6f24646' || 'ece8de5570134e38') or r.prosecdef or r.owner <> 'postgres'
       or r.cfg <> 'search_path=public' or not r.owner_only then
      v_bad := v_bad || format(' public.tg_organization_id_fixed() drifted (md5 %s, definer %s, owner %s, config %s, owner only %s);',
                               r.got, r.prosecdef, r.owner, r.cfg, r.owner_only);
    end if;
  end if;

  if v_rel is null then
    v_bad := v_bad || ' public.price_lists missing;';
  else
    if not (select c.relrowsecurity from pg_class c where c.oid = v_rel) then
      v_bad := v_bad || ' public.price_lists row level security off;';
    end if;
    -- The new trigger does not exist yet, the function is bound on the table
    -- nowhere (a second run stops here), and the table has exactly the one
    -- trigger it has today, enabled.
    if exists (select 1 from pg_trigger t where t.tgrelid = v_rel and t.tgname = 'trg_zz_price_lists_organization_fixed') then
      v_bad := v_bad || ' trg_zz_price_lists_organization_fixed already exists;';
    end if;
    if v_fn is not null and exists (select 1 from pg_trigger t where t.tgrelid = v_rel and t.tgfoid = v_fn) then
      v_bad := v_bad || ' tg_organization_id_fixed is already bound on public.price_lists;';
    end if;
    if coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                   from pg_trigger t where t.tgrelid = v_rel and not t.tgisinternal), '-')
       <> 'trg_price_lists_updated_at:O' then
      v_bad := v_bad || ' public.price_lists triggers drifted;';
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'price_list_org_fixed_preflight:%', v_bad using errcode = '55000', hint = 'price_list_org_fixed_preflight';
  end if;
end
$pre_pl_org_fixed$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits. A
-- busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_pl_org_fixed$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.price_lists in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_pl_org_fixed$;

-- ═══ 2. The trigger ═════════════════════════════════════════════════════════
create or replace trigger trg_zz_price_lists_organization_fixed
  before update on public.price_lists
  for each row
  when (new.organization_id is distinct from old.organization_id)
  execute function public.tg_organization_id_fixed('price list');

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_pl_org_fixed$
declare
  v_bad text := '';
  v_fn  oid := to_regprocedure('public.tg_organization_id_fixed()');
  v_rel oid := to_regclass('public.price_lists');
  v_def text;
begin
  select regexp_replace(pg_get_triggerdef(t.oid), '^CREATE( OR REPLACE)? ', '')
    into v_def
    from pg_trigger t where t.tgrelid = v_rel and t.tgname = 'trg_zz_price_lists_organization_fixed';
  if v_def is distinct from 'TRIGGER trg_zz_price_lists_organization_fixed BEFORE UPDATE ON public.price_lists FOR EACH ROW WHEN ((new.organization_id IS DISTINCT FROM old.organization_id)) EXECUTE FUNCTION tg_organization_id_fixed(''price list'')' then
    v_bad := v_bad || ' trigger drifted (' || coalesce(v_def, 'missing') || ');';
  end if;
  if coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                 from pg_trigger t where t.tgrelid = v_rel and not t.tgisinternal), '-')
     <> 'trg_price_lists_updated_at:O,trg_zz_price_lists_organization_fixed:O' then
    v_bad := v_bad || ' public.price_lists triggers drifted;';
  end if;
  if v_fn is null or (select md5(p.prosrc) from pg_proc p where p.oid = v_fn) <> ('9054291fa6f24646' || 'ece8de5570134e38') then
    v_bad := v_bad || ' public.tg_organization_id_fixed() drifted;';
  end if;
  if v_bad <> '' then
    raise exception 'price_list_org_fixed_postcheck:%', v_bad using errcode = '55000', hint = 'price_list_org_fixed_postcheck';
  end if;
end
$post_pl_org_fixed$;

reset lock_timeout;
