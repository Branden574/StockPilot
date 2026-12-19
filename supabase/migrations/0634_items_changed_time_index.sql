-- 0634_items_changed_time_index.sql
--
-- Adds one index: public.inventory_items_org_changed_idx on
-- inventory_items (organization_id, updated_at). No column, row, function,
-- trigger, policy or privilege changes, and nothing is dropped or rewritten.
-- Nothing a person sees changes: the same rows come back, sooner.
--
-- ── WHY ───────────────────────────────────────────────────────────────────
-- Every changes-only sync of the phone (about once a minute per phone) runs
-- the removal read (apps/web/src/app/api/v1/mobile/snapshot/route.ts): the ids
-- of the organization's items, kits left out, changed at or after the phone's
-- cursor, INCLUDING removed and archived rows, because those are what tells
-- the phone to drop an item. PostgREST sends it as
--   select id from public.inventory_items
--    where organization_id = $1 and is_bundle = $2 and updated_at >= $3
--    order by id limit $4 offset $5
-- Every existing changed-time index on the table (0006:53
-- inventory_items_org_updated_idx; 0123:41 and 0123:60, the two item_type
-- ones) is partial on rows that are NOT removed (deleted_at is null, and the
-- first also status = 'active'), so none of them can answer a read that must
-- see removed and archived rows; the plan reads the whole table, every
-- organization's rows, and drops what does not match. That cost grows with the
-- table, not with the organization, and every phone pays it every minute.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   create index inventory_items_org_changed_idx
--     on public.inventory_items (organization_id, updated_at);
-- Not partial, on purpose. The kit flag reaches the database as a bound
-- parameter; a prepared statement may be run from a cached generic plan, and a
-- generic plan cannot use an index whose predicate is on that parameter (it was
-- measured to fall back to the primary key scan, 95 ms against 0.3 ms). A plain
-- index serves the read in both plan modes. Kits are about one row in 500, so
-- leaving them out of the index would save nothing worth the risk.
-- Ascending on updated_at: the read is a range from the cursor forward.
--
-- ── LOCK AND BUILD TIME ───────────────────────────────────────────────────
-- A plain CREATE INDEX takes a SHARE lock on inventory_items for the whole
-- build: reads go on, but every insert, update and delete on the table (stock
-- movements, receipts, edits, imports, phone writes) waits until it finishes.
-- It is not CONCURRENTLY because the CLI applies a migration inside one
-- transaction. That is acceptable only while the table is small: measured on a
-- local stack with made-up rows (about 200 bytes of table per row), the build
-- took about 66 ms at 200,000 rows and about 480 to 630 ms at 2,000,000 rows
-- (a 77 MB index on a 409 MB table), so writes to the table wait about that
-- long. CEILING FOR THE KIT AUTHOR: the kit step refuses to apply this file
-- when public.inventory_items holds more than 1,000,000 rows (about 0.3 s of
-- waiting here, leaving room for slower disks and wider rows) and then builds
-- the same index with CREATE INDEX CONCURRENTLY by hand (same name and
-- definition), outside a transaction. After that this file is a no-op,
-- because it only creates the index when it is missing.
-- lock_timeout 900ms bounds the wait for the lock itself (a long write in
-- flight makes this fail with 55P03 and nothing applied: run it again); it
-- does not bound the build, which holds the lock once it has it.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint items_changed_index_preflight, nothing applied): the table and
--      the two columns exist; an index of this name, if there is one, has the
--      definition below and is valid (a leftover invalid or different one
--      stops here instead of being skipped by IF NOT EXISTS).
--   1. The index (IF NOT EXISTS: a second run builds nothing) and its comment.
--   2. Post-check (55000, hint items_changed_index_postcheck): the index exists, is valid and
--      ready, and has the definition below.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: the second run passes the preflight, builds nothing, replaces the
-- comment with the same text and passes the post-check.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- Nothing depends on it; the web and the phone read the same rows with or
-- without it. After 0633 in number order.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre634$
declare
  v_bad text := '';
  r     record;
begin
  if to_regclass('public.inventory_items') is null then
    v_bad := v_bad || ' public.inventory_items missing;';
  else
    for r in
      select v.col
        from (values ('organization_id'), ('updated_at')) v(col)
       where not exists (
         select 1 from pg_attribute a
          where a.attrelid = 'public.inventory_items'::regclass
            and a.attname = v.col and not a.attisdropped)
    loop
      v_bad := v_bad || format(' public.inventory_items.%s missing;', r.col);
    end loop;
  end if;

  select pg_get_indexdef(i.indexrelid) as def, i.indisvalid as valid, i.indrelid
    into r
    from pg_class c join pg_index i on i.indexrelid = c.oid
   where c.oid = to_regclass('public.inventory_items_org_changed_idx');
  if found and (r.def is distinct from
        'CREATE INDEX inventory_items_org_changed_idx ON public.inventory_items USING btree (organization_id, updated_at)'
      or r.valid is not true) then
    v_bad := v_bad || format(' inventory_items_org_changed_idx exists but differs (%s, valid %s);', r.def, r.valid);
  end if;

  if v_bad <> '' then
    raise exception 'items_changed_index_preflight:%', v_bad using errcode = '55000', hint = 'items_changed_index_preflight';
  end if;
end
$pre634$;

-- ═══ 1. The index ═══════════════════════════════════════════════════════════
create index if not exists inventory_items_org_changed_idx
  on public.inventory_items (organization_id, updated_at);

comment on index public.inventory_items_org_changed_idx is
  'Serves the phone sync''s removal read: one organization''s items changed since a time, including removed and archived ones (the other updated_at indexes skip those rows). Not partial: a cached generic plan cannot use a predicate on the kit flag.';

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $post634$
declare
  v_bad text := '';
  r     record;
begin
  select pg_get_indexdef(i.indexrelid) as def, i.indisvalid as valid, i.indisready as ready
    into r
    from pg_index i
   where i.indexrelid = to_regclass('public.inventory_items_org_changed_idx');
  if not found then
    v_bad := v_bad || ' inventory_items_org_changed_idx missing;';
  elsif r.def is distinct from
        'CREATE INDEX inventory_items_org_changed_idx ON public.inventory_items USING btree (organization_id, updated_at)'
        or r.valid is not true or r.ready is not true then
    v_bad := v_bad || format(' inventory_items_org_changed_idx is not as intended (%s, valid %s, ready %s);', r.def, r.valid, r.ready);
  end if;
  if v_bad <> '' then
    raise exception 'items_changed_index_postcheck:%', v_bad using errcode = '55000', hint = 'items_changed_index_postcheck';
  end if;
end
$post634$;

reset lock_timeout;
