-- Staff who hold the hand-out permission can hand out kits (docket B160,
-- step 2).
--
-- ── WHAT A PERSON SAW ──────────────────────────────────────────────────────
-- Staff hold bundles:distribute by default, and the app checked only that
-- permission. The database refused every hand-out below manager all the same,
-- in two places of ledger.distribute_bundle: its locking read of the kit
-- (SELECT ... FOR UPDATE, which Postgres filters with the bundles update
-- rule: managers and above) answered "bundle_not_found", and behind it stood
-- a manager role floor. A staff member who handed out a kit read a failure,
-- and one who completed a schedule event with a kit left the event completed
-- with no hand-out. Since 2026-11-18 the app refuses a non-manager up front
-- with a sentence (step 1). This is step 2, the owner's decision of
-- 2026-11-16: staff who hold bundles:distribute may hand out kits.
--
-- ── WHO MAY HAND OUT A KIT AFTER THIS ──────────────────────────────────────
--   * A manager, admin or owner: exactly as before. Every statement they ran
--     before they run now, unchanged.
--   * A staff member, when ALL of these hold: an accepted, enabled member of
--     the kit's organization with the staff role; holds
--     bundles:distribute there (the default for staff; an override that
--     revokes it is honoured); is assigned to the warehouse the kit is handed
--     out from. Nothing else is opened: a viewer is refused even with the
--     permission granted by an override, and so is a staff member without the
--     permission who reaches the body through the Schedule's completion arm
--     of the public wrapper (schedule:manage and a completed event naming the
--     kit). That arm keeps working for managers, as before.
--   * The public wrapper public.distribute_bundle and its permission gate
--     (0415) are not changed. No table rule is changed.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: ledger.distribute_bundle is the body this file was built
--      from (0466), the wrapper and the helpers the new lines call are the
--      ones it was written against, and none of the four new functions
--      exists (so a second run is refused).
--   1. Four new functions in the ledger schema (not served by the API), each
--      SECURITY DEFINER with search_path public, each answering only inside a
--      ledger call and only for a caller who is staff or above and holds
--      bundles:distribute in the organization (the kit row only for the staff
--      role itself), EXECUTE to authenticated only:
--        ledger.kit_for_staff_hand_out(bundle)      the kit row, locked
--        ledger.kit_hand_out_key(org, key)          the retry key, locked
--        ledger.kit_hand_out_key_begin(org, key, h) the retry key started
--        ledger.kit_hand_out_key_done(org, key, d)  the retry key completed
--      They exist because the two tables' rules stay as they are: the bundles
--      update rule and the retry-key rules (0506) admit managers and above
--      only, and a locking read or a write below manager must not depend on
--      loosening them.
--   2. ledger.distribute_bundle restated from its live text with 33 added
--      lines, each ending in '-- 0525'. Removing them gives the 0466 body
--      byte for byte. SECURITY INVOKER, search_path public, owner, grants,
--      name, arguments, defaults and return type are unchanged. The lines:
--        * when the body's locking read of the kit finds nothing, ask
--          ledger.kit_for_staff_hand_out; if it answers, the caller is on the
--          staff path (v_staff) and skips the manager floor. A manager never
--          takes that path: the helper does not answer one;
--        * on the staff path, refuse a warehouse the caller is not assigned
--          to (P0002 warehouse_not_found, the answer the body already gives
--          for a warehouse the caller cannot read). Today the warehouse read
--          rule stops the same people one statement earlier (staff read
--          exactly the warehouses they are assigned to); the line states the
--          write requirement itself, so it does not rest on that rule;
--        * on the staff path, the three retry-key statements go through the
--          helpers; the checks around them (the request hash, the 0464 match
--          against the distribution, the 0466 refusal of a carried key) are
--          the body's own and run for everyone;
--        * on the staff path, after the component loop: refuse (P0001
--          component_not_visible) when the loop met fewer required components
--          than the kit has. The loop locks each component row under the
--          caller's item write rule; for a manager that rule passes every
--          item, for staff it passes only items of an assigned warehouse (or
--          of none). A required component staff could read but not write
--          would be passed over silently, and the kit would go out without it
--          and without a shortage on record. Today staff can write every
--          item they can read, so no kit meets this; the pgTAP file plants
--          the case (C1) and shows the kit going out short without the line
--          (C2).
--   3. Post-check: the new body and its unchanged shape, and the four
--      helpers' bodies, security mode, search_path, owner and EXECUTE list.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed. No table, column, rule, trigger, view
-- or sequence is created, dropped or changed.
--
-- ── STOCK ──────────────────────────────────────────────────────────────────
-- The draw itself is the body's, untouched: the same rows locked in the same
-- order, the same movements with the caller as user_id, the same holdings
-- writes. One hand-out per event still rests on
-- bundle_distributions_event_uniq, and one per retry key on the key row.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE FUNCTION, CREATE OR REPLACE FUNCTION, REVOKE, GRANT and COMMENT on a
-- function write the catalogs only, and the two checks read only the
-- catalogs. The file keeps no lock on any table outside the catalogs, so it
-- has no lock prelude. One thing touches a table for a moment: the restated
-- body declares row variables of bundles and idempotency_keys (as it always
-- has), and Postgres opens each table (ACCESS SHARE, released at once) when
-- it compiles the body. That read waits for nothing a hand-out, an assembly
-- or a kit edit holds; only ACCESS EXCLUSIVE on one of the two tables
-- (another migration) makes it wait, and lock_timeout 900ms then ends the
-- file with 55P03 and nothing applied: run it again. A hand-out in flight
-- finishes with the body it started with; the next one runs the new body.
-- scripts/db-concurrency/0525_migration_lock_footprint.sh proves all of this
-- on a local stack.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b160_preflight (drift or a second run: nothing
-- applied), 55000 hint b160_postcheck (nothing applied) or 55P03 (busy:
-- nothing applied). The body raises
-- nothing it did not raise before; the staff path adds P0002
-- warehouse_not_found and P0001 component_not_visible, both codes it already
-- used, and the key helpers 42501 forbidden. Never 40001 or 40P01.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database first. The web and the phone still refuse a non-manager up front
-- (roleCanHandOutKits), so nothing a person sees changes with this file. The
-- app change that lets staff through follows in its own release, only after
-- this is live: the other order would bring the old failure back.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates the 0466 body (this file's body without
-- its '-- 0525' lines), restores its comment and drops the four helpers. The
-- migration stays recorded as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b160$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_vol, v.closed, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner,
           (select string_agg(x.who, ',' order by x.who collate "C")
              from (select distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as who
                      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) x) as got_roles
      from (values
        -- The body restated below.
        ('ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)', '52aa32489d62af5c89355b67f6493ea3', false, 'v', true),
        -- Its wrapper: the permission gate every API call passes first, and the ledger flag the helpers ask for.
        ('public.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)', '4b731f8a78341906009971d042f5ed56', false, 'v', true),
        -- What the added lines and the helpers call.
        ('public.has_org_role(uuid,text)',                                     '10422b29a6e15acd003d4f11ed28e90c', true,  's', false),
        ('public.has_permission(uuid,text)',                                   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  's', false),
        ('public.user_can_access_warehouse(uuid,uuid,text)',                   '6b0d95acda0562cdf5d87ab8c1afad44', true,  's', false),
        ('ledger.active()',                                                    '1362f3b69d9abf80bdde0d582995a4b5', false, 'v', false)
      ) v(sig, want_src, want_secdef, want_vol, closed)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_vol <> r.want_vol
          or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, %s, owner %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner);
    -- The signed-in caller runs every one of them; the hand-out's wrapper and
    -- body are run by nobody but authenticated and service_role.
    elsif coalesce(r.got_roles, '') !~ '(^|,)(authenticated|PUBLIC)(,|$)'
          or (r.closed and r.got_roles is distinct from 'authenticated,postgres,service_role') then
      v_bad := v_bad || format(' %s may be run by %s, not by the expected roles;', r.sig, coalesce(r.got_roles, 'nobody'));
    end if;
  end loop;

  -- None of the new functions exists yet, under any argument list. This is
  -- also what refuses a second run.
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
     where p.pronamespace = 'ledger'::regnamespace
       and p.proname in ('kit_for_staff_hand_out', 'kit_hand_out_key', 'kit_hand_out_key_begin', 'kit_hand_out_key_done')
  loop
    v_bad := v_bad || format(' %s already exists;', r.sig);
  end loop;

  -- The body runs as the signed-in caller and calls into the ledger schema.
  if not has_schema_privilege('authenticated', 'ledger', 'usage')
     or has_schema_privilege('anon', 'ledger', 'usage') then
    v_bad := v_bad || ' the ledger schema is not reachable by authenticated alone;';
  end if;

  if v_bad <> '' then
    raise exception 'b160_preflight:%', v_bad using errcode = '55000', hint = 'b160_preflight';
  end if;
end
$pre_b160$;

-- ═══ 1. The four helpers ═══════════════════════════════════════════════════

-- 1a. The kit row, locked, for a caller below manager. The body's own locking
-- read is filtered by the bundles update rule (managers and above), so for
-- staff it finds nothing. This reads the same row as the table's owner. It
-- answers only inside a ledger call (the public wrapper raised the flag,
-- after its own permission gate) and only for a caller whose role in the
-- kit's organization is staff (not a viewer, and not a manager or above, who
-- is served by the body's own read and by nothing else) and who holds
-- bundles:distribute there. The row lock
-- lasts to the end of the transaction, as the body's own does. plpgsql like
-- the other three, so creating it reads no table (an SQL-language body is
-- checked against its tables when it is created, and would lock bundles).
create function ledger.kit_for_staff_hand_out(p_bundle_id uuid)
returns setof public.bundles
language plpgsql
volatile
security definer
set search_path = public
as $kit0525$
begin
  if not ledger.active() then
    return;
  end if;
  return query
    select b.*
      from public.bundles b
     where b.id = p_bundle_id
       and public.has_org_role(b.organization_id, 'staff')
       and not public.has_org_role(b.organization_id, 'manager')
       and public.has_permission(b.organization_id, 'bundles:distribute')
       for update of b;
end;
$kit0525$;

-- 1b. The retry key of a hand-out, read and locked, for a caller below
-- manager (the body's own statement, read as the table's owner).
create function ledger.kit_hand_out_key(p_org uuid, p_key text)
returns setof public.idempotency_keys
language plpgsql
volatile
security definer
set search_path = public
as $key0525$
begin
  if not ledger.active()
     or not (public.has_org_role(p_org, 'staff') and public.has_permission(p_org, 'bundles:distribute')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select k.*
      from public.idempotency_keys k
     where k.organization_id = p_org
       and k.scope = 'bundle_distribution'
       and k.key = p_key
       for update;
end;
$key0525$;

-- 1c. The retry key written as started (the body's own insert).
create function ledger.kit_hand_out_key_begin(p_org uuid, p_key text, p_request_hash text)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $beg0525$
begin
  if not ledger.active()
     or not (public.has_org_role(p_org, 'staff') and public.has_permission(p_org, 'bundles:distribute')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.idempotency_keys
    (organization_id, scope, key, request_hash, status, resource_type)
  values
    (p_org, 'bundle_distribution', p_key, p_request_hash, 'in_progress', 'bundle_distribution');
end;
$beg0525$;

-- 1d. The retry key marked done (the body's own update), and only a key still
-- in progress, pointed at the hand-out this caller has just written with it.
create function ledger.kit_hand_out_key_done(p_org uuid, p_key text, p_distribution_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $done0525$
begin
  if not ledger.active()
     or not (public.has_org_role(p_org, 'staff') and public.has_permission(p_org, 'bundles:distribute')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.idempotency_keys k
     set status = 'completed', resource_id = p_distribution_id, updated_at = now()
   where k.organization_id = p_org
     and k.scope = 'bundle_distribution'
     and k.key = p_key
     and k.status = 'in_progress'
     and exists (select 1 from public.bundle_distributions d
                  where d.id = p_distribution_id
                    and d.organization_id = p_org
                    and d.idempotency_key = p_key
                    and d.distributed_by = auth.uid());
end;
$done0525$;

-- Grants: stated, not inherited. Only the hand-out body calls these, and it
-- runs as the signed-in caller, so authenticated needs EXECUTE; nobody else
-- gets it (service_role's own calls pass the table rules and never reach
-- them). The ledger schema is not served by the API.
revoke all on function ledger.kit_for_staff_hand_out(uuid) from public, anon, authenticated, service_role;
revoke all on function ledger.kit_hand_out_key(uuid, text) from public, anon, authenticated, service_role;
revoke all on function ledger.kit_hand_out_key_begin(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function ledger.kit_hand_out_key_done(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function ledger.kit_for_staff_hand_out(uuid) to authenticated;
grant execute on function ledger.kit_hand_out_key(uuid, text) to authenticated;
grant execute on function ledger.kit_hand_out_key_begin(uuid, text, text) to authenticated;
grant execute on function ledger.kit_hand_out_key_done(uuid, text, uuid) to authenticated;

comment on function ledger.kit_for_staff_hand_out(uuid) is
  'The kit row, locked FOR UPDATE, for ledger.distribute_bundle when its own locking read finds nothing (0525): the bundles update rule admits managers and above only. Answers only inside a ledger call and only for a caller whose role in the kit''s organization is staff and who holds bundles:distribute there; otherwise no row (a manager or above is served by the body''s own read alone). SECURITY DEFINER, search_path public, EXECUTE to authenticated only.';
comment on function ledger.kit_hand_out_key(uuid, text) is
  'A hand-out''s retry-key row (scope bundle_distribution), locked FOR UPDATE, for ledger.distribute_bundle when the caller is below manager (0525: the table''s rules admit managers and above only, 0506). Inside a ledger call, for staff or above holding bundles:distribute in that organization; otherwise 42501 forbidden. SECURITY DEFINER, search_path public, EXECUTE to authenticated only.';
comment on function ledger.kit_hand_out_key_begin(uuid, text, text) is
  'Writes a hand-out''s retry key as started (scope bundle_distribution) for ledger.distribute_bundle when the caller is below manager (0525). Inside a ledger call, for staff or above holding bundles:distribute in that organization; otherwise 42501 forbidden. SECURITY DEFINER, search_path public, EXECUTE to authenticated only.';
comment on function ledger.kit_hand_out_key_done(uuid, text, uuid) is
  'Marks a hand-out''s retry key completed for ledger.distribute_bundle when the caller is below manager (0525): only a key still in progress, and only for a distribution of that organization this caller wrote with that key. Inside a ledger call, for staff or above holding bundles:distribute in that organization; otherwise 42501 forbidden. SECURITY DEFINER, search_path public, EXECUTE to authenticated only.';

-- ═══ 2. ledger.distribute_bundle ═══════════════════════════════════════════
-- Restated from its live text (0466's body); md5(prosrc)
-- 52aa32489d62af5c89355b67f6493ea3 -> d4886f04884f1c51e5979987bc381226. The 33 lines
-- ending in '-- 0525' are the only change.
CREATE OR REPLACE FUNCTION ledger.distribute_bundle(p_bundle_id uuid, p_quantity numeric, p_warehouse_id uuid, p_allow_shortage boolean, p_schedule_event_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_bundle    public.bundles%rowtype;
  v_org       uuid;
  v_distribution_id uuid;
  v_phantom_qty numeric(14,4) := 0;
  v_phantom_wh uuid;
  v_phantom_deleted timestamptz;
  v_use_phantom numeric(14,4) := 0;
  v_use_virtual numeric(14,4);
  v_shortage  boolean := false;
  v_user      uuid := auth.uid();
  v_component record;
  v_needed    numeric(14,4);
  v_have      numeric(14,4);
  v_draw      numeric(14,4);
  v_short     numeric(14,4);
  v_prev      numeric(14,4);
  v_new       numeric(14,4);
  v_existing  public.idempotency_keys%rowtype;
  v_request_hash text;
  v_prov      public.stock_draw;  -- 0373
  v_required  integer := 0;  -- 0404
  v_idem_prev text := current_setting('stockpilot.idempotency_write', true); -- 0464
  v_staff     boolean := false;  -- 0525
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'quantity_must_be_positive' using errcode = '22023';
  end if;

  select * into v_bundle
  from public.bundles where id = p_bundle_id for update;
  -- 0525: the locking read above answers managers only (the bundles update rule). Staff who hold bundles:distribute get the kit, locked, from the helper.
  if not found then  -- 0525
    select * into v_bundle from ledger.kit_for_staff_hand_out(p_bundle_id);  -- 0525
    v_staff := found;  -- 0525
  end if;  -- 0525
  if not found then raise exception 'bundle_not_found' using errcode = 'P0002'; end if;
  if not v_bundle.is_active or v_bundle.archived_at is not null then
    raise exception 'bundle_not_active' using errcode = 'P0001';
  end if;
  v_org := v_bundle.organization_id;

  -- C9: tightened from 'staff' to 'manager' to match service gate
  -- `bundles:distribute`. The service layer's assertWarehouseAccess
  -- adds warehouse-scope; this assert is the org-role floor.
  -- 0525: the helper answered, so the caller is staff or above and holds bundles:distribute; anyone else meets the manager floor as before.
  if v_staff then  -- 0525
    null;  -- 0525
  else  -- 0525
  if not public.has_org_role(v_org, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  end if;  -- 0525

  -- Verify warehouse belongs to org
  if not exists (
    select 1 from public.warehouses
    where id = p_warehouse_id and organization_id = v_org
  ) then
    raise exception 'warehouse_not_found' using errcode = 'P0002';
  end if;
  -- 0525: below manager, only from a warehouse the caller is assigned to.
  if v_staff and not public.user_can_access_warehouse(v_user, p_warehouse_id, 'write') then  -- 0525
    raise exception 'warehouse_not_found' using errcode = 'P0002';  -- 0525
  end if;  -- 0525
  -- 0404: the event named, if any, belongs to the kit's own organization.
  if p_schedule_event_id is not null  -- 0404
     and not exists (select 1 from public.schedule_events e  -- 0404
                      where e.id = p_schedule_event_id and e.organization_id = v_org) then  -- 0404
    raise exception 'schedule_event_not_found' using errcode = 'P0002';  -- 0404
  end if;  -- 0404

  -- *** 0347 idempotency — see header. Runs after the role/warehouse checks so
  -- a refused caller cannot probe keys, and before any stock write so the
  -- replay short-circuits with nothing touched. ***
  if p_idempotency_key is not null then
    v_request_hash := md5(
      p_bundle_id::text || '|' || p_quantity::text || '|' || p_warehouse_id::text
      || '|' || coalesce(p_allow_shortage, false)::text
      || '|' || coalesce(p_schedule_event_id::text, '')
    );
    -- 0525: retry-key rows are read and written by managers only (0506); below manager the three key statements go through the helpers.
    if v_staff then  -- 0525
      select * into v_existing from ledger.kit_hand_out_key(v_org, p_idempotency_key);  -- 0525
    else  -- 0525
    select * into v_existing
      from public.idempotency_keys
     where organization_id = v_org
       and scope = 'bundle_distribution'
       and key = p_idempotency_key
       for update;
    end if;  -- 0525
    if found then
      if v_existing.request_hash = v_request_hash
         and v_existing.status = 'completed'
         -- 0464: and only for the distribution it was written with.
         and exists (select 1 from public.bundle_distributions d -- 0464
                      where d.id = v_existing.resource_id -- 0464
                        and d.organization_id = v_org -- 0464
                        and d.bundle_id = p_bundle_id -- 0464
                        and d.warehouse_id = p_warehouse_id -- 0464
                        and d.quantity = round(p_quantity, 4) -- 0464
                        and d.distributed_by = v_user -- 0464
                        and (d.idempotency_key = p_idempotency_key -- 0464
                             or (d.idempotency_key is null and d.distributed_at = v_existing.created_at))) -- 0464
         and v_existing.resource_id is not null then
        return v_existing.resource_id;
      end if;
      raise exception 'idempotency_conflict' using errcode = '55000';
    end if;
    -- 0466: a key with no key row is new only when no distribution of this kit carries it.
    if exists (select 1 from public.bundle_distributions d -- 0466
                where d.bundle_id = p_bundle_id -- 0466
                  and d.organization_id = v_org -- 0466
                  and d.idempotency_key = p_idempotency_key) then -- 0466
      raise exception 'idempotency_conflict' using errcode = '55000'; -- 0466
    end if; -- 0466
    if v_staff then  -- 0525
      perform ledger.kit_hand_out_key_begin(v_org, p_idempotency_key, v_request_hash);  -- 0525
    else  -- 0525
    perform set_config('stockpilot.idempotency_write', pg_current_xact_id()::text, true); -- 0464
    insert into public.idempotency_keys
      (organization_id, scope, key, request_hash, status, resource_type)
    values
      (v_org, 'bundle_distribution', p_idempotency_key, v_request_hash, 'in_progress', 'bundle_distribution');
    perform set_config('stockpilot.idempotency_write', coalesce(v_idem_prev, ''), true); -- 0464
    end if;  -- 0525
  end if;

  -- Phantom allocation
  if v_bundle.phantom_item_id is not null then
    select quantity_on_hand, warehouse_id, deleted_at
      into v_phantom_qty, v_phantom_wh, v_phantom_deleted
    from public.inventory_items
    where id = v_bundle.phantom_item_id for update;
    -- 0404: the kit's item is this kit's own: a kit item of its organization no other bundle names.
    if not public.item_in_org(v_bundle.phantom_item_id, v_org)  -- 0404
       or exists (select 1 from public.inventory_items i  -- 0404
                   where i.id = v_bundle.phantom_item_id and not i.is_bundle)  -- 0404
       or exists (select 1 from public.bundles x  -- 0404
                   where x.organization_id = v_org and x.phantom_item_id = v_bundle.phantom_item_id and x.id <> p_bundle_id) then  -- 0404
      raise exception 'phantom_not_kit_item' using errcode = 'P0001';  -- 0404
    end if;  -- 0404
    v_phantom_qty := greatest(0, coalesce(v_phantom_qty, 0));
    -- 0365: pre-assembled kits in another warehouse (or on a deleted kit item)
    -- are not here. They are left alone and this distribution is built from
    -- this warehouse's components (assemble_bundle already refuses to build
    -- into another warehouse).
    if v_phantom_deleted is not null
       or (v_phantom_wh is not null and v_phantom_wh <> p_warehouse_id) then
      v_phantom_qty := 0;
    end if;
  end if;

  v_use_phantom := least(p_quantity, v_phantom_qty);
  v_use_virtual := p_quantity - v_use_phantom;

  -- Drain phantom
  if v_use_phantom > 0 then
    v_prev := v_phantom_qty;
    v_new  := v_prev - v_use_phantom;
    update public.inventory_items
      set quantity_on_hand = v_new, updated_at = now(), updated_by = v_user
      where id = v_bundle.phantom_item_id;
    -- Maintain levels: pre-assembled stock sat in Staging; drain it there first.
    v_prov := ledger.apply_level_delta_for(v_bundle.phantom_item_id, v_new - v_prev, 'staging_first', true, v_user);  -- 0373

    insert into public.stock_movements (
      draw,  -- 0373
      organization_id, item_id, movement_type, quantity_change,
      previous_quantity, new_quantity, reason, reference_type,
      reference_id, user_id, notes
    ) values (
      v_prov,  -- 0373
      v_org, v_bundle.phantom_item_id, 'bundle_distribution', -v_use_phantom,
      v_prev, v_new, 'bundle_distribution', 'bundle',
      p_bundle_id, v_user, p_notes
    );
  end if;

  -- Component allocation for the virtual portion
  if v_use_virtual > 0 then
    -- 0365: every required component must be one the caller can see. The loop
    -- below reads components under the caller's RLS (these bodies are INVOKER);
    -- one it could not see (an item with no warehouse, or outside a category
    -- grant) was skipped silently and the kit went out without it.
    if exists (select 1 from public.bundle_components bc
                where bc.bundle_id = p_bundle_id and not bc.is_optional
                  and not exists (select 1 from public.inventory_items ii where ii.id = bc.item_id)) then
      raise exception 'component_not_visible' using errcode = 'P0001';
    end if;
    for v_component in
      select bc.item_id, bc.quantity, bc.is_optional, ii.quantity_on_hand,
             ii.warehouse_id as item_wh, ii.deleted_at
      from public.bundle_components bc
      join public.inventory_items ii on ii.id = bc.item_id
      where bc.bundle_id = p_bundle_id
      order by bc.item_id
      for update of ii
    loop
      -- 0404: every component is an item of the kit's own organization.
      if not public.item_in_org(v_component.item_id, v_org) then  -- 0404
        raise exception 'component_not_in_org' using errcode = '42501';  -- 0404
      end if;  -- 0404
      -- 0404: and never the kit's own item.
      if v_component.item_id = v_bundle.phantom_item_id then  -- 0404
        raise exception 'component_is_kit_item' using errcode = 'P0001';  -- 0404
      end if;  -- 0404
      if not v_component.is_optional then  -- 0404
        v_required := v_required + 1;  -- 0404
      end if;  -- 0404
      v_needed := v_component.quantity * v_use_virtual;
      -- 0365: only this warehouse's stock (or a component with no warehouse)
      -- is drawn, and never a deleted item. 0101 dropped 0070's scope, so a
      -- distribution drained the component from whichever building held it
      -- while the preview reported a shortage.
      v_have   := case when v_component.deleted_at is null
                        and coalesce(v_component.item_wh, p_warehouse_id) = p_warehouse_id
                       then greatest(0, v_component.quantity_on_hand) else 0 end;
      v_draw   := least(v_needed, v_have);
      v_short  := v_needed - v_draw;

      if v_draw > 0 then
        v_prev := v_component.quantity_on_hand;
        v_new  := v_prev - v_draw;
        update public.inventory_items
          set quantity_on_hand = v_new, updated_at = now(), updated_by = v_user
          where id = v_component.item_id;
        -- Maintain levels: virtual-portion consumption draws from placed stock.
        v_prov := ledger.apply_level_delta_for(v_component.item_id, v_new - v_prev, 'placed', true, v_user);  -- 0373

        insert into public.stock_movements (
          draw,  -- 0373
          organization_id, item_id, movement_type, quantity_change,
          previous_quantity, new_quantity, reason, reference_type,
          reference_id, user_id, notes
        ) values (
          v_prov,  -- 0373
          v_org, v_component.item_id, 'bundle_distribution', -v_draw,
          v_prev, v_new, 'bundle_distribution', 'bundle',
          p_bundle_id, v_user, p_notes
        );
      end if;

      if v_short > 0 then
        if not p_allow_shortage and not v_component.is_optional then
          raise exception 'insufficient_stock' using detail = v_component.item_id::text;
        end if;
        if not v_component.is_optional then
          v_shortage := true;
        end if;
        -- 0365: the zero-quantity shortage row goes on the item only when the
        -- item is stocked here; one kept in another warehouse (or deleted) was
        -- not short, it was not here, and its history should not say so. The
        -- distribution itself still records the shortage.
        if not v_component.is_optional
           and v_component.deleted_at is null
           and coalesce(v_component.item_wh, p_warehouse_id) = p_warehouse_id then
          insert into public.stock_movements (
            organization_id, item_id, movement_type, quantity_change,
            previous_quantity, new_quantity, reason, reference_type,
            reference_id, user_id, notes
          ) values (
            v_org, v_component.item_id, 'bundle_shortage', 0,
            v_component.quantity_on_hand, v_component.quantity_on_hand,
            'no_stock', 'bundle', p_bundle_id, v_user,
            'short ' || v_short::text || ' units during bundle distribution'
          );
        end if;
      end if;
    end loop;
    -- 0525: the loop locks each component under the caller's item write rule, so below manager a required one the caller can read but not write was passed over. No kit goes out without it.
    if v_staff and v_required < (select count(*) from public.bundle_components bc  -- 0525
                                  where bc.bundle_id = p_bundle_id and not bc.is_optional) then  -- 0525
      raise exception 'component_not_visible' using errcode = 'P0001';  -- 0525
    end if;  -- 0525
    -- 0404: no kit from components without a required component.
    if v_required = 0 then  -- 0404
      raise exception 'bundle_no_required_components' using errcode = 'P0001';  -- 0404
    end if;  -- 0404
  end if;

  insert into public.bundle_distributions (
    organization_id, bundle_id, warehouse_id, quantity,
    schedule_event_id, notes, shortage_recorded, distributed_by
    , idempotency_key -- 0464
  ) values (
    v_org, p_bundle_id, p_warehouse_id, p_quantity,
    p_schedule_event_id, p_notes, v_shortage, v_user
    , p_idempotency_key -- 0464
  )
  returning id into v_distribution_id;

  if p_idempotency_key is not null then
    if v_staff then  -- 0525
      perform ledger.kit_hand_out_key_done(v_org, p_idempotency_key, v_distribution_id);  -- 0525
    else  -- 0525
    perform set_config('stockpilot.idempotency_write', pg_current_xact_id()::text, true); -- 0464
    update public.idempotency_keys
       set status = 'completed', resource_id = v_distribution_id, updated_at = now()
     where organization_id = v_org
       and scope = 'bundle_distribution'
       and key = p_idempotency_key;
    perform set_config('stockpilot.idempotency_write', coalesce(v_idem_prev, ''), true); -- 0464
    end if;  -- 0525
  end if;

  return v_distribution_id;
end;
$function$;

-- CREATE OR REPLACE keeps the owner and the EXECUTE list; nothing is restated.
comment on function ledger.distribute_bundle(uuid, numeric, uuid, boolean, uuid, text, text) is
  'Distributes p_quantity kits of a bundle from a warehouse (phantom first, then components). 0347: optional p_idempotency_key (scope bundle_distribution) makes a replay return the original distribution id; same key with a different request raises idempotency_conflict (55000 since 0367; never 40001, which PostgREST retries forever). SECURITY INVOKER. Run by a manager or above, or (0525) by a staff member who holds bundles:distribute and is assigned to the warehouse: for them the kit row and the retry key are read and written through the ledger.kit_* helpers, and a required component the caller cannot write is refused (component_not_visible).';

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $post_b160$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_roles, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner,
           (select string_agg(x.who, ',' order by x.who collate "C")
              from (select distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as who
                      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) x) as got_roles
      from (values
        ('ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)', 'd4886f04884f1c51e5979987bc381226', false, 'authenticated,postgres,service_role'),
        ('ledger.kit_for_staff_hand_out(uuid)',                                '17699dc3d6c976472f8204b8b3d37cd8', true,  'authenticated,postgres'),
        ('ledger.kit_hand_out_key(uuid,text)',                                 'df1ac032abfbfb6d5b24f98356795bc8', true,  'authenticated,postgres'),
        ('ledger.kit_hand_out_key_begin(uuid,text,text)',                      '052009d423aaaaf39b63b27c7b81bb33', true,  'authenticated,postgres'),
        ('ledger.kit_hand_out_key_done(uuid,text,uuid)',                       'fd276f19b64ffda3ecd30dcbffc0f4ed', true,  'authenticated,postgres')
      ) v(sig, want_src, want_secdef, want_roles)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_vol <> 'v'
          or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
          or r.got_roles is distinct from r.want_roles then
      v_bad := v_bad || format(' %s is not this file''s (md5 %s, definer %s, volatility %s, %s, owner %s, run by %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner,
                               coalesce(r.got_roles, 'nobody'));
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'b160_postcheck:%', v_bad using errcode = '55000', hint = 'b160_postcheck';
  end if;
end
$post_b160$;

reset lock_timeout;
