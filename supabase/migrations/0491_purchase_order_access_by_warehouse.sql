-- 0491_purchase_order_access_by_warehouse.sql
--
-- Purchase order reads go by purchase_orders_select alone, and purchase order
-- writes need 'View purchase orders' and stay inside the warehouses the
-- writer may change. Writes to its lines and its recurring templates take
-- the same write rule. Its attachments (the rows and the stored files) are
-- read, added and removed only on a purchase order the caller may read. A
-- receipt reversal locks its purchase order as the caller. Lines and
-- templates stay readable by every member of the organization, as before.
-- No row is written, no table, view or sequence is created, and every table
-- grant stays as it is. The purchase order notices are restated in the next
-- file (0492), not here.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   1. next_po_number becomes plpgsql, STABLE, SECURITY DEFINER (search_path
--      public), so it counts every purchase order of the organization
--      whatever the caller may read, and answers the same number as before:
--      'PO-' || year || '-' || (count + 1) padded to four digits. Its own
--      gate: a signed-in caller must be a manager or hold
--      purchase_orders:manage, else 42501. With no auth.uid(), the service
--      role (the crons) and a call with no request claims (the database's
--      own) pass, and any other API identity gets 42501, decided by the JWT
--      claims and never by current_user, which inside SECURITY DEFINER is
--      always the owner. EXECUTE stays with authenticated and service_role.
--   2. purchase_orders_write (FOR ALL) is replaced by purchase_orders_insert
--      (WITH CHECK) and purchase_orders_update (USING and WITH CHECK). Each
--      needs:
--        * a manager or purchase_orders:manage;
--        * purchase_orders:read in the organization (the
--          rls_orgs_with_permission term purchase_orders_select uses; owners
--          always hold it);
--        * purchase_orders_select's warehouse rule at write level: a manager,
--          or no destination, or a destination in no warehouse or in one the
--          caller may change (user_can_access_warehouse 'write': managers and
--          above, and staff assigned to it; never a viewer). The read policy
--          asks my_warehouse_ids(), which lists a viewer's warehouses too, so
--          a viewer reads their warehouses' purchase orders and changes none
--          of them. On UPDATE the WITH CHECK applies it to the new row too;
--        * in each WITH CHECK, the organization checks (location_in_org,
--          charter_in_org, supplier_in_org), unchanged.
--      No FOR ALL and no DELETE policy: DELETE is revoked from authenticated
--      (0360), and with no permissive DELETE policy a future grant fails
--      closed. purchase_orders_select is untouched and is the only read gate.
--   3. purchase_order_items_write is replaced by purchase_order_items_insert,
--      _update and _delete: the same floor, and the parent purchase order
--      readable by the caller (an EXISTS that reads purchase_orders under the
--      caller's row security) and, below manager, its destination in no
--      warehouse or in one the caller may change. The line guard keeps the
--      draft, item and amount rules. purchase_order_items_select is untouched:
--      every member of the organization still reads every line.
--   4. ledger.reverse_receipt is restated with three marked additions and
--      nothing else (pgTAP C9 takes them out and gets the old md5): right
--      after the receipt it locks the purchase order FOR UPDATE, read as the
--      caller, as post_receipt_v2 does (po_not_found, P0002, before anything
--      is written), and a PO line update that matches no row raises
--      po_line_not_found (P0002). INVOKER, the public wrapper and the grants
--      stay.
--   5. recurring_po_templates_insert, _update and _delete take
--      purchase_orders_insert's rule: the floor, purchase_orders:read, the
--      organization checks and the write-level warehouse rule (USING and
--      WITH CHECK). recurring_po_templates_select is untouched: every member
--      of the organization still reads every template.
--   6. po_attachments' three policies (read, insert, delete) need the
--      purchase order readable by the caller (an EXISTS under the caller's
--      row security); insert and delete also keep the floor (a manager or
--      purchase_orders:manage). The po-attachments bucket's four policies
--      ask po_attachment_object_visible(name) (new, INVOKER): the name is
--      {organization}/{purchase order}/{file} and the caller may read that
--      purchase order; the three writes keep the floor on the organization
--      folder. An attachment write asks "may read the purchase order", not
--      the write-level warehouse rule of items 2 and 3.
--   7. tg_po_destination_write_guard (new, INVOKER) fires before an insert,
--      or an update of destination_location_id, on purchase_orders and
--      recurring_po_templates: for a Data API caller, a new or changed
--      destination in a warehouse must be one they may change, else 42501
--      with a sentence. It runs before the policies' WITH CHECK, so the
--      refusal is said in words. No destination, a place with no warehouse,
--      an unchanged destination, SECURITY DEFINER functions and the service
--      role are not asked.
--   8. tg_location_warehouse_move_guard (new, INVOKER) fires before an update
--      of warehouse_id on locations: for a Data API caller, moving a place to
--      another warehouse (or to none, or from none into one) needs a manager
--      of its organization, else 42501 with a sentence. The policies above
--      read the destination's warehouse from that column. The same value sent
--      back, every other column, inserts, SECURITY DEFINER functions, the
--      service role and the database's own cascades are not asked; a place's
--      organization cannot change at all since 0462. locations_update itself
--      is unchanged, so locations:manage still renames, re-notes, archives
--      and creates places anywhere in the organization. No app path changes a
--      place's warehouse.
--   9. po_status_in_org (0360) loses authenticated's EXECUTE: nothing calls it
--      since 0364 (the line guard uses po_status_for_line_write); the service
--      role keeps it.
--
-- WHO SEES A DIFFERENCE: members below manager, for the purchase orders of
-- warehouses they may not read or change, and members whose
-- purchase_orders:read is revoked (managers and admins included).
--   * Reads: purchase_orders_select is unchanged and now decides alone. A
--     member below manager holding purchase_orders:manage, and a manager or
--     admin whose purchase_orders:read is revoked, read every purchase order
--     of the organization before (purchase_orders_write's FOR ALL USING also
--     answered reads); now, as the web already shows them, they read their
--     warehouses' purchase orders (and those with no warehouse), or none
--     without read. Attachment rows and stored files are read only on a
--     purchase order the caller may read (before: by every member). Lines
--     and templates are still read by every member.
--   * Writes: they change purchase orders, lines and templates only with
--     purchase_orders:read and, below manager, only with no destination, a
--     place in no warehouse, or a warehouse they may change (staff assigned
--     to it; never a viewer, so a viewer holding purchase_orders:manage
--     changes only those with no warehouse). They add and remove attachments
--     only on purchase orders they may read. A new PO number counts every
--     purchase order of the organization, not only those they read.
-- Owners, managers and admins holding read, the crons, and staff on the
-- purchase orders of their own warehouses are unchanged. The phone needs no
-- update for these rules.
--
-- STALE TEXT IN APPLIED FILES (an applied file is never edited): the 0366
-- header and the 0385 header and body comments name purchase_orders_write and
-- purchase_order_items_write, which no longer exist: read them as the
-- policies above. The 0211 header ("View = any org member") describes the
-- attachment reads before this file.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- The preflight reads catalogs only (pg_proc, pg_policy and pg_trigger, no
-- deparse), and the functions, their grants and their comments lock no table
-- (all plpgsql: names resolve when they run), so they come first. DROP
-- POLICY, CREATE POLICY, ALTER POLICY and COMMENT ON POLICY take ACCESS
-- EXCLUSIVE on the policy's table (purchase_orders, purchase_order_items,
-- recurring_po_templates, po_attachments, storage.objects) and supautils
-- also takes ACCESS EXCLUSIVE on every table supautils.policy_grants lists
-- for the role (the auth, storage and realtime tables). CREATE TRIGGER takes
-- SHARE ROW EXCLUSIVE on purchase_orders and recurring_po_templates (covered)
-- and on locations. The new policy expressions read locations and
-- purchase_orders while they are parsed. SHARE ROW EXCLUSIVE on locations
-- lets every read of it through; only a write to locations waits. The app
-- reads purchase_order_items and then purchase_orders, and a line write takes
-- FOR SHARE on its purchase order after the line, so a file that waited for
-- one of these tables while holding the other could deadlock with a request.
-- So one prelude takes every lock at once, NOWAIT, inside a subtransaction
-- that retries up to 40 times with a 50-150 ms pause holding nothing; no
-- statement after it takes a new table lock, so the file never waits while
-- holding one (scripts/db-concurrency/0491_migration_lock_footprint.sh).
-- lock_timeout 900ms bounds anything unforeseen. The bucket's policies come
-- last, where every file since 0375 keeps its storage.objects policy DDL
-- (storage-policy-order.guard.test.ts). Purchase order, template and
-- attachment reads and writes, location writes, storage requests and
-- sign-ins (the supautils tables) queue for the few milliseconds the file
-- holds the locks.
--
-- The reversal's new purchase order lock (FOR UPDATE, after the receipt's)
-- comes before every other row it writes, as in post_receipt_v2, which locks
-- the purchase order first; two reversals of one purchase order queue on it.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- next_po_number raises 42501 with a sentence. The policies refuse an insert,
-- or an update's new row, with 42501 and match 0 rows on an update or delete
-- the caller may not make; the two guards raise 42501 with a sentence.
-- ledger.reverse_receipt raises po_not_found or po_line_not_found (P0002, as
-- post_receipt_v2's po_not_found; the web maps both to not found, by the
-- message text). The preflight raises 55000 (drift: nothing applied); the
-- prelude 55P03 (busy: nothing applied). Never 40001 or 40P01 (PostgREST
-- retries those forever, 0367).

set lock_timeout = '900ms';

-- ═══ 0. Preflight: catalogs only, nothing applied on drift ═══════════════════
-- The bodies this file restates or relies on must be the text it was written
-- against (main at 0490; the release kit reads production's md5s again
-- before the push), the five tables must carry exactly the policies this
-- file replaces or keeps, by name and command (pg_policy, no deparse, so no
-- table lock), and what it creates must not exist yet (a second run stops
-- here). Anything else is drift: stop before changing anything.
do $pre0491$
declare
  v_bad text := '';
  v_set text;
  r     record;
begin
  for r in
    select x.sig, x.want, p.oid as poid,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || l.lanname || '|'
             || coalesce(array_to_string(p.proconfig, ';'), '') as got,
           pg_get_userbyid(p.proowner) as own
      from (values
        ('public.next_po_number(uuid)',
         'b6bebc9ae8b1ec3a9ba6d89b73e39d91|false|sql|search_path=public'),
        ('ledger.reverse_receipt(uuid,text)',
         '11a98ae96479445f86c303d85c9e0b8f|false|plpgsql|search_path=public, extensions'),
        ('public.user_can_access_warehouse(uuid,uuid,text)',
         '76b4170f3d393e8a1f293ca3d4895955|true|sql|search_path=public'),
        ('public.my_warehouse_ids()',
         '7129bb768bce52a1ec1271be95afdffc|true|sql|search_path=public'),
        ('public.has_permission(uuid,text)',
         'cc0accdad7e2fdf4f88aa82aa887e85f|true|sql|search_path=public'),
        ('public.po_status_in_org(uuid,uuid)',
         '9087d7c2caffb59d4eb4e9eb51a9b400|true|sql|search_path=public')
      ) x(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(x.sig)
      left join pg_language l on l.oid = p.prolang
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.own <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (%s, owner %s);', r.sig, r.got, r.own);
    end if;
  end loop;

  select string_agg(n.nspname || '.' || c.relname || '.' || pol.polname || ':' || pol.polcmd::text, ','
                    order by n.nspname collate "C", c.relname collate "C", pol.polname collate "C")
    into v_set
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   where pol.polrelid in ('public.purchase_orders'::regclass, 'public.purchase_order_items'::regclass,
                         'public.recurring_po_templates'::regclass, 'public.po_attachments'::regclass)
      or (pol.polrelid = 'storage.objects'::regclass and pol.polname like 'po-attachments %');
  if v_set is distinct from
     'public.po_attachments.po_attachments manage delete:d,public.po_attachments.po_attachments manage insert:a,'
     || 'public.po_attachments.po_attachments read:r,public.purchase_order_items.purchase_order_items_select:r,'
     || 'public.purchase_order_items.purchase_order_items_write:*,public.purchase_orders.purchase_orders_select:r,'
     || 'public.purchase_orders.purchase_orders_write:*,public.recurring_po_templates.recurring_po_templates_delete:d,'
     || 'public.recurring_po_templates.recurring_po_templates_insert:a,public.recurring_po_templates.recurring_po_templates_select:r,'
     || 'public.recurring_po_templates.recurring_po_templates_update:w,storage.objects.po-attachments manage delete:d,'
     || 'storage.objects.po-attachments manage update:w,storage.objects.po-attachments manage write:a,'
     || 'storage.objects.po-attachments read:r' then
    v_bad := v_bad || format(' purchase order, template or attachment policies drifted (%s);', coalesce(v_set, 'none'));
  end if;

  if to_regprocedure('public.po_attachment_object_visible(text)') is not null
     or to_regprocedure('public.tg_po_destination_write_guard()') is not null
     or to_regprocedure('public.tg_location_warehouse_move_guard()') is not null
     or exists (select 1 from pg_trigger t
                 where t.tgname in ('trg_po_destination_write_guard', 'trg_location_warehouse_move_guard')) then
    v_bad := v_bad || ' a function or trigger this file adds already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'po_access_preflight:%', v_bad using errcode = '55000', hint = 'po_access_preflight';
  end if;
end
$pre0491$;

-- ═══ 1. next_po_number (no table lock) ═══════════════════════════════════════
create or replace function public.next_po_number(p_org_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    -- No user. The service role (the crons) passes, and so does a call that
    -- carries no request claims (the database's own jobs and functions). Any
    -- other API identity is refused: anon, or a token with no subject. Keyed
    -- on the request's claims (auth.role(), request.jwt.claims), never on
    -- current_user, which inside SECURITY DEFINER is always the owner.
    if coalesce(auth.role(), '') <> 'service_role'
       and (coalesce(auth.role(), '') <> ''
            or coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb <> '{}'::jsonb) then
      raise exception 'You cannot manage purchase orders in this organization.'
        using errcode = '42501';
    end if;
  elsif not (public.has_org_role(p_org_id, 'manager')
             or public.has_permission(p_org_id, 'purchase_orders:manage')) then
    raise exception 'You cannot manage purchase orders in this organization.'
      using errcode = '42501';
  end if;
  return 'PO-' || to_char(now(), 'YYYY') || '-' || lpad(((
    select count(*) from public.purchase_orders where organization_id = p_org_id
  ) + 1)::text, 4, '0');
end;
$$;

revoke all on function public.next_po_number(uuid) from public, anon;
grant execute on function public.next_po_number(uuid) to authenticated, service_role;

comment on function public.next_po_number(uuid) is
  'Per-org sequential PO number (PO-YYYY-NNNN), count of the organization''s purchase orders + 1 (0005). SECURITY DEFINER since 0491: the count does not depend on which purchase orders the caller may read, so a PO writer limited to some warehouses draws the same next number as a manager. Gate: signed-in callers must be a manager (has_org_role) or hold purchase_orders:manage (42501 otherwise). With no user, the service role passes, and so does a call with no request claims (the database''s own); any other API identity gets 42501, decided by the JWT claims, never by current_user. EXECUTE to authenticated and service_role only.';

-- ═══ 1b. The other functions (no table lock) ═════════════════════════════════
-- All plpgsql (names resolve when they run), so, like next_po_number, they
-- take no table lock and come before the prelude.

-- ledger.reverse_receipt: restated from its live text (0195, in ledger since
-- 0359); md5(prosrc) 11a98ae96479445f86c303d85c9e0b8f, plus the three marked
-- 0491 additions and nothing else (pgTAP C9 takes them out and gets that md5).
-- INVOKER, search_path, owner and grants stay; the public wrapper is untouched.
create or replace function ledger.reverse_receipt(p_receipt_id uuid, p_reason text)
returns public.receipts
language plpgsql
security invoker
set search_path = public, extensions
as $$
declare
  v_orig    public.receipts%rowtype;
  v_rev     public.receipts%rowtype;
  v_line    public.receipt_lines%rowtype;
  v_n       integer;
begin
  select * into v_orig from public.receipts where id = p_receipt_id for update;
  if not found then raise exception 'receipt_not_found' using errcode = 'P0002'; end if;
  if v_orig.status <> 'posted' then
    raise exception 'receipt_already_reversed' using errcode = '22023';
  end if;
  if not public.has_org_role(v_orig.organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 0491: the purchase order next, locked as post_receipt_v2 locks it
  -- and read as the caller. One the caller may not read (purchase_orders_select:
  -- membership, purchase_orders:read and, below manager, the warehouse rule)
  -- is po_not_found before anything is written, never a reversal that takes
  -- the stock back out but cannot give the line its units back or reopen
  -- the purchase order.
  perform 1 from public.purchase_orders where id = v_orig.purchase_order_id for update;
  if not found then raise exception 'po_not_found' using errcode = 'P0002'; end if;

  insert into public.receipts(
    organization_id, purchase_order_id, warehouse_id, receipt_number,
    status, reversed_receipt_id, reversal_reason,
    received_by, immutable_hash, notes
  ) values (
    v_orig.organization_id, v_orig.purchase_order_id, v_orig.warehouse_id,
    v_orig.receipt_number || '-REV',
    'reversal', v_orig.id, p_reason,
    auth.uid(),
    encode(digest('reversal:' || v_orig.id::text, 'sha256'), 'hex'),
    'Reversal of ' || v_orig.receipt_number
  ) returning * into v_rev;

  for v_line in select * from public.receipt_lines where receipt_id = v_orig.id loop
    -- adjust_stock raises 'insufficient_stock' if on-hand would go negative
    -- (stock already shipped/consumed) — that aborts the whole reversal BEFORE
    -- we delete any serials, so we only ever free provenance for stock that is
    -- still on hand.
    if v_line.qty_accepted_base > 0 then
      perform public.adjust_stock(
        v_line.item_id,
        -v_line.qty_accepted_base,
        'correction',
        null,
        'receipt_reversal',
        v_rev.id::text,
        'staging_first'
      );
    end if;

    insert into public.receipt_lines(
      receipt_id, purchase_order_line_id, item_id,
      qty_received_base, qty_accepted_base, qty_rejected_base,
      unit_cost, notes
    ) values (
      v_rev.id, v_line.purchase_order_line_id, v_line.item_id,
      -v_line.qty_received_base, -v_line.qty_accepted_base, -v_line.qty_rejected_base,
      v_line.unit_cost, 'Reversal of original receipt line'
    );

    -- Free lot/serial provenance attached to the ORIGINAL line. Reaching here
    -- means the accepted stock was still fully on hand (else adjust_stock above
    -- aborted), so deleting these is safe: it releases the unique(org,item,
    -- serial) lock so the corrected shipment can be re-received, and drops the
    -- now-meaningless lot/aging rows. The original receipt_line itself is kept
    -- (status='reversed') for audit.
    delete from public.serial_registry where receipt_line_id = v_line.id;
    delete from public.receipt_line_lots where receipt_line_id = v_line.id;

    update public.purchase_order_items
      set quantity_received = greatest(0, quantity_received - v_line.qty_accepted_base)
      where id = v_line.purchase_order_line_id;
    -- 0491: this update runs as the caller, so row security could
    -- match no row in silence; the line gets its units back or nothing does.
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'po_line_not_found' using errcode = 'P0002'; end if;
  end loop;

  update public.receipts set status = 'reversed' where id = v_orig.id;

  perform public.recompute_po_status(v_orig.purchase_order_id);

  return v_rev;
end$$;

comment on function ledger.reverse_receipt(uuid, text) is
  'Receipt reversal body (0195; in ledger since 0359, run as the caller by public.reverse_receipt). Since 0491 it locks the purchase order FOR UPDATE right after the receipt, read as the caller, as post_receipt_v2 does, so a caller who may not read it (purchase_orders_select) gets po_not_found (P0002) before anything is written; a PO line update that matches no row raises po_line_not_found (P0002). A reversal never half-applies.';

-- po_status_in_org (0360): nothing calls it since 0364 (the line guard uses
-- po_status_for_line_write); members lose EXECUTE, the service role keeps it.
revoke execute on function public.po_status_in_org(uuid, uuid) from authenticated;

-- The bucket policies' question: is this object in the folder of a purchase
-- order the caller may read? INVOKER, so purchase_orders_select decides.
create or replace function public.po_attachment_object_visible(p_name text)
returns boolean
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_part text[] := string_to_array(p_name, '/');
begin
  -- {organization id}/{purchase order id}/{file}, as every uploader mints it
  -- (0211); anything else is false, never a cast error.
  if coalesce(array_length(v_part, 1), 0) < 3
     or v_part[1] !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     or v_part[2] !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  return exists (
    select 1
      from public.purchase_orders p
     where p.id = v_part[2]::uuid
       and p.organization_id = v_part[1]::uuid
  );
end;
$$;

revoke all on function public.po_attachment_object_visible(text) from public, anon;
grant execute on function public.po_attachment_object_visible(text) to authenticated, service_role;

comment on function public.po_attachment_object_visible(text) is
  'True when a po-attachments object name is {organization}/{purchase order}/{file} and the caller may read that purchase order (purchase_orders read under the caller''s row security, so purchase_orders_select decides). Any other name is false, never a cast error. SECURITY INVOKER; the bucket''s four policies ask it (0491).';

-- A Data API write may send a purchase order, or a recurring template, only
-- to a warehouse the writer may change. The write policies ask the same of
-- every row they let a caller write; this trigger runs before their WITH
-- CHECK, so a refused new destination is refused in words rather than as a
-- row-level security error.
create or replace function public.tg_po_destination_write_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_wh uuid;
begin
  -- A request's own write only. SECURITY DEFINER functions, the crons and
  -- the service role keep their own gates.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- No destination, or the same one: nothing to decide here (placing,
  -- pausing or renaming stays the write policy's).
  if new.destination_location_id is null
     or (tg_op = 'UPDATE'
         and new.destination_location_id is not distinct from old.destination_location_id) then
    return new;
  end if;
  select l.warehouse_id into v_wh
    from public.locations l
   where l.id = new.destination_location_id;
  -- A place with no warehouse is open to every writer, as purchase_orders_select
  -- reads it; one the caller cannot see is the policy's location_in_org's.
  if v_wh is null then
    return new;
  end if;
  if not public.user_can_access_warehouse(auth.uid(), v_wh, 'write') then
    raise exception 'You cannot send purchase orders to that warehouse.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.tg_po_destination_write_guard() from public, anon, authenticated;

comment on function public.tg_po_destination_write_guard() is
  'BEFORE INSERT OR UPDATE OF destination_location_id on purchase_orders and recurring_po_templates (0491). For a Data API caller, a new or changed destination in a warehouse must be one the caller may change (user_can_access_warehouse write: managers and above, or staff assigned to it), else 42501 with a sentence. The write policies ask the same of every row they let a caller write; this runs before their WITH CHECK, so the refusal is said in words. No destination, a place with no warehouse, an unchanged destination, SECURITY DEFINER functions and the service role pass.';

-- The write policies above (and purchase_orders_select) decide by
-- locations.warehouse_id, which locations_update lets locations:manage
-- change for any place of the organization. So a Data API move of a place to
-- another warehouse needs a manager. A place's organization cannot change
-- (trg_zz_locations_organization_fixed, 0462). Nothing in the app changes a
-- place's warehouse.
create or replace function public.tg_location_warehouse_move_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  -- A request's own write only. SECURITY DEFINER functions, the service role
  -- and the database's own cascades (run as the table owner) are not asked.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- The same warehouse sent back (a whole-row update) is no move.
  if new.warehouse_id is not distinct from old.warehouse_id then
    return new;
  end if;
  if not public.has_org_role(old.organization_id, 'manager') then
    raise exception 'Only a manager can move a place to another warehouse.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.tg_location_warehouse_move_guard() from public, anon, authenticated;

comment on function public.tg_location_warehouse_move_guard() is
  'BEFORE UPDATE OF warehouse_id on locations (0491). The purchase order, line and template write policies, and purchase_orders_select, decide by the destination''s locations.warehouse_id, which locations_update lets locations:manage change for any place. For a Data API caller, moving a place to another warehouse (or to none, or from none into one) needs a manager of its organization, else 42501 with a sentence. The same warehouse sent back, every other column, inserts, SECURITY DEFINER functions, the service role and cascades pass. A place''s organization cannot change (0462). No app path changes a place''s warehouse.';

-- ═══ 2. The lock prelude ═════════════════════════════════════════════════════
-- Every table lock the statements below take, at once and without waiting.
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, as 0373 found); the locks last until the batch
-- commits.
--   * locations: ACCESS SHARE (read by the purchase_orders policy expressions)
--     and SHARE ROW EXCLUSIVE (CREATE TRIGGER): reads of locations go on; a
--     write to it waits for the hold;
--   * purchase_orders, purchase_order_items, recurring_po_templates,
--     po_attachments: ACCESS EXCLUSIVE (DROP/CREATE/ALTER/COMMENT ON POLICY;
--     CREATE TRIGGER on purchase_orders and recurring_po_templates);
--   * storage.objects: ACCESS EXCLUSIVE (DROP/CREATE POLICY on the bucket's
--     policies; also in supautils.policy_grants below, named here so the
--     file never waits for it whatever that setting holds);
--   * every existing table supautils.policy_grants lists for this role:
--     ACCESS EXCLUSIVE (supautils takes it on any policy statement), ONLY the
--     parent of a partitioned table (realtime.messages), as supautils does.
-- A busy table fails the attempt at once; its subtransaction releases what it
-- took and the next attempt starts 50-150 ms later holding nothing; after 40
-- busy attempts the 55P03 is raised and nothing in the file is applied.
do $lock0491$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.locations in access share mode nowait;
      lock table only public.locations in share row exclusive mode nowait;
      lock table only public.purchase_orders, public.purchase_order_items,
                      public.recurring_po_templates, public.po_attachments in access exclusive mode nowait;
      lock table only storage.objects in access exclusive mode nowait;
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
end
$lock0491$;

-- ═══ 3. purchase_orders: INSERT and UPDATE, no FOR ALL ══════════════════════
-- The last conjunct is purchase_orders_select's third (0322) at write level:
-- user_can_access_warehouse(..., 'write') where the read policy asks
-- my_warehouse_ids(), which lists a viewer's warehouses too. Both sides of
-- the EXISTS comparison are qualified (pattern #25).
drop policy purchase_orders_write on public.purchase_orders;

create policy purchase_orders_insert on public.purchase_orders
  for insert to authenticated
  with check (
    ( ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or ( select public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage') ) )
    and purchase_orders.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and ( select public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) )
    and ( select public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) )
    and ( select public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) )
    and (
      ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or purchase_orders.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = purchase_orders.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  );

create policy purchase_orders_update on public.purchase_orders
  for update to authenticated
  using (
    ( ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or ( select public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage') ) )
    and purchase_orders.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and (
      ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or purchase_orders.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = purchase_orders.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  )
  with check (
    ( ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or ( select public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage') ) )
    and purchase_orders.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and ( select public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) )
    and ( select public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) )
    and ( select public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) )
    and (
      ( select public.has_org_role(purchase_orders.organization_id, 'manager') )
      or purchase_orders.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = purchase_orders.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  );

-- ═══ 4. purchase_order_items: INSERT, UPDATE, DELETE ════════════════════════
-- The EXISTS reads purchase_orders under the caller's row security, and below
-- manager asks write access to its destination's warehouse as
-- purchase_orders_update does, so a line is written only by someone who may
-- also change its purchase order (the line guard adds the draft, item and
-- amount rules). Reading lines is unchanged (purchase_order_items_select).
drop policy purchase_order_items_write on public.purchase_order_items;

create policy purchase_order_items_insert on public.purchase_order_items
  for insert to authenticated
  with check (
    ( ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
      or ( select public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = purchase_order_items.purchase_order_id
         and p.organization_id = purchase_order_items.organization_id
         and (
           ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
           or p.destination_location_id is null
           or exists (
             select 1
               from public.locations l
              where l.id = p.destination_location_id
                and (
                  l.warehouse_id is null
                  or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
                )
           )
         )
    )
  );

create policy purchase_order_items_update on public.purchase_order_items
  for update to authenticated
  using (
    ( ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
      or ( select public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = purchase_order_items.purchase_order_id
         and p.organization_id = purchase_order_items.organization_id
         and (
           ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
           or p.destination_location_id is null
           or exists (
             select 1
               from public.locations l
              where l.id = p.destination_location_id
                and (
                  l.warehouse_id is null
                  or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
                )
           )
         )
    )
  )
  with check (
    ( ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
      or ( select public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = purchase_order_items.purchase_order_id
         and p.organization_id = purchase_order_items.organization_id
         and (
           ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
           or p.destination_location_id is null
           or exists (
             select 1
               from public.locations l
              where l.id = p.destination_location_id
                and (
                  l.warehouse_id is null
                  or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
                )
           )
         )
    )
  );

create policy purchase_order_items_delete on public.purchase_order_items
  for delete to authenticated
  using (
    ( ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
      or ( select public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = purchase_order_items.purchase_order_id
         and p.organization_id = purchase_order_items.organization_id
         and (
           ( select public.has_org_role(purchase_order_items.organization_id, 'manager') )
           or p.destination_location_id is null
           or exists (
             select 1
               from public.locations l
              where l.id = p.destination_location_id
                and (
                  l.warehouse_id is null
                  or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
                )
           )
         )
    )
  );

-- ═══ 5. Comments ════════════════════════════════════════════════════════════
comment on policy purchase_orders_insert on public.purchase_orders is
  'A new purchase order needs a manager or purchase_orders:manage, purchase_orders:read in the organization, below manager a destination in a warehouse the caller may change (user_can_access_warehouse write: staff assigned to it, never a viewer; none, or a place with no warehouse, also passes, as in purchase_orders_select), and the 0203-0205 organization checks (0491). Reads go by purchase_orders_select alone.';
comment on policy purchase_orders_update on public.purchase_orders is
  'The same rule as purchase_orders_insert on the row before (USING) and after (WITH CHECK) the change (0491). No FOR ALL policy: none widens purchase_orders_select. DELETE is revoked (0360).';
comment on policy purchase_order_items_insert on public.purchase_order_items is
  'A manager or purchase_orders:manage, and the parent purchase order readable by the caller (the EXISTS reads purchase_orders under the caller''s RLS) with, below manager, its destination in no warehouse or in one the caller may change (purchase_orders_update''s rule; 0491). tg_purchase_order_items_guard adds the draft, item and amount rules.';
comment on policy purchase_order_items_update on public.purchase_order_items is
  'As purchase_order_items_insert (0491). The guard refuses every API-role line update outside the receipt functions'' ledger flag.';
comment on policy purchase_order_items_delete on public.purchase_order_items is
  'As purchase_order_items_insert (0491). The guard allows removing lines only from a draft.';

-- ═══ 6. recurring_po_templates and po_attachments ═══════════════════════════
-- The daily run turns a due template into a purchase order as the owner and,
-- in send mode under its cap, places it, so a template is written under
-- purchase_orders_insert's rule: the floor, purchase_orders:read, the
-- organization checks (0273, all restated: ALTER POLICY replaces the whole
-- expression) and the write-level warehouse rule of purchase_orders_update,
-- on the row before and after. Template reads stay member-wide. An
-- attachment row follows its purchase order: the EXISTS reads purchase_orders
-- under the caller's row security (exactly purchase_orders_select); it also
-- carries 0211's organization check (purchase_order_in_org), so that is not
-- repeated.
alter policy recurring_po_templates_insert on public.recurring_po_templates
  with check (
    ( ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or ( select public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage') ) )
    and recurring_po_templates.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and ( select public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) )
    and ( select public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) )
    and (
      ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or recurring_po_templates.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = recurring_po_templates.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  );

alter policy recurring_po_templates_update on public.recurring_po_templates
  using (
    ( ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or ( select public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage') ) )
    and recurring_po_templates.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and (
      ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or recurring_po_templates.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = recurring_po_templates.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  )
  with check (
    ( ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or ( select public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage') ) )
    and recurring_po_templates.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and ( select public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) )
    and ( select public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) )
    and (
      ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or recurring_po_templates.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = recurring_po_templates.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  );

alter policy recurring_po_templates_delete on public.recurring_po_templates
  using (
    ( ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or ( select public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage') ) )
    and recurring_po_templates.organization_id in
          (select public.rls_orgs_with_permission('purchase_orders:read'))
    and (
      ( select public.has_org_role(recurring_po_templates.organization_id, 'manager') )
      or recurring_po_templates.destination_location_id is null
      or exists (
        select 1
          from public.locations l
         where l.id = recurring_po_templates.destination_location_id
           and (
             l.warehouse_id is null
             or public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write')
           )
      )
    )
  );

alter policy "po_attachments read" on public.po_attachments
  using (
    exists (
      select 1 from public.purchase_orders p
       where p.id = po_attachments.purchase_order_id
         and p.organization_id = po_attachments.organization_id
    )
  );

alter policy "po_attachments manage insert" on public.po_attachments
  with check (
    ( ( select public.has_org_role(po_attachments.organization_id, 'manager') )
      or ( select public.has_permission(po_attachments.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = po_attachments.purchase_order_id
         and p.organization_id = po_attachments.organization_id
    )
  );

alter policy "po_attachments manage delete" on public.po_attachments
  using (
    ( ( select public.has_org_role(po_attachments.organization_id, 'manager') )
      or ( select public.has_permission(po_attachments.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = po_attachments.purchase_order_id
         and p.organization_id = po_attachments.organization_id
    )
  );

-- ═══ 7. The destination guard on both tables, and the place-move guard ═══════
create trigger trg_po_destination_write_guard
  before insert or update of destination_location_id on public.purchase_orders
  for each row execute function public.tg_po_destination_write_guard();

create trigger trg_po_destination_write_guard
  before insert or update of destination_location_id on public.recurring_po_templates
  for each row execute function public.tg_po_destination_write_guard();

create trigger trg_location_warehouse_move_guard
  before update of warehouse_id on public.locations
  for each row execute function public.tg_location_warehouse_move_guard();

-- ═══ 8. Comments of the template and attachment policies ════════════════════
comment on policy recurring_po_templates_insert on public.recurring_po_templates is
  'A template is a standing purchase order (the daily run creates and may place it as the owner), so it is written under purchase_orders_insert''s rule (0491): a manager or purchase_orders:manage, purchase_orders:read, below manager a destination in a warehouse the caller may change (never a viewer''s; none, or a place with no warehouse, also passes), and the 0206/0273 organization checks. tg_po_destination_write_guard refuses a new destination outside them first, in words.';
comment on policy recurring_po_templates_update on public.recurring_po_templates is
  'As recurring_po_templates_insert, on the row before (USING: the floor, read and the warehouse rule) and after (WITH CHECK) the change (0491).';
comment on policy recurring_po_templates_delete on public.recurring_po_templates is
  'The floor, purchase_orders:read and the warehouse rule, as recurring_po_templates_update''s USING (0491).';
comment on policy "po_attachments read" on public.po_attachments is
  'An attachment row is read exactly when its purchase order is: the EXISTS reads purchase_orders under the caller''s RLS, so purchase_orders_select decides (0491).';
comment on policy "po_attachments manage insert" on public.po_attachments is
  'A manager or purchase_orders:manage, and the purchase order readable by the caller, which also keeps it in the row''s organization (0491).';
comment on policy "po_attachments manage delete" on public.po_attachments is
  'As po_attachments manage insert (0491).';

-- ═══ 9. The po-attachments bucket: the stored files follow it too ════════════
-- 0211's four policies, dropped and created again the way 0211 created them
-- (supautils lets this role manage policies on storage.objects). Each now asks
-- po_attachment_object_visible(name) first, so a name that is not a purchase
-- order's folder is refused before the floor's cast; the writes keep 0211's
-- floor on the organization folder. Last in the file, as in every migration
-- since 0375 (storage-policy-order.guard.test.ts): nothing after a
-- storage.objects policy may take another lock. The prelude already holds
-- every lock this file takes, so the order changes nothing when it runs.
drop policy "po-attachments read" on storage.objects;
drop policy "po-attachments manage write" on storage.objects;
drop policy "po-attachments manage update" on storage.objects;
drop policy "po-attachments manage delete" on storage.objects;

create policy "po-attachments read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'po-attachments'
    and public.po_attachment_object_visible(name)
  );

create policy "po-attachments manage write"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'po-attachments'
    and public.po_attachment_object_visible(name)
    and (
      ( select public.has_org_role((storage.foldername(name))[1]::uuid, 'manager') )
      or ( select public.has_permission((storage.foldername(name))[1]::uuid, 'purchase_orders:manage') )
    )
  );

create policy "po-attachments manage update"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'po-attachments'
    and public.po_attachment_object_visible(name)
    and (
      ( select public.has_org_role((storage.foldername(name))[1]::uuid, 'manager') )
      or ( select public.has_permission((storage.foldername(name))[1]::uuid, 'purchase_orders:manage') )
    )
  )
  with check (
    bucket_id = 'po-attachments'
    and public.po_attachment_object_visible(name)
    and (
      ( select public.has_org_role((storage.foldername(name))[1]::uuid, 'manager') )
      or ( select public.has_permission((storage.foldername(name))[1]::uuid, 'purchase_orders:manage') )
    )
  );

create policy "po-attachments manage delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'po-attachments'
    and public.po_attachment_object_visible(name)
    and (
      ( select public.has_org_role((storage.foldername(name))[1]::uuid, 'manager') )
      or ( select public.has_permission((storage.foldername(name))[1]::uuid, 'purchase_orders:manage') )
    )
  );

reset lock_timeout;
