-- 0500_invite_charter_list_and_seed_lookup.sql
--
-- Two small organization checks (docket item S100). No row of any table
-- changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s100_pre$): the invite insert rule and the first-stock
--    trigger function are the ones this file was written against, or the
--    file stops with 55000 (hint s100_pre) before changing anything.
-- 1. organization_invites_insert (the rule for adding an invite through the
--    Data API) checks every element of charter_ids, as it checks charter_id:
--    each must be a charter of the invite's organization (charter_in_org,
--    0204). The rule's other terms are restated unchanged. The rule's
--    with-check md5 (pg_get_expr): 26e60489ae3a2de4bd19bc80101d375a -> 29b9b70ad03443a5e44e0a45866cb212.
-- 2. tg_seed_initial_level (the trigger that puts an item's opening stock in
--    a location) uses the warehouse's Unplaced location only for a warehouse
--    of the item's own organization, and looks it up with the organization
--    term. Otherwise the stock goes to the organization's own org-level
--    Unplaced bucket, as it already does for an item with no warehouse.
--    md5(prosrc) 79cff11b3a75138078a439d8ef176b83 -> 89639fc38beccfe7d7956181c62eb0b7; the rest of the body,
--    the header, owner and grants are unchanged.
-- 3. Post-check (block $s100_post$): both are this file's, or 55000.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- The app adds invites with the signed-in admin's client (TeamService.invite),
-- so this rule applies to app invites too. The app offers only the
-- organization's own charters, so an invite made on the Team page is added as
-- before. An invite whose charter_ids holds a charter that is not the
-- organization's is refused (42501, new row violates row-level security
-- policy), as a wrong charter_id already is; through the app that refusal
-- surfaces as the service's general error. Every item insert the
-- API allows has a warehouse of its own organization (the inventory insert
-- rule), so the trigger's answer for those is unchanged.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY takes an ACCESS EXCLUSIVE lock on organization_invites until
-- commit (a small table, written only when an invite is sent or used).
-- CREATE OR REPLACE of the trigger function writes its catalog row only.
-- lock_timeout 900ms ends the file with 55P03 and nothing applied if the
-- table is busy; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: one rule and one function body restated. No row written; no
-- grant changes; nothing new created. Revert: rollout kit revert/0500.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s100_pre$
declare
  v_bad text := '';
  r     record;
begin
  select md5(pg_get_expr(p.polwithcheck, p.polrelid)) as got_check, p.polcmd::text as got_cmd,
         p.polpermissive as got_perm, p.polroles::regrole[]::text as got_roles,
         (p.polqual is null) as no_using,
         (select count(*) from pg_policy q where q.polrelid = p.polrelid) as n_pol
    into r
    from pg_policy p
   where p.polrelid = 'public.organization_invites'::regclass
     and p.polname = 'organization_invites_insert';
  if not found then
    v_bad := v_bad || ' organization_invites_insert missing;';
  elsif r.got_check <> '26e60489ae3a2de4bd19bc80101d375a' or r.got_cmd <> 'a' or not r.got_perm
        or r.got_roles <> '{authenticated}' or not r.no_using or r.n_pol <> 3 then
    v_bad := v_bad || format(' organization_invites_insert differs (check md5 %s, cmd %s, permissive %s, roles %s, %s policies);',
                             r.got_check, r.got_cmd, r.got_perm, r.got_roles, r.n_pol);
  end if;

  select md5(p.prosrc) as got_src, pg_get_function_result(p.oid) as got_res, p.prosecdef as got_secdef,
         p.provolatile::text as got_vol, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner,
         coalesce((select string_agg(g.v, ',' order by g.v)
                     from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                  || ':' || a.privilege_type as v
                             from aclexplode(p.proacl) a) g), '') as got_acl,
         (select count(*) from pg_proc q where q.pronamespace = 'public'::regnamespace
                                            and q.proname = 'tg_seed_initial_level') as n_fn
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.tg_seed_initial_level()');
  if not found then
    v_bad := v_bad || ' tg_seed_initial_level missing;';
  elsif r.got_src <> '79cff11b3a75138078a439d8ef176b83' or r.got_res <> 'trigger' or not r.got_secdef or r.got_vol <> 'v'
        or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
        or r.got_acl <> 'postgres:EXECUTE,service_role:EXECUTE' or r.n_fn <> 1 then
    v_bad := v_bad || format(' tg_seed_initial_level differs (md5 %s, %s, definer %s, %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_res, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  if v_bad <> '' then
    raise exception 's100_pre:%', v_bad using errcode = '55000', hint = 's100_pre';
  end if;
end
$s100_pre$;

-- ═══ 1. The invite insert rule ═════════════════════════════════════════════
alter policy organization_invites_insert on public.organization_invites
  with check (
    (( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org))
    and not exists (
      select 1
        from unnest(organization_invites.charter_ids) as c(id)
       where not public.charter_in_org(c.id, organization_invites.organization_id)
    )
  );

-- ═══ 2. The first-stock trigger function ═══════════════════════════════════
-- tg_seed_initial_level: md5(prosrc) 79cff11b3a75138078a439d8ef176b83 -> 89639fc38beccfe7d7956181c62eb0b7.
CREATE OR REPLACE FUNCTION public.tg_seed_initial_level()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_loc uuid;
begin
  if coalesce(new.quantity_on_hand, 0) <= 0 then return new; end if;

  -- Prefer the item's primary location if it's a real, non-staging placed bin.
  -- Scoped to the item's own org (and warehouse when set) so a forged/cross-tenant
  -- primary_location_id falls through to the org's own Unplaced bucket instead of
  -- seeding stock at another org's location (tenant-isolation guard).
  if new.primary_location_id is not null then
    select id into v_loc from public.locations
      where id = new.primary_location_id
        and organization_id = new.organization_id
        and deleted_at is null
        and kind is distinct from 'staging'
        and (new.warehouse_id is null or warehouse_id is not distinct from new.warehouse_id)
      limit 1;
  end if;

  -- Else the warehouse Unplaced location (create placement locs if needed).
  -- S100: only a warehouse of the item's own organization, and only that
  -- organization's Unplaced location in it; otherwise the org-level bucket
  -- below.
  if v_loc is null and new.warehouse_id is not null
     and exists (select 1 from public.warehouses w
                  where w.id = new.warehouse_id and w.organization_id = new.organization_id) then
    perform public.ensure_warehouse_placement_locations(new.warehouse_id);
    select id into v_loc from public.locations
      where warehouse_id = new.warehouse_id and organization_id = new.organization_id
        and kind = 'unplaced' and deleted_at is null
      limit 1;
  end if;

  -- Else an org-level Unplaced bucket (no warehouse), created on demand.
  if v_loc is null then
    select id into v_loc from public.locations
      where organization_id = new.organization_id and warehouse_id is null
        and kind = 'unplaced' and deleted_at is null
      limit 1;
    if v_loc is null then
      insert into public.locations(organization_id, name, type, kind)
      values (new.organization_id, 'Unplaced', 'other', 'unplaced')
      returning id into v_loc;
    end if;
  end if;

  insert into public.item_stock_levels(organization_id, item_id, location_id, quantity)
  values (new.organization_id, new.id, v_loc, new.quantity_on_hand)
  on conflict (item_id, location_id) do update
    set quantity = public.item_stock_levels.quantity + excluded.quantity,
        updated_at = now();

  return new;
exception
  when others then
    -- Never block item creation on a seeding hiccup (mirror the 0188 trigger).
    raise warning 'seed initial level failed for item %: %', new.id, sqlerrm;
    return new;
end;
$function$;

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $s100_post$
declare
  v_bad text := '';
  r     record;
begin
  select md5(pg_get_expr(p.polwithcheck, p.polrelid)) as got_check, p.polcmd::text as got_cmd,
         p.polpermissive as got_perm, p.polroles::regrole[]::text as got_roles,
         (p.polqual is null) as no_using,
         (select count(*) from pg_policy q where q.polrelid = p.polrelid) as n_pol
    into r
    from pg_policy p
   where p.polrelid = 'public.organization_invites'::regclass
     and p.polname = 'organization_invites_insert';
  if not found then
    v_bad := v_bad || ' organization_invites_insert missing;';
  elsif r.got_check <> '29b9b70ad03443a5e44e0a45866cb212' or r.got_cmd <> 'a' or not r.got_perm
        or r.got_roles <> '{authenticated}' or not r.no_using or r.n_pol <> 3 then
    v_bad := v_bad || format(' organization_invites_insert differs (check md5 %s, cmd %s, permissive %s, roles %s, %s policies);',
                             r.got_check, r.got_cmd, r.got_perm, r.got_roles, r.n_pol);
  end if;

  select md5(p.prosrc) as got_src, pg_get_function_result(p.oid) as got_res, p.prosecdef as got_secdef,
         p.provolatile::text as got_vol, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner,
         coalesce((select string_agg(g.v, ',' order by g.v)
                     from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                  || ':' || a.privilege_type as v
                             from aclexplode(p.proacl) a) g), '') as got_acl,
         (select count(*) from pg_proc q where q.pronamespace = 'public'::regnamespace
                                            and q.proname = 'tg_seed_initial_level') as n_fn
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.tg_seed_initial_level()');
  if not found then
    v_bad := v_bad || ' tg_seed_initial_level missing;';
  elsif r.got_src <> '89639fc38beccfe7d7956181c62eb0b7' or r.got_res <> 'trigger' or not r.got_secdef or r.got_vol <> 'v'
        or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
        or r.got_acl <> 'postgres:EXECUTE,service_role:EXECUTE' or r.n_fn <> 1 then
    v_bad := v_bad || format(' tg_seed_initial_level differs (md5 %s, %s, definer %s, %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_res, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  if v_bad <> '' then
    raise exception 's100_post:%', v_bad using errcode = '55000', hint = 's100_post';
  end if;
end
$s100_post$;
