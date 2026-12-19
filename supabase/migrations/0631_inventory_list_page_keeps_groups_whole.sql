-- 0631_inventory_list_page_keeps_groups_whole.sql
-- F11-6 step (a): the function and the helper only. No table, column, index, trigger or policy is created or
-- changed (the display group members row security policy is NOT touched here: its own finding, its own migration).
-- Two modes, ONE function (ceiling 10,000 rows of the filtered set, measured; see the constants in the body):
--   "units"  up to the ceiling: display groups, SKU families and size runs stay whole (the rule below).
--   "plain"  above it: rows in the chosen sort order with id as the tie-break, each row its own unit (unit null),
--            the same cursor contract. No unit logic runs, so nothing is cut at any size. The client groups what it
--            has loaded and must not claim a group is complete (a group can gain members as more rows load).
-- The first page (no cursor) chooses the mode from the size of the filtered set; the cursor carries it. A unit-mode
-- cursor is refused (22023, hint start_again) when the filtered set has grown past the bound of 15,000 rows.
--
-- In plain mode a page is least(p_units, p_rows) rows. The total is an exact count of the filtered set in both modes.
-- THE CEILING AND THE BOUND are named constants in the body (v_ceiling 10000, v_bound 15000), measured on two seeded
-- mixes at exactly the ceiling (DK/f11/keyset/MEASURE.md, build ruling). The web and the phone read the ceiling from
-- the answer, never from their own copy.
--
-- A group-aware PAGE of the Items or Books list, read by one SECURITY INVOKER function, for lists too big
-- to hold whole (today the phone stops at 1,000 rows and the web plans a page only up to 2,000).
--
-- public.inventory_list_page(p_organization_id, p_view, p_filters, p_sort, p_cursor, p_units, p_rows)
--   returns jsonb: {"total": <rows of the filtered set>, "next": <opaque cursor or null>,
--                   "rows": [{"id": <uuid>, "unit": <unit key or null>}, ...],
--                   "mode": "units" | "plain", "ceiling": 10000}
--
-- It returns ids in unit order, each row's unit key, the row total of the filtered set and the next cursor.
-- Never an item row, never a stock number: the caller reads the full rows by id under its own policies.
--
-- THE UNIT RULE equals packages/core/src/inventory/display-units.ts makeDisplayUnitKeyer, over the filtered
-- set F (every row the caller may read that the filters keep):
--   E  an explicit display group (item_display_group_members) when 2 or more of its records are in F;
--   K  else the same raw non-blank SKU when 2 or more unclaimed records share it (blank means empty after
--      the JavaScript trim; the key is the raw SKU, never trimmed);
--   R  else (Items only) the stored product group (inventory_items.group_id), or failing that the size-run
--      key from the name (public.inventory_size_run_key), when 2 or more unclaimed, non-K records share it;
--   otherwise a single row (unit key null).
-- A unit sits at the position of its best-ranked member under (sort column, id). A page is the next
-- p_units units after the cursor, packed like the web's runAwarePages: the page closes BEFORE a unit that
-- would take it past p_rows rows; a unit larger than p_rows comes alone and its members are paged by id.
-- NOT A SNAPSHOT: a row edited between two pages can move across the cursor; the client drops a unit or id
-- it already shows; a refresh starts over.
--
-- p_filters: the keys of inventory_list_value (0470), same meaning, plus two for the phone's own rules:
--   search_words     text[]   1 to 8 words, each 1 to 120 characters with no whitespace; EVERY word must
--                             match name, sku or barcode (ILIKE '%word%'; a '*' means '%' as PostgREST reads
--                             it today); a word longer than 120 is cut at 120
--   low_stock_phone  boolean  true: reorder_point > 0 and 0 < quantity_on_hand <= reorder_point (the phone's
--                             "Low"; the web's is_low_stock also holds out-of-stock rows and is unchanged)
-- p_view 'items' (item_type product, rentals out, size runs on) or 'books' (item_type book, rentals out,
-- size runs off). p_sort: updated_desc updated_asc name_asc name_desc qty_desc qty_asc sku_asc sku_desc,
-- ties by id ascending. p_cursor: null, or the 'next' of the previous call for the SAME view, sort and
-- filters (opaque, versioned, unsigned; nothing in it widens anything: organization, scope, filters and row
-- security come from this call and the session). p_units 1..500 (default 50), p_rows 1..1000 (default 300,
-- RULING 7). Every malformed input is refused 22023.
--
-- SECURITY INVOKER, search_path '', static statements only (no dynamic SQL). The organization argument is only
-- a filter: row security decides what the caller sees. EXECUTE for authenticated only.

set lock_timeout = '900ms';

-- === 0. Preflight ===========================================================
-- Catalog reads only. A second run, or a database that lacks what the page function reads, is refused with
-- nothing applied (the plain "create function" below would refuse a second run too, but later and in its own words).
do $pre631$
declare
  v_bad text := '';
begin
  if to_regprocedure('public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)') is not null then
    v_bad := v_bad || ' public.inventory_list_page already exists;';
  end if;
  if to_regprocedure('public.inventory_size_run_key(text)') is not null then
    v_bad := v_bad || ' public.inventory_size_run_key already exists;';
  end if;
  if to_regclass('public.inventory_items') is null then
    v_bad := v_bad || ' public.inventory_items is missing;';
  end if;
  if to_regclass('public.item_display_group_members') is null then
    v_bad := v_bad || ' public.item_display_group_members is missing;';
  end if;
  if to_regprocedure('public.is_low_stock(public.inventory_items)') is null then
    v_bad := v_bad || ' public.is_low_stock(public.inventory_items) is missing;';
  end if;
  if v_bad <> '' then
    raise exception 'f11_6_preflight:%', v_bad
      using errcode = '55000', hint = 'f11_6_preflight';
  end if;
end
$pre631$;

-- ---------------------------------------------------------------------------------------------------------
-- The size-run key of a name: sizeRunStyleKey in packages/core/src/inventory/size-run.ts, character for
-- character. search_path pinned to the empty string (every name below is schema-qualified), a plain string body (the security invariants refuse an SQL-standard body and an unpinned path).
--   JavaScript \s and trim() are exactly: tab, LF, VT, FF, CR, space, U+00A0, U+1680, U+2000-U+200A,
--   U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF. Postgres \s and btrim() are NOT (locale dependent and
--   space only), so the class is spelled out here and nowhere left to the locale.
--   JavaScript toLowerCase() is the full Unicode mapping; lower() is the database's per-character mapping:
--   the two differences found (capital I with dot above, final sigma) are mapped by hand below.
create function public.inventory_size_run_key(p_name text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $fn$
select case
  when p_name ~* '(?:[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*-[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*|[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+)(?:6XL|5XL|4XL|3XL|2XL|XXXXXL|XXXXL|XXXL|XXL|XL|XS|L|M|S)[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$'
  then pg_catalog.btrim(
         pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(
             pg_catalog.lower(
               pg_catalog.regexp_replace(
                 pg_catalog.replace(
                   pg_catalog.btrim(
                     pg_catalog.regexp_replace(
                       p_name,
                       '(?:[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*-[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*|[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+)(?:6XL|5XL|4XL|3XL|2XL|XXXXXL|XXXXL|XXXL|XXL|XL|XS|L|M|S)[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$',
                       '', 'i'),
                     E'\t\n\x0b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'),
                   E'\u0130', E'i\u0307'),
                 '([[:alpha:]])\u03a3(?![[:alpha:]])', E'\\1\u03c2', 'g')),
             '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+', ' ', 'g'),
           '^ +| +$', '', 'g'),
         ' ')
end
$fn$;

comment on function public.inventory_size_run_key(text) is
  'The size-run key of an item name (0631): the same text as sizeRunStyleKey in packages/core size-run.ts (null when the name has no trailing size token; the empty string when nothing is left of it). Used by inventory_list_page; pure.';

revoke all on function public.inventory_size_run_key(text) from public, anon, authenticated, service_role;
grant execute on function public.inventory_size_run_key(text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
create function public.inventory_list_page(
  p_organization_id uuid,
  p_view text,
  p_filters jsonb default '{}'::jsonb,
  p_sort text default 'updated_desc',
  p_cursor text default null,
  p_units integer default 50,
  p_rows integer default 300
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
-- Every call is planned for its own filter values. A plpgsql statement switches to a reused generic plan after five
-- calls on a connection (measured: 32 ms a page became 66 ms on the sixth), and the filter text only folds with the
-- values known.
set plan_cache_mode = 'force_custom_plan'
as $$
declare
  v_key text;
  v_value jsonb;
  v_element jsonb;
  v_max integer;
  v_warehouse_ids uuid[];
  v_category_grants uuid[];
  v_status text;
  v_auto_archived boolean;
  v_awaiting boolean;
  v_search text;
  v_isbn text[];
  v_barcode text;
  v_rack_number text;
  v_rack_row text;
  v_rack_label text;
  v_rack_keys text;
  v_category_ids uuid[];
  v_location_ids uuid[];
  v_supplier_ids uuid[];
  v_charter_ids uuid[];
  v_charter_generic boolean;
  v_out_of_stock boolean;
  v_has_unit_cost boolean;
  v_low_stock boolean;
  v_low_phone boolean;
  v_item_types text[];
  v_exclude_bundles boolean;
  v_order_catalog_visible boolean;
  v_is_rental boolean;
  v_created_since timestamptz;
  v_created_until timestamptz;
  v_updated_since timestamptz;
  v_updated_until timestamptz;
  v_ids uuid[];
  v_words text[];
  v_item_type text;
  v_runs boolean;
  -- the cursor
  v_cur jsonb;
  v_c_txt text;
  v_c_ts timestamptz;
  v_c_num numeric;
  v_c_id uuid;
  v_c_m uuid;
  v_has_cursor boolean := false;
  -- the answer
  v_total bigint;
  v_rows jsonb;
  v_more boolean;
  v_head_kt text;
  v_head_id uuid;
  v_ov_more boolean;
  v_last_m uuid;
  v_next text;
  v_next_json jsonb;
  -- the mode: 'u' (unit mode: whole display groups, SKU families and size runs stay whole) up to the ceiling,
  -- 'p' (plain mode: rows in sort order, each its own unit) above it. NAMED CONSTANTS (F11-6 ruling, measured):
  v_ceiling constant integer := 10000;   -- largest filtered set the unit mode answers on a first page
  v_bound constant integer := 15000;     -- a unit-mode cursor is refused when the filtered set grew past this
  v_mode text;
  v_cmode text;
  v_n integer;
  v_lim integer;
  v_page integer;
begin
  if p_organization_id is null then
    raise exception 'inventory_list_page: an organization is required' using errcode = '22023';
  end if;
  if p_view is null or p_view not in ('items', 'books') then
    raise exception 'inventory_list_page: the view must be items or books' using errcode = '22023';
  end if;
  if p_sort is null or p_sort not in ('updated_desc', 'updated_asc', 'name_asc', 'name_desc',
                                      'qty_desc', 'qty_asc', 'sku_asc', 'sku_desc') then
    raise exception 'inventory_list_page: that sort is not offered' using errcode = '22023';
  end if;
  if p_units is null or p_units < 1 or p_units > 500 then
    raise exception 'inventory_list_page: p_units must be 1 to 500' using errcode = '22023';
  end if;
  if p_rows is null or p_rows < 1 or p_rows > 1000 then
    raise exception 'inventory_list_page: p_rows must be 1 to 1000' using errcode = '22023';
  end if;
  if p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'inventory_list_page: the filters must be a JSON object' using errcode = '22023';
  end if;

  v_item_type := case p_view when 'books' then 'book' else 'product' end;
  v_runs := p_view = 'items';

  -- Every filter key checked against its type before anything is read.
  for v_key, v_value in select e.key, e.value from jsonb_each(p_filters) e loop
    if v_key in ('warehouse_ids', 'category_grants', 'category_ids', 'location_ids',
                 'supplier_ids', 'charter_ids', 'ids') then
      if jsonb_typeof(v_value) <> 'array'
         or jsonb_array_length(v_value) < 1 or jsonb_array_length(v_value) > 1000 then
        raise exception 'inventory_list_page: % must be a list of 1 to 1000 ids', v_key
          using errcode = '22023';
      end if;
      for v_element in select a.value from jsonb_array_elements(v_value) a loop
        if jsonb_typeof(v_element) <> 'string'
           or not pg_catalog.pg_input_is_valid(v_element #>> '{}', 'uuid') then
          raise exception 'inventory_list_page: % holds a value that is not an id', v_key
            using errcode = '22023';
        end if;
      end loop;
    elsif v_key in ('item_types', 'search_isbn_variants', 'search_words') then
      v_max := case v_key when 'item_types' then 10 when 'search_words' then 8 else 20 end;
      if jsonb_typeof(v_value) <> 'array'
         or jsonb_array_length(v_value) < 1 or jsonb_array_length(v_value) > v_max then
        raise exception 'inventory_list_page: % must be a list of 1 to % values', v_key, v_max
          using errcode = '22023';
      end if;
      for v_element in select a.value from jsonb_array_elements(v_value) a loop
        if jsonb_typeof(v_element) <> 'string'
           or (v_key = 'item_types'
               and char_length(v_element #>> '{}') not between 1 and 32)
           or (v_key = 'search_isbn_variants'
               and (v_element #>> '{}') !~ '^([0-9X]{10}|[0-9X]{13})$')
           or (v_key = 'search_words'
               and (char_length(v_element #>> '{}') < 1
                    or (v_element #>> '{}') ~ '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')) then
          raise exception 'inventory_list_page: % holds a value it does not accept', v_key
            using errcode = '22023';
        end if;
      end loop;
    elsif v_key in ('auto_archived', 'awaiting_first_receipt', 'charter_generic',
                    'out_of_stock', 'has_unit_cost', 'low_stock', 'low_stock_phone', 'exclude_bundles',
                    'order_catalog_visible', 'is_rental') then
      if jsonb_typeof(v_value) <> 'boolean' then
        raise exception 'inventory_list_page: % must be true or false', v_key
          using errcode = '22023';
      end if;
    elsif v_key in ('status', 'search', 'barcode') then
      v_max := case v_key when 'status' then 32 when 'search' then 120 else 4096 end;
      if jsonb_typeof(v_value) <> 'string'
         or char_length(v_value #>> '{}') not between 1 and v_max then
        raise exception 'inventory_list_page: % must be text of 1 to % characters', v_key, v_max
          using errcode = '22023';
      end if;
    elsif v_key in ('created_since', 'created_until', 'updated_since', 'updated_until') then
      if jsonb_typeof(v_value) <> 'string'
         or char_length(v_value #>> '{}') not between 1 and 64
         or not pg_catalog.pg_input_is_valid(v_value #>> '{}', 'timestamptz') then
        raise exception 'inventory_list_page: % must be a timestamp', v_key
          using errcode = '22023';
      end if;
    elsif v_key = 'rack' then
      if jsonb_typeof(v_value) <> 'object'
         or exists (select 1 from jsonb_object_keys(v_value) k
                     where k not in ('number', 'row', 'label', 'keys'))
         or jsonb_typeof(v_value -> 'number') is distinct from 'string'
         or (v_value ->> 'number') !~ '^[A-Za-z0-9-]{1,40}$'
         or jsonb_typeof(v_value -> 'label') is distinct from 'string'
         or (v_value ->> 'label') !~ '^[A-Za-z0-9-]{1,40}$'
         or coalesce(jsonb_typeof(v_value -> 'row'), 'null') not in ('string', 'null')
         or (jsonb_typeof(v_value -> 'row') = 'string'
             and (v_value ->> 'row') !~ '^[A-Za-z0-9-]{1,40}$')
         or jsonb_typeof(v_value -> 'keys') is distinct from 'string'
         or (v_value ->> 'keys') not in ('item', 'book', 'by_type') then
        raise exception 'inventory_list_page: rack must be {number, row, label, keys} as the list sends it'
          using errcode = '22023';
      end if;
    else
      raise exception 'inventory_list_page: unknown filter %', v_key using errcode = '22023';
    end if;
  end loop;

  if p_filters ? 'search_isbn_variants' and not p_filters ? 'search' then
    raise exception 'inventory_list_page: search_isbn_variants is only read with search'
      using errcode = '22023';
  end if;

  if p_filters ? 'warehouse_ids' then
    v_warehouse_ids := array(select jsonb_array_elements_text(p_filters -> 'warehouse_ids'))::uuid[];
  end if;
  if p_filters ? 'category_grants' then
    v_category_grants := array(select jsonb_array_elements_text(p_filters -> 'category_grants'))::uuid[];
  end if;
  if p_filters ? 'category_ids' then
    v_category_ids := array(select jsonb_array_elements_text(p_filters -> 'category_ids'))::uuid[];
  end if;
  if p_filters ? 'location_ids' then
    v_location_ids := array(select jsonb_array_elements_text(p_filters -> 'location_ids'))::uuid[];
  end if;
  if p_filters ? 'supplier_ids' then
    v_supplier_ids := array(select jsonb_array_elements_text(p_filters -> 'supplier_ids'))::uuid[];
  end if;
  if p_filters ? 'charter_ids' then
    v_charter_ids := array(select jsonb_array_elements_text(p_filters -> 'charter_ids'))::uuid[];
  end if;
  if p_filters ? 'ids' then
    v_ids := array(select jsonb_array_elements_text(p_filters -> 'ids'))::uuid[];
  end if;
  if p_filters ? 'item_types' then
    v_item_types := array(select jsonb_array_elements_text(p_filters -> 'item_types'));
  end if;
  if p_filters ? 'search_isbn_variants' then
    v_isbn := array(select jsonb_array_elements_text(p_filters -> 'search_isbn_variants'));
  end if;
  if p_filters ? 'search_words' then
    -- cut at 120 characters; a '*' is a '%' as PostgREST reads the phone's request today
    v_words := array(select '%' || replace(left(w, 120), '*', '%') || '%'
                       from jsonb_array_elements_text(p_filters -> 'search_words') w);
  end if;
  v_status := p_filters ->> 'status';
  v_auto_archived := (p_filters ->> 'auto_archived')::boolean;
  v_awaiting := (p_filters ->> 'awaiting_first_receipt')::boolean;
  v_search := p_filters ->> 'search';
  v_barcode := p_filters ->> 'barcode';
  v_rack_number := p_filters #>> '{rack,number}';
  v_rack_row := p_filters #>> '{rack,row}';
  v_rack_label := p_filters #>> '{rack,label}';
  v_rack_keys := p_filters #>> '{rack,keys}';
  v_charter_generic := coalesce((p_filters ->> 'charter_generic')::boolean, false);
  v_out_of_stock := coalesce((p_filters ->> 'out_of_stock')::boolean, false);
  v_has_unit_cost := coalesce((p_filters ->> 'has_unit_cost')::boolean, false);
  v_low_stock := coalesce((p_filters ->> 'low_stock')::boolean, false);
  v_low_phone := coalesce((p_filters ->> 'low_stock_phone')::boolean, false);
  v_exclude_bundles := coalesce((p_filters ->> 'exclude_bundles')::boolean, false);
  v_order_catalog_visible := (p_filters ->> 'order_catalog_visible')::boolean;
  v_is_rental := (p_filters ->> 'is_rental')::boolean;
  v_created_since := (p_filters ->> 'created_since')::timestamptz;
  v_created_until := (p_filters ->> 'created_until')::timestamptz;
  v_updated_since := (p_filters ->> 'updated_since')::timestamptz;
  v_updated_until := (p_filters ->> 'updated_until')::timestamptz;

  -- The cursor: base64url of {"v":1,"s":<sort>,"k":[<head value as text>,<head id>],"m":<last member id>}.
  -- Checked completely before it is used; it can only move the start inside the sort the caller asked for.
  if p_cursor is not null then
    if char_length(p_cursor) > 1024 or p_cursor !~ '^[A-Za-z0-9_-]+$' then
      raise exception 'inventory_list_page: the cursor is not one this function made' using errcode = '22023';
    end if;
    begin
      v_cur := pg_catalog.convert_from(
                 pg_catalog.decode(translate(p_cursor, '-_', '+/')
                                   || repeat('=', (4 - char_length(p_cursor) % 4) % 4), 'base64'),
                 'UTF8')::jsonb;
    exception when others then
      raise exception 'inventory_list_page: the cursor is not one this function made' using errcode = '22023';
    end;
    if jsonb_typeof(v_cur) is distinct from 'object'
       or exists (select 1 from jsonb_object_keys(v_cur) k where k not in ('v', 'md', 's', 'k', 'm'))
       or v_cur -> 'v' is distinct from to_jsonb(1)
       or jsonb_typeof(v_cur -> 'md') is distinct from 'string'
       or (v_cur ->> 'md') not in ('u', 'p')
       or ((v_cur ->> 'md') = 'p' and v_cur ? 'm')
       or jsonb_typeof(v_cur -> 's') is distinct from 'string'
       or (v_cur ->> 's') <> p_sort
       or jsonb_typeof(v_cur -> 'k') is distinct from 'array'
       or jsonb_array_length(v_cur -> 'k') <> 2
       or jsonb_typeof(v_cur -> 'k' -> 0) is distinct from 'string'
       or jsonb_typeof(v_cur -> 'k' -> 1) is distinct from 'string'
       or char_length(v_cur #>> '{k,0}') not between 1 and 600
       or not pg_catalog.pg_input_is_valid(v_cur #>> '{k,1}', 'uuid')
       or (v_cur ? 'm' and (jsonb_typeof(v_cur -> 'm') is distinct from 'string'
                            or not pg_catalog.pg_input_is_valid(v_cur ->> 'm', 'uuid')))
       or (p_sort like 'updated%'
           and not pg_catalog.pg_input_is_valid(v_cur #>> '{k,0}', 'timestamptz'))
       or (p_sort like 'qty%'
           and not pg_catalog.pg_input_is_valid(v_cur #>> '{k,0}', 'numeric')) then
      raise exception 'inventory_list_page: the cursor does not belong to this request' using errcode = '22023';
    end if;
    v_has_cursor := true;
    v_cmode := v_cur ->> 'md';
    v_c_txt := v_cur #>> '{k,0}';
    v_c_id := (v_cur #>> '{k,1}')::uuid;
    v_c_m := (v_cur ->> 'm')::uuid;
    if p_sort like 'updated%' then v_c_ts := v_c_txt::timestamptz; end if;
    if p_sort like 'qty%' then v_c_num := v_c_txt::numeric; end if;
  end if;

  -- THE MODE. The first page (no cursor) chooses it from the size of the filtered set, counted up to the ceiling
  -- plus one; the cursor carries it, so a walk keeps one mode or restarts. A unit-mode cursor is refused when the
  -- filtered set has grown past the bound (the client starts again from the top): a forged or old cursor cannot
  -- force the unit logic onto a list far over the ceiling. The bounded count reads at most bound + 1 rows.
  if v_has_cursor and v_cmode = 'p' then
    v_mode := 'p';
  else
    v_lim := case when v_has_cursor then v_bound + 1 else v_ceiling + 1 end;
    select count(*) into v_n
      from (select 1
              from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
             limit v_lim) bounded;
    if v_has_cursor then
      if v_n > v_bound then
        raise exception 'inventory_list_page: the list has grown past what this cursor was made for'
          using errcode = '22023', hint = 'start_again';
      end if;
      v_mode := 'u';
    else
      v_mode := case when v_n > v_ceiling then 'p' else 'u' end;
    end if;
  end if;

  if v_mode = 'u' then
  with
  f as materialized (
    select i.id, case when p_sort in ('name_asc', 'name_desc') then i.name end as name, i.sku,
           case when p_sort like 'qty%' then i.quantity_on_hand end as qty,
           case when p_sort like 'updated%' then i.updated_at end as upd,
           m.group_id as dg,
           case when v_runs and i.group_id is not null then 'group:' || i.group_id::text when v_runs then case when pg_catalog.lower(pg_catalog.right(pg_catalog.rtrim(i.name, E'\t\n\x0b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'), 1)) in ('l', 'm', 's') then public.inventory_size_run_key(i.name) end end as rk0
      from public.inventory_items i
      left join public.item_display_group_members m
        on m.item_id = i.id and m.organization_id = p_organization_id
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
  ),
  -- E: display groups with 2 or more records in F
  fd as (select dg from f where dg is not null group by dg having count(*) >= 2),
  a as (
    select f.*,
           (f.dg is not null and f.dg in (select dg from fd)) as cl,
           (f.sku is not null
            and pg_catalog.btrim(f.sku, E'\t\n\x0b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff') <> '') as sk_ok
      from f
  ),
  -- K: the same raw non-blank SKU among records no formed group claims
  sk as (select sku from a where not cl and sk_ok group by sku having count(*) >= 2),
  b as (select a.*, (not a.cl and a.sk_ok and a.sku in (select sku from sk)) as in_sku from a),
  -- R: the stored product group, else the size-run key of the name, among the rest (Items only)
  c as (
    select b.*,
           case when v_runs and not b.cl and not b.in_sku
                then nullif(b.rk0, '')
           end as rkey
      from b
  ),
  rk as (select rkey from c where rkey is not null group by rkey having count(*) >= 2),
  d as (
    select c.id, c.name, c.sku, c.qty, c.upd,
           case when c.cl then 'grp:' || c.dg::text
                when c.in_sku then 'sku:' || c.sku
                when c.rkey is not null and c.rkey in (select rkey from rk) then 'run:' || c.rkey
           end as ukey
      from c
  ),
  -- positions in the caller's sort (ties by id ascending) and "at or before the cursor"
  e as (
    select d.id, d.ukey,
           row_number() over (
             order by case p_sort when 'name_asc' then d.name end asc,
                      case p_sort when 'name_desc' then d.name end desc,
                      case p_sort when 'sku_asc' then d.sku end asc,
                      case p_sort when 'sku_desc' then d.sku end desc,
                      case p_sort when 'updated_asc' then d.upd end asc,
                      case p_sort when 'updated_desc' then d.upd end desc,
                      case p_sort when 'qty_asc' then d.qty end asc,
                      case p_sort when 'qty_desc' then d.qty end desc,
                      d.id asc) as pos,
           coalesce(case p_sort
             when 'updated_desc' then d.upd > v_c_ts or (d.upd = v_c_ts and d.id <= v_c_id)
             when 'updated_asc' then d.upd < v_c_ts or (d.upd = v_c_ts and d.id <= v_c_id)
             when 'name_asc' then d.name < v_c_txt or (d.name = v_c_txt and d.id <= v_c_id)
             when 'name_desc' then d.name > v_c_txt or (d.name = v_c_txt and d.id <= v_c_id)
             when 'sku_asc' then d.sku < v_c_txt or (d.sku = v_c_txt and d.id <= v_c_id)
             when 'sku_desc' then d.sku > v_c_txt or (d.sku = v_c_txt and d.id <= v_c_id)
             when 'qty_asc' then d.qty < v_c_num or (d.qty = v_c_num and d.id <= v_c_id)
             when 'qty_desc' then d.qty > v_c_num or (d.qty = v_c_num and d.id <= v_c_id)
           end, false) as le
      from d
  ),
  -- the units: one per key, singles by their own id; head = best-ranked member
  g as (
    select coalesce(e.ukey, e.id::text) as g, min(e.pos) as hp, count(*) as n, bool_or(e.le) as le_any
      from e group by 1
  ),
  -- a continuation of a unit larger than the row budget: the unit of the cursor's head row
  cg as (select coalesce(e.ukey, e.id::text) as g from e where v_c_m is not null and e.id = v_c_id),
  cand as (
    select g.g, g.hp, g.n
      from g
     where case when exists (select 1 from cg) then g.g = (select cg.g from cg) else not g.le_any end
     order by g.hp
     limit p_units + 1
  ),
  cum as (
    select cand.*, sum(cand.n) over (order by cand.hp) as cr, row_number() over (order by cand.hp) as k
      from cand
  ),
  pg as (
    select cum.g, cum.hp, cum.n, cum.k, (cum.n > p_rows or exists (select 1 from cg)) as ov
      from cum
     where cum.k <= p_units and (cum.k = 1 or cum.cr <= p_rows)
  ),
  mem0 as (
    select e.id, e.ukey, e.pos, pg.k, pg.ov
      from e join pg on coalesce(e.ukey, e.id::text) = pg.g
     where not pg.ov or e.id > coalesce(v_c_m, '00000000-0000-0000-0000-000000000000'::uuid)
  ),
  mem as (
    select mem0.*, row_number() over (partition by mem0.k order by case when mem0.ov then 0 else mem0.pos end,
                                      mem0.id) as rn
      from mem0
  ),
  emit as (select * from mem where not ov or rn <= p_rows),
  lastu as (select pg.g, pg.hp, pg.ov from pg order by pg.k desc limit 1)
  select (select coalesce(sum(g.n), 0) from g),
         coalesce((select jsonb_agg(jsonb_build_object('id', emit.id, 'unit', emit.ukey)
                                    order by emit.k, case when emit.ov then 0 else emit.pos end, emit.id)
                     from emit), '[]'::jsonb),
         case when exists (select 1 from cg)
              then exists (select 1 from g where not g.le_any)
              else (select count(*) from cand) > (select count(*) from pg) end,
         null::text,
         (select e.id from e, lastu where e.pos = lastu.hp),
         coalesce((select lastu.ov from lastu), false)
         and exists (select 1 from mem, lastu
                      where mem.id > (select (array_agg(emit.id order by emit.id desc))[1] from emit) and mem.k = 1),
         (select (array_agg(emit.id order by emit.id desc))[1] from emit where emit.ov)
    into v_total, v_rows, v_more, v_head_kt, v_head_id, v_ov_more, v_last_m;

  if v_head_id is not null then
    select case p_sort when 'updated_desc' then i.updated_at::text when 'updated_asc' then i.updated_at::text
                       when 'name_asc' then i.name when 'name_desc' then i.name
                       when 'sku_asc' then i.sku when 'sku_desc' then i.sku
                       else i.quantity_on_hand::text end
      into v_head_kt from public.inventory_items i where i.id = v_head_id;
  end if;

  if v_ov_more then
    v_next_json := jsonb_build_object('v', 1, 'md', 'u', 's', p_sort, 'k', jsonb_build_array(v_head_kt, v_head_id),
                                      'm', v_last_m);
  elsif v_more then
    v_next_json := jsonb_build_object('v', 1, 'md', 'u', 's', p_sort, 'k', jsonb_build_array(v_head_kt, v_head_id));
  end if;
  if v_next_json is not null then
    v_next := translate(rtrim(pg_catalog.encode(pg_catalog.convert_to(v_next_json::text, 'UTF8'), 'base64'), '='),
                        '+/' || E'\n', '-_');
  end if;

  else
    -- PLAIN MODE: rows in the chosen sort order (ties by id ascending), each row its own unit (unit null), the
    -- same cursor contract (the last row's sort value and id). No unit logic runs. The total is an exact count of
    -- the filtered set. One static query per sort so each can use the item list's existing indexes.
    v_page := least(p_units, p_rows);
    v_lim := v_page + 1;
    select count(*) into v_total
      from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
;
    if p_sort = 'updated_desc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.updated_at::text as kt, row_number() over (order by i.updated_at desc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.updated_at < v_c_ts or (i.updated_at = v_c_ts and i.id > v_c_id)))
               order by i.updated_at desc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'updated_asc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.updated_at::text as kt, row_number() over (order by i.updated_at asc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.updated_at > v_c_ts or (i.updated_at = v_c_ts and i.id > v_c_id)))
               order by i.updated_at asc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'name_asc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.name as kt, row_number() over (order by i.name asc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.name > v_c_txt or (i.name = v_c_txt and i.id > v_c_id)))
               order by i.name asc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'name_desc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.name as kt, row_number() over (order by i.name desc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.name < v_c_txt or (i.name = v_c_txt and i.id > v_c_id)))
               order by i.name desc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'sku_asc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.sku as kt, row_number() over (order by i.sku asc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.sku > v_c_txt or (i.sku = v_c_txt and i.id > v_c_id)))
               order by i.sku asc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'sku_desc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.sku as kt, row_number() over (order by i.sku desc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.sku < v_c_txt or (i.sku = v_c_txt and i.id > v_c_id)))
               order by i.sku desc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'qty_desc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.quantity_on_hand::text as kt, row_number() over (order by i.quantity_on_hand desc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.quantity_on_hand < v_c_num or (i.quantity_on_hand = v_c_num and i.id > v_c_id)))
               order by i.quantity_on_hand desc, i.id asc
               limit v_lim) q;
    elsif p_sort = 'qty_asc' then
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'unit', null::text) order by q.ord)
                        filter (where q.ord <= v_page), '[]'::jsonb),
             count(*) > v_page,
             (array_agg(q.kt order by q.ord) filter (where q.ord = v_page))[1],
             (array_agg(q.id order by q.ord) filter (where q.ord = v_page))[1]
        into v_rows, v_more, v_head_kt, v_head_id
        from (select i.id, i.quantity_on_hand::text as kt, row_number() over (order by i.quantity_on_hand asc, i.id asc) as ord
                from public.inventory_items i
-- FILTER-BEGIN
     where i.organization_id = p_organization_id
       and i.deleted_at is null
       and i.item_type = v_item_type
       and i.is_rental = false
       and (v_warehouse_ids is null or i.warehouse_id = any (v_warehouse_ids))
       and (v_category_grants is null or i.category_id = any (v_category_grants))
       and (v_status is null or i.status = v_status)
       and (v_auto_archived is null or i.auto_archived = v_auto_archived)
       and (v_awaiting is null or i.awaiting_first_receipt = v_awaiting)
       and (v_search is null
            or i.name ilike ('%' || v_search || '%')
            or i.sku ilike ('%' || v_search || '%')
            or i.barcode ilike ('%' || v_search || '%')
            or i.model_number ilike ('%' || v_search || '%')
            or i.barcode = any (v_isbn))
       and (v_words is null
            or (select bool_and(i.name ilike w or i.sku ilike w or i.barcode ilike w)
                  from unnest(v_words) w))
       and (v_barcode is null or i.barcode = v_barcode)
       and (v_rack_number is null
            or (v_rack_keys = 'by_type'
                and ((i.item_type = 'book'
                      and (case when v_rack_row is null
                                then i.custom_fields ->> 'book_rack_number' = v_rack_number
                                else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                      and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                                     or i.custom_fields ->> 'book_rack_number' = v_rack_label
                           end))
                     or (i.item_type <> 'book'
                         and (case when v_rack_row is null
                                   then i.custom_fields ->> 'rack_number' = v_rack_number
                                   else (i.custom_fields ->> 'rack_number' = v_rack_number
                                         and i.custom_fields ->> 'rack_row' = v_rack_row)
                                        or i.custom_fields ->> 'rack_number' = v_rack_label
                              end))))
            or (v_rack_keys = 'book'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'book_rack_number' = v_rack_number
                          else (i.custom_fields ->> 'book_rack_number' = v_rack_number
                                and i.custom_fields ->> 'book_rack_row' = v_rack_row)
                               or i.custom_fields ->> 'book_rack_number' = v_rack_label
                     end))
            or (v_rack_keys = 'item'
                and (case when v_rack_row is null
                          then i.custom_fields ->> 'rack_number' = v_rack_number
                          else (i.custom_fields ->> 'rack_number' = v_rack_number
                                and i.custom_fields ->> 'rack_row' = v_rack_row)
                               or i.custom_fields ->> 'rack_number' = v_rack_label
                     end)))
       and (v_category_ids is null or i.category_id = any (v_category_ids))
       and (v_location_ids is null or i.primary_location_id = any (v_location_ids))
       and (v_supplier_ids is null or i.supplier_id = any (v_supplier_ids))
       and ((v_charter_ids is null and not v_charter_generic)
            or (v_charter_generic and i.charter_id is null)
            or i.charter_id = any (v_charter_ids))
       and (not v_out_of_stock or i.quantity_on_hand <= 0)
       and (not v_has_unit_cost or i.unit_cost > 0)
       and (not v_low_stock or public.is_low_stock(i))
       and (not v_low_phone
            or (i.reorder_point > 0 and i.quantity_on_hand <= i.reorder_point and i.quantity_on_hand > 0))
       and (v_item_types is null or i.item_type = any (v_item_types))
       and (not v_exclude_bundles or i.is_bundle is not true)
       and (v_order_catalog_visible is null or i.order_catalog_visible = v_order_catalog_visible)
       and (v_is_rental is null or i.is_rental = v_is_rental)
       and (v_created_since is null or i.created_at >= v_created_since)
       and (v_created_until is null or i.created_at < v_created_until)
       and (v_updated_since is null or i.updated_at >= v_updated_since)
       and (v_updated_until is null or i.updated_at < v_updated_until)
       and (v_ids is null or i.id = any (v_ids))
       -- FILTER-END
                 and (not v_has_cursor or (i.quantity_on_hand > v_c_num or (i.quantity_on_hand = v_c_num and i.id > v_c_id)))
               order by i.quantity_on_hand asc, i.id asc
               limit v_lim) q;
    end if;
    if v_more then
      v_next_json := jsonb_build_object('v', 1, 'md', 'p', 's', p_sort, 'k', jsonb_build_array(v_head_kt, v_head_id));
    end if;
    if v_next_json is not null then
      v_next := translate(rtrim(pg_catalog.encode(pg_catalog.convert_to(v_next_json::text, 'UTF8'), 'base64'), '='),
                          '+/' || E'\n', '-_');
    end if;
  end if;

  return jsonb_build_object('mode', case v_mode when 'u' then 'units' else 'plain' end,
                            'ceiling', v_ceiling, 'total', v_total, 'next', to_jsonb(v_next),
                            'rows', v_rows);
end;
$$;

comment on function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) is
  'A group-aware page of the Items or Books list (0631): the filtered set in pages, in two modes. Up to 10,000 rows (unit mode) ids come in unit order with each row''s unit key; above that (plain mode) rows come in sort order, each its own unit. The answer names its mode, and carries the exact row total and the next cursor. SECURITY INVOKER: the caller''s row level security decides what is counted. Not a snapshot. authenticated may execute; anon and PUBLIC may not.';

revoke all on function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)
  to authenticated;

-- === Post-check ============================================================
-- Each of the two functions is as described, or the whole file is rolled back: INVOKER, the exact config,
-- the declared volatility, owner postgres, a comment, and an ACL of exactly postgres and authenticated.
do $post631$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_cfg, v.want_acl, v.want_vol, p.oid as poid, p.prosecdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as cfg,
           coalesce(p.proacl::text, '') as acl, p.provolatile::text as vol,
           pg_get_userbyid(p.proowner) as owner,
           pg_catalog.obj_description(p.oid, 'pg_proc') as cmt
      from (values
        ('public.inventory_size_run_key(text)',
         'search_path=""', '{postgres=X/postgres,authenticated=X/postgres}', 'i'),
        ('public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)',
         'search_path="";plan_cache_mode=force_custom_plan', '{postgres=X/postgres,authenticated=X/postgres}', 's')
      ) v(sig, want_cfg, want_acl, want_vol)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s is missing;', r.sig);
    elsif r.prosecdef or r.cfg <> r.want_cfg or r.acl <> r.want_acl
          or r.vol <> r.want_vol or r.owner <> 'postgres' or r.cmt is null then
      v_bad := v_bad || format(' %s is not as described (definer %s, config %s, acl %s, volatility %s, owner %s, comment %s);',
                               r.sig, r.prosecdef::text, r.cfg, r.acl, r.vol, r.owner, (r.cmt is not null)::text);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'f11_6_postcheck:%', v_bad
      using errcode = '55000', hint = 'f11_6_postcheck';
  end if;
end
$post631$;

reset lock_timeout;
