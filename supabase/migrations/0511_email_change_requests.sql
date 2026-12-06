-- 0511_email_change_requests.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The app's own record of each sign-in email change it starts (docket S121,
-- plan AUTH-1116 row M1). One small table, written and read by the server
-- only. Nothing reads or writes it until the web release that follows.
--
-- WHY
--   Until now a pending email change lived in the Auth server alone
--   (auth.users.email_change and email_change_sent_at), so the app treated
--   every pending change as one it had started. With this record the app can
--   tell its own change from any other: Settings, Profile and the phone's
--   status route say whether the change was started in StockPilot, and
--   Resend sends links only for a change the app started.
--
-- WHAT IT ADDS (tier A: one new table and its grants; no stored row of any
-- other table is written, changed or deleted; nothing is backfilled)
--   public.email_change_requests, one row per account:
--     user_id       the account; primary key; ON DELETE CASCADE from
--                   auth.users, so deleting an account deletes its row (as
--                   user_appearance, 0418);
--     new_email_hash  the SHA-256 (64 lower-case hex characters) of the
--                   address the app's change goes to, trimmed and lower-cased.
--                   The app only compares it with the Auth server's pending
--                   address, so the address itself is not kept here;
--     requested_at  when the app last started or re-sent the change (the
--                   app also compares the Auth server's request time with it);
--     source        'web' or 'mobile', the surface that asked.
--   The server upserts the row right before it mints the change's links (and
--   puts the earlier row back if the mint fails), and deletes it when the
--   change is cancelled or completed.
--
-- WHO CAN READ AND WRITE
--   Row security on, NO policy. PUBLIC, anon and authenticated hold nothing;
--   service_role holds exactly SELECT, INSERT, UPDATE and DELETE (it is
--   revoked first, so it ends with those four under either set of default
--   privileges). A member cannot read or write any row, their own included:
--   a member who could write their own row could mark a change as started
--   in the app. Explicit for all three API roles
--   (apps/web/src/test/migration-grants.ts). The ACL the post-check holds:
--     {postgres=arwdDxtm/postgres,service_role=arwd/postgres}
--   (the owner's own entry is read as "every privilege", whatever the
--   server version spells).
--
-- BOTH ORDERS OF RELEASE
--   - This file first: nothing uses the table; the web live today ignores it.
--   - The web first: every email change fails closed (the record write is
--     refused before any link is minted or sent). So the web that uses it
--     ships only after this file is live, and the lab or a preview needs it
--     too.
--
-- LOCKS
--   The foreign key takes SHARE ROW EXCLUSIVE on auth.users until commit:
--   sign-ins, token refreshes and every other Auth server write wait while
--   it is held (milliseconds). The prelude takes that lock at once, NOWAIT,
--   retrying up to 40 times with a 50 to 150 ms pause that holds nothing
--   (the 0400 / 0507 pattern), so the file never queues behind an open
--   transaction on auth.users while holding anything; after 40 busy attempts
--   it raises 55P03 and applies nothing. No policy is created, so supautils'
--   policy_grants tables are not locked. lock_timeout 900ms bounds anything
--   unforeseen; it is a session setting and the last statement resets it.
--
-- ERRORS. 55000 hint ecr_preflight: the name is taken (a second run stops
-- here) or auth.users is not there; nothing applied. 55P03: auth.users was
-- busy for every attempt; nothing applied, run it again. 55000 hint ecr_post:
-- the end state is not the one described here; nothing applied.
--
-- ROLLBACK (kept with the rollout kit, the owner's call; only needed if the
-- web release that uses it is reverted, and a table nobody reads harms
-- nothing). Never the bare drop: dropping a table whose foreign key points at
-- auth.users removes that key's triggers on auth.users, which takes ACCESS
-- EXCLUSIVE there for an instant; unbounded, it would queue behind any open
-- Auth transaction and every sign-in would queue behind it. The app's table
-- is locked first, in the same try, so the revert never holds auth.users
-- while it waits for a record write in flight (that write waits on
-- auth.users for its foreign key); a miss on either lock lets both go. So,
-- as one transaction:
--   begin;
--   set local lock_timeout = '900ms';
--   do $ecr_revert_lock$
--   declare v_try integer := 0;
--   begin
--     loop
--       v_try := v_try + 1;
--       begin
--         lock table only public.email_change_requests in access exclusive mode nowait;
--         lock table only auth.users in access exclusive mode nowait;
--         exit;
--       exception when lock_not_available then
--         if v_try >= 40 then raise; end if;
--       end;
--       perform pg_sleep(0.05 + random() * 0.1);
--     end loop;
--   end
--   $ecr_revert_lock$;
--   drop table public.email_change_requests;
--   commit;
-- After 40 busy attempts it raises 55P03 and drops nothing: run it again.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $ecr_preflight$
declare
  v_bad text := '';
begin
  if to_regclass('public.email_change_requests') is not null then
    v_bad := v_bad || ' public.email_change_requests exists already;';
  end if;
  if exists (select 1 from pg_type t where t.typnamespace = 'public'::regnamespace
                                       and t.typname = 'email_change_requests') then
    v_bad := v_bad || ' a type named email_change_requests exists in public;';
  end if;
  if to_regclass('auth.users') is null then
    v_bad := v_bad || ' auth.users is missing;';
  end if;
  if v_bad <> '' then
    raise exception 'ecr_preflight:%', v_bad using errcode = '55000', hint = 'ecr_preflight';
  end if;
end
$ecr_preflight$;

-- ═══ Lock prelude (see LOCKS above) ═════════════════════════════════════════
do $ecr_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only auth.users in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end
$ecr_lock$;

-- ═══ 1. The table ═══════════════════════════════════════════════════════════
create table public.email_change_requests (
  user_id        uuid        primary key references auth.users(id) on delete cascade,
  new_email_hash text        not null,
  requested_at   timestamptz not null default now(),
  source         text        not null,
  constraint email_change_requests_new_email_hash_shape
    check (new_email_hash ~ '^[0-9a-f]{64}$'),
  constraint email_change_requests_source_known
    check (source in ('web', 'mobile'))
);

comment on table public.email_change_requests is
  'The app''s own record of the sign-in email change it started for an account (one row per account; 0511, docket '
  'S121). Holds a SHA-256 digest of the new address, never the address. Written by the server right before it mints '
  'the change''s links, deleted when the change is cancelled or completed. A pending change at the Auth server with no '
  'matching row was not started in the app. Service role only.';

alter table public.email_change_requests enable row level security;

revoke all on table public.email_change_requests from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.email_change_requests to service_role;

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $ecr_post$
declare
  v_bad text := '';
  v_txt text;
begin
  select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text,
                    ',' order by a.attnum)
    into v_txt
    from pg_attribute a
   where a.attrelid = 'public.email_change_requests'::regclass and a.attnum > 0 and not a.attisdropped;
  if v_txt is distinct from
       'user_id:uuid:true,new_email_hash:text:true,requested_at:timestamp with time zone:true,source:text:true' then
    v_bad := v_bad || format(' the columns are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.email_change_requests'::regclass) then
    v_bad := v_bad || ' row security is off;';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.email_change_requests'::regclass) then
    v_bad := v_bad || ' a policy exists;';
  end if;

  select string_agg(g.entry, ',' order by g.entry)
    into v_txt
    from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                 || '=' || a.privilege_type as entry
            from pg_class c, aclexplode(c.relacl) a
           where c.oid = 'public.email_change_requests'::regclass
             and a.grantee <> c.relowner) g;
  if v_txt is distinct from 'service_role=DELETE,service_role=INSERT,service_role=SELECT,service_role=UPDATE' then
    v_bad := v_bad || format(' the privileges are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  if (select confdeltype::text from pg_constraint
       where conrelid = 'public.email_change_requests'::regclass and contype = 'f'
         and confrelid = 'auth.users'::regclass) is distinct from 'c' then
    v_bad := v_bad || ' user_id does not cascade from auth.users;';
  end if;

  if v_bad <> '' then
    raise exception 'ecr_post:%', v_bad using errcode = '55000', hint = 'ecr_post';
  end if;
end
$ecr_post$;

-- The session's lock_timeout back to the default, so it does not carry into a
-- later file of the same push.
reset lock_timeout;
