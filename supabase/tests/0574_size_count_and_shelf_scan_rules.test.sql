-- supabase/tests/0574_size_count_and_shelf_scan_rules.test.sql
-- Proves migration 0574 (size count and AI shelf scan write rules).
--
-- A size count is started, counted, changed and its training samples are
-- recorded by a staff member who holds stock:adjust while the Instant size
-- count module is on for the organization; a count of a warehouse is started
-- and counted by someone who may write in that warehouse; a training sample is
-- removed by a manager while the module is on. An AI shelf scan is recorded
-- and confirmed by its creator (or a manager) who holds stock:adjust while the
-- AI shelf scan module is on. Reads, every other rule, every grant and every
-- trigger are unchanged; the staff rank each rule asked for stays.
--
-- PART K  (K1-K8)    Kept working: every default role that writes today (owner,
--                    admin, manager, a live Act-as seat, staff, the service
--                    role), the manager of another organization in its own,
--                    and the real flows end to end.
-- PART G  (G1-G5)    The permission decides: a revoke for the person or for the
--                    role stops the writes; the staff rank stays in front of a
--                    grant.
-- PART R  (R1-R7)    Refused: viewers, a disabled account, an expired Act-as
--                    seat, a manager of another organization, a non-member,
--                    anon, the organization whose module is off, staff not
--                    assigned to the warehouse.
-- PART C  (C1-C8)    Names of another organization and of another person are
--                    refused; own ones land.
-- PART S  (S1-S3)    Reads are unchanged.
-- PART T  (T1-T9)    The rules as the catalog deparses them, helpers, triggers,
--                    grants, comments, defaults.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the statements
--                    the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X19)   Mutation controls: each term is the one that refuses
--                    (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace e11e0000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(70);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.cycle_count_ai_scans',
  'public.size_count_events',
  'public.size_count_sessions',
  'public.size_count_training_samples'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'e11e0000-0000-4000-8000-00000000000a\''
\set orgB  '\'e11e0000-0000-4000-8000-00000000000b\''
\set orgC  '\'e11e0000-0000-4000-8000-00000000000c\''
\set orgD  '\'e11e0000-0000-4000-8000-00000000000d\''
\set u_own '\'e11e0000-0000-4000-8000-0000000000a1\''
\set u_adm '\'e11e0000-0000-4000-8000-0000000000a2\''
\set u_m1  '\'e11e0000-0000-4000-8000-0000000000a3\''
\set u_mrv '\'e11e0000-0000-4000-8000-0000000000a4\''
\set u_s1  '\'e11e0000-0000-4000-8000-0000000000a5\''
\set u_s2  '\'e11e0000-0000-4000-8000-0000000000a6\''
\set u_s4  '\'e11e0000-0000-4000-8000-0000000000a7\''
\set u_v1  '\'e11e0000-0000-4000-8000-0000000000a8\''
\set u_vg  '\'e11e0000-0000-4000-8000-0000000000a9\''
\set u_dis '\'e11e0000-0000-4000-8000-0000000000aa\''
\set u_exp '\'e11e0000-0000-4000-8000-0000000000ab\''
\set u_liv '\'e11e0000-0000-4000-8000-0000000000ac\''
\set u_mb  '\'e11e0000-0000-4000-8000-0000000000b1\''
\set u_mc  '\'e11e0000-0000-4000-8000-0000000000c1\''
\set u_sc  '\'e11e0000-0000-4000-8000-0000000000c2\''
\set u_oc  '\'e11e0000-0000-4000-8000-0000000000c3\''
\set u_md  '\'e11e0000-0000-4000-8000-0000000000d1\''
\set u_sd  '\'e11e0000-0000-4000-8000-0000000000d2\''
\set u_vd  '\'e11e0000-0000-4000-8000-0000000000d3\''
\set u_od  '\'e11e0000-0000-4000-8000-0000000000d4\''
\set u_non '\'e11e0000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s11e.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_m1, :u_mrv, :u_s1, :u_s2, :u_s4, :u_v1, :u_vg, :u_dis, :u_exp, :u_liv,
                    :u_mb, :u_mc, :u_sc, :u_oc, :u_md, :u_sd, :u_vd, :u_od, :u_non]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S11E Org A', 's11e-org-a'), (:orgB, 'S11E Org B', 's11e-org-b'),
  (:orgC, 'S11E Org C', 's11e-org-c'), (:orgD, 'S11E Org D', 's11e-org-d');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_adm, 'admin', now()),   (:orgA, :u_m1, 'manager', now()),
  (:orgA, :u_mrv, 'manager', now()), (:orgA, :u_s1, 'staff', now()),    (:orgA, :u_s2, 'staff', now()),
  (:orgA, :u_s4, 'staff', now()),    (:orgA, :u_v1, 'viewer', now()),   (:orgA, :u_vg, 'viewer', now()),
  (:orgA, :u_dis, 'manager', now()),
  (:orgB, :u_mb, 'manager', now()),
  (:orgC, :u_mc, 'manager', now()),  (:orgC, :u_sc, 'staff', now()),    (:orgC, :u_oc, 'owner', now()),
  (:orgD, :u_md, 'manager', now()),  (:orgD, :u_sd, 'staff', now()),    (:orgD, :u_vd, 'viewer', now()),
  (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_mrv, 'stock:adjust', false),  -- a manager whose permission is revoked for the person
  (:orgA, :u_s2,  'stock:adjust', false),  -- staff whose permission is revoked for the person
  (:orgA, :u_vg,  'stock:adjust', true),   -- a viewer granted the permission for the person
  (:orgA, :u_own, 'stock:adjust', false);  -- a stray row on the owner
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgD, 'staff',  'stock:adjust', false),   -- staff revoked role-wide
  (:orgD, 'viewer', 'stock:adjust', true);    -- viewers granted role-wide
-- The two modules have no row until an administrator turns them on (off):
-- on in A, B and D, an explicit off row in C.
insert into public.organization_modules (organization_id, module_id, tier, enabled)
select o.org, m.module_id, 'premium', o.on_
  from (values (:orgA::uuid, true), (:orgB::uuid, true), (:orgC::uuid, false), (:orgD::uuid, true)) o(org, on_),
       (values ('instant_size_count'), ('ai_shelf_scan')) m(module_id);

-- Per organization: two warehouses, a count of no warehouse and one of a
-- warehouse, an event, a training sample, a cycle count in progress, and two
-- shelf scans (one by a staff member, one by a manager).
create temp table fx (org uuid, owner uuid, staffer uuid, wh uuid, wh2 uuid, sess_n uuid, sess_w uuid, trn uuid, cc uuid,
                      scan_s uuid, scan_m uuid, scan_s2 uuid, scan_mr uuid);
insert into fx
select o.org, o.owner, o.staffer,
       md5('e11e-wh-' || o.org)::uuid, md5('e11e-wh2-' || o.org)::uuid,
       md5('e11e-sn-' || o.org)::uuid, md5('e11e-sw-' || o.org)::uuid, md5('e11e-trn-' || o.org)::uuid,
       md5('e11e-cc-' || o.org)::uuid, md5('e11e-scs-' || o.org)::uuid, md5('e11e-scm-' || o.org)::uuid,
       md5('e11e-scs2-' || o.org)::uuid, md5('e11e-scmr-' || o.org)::uuid
  from (values (:orgA::uuid, :u_m1::uuid, :u_s1::uuid), (:orgB::uuid, :u_mb::uuid, :u_mb::uuid),
               (:orgC::uuid, :u_oc::uuid, :u_sc::uuid), (:orgD::uuid, :u_od::uuid, :u_od::uuid)) o(org, owner, staffer);
insert into public.warehouses (id, organization_id, name, code)
select wh, org, 'S11E Depot ' || right(org::text, 1), 'S11E' || right(org::text, 1) from fx
union all
select wh2, org, 'S11E Annex ' || right(org::text, 1), 'S11F' || right(org::text, 1) from fx;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id)
select :orgA::uuid, u, (select wh from fx where org = :orgA) from unnest(array[:u_s1, :u_s2, :u_v1, :u_vg]::uuid[]) u
union all
select :orgA::uuid, :u_s4::uuid, (select wh2 from fx where org = :orgA)
union all
select :orgC::uuid, :u_sc::uuid, (select wh from fx where org = :orgC)
union all
select :orgD::uuid, u, (select wh from fx where org = :orgD) from unnest(array[:u_sd, :u_vd]::uuid[]) u;
insert into public.size_count_sessions (id, organization_id, warehouse_id, started_by, style_key)
select sess_n, org, null, owner, 'S11E-N' from fx
union all select sess_w, org, wh, owner, 'S11E-W' from fx;
insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by)
select sess_w, org, 'fx-1', 'M', 1, owner from fx;
insert into public.size_count_training_samples (id, organization_id, captured_by, image_storage_path, size_label)
select trn, org, owner, org::text || '/fx.jpg', 'L' from fx;
insert into public.cycle_counts (id, organization_id, warehouse_id, scope, status, started_by, assigned_to)
select cc, org, wh, 'warehouse', 'in_progress', owner, null from fx;
insert into public.cycle_count_ai_scans (id, organization_id, cycle_count_id, created_by, photo_storage_path, model_version)
select scan_s, org, cc, staffer, org::text || '/' || cc::text || '/s.webp', 'fx' from fx
union all select scan_m, org, cc, owner, org::text || '/' || cc::text || '/m.webp', 'fx' from fx
union all select md5('e11e-scs2-' || org)::uuid, org, cc, :u_s2::uuid, org::text || '/' || cc::text || '/s2.webp', 'fx' from fx where org = :orgA::uuid
union all select md5('e11e-scmr-' || org)::uuid, org, cc, :u_mrv::uuid, org::text || '/' || cc::text || '/mr.webp', 'fx' from fx where org = :orgA::uuid;

-- A count of warehouse two of organization A, and a finished cycle count.
insert into public.size_count_sessions (id, organization_id, warehouse_id, started_by, style_key)
select 'e11e0000-0000-4000-8000-0000000007a2', org, wh2, owner, 'S11E-W2' from fx where org = :orgA;
insert into public.cycle_counts (id, organization_id, warehouse_id, scope, status, started_by, assigned_to)
select 'e11e0000-0000-4000-8000-0000000007c2', org, wh, 'warehouse', 'completed', owner, null from fx where org = :orgA;

-- ── Helpers ─────────────────────────────────────────────────────────────────
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS11E', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS11E' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule
-- (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- A select that returns one text value, as p_as with p_sub's claims.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- The rules of one table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'size_count_and_shelf_scan_rules' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'size_count_and_shelf_scan_rules' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS11E' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- The rules as they stood before the migration, restated in an undone block
-- (the new rules and the helper dropped first, so it also runs on the state
-- after).

-- The ten write shapes of the Data API against one organization's rows (fx),
-- as p_as with p_sub's claims, joined with '/':
--   count insert (no warehouse), count insert (a warehouse), count update,
--   event insert (count with no warehouse), event insert (count of a warehouse),
--   training sample insert, training sample delete,
--   shelf scan insert, shelf scan update (the staff member's scan),
--   shelf scan update (the manager's scan).
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.size_count_sessions (organization_id, started_by, style_key) values (%L, %L, 'N-NEW')$q$, f.org, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.size_count_sessions (organization_id, warehouse_id, started_by, style_key) values (%L, %L, %L, 'W-NEW')$q$, f.org, f.wh, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.size_count_sessions set device_id = 'dev-1' where id = %L$q$, f.sess_n))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'new-1', 'M', 1, %L)$q$, f.sess_n, f.org, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'new-2', 'L', 1, %L)$q$, f.sess_w, f.org, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, %L, 'S')$q$, f.org, p_sub, f.org::text || '/new.jpg'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.size_count_training_samples where id = %L$q$, f.trn))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version) values (%L, %L, %L, %L, 'new')$q$, f.org, f.cc, p_sub, f.org::text || '/' || f.cc::text || '/new.webp'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, p_sub, f.scan_s))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, p_sub, f.scan_m));
end $$;

-- A mutant: the policy p_pol of p_tbl with the text p_from replaced by p_to
-- (in its USING and WITH CHECK), built in an undone block, then one attempt;
-- 'NOCHANGE' when the text was not found (the mutant would be no mutant).
create function pg_temp.mutated(p_tbl text, p_pol text, p_from text, p_to text, p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare
  v text; v_cmd "char"; v_q text; v_c text; v_q2 text; v_c2 text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select pol.polcmd, pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid)
      into v_cmd, v_q, v_c
      from pg_policy pol where pol.polrelid = p_tbl::regclass and pol.polname = p_pol;
    v_q2 := replace(v_q, p_from, p_to);
    v_c2 := replace(v_c, p_from, p_to);
    if v_q2 is not distinct from v_q and v_c2 is not distinct from v_c then
      v := 'NOCHANGE';
      raise exception using errcode = 'XS11E', message = 'undo';
    end if;
    execute format('drop policy %I on %s', p_pol, p_tbl);
    execute format('create policy %I on %s for %s to authenticated %s %s', p_pol, p_tbl,
                   case v_cmd when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'select' end,
                   case when v_q2 is null then '' else 'using (' || v_q2 || ')' end,
                   case when v_c2 is null then '' else 'with check (' || v_c2 || ')' end);
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- The real flows, end to end as p_sub (a member holding the permission), in one
-- undone block: start a count of a warehouse, count twice (and replay the
-- batch the way the phone's outbox does), complete it, record a training
-- sample, record a shelf scan and confirm it. '<sessions>/<events>/<replayed>/<completed>/<samples>/<scans>/<confirmed>'.
create function pg_temp.flow(p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype; v text; v_sess uuid := md5('e11e-flow-' || p_sub)::uuid;
        n_sess int; n_evt int; n_rep int; n_done int; n_trn int; n_scan int; n_conf int;
begin
  select * into f from fx where org = p_org;
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    insert into public.size_count_sessions (id, organization_id, warehouse_id, started_by, style_key, mode)
      values (v_sess, f.org, f.wh, p_sub, 'FLOW', 'rapid_pass');
    get diagnostics n_sess = row_count;
    insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by)
      values (v_sess, f.org, 'k1', 'M', 1, p_sub), (v_sess, f.org, 'k2', 'L', 1, p_sub);
    get diagnostics n_evt = row_count;
    insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by)
      values (v_sess, f.org, 'k1', 'M', 1, p_sub), (v_sess, f.org, 'k2', 'L', 1, p_sub)
      on conflict (session_id, idempotency_key) do nothing;
    get diagnostics n_rep = row_count;
    update public.size_count_sessions set status = 'completed', completed_by = p_sub, completed_at = now()
     where id = v_sess and organization_id = f.org and status = 'active';
    get diagnostics n_done = row_count;
    insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label, is_negative)
      values (f.org, p_sub, f.org::text || '/flow.jpg', 'NONE', true);
    get diagnostics n_trn = row_count;
    insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version)
      values (f.org, f.cc, p_sub, f.org::text || '/' || f.cc::text || '/flow.webp', 'flow');
    get diagnostics n_scan = row_count;
    update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = p_sub
     where organization_id = f.org and created_by = p_sub and photo_storage_path like '%/flow.webp';
    get diagnostics n_conf = row_count;
    v := n_sess || '/' || n_evt || '/' || n_rep || '/' || n_done || '/' || n_trn || '/' || n_scan || '/' || n_conf;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  return v;
end $$;

-- The rules as they stood before the migration, restated in an undone block.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists size_count_sessions_insert on public.size_count_sessions;
create policy size_count_sessions_insert on public.size_count_sessions for insert to authenticated
  with check ((select public.has_org_role(size_count_sessions.organization_id, 'staff'))
    and (warehouse_id is null or (select public.warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id)))
    and (select public.product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id)));
drop policy if exists size_count_sessions_update on public.size_count_sessions;
create policy size_count_sessions_update on public.size_count_sessions for update to authenticated
  using ((select public.has_org_role(size_count_sessions.organization_id, 'staff')))
  with check ((select public.has_org_role(size_count_sessions.organization_id, 'staff'))
    and (warehouse_id is null or (select public.warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id)))
    and (select public.product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id)));
drop policy if exists size_count_events_insert on public.size_count_events;
create policy size_count_events_insert on public.size_count_events for insert to authenticated
  with check ((select public.has_org_role(size_count_events.organization_id, 'staff'))
    and (counted_by is null or counted_by = (select auth.uid()))
    and exists (select 1 from public.size_count_sessions s
                 where s.id = size_count_events.session_id and s.organization_id = size_count_events.organization_id));
drop policy if exists size_count_training_insert on public.size_count_training_samples;
create policy size_count_training_insert on public.size_count_training_samples for insert to authenticated
  with check ((select public.has_org_role(size_count_training_samples.organization_id, 'staff'))
    and captured_by = (select auth.uid()));
drop policy if exists size_count_training_delete on public.size_count_training_samples;
create policy size_count_training_delete on public.size_count_training_samples for delete to authenticated
  using ((select public.has_org_role(size_count_training_samples.organization_id, 'manager')));
drop policy if exists cc_ai_scans_insert on public.cycle_count_ai_scans;
create policy cc_ai_scans_insert on public.cycle_count_ai_scans for insert to authenticated
  with check ((select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff'))
    and created_by = (select auth.uid()) and confirmed_at is null and confirmed_by is null
    and exists (select 1 from public.cycle_counts cc
                 where cc.id = cycle_count_ai_scans.cycle_count_id and cc.organization_id = cycle_count_ai_scans.organization_id
                   and cc.status = 'in_progress'
                   and (cc.assigned_to = (select auth.uid()) or cc.assigned_to is null
                        or (select public.has_org_role(cc.organization_id, 'manager')))
                   and (select public.has_permission(cc.organization_id, 'stock:adjust'))));
drop policy if exists cc_ai_scans_update on public.cycle_count_ai_scans;
create policy cc_ai_scans_update on public.cycle_count_ai_scans for update to authenticated
  using ((select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff'))
    and (created_by = (select auth.uid()) or (select public.has_org_role(cycle_count_ai_scans.organization_id, 'manager'))))
  with check ((select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff'))
    and (created_by = (select auth.uid()) or (select public.has_org_role(cycle_count_ai_scans.organization_id, 'manager')))
    and (confirmed_by is null or confirmed_by = (select auth.uid())))
$p$
$f$;


-- ═══ PART K: kept working ══════════════════════════════════════════════════
-- Shape order: count ins, count ins (warehouse), count upd, event ins, event ins
-- (warehouse), sample ins, sample del, scan ins, scan upd (staff's), scan upd (manager's).
select is(
  pg_temp.shapes('authenticated', :u_own, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adm, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_m1, :orgA),
  '1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1',
  'K1: the owner (with a stray override row on it), an admin and a manager do all ten writes');
select is(
  pg_temp.shapes('authenticated', :u_liv, :orgA),
  '1/1/1/1/1/1/1/1/1/1',
  'K2: a live Act-as owner seat does the same');
select is(
  pg_temp.shapes('authenticated', :u_s1, :orgA),
  '1/1/1/1/1/1/0/1/1/0',
  'K3: staff with the default permissions, assigned to the warehouse, count, record samples and scans (their own scan), and remove no sample or other person''s scan');
select is(
  pg_temp.shapes('service_role', :u_own, :orgA),
  '1/1/1/1/1/1/1/1/1/1',
  'K4: the service role is not row-secured: every shape lands (the training-sample and scan routes, the teardown)');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgB) || ' | ' || pg_temp.shapes('authenticated', :u_md, :orgD),
  '1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1',
  'K5: a manager of another organization writes its own rows the same way');
select is(
  pg_temp.flow(:u_s1, :orgA) || ' | ' || pg_temp.flow(:u_m1, :orgA),
  '1/2/0/1/1/1/1 | 1/2/0/1/1/1/1',
  'K6: the real flow end to end (start a count of a warehouse, count twice, replay the batch, complete it, record a sample, record and confirm a shelf scan) works for staff and for a manager; the replay adds nothing');
select is(
  pg_temp.sh('authenticated', :u_s4, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'new-3', 'M', 1, %L)$q$, 'e11e0000-0000-4000-8000-0000000007a2'::uuid, :orgA, :u_s4))
  || '/' || pg_temp.sh('authenticated', :u_s4, format($q$insert into public.size_count_sessions (organization_id, warehouse_id, started_by) values (%L, %L, %L)$q$, :orgA, md5('e11e-wh2-' || :orgA::text)::uuid, :u_s4))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'new-4', 'M', 1, %L)$q$, 'e11e0000-0000-4000-8000-0000000007a2'::uuid, :orgA, :u_m1)),
  '1/1/1',
  'K7: staff assigned to a warehouse count in it; a manager counts in a warehouse without an assignment');
select is(
  pg_temp.sh('service_role', :u_own, format($q$update public.size_count_sessions set status = 'canceled', canceled_by = %L, canceled_at = now() where id = %L$q$, :u_own, md5('e11e-sw-' || :orgC::text)::uuid))
  || '/' || pg_temp.sh('service_role', :u_own, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgC::text)::uuid)),
  '1/1',
  'K8: the service role still changes counts and removes samples of an organization whose module is off (the server-side cleanup paths)');

-- ═══ PART G: the permission decides ════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_mrv, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_s2, :orgA),
  'E/E/0/E/E/E/1/E/0/0 | E/E/0/E/E/E/0/E/0/0',
  'G1: a manager and staff whose stock:adjust is revoked for the person write no count, event, sample or scan; the manager still removes a sample (manager rank and the module, as before)');
select is(
  pg_temp.sh('authenticated', :u_s2, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_s2, md5('e11e-scs2-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mrv, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_mrv, md5('e11e-scmr-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_s1, md5('e11e-scs-' || :orgA::text)::uuid)),
  '0/0/1',
  'G2: a creator (staff or manager) whose stock:adjust is revoked confirms no scan of their own; staff who hold it confirm theirs');
select is(
  pg_temp.shapes('authenticated', :u_sd, :orgD) || ' | ' || pg_temp.shapes('authenticated', :u_vd, :orgD),
  'E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0',
  'G3: stock:adjust revoked for the staff role of an organization stops its staff; granted to the viewer role it does not lift a viewer over the staff rank');
select is(
  pg_temp.shapes('authenticated', :u_vg, :orgA),
  'E/E/0/E/E/E/0/E/0/0',
  'G4: a viewer granted stock:adjust for the person writes nothing (the staff rank each rule asked for stays in front of the permission)');
select is(
  pg_temp.sh_after($x$delete from public.user_permission_overrides where user_id = 'e11e0000-0000-4000-8000-0000000000a6'$x$,
                   'authenticated', :u_s2, format($q$insert into public.size_count_sessions (organization_id, started_by) values (%L, %L)$q$, :orgA, :u_s2))
  || '/' || pg_temp.sh_after($x$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('e11e0000-0000-4000-8000-00000000000a', 'e11e0000-0000-4000-8000-0000000000a5', 'stock:adjust', false)$x$,
                   'authenticated', :u_s1, format($q$insert into public.size_count_sessions (organization_id, started_by) values (%L, %L)$q$, :orgA, :u_s1)),
  '1/E',
  'G5: the answer follows the permission as it is now: lifting the revoke restores the write, adding it stops the write');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_v1, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_dis, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_exp, :orgA),
  'E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0',
  'R1: a viewer, a disabled manager and an expired Act-as owner seat write nothing');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_non, :orgA)
  || ' | ' || pg_temp.shapes('anon', null, :orgA),
  'E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/E/E',
  'R2: a manager of another organization, a non-member and anon write nothing here');
select is(
  pg_temp.shapes('authenticated', :u_oc, :orgC) || ' | ' || pg_temp.shapes('authenticated', :u_mc, :orgC)
  || ' | ' || pg_temp.shapes('authenticated', :u_sc, :orgC),
  'E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0 | E/E/0/E/E/E/0/E/0/0',
  'R3: with both modules off, the owner, a manager and staff write nothing and remove no sample');
select is(
  pg_temp.shapes('authenticated', :u_s4, :orgA),
  '1/E/1/1/E/1/0/E/0/0',
  'R4: staff not assigned to the warehouse count with no warehouse but not in it (the scan insert is refused by the cycle count rule of 0512, which this file leaves as it is)');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'new-5', 'M', 1, %L)$q$, 'e11e0000-0000-4000-8000-0000000007a2'::uuid, :orgA, :u_s1))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$insert into public.size_count_sessions (organization_id, warehouse_id, started_by) values (%L, %L, %L)$q$, :orgA, md5('e11e-wh2-' || :orgA::text)::uuid, :u_s1)),
  'E/E',
  'R5: staff assigned only to one warehouse count in no other warehouse (an event on a count of it, a new count of it)');
select is(
  pg_temp.sh('authenticated', :u_sd, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgD::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_md, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgD::text)::uuid)),
  '0/1',
  'R6: staff remove no training sample; a manager does (the rank is as it was)');
select is(
  pg_temp.sh_after($x$update public.organization_modules set enabled = false where organization_id = 'e11e0000-0000-4000-8000-00000000000a' and module_id = 'instant_size_count'$x$,
                   'authenticated', :u_m1, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh_after($x$update public.organization_modules set enabled = false where organization_id = 'e11e0000-0000-4000-8000-00000000000a' and module_id = 'ai_shelf_scan'$x$,
                   'authenticated', :u_m1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_m1, md5('e11e-scs-' || :orgA::text)::uuid)),
  '0/0',
  'R7: turning the module off stops the removal of a sample and the confirmation of a scan at once');

-- ═══ PART C: names of another organization and of another person ═══════════
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_sessions (organization_id, warehouse_id, started_by) values (%L, %L, %L)$q$, :orgA, md5('e11e-wh-' || :orgB::text)::uuid, :u_m1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_sessions (organization_id, started_by) values (%L, %L)$q$, :orgB, :u_m1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.size_count_sessions set warehouse_id = %L where id = %L$q$, md5('e11e-wh-' || :orgB::text)::uuid, md5('e11e-sn-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.size_count_sessions set warehouse_id = %L where id = %L$q$, md5('e11e-wh2-' || :orgA::text)::uuid, md5('e11e-sn-' || :orgA::text)::uuid)),
  'E/E/E/1',
  'C1: a count of organization A names no warehouse of B, none is started in B, and a count is not moved to a warehouse of B (to another of A it is)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta) values (%L, %L, 'x1', 'M', 1)$q$, md5('e11e-sn-' || :orgB::text)::uuid, :orgA))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta) values (%L, %L, 'x2', 'M', 1)$q$, md5('e11e-sn-' || :orgB::text)::uuid, :orgB))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'x3', 'M', 1, %L)$q$, md5('e11e-sn-' || :orgA::text)::uuid, :orgA, :u_s1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta) values (%L, %L, 'x4', 'M', 1)$q$, md5('e11e-sn-' || :orgA::text)::uuid, :orgA)),
  'E/E/E/1',
  'C2: an event names no count of another organization (in either organization), is not counted in another person''s name, and with no name lands');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, 'p.jpg', 'S')$q$, :orgA, :u_s1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, 'p.jpg', 'S')$q$, :orgB, :u_m1)),
  'E/E',
  'C3: a sample is recorded as oneself and in one''s own organization');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version) values (%L, %L, %L, 'p.webp', 'n')$q$, :orgA, md5('e11e-cc-' || :orgA::text)::uuid, :u_s1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, confirmed_at, photo_storage_path, model_version) values (%L, %L, %L, now(), 'p.webp', 'n')$q$, :orgA, md5('e11e-cc-' || :orgA::text)::uuid, :u_m1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version) values (%L, %L, %L, 'p.webp', 'n')$q$, :orgA, md5('e11e-cc-' || :orgB::text)::uuid, :u_m1))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version) values (%L, %L, %L, 'p.webp', 'n')$q$, :orgA, 'e11e0000-0000-4000-8000-0000000007c2'::uuid, :u_m1)),
  'E/E/E/E',
  'C4: a scan is recorded in one''s own name, not already confirmed, on a count of one''s own organization that is in progress (the former terms stand)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_s1, md5('e11e-scs-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_m1, md5('e11e-scs-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_m1, md5('e11e-scs-' || :orgA::text)::uuid)),
  'E/0/1',
  'C5: a scan is confirmed as oneself (not in another person''s name), a scan of another organization is not reachable, and a manager confirms a staff member''s scan');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_s1, format($q$select (select count(*) from public.size_count_sessions where organization_id = %L)::text || '/' || (select count(*) from public.size_count_events where organization_id = %L)::text || '/' || (select count(*) from public.size_count_training_samples where organization_id = %L)::text$q$, :orgA, :orgA, :orgA))
  || ' | ' || pg_temp.val('authenticated', :u_v1, format($q$select (select count(*) from public.size_count_sessions where organization_id = %L)::text$q$, :orgA))
  || ' | ' || pg_temp.val('authenticated', :u_mb, format($q$select (select count(*) from public.size_count_sessions where organization_id = %L)::text$q$, :orgA)),
  '3/1/1 | 3 | 0',
  'S1: members read the counts, events and samples of their organization (a viewer too); nobody reads another organization''s');
select is(
  pg_temp.val('authenticated', :u_s1, format($q$select count(*)::text from public.cycle_count_ai_scans where organization_id = %L$q$, :orgA))
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select count(*)::text from public.cycle_count_ai_scans where organization_id = %L$q$, :orgA)),
  '1/4',
  'S2: staff read their own scans, a manager reads all of them (the read rule is as it was)');
select is(
  pg_temp.val('authenticated', :u_mc, format($q$select (select count(*) from public.size_count_sessions where organization_id = %L)::text || '/' || (select count(*) from public.size_count_training_samples where organization_id = %L)::text$q$, :orgC, :orgC)),
  '2/1',
  'S3: with the modules off the organization still reads what it recorded');

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || pol.polname || ':' || pol.polcmd::text || ':'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x),
                     ' ' order by c.relname, pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
    where c.relname in ('size_count_sessions', 'size_count_events', 'size_count_training_samples', 'cycle_count_ai_scans') and c.relnamespace = 'public'::regnamespace and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'cycle_count_ai_scans:cc_ai_scans_insert:a:authenticated cycle_count_ai_scans:cc_ai_scans_no_delete:d:authenticated '
  'cycle_count_ai_scans:cc_ai_scans_select:r:authenticated cycle_count_ai_scans:cc_ai_scans_update:w:authenticated '
  'size_count_events:size_count_events_insert:a:authenticated size_count_events:size_count_events_select:r:authenticated '
  'size_count_sessions:size_count_sessions_insert:a:authenticated size_count_sessions:size_count_sessions_select:r:authenticated size_count_sessions:size_count_sessions_update:w:authenticated '
  'size_count_training_samples:size_count_training_delete:d:authenticated size_count_training_samples:size_count_training_insert:a:authenticated size_count_training_samples:size_count_training_select:r:authenticated',
  'T1: the four tables hold exactly these twelve rules (the same names as before: nothing added, nothing dropped)');
select is(
  md5(pg_temp.pols('public.size_count_sessions')) || '/' || md5(pg_temp.pols('public.size_count_events')) || '/'
  || md5(pg_temp.pols('public.size_count_training_samples')) || '/' || md5(pg_temp.pols('public.cycle_count_ai_scans')),
  '4a988bdc7821bd6020aba1e476bc2519/0d5e3eff0127eaecd2802a9a05f5009f/b9f78aaf748042309ffe67590f2544f1/38a979d625554040c64f8ef2df429a10',
  'T2: each table''s rules, deparsed, are the pinned text (the migration restates each whole)');
select is(
  (select count(*)::text from pg_policy pol
    where pol.polrelid in ('public.size_count_sessions'::regclass, 'public.size_count_events'::regclass, 'public.size_count_training_samples'::regclass, 'public.cycle_count_ai_scans'::regclass)
      and obj_description(pol.oid, 'pg_policy') like 'S11-E:%'),
  '7',
  'T3: seven policy comments carry the S11-E marker');
select is(
  (select string_agg(r2.role || '.' || c.t || '='
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end, ' '
                     order by c.t collate "C", r2.role collate "C")
     from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
          (values ('size_count_sessions'), ('size_count_events'), ('size_count_training_samples'), ('cycle_count_ai_scans')) c(t)),
  'anon.cycle_count_ai_scans=tfff authenticated.cycle_count_ai_scans=ttft service_role.cycle_count_ai_scans=tttt '
  'anon.size_count_events=tttt authenticated.size_count_events=tttt service_role.size_count_events=tttt '
  'anon.size_count_sessions=tttt authenticated.size_count_sessions=tttt service_role.size_count_sessions=tttt '
  'anon.size_count_training_samples=tttt authenticated.size_count_training_samples=tttt service_role.size_count_training_samples=tttt',
  'T4: the table privileges are as they were (the migration changes none; a command without a rule is refused by row security)');
select is(
  (select string_agg(c.relname || '=' || coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                                                    from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal), '-'),
                     ' ' order by c.relname)
     from pg_class c where c.relname in ('size_count_sessions', 'size_count_events', 'size_count_training_samples', 'cycle_count_ai_scans') and c.relnamespace = 'public'::regnamespace),
  'cycle_count_ai_scans=zzz_deleted_users_ins:O,zzz_deleted_users_upd:O size_count_events=- size_count_sessions=tg_size_count_sessions_updated_at:O size_count_training_samples=zzz_deleted_users_ins:O,zzz_deleted_users_upd:O',
  'T5: the triggers of the four tables are as they were');
select is(
  (select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
     from (select permission, string_agg(role, ',' order by role collate "C") as roles
             from public.role_default_permissions where permission = 'stock:adjust' group by permission) d),
  'stock:adjust=admin,manager,staff',
  'T6: admin, manager and staff hold stock:adjust by default (the owner holds every permission by role)');
select is(
  (select string_agg(m.module_id || '=' || m.enabled::text, ' ' order by m.module_id)
     from public.organization_modules m where m.organization_id = :orgC and m.module_id in ('instant_size_count', 'ai_shelf_scan')),
  'ai_shelf_scan=false instant_size_count=false',
  'T7: an organization whose two modules are off has them off (the fixture turned them on in A, B and D)');
-- Re-pinned by 0575 (its migration drops one of the two size_count_adjustments rules).
select is(
  (select count(*)::text from pg_policy pol where pol.polrelid = 'public.size_count_adjustments'::regclass and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete'))
  || '/' || (select count(*)::text from pg_policy pol where pol.polrelid = 'public.cycle_counts'::regclass and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  '1/3',
  'T8: size_count_adjustments (one rule) and cycle_counts (three rules) are not touched by this file');
select is(
  (select md5(prosrc) from pg_proc where oid = 'public.user_can_access_warehouse(uuid,uuid,text)'::regprocedure)
  || '/' || (select md5(prosrc) from pg_proc where oid = 'public.rls_orgs_with_module(text)'::regprocedure),
  '6b0d95acda0562cdf5d87ab8c1afad44/ffe58d14e55e62bf5c8e98e67b1d3659',
  'T9: the warehouse and module helpers are the bodies the rules were written against');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s11e$')::text || '/' || pg_temp.mig_count('$lock_s11e$')::text || '/' || pg_temp.mig_count('$post_s11e$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s11e$', null),
  '55000:s11e_preflight:cycle_count_ai_scans(policies) drifted, size_count_events(policies) drifted, size_count_sessions(policies) drifted, size_count_training_samples(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
drop policy size_count_events_select on public.size_count_events;
create policy size_count_events_select on public.size_count_events for select using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.size_count_training_samples for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
drop policy cc_ai_scans_no_delete on public.cycle_count_ai_scans$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
drop policy size_count_sessions_update on public.size_count_sessions;
create policy size_count_sessions_update on public.size_count_sessions for update to authenticated
  using (public.has_org_role(organization_id, 'manager'))$x$),
  '55000:s11e_preflight:size_count_events(policies) drifted / '
  '55000:s11e_preflight:size_count_training_samples(policies) drifted / '
  '55000:s11e_preflight:cycle_count_ai_scans(policies) drifted / '
  '55000:s11e_preflight:size_count_sessions(policies) drifted',
  'P3: a changed read rule, an extra rule, a missing rule or a changed write expression on a table stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
create or replace function public.warehouse_in_org(p_warehouse_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_module(text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;
create or replace function public.user_can_access_warehouse(p_user_id uuid, p_warehouse_id uuid, p_op text default 'read') returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter function public.product_group_in_org(uuid, uuid) set search_path = ''$x$),
  '55000:s11e_preflight:public.warehouse_in_org(uuid,uuid) drifted / '
  '55000:s11e_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s11e_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s11e_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:s11e_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted / '
  '55000:s11e_preflight:public.product_group_in_org(uuid,uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'staff' and permission = 'stock:adjust'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'stock:adjust'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('viewer', 'stock:adjust')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'stock:adjust')$x$),
  '55000:s11e_preflight:role_default_permissions drifted / 55000:s11e_preflight:role_default_permissions drifted / '
  '55000:s11e_preflight:role_default_permissions drifted / 55000:s11e_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin, manager and staff hold stock:adjust by default and no other role does (the guard against leaving a default role without it)');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter table public.size_count_events force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter table public.cycle_count_ai_scans disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter table public.cycle_counts disable row level security$x$),
  '55000:s11e_preflight:public.size_count_events(rls) drifted / 55000:s11e_preflight:public.cycle_count_ai_scans(rls) drifted / 55000:s11e_preflight:public.cycle_counts(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.size_count_events for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;alter table public.size_count_sessions disable trigger tg_size_count_sessions_updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;revoke delete on public.size_count_training_samples from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;revoke insert on public.size_count_events from anon$x$),
  '55000:s11e_preflight:triggers drifted / 55000:s11e_preflight:triggers drifted / 55000:s11e_preflight:privileges drifted / 55000:s11e_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_module(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;revoke execute on function public.user_can_access_warehouse(uuid, uuid, text) from public, authenticated$x$),
  '55000:s11e_preflight:public.rls_orgs_with_module(text) drifted / 55000:s11e_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;comment on table public.size_count_sessions is 'unrelated change'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11e$', pg_temp.pre_state() || $x$;drop policy cycle_counts_select on public.cycle_counts;
create policy cycle_counts_select on public.cycle_counts for select to authenticated using (true)$x$),
  'ok / ok',
  'P9: a change the rules do not depend on does not stop the preflight (the cycle count read rule is read by the scan rules as it is and is not pinned here: 0512 holds it)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s11e$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.size_count_sessions' union select 'public.size_count_events'
             union select 'public.size_count_training_samples' union select 'public.cycle_count_ai_scans') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the four tables and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s11e$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s11e$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s11e$', $$revoke delete on public.size_count_training_samples from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s11e$', $$comment on policy size_count_events_insert on public.size_count_events is null$$)
  || ' / ' || pg_temp.try_block('$post_s11e$', $y$create or replace function public.warehouse_in_org(p_warehouse_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s11e$', $$alter table public.size_count_sessions disable trigger tg_size_count_sessions_updated_at$$)
  || ' / ' || pg_temp.try_block('$post_s11e$', $$alter table public.cycle_count_ai_scans force row level security$$),
  '55000:s11e_postcheck:comments drifted, cycle_count_ai_scans(policies) drifted, size_count_events(policies) drifted, size_count_sessions(policies) drifted, size_count_training_samples(policies) drifted / '
  '55000:s11e_postcheck:privileges drifted / '
  '55000:s11e_postcheck:comments drifted / '
  '55000:s11e_postcheck:public.warehouse_in_org(uuid,uuid) drifted / '
  '55000:s11e_postcheck:triggers drifted / '
  '55000:s11e_postcheck:public.cycle_count_ai_scans(rls) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, a trigger, row level security or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration:
-- one term of one rule is cut out of the deparsed text, and the attempt the
-- term refuses is made again.
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''instant_size_count''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$insert into public.size_count_sessions (organization_id, started_by) values (%L, %L)$q$, :orgC, :u_mc)),
  '1',
  'X1: a mutant count insert rule without the module term lets a manager start a count while the module is off (R3 proves the term is kept)');
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_permission(''stock:adjust''::text) AS rls_orgs_with_permission))', '', 'authenticated', :u_s2, format($q$insert into public.size_count_sessions (organization_id, started_by) values (%L, %L)$q$, :orgA, :u_s2)),
  '1',
  'X2: a mutant count insert rule without the permission term lets staff with stock:adjust revoked start a count (G1)');
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_insert', 'user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text)', 'true', 'authenticated', :u_s1, format($q$insert into public.size_count_sessions (organization_id, warehouse_id, started_by) values (%L, %L, %L)$q$, :orgA, md5('e11e-wh2-' || :orgA::text)::uuid, :u_s1)),
  '1',
  'X3: a mutant count insert rule without the warehouse write term lets staff start a count of a warehouse they are not assigned to (R5)');
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_update', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''instant_size_count''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$update public.size_count_sessions set device_id = 'd' where id = %L$q$, md5('e11e-sn-' || :orgC::text)::uuid)),
  '1',
  'X4: a mutant count update rule without the module term lets a manager change a count while the module is off (R3)');
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_update', ' AND (organization_id IN ( SELECT rls_orgs_with_permission(''stock:adjust''::text) AS rls_orgs_with_permission))', '', 'authenticated', :u_s2, format($q$update public.size_count_sessions set device_id = 'd' where id = %L$q$, md5('e11e-sn-' || :orgA::text)::uuid)),
  '1',
  'X5: a mutant count update rule without the permission term lets staff with stock:adjust revoked change a count (G1)');
select is(
  pg_temp.mutated('public.size_count_sessions', 'size_count_sessions_update', '( SELECT warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) AS warehouse_in_org)', 'true', 'authenticated', :u_m1, format($q$update public.size_count_sessions set warehouse_id = %L where id = %L$q$, md5('e11e-wh-' || :orgB::text)::uuid, md5('e11e-sn-' || :orgA::text)::uuid)),
  '1',
  'X6: a mutant count update rule without the warehouse-in-organization term in its new row moves a count to a warehouse of another organization (C1)');
select is(
  pg_temp.mutated('public.size_count_events', 'size_count_events_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''instant_size_count''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'y1', 'M', 1, %L)$q$, md5('e11e-sn-' || :orgC::text)::uuid, :orgC, :u_mc)),
  '1',
  'X7: a mutant event insert rule without the module term lets a manager count while the module is off (R3)');
select is(
  pg_temp.mutated('public.size_count_events', 'size_count_events_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_permission(''stock:adjust''::text) AS rls_orgs_with_permission))', '', 'authenticated', :u_s2, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'y2', 'M', 1, %L)$q$, md5('e11e-sn-' || :orgA::text)::uuid, :orgA, :u_s2)),
  '1',
  'X8: a mutant event insert rule without the permission term lets staff with stock:adjust revoked count (G1)');
select is(
  pg_temp.mutated('public.size_count_events', 'size_count_events_insert', 'user_can_access_warehouse(( SELECT auth.uid() AS uid), s.warehouse_id, ''write''::text)', 'true', 'authenticated', :u_s1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'y3', 'M', 1, %L)$q$, 'e11e0000-0000-4000-8000-0000000007a2'::uuid, :orgA, :u_s1)),
  '1',
  'X9: a mutant event insert rule without the warehouse write term lets staff count in a warehouse they are not assigned to (R5)');
select is(
  pg_temp.mutated('public.size_count_events', 'size_count_events_insert', '((counted_by IS NULL) OR (counted_by = ( SELECT auth.uid() AS uid)))', 'true', 'authenticated', :u_m1, format($q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size, quantity_delta, counted_by) values (%L, %L, 'y5', 'M', 1, %L)$q$, md5('e11e-sn-' || :orgA::text)::uuid, :orgA, :u_s1)),
  '1',
  'X10: a mutant event insert rule without the counted_by term lets an event be counted in another persons name (C2)');
select is(
  pg_temp.mutated('public.size_count_training_samples', 'size_count_training_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''instant_size_count''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, 'x.jpg', 'S')$q$, :orgC, :u_mc)),
  '1',
  'X11: a mutant sample insert rule without the module term lets a manager record a sample while the module is off (R3)');
select is(
  pg_temp.mutated('public.size_count_training_samples', 'size_count_training_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_permission(''stock:adjust''::text) AS rls_orgs_with_permission))', '', 'authenticated', :u_s2, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, 'x.jpg', 'S')$q$, :orgA, :u_s2)),
  '1',
  'X12: a mutant sample insert rule without the permission term lets staff with stock:adjust revoked record a sample (G1)');
select is(
  pg_temp.mutated('public.size_count_training_samples', 'size_count_training_insert', '(captured_by = ( SELECT auth.uid() AS uid))', 'true', 'authenticated', :u_m1, format($q$insert into public.size_count_training_samples (organization_id, captured_by, image_storage_path, size_label) values (%L, %L, 'x.jpg', 'S')$q$, :orgA, :u_s1)),
  '1',
  'X13: a mutant sample insert rule without the captured_by term records a sample in another persons name (C3)');
select is(
  pg_temp.mutated('public.size_count_training_samples', 'size_count_training_delete', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''instant_size_count''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgC::text)::uuid)),
  '1',
  'X14: a mutant sample delete rule without the module term lets a manager remove a sample while the module is off (R3)');
select is(
  pg_temp.mutated('public.size_count_training_samples', 'size_count_training_delete', '''manager''::text', '''staff''::text', 'authenticated', :u_sd, format($q$delete from public.size_count_training_samples where id = %L$q$, md5('e11e-trn-' || :orgD::text)::uuid)),
  '1',
  'X15: a mutant sample delete rule at the staff rank lets staff remove a sample (R6)');
select is(
  pg_temp.mutated('public.cycle_count_ai_scans', 'cc_ai_scans_insert', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''ai_shelf_scan''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, created_by, photo_storage_path, model_version) values (%L, %L, %L, 'x.webp', 'n')$q$, :orgC, md5('e11e-cc-' || :orgC::text)::uuid, :u_mc)),
  '1',
  'X16: a mutant scan insert rule without the module term lets a manager record a scan while the module is off (R3)');
select is(
  pg_temp.mutated('public.cycle_count_ai_scans', 'cc_ai_scans_update', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''ai_shelf_scan''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_mc, md5('e11e-scm-' || :orgC::text)::uuid)),
  '1',
  'X17: a mutant scan update rule without the module term lets a manager confirm a scan while the module is off (R3)');
select is(
  pg_temp.mutated('public.cycle_count_ai_scans', 'cc_ai_scans_update', ' AND (organization_id IN ( SELECT rls_orgs_with_permission(''stock:adjust''::text) AS rls_orgs_with_permission))', '', 'authenticated', :u_mrv, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_mrv, md5('e11e-scmr-' || :orgA::text)::uuid)),
  '1',
  'X18: a mutant scan update rule without the permission term lets a manager with stock:adjust revoked confirm a scan (G2)');
select is(
  pg_temp.mutated('public.cycle_count_ai_scans', 'cc_ai_scans_update', '((confirmed_by IS NULL) OR (confirmed_by = ( SELECT auth.uid() AS uid)))', 'true', 'authenticated', :u_m1, format($q$update public.cycle_count_ai_scans set confirmed_at = now(), confirmed_by = %L where id = %L$q$, :u_s1, md5('e11e-scs-' || :orgA::text)::uuid)),
  '1',
  'X19: a mutant scan update rule without the confirmed_by term lets a scan be confirmed in another persons name (C5)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.size_count_sessions where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.size_count_events where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.size_count_training_samples where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.cycle_count_ai_scans where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.size_count_sessions where device_id is not null),
  '9/4/4/10/0',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
