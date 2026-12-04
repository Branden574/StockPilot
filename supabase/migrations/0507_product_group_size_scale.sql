-- 0507_product_group_size_scale.sql
--
-- A product group's size scale is its organization's or a system scale (the
-- gap 0502 closed for categories, found on product_groups in 0502's review).
-- No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $pgs_pre$): the product_groups rules, the organization
--    pin trigger and 0502's category helper are the ones this file was
--    written against, and the helper's name is free; else 55000 (hint
--    pgs_pre) before anything changes. A second run stops here too.
-- 1. New rule helper public.product_group_size_scale_allowed(group, scale,
--    organization), the form of 0502's category_size_scale_allowed: true
--    when the signed-in person is a member of the organization and the scale
--    is empty, a system scale (no organization), a scale of that
--    organization, or the scale the group already stores in that
--    organization (so a group saved earlier with another organization's
--    scale is not frozen: renames, archives and other changes work; changing
--    the scale is checked). The scale is read as the helper's owner, but
--    only its organization is compared, so nothing about another
--    organization's scale is told: a scale that does not exist, another
--    organization's and one the caller cannot see are all refused alike. A
--    rule on product_groups cannot read product_groups itself (it recurses),
--    hence the helper. SECURITY DEFINER, search_path public, owner postgres;
--    false for anyone who is not a member.
-- 2. product_groups_insert and product_groups_update (with check) gain
--    "and the helper", their other terms restated unchanged.
-- 3. Post-check (block $pgs_post$): all of it is this file's, or 55000.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- public.product_group_size_scale_allowed(uuid, uuid, uuid) (new): REVOKE ALL
-- FROM PUBLIC, anon, authenticated, service_role; GRANT EXECUTE TO
-- authenticated, service_role (the rules run it as the caller). No other
-- privilege changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody the apps serve: the web and the phone offer only the
-- organization's own and system scales. A Data API write naming another
-- organization's scale (or one that does not exist) is refused by the rule
-- (42501) instead of by the foreign key.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY takes ACCESS EXCLUSIVE on product_groups and, through
-- supautils, on every table supautils.policy_grants lists for this role.
-- Creating the SQL-language helper checks its body, which opens
-- product_groups (held already) and size_scales (ACCESS SHARE). The prelude
-- takes all of those at once, NOWAIT, retrying up to 40 times with a 50 to
-- 150 ms pause that holds nothing (the 0463 pattern), and no later statement
-- takes a new table lock. lock_timeout 900ms ends the file with 55P03 and
-- nothing applied if a table stays busy; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: two rules' checks restated, one rule helper created. No row
-- written; nothing dropped. Before the push, the rollout kit's read-only
-- STOP gate counts groups that already store another organization's scale.
-- Revert: rollout kit revert/0507.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pgs_pre$
declare
  v_bad text := '';
  v_txt text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text || '|'
                      || p.polroles::regrole[]::text || '|'
                      || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
                      || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), E'\n' order by p.polname)
      into v_txt
      from pg_policy p
     where p.polrelid = to_regclass('public.product_groups');
    raise exception using errcode = 'XXPGS', message = 'undo';
  exception when sqlstate 'XXPGS' then
    null;
  end;
  if v_txt is distinct from
       'product_groups_delete|d|true|{authenticated}|662e68e6075fbf2946c2cbb2adb59c9a|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'product_groups_insert|a|true|{authenticated}|336d5ebc5436534e61d16e63ddfca327|1bf13ce82b04bc4020e46ce18edea3dc' || E'\n' ||
       'product_groups_select|r|true|{authenticated}|2e4f26551f2d6f6189673adfd88fdd32|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'product_groups_update|w|true|{authenticated}|f77a06c86a249e59ea766580f480642d|89be90b9c308df941954e02d64299dcf' then
    v_bad := v_bad || format(' the product_groups rules differ (%s);', coalesce(v_txt, 'none'));
  end if;

  -- The organization of a group is pinned (so the keep-the-stored-scale arm
  -- can only ever keep a scale within one organization).
  select md5(p.prosrc) into v_txt from pg_proc p where p.oid = to_regprocedure('public.tg_pin_product_group_org()');
  if v_txt is distinct from '4d020f15ac81c4238fa611e2c8c9fc55'
     or not exists (select 1 from pg_trigger t
                     where t.tgrelid = 'public.product_groups'::regclass and not t.tgisinternal
                       and t.tgfoid = to_regprocedure('public.tg_pin_product_group_org()')) then
    v_bad := v_bad || format(' the product group organization pin differs (%s);', coalesce(v_txt, 'none'));
  end if;

  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                                        and p.proname = 'product_group_size_scale_allowed') then
    v_bad := v_bad || ' product_group_size_scale_allowed exists already;';
  end if;

  if v_bad <> '' then
    raise exception 'pgs_pre:%', v_bad using errcode = '55000', hint = 'pgs_pre';
  end if;
end
$pgs_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
do $pgs_lock$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.product_groups in access exclusive mode nowait;
      lock table only public.size_scales in access share mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $pgs_lock$;

-- ═══ 1. The rule helper ════════════════════════════════════════════════════
create function public.product_group_size_scale_allowed(p_group_id uuid, p_scale_id uuid, p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_org_member(p_org_id)
     and (p_scale_id is null
          or exists (select 1 from public.size_scales s
                      where s.id = p_scale_id
                        and (s.organization_id is null or s.organization_id = p_org_id))
          or exists (select 1 from public.product_groups g
                      where g.id = p_group_id and g.organization_id = p_org_id
                        and g.size_scale_id = p_scale_id));
$$;

revoke all on function public.product_group_size_scale_allowed(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.product_group_size_scale_allowed(uuid, uuid, uuid) to authenticated, service_role;

comment on function public.product_group_size_scale_allowed(uuid, uuid, uuid) is
  'Rule helper for product_groups_insert and product_groups_update (0507): a member of the organization may name no '
  'size scale, a system scale, one of the organization''s scales, or the scale the group already stores. False for '
  'anyone who is not a member.';

-- ═══ 2. The two write rules ════════════════════════════════════════════════
alter policy product_groups_insert on public.product_groups
  with check (
    ((( SELECT has_org_role(product_groups.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(product_groups.organization_id, 'sports:manage'::text) AS has_permission) OR ( SELECT has_permission(product_groups.organization_id, 'items:create'::text) AS has_permission)) AND ( SELECT category_in_org(product_groups.category_id, product_groups.organization_id) AS category_in_org))
    and ( SELECT product_group_size_scale_allowed(product_groups.id, product_groups.size_scale_id, product_groups.organization_id) AS product_group_size_scale_allowed)
  );

-- Keeping the scale the row already stores passes; any change is checked.
alter policy product_groups_update on public.product_groups
  with check (
    ((( SELECT has_org_role(product_groups.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(product_groups.organization_id, 'sports:manage'::text) AS has_permission)) AND ( SELECT category_in_org(product_groups.category_id, product_groups.organization_id) AS category_in_org))
    and ( SELECT product_group_size_scale_allowed(product_groups.id, product_groups.size_scale_id, product_groups.organization_id) AS product_group_size_scale_allowed)
  );

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $pgs_post$
declare
  v_bad text := '';
  v_txt text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
                      || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), ' ' order by p.polname)
      into v_txt
      from pg_policy p
     where p.polrelid = 'public.product_groups'::regclass;
    raise exception using errcode = 'XXPGS', message = 'undo';
  exception when sqlstate 'XXPGS' then
    null;
  end;
  if v_txt is distinct from 'product_groups_delete|662e68e6075fbf2946c2cbb2adb59c9a|336d5ebc5436534e61d16e63ddfca327 product_groups_insert|336d5ebc5436534e61d16e63ddfca327|8bdde862dfbf2b0f101981b2294bd706 '
                        'product_groups_select|2e4f26551f2d6f6189673adfd88fdd32|336d5ebc5436534e61d16e63ddfca327 product_groups_update|f77a06c86a249e59ea766580f480642d|15cd6b0b750d1901e8073c8ceb94ef71' then
    v_bad := v_bad || format(' the rules are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
         || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || pg_get_userbyid(p.proowner) || '|'
         || (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text
    into v_txt
    from pg_proc p where p.oid = to_regprocedure('public.product_group_size_scale_allowed(uuid,uuid,uuid)');
  if v_txt is distinct from '6033363c44f903175b1cc486415550e0|true|s|search_path=public|postgres|{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' then
    v_bad := v_bad || format(' product_group_size_scale_allowed is not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  if v_bad <> '' then
    raise exception 'pgs_post:%', v_bad using errcode = '55000', hint = 'pgs_post';
  end if;
end
$pgs_post$;
