-- 0556_member_writes_recorded_by_the_database.sql
--
-- Every change a signed-in member makes to a schedule event, a serial number,
-- a customer or an item picture leaves an audit row written by the database,
-- in the transaction of the change, whichever client made it (docket S122,
-- S114). Triggers and functions only: no stored row of any table changes, by
-- this file or by the functions it creates (the recorders only insert audit
-- rows), and no rule, grant or existing trigger changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (the first block): the function and trigger names are free,
--    the four tables carry exactly the triggers pinned in THE CENSUS below,
--    the columns the recorders name exist, and audit_logs is as 0467 found
--    it (owned by postgres, the role running this file; row level security
--    on, not forced, no rule other than SELECT). Else 55000 (hint s122_pre),
--    nothing applied. A second run stops here too. A second, small block
--    (reads no catalog table) refuses unless authenticated may run
--    ledger.active() and use its schema, which the serial triggers need.
-- 1. Six recorders, each run only as a trigger:
--      public.tg_record_schedule_event_change()  per row, insert / update / delete
--      public.tg_record_serial_row_change()      per row, update / delete
--      public.tg_record_serial_rows_added()      per statement, insert
--      public.tg_record_customer_change()        per row, update
--      public.tg_record_item_image_change()      per row, update / delete
--      public.tg_record_item_images_added()      per statement, insert
--    One audit row per change (an insert statement leaves one row per
--    organization, item and warehouse it touched, with the count, so a batch
--    of serial numbers is one row):
--      organization_id   the row's organization
--      user_id           the token's subject when it is an account
--                        (auth.uid(), looked up in user_profiles), else null
--      event             schedule_event.row.created / .changed / .deleted
--                        serial.row.created / .changed / .deleted
--                        customer.status.changed, customer.row.changed
--                        item_image.row.created / .changed / .deleted
--      metadata          entity_type, entity_id (the row's id; for an insert
--                        statement the first row's id), warehouse_id,
--                        before / after (counts, statuses, dates and ids
--                        only: no title, details, requester, location text,
--                        customer name, notes, picture path or alt text; a
--                        column of that kind that changes is named in
--                        changed_keys), reason null, source 'database',
--                        made_as 'authenticated', aal (the token's claim, or
--                        null), and where useful item_id, count,
--                        order_request_id. ip and user_agent are null.
--    The form is 0467's and 0503's (the same keys the audit pages read).
--    Each event name is the database's own; the app writes none of them, so
--    the app's own rows are kept as they are and nothing is folded or
--    dropped: a change made through a route leaves the app's row and this
--    one, told apart by metadata.source.
--    The recorders run only for a write made as the signed-in member's own
--    role: the trigger's WHEN names current_user = 'authenticated', which the
--    database sets itself (inside a SECURITY DEFINER function it names that
--    function's owner, for the service role it is service_role). A write
--    made inside a stored function that the app runs as its owner, or by the
--    service role, or by the follow-on of another deletion (a foreign key's
--    delete or set null runs as the table's owner), is not recorded here:
--    those writes carry their own ledger and audit rows, or are the app's
--    own writes. The three serial number triggers also name not
--    ledger.active(): a serial number written or removed inside a ledger call
--    (a receipt posted or reversed, whose own records already hold it) is not
--    recorded here, one row per serial number being what that would cost. Where the WHEN names columns, an update that changes none of
--    them writes nothing (a reminder stamp, updated_at alone).
--    For a deleted row whose organization no longer exists the recorder
--    writes nothing (its audit row could not name it).
--    SECURITY DEFINER, owned by postgres, search_path empty, every name
--    schema-qualified: audit_logs takes inserts from its owner only. EXECUTE
--    is revoked from PUBLIC, anon, authenticated and service_role: they run
--    only as triggers. If the audit row cannot be written the change is
--    refused: the change and its record are one transaction.
-- 2. The triggers, all CREATE OR REPLACE TRIGGER, AFTER, named trg_zz_record_*.
--    The existing triggers of the four tables are not touched.
-- 3. Post-check (the last block): all of it is this file's, or 55000.
--
-- ── THE CENSUS (the one place to re-pin) ───────────────────────────────────
-- The preflight's list of the triggers each of the four tables carries
-- before this file, marked CENSUS-BEGIN / CENSUS-END below. A migration that
-- adds, renames or removes a trigger on one of the four tables changes that
-- list and nothing else in this file. The post-check compares the tables'
-- other triggers with what the preflight saw, so it needs no list of its own.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- The six recorders: REVOKE ALL FROM PUBLIC, anon, authenticated,
-- service_role (owner postgres only). No grant on any table changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody is refused anything new. Every change a member makes to these
-- tables has a database audit row, in addition to the app's own.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its table: writers of that
-- table wait for the hold (milliseconds), readers do not. No rule statement,
-- so supautils takes nothing. CREATE FUNCTION, REVOKE and COMMENT take no
-- table lock. So the prelude takes the four tables, NOWAIT, retrying up to
-- 40 times with a 50 to 150 ms pause that holds nothing, and no later
-- statement takes a new table lock. lock_timeout 900ms ends the file with
-- 55P03 and nothing applied; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: six functions and ten triggers created. No row written by the
-- file. Revert: a prepared script that makes every trigger's WHEN false (a
-- trigger is never dropped) and leaves the audit rows already written.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s122_pre$
declare
  v_bad    text := '';
  v_n      integer;
  v_census text;
  r        record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('tg_record_schedule_event_change', 'tg_record_serial_row_change',
                         'tg_record_serial_rows_added', 'tg_record_customer_change',
                         'tg_record_item_image_change', 'tg_record_item_images_added')
  loop
    v_bad := v_bad || format(' function %s exists already;', r.sig);
  end loop;

  -- CENSUS-BEGIN: the non-internal triggers of the four tables, as
  -- table:name:tgtype:enabled, before this file.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname)
    into v_census
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace
     and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images')
     and not t.tgisinternal;
  if v_census is distinct from 'customers:trg_customers_updated_at:19:O customers:trg_zz_customers_organization_fixed:19:O schedule_events:schedule_events_enforce_writer:23:O schedule_events:schedule_events_touch_updated_at:19:O schedule_events:zzz_deleted_users_ins:7:O schedule_events:zzz_deleted_users_upd:19:O serial_registry:serial_registry_updated_at:19:O' then
    v_bad := v_bad || format(' the triggers of the four tables are not the expected ones (%s);', coalesce(v_census, 'none'));
  end if;
  -- CENSUS-END
  perform set_config('s122.census', coalesce(v_census, ''), true);

  for r in
    select v.tbl, v.col
      from (values
        ('public.audit_logs', 'organization_id'), ('public.audit_logs', 'user_id'), ('public.audit_logs', 'event'),
        ('public.audit_logs', 'metadata'),
        ('public.organizations', 'id'), ('public.user_profiles', 'id'),
        ('public.schedule_events', 'id'), ('public.schedule_events', 'organization_id'),
        ('public.schedule_events', 'status'), ('public.schedule_events', 'starts_at'),
        ('public.schedule_events', 'ends_at'), ('public.schedule_events', 'all_day'),
        ('public.schedule_events', 'title'), ('public.schedule_events', 'details'),
        ('public.schedule_events', 'requester_name'), ('public.schedule_events', 'location_text'),
        ('public.schedule_events', 'warehouse_id'), ('public.schedule_events', 'bundle_id'),
        ('public.schedule_events', 'bundle_quantity'), ('public.schedule_events', 'bundle_warehouse_id'),
        ('public.schedule_events', 'order_request_id'), ('public.schedule_events', 'assigned_user_id'),
        ('public.serial_registry', 'id'), ('public.serial_registry', 'organization_id'),
        ('public.serial_registry', 'item_id'), ('public.serial_registry', 'serial_number'),
        ('public.serial_registry', 'warehouse_id'), ('public.serial_registry', 'current_status'),
        ('public.customers', 'id'), ('public.customers', 'organization_id'), ('public.customers', 'name'),
        ('public.customers', 'status'), ('public.customers', 'price_list_id'), ('public.customers', 'notes'),
        ('public.item_images', 'id'), ('public.item_images', 'organization_id'), ('public.item_images', 'item_id'),
        ('public.item_images', 'storage_path'), ('public.item_images', 'alt'),
        ('public.item_images', 'sort_order'), ('public.item_images', 'is_primary')
      ) v(tbl, col)
     where not exists (select 1 from pg_attribute a
                        where a.attrelid = to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || format(' column %s.%s is missing;', r.tbl, r.col);
  end loop;

  select c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner)::text as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.audit_logs');
  if not found then
    v_bad := v_bad || ' public.audit_logs is missing;';
  elsif r.owner <> 'postgres' or r.owner <> current_user::text or not r.relrowsecurity or r.relforcerowsecurity then
    v_bad := v_bad || format(' public.audit_logs is not as expected (owner %s, this role %s, row level security %s, forced %s);',
                             r.owner, current_user::text, r.relrowsecurity, r.relforcerowsecurity);
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.audit_logs') and pol.polcmd <> 'r';
  if v_n <> 0 then
    v_bad := v_bad || format(' public.audit_logs has %s rule(s) other than SELECT;', v_n);
  end if;

  if to_regprocedure('auth.uid()') is null or to_regprocedure('auth.jwt()') is null
     or to_regprocedure('ledger.active()') is null then
    v_bad := v_bad || ' auth.uid(), auth.jwt() or ledger.active() is missing;';
  end if;

  if v_bad <> '' then
    raise exception 's122_pre:%', v_bad using errcode = '55000', hint = 's122_pre';
  end if;
end
$s122_pre$;

-- ═══ 0b. Preflight, second block: the serial triggers call ledger.active() ═
-- as the writing member, so that role must be allowed to reach it. Reads no
-- catalog table: only the privilege functions.
do $s122_priv$
begin
  if has_function_privilege('authenticated', to_regprocedure('ledger.active()'), 'execute') is not true
     or has_schema_privilege('authenticated', 'ledger', 'usage') is not true then
    raise exception 's122_pre: authenticated cannot run ledger.active()'
      using errcode = '55000', hint = 's122_pre';
  end if;
end
$s122_priv$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the locks last until the batch commits.
do $s122_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.schedule_events, public.serial_registry, public.customers, public.item_images
        in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $s122_lock$;

-- ═══ 1. The recorders ══════════════════════════════════════════════════════
create function public.tg_record_schedule_event_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid;
  v_aal    text;
  v_before jsonb := null;
  v_after  jsonb := null;
  v_keys   jsonb := null;
  v_org    uuid;
  v_id     uuid;
  v_wh     uuid;
  v_order  uuid;
begin
  -- A deleted row whose organization is gone is not recorded: its audit row
  -- could not name the organization.
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_before := jsonb_build_object('status', old.status, 'starts_at', old.starts_at, 'ends_at', old.ends_at,
                                   'all_day', old.all_day, 'warehouse_id', old.warehouse_id,
                                   'bundle_id', old.bundle_id, 'bundle_quantity', old.bundle_quantity,
                                   'order_request_id', old.order_request_id,
                                   'has_assignee', old.assigned_user_id is not null);
    v_org := old.organization_id; v_id := old.id; v_wh := old.warehouse_id; v_order := old.order_request_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_after := jsonb_build_object('status', new.status, 'starts_at', new.starts_at, 'ends_at', new.ends_at,
                                  'all_day', new.all_day, 'warehouse_id', new.warehouse_id,
                                  'bundle_id', new.bundle_id, 'bundle_quantity', new.bundle_quantity,
                                  'order_request_id', new.order_request_id,
                                  'has_assignee', new.assigned_user_id is not null);
    v_org := new.organization_id; v_id := new.id; v_wh := new.warehouse_id; v_order := new.order_request_id;
  end if;
  if tg_op = 'UPDATE' then
    -- The names of the columns that changed, free-text ones included, and no
    -- value of them.
    select coalesce(jsonb_agg(k.name order by k.name), '[]'::jsonb) into v_keys
      from (values
        ('status', old.status is distinct from new.status),
        ('starts_at', old.starts_at is distinct from new.starts_at),
        ('ends_at', old.ends_at is distinct from new.ends_at),
        ('all_day', old.all_day is distinct from new.all_day),
        ('title', old.title is distinct from new.title),
        ('details', old.details is distinct from new.details),
        ('requester_name', old.requester_name is distinct from new.requester_name),
        ('location_text', old.location_text is distinct from new.location_text),
        ('warehouse_id', old.warehouse_id is distinct from new.warehouse_id),
        ('bundle_id', old.bundle_id is distinct from new.bundle_id),
        ('bundle_quantity', old.bundle_quantity is distinct from new.bundle_quantity),
        ('bundle_warehouse_id', old.bundle_warehouse_id is distinct from new.bundle_warehouse_id),
        ('order_request_id', old.order_request_id is distinct from new.order_request_id),
        ('assigned_user_id', old.assigned_user_id is distinct from new.assigned_user_id)
      ) k(name, changed)
     where k.changed;
  end if;

  -- The token's subject and its aal claim. A subject that is not a uuid, or
  -- claims that are not JSON, count as no actor and no aal.
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  values (
    v_org,
    (select p.id from public.user_profiles p where p.id = v_actor),
    case tg_op when 'INSERT' then 'schedule_event.row.created'
               when 'UPDATE' then 'schedule_event.row.changed'
               else 'schedule_event.row.deleted' end,
    jsonb_build_object(
      'entity_type',      'schedule_event',
      'entity_id',        v_id,
      'warehouse_id',     v_wh,
      'before',           v_before,
      'after',            v_after,
      'changed_keys',     v_keys,
      'reason',           null,
      'source',           'database',
      'made_as',          'authenticated',
      'aal',              v_aal,
      'order_request_id', v_order
    )
  );
  return null;
end;
$$;

revoke all on function public.tg_record_schedule_event_change() from public, anon, authenticated, service_role;

create function public.tg_record_serial_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid;
  v_aal    text;
  v_before jsonb := null;
  v_after  jsonb := null;
  v_org    uuid;
  v_id     uuid;
  v_item   uuid;
  v_wh     uuid;
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_before := jsonb_build_object('serial_number', old.serial_number, 'current_status', old.current_status,
                                   'item_id', old.item_id, 'warehouse_id', old.warehouse_id);
    v_org := old.organization_id; v_id := old.id; v_item := old.item_id; v_wh := old.warehouse_id;
  end if;
  if tg_op = 'UPDATE' then
    v_after := jsonb_build_object('serial_number', new.serial_number, 'current_status', new.current_status,
                                  'item_id', new.item_id, 'warehouse_id', new.warehouse_id);
    v_org := new.organization_id; v_item := new.item_id; v_wh := new.warehouse_id;
  end if;

  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  values (
    v_org,
    (select p.id from public.user_profiles p where p.id = v_actor),
    case tg_op when 'UPDATE' then 'serial.row.changed' else 'serial.row.deleted' end,
    jsonb_build_object(
      'entity_type',  'serial_registry_row',
      'entity_id',    v_id,
      'warehouse_id', v_wh,
      'before',       v_before,
      'after',        v_after,
      'reason',       null,
      'source',       'database',
      'made_as',      'authenticated',
      'aal',          v_aal,
      'item_id',      v_item
    )
  );
  return null;
end;
$$;

revoke all on function public.tg_record_serial_row_change() from public, anon, authenticated, service_role;

create function public.tg_record_serial_rows_added()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
begin
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  -- The transition table holds every row this statement inserted. One audit
  -- row per organization, item and warehouse, with the count and the first
  -- twenty ids, so a batch of any size is one row.
  insert into public.audit_logs (organization_id, user_id, event, metadata)
  select g.organization_id,
         (select p.id from public.user_profiles p where p.id = v_actor),
         'serial.row.created',
         jsonb_build_object(
           'entity_type',  'serial_registry_row',
           'entity_id',    g.ids[1],
           'warehouse_id', g.warehouse_id,
           'before',       null,
           'after',        jsonb_build_object('count', g.cnt, 'item_id', g.item_id, 'warehouse_id', g.warehouse_id),
           'reason',       null,
           'source',       'database',
           'made_as',      'authenticated',
           'aal',          v_aal,
           'item_id',      g.item_id,
           'count',        g.cnt,
           'first_ids',    to_jsonb(g.ids[1:20])
         )
    from (
      select n.organization_id, n.item_id, n.warehouse_id, count(*) as cnt, array_agg(n.id order by n.id) as ids
        from new_rows n
       where exists (select 1 from public.organizations o where o.id = n.organization_id)
       group by n.organization_id, n.item_id, n.warehouse_id
    ) g;
  return null;
end;
$$;

revoke all on function public.tg_record_serial_rows_added() from public, anon, authenticated, service_role;

create function public.tg_record_customer_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
  v_keys  jsonb;
begin
  -- The names of the columns that changed, and no value of them (a name and
  -- the notes are free text).
  select coalesce(jsonb_agg(k.name order by k.name), '[]'::jsonb) into v_keys
    from (values
      ('status', old.status is distinct from new.status),
      ('name', old.name is distinct from new.name),
      ('notes', old.notes is distinct from new.notes),
      ('price_list_id', old.price_list_id is distinct from new.price_list_id)
    ) k(name, changed)
   where k.changed;

  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  values (
    new.organization_id,
    (select p.id from public.user_profiles p where p.id = v_actor),
    case when old.status is distinct from new.status then 'customer.status.changed' else 'customer.row.changed' end,
    jsonb_build_object(
      'entity_type',  'customer',
      'entity_id',    new.id,
      'warehouse_id', null,
      'before',       case when old.status is distinct from new.status then jsonb_build_object('status', old.status) else null end,
      'after',        case when old.status is distinct from new.status then jsonb_build_object('status', new.status) else null end,
      'changed_keys', v_keys,
      'reason',       null,
      'source',       'database',
      'made_as',      'authenticated',
      'aal',          v_aal
    )
  );
  return null;
end;
$$;

revoke all on function public.tg_record_customer_change() from public, anon, authenticated, service_role;

create function public.tg_record_item_image_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid;
  v_aal    text;
  v_before jsonb := null;
  v_after  jsonb := null;
  v_keys   jsonb := null;
  v_org    uuid;
  v_id     uuid;
  v_item   uuid;
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_before := jsonb_build_object('item_id', old.item_id, 'sort_order', old.sort_order, 'is_primary', old.is_primary);
    v_org := old.organization_id; v_id := old.id; v_item := old.item_id;
  end if;
  if tg_op = 'UPDATE' then
    v_after := jsonb_build_object('item_id', new.item_id, 'sort_order', new.sort_order, 'is_primary', new.is_primary);
    v_org := new.organization_id; v_item := new.item_id;
    -- Names only: the storage path and the alt text are not recorded.
    select coalesce(jsonb_agg(k.name order by k.name), '[]'::jsonb) into v_keys
      from (values
        ('item_id', old.item_id is distinct from new.item_id),
        ('sort_order', old.sort_order is distinct from new.sort_order),
        ('is_primary', old.is_primary is distinct from new.is_primary),
        ('storage_path', old.storage_path is distinct from new.storage_path),
        ('alt', old.alt is distinct from new.alt)
      ) k(name, changed)
     where k.changed;
  end if;

  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  values (
    v_org,
    (select p.id from public.user_profiles p where p.id = v_actor),
    case tg_op when 'UPDATE' then 'item_image.row.changed' else 'item_image.row.deleted' end,
    jsonb_build_object(
      'entity_type',  'item_image',
      'entity_id',    v_id,
      'warehouse_id', null,
      'before',       v_before,
      'after',        v_after,
      'changed_keys', v_keys,
      'reason',       null,
      'source',       'database',
      'made_as',      'authenticated',
      'aal',          v_aal,
      'item_id',      v_item
    )
  );
  return null;
end;
$$;

revoke all on function public.tg_record_item_image_change() from public, anon, authenticated, service_role;

create function public.tg_record_item_images_added()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
begin
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  select g.organization_id,
         (select p.id from public.user_profiles p where p.id = v_actor),
         'item_image.row.created',
         jsonb_build_object(
           'entity_type',  'item_image',
           'entity_id',    g.ids[1],
           'warehouse_id', null,
           'before',       null,
           'after',        jsonb_build_object('count', g.cnt, 'item_id', g.item_id),
           'reason',       null,
           'source',       'database',
           'made_as',      'authenticated',
           'aal',          v_aal,
           'item_id',      g.item_id,
           'count',        g.cnt,
           'first_ids',    to_jsonb(g.ids[1:20])
         )
    from (
      select n.organization_id, n.item_id, count(*) as cnt, array_agg(n.id order by n.id) as ids
        from new_rows n
       where exists (select 1 from public.organizations o where o.id = n.organization_id)
       group by n.organization_id, n.item_id
    ) g;
  return null;
end;
$$;

revoke all on function public.tg_record_item_images_added() from public, anon, authenticated, service_role;

-- ═══ 2. The triggers ═══════════════════════════════════════════════════════
-- Every WHEN names current_user = 'authenticated' first: the role that runs
-- the statement, which the database sets itself (inside a SECURITY DEFINER
-- function it is that function's owner; for the service role, service_role).
-- An update trigger then names the columns whose change is recorded.
create or replace trigger trg_zz_record_schedule_event_added
  after insert on public.schedule_events
  for each row
  when (current_user = 'authenticated')
  execute function public.tg_record_schedule_event_change();

create or replace trigger trg_zz_record_schedule_event_changed
  after update on public.schedule_events
  for each row
  when (current_user = 'authenticated'
        and (old.status, old.starts_at, old.ends_at, old.all_day, old.title, old.details, old.requester_name,
             old.location_text, old.warehouse_id, old.bundle_id, old.bundle_quantity, old.bundle_warehouse_id,
             old.order_request_id, old.assigned_user_id)
            is distinct from
            (new.status, new.starts_at, new.ends_at, new.all_day, new.title, new.details, new.requester_name,
             new.location_text, new.warehouse_id, new.bundle_id, new.bundle_quantity, new.bundle_warehouse_id,
             new.order_request_id, new.assigned_user_id))
  execute function public.tg_record_schedule_event_change();

create or replace trigger trg_zz_record_schedule_event_removed
  after delete on public.schedule_events
  for each row
  when (current_user = 'authenticated')
  execute function public.tg_record_schedule_event_change();

create or replace trigger trg_zz_record_serial_rows_added
  after insert on public.serial_registry
  referencing new table as new_rows
  for each statement
  when (current_user = 'authenticated' and not ledger.active())
  execute function public.tg_record_serial_rows_added();

create or replace trigger trg_zz_record_serial_row_changed
  after update on public.serial_registry
  for each row
  when (current_user = 'authenticated' and not ledger.active()
        and (old.serial_number, old.current_status, old.warehouse_id, old.item_id)
            is distinct from
            (new.serial_number, new.current_status, new.warehouse_id, new.item_id))
  execute function public.tg_record_serial_row_change();

create or replace trigger trg_zz_record_serial_row_removed
  after delete on public.serial_registry
  for each row
  when (current_user = 'authenticated' and not ledger.active())
  execute function public.tg_record_serial_row_change();

create or replace trigger trg_zz_record_customer_changed
  after update on public.customers
  for each row
  when (current_user = 'authenticated'
        and (old.status, old.name, old.notes, old.price_list_id)
            is distinct from
            (new.status, new.name, new.notes, new.price_list_id))
  execute function public.tg_record_customer_change();

create or replace trigger trg_zz_record_item_images_added
  after insert on public.item_images
  referencing new table as new_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_item_images_added();

create or replace trigger trg_zz_record_item_image_changed
  after update on public.item_images
  for each row
  when (current_user = 'authenticated'
        and (old.item_id, old.sort_order, old.is_primary, old.storage_path, old.alt)
            is distinct from
            (new.item_id, new.sort_order, new.is_primary, new.storage_path, new.alt))
  execute function public.tg_record_item_image_change();

create or replace trigger trg_zz_record_item_image_removed
  after delete on public.item_images
  for each row
  when (current_user = 'authenticated')
  execute function public.tg_record_item_image_change();

-- ═══ 3. Comments ═══════════════════════════════════════════════════════════
comment on function public.tg_record_schedule_event_change() is
  'AFTER row trigger on schedule_events: writes one audit row (schedule_event.row.created, .changed or .deleted) per '
  'row a signed-in member adds, changes or removes, in the transaction of the change: actor from the token, the row '
  'as the entity, before and after (dates, status, ids, counts; no free text), the names of the changed columns, '
  'source database, made_as, aal. Writes nothing for a row removed with its organization. SECURITY DEFINER '
  '(audit_logs takes inserts from its owner only); runs only as a trigger.';

comment on function public.tg_record_serial_row_change() is
  'AFTER row trigger on serial_registry: writes one audit row (serial.row.changed or .deleted) per serial number a '
  'signed-in member changes or removes, in the transaction of the change: actor from the token, the row as the '
  'entity, item_id, before, after, source database, made_as, aal. Writes nothing for a row removed with its '
  'organization. SECURITY DEFINER; runs only as a trigger.';

comment on function public.tg_record_serial_rows_added() is
  'AFTER statement trigger on serial_registry: writes one audit row (serial.row.created) per organization, item and '
  'warehouse a signed-in member''s insert statement touched, with the count and the first twenty ids, in the '
  'transaction of the change. SECURITY DEFINER; runs only as a trigger.';

comment on function public.tg_record_customer_change() is
  'AFTER row trigger on customers: writes one audit row per change of status (customer.status.changed) or of name, '
  'notes or price list (customer.row.changed) a signed-in member makes, in the transaction of the change: actor from '
  'the token, the customer as the entity, the status before and after, the names of the changed columns and no '
  'value of the free-text ones, source database, made_as, aal. SECURITY DEFINER; runs only as a trigger.';

comment on function public.tg_record_item_image_change() is
  'AFTER row trigger on item_images: writes one audit row (item_image.row.changed or .deleted) per picture a '
  'signed-in member changes or removes, in the transaction of the change: actor from the token, the picture as the '
  'entity, item_id, sort order and primary flag before and after, the names of the changed columns (no path, no alt '
  'text), source database, made_as, aal. Writes nothing for a row removed with its organization. SECURITY DEFINER; '
  'runs only as a trigger.';

comment on function public.tg_record_item_images_added() is
  'AFTER statement trigger on item_images: writes one audit row (item_image.row.created) per organization and item a '
  'signed-in member''s insert statement touched, with the count and the first twenty ids, in the transaction of the '
  'change. SECURITY DEFINER; runs only as a trigger.';

comment on trigger trg_zz_record_schedule_event_added on public.schedule_events is
  'Records an event a signed-in member adds in audit_logs, in the transaction of the change. The role test is in the WHEN.';
comment on trigger trg_zz_record_schedule_event_changed on public.schedule_events is
  'Records a change of an event''s status, dates, title, details, requester, location, warehouse, kit, order link or '
  'assignee a signed-in member makes in audit_logs, in the transaction of the change. Reminder stamps and updated_at '
  'alone write nothing.';
comment on trigger trg_zz_record_schedule_event_removed on public.schedule_events is
  'Records an event a signed-in member removes in audit_logs, in the transaction of the change.';
comment on trigger trg_zz_record_serial_rows_added on public.serial_registry is
  'Records the serial numbers a signed-in member''s insert statement adds in audit_logs as one row per organization, '
  'item and warehouse, in the transaction of the change.';
comment on trigger trg_zz_record_serial_row_changed on public.serial_registry is
  'Records a change of a serial number''s number, status, warehouse or item that a signed-in member makes in '
  'audit_logs, in the transaction of the change.';
comment on trigger trg_zz_record_serial_row_removed on public.serial_registry is
  'Records a serial number a signed-in member removes in audit_logs, in the transaction of the change.';
comment on trigger trg_zz_record_customer_changed on public.customers is
  'Records a change of a customer''s status, name, notes or price list that a signed-in member makes in audit_logs, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_item_images_added on public.item_images is
  'Records the pictures a signed-in member''s insert statement adds in audit_logs as one row per organization and '
  'item, in the transaction of the change.';
comment on trigger trg_zz_record_item_image_changed on public.item_images is
  'Records a change of a picture''s item, order, primary flag, path or alt text that a signed-in member makes in '
  'audit_logs, in the transaction of the change.';
comment on trigger trg_zz_record_item_image_removed on public.item_images is
  'Records a picture a signed-in member removes in audit_logs, in the transaction of the change.';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $s122_post$
declare
  v_bad   text := '';
  v_txt   text;
  r       record;
begin
  for r in
    select v.fn, v.want, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
      from (values
        ('tg_record_schedule_event_change', 'dc6b116e5d39bbbb3417434713e83920'),
        ('tg_record_serial_row_change',     'ddb45c0faad475e2c128064f86e7ff2c'),
        ('tg_record_serial_rows_added',     '32d8a5f4586a729a161bece8ecc76bf5'),
        ('tg_record_customer_change',       '5ff072ae94e40dc2047194f125c7c18a'),
        ('tg_record_item_image_change',     'aab9b3b2e8b0edec4633525338ca73f6'),
        ('tg_record_item_images_added',     '43ef73719929a7ec3cca54a20b9ddf7d')
      ) v(fn, want)
      left join pg_proc p on p.oid = to_regprocedure('public.' || v.fn || '()')
  loop
    if r.got_src is distinct from r.want or r.got_secdef is not true or r.got_cfg <> 'search_path=""'
       or r.got_owner is distinct from 'postgres' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || format(' %s is not this file''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                               r.fn, r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
    end if;
  end loop;

  -- The ten new triggers, by name, table, type and state.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgname like 'trg\_zz\_record\_%'
     and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images');
  if v_txt is distinct from 'customers:trg_zz_record_customer_changed:17:O item_images:trg_zz_record_item_image_changed:17:O item_images:trg_zz_record_item_image_removed:9:O item_images:trg_zz_record_item_images_added:4:O schedule_events:trg_zz_record_schedule_event_added:5:O schedule_events:trg_zz_record_schedule_event_changed:17:O schedule_events:trg_zz_record_schedule_event_removed:9:O serial_registry:trg_zz_record_serial_row_changed:17:O serial_registry:trg_zz_record_serial_row_removed:9:O serial_registry:trg_zz_record_serial_rows_added:4:O' then
    v_bad := v_bad || format(' the triggers are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  -- Every other trigger of the four tables is as the preflight saw it.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgname not like 'trg\_zz\_record\_%'
     and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images');
  if coalesce(v_txt, '') is distinct from coalesce(current_setting('s122.census', true), '') then
    v_bad := v_bad || ' the other triggers of the four tables changed;';
  end if;

  if v_bad <> '' then
    raise exception 's122_post:%', v_bad using errcode = '55000', hint = 's122_post';
  end if;
end
$s122_post$;

reset lock_timeout;
