-- 0567_item_detail_write_rules.sql
--
-- Write rules follow the app's checks: item details. Four row level security
-- rules are dropped and eight created (on item_tags, uom_conversions,
-- lot_pick_events and item_price_observations), and one read-only helper
-- function is added. No row of any table changes, and no table, column,
-- trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for the permission the app asks before
-- it. The owner, and an owner-level Act-as seat, hold every permission by
-- role. Whoever holds a permission is read from has_permission's rules (the
-- member's own grant or deny, the role's grant or deny, then the role
-- default), through rls_orgs_with_permission, which the planner answers once
-- per statement. A role is not asked, except for unit conversions.
--
--   Tags on items (item_tags). The one rule for all commands is replaced:
--   item_tags_select  FOR SELECT TO authenticated
--     USING  staff rank in the item's organization (the item read under the
--            member's own rules), word for word as it was.
--   item_tags_insert  FOR INSERT TO authenticated
--     WITH CHECK  the tag and the item belong to one organization, and either
--            the member holds items:update there, or the item was created by
--            the member and the member holds items:create there (the copy
--            made by duplicate_inventory_item, which runs as the member and
--            copies the tags, is such an item).
--   item_tags_delete  FOR DELETE TO authenticated
--     USING  the member holds items:update in the item's organization.
--   No rule changes a tag row of an item in place: the table's rows are
--   written whole, so an update is refused.
--
--   Unit conversions (uom_conversions). The one rule for all commands is
--   replaced by an insert, an update and a delete rule. Each asks the manager
--   role AND items:update (both: the permission is not enough, and neither is
--   the role). The new row of an insert or an update also names an item of the
--   row's own organization (item_in_org). uom_conversions_select is unchanged.
--
--   Lot picks (lot_pick_events). The one rule for all commands is replaced by
--   an insert rule (lot_pick_events_insert): the member holds items:update,
--   the lot_serial module is on, the item is the organization's, the order (if
--   any) is the organization's, and the order line (if any) is a line of that
--   order of the organization (the new helper order_request_line_in_org).
--   Rows are not changed or removed by a member.
--
--   Price history (item_price_observations). The one rule for all commands is
--   replaced by an insert rule: items:update, the price_tracking module is on,
--   the item is the organization's. Rows are not changed or removed by a
--   member.
--
--   public.order_request_line_in_org(p_line, p_order, p_org): SECURITY
--   DEFINER, STABLE, search_path empty, EXECUTE for authenticated only. True
--   for no line; otherwise true when the caller is a member of p_org and the
--   line belongs to an order of p_org (and to p_order when one is named).
--
-- The select rules of uom_conversions, lot_pick_events and
-- item_price_observations (every accepted member) are unchanged. The
-- service role is not row-secured. Every privilege is as it was: this file
-- decides none, so the table privileges stay what 0402 left them (the
-- privilege clean-up of unused write privileges belongs to the S9 line of
-- work, and a command without a rule is refused by row security).
-- Each rule is restated whole in USING and in WITH CHECK, with every column of
-- its own table qualified, and dropped and created, never altered. Rows that
-- already exist are not touched; a row the new terms would not accept stays as
-- it is (a change to it is judged by the new terms).
--
-- Serial numbers (serial_registry) are not touched: 0558 holds their rules.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s11c_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the four tables; each table holds exactly the rules this
--      file replaces or keeps; none of the names this file creates exists;
--      the triggers and privileges of the four tables are as expected; the
--      read rules of inventory_items and tags (which the new rules read) are
--      as expected; and admin, manager and staff are exactly the roles that
--      hold items:update and items:create by default (the owner holds every
--      permission by role), so the change cannot leave a default role
--      without them. A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The helper function, then the rules, then their comments.
--   3. Post-check (55000, hint s11c_postcheck): the four tables hold exactly
--      the new rules, the helpers, triggers and privileges are unchanged,
--      the helper function is the pinned body with its grants, and the nine
--      comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.item_tags, public.uom_conversions, public.lot_pick_events and
-- public.item_price_observations and, through supautils (image 17.6.1.166),
-- ACCESS EXCLUSIVE on every existing table supautils.policy_grants lists for
-- this role (auth, storage and realtime tables, auth.users and auth.sessions
-- among them), as 0514 and later files measured. The new rules read
-- public.inventory_items and public.tags, and the helper function's body reads
-- public.order_requests and public.order_request_lines; the parser opens each
-- ACCESS SHARE until the commit, so the prelude takes those four locks too,
-- NOWAIT. The preflight deparses the rules inside a block that is always
-- undone, whose first statement takes ACCESS SHARE NOWAIT on the tables it
-- opens, so it ends holding no table lock. The prelude takes all the locks at
-- once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing, and no later statement takes a new table lock: the file never waits
-- while holding one, so it cannot deadlock. From the prelude to the commit
-- (ms), reads of the locked tables, sign-ins, token refreshes and storage and
-- realtime requests wait for the hold. lock_timeout 900ms bounds anything
-- unforeseen. scripts/db-concurrency/0567_migration_lock_footprint.sh measures
-- all of this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s11c_preflight or s11c_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0559). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s11c$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_exist    text := '';
  v_item     text;
  v_tags     text;
  v_trig     text;
  v_priv     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_tags_old  constant text := $q$item_tags_all|*|true|authenticated|(EXISTS ( SELECT 1
   FROM inventory_items it
  WHERE ((it.id = item_tags.item_id) AND ( SELECT has_org_role(it.organization_id, 'staff'::text) AS has_org_role))))|(EXISTS ( SELECT 1
   FROM inventory_items it
  WHERE ((it.id = item_tags.item_id) AND ( SELECT has_org_role(it.organization_id, 'staff'::text) AS has_org_role))))$q$;
  v_uom_old   constant text := $q$uom_conversions_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = uom_conversions.organization_id) AND (m.accepted_at IS NOT NULL))))|-
uom_conversions_write|*|true|authenticated|( SELECT has_org_role(uom_conversions.organization_id, 'manager'::text) AS has_org_role)|-$q$;
  v_lot_old   constant text := $q$lot_pick_events_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = lot_pick_events.organization_id) AND (m.accepted_at IS NOT NULL))))|-
lot_pick_events_write|*|true|public|has_org_role(organization_id, 'staff'::text)|-$q$;
  v_price_old constant text := $q$item_price_observations_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = item_price_observations.organization_id) AND (m.accepted_at IS NOT NULL))))|-
item_price_observations_write|*|true|public|has_org_role(organization_id, 'staff'::text)|-$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the four tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.item_price_observations=tttt authenticated.item_price_observations=tttt service_role.item_price_observations=tttt '
    'anon.item_tags=tttt authenticated.item_tags=tttt service_role.item_tags=tttt '
    'anon.lot_pick_events=tttt authenticated.lot_pick_events=tttt service_role.lot_pick_events=tttt '
    'anon.uom_conversions=tttt authenticated.uom_conversions=tttt service_role.uom_conversions=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',          '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',        'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',              '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',        'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.item_in_org(uuid,uuid)',           '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}'),
        ('public.order_request_in_org(uuid,uuid)',  '4d88c3f9eef0c34cece9d2d5bdd46b5f', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',   'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',       'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.gotcfg);
    end if;
  end loop;

  -- Row level security is on and not forced on the four tables, and on the two
  -- tables whose read rules the new rules go through.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.item_tags'), ('public.uom_conversions'), ('public.lot_pick_events'),
                   ('public.item_price_observations'), ('public.inventory_items'), ('public.tags')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the four tables, deparsed in a block that is always undone,
  -- with search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The same
  -- block reads the read rules of inventory_items and tags (md5 and count),
  -- lists any name this file creates that already exists, and reads the roles
  -- that hold items:update and items:create by default. Variables keep their
  -- values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.item_tags, public.uom_conversions, public.lot_pick_events,
                    public.item_price_observations, public.inventory_items, public.tags
      in access share mode nowait;
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.item_tags'), to_regclass('public.uom_conversions'),
                              to_regclass('public.lot_pick_events'), to_regclass('public.item_price_observations'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_item
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items') and pol.polname = 'inventory_items_select';
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_tags
      from pg_policy pol
     where pol.polrelid = to_regclass('public.tags') and pol.polname = 'tags_select';
    select coalesce(string_agg(c.relname::text || '.' || pol.polname, ', ' order by c.relname::text, pol.polname collate "C"), '')
      into v_exist
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where (pol.polrelid = to_regclass('public.item_tags')
            and pol.polname in ('item_tags_insert', 'item_tags_delete'))
        or (pol.polrelid = to_regclass('public.uom_conversions')
            and pol.polname in ('uom_conversions_insert', 'uom_conversions_update', 'uom_conversions_delete'))
        or (pol.polrelid = to_regclass('public.lot_pick_events') and pol.polname = 'lot_pick_events_insert')
        or (pol.polrelid = to_regclass('public.item_price_observations') and pol.polname = 'item_price_observations_insert');
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission in ('items:update', 'items:create')
             group by permission) d;
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('item_tags', v_tags_old), ('uom_conversions', v_uom_old),
                   ('lot_pick_events', v_lot_old), ('item_price_observations', v_price_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_item is distinct from '16d84c5e4bec6b08650c39118bbe9fbc/4' then
    v_bad := v_bad || format(' public.inventory_items(select_rule) drifted (found %s);', coalesce(v_item, 'none'));
  end if;
  if v_tags is distinct from 'ed94594a65ce2ba8c49805eb566b6ce4/2' then
    v_bad := v_bad || format(' public.tags(select_rule) drifted (found %s);', coalesce(v_tags, 'none'));
  end if;
  if v_exist <> '' then
    v_bad := v_bad || format(' new_rules exists (%s);', v_exist);
  end if;
  if to_regprocedure('public.order_request_line_in_org(uuid,uuid,uuid)') is not null then
    v_bad := v_bad || ' order_request_line_in_org exists;';
  end if;

  -- The lock-out guard: admin, manager and staff hold items:update and
  -- items:create by default, and the owner has no default row of its own (it
  -- holds every permission by role). The rules ask these permissions, so a
  -- different set would change who keeps them.
  if v_defaults is distinct from 'items:create=admin,manager,staff items:update=admin,manager,staff' then
    v_bad := v_bad || format(' role_default_permissions drifted (items:create and items:update defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The triggers of the four tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.item_tags', null),
        ('public.uom_conversions', 'uom_conversions_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.lot_pick_events', null),
        ('public.item_price_observations', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('item_tags'), ('uom_conversions'), ('lot_pick_events'), ('item_price_observations')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11c_preflight:%', v_bad using errcode = '55000', hint = 's11c_preflight';
  end if;
end
$pre_s11c$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s11c$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.module_enabled(uuid,text)',
    'public.item_in_org(uuid,uuid)',
    'public.order_request_in_org(uuid,uuid)',
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's11c_preflight:%', v_bad using errcode = '55000', hint = 's11c_preflight';
  end if;
end
$pre_s11c$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.inventory_items, public.tags, public.order_requests and
--     public.order_request_lines: ACCESS SHARE (the parser opens them for the
--     new rules and the helper function);
--   * the four tables: ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s11c$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items, public.tags, public.order_requests, public.order_request_lines
        in access share mode nowait;
      lock table only public.item_tags, public.uom_conversions, public.lot_pick_events, public.item_price_observations
        in access exclusive mode nowait;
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
end $lock_s11c$;

-- ═══ 2a. The helper function ════════════════════════════════════════════════
-- The order line named by a lot pick belongs to the order the row names, and
-- the order to the organization. order_request_lines has no organization
-- column (0044), so the answer goes through the line's order. A member of
-- the organization only: the answer is false for anyone else, whatever ids
-- are asked about.
create function public.order_request_line_in_org(p_line uuid, p_order uuid, p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_line is null or (
    public.is_org_member(p_org)
    and exists (
      select 1
        from public.order_request_lines l
        join public.order_requests o on o.id = l.order_request_id
       where l.id = p_line
         and o.organization_id = p_org
         and (p_order is null or l.order_request_id = p_order)
    )
  )
$$;

comment on function public.order_request_line_in_org(uuid, uuid, uuid) is
  'RLS helper (S11-C): true for no line; otherwise true when the caller is a member of p_org and the line belongs to an order of p_org (and to p_order when one is named). order_request_lines has no organization column, so the answer goes through the line''s order. EXECUTE for authenticated only.';

revoke all on function public.order_request_line_in_org(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.order_request_line_in_org(uuid, uuid, uuid) to authenticated;

-- ═══ 2b. item_tags ══════════════════════════════════════════════════════════
-- The select rule is the old rule's text, word for word. The insert rule's
-- second arm is the copy made by duplicate_inventory_item (it runs as the
-- member and copies the tags of the original): the member created the item
-- and holds items:create.
drop policy if exists item_tags_all on public.item_tags;

create policy item_tags_select on public.item_tags
  for select to authenticated
  using (
    exists (
      select 1 from public.inventory_items it
      where it.id = item_tags.item_id
        and ( select public.has_org_role(it.organization_id, 'staff') )
    )
  );

create policy item_tags_insert on public.item_tags
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.inventory_items it
      join public.tags t on t.id = item_tags.tag_id
      where it.id = item_tags.item_id
        and t.organization_id = it.organization_id
        and (
          it.organization_id in (select public.rls_orgs_with_permission('items:update'))
          or (
            it.created_by = (select auth.uid())
            and it.organization_id in (select public.rls_orgs_with_permission('items:create'))
          )
        )
    )
  );

create policy item_tags_delete on public.item_tags
  for delete to authenticated
  using (
    exists (
      select 1 from public.inventory_items it
      where it.id = item_tags.item_id
        and it.organization_id in (select public.rls_orgs_with_permission('items:update'))
    )
  );

-- ═══ 2c. uom_conversions ════════════════════════════════════════════════════
-- The manager role AND items:update. uom_conversions_select is unchanged.
drop policy if exists uom_conversions_write on public.uom_conversions;

create policy uom_conversions_insert on public.uom_conversions
  for insert to authenticated
  with check (
    ( select public.has_org_role(uom_conversions.organization_id, 'manager') )
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and ( select public.item_in_org(uom_conversions.item_id, uom_conversions.organization_id) )
  );

create policy uom_conversions_update on public.uom_conversions
  for update to authenticated
  using (
    ( select public.has_org_role(uom_conversions.organization_id, 'manager') )
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update'))
  )
  with check (
    ( select public.has_org_role(uom_conversions.organization_id, 'manager') )
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and ( select public.item_in_org(uom_conversions.item_id, uom_conversions.organization_id) )
  );

create policy uom_conversions_delete on public.uom_conversions
  for delete to authenticated
  using (
    ( select public.has_org_role(uom_conversions.organization_id, 'manager') )
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update'))
  );

-- ═══ 2d. lot_pick_events ════════════════════════════════════════════════════
-- Insert only. lot_pick_events_select is unchanged.
drop policy if exists lot_pick_events_write on public.lot_pick_events;

create policy lot_pick_events_insert on public.lot_pick_events
  for insert to authenticated
  with check (
    lot_pick_events.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and lot_pick_events.organization_id in (select public.rls_orgs_with_module('lot_serial'))
    and ( select public.item_in_org(lot_pick_events.item_id, lot_pick_events.organization_id) )
    and ( select public.order_request_in_org(lot_pick_events.order_request_id, lot_pick_events.organization_id) )
    and ( select public.order_request_line_in_org(lot_pick_events.order_request_line_id, lot_pick_events.order_request_id, lot_pick_events.organization_id) )
  );

-- ═══ 2e. item_price_observations ════════════════════════════════════════════
-- Insert only. item_price_observations_select is unchanged.
drop policy if exists item_price_observations_write on public.item_price_observations;

create policy item_price_observations_insert on public.item_price_observations
  for insert to authenticated
  with check (
    item_price_observations.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and item_price_observations.organization_id in (select public.rls_orgs_with_module('price_tracking'))
    and ( select public.item_in_org(item_price_observations.item_id, item_price_observations.organization_id) )
  );

-- ═══ 2f. Comments ═══════════════════════════════════════════════════════════
comment on policy item_tags_select on public.item_tags is
  'S11-C: a staff member of the item''s organization reads the tags of an item they can open (unchanged text of the former rule for all commands).';
comment on policy item_tags_insert on public.item_tags is
  'S11-C: a member who holds items:update adds a tag of the item''s organization to an item; or, for an item the member created, a member who holds items:create (the copy duplicate_inventory_item makes).';
comment on policy item_tags_delete on public.item_tags is
  'S11-C: a member who holds items:update removes a tag from an item of their organization.';
comment on policy uom_conversions_insert on public.uom_conversions is
  'S11-C: a manager who also holds items:update adds a unit conversion for an item of their organization.';
comment on policy uom_conversions_update on public.uom_conversions is
  'S11-C: a manager who also holds items:update changes a unit conversion; the changed row names an item of the organization.';
comment on policy uom_conversions_delete on public.uom_conversions is
  'S11-C: a manager who also holds items:update removes a unit conversion of their organization.';
comment on policy lot_pick_events_insert on public.lot_pick_events is
  'S11-C: a member who holds items:update records a lot pick while the lot_serial module is on; the item, the order and the order line named are the organization''s.';
comment on policy item_price_observations_insert on public.item_price_observations is
  'S11-C: a member who holds items:update records a price observation while the price_tracking module is on; the item named is the organization''s.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s11c$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_item     text;
  v_tags     text;
  v_priv     text;
  v_trig     text;
  r          record;
  v_tags_new  constant text := $q$item_tags_delete|d|true|authenticated|(EXISTS ( SELECT 1
   FROM inventory_items it
  WHERE ((it.id = item_tags.item_id) AND (it.organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)))))|-
item_tags_insert|a|true|authenticated|-|(EXISTS ( SELECT 1
   FROM (inventory_items it
     JOIN tags t ON ((t.id = item_tags.tag_id)))
  WHERE ((it.id = item_tags.item_id) AND (t.organization_id = it.organization_id) AND ((it.organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)) OR ((it.created_by = ( SELECT auth.uid() AS uid)) AND (it.organization_id IN ( SELECT rls_orgs_with_permission('items:create'::text) AS rls_orgs_with_permission)))))))
item_tags_select|r|true|authenticated|(EXISTS ( SELECT 1
   FROM inventory_items it
  WHERE ((it.id = item_tags.item_id) AND ( SELECT has_org_role(it.organization_id, 'staff'::text) AS has_org_role))))|-$q$;
  v_uom_new   constant text := $q$uom_conversions_delete|d|true|authenticated|(( SELECT has_org_role(uom_conversions.organization_id, 'manager'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)))|-
uom_conversions_insert|a|true|authenticated|-|(( SELECT has_org_role(uom_conversions.organization_id, 'manager'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)) AND ( SELECT item_in_org(uom_conversions.item_id, uom_conversions.organization_id) AS item_in_org))
uom_conversions_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = uom_conversions.organization_id) AND (m.accepted_at IS NOT NULL))))|-
uom_conversions_update|w|true|authenticated|(( SELECT has_org_role(uom_conversions.organization_id, 'manager'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)))|(( SELECT has_org_role(uom_conversions.organization_id, 'manager'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)) AND ( SELECT item_in_org(uom_conversions.item_id, uom_conversions.organization_id) AS item_in_org))$q$;
  v_lot_new   constant text := $q$lot_pick_events_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('lot_serial'::text) AS rls_orgs_with_module)) AND ( SELECT item_in_org(lot_pick_events.item_id, lot_pick_events.organization_id) AS item_in_org) AND ( SELECT order_request_in_org(lot_pick_events.order_request_id, lot_pick_events.organization_id) AS order_request_in_org) AND ( SELECT order_request_line_in_org(lot_pick_events.order_request_line_id, lot_pick_events.order_request_id, lot_pick_events.organization_id) AS order_request_line_in_org))
lot_pick_events_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = lot_pick_events.organization_id) AND (m.accepted_at IS NOT NULL))))|-$q$;
  v_price_new constant text := $q$item_price_observations_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('items:update'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('price_tracking'::text) AS rls_orgs_with_module)) AND ( SELECT item_in_org(item_price_observations.item_id, item_price_observations.organization_id) AS item_in_org))
item_price_observations_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = item_price_observations.organization_id) AND (m.accepted_at IS NOT NULL))))|-$q$;
  v_priv_want constant text :=
    'anon.item_price_observations=tttt authenticated.item_price_observations=tttt service_role.item_price_observations=tttt '
    'anon.item_tags=tttt authenticated.item_tags=tttt service_role.item_tags=tttt '
    'anon.lot_pick_events=tttt authenticated.lot_pick_events=tttt service_role.lot_pick_events=tttt '
    'anon.uom_conversions=tttt authenticated.uom_conversions=tttt service_role.uom_conversions=tttt';
begin
  -- The rules: the new text only.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.item_tags'), to_regclass('public.uom_conversions'),
                              to_regclass('public.lot_pick_events'), to_regclass('public.item_price_observations'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_item
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items') and pol.polname = 'inventory_items_select';
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_tags
      from pg_policy pol
     where pol.polrelid = to_regclass('public.tags') and pol.polname = 'tags_select';
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('item_tags', v_tags_new), ('uom_conversions', v_uom_new),
                   ('lot_pick_events', v_lot_new), ('item_price_observations', v_price_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_item is distinct from '16d84c5e4bec6b08650c39118bbe9fbc/4' then
    v_bad := v_bad || format(' public.inventory_items(select_rule) drifted (found %s);', coalesce(v_item, 'none'));
  end if;
  if v_tags is distinct from 'ed94594a65ce2ba8c49805eb566b6ce4/2' then
    v_bad := v_bad || format(' public.tags(select_rule) drifted (found %s);', coalesce(v_tags, 'none'));
  end if;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.item_tags'), to_regclass('public.uom_conversions'),
                              to_regclass('public.lot_pick_events'), to_regclass('public.item_price_observations'))
         and obj_description(pol.oid, 'pg_policy') like 'S11-C:%') <> 8 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',          '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',        'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',              '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',        'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.item_in_org(uuid,uuid)',           '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}'),
        ('public.order_request_in_org(uuid,uuid)',  '4d88c3f9eef0c34cece9d2d5bdd46b5f', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',   'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',       'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.order_request_line_in_org(uuid,uuid,uuid)', 'c41515785e8dcf5c28badeae902d97ad', '{"search_path=\"\""}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- The new function: stable, callable by authenticated only (the access list
  -- is exactly the owner and authenticated), with its comment.
  if to_regprocedure('public.order_request_line_in_org(uuid,uuid,uuid)') is null
     or (select p.proacl::text from pg_proc p where p.oid = to_regprocedure('public.order_request_line_in_org(uuid,uuid,uuid)'))
          is distinct from '{postgres=X/postgres,authenticated=X/postgres}'
     or (select p.provolatile from pg_proc p where p.oid = to_regprocedure('public.order_request_line_in_org(uuid,uuid,uuid)')) <> 's'
     or coalesce(obj_description(to_regprocedure('public.order_request_line_in_org(uuid,uuid,uuid)')::oid, 'pg_proc'), '') not like 'RLS helper (S11-C):%' then
    v_bad := v_bad || ' order_request_line_in_org drifted (grants, volatility or comment);';
  end if;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.item_tags'), ('public.uom_conversions'), ('public.lot_pick_events'),
                   ('public.item_price_observations'), ('public.inventory_items'), ('public.tags')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, as before.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.item_tags', null),
        ('public.uom_conversions', 'uom_conversions_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.lot_pick_events', null),
        ('public.item_price_observations', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges, as before.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('item_tags'), ('uom_conversions'), ('lot_pick_events'), ('item_price_observations')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11c_postcheck:%', v_bad using errcode = '55000', hint = 's11c_postcheck';
  end if;
end
$post_s11c$;

reset lock_timeout;
