-- 0568_portal_user_rows_are_written_by_the_server.sql
--
-- A customer_users row (a portal user: one account mapped to one B2B customer
-- of one organization) is created and changed only by the server (docket S84).
-- One privilege change: INSERT and UPDATE on public.customer_users are revoked
-- from the member-facing API roles. No row, column, function, trigger, rule
-- (policy) or table is created, changed or removed.
--
-- ── THE RULE ──────────────────────────────────────────────────────────────
-- A mapping can be created only for an account the workspace invited. The
-- database cannot tell that from the row alone, so the only writer left is the
-- server: CustomersService.inviteUser writes the row with the service-role
-- client, after the module, permission, plan and customer-in-organization
-- checks, with the account id GoTrue returned for the address it has just
-- emailed, and only once the provider accepted the email. A member's own token
-- (anon, authenticated) holds no INSERT and no UPDATE on the table, so the
-- Data API can neither plant a row for an account that was not invited nor
-- change a row's address or inviter.
--
-- ── GRANTS AFTER THE FILE ─────────────────────────────────────────────────
--   anon, authenticated  select, delete, truncate, references, trigger,
--                        maintain (no insert, no update, no column grant);
--   service_role         every privilege, as before (0402).
-- SELECT stays: the Customers page reads the portal users of a customer and
-- the Customers list counts them, with the member's own client. DELETE stays:
-- removing a portal user is the member's own client (removeUser). The two
-- policies of 0250 are unchanged; customer_users_write now governs DELETE
-- only, in practice. The row trigger of 0544 stays, as depth: with the grant
-- gone no API role reaches it, but a direct or later-granted writer would.
-- Row-level security still answers anon.
--
-- Callers checked: the portal's acceptance stamp (service role), the invite
-- (server client, upsert on conflict (customer_id, user_id)), removeUser
-- (delete), the cascades of a deleted customer, account or organization (run
-- as the table owner), and the pgTAP fixtures (direct connections). No
-- database function writes the table; the phone app only counts.
--
-- Existing rows are neither read nor changed. A mapping written before this
-- file stays as it is; the web half decides what a pending one may do.
--
-- ── RELEASE ORDER ─────────────────────────────────────────────────────────
-- The web change that moves the invite's write to the server client must be
-- the only reachable deployment before this file runs: an older deployment
-- writes with the member's token and would meet "permission denied" after the
-- account was already created and before any email. Do not roll the web back
-- past it once this file is live; the way back is the prepared revert, which
-- re-grants the two privileges.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint s84_preflight, nothing applied) unless: the
--      table is an ordinary table with RLS on; it still carries its two
--      rules and the one stamp trigger of 0544 (function body pinned); the two
--      privileges are still held by anon and authenticated (a second run
--      stops here); and the privileges this file relies on are held
--      (authenticated select and delete; service_role insert, update,
--      select, delete).
--   1. The statement: REVOKE INSERT, UPDATE from PUBLIC, anon, authenticated.
--   2. Post-check (55000, hint s84_postcheck, nothing applied): the grants
--      listed above, read back, for the three roles and PUBLIC, table level
--      and any column.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- GRANT and REVOKE name the table without locking it (they change the catalog
-- row of the table's access list only), so no lock prelude is needed and no
-- table lock is held by this file; the preflight and the post-check read the
-- catalog only. lock_timeout covers the one catalog row. Measured by
-- scripts/db-concurrency/0568_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 s84_preflight / s84_postcheck (the whole file is one transaction
-- under the push, so nothing is applied); 55P03 if the one catalog row is
-- held past the cap.

set lock_timeout = '900ms';

do $pre568$
declare
  v_bad text := '';
  v_kind "char";
  v_rls boolean;
  v_trg text;
begin
  select c.relkind, c.relrowsecurity into v_kind, v_rls
    from pg_class c where c.oid = to_regclass('public.customer_users');
  if v_kind is distinct from 'r' or v_rls is distinct from true then
    v_bad := v_bad || ' customer_users.table drifted (not an ordinary table with row security on);';
  end if;

  if (select string_agg(pol.polname || '|' || pol.polcmd::text, ',' order by pol.polname)
        from pg_policy pol where pol.polrelid = to_regclass('public.customer_users'))
     is distinct from 'customer_users_select|r,customer_users_write|*' then
    v_bad := v_bad || ' customer_users.rules drifted;';
  end if;

  select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || t.tgtype::text || ':' || p.proname
                    || ':' || md5(p.prosrc), ',' order by t.tgname collate "C")
    into v_trg
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
   where t.tgrelid = to_regclass('public.customer_users') and not t.tgisinternal;
  if v_trg is distinct from 'trg_customer_users_server_stamps:O:23:tg_customer_users_server_stamps:2c8cfbd9248d5a811f681f9b6726f7ad' then
    v_bad := v_bad || format(' customer_users.triggers drifted (found %s);', coalesce(v_trg, 'none'));
  end if;

  -- A second run, or a table already narrowed by hand: both privileges must
  -- still be there to be taken.
  if not (has_table_privilege('anon', 'public.customer_users', 'INSERT')
          and has_table_privilege('anon', 'public.customer_users', 'UPDATE')
          and has_table_privilege('authenticated', 'public.customer_users', 'INSERT')
          and has_table_privilege('authenticated', 'public.customer_users', 'UPDATE')) then
    v_bad := v_bad || ' customer_users insert and update are not both held by anon and authenticated (already applied?);';
  end if;

  -- Lock-out guard: what the app relies on must be there to stay.
  if not (has_table_privilege('authenticated', 'public.customer_users', 'SELECT')
          and has_table_privilege('authenticated', 'public.customer_users', 'DELETE')
          and has_table_privilege('service_role', 'public.customer_users', 'SELECT')
          and has_table_privilege('service_role', 'public.customer_users', 'INSERT')
          and has_table_privilege('service_role', 'public.customer_users', 'UPDATE')
          and has_table_privilege('service_role', 'public.customer_users', 'DELETE')) then
    v_bad := v_bad || ' customer_users privileges the app relies on are missing (authenticated select and delete, service_role select, insert, update, delete);';
  end if;

  if v_bad <> '' then
    raise exception 's84_preflight:%', v_bad using errcode = '55000', hint = 's84_preflight';
  end if;
end
$pre568$;

revoke insert, update on table public.customer_users from public, anon, authenticated;

do $post568$
declare
  v_bad text := '';
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if has_table_privilege(v_role, 'public.customer_users', 'INSERT')
       or has_table_privilege(v_role, 'public.customer_users', 'UPDATE')
       or has_any_column_privilege(v_role, 'public.customer_users', 'INSERT')
       or has_any_column_privilege(v_role, 'public.customer_users', 'UPDATE') then
      v_bad := v_bad || format(' %s still holds insert or update;', v_role);
    end if;
    if not has_table_privilege(v_role, 'public.customer_users', 'SELECT')
       or not has_table_privilege(v_role, 'public.customer_users', 'DELETE') then
      v_bad := v_bad || format(' %s lost select or delete;', v_role);
    end if;
  end loop;

  if not (has_table_privilege('service_role', 'public.customer_users', 'SELECT')
          and has_table_privilege('service_role', 'public.customer_users', 'INSERT')
          and has_table_privilege('service_role', 'public.customer_users', 'UPDATE')
          and has_table_privilege('service_role', 'public.customer_users', 'DELETE')) then
    v_bad := v_bad || ' service_role lost a privilege;';
  end if;

  if exists (select 1
               from pg_class c
               cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
              where c.oid = 'public.customer_users'::regclass
                and a.grantee = 0 and a.privilege_type in ('INSERT', 'UPDATE')) then
    v_bad := v_bad || ' PUBLIC still holds insert or update;';
  end if;

  if v_bad <> '' then
    raise exception 's84_postcheck:%', v_bad using errcode = '55000', hint = 's84_postcheck';
  end if;
end
$post568$;

reset lock_timeout;
