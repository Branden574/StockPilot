#!/usr/bin/env bash
#
# `pnpm security:test` — the named security gate.
#
# WHY A SEPARATE GATE AT ALL
# --------------------------
# `pnpm test` already runs every suite in the monorepo, so on a green build this
# script proves nothing new. It exists for the two situations that are not a
# green build:
#
#   1. A failure here says "a security property broke", not "a test broke". That
#      distinction decides whether a red build can be merged around, and it is
#      lost when the assertion is one of several thousand.
#   2. It is runnable on its own, in seconds, without the full suite — which is
#      what makes it usable while writing a migration or a policy.
#
# The overlap with `pnpm test` is therefore deliberate. Do not "optimise" it away
# by removing these files from the main suite.
#
# EXPLICIT MANIFESTS, NOT GLOBS
# -----------------------------
# The suites are listed by path rather than selected by a naming pattern. This
# repo has at least six partial conventions for marking a security test
# (`*.security.test.ts`, `*.gates.test.ts`, `*-guard.test.ts`, `*-scope.test.ts`,
# `*-traversal.test.ts`, and a large number with no marker at all), so any glob
# either misses real coverage or drags in unrelated files. An explicit list is
# auditable: the security surface is readable in one place, and adding to it is a
# visible diff.
#
# THE MANIFEST POLICES ITSELF
# ---------------------------
# Every entry is checked to EXIST before anything runs, and a missing entry is a
# hard failure. This is not defensive padding. vitest positional arguments are
# substring filters: a filter matching zero files is not an error, so a renamed
# or deleted test file would silently shrink this gate while it kept reporting
# success. A security gate that can quietly stop checking things is worse than no
# gate, so the pre-check turns that into a red build.
#
# A second pre-check covers the other direction — a security suite that was
# written but never LISTED. See "PRE-CHECK 2" below for why it is apps/web only.
#
# ENVIRONMENT
# -----------
#   SECURITY_TEST_SKIP_DB=1   Skip the pgTAP section. Prints a loud SKIPPED line.
#                             For a machine with no Docker. CI must never set it.
#
# The pgTAP section needs the local Supabase stack running (`supabase start`),
# because `supabase test db` runs pg_prove against it. It does NOT apply
# migrations — start the stack first, and if you have added a migration since,
# reset the local database before trusting a pass.

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

RED=''
GREEN=''
YELLOW=''
BOLD=''
RESET=''
if [ -t 1 ]; then
  RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; BOLD=$'\033[1m'; RESET=$'\033[0m'
fi

say()  { printf '%s\n' "$*"; }
head2() { printf '\n%s==> %s%s\n' "$BOLD" "$*" "$RESET"; }
fail() { printf '%sFAIL%s %s\n' "$RED" "$RESET" "$*" >&2; }
pass() { printf '%sok%s   %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%sSKIPPED%s %s\n' "$YELLOW" "$RESET" "$*"; }

# ═══════════════════════════════════════════════════════════════════════════
# MANIFEST 1 — pgTAP database invariants (supabase/tests/)
#
# security_invariants.test.sql is the allowlist-based sweep over whole classes
# of object (see docs/security/SECURITY-INVARIANTS.md). Everything else proves a
# specific security fix and is here because a regression in it is a security
# regression, not a feature bug.
# ═══════════════════════════════════════════════════════════════════════════
PGTAP_TESTS=(
  # The class-wide invariant sweep — anon/PUBLIC execute posture, RLS coverage,
  # view security_invoker, predicate tautologies, storage-path floor, buckets.
  supabase/tests/security_invariants.test.sql

  # Tenant isolation and cross-tenant write holes.
  supabase/tests/0201_location_org_guard_test.sql
  supabase/tests/0202_item_stock_levels_org_check_test.sql
  supabase/tests/0203_fk_org_consistency_test.sql
  supabase/tests/0204_charter_fk_org_consistency_test.sql
  supabase/tests/0205_supplier_fk_org_consistency_test.sql
  supabase/tests/0206_recurring_po_templates_write_test.sql
  supabase/tests/0217_crownjewel_critical_rls_fixes.test.sql
  supabase/tests/0229_inventory_select_rls_hashed_sets.test.sql
  supabase/tests/0300_product_group_org_immutable.test.sql
  supabase/tests/0321_movement_read_scope_and_attribution.test.sql
  supabase/tests/0322_quantity_guards_avatar_scope_override_clears.test.sql
  # AR-2 — the warehouse-scope RLS floor, and the org-level location scope that
  # decides which locations a scoped counter may even see.
  supabase/tests/0331_ar2_warehouse_scope.test.sql
  supabase/tests/0343_cycle_count_org_level_location_scope.test.sql

  # Authorization, permissions, privilege escalation.
  supabase/tests/0207_permission_overrides.test.sql
  supabase/tests/0208_po_write_has_permission.test.sql
  supabase/tests/0209_realtime_permission_overrides.test.sql
  supabase/tests/0212_has_permission_write_rollout.test.sql
  supabase/tests/0215_permission_override_no_escalation.test.sql
  supabase/tests/0218_lock_org_billing_columns.test.sql
  supabase/tests/0219_org_module_minplan_rls.test.sql
  # The customer portal module is switched on only at its plan (0529, docket
  # B126): org_can_enable_module names b2b_portal at Business, so the two
  # write policies on organization_modules refuse a row that is on below it
  # (42501, as for every module with a plan), allow it at the plan, on a
  # running trial and where every module is included, and leave switching off
  # open. The other modules answer as before; a row already on below the plan
  # stays on. The lock footprint is
  # scripts/db-concurrency/0529_migration_lock_footprint.sh.
  supabase/tests/0529_customer_portal_minimum_plan.test.sql
  supabase/tests/0220_org_members_insert_owner_guard.test.sql
  # Only a platform admin creates a workspace (S20): no signed-in or anonymous
  # caller inserts an organization (RLS on, no INSERT policy since 0138), and
  # nothing in the database creates one either: no function, whoever may run
  # it (an INSERT or MERGE into the table, or dynamic SQL that names it), no
  # trigger, and no view or rewrite rule a caller of the Data API can write
  # through.
  supabase/tests/0138_organizations_insert_denied.test.sql
  supabase/tests/0236_picking_rpcs_warehouse_scoped.test.sql
  supabase/tests/0279_auditor_read_permissions.test.sql
  supabase/tests/0282_cycle_count_assignment_lock.test.sql

  # Function privilege posture (the P0 class).
  supabase/tests/0318_secdef_grants.test.sql
  supabase/tests/0329_function_grants_and_search_path.test.sql
  # 0341 also carries the behaviour change. It made publish_outbox SECURITY
  # DEFINER so that a member's outbox event was no longer dropped by the
  # admin-only table rule; since 0501 (docket S67) only the service role
  # executes it, and its tests 8-10 pin that.
  supabase/tests/0341_manual_writeoff_any_mode_and_outbox_secdef.test.sql
  # Stock writers: post_shipment_shipped (no caller since Shipments was
  # removed) and putaway_transfer (never had a caller) closed to every user
  # role, and anon off five INVOKER stock RPCs.
  supabase/tests/0356_stock_rpc_execute_narrowing.test.sql
  # The PO draft save: RLS and the PO guards still decide for a signed-in
  # caller (SECURITY INVOKER), and po_line_items_not_orderable, the SECURITY
  # DEFINER read past RLS behind its kit/deleted-line refusal, answers only a
  # PO writer (a manager, or purchase_orders:manage) or the service role
  # (tests 57, 73-76). The line guard refuses the same lines on a direct
  # insert without changing what a non-writer is told (78-83).
  supabase/tests/0366_save_purchase_order_draft.test.sql

  # Account disable / session revocation.
  supabase/tests/0308_account_disable.test.sql
  supabase/tests/0309_pin_user_profile_disable_flags.test.sql
  supabase/tests/0310_rls_blocks_disabled_accounts.test.sql
  supabase/tests/0311_restrict_disable_reason_visibility.test.sql
  supabase/tests/0311_user_can_access_inventory_disable_guard.test.sql
  supabase/tests/0312_close_disable_residual_gaps.test.sql
  supabase/tests/0313_stop_notifying_disabled_accounts.test.sql

  # Account identity: verified self-service email change (projection pin + sync).
  supabase/tests/0345_verified_email_change.test.sql

  # Platform console "Last active": a gate-less SECURITY DEFINER reader of the
  # auth schema whose service_role-only EXECUTE grant is its entire control. An
  # authenticated grant would be a cross-tenant login-activity oracle.
  supabase/tests/0351_platform_member_activity.test.sql

  # The "last seen" beacon: the one function in this feature that a signed-in
  # user may call and that WRITES. Its in-body gate (self only, real members
  # only, never an impersonation grant, never a disabled account) is the control.
  supabase/tests/0352_member_last_seen.test.sql

  # Per-person release state. Own-row RLS is the control, and its writer is
  # SECURITY INVOKER precisely so it has no power beyond those policies.
  supabase/tests/0353_user_release_state.test.sql
  # A person's chosen appearance (Liquid Glass, 0418 placeholder number):
  # own-row RLS on the same shape, no delete, anon has nothing, only the known
  # Design and Theme words are stored and a row with neither is refused, a
  # save of one column keeps the other, and the row goes with the account.
  supabase/tests/0418_user_appearance.test.sql
  supabase/tests/0354_module_enabled_honours_comp.test.sql

  # Direct-write lockdown (Phase 0 S1/S2, 2026-09-24): the ledger flag and the
  # guard triggers that refuse direct PostgREST writes to stock, receipts, POs,
  # rentals, maintenance requests, approvals and order lines.
  supabase/tests/0359_ledger_flag_carriers.test.sql
  supabase/tests/0360_purchase_order_guards.test.sql
  supabase/tests/0361_rental_rpcs.test.sql
  supabase/tests/0362_maintenance_request_guard.test.sql
  supabase/tests/0363_order_lines_and_approvals.test.sql
  supabase/tests/0364_ledger_lockdown_enforce.test.sql
  supabase/tests/0365_s2_fulfilment_fixes.test.sql
  # Count lines, AI-scan evidence and count status (S5, 0368): the columns the
  # post trusts are not client-writable, and a closed count cannot be reopened.
  supabase/tests/0368_count_line_column_grants.test.sql
  # Count correctness (S5-C, 0369): stock_movements.via_ledger is stamped by a
  # trigger, never by the writer, so a movement a signed-in user inserts
  # directly (claiming via_ledger, a cycle-count reference, a future date)
  # moves neither an offline count's baseline nor the post's superseded guard;
  # baseline_at is not client-writable; the guard's read is a SECURITY DEFINER
  # probe that answers only inside a ledger transaction.
  supabase/tests/0369_count_correctness.test.sql
  # Exception occurrences (F1-1, 0370): signed-in users hold SELECT only on
  # occurrences, events and sync state, filtered by the one visibility rule
  # (item read scope plus the holdings rule: _exc_occurrence_visible for the
  # RPC re-checks, and the same rule as hashed sets in the SELECT policy,
  # held equal for every reader and row), so warehouse, charter, category
  # and org scoping carry over; the EX counters
  # are closed to the API roles. Only exceptions_sync opens or resolves, and it
  # is service_role only (asserted from the catalog), drops cross-org ids, never
  # resolves a failed, truncated or held rule, and applies evaluations in order.
  # exception_occurrence_act answers "not found" for a row the caller cannot
  # see, needs stock:adjust and write access to the row's warehouse (manager
  # when it has none), refuses a resolved row, and never resolves.
  # item_stock_levels.positive_since is stamped by a trigger that ignores
  # supplied values and leaves the S1 ledger guard in force.
  supabase/tests/0370_exception_occurrences.test.sql
  # Holdings scope for staff (0371): the FOR ALL write policy that gave staff
  # every warehouse's holdings is split into INSERT + UPDATE policies that
  # grant no SELECT; adjust_stock / transfer_stock write holdings through the
  # gated SECURITY DEFINER ledger.apply_holding_delta, so no stock RPC depends
  # on the caller's row visibility (proved with a SELECT policy that hides
  # every holding); every staff RPC path keeps its error codes; the read
  # helpers item_holdings_elsewhere (aggregates only, readable items only, no
  # rows for managers) and location_stock_census (manager or locations:manage)
  # disclose nothing across orgs.
  supabase/tests/0371_holdings_staff_scope.test.sql
  # Targeted recount (F1-2, 0372): start_targeted_recount is SECURITY INVOKER
  # (the count is created under the caller's own RLS) with the service's
  # floors in its body: manager, cycle_counts:assign and stock:adjust (staff,
  # even one granted cycle_counts:assign, viewers and managers missing either
  # permission get 42501); another org's occurrence or item reads as not found
  # (P0002); at most 200 items; a replayed idempotency key returns the first
  # count and a reused key with another request is refused; per-item advisory
  # locks make two concurrent starts one count
  # (scripts/db-concurrency/0372_recount_overlap.sh). _exc_link_recount is
  # SECURITY DEFINER with its gates in the body (INV-25): visibility first, so
  # an invisible occurrence is P0002 and never a 42501 that confirms it
  # exists; manager with cycle_counts:assign; same-org, in-progress count that
  # holds the item. Neither RPC resolves. _latest_count_lines reads every
  # count of an org past RLS, so EXECUTE is service_role only (catalog).
  supabase/tests/0372_exception_recount.test.sql
  # 0372 review fixes: a recount links only to an open count whose line can
  # still re-check the item (cycle_count_line_rechecks, SECURITY INVOKER,
  # authenticated but not anon); a stale live pointer is replaced; a replay
  # returns the stored first answer; the evaluator reads counts as of the
  # evaluation; the sync closes a finished recount before resolving, and an
  # item that can no longer be counted resolves as subject_gone.
  supabase/tests/0372_exception_recount_review.test.sql
  # Draw provenance (0373): which holdings a null-location draw touched is
  # returned by the one draw engine, ledger.apply_level_delta_for (SECURITY
  # DEFINER, gated in its body: staff+ of the item's org, inside a ledger
  # RPC), and written by its caller into stock_movements.draw of the row it
  # inserts next. The stamp trigger refuses a draw outside a ledger
  # transaction (every role) and any later change. The read view
  # stock_movement_holdings is security_invoker (the movement's visibility
  # for every persona) and read-only to every API role. The drawer's scope is
  # cached per transaction by ledger._seal (no API EXECUTE) and cleared by the
  # transaction's own membership, assignment, profile, warehouse and location
  # changes. Every draw still moves holdings exactly as the 0359 body did
  # (differential oracle). security_invariants INV-37..41 keep the engine's
  # callers and the cache's writers honest.
  supabase/tests/0373_draw_provenance.test.sql
  # Verification summaries (F1-3, 0374): item_verification_summaries reads
  # counts and movements past RLS, so it is SECURITY DEFINER with its gates in
  # the body (signed in, member of the org, caller_can_read_item, item in the
  # org): another warehouse's item, another org's item, a non-member and a
  # signed-out caller get no row, and a member of two orgs gets no row for
  # the other org's item. It returns counts only, never movement rows; a
  # member who cannot see the item's movements still gets the true count.
  # At most 500 ids. location_holdings_visible (SECURITY INVOKER) equals
  # item_stock_levels RLS for every persona and location, so a location page
  # never shows hidden holdings as an empty location.
  supabase/tests/0374_verification_summaries.test.sql
  # Photo evidence (F1-4, 0375): the exception-evidence bucket is private,
  # pinned to png/jpeg/webp and 10 MB, with one INSERT policy (the caller's
  # accepted org folder, disabled accounts refused) and no select, update or
  # delete for authenticated. exception_evidence is SELECT-only to signed-in
  # users, visible where the occurrence is. Only exception_evidence_record
  # writes a row, and it is service_role only (catalog, plus an in-body role
  # check that holds after a grant slip); under a lock on the occurrence it
  # judges the UPLOADER with the act gate (not found for another warehouse,
  # another org, a disabled or pending account; refused for viewers and
  # staff without stock:adjust; a manager when there is no warehouse),
  # refuses a resolved occurrence, pins the path to the occurrence's folder,
  # caps live photos at 8, and restores the request claims it borrowed.
  # exception_evidence_remove is a soft remove by the uploader or a manager,
  # through the same gate, only while open; it never deletes. Acknowledge,
  # note, add and remove share ONE gate (_exc_occurrence_can_act, service_role
  # only). Review fixes 2026-09-27: a member may create only the upload name
  # a mint hands out ({uuid}.{ext}), never a thumbnail name; one upload name
  # is one photo (a second record of a recorded upload's uuid, any
  # extension, is 23505 already_recorded BEFORE the gate, open and cap
  # checks) and each thumbnail belongs to one row; the record and remove
  # locks are pinned in the catalog. The concurrent cap is
  # scripts/db-concurrency/0375_evidence_cap.sh.
  supabase/tests/0375_exception_evidence.test.sql
  # Escalate to maintenance (F1-5, 0376): the six escalation columns are
  # written only by exception_escalation_claim / _finish (SECURITY DEFINER,
  # search_path and lock_timeout pinned, authenticated only). Both lock the
  # row after the visibility rule (not found for another org, another
  # warehouse's holding, a disabled account) and call ONE gate
  # (_exc_escalation_refusal: the maintenance module and
  # maintenance_requests:submit; no client role may execute it). A claim
  # under 2 minutes old refuses every other claim and names its holder; a
  # person holds one live claim at a time (a per-caller lock, so parallel
  # calls cannot slip past); a link needs the caller's claim and a request in
  # the same org, for the occurrence's item AND location, made by the caller
  # within 5 minutes, not cancelled, linked nowhere else (a UNIQUE index, so
  # racing finishes cannot link one request twice); linking never
  # acknowledges or resolves. escalation_request_cancelled (a computed
  # field, SECURITY DEFINER) answers one boolean, only for a visible
  # occurrence, reading the link from the table (never the row passed in).
  # The concurrent claim, the racing finishes and one person's parallel
  # claims are scripts/db-concurrency/0376_escalation_claim.sh.
  supabase/tests/0376_exception_escalation.test.sql
  # Order readiness facts (F2-1, 0377): order_readiness_facts reads holds,
  # holdings, other orders and POs past RLS, so it is SECURITY DEFINER with
  # its gates in its body (signed in: 42501; not a member of the order's org,
  # a disabled member, a missing or foreign order: the SAME P0002; the orders
  # module: P0001 module_disabled; more than 200 lines: linesCapped, never a
  # partial answer). Per field: an item the caller cannot read (warehouse,
  # charter, category) is {itemId, visible:false} with no number; Staging
  # sources only where location_holdings_visible; PO numbers, statuses and
  # dates only where purchase_order_visible (held equal to
  # purchase_orders_select for every persona and PO; the FOR ALL write-policy
  # widening pinned in the safe direction), the rest a quantity; other
  # pending demand only for a manager or an orders:approve holder; other
  # warehouses' stock as totals only. It writes nothing and never raises
  # 40001/40P01. The same file proves parity with the frozen fulfilment RPCs
  # (approve, approve_partial, resume, complete_picking) over the shared
  # fixture packages/core/src/orders/readiness-parity-cases.json, and pins
  # the md5 of every function F2 promises not to touch.
  supabase/tests/0377_order_readiness_facts.test.sql
  # Hold available stock (F2-2, 0378): hold_order_stock writes holds
  # (stock_reservations) past RLS, so it is SECURITY DEFINER with its gates
  # in its body: signed in (42501); not a member of the order's org, a
  # disabled member, a missing or foreign order: the SAME P0002; the orders
  # module (P0001 module_disabled); the approve gate, manager or
  # orders:approve (42501, so a viewer or a requester without it never
  # creates a commitment, and staff with an orders:approve override may, as
  # approve lets them); write access to the order's warehouse (42501); a
  # hold status only (P0001 hold_not_applicable). It refuses only with
  # P0001, P0002 or 42501, never 40001/40P01, writes nothing but holds, never
  # more than on hand less every active hold (rentals' included), gives
  # quantities only for items the caller can read (a charter-scoped
  # approver's unreadable item is held the same and only counted), and locks
  # the order and then its items in id order, as approve does. The race for
  # the last units and the lock order against approve and complete_picking,
  # in both start orders, are scripts/db-concurrency/0378_hold_race.sh.
  supabase/tests/0378_order_hold_stock.test.sql
  # Book Order Totals (0379): five SECURITY INVOKER functions (so orders,
  # lines, items and warehouses RLS all apply), each with its gates in its
  # body (signed in: 42501 unauthenticated; a member holding reports:read,
  # else the SAME 42501 forbidden for a non-member, a disabled member or a
  # revoked permission; the orders and books modules: P0001
  # module_disabled), EXECUTE to authenticated only (anon, service_role and
  # PUBLIC revoked). Export mode (every row in one answer) also needs
  # reports:export in the body, so a direct RPC call cannot pull the whole
  # report past the export permission. Every total is limited to the books and warehouses the
  # caller can read: warehouse-, charter- and category-scoped members, and a
  # member of two orgs with a cross-org line planted each way. Filter ids
  # are validated against rows the caller can read. No answer carries
  # requester data; `mine` is a boolean about the caller. Writes nothing and
  # never raises 40001/40P01. The same file holds the brief's acceptance
  # numbers and the reconciliation of totals, pages, drill-downs and exports.
  supabase/tests/0379_book_order_totals.test.sql
  # Book Order Totals by the ORDER's charter (0382): the charter filter is
  # never authorization. Visibility comes first (the four RLS joins, plus
  # E2b: a reader limited to some charters at a warehouse sees there only
  # those charters' orders and orders with no charter), then the chosen
  # charter, which must be one book_order_report_charters lists for the
  # caller (gate 6b, over all statuses and all time). An out-of-scope,
  # another org's or an unknown charter id is ONE refusal (22023
  # invalid_charter, same hint, message and detail) from the page, the
  # export, the drill-down and the lines helper, and the charters block
  # returns no row for it; its own gates are the report's (signed in, the
  # same 42501 forbidden, module_disabled). Charter-, warehouse- and
  # category-limited readers, a two-org manager, "no charter" (never
  # refused), ownership and bill-to charters that must not act as the
  # filter, the by-charter breakdown reconciled to the summary, charter-list
  # parity per persona, the same answers with the leakproof E2b prefilter
  # and the A3 guard removed, Today and This week (Sunday start) in four
  # zones, and the day boundaries.
  supabase/tests/0382_book_order_totals_charter_dates.test.sql
  # Report aggregates answer for the CALLER (0380): the six report_*
  # functions ReportsService used to call through the service role (which
  # handed warehouse- and category-scoped readers other warehouses' SKUs,
  # names, losses and warehouse names) are SECURITY INVOKER plpgsql with
  # their gates in their bodies (signed in: 42501 unauthenticated, the test
  # superuser included; a member holding reports:read, else the SAME 42501
  # forbidden for a non-member, a disabled member or a revoked permission;
  # the bundles module for the bundle pair: P0001 module_disabled), EXECUTE
  # for authenticated (never anon or PUBLIC; service_role kept for the
  # rollout only). The owner, the manager, a two-org manager, an admin with
  # no warehouse assignment and an all-warehouse auditor (each of the last
  # two with and without activity_logs:read) get answers byte-identical to
  # the service role's at 30, 90 and 365 days; staff and a
  # category-scoped viewer get only their readable movements, items and
  # warehouse names; no org B row in an org A answer.
  supabase/tests/0380_report_rpcs_caller_scope.test.sql
  # The weekly digest's reader (services/digest.ts) restates the SELECT
  # policies of items, purchase orders, warehouses, cycle counts and count
  # lines, and the helpers they call, for a cron that reads with the service
  # role. Hash pins: a changed
  # policy or helper fails here until the reader is changed to match.
  supabase/tests/digest_reader_policies.test.sql
  # Change an order's needed-by (F2-4, 0383): revise_order_needed_by writes
  # the order's needed-by and moves its Schedule event past RLS
  # (schedule_events_update is creator-or-manager, and an approver with an
  # orders:approve override is neither), so it is SECURITY DEFINER with its
  # gates in its body: signed in (42501); not a member of the order's org, a
  # disabled member, a missing or foreign order: the SAME P0002; the orders
  # module (P0001 module_disabled); the approve gate, manager or
  # orders:approve (42501; staff WITH the override succeed, a viewer or staff
  # without it never write); write access to the order's warehouse (42501);
  # a closed order (P0001 order_closed); a past or null date and a missing
  # reason (22023); a stale edit (P0001 needed_by_changed with the current
  # value). EXECUTE to authenticated only. It refuses only with 42501, P0001,
  # P0002 or 22023 (never 40001/40P01), writes only the order's needed-by and
  # its scheduled or in-progress event (start, end, description, both
  # reminder stamps cleared), never creates an event, never notifies, and
  # locks the order row FOR UPDATE; an equal value writes nothing. The race
  # of two approvers (exactly one wins) is
  # scripts/db-concurrency/0383_needed_by_race.sh.
  supabase/tests/0383_revise_order_needed_by.test.sql
  # A Schedule event's order link and assignee are the server's (0384):
  # authenticated holds INSERT and UPDATE on every schedule_events column
  # except order_request_id and assigned_user_id, so a viewer, staff, a
  # manager or the owner linking an event to an order (which took the order's
  # one slot in schedule_events_order_request_uniq, so its real event got
  # 23505, and let an approver's revise_order_needed_by move the linker's
  # event), another org's manager linking to this org's order, a creator
  # re-linking, and anyone naming an assignee (the reminder cron emails any
  # assignee) are each 42501 and write nothing; anon writes nothing. The insert
  # and update WITH CHECK also require the linked order to be in the event's
  # org (0362's order_request_in_org), so a two-org member cannot move a
  # linked event to the other org. The order side is fixed too: authenticated
  # may UPDATE every order_requests column but organization_id, so a two-org
  # manager moving an order (and its event's link) to the other org is 42501;
  # a viewer re-keying or backdating an event is 42501. The phone's and the
  # Schedule page's writes, edits of an order's event by its creator or a
  # manager, the web's user-client order writes (notes, deny, pick slip,
  # packing slip, staging, assignDelivery, in transit), the order flows' admin
  # writes and the needed-by revision keep working.
  supabase/tests/0384_schedule_event_order_link.test.sql
  # Draft a PO for an order's shortfall (F2-5, 0385): draft_order_shortfall_pos
  # is SECURITY INVOKER, so the purchase order write policies
  # (purchase_orders_insert and _update, purchase_order_items_insert, _update
  # and _delete since 0491), idempotency_keys_write and the 0359/0360/0364 PO
  # guards decide exactly as for a hand-made draft, with the floors also in
  # its body: signed in (42501); not a member, a disabled manager, a missing
  # or foreign order: the SAME P0002; the orders and purchase_orders modules
  # (P0001 module_disabled); a manager (staff WITH a purchase_orders:manage
  # override and viewers: 42501 manager_required, since idempotency keys are
  # manager-only), holding purchase_orders:manage (42501), with write access
  # to the order's warehouse. EXECUTE to authenticated only; the three
  # helpers are IMMUTABLE and never anon. No function of 0385 names the
  # holdings table (INV-33): stock comes from order_readiness_facts. It takes
  # the reorder drafts' advisory lock (the 0366 key), recomputes what may be
  # drafted after it and REFUSES anything above it (P0001 shortfall_changed
  # with the current numbers; never clamped), refuses kits, deleted, moved
  # and unreadable items, writes one draft per supplier plus one with none,
  # all or nothing (a PO number taken for the second draft leaves no draft
  # and no key), replays an idempotency key's first answer and refuses the
  # key with another request, never raises 40001/40P01 and notifies nobody.
  # Parity with core's draftable over the shared readiness fixture. The race
  # of two buyers (exactly one wins) and a reorder draft racing a shortfall
  # draft are scripts/db-concurrency/0385_shortfall_race.sh.
  supabase/tests/0385_order_shortfall_po.test.sql
  # Confirm the counted number of a count difference (count differences R2,
  # 0386): exception_confirm_count is SECURITY DEFINER (search_path and
  # lock_timeout pinned), EXECUTE to authenticated only (not anon, not
  # service_role). It answers "not found" for a row the caller cannot see (another
  # warehouse, another org), then the act gate against the ITEM's live
  # warehouse (a manager without stock:adjust and a viewer: 42501
  # not_permitted), then the state (a recount or another count about to
  # settle it, a newer count, an item that cannot be counted, stock on record
  # that moved, a count line already confirmed: never 23505), then the
  # counter or a manager (42501 not_counter), in core countConfirmGate's
  # order (the fixture's reader x state matrix, cell by cell). It takes the
  # org's sync lock before the row, writes no stock, one count_confirmed
  # event (no client event id, no resolved event), and replays from stored
  # state. The six confirmed_* columns are readable and writable by no API
  # role but service_role; the reason and kind CHECKs admit only the new
  # values. exceptions_sync minus its lines tagged 0386 is the 0372 body, and
  # its step 2b holds a confirmed line (never across orgs, never on a
  # malformed id). exception_occurrence_act, the count functions and the
  # visibility and act-gate helpers are frozen (md5). The races (confirm vs
  # sync, both orders; a lock-less confirm and a sync without 2b reproduce the
  # second raise; confirm vs recount; 55P03 at 5 s) are
  # scripts/db-concurrency/0386_confirm_vs_sync.sh.
  supabase/tests/0386_exception_confirm_count.test.sql
  # Only the order actions approve an order or move it along a stock edge
  # (S0, 0387): a SECURITY INVOKER BEFORE UPDATE guard, keyed on current_user
  # being authenticated or anon and on the status EDGE (never the new value
  # alone), refuses a raw PATCH to approved by a manager or a staff approver
  # (also in bulk and through an upsert), every other RPC-owned edge (cancel,
  # picking complete, completed, backordered, resume, reopen, close partial:
  # 24 of the transition trigger's 30 edges, one TAP line each), and any
  # change to approved_by or approved_at, all 42501 with a stable hint
  # (status_through_rpc_only, approval_through_rpc_only), never 40001/40P01.
  # The six edges the web writes through the user client still go through
  # with RETURNING *, and so does a notes save on an approved order.
  # authenticated loses UPDATE on 38 columns (21 only the RPCs or the admin
  # client write, 17 under owner decision O5) and TRUNCATE, REFERENCES,
  # TRIGGER and MAINTAIN; anon loses every privilege on the table. Proven
  # with the column grant put back inside a self-undoing subtransaction, the
  # guard alone still refuses the approval forgery. Every DEFINER edge
  # (approve, approve partial, cancel, complete and reopen picking, resume,
  # close partial, both signatures, the picker claims, the needed-by
  # revision), the admin client and the approved_by FK's SET NULL on account
  # deletion (run as the table owner even when the deleting session is
  # authenticated) still work. The writer census scans every schema: only
  # the two approval bodies assign approval values, no SECURITY INVOKER
  # function updates the table (UPDATE or MERGE), and the 15 DEFINER
  # writers (whoever may execute them; a trigger function needs no EXECUTE)
  # are pinned by name and owner, as is every DEFINER function that inserts,
  # merges or deletes order rows (today only the expired-confirmation
  # cleanup: a DEFINER insert runs as postgres, which the insert guard does
  # not hold). The two-session proofs are
  # scripts/db-concurrency/0387_workflow_guard_race.sh; the migration's lock
  # footprint (no lock that stops an order read while the push runs) is
  # scripts/db-concurrency/0387_migration_lock_footprint.sh.
  supabase/tests/0387_order_workflow_guard.test.sql
  # Explicit order numbers and account deletion (0388): authenticated holds
  # INSERT on order_requests only for the 13 columns create_order_request
  # names, so no member can insert an order with order_number = bigint max
  # (every later order in the organization then failed 22003), and none can
  # set id, updated_at, internal_notes, requester_org_label, created_at or a
  # workflow column on insert; one TAP line per refused column, read from the
  # catalog. service_role, postgres, the public link and the portal still
  # insert. Deleting the account of a requester (internal with no email, or
  # portal) succeeds: a SECURITY INVOKER trigger stamps requester_deleted_at
  # only when a non-API role nulls a requester whose profile is gone, and
  # identity_chk accepts the stamp; a live requester nulled by service_role
  # still fails 23514, an API role never stamps (proven with the column grant
  # put back), and no order gains the person's email, name or phone. Approver,
  # picker, canceller and cycle-count counter deletions null every user
  # column; other rows stay byte-identical. account_deletion_check (DEFINER,
  # service_role only, refuses an authenticated or anon JWT, lock_timeout
  # 900ms) dry-runs the delete and always undoes it; it is the only function
  # in any schema that deletes from auth.users or user_profiles. Nothing in
  # public or auth is DEFERRABLE (the dry run would miss a deferred check),
  # and the only NOT VALID constraint is delivery_target_chk, whose legacy
  # rows refuse a deletion (pinned, and the refusal proven).
  # The two-session proofs (delete against approve, the dry run against a
  # row lock, numbering) are scripts/db-concurrency/0388_requester_delete_race.sh;
  # the lock footprint is scripts/db-concurrency/0388_migration_lock_footprint.sh.
  supabase/tests/0388_order_number_and_requester_deletion.test.sql
  # Approval follows the permission (0390, security slice D): the ten
  # approval-class order functions and the three order policies decide with
  # has_permission(orders:approve) alone, so a manager whose orders:approve is
  # revoked is refused (approve, partial, close, resume, reopen, assign picker,
  # cancel someone else's order, hold, needed-by, other pending demand, a raw
  # notes update, an on-behalf order, a line on another member's order) and a
  # staff member granted it is answered. Each body changed by exactly one edit
  # (put the role term back and it is production's pre-0390 body), and so did
  # each whole definition (the header is unchanged too). The two writers that
  # shared the update policy are SECURITY DEFINER functions with their own
  # gates: assign_order_delivery (orders:assign_delivery AND orders:approve,
  # warehouse write, staged, a member driver: a revoked manager cannot make
  # themself the driver) and mark_order_in_transit (warehouse write, a
  # delivery, staged under the row lock, a driver, orders:approve: owner
  # decision O3 refuses a staff driver without it). Census: no function or
  # policy keeps the role-or-permission gate. The two-session proofs are
  # scripts/db-concurrency/0390_delivery_rpc_race.sh; the lock footprint (one
  # NOWAIT prelude, including the auth, storage and realtime tables supautils
  # 3.4.0 locks on policy changes) is
  # scripts/db-concurrency/0390_migration_lock_footprint.sh.
  supabase/tests/0390_approval_follows_permission.test.sql
  # One create path, no duplicate order (0391, phone ordering PO-2): every
  # order goes through place_order_request (INVOKER), which checks the placer
  # is the caller BEFORE the key (a pending send another account left on a
  # shared browser is never placed under this one), takes the key's advisory
  # lock, answers a replay before any floor, records refusals under the key,
  # and creates through the frozen create_order_request (a self-submit
  # carries no requester name or email). order_submissions: each member reads
  # only their own rows, and an insert is accepted only while
  # stockpilot.order_submit holds this transaction's id, raised inline by the
  # two writers alone (census); 'on' or another transaction's id opens
  # nothing. On-behalf ordering follows orders:approve (slice D). The
  # placer's rows go with their account (0393: a CASCADE key on user_id;
  # account deletion with submissions succeeds). The shape
  # rules are generated from core's parity fixture (pre-check 3). The
  # two-session proofs are scripts/db-concurrency/0391_place_order_races.sh.
  supabase/tests/0391_place_order_request.test.sql

  # Storage and attachment exposure.
  supabase/tests/0026_avatar_logo_buckets.test.sql
  supabase/tests/0142_order_attachments_read_floor.test.sql
  supabase/tests/0315_maintenance_photos_bucket.test.sql
  supabase/tests/0323_storage_path_shape_constraints.test.sql
  supabase/tests/0324_validate_storage_path_and_nonneg_constraints.test.sql
  supabase/tests/0326_storage_path_floor_completion.test.sql
  # Item photos follow the item (0381): item_images rows and item-images
  # objects (both path shapes, {org}/items/{item}/{file} and the books import
  # {org}/{item}/{file}) are readable only through an item the caller can
  # read, per persona (owner, admin, manager, all-warehouse auditor, staff,
  # charter-scoped staff, category and warehouse viewers, another org,
  # disabled, pending, anon; the service role still reads all). A duplicated
  # item's shared file (master and thumbnail) reads through the duplicate's
  # row, and the SECURITY DEFINER set behind that answers per caller, from the
  # caller's own orgs only (another org's rows cannot slow it). Rows and
  # objects are writable only for an item the caller can read and change, at a
  # path that names it in its own org's folder (or, for a row, a path a
  # readable row already carries: duplicates, duplicates of duplicates);
  # never a new name in another item's folder, another org's item or folder,
  # an unreadable item's object, a third shape, or a non-uuid folder (a plain
  # refusal, not a cast error). The books cover upsert is pinned, and for
  # every persona every stored file a readable row carries is readable (so
  # copying a carried path into a new row can never reveal one).
  supabase/tests/0381_item_images_item_scope.test.sql

  # Auth material and trusted writers.
  supabase/tests/0025_notification_writers.test.sql
  supabase/tests/0027_mfa_recovery_codes.test.sql
  supabase/tests/0330_share_token_hash_at_rest.test.sql
  # Order secrets, expand (0389): a packing slip's signature token is minted
  # by generate_order_packing_slips (SECURITY DEFINER; gates in its body:
  # signed in, member, orders module, orders:approve, warehouse write; under
  # the order row lock, picking complete or a regenerate, unsigned) as 32
  # random bytes kept only in order_request_secrets, while the order row every
  # member reads (RLS, realtime, the v1 order route) holds its sha256.
  # order_request_secrets has RLS on, no policy, no privilege for anon or
  # authenticated, only the four DML privileges for service_role, is not
  # published, and cascades with its order. confirm_order_signature (frozen)
  # completes with the digest and records nothing with the raw token, so a
  # member who reads the column cannot complete a hand-over through it; a
  # viewer reads only the digest. order_return_token_ensure is service_role
  # only, atomic and never rotates (an issued side token or an emailed column
  # token is kept). The frozen bodies keep their md5. The two-session proofs
  # (two mints, mint against reopen, a no-lock mint) are
  # scripts/db-concurrency/0389_mint_race.sh; the lock footprint is
  # scripts/db-concurrency/0389_migration_lock_footprint.sh.
  supabase/tests/0389_order_secrets_expand.test.sql
  # Order secrets, contract (0392, slices C and E, plan item 14): the data
  # block, replayed from the statements the CLI recorded, hashes every raw
  # signature token in place and copies only the live ones to the side table,
  # leaves 0389 digests alone, moves return and track tokens with the same
  # value and nulls the columns, nulls the removed shipments' expired tokens,
  # and changes no other column (updated_at included); every one of its
  # abort-on-mismatch checks is proven to raise on a planted mismatch, with
  # nothing applied. The lock prelude takes EXCLUSIVE (never ACCESS
  # EXCLUSIVE) first. authenticated loses UPDATE on the signature token, its
  # expiry, the packing-slip, delivery-assignment and in-transit columns (a
  # raw PATCH can no longer plant a token or name a driver); the restated
  # guard allows four edges, holds those nine columns behind their revokes,
  # stamps the pick slip and the staging only on their own edge with the
  # caller's id at the database's clock, stages pickup and delivery orders
  # only their own way, and writes a denial reason only with the denial. The
  # two-session proofs are scripts/db-concurrency/0392_secrets_contract_race.sh;
  # the lock footprint is scripts/db-concurrency/0392_migration_lock_footprint.sh.
  supabase/tests/0392_order_secrets_contract.test.sql
  # Every member can delete their own account (0393, security slice A3): no
  # key to a person refuses a deletion (the RESTRICT and NO ACTION business
  # keys and the invites cascade are SET NULL; nine NOT NULL person columns
  # sit behind an exactly-one CHECK), and the person-key census is pinned.
  # deleted_users on the 16 narrow-scope tables is stamped only when a
  # non-API role nulls a person column whose account is gone: an API role
  # never sets, clears or changes a stamp, a live person nulled by
  # service_role or postgres is never stamped, a profile-only delete fails
  # closed. The account trigger (DEFINER, before any cascade) locks the
  # owner rows of every organization the person belongs to and their own
  # rows, re-reading until every owner row is locked, refuses
  # the only owner of an organization with other members (P0001
  # organization_last_owner; impersonation seats are neither owners nor
  # members), then releases open counts, picks, deliveries, schedule
  # entries, maintenance owners, escalation claims and warehouse managers,
  # expires pending invites and drops the person from the notification
  # audience. The schedule writer lets a deleted creator's null stand (no
  # dangling key anywhere afterwards). transfer_org_ownership locks both
  # rows and checks both updates. The membership guard lets an API caller
  # change only role, is_delivery_driver and all_warehouses on a membership
  # and never insert an "Act as" seat (review: admins could rewrite the
  # owner's row). The F12 delivery-target check is validated with the five
  # legacy orders exempt by primary key in their legacy shape. The
  # two-session proofs (release against assign, last owner against a joining
  # member and against a transfer, two owners at once, a transfer racing two
  # deletions, the dry run against a row lock, the person's own pick and
  # count line) are scripts/db-concurrency/0393_account_delete_race.sh;
  # the lock footprint is scripts/db-concurrency/0393_migration_lock_footprint.sh;
  # the marker's write overhead on the log tables (ordinary writes never call
  # it) is scripts/db-concurrency/0393_marker_write_overhead.sh.
  supabase/tests/0393_account_deletion_for_everyone.test.sql
  # Returns RX-1 (0394, INV-C6): every RMA transition runs through a gated
  # SECURITY DEFINER function (signed in, member, Returns module,
  # returns:manage, warehouse write) and the four write policies follow
  # returns:manage, so a manager revoked by override is refused by the
  # functions AND by a raw PostgREST insert or update. anon holds nothing;
  # authenticated updates exactly eight returns columns and no return_lines
  # column; the guards refuse an insert at a later status, a forged stamp, a
  # raw close and an applied line; return_decisions is append-only and read
  # only with returns:read or returns:manage. A restock to a rack is honoured
  # only for a location the pick provenance proves and is revalidated under
  # lock at the close. The ledger helpers are INVOKER with no API EXECUTE.
  # The close, approve and plan races are
  # scripts/db-concurrency/0394_return_close_races.sh; the lock footprint is
  # scripts/db-concurrency/0394_migration_lock_footprint.sh.
  supabase/tests/0394_returns_lifecycle_original_rack.test.sql
  # Order and stock guards (0395, small fixes slice 2): the requester cancels
  # their own order only at pending approval; cancel and reopen link their
  # movements to the order; the adjust, transfer, count-post, receipt-post,
  # receipt-reverse and kit-assembly wrappers refuse a direct call without the
  # permission the app checks first (not inside another ledger call, not for
  # service_role, not for a row the caller cannot read); no soft delete of an
  # item with stock on record or a holding, for any role; order_requests_update
  # follows write access to the order's warehouse on every user-client edge;
  # a paper signature by the driver needs a member with Orders on; no kit line;
  # the partial-approval notification. Every restated body is production's
  # with its added block removed. The lock footprint is
  # scripts/db-concurrency/0395_migration_lock_footprint.sh.
  supabase/tests/0395_order_stock_guards.test.sql
  # Returns RX-2 (0396, INV-C7): an exchange's replacement order is written
  # only by its RMA's functions (returns:manage, orders:approve, both
  # modules, warehouse write), held through approve_partial, one per approved
  # revision (keys, the revision and a partial unique index); the link
  # column has no API grant and never changes; the return-first gate holds
  # its pick slip until the returned item is received or a manager released
  # THAT order; only the RMA's functions may cancel or deny it; its lines are
  # fixed; return_exchange_lines is read-only to members. The double
  # approval, substitution and cancel against picking, and receive against
  # early release races are scripts/db-concurrency/0396_exchange_races.sh;
  # the lock footprint is scripts/db-concurrency/0396_migration_lock_footprint.sh.
  supabase/tests/0396_returns_exchange_staff.test.sql
  # Returns RX-4 (0397, INV-C7): "Close the rest" closes a part-handed-over
  # replacement's backorder only from its RMA (received or closed), gated in
  # the 3.3.1 order (returns:manage, orders:approve, write access to both the
  # original's and the replacement's warehouse), under the transaction-bound
  # flag, with a non-head decision and a replay; the requester token lookup
  # is a service-role POST; a requester create key-shares only its line's own
  # options; a used-up line offers no sizes. The two-session proofs are
  # scripts/db-concurrency/0397_returns_followups_races.sh; the lock
  # footprint is scripts/db-concurrency/0397_migration_lock_footprint.sh.
  supabase/tests/0397_returns_followups.test.sql
  # Returns RX-4 (0398, INV-C6, the contract): authenticated holds SELECT only
  # on returns and return_lines; every direct PostgREST write is refused by
  # privilege, every function path still passes, and the guards stay as
  # defence in depth. The lock footprint is
  # scripts/db-concurrency/0398_migration_lock_footprint.sh.
  supabase/tests/0398_returns_contract.test.sql
  # Exchange limits per order line (0522, docket B21 13.15 and B109 part 1):
  # return_exchange_line_limits tells the server how many units of each
  # handed-over line can still be exchanged. SECURITY DEFINER with an empty
  # search_path and EXECUTE to service_role only (a member, the order's own
  # requester and a signed-out caller are refused); its numbers are the line
  # budget the create applies, and the create stays the authority. The lock
  # footprint is scripts/db-concurrency/0522_migration_lock_footprint.sh.
  supabase/tests/0522_return_exchange_line_limits.test.sql
  # Ungroup (0399, slice G1): split_item_sku gives a record that shares its
  # SKU a fresh SKU of its own. SECURITY DEFINER with EXECUTE to
  # authenticated only (anon, service_role and the private steps none); the
  # caller's items:update and write scope are checked before any write and
  # again under the row lock; visible siblings are decided by
  # caller_can_read_item, so a record the caller cannot read (another
  # charter, another category) never changes the answer and an unreadable id
  # answers item_not_found like an unknown one; item_grouping_requests has
  # RLS on and no API privilege. The two-session proofs (busy, double tap, a
  # scope move between the checks and the lock) are
  # scripts/db-concurrency/0399_split_sku_races.sh.
  supabase/tests/0399_ungroup_shared_sku.test.sql
  # Group selected (0400, slice G2): explicit display groups. The two tables
  # have RLS on with SELECT only (a membership is readable exactly when its
  # record is; a group only through a readable live record) and no write
  # privilege for any API role; apply_item_grouping is SECURITY DEFINER with
  # EXECUTE to authenticated only, checks items:update and each record's read
  # and write scope (again under the NOWAIT locks), refuses a hidden id like
  # an unknown one, never moves a record out of another group without an
  # explicit per-record decision, and writes no item row, stock or product
  # family; the INVOKER preview never names item_stock_levels (INV-33). The
  # two-session proofs are scripts/db-concurrency/0400_item_display_groups_races.sh.
  supabase/tests/0400_item_display_groups.test.sql
  # Ordering visibility (0413): order_catalog_visible is written only by
  # set_order_catalog_visibility (SECURITY DEFINER, EXECUTE to authenticated):
  # the item guard refuses every other UPDATE of the column, service_role
  # included. The write checks can_manage_order_catalog (explicit deny, then
  # allow, then role default, the owner included), the app's MFA rule (a
  # 48-case parity table) and the caller's read scope (set-based, held equal
  # to caller_can_read_item and RLS per persona; a foreign or unreadable id
  # refuses the whole call naming only the caller's ids). The key's exception
  # rows are written only by platform_set_permission_exception (service_role):
  # org admins, owners and service-role writes of the key, role rows and the
  # global defaults are refused in the database. The new-demand gate on
  # order_request_lines refuses a hidden item for every writer and leaks
  # nothing about an item the writer cannot read. The two-session proofs are
  # scripts/db-concurrency/0413_hide_vs_submit.sh and 0413_exchange_reissue_vs_hide.sh.
  supabase/tests/0413_order_catalog_visibility.test.sql
  # Order signature images (0414, owner decision O1): the data block, replayed
  # from the recorded statements, copies every stored image to the side table
  # byte for byte BEFORE it nulls the row, and each abort check raises on a
  # planted mismatch with nothing applied; the capture trigger (SECURITY
  # INVOKER, executable by nobody, BEFORE UPDATE OF signature_data_url,
  # signed_at) moves an image confirm_order_signature writes before the row
  # is stored, so no member (a viewer included) reads it, and clears it when
  # resume_fulfillment resets the hand-over. The two-session proofs are
  # scripts/db-concurrency/0414_capture_race.sh; the lock footprint is
  # scripts/db-concurrency/0414_migration_lock_footprint.sh.
  supabase/tests/0414_order_signature_images.test.sql
  # Kit checks (0415, written as 0404; docket S4 with S9's component
  # organization check):
  # assemble_bundle and distribute_bundle build no kit from a bundle with no
  # required component and refuse a component of another organization, whoever
  # can see it; a distribution's event must be the kit organization's (its one
  # distribution slot cannot be taken from outside); distribute_bundle refuses
  # a direct call without bundles:distribute unless it is the Schedule's
  # completion of a completed event naming that kit, quantity and warehouse;
  # bundle_components_write needs the item in the bundle's organization and
  # bundles:manage and refuses the bundle's own kit item; the bundle write
  # policies follow bundles:manage; bundle_distributions takes no raw API write
  # (ledger-only guard). Review fixes: both bodies refuse a component that is
  # the kit's own item (no kit made from nothing through the stale kit-item
  # copy) and a kit item that is not the kit's own (another organization's,
  # not a kit item, or named by a second bundle); the bundles guard stops a
  # raw API write of phantom_item_id and a move to another organization. Each
  # fix is removed in an undone subtransaction to show its probe pass again,
  # and the migration's own preflight is replayed from the recorded statements.
  # The two-session proofs are scripts/db-concurrency/0415_kit_races.sh; the
  # lock footprint is scripts/db-concurrency/0415_migration_lock_footprint.sh.
  supabase/tests/0415_bundle_component_checks.test.sql
  # Approver warehouse scope (0416, security slice E): approve_order_request,
  # approve_partial, close_partial, resume_fulfillment and reopen_picking
  # refuse a caller without write access to the order's warehouse
  # (user_can_access_warehouse 'write', the order update policy's term;
  # 42501 forbidden, hint warehouse_write), so a staff member granted
  # orders:approve acts only where they work and a viewer granted it
  # nowhere; owners, admins and managers are unaffected. cancel_order_request
  # asks it on the approver's path only, decided on the row it locks (the
  # requester's own pending cancel asks no warehouse), and an order with no
  # requester account (a public link, a deleted account) is nobody's own
  # order, so only an approver cancels it; the person who placed an order
  # cancels it as its requester only while they hold orders:request there
  # (has_permission: a member removed from the organization, a disabled
  # account, a revoked member and a portal customer are refused). Every
  # restated body is production's with its added blocks removed, and taking
  # each block out lets the refused call through. The two-session proofs are
  # scripts/db-concurrency/0416_cancel_scope_race.sh; the lock footprint is
  # scripts/db-concurrency/0416_migration_lock_footprint.sh.
  supabase/tests/0416_order_functions_warehouse_scope.test.sql
  # Recovery codes at aal2 (0417, docket S50b; no check reads the number):
  # the database now asks for the same two-step sign-in level the app
  # already asks for before it makes new recovery codes.
  # generate_mfa_recovery_codes() refuses an aal1 token, a token with no aal
  # claim and the request.jwt.claim.sub-only setup (42501, hint aal2_required,
  # the Settings action's sentence) before it touches a row, so the person's
  # codes stay as they were; an aal2 token still makes ten that replace the old
  # set. The body is 0103's plus the five lines tagged S50b (taking them out
  # lets the refused call through), the header and the ACL are byte for byte
  # as before, consume_mfa_recovery_code() is not changed, and the migration's
  # own preflight is replayed from the recorded statements. The lock footprint
  # is scripts/db-concurrency/0417_migration_lock_footprint.sh.
  supabase/tests/0417_recovery_codes_need_aal2.test.sql
  # Cycle count release (0419, docket item S42): release_cycle_count refuses
  # everyone but a manager of the count's organization on a count with no
  # assignee (the old check was NULL there and refused no one: any signed-in
  # account of any organization that knew the id released the count and got
  # its row back past row level security; a non-manager assignee's second
  # release after the first went through is refused now too), and refuses
  # the assignee once has_permission stock:adjust no longer holds for them in
  # the count's organization (a member removed from it, a disabled account,
  # an expired act-as seat, a viewer, a member whose stock:adjust was
  # revoked). Managers are unaffected, with or without stock:adjust, on their
  # own counts too, and the assignee's rule is that permission, not a rank (a
  # viewer granted stock:adjust releases their own count, as the app
  # allows). The restated body is production's with its two added blocks
  # removed, and taking each block out lets the refused calls through. The
  # two-session proof is scripts/db-concurrency/0419_release_race.sh; the
  # lock footprint is scripts/db-concurrency/0419_migration_lock_footprint.sh.
  supabase/tests/0419_release_cycle_count_assignee_check.test.sql
  # Permission override updates (0420, docket S62): the database asks for the
  # same permission the app asks before a restriction changes. The UPDATE
  # rules of user_permission_overrides and role_permission_overrides ask of
  # the row being changed what their DELETE rules ask (0322); WITH CHECK
  # stays 0215's. The lock footprint is
  # scripts/db-concurrency/0420_migration_lock_footprint.sh.
  supabase/tests/0420_permission_override_updates_follow_0322.test.sql
  # Category reads (0421, docket S49): categories_select reads the membership
  # set stock_movements_select reads and the two category sets
  # inventory_items_select reads (the same rows for 13 personas), and
  # user_can_see_item_category answers service_role only. The lock footprint
  # is scripts/db-concurrency/0421_migration_lock_footprint.sh.
  supabase/tests/0421_categories_select_category_sets.test.sql
  # Cycle count assignment lookups (docket S87; no check reads the number):
  # release_cycle_count, assign_cycle_count and force_reassign_cycle_count
  # look the count up in the organizations the caller is an active member of
  # (is_org_member) first, and answer a count outside them as an id that does
  # not exist (P0002 cycle_count_not_found, no detail, no hint); a member of
  # the count's organization gets every answer they got before. Each body is the one it replaced plus one block
  # tagged S87 (taking it out gives the body it replaced; a mutation line
  # shows the answers above depend on it), and the migration's preflight is
  # replayed from the recorded statements.
  supabase/tests/0498_cycle_count_assignment_member_lookup.test.sql
  # Order function lookups (docket S88): thirteen order functions look the
  # order (or order line) up in the organizations the caller is an active
  # member of first and answer one outside them as an id that does not exist
  # (P0002 order_request_not_found / order_request_line_not_found); a member
  # gets every answer they got before (each body against itself without the
  # S88 block).
  supabase/tests/0499_order_functions_member_lookup.test.sql
  # Invite charter list and first-stock lookup (docket S100): the invite
  # insert rule checks every charter_ids element against the organization;
  # the first-stock trigger uses a warehouse's Unplaced location only for a
  # warehouse of the item's own organization.
  supabase/tests/0500_invite_charter_list_and_seed_lookup.test.sql
  # Connector export events (0501, docket S67, the database half):
  # publish_outbox executes for the service role only and its body refuses
  # every other caller; outbox_events keeps its manager read rule, has no
  # member write rule, anon holds no privilege on it and authenticated
  # SELECT alone. The web app records every event through its service client
  # (src/test/outbox-publish-sites.guard.test.ts).
  supabase/tests/0501_publish_outbox_service_role_only.test.sql
  # Who may write the connector tables: no function anon or authenticated may
  # execute writes or names one, and the member write rules on them are
  # exactly a named list (each with its reason); planted probes prove each
  # detector.
  supabase/tests/0501_export_queue_writers.test.sql
  # A missed export event is noted and recorded once (0528, docket B85): only
  # the member whose action it was notes it, for a record of the
  # organization their request runs in that they could act on, less than 24
  # hours old; only the service role records it, through publish_outbox,
  # once, never after 24 hours and never for a record that is gone,
  # cancelled or reversed; the table is nobody's to write, and no trigger
  # notes or records anything. The two-session proof is
  # scripts/db-concurrency/0528_two_runs_one_event.sh; the lock footprint is
  # scripts/db-concurrency/0528_migration_lock_footprint.sh.
  supabase/tests/0528_missed_export_event_requeue.test.sql
  # Small rule terms (0502, docket S103): a member updates only read_at of a
  # notification and only body, edited_at and deleted_at of a procedure
  # comment; a category names only its organization's size scale or a
  # system scale; category access records the signed-in person as
  # assigned_by.
  supabase/tests/0502_small_rule_terms.test.sql
  # Category access recorded by the database (0503, docket S111): every grant
  # given, taken away or moved writes an audit row in its own transaction,
  # through the Data API and through set_user_category_access alike.
  supabase/tests/0503_category_access_recorded.test.sql
  # Organization logo (0504, docket S18): an API role writes an empty logo
  # link or one file in the organization's own folder of the logo bucket, at
  # the address its sign-in token was issued by.
  supabase/tests/0504_org_logo_own_storage.test.sql
  # Act-as seat expiry (0505, docket S47): the subject-scoped access gates,
  # their two siblings and ledger._seal's warehouse arm refuse an expired
  # seat; a maintenance request and its photos change only for a manage
  # holder or the request's own requester.
  supabase/tests/0505_act_as_expiry_in_access_gates.test.sql
  # Retry keys (0506, docket S104): read by managers and above only.
  supabase/tests/0506_retry_keys_read_by_managers.test.sql
  # Product group size scale (0507): a group names only its organization's
  # size scale or a system scale; a stored scale may be kept.
  supabase/tests/0507_product_group_size_scale.test.sql
  # Subject gates (0508, docket S53): user_can_access_warehouse and
  # user_can_access_inventory answer only for the caller, an admin of the
  # warehouse's organization or the service role; the code that asks about
  # another member calls the definer-only twins (INV-43 holds every caller).
  supabase/tests/0508_subject_gates_answer_for_the_caller.test.sql
  # Act-as seat expiry in member checks (0509): the maintenance guard's local
  # owner check, create_rental's borrower check and caller_is_warehouse_scoped
  # carry the expiry term the access gates carry since 0505.
  supabase/tests/0509_act_as_expiry_in_member_checks.test.sql
  # Email change record (0511, docket S121): the app's own record of the
  # email changes it starts is the service role's alone (row security on, no
  # policy, no privilege for anon or authenticated), and it goes with the
  # account.
  supabase/tests/0511_email_change_requests.test.sql
  # Notice audience (0422, docket S36a): the New order request alert goes to
  # the members who hold orders:approve and can write in the order's
  # warehouse, and every notice the database writes goes only to a current
  # member of the organization (an accepted membership that is not an Act-as
  # seat, on an account that is not disabled). Both helper functions answer
  # service_role only. The lock footprint is
  # scripts/db-concurrency/0422_migration_lock_footprint.sh.
  supabase/tests/0422_notice_audience_follows_permission.test.sql
  # Audit rows (S80): the id is the only unique index, a later try with an id
  # already there writes and changes nothing, and neither a member nor a
  # signed-out caller can insert an audit row.
  supabase/tests/audit_logs_row_id_contract.test.sql
  # References in their own organization (0423): an item's warehouse and
  # category, a location's parent and an event's warehouse belong to the
  # row's organization, for every rank (the rules' *_in_org terms; the item
  # guard asks a member's insert for the warehouse). NULL passes.
  supabase/tests/0423_item_location_and_event_references_in_own_organization.test.sql
  # References in their own organization, and a fixed organization (0462): a
  # stock or put-away row's bins and item, a category's parent and a category
  # assignment's category belong to the row's organization, for every rank
  # (bin_in_org, item_in_org, category_in_org; set_user_category_access asks
  # it too), and an API role cannot change the organization of a warehouse,
  # a location, a bin or a category.
  supabase/tests/0462_bin_and_category_references_and_fixed_organization.test.sql
  # A fixed organization (0463): an API role cannot change the organization
  # of a customer, a stored API key, a connection, a connection mapping, a
  # sync log entry, a notification endpoint, a public request link, a queued
  # event, a supplier or a charter (tg_organization_id_fixed on each table).
  supabase/tests/0463_organization_fixed_on_connected_records.test.sql
  # Retry keys (0464, docket S96 part one): a receipt post or kit hand-out
  # sent again with its retry key answers only the record that key was
  # written with: the receipt of this organization, purchase order,
  # warehouse, key, receiver and request hash, or the distribution of this
  # organization, kit, warehouse, quantity (at the column's scale), person
  # and key (a distribution made before 0464 carries no key and the time of
  # its key row); anything else is 55000 idempotency_conflict. The
  # distribution stores its key; both bodies raise stockpilot.idempotency_write
  # around their own key writes and put the previous value back; anon holds
  # nothing on idempotency_keys and authenticated SELECT, INSERT and UPDATE.
  # Each body is production's with its added lines removed. The lock
  # footprint is scripts/db-concurrency/0464_migration_lock_footprint.sh.
  supabase/tests/0464_retry_keys_match_their_record.test.sql
  # Connection records (0465): a mapping and a sync log entry name a
  # connection and a queued event of their own organization (connection_in_org,
  # outbox_event_in_org), a connection names only the Vault secret stored for
  # it and only the server sets it, and the Vault reads check the row.
  supabase/tests/0465_connection_records_in_their_organization.test.sql
  # Retry keys written by their functions (0466): an
  # insert, update or delete of an idempotency_keys row by authenticated or
  # anon needs stockpilot.idempotency_write equal to the transaction id,
  # which only the four key-keeping functions set around their own key
  # writes (42501 idempotency_key_through_rpc otherwise); the service role,
  # the table owner and the SECURITY DEFINER return functions are not held.
  # A recount replay answers only the count its key row names; a shortfall
  # replay only this order and the caller's own drafts (P0001
  # idempotency_conflict); a fresh receipt post or kit hand-out whose key a
  # receipt or distribution already carries is 55000. Each body is
  # production's with its added lines removed. The lock footprint is
  # scripts/db-concurrency/0466_migration_lock_footprint.sh.
  supabase/tests/0466_retry_keys_written_by_their_functions.test.sql
  # Changes the database records itself (0467): a change of a member's role
  # and of an organization's sign-in policy each get their audit row from a
  # trigger, in the transaction of the change (actor from the token, before,
  # after, source, made_as, aal), and the app's own row for a recorded change
  # is not stored a second time; no stored audit row is ever changed. The
  # two-session proof is scripts/db-concurrency/0467_app_row_race.sh; the lock
  # footprint is scripts/db-concurrency/0467_migration_lock_footprint.sh.
  supabase/tests/0467_role_and_sign_in_policy_changes_recorded_by_database.test.sql
  # 0470: the inventory list's value total runs as the caller (SECURITY
  # INVOKER), so row level security bounds it: a member of one organization
  # asking for another's id, a staff member naming a warehouse they cannot
  # read, and a viewer naming a category they are not granted all get 0;
  # anon may execute neither function.
  supabase/tests/0470_inventory_list_totals_in_database.test.sql
  # When a scheduled job last started each organization (0469): one row per
  # job and organization, RLS on with no policy, no privilege for anon or
  # authenticated (a signed-in owner cannot read or write it), service_role
  # only, and the rows go with the organization.
  supabase/tests/0469_cron_sweep_attempts.test.sql
  # Security events (0472): no API role reads or writes the table directly
  # (RLS on, no policy, service_role may only SELECT); rows are written by
  # record_security_events and removed by purge_security_events, service_role
  # only; an organization's admin and owner read their own organization's rows
  # through the two read functions, and a manager, another organization's
  # owner, a signed-out caller and a password-only session that owes an
  # authenticator step are refused; the usual shapes of an address, an email,
  # an id, a path or a user agent sent as a city are not stored. The
  # two-session checks (one call at a time, a wait given up after 2 s, the
  # purge against a write, an organization being deleted) are
  # scripts/db-concurrency/0472_security_events_writer_race.sh.
  supabase/tests/0472_security_events.test.sql
  # Membership rows are added by the server (0473), in two layers: anon and
  # authenticated hold no INSERT on organization_members or on any column of
  # it, and a BEFORE INSERT trigger refuses a row inserted as either role
  # (shown with the privilege out of the way). An owner, an admin, a manager,
  # a staff member, a viewer, a live act-as seat, an invitation not accepted,
  # an account with no membership, a token with no account and a signed-out
  # caller add no row in any statement shape; no API caller writes a row's
  # account, organization or acceptance (the 0393 guard, each column); the
  # service role's writes (workspace creation, invitation acceptance, act-as
  # seats, ownership transfer), SECURITY DEFINER code, an admin's role, driver
  # and warehouse changes and removals, a member's own removal and account
  # deletion work.
  supabase/tests/0473_membership_rows_added_by_the_server.test.sql
  # Sign-in alerts (0474): no API role reads or writes sign_in_alerts or
  # user_sign_in_countries directly (RLS on, no policy, service_role only);
  # a member reads their own alerts of 30 days, and nobody signed in, a
  # disabled account and a password-only session that owes an
  # authenticator step are refused; an
  # organization's owner, admin and a live act-as seat read the alerts of
  # its accepted members (act-as seats, invitations, outsiders and a member
  # removed left out) with the device family and no session id, device row
  # or full label, and a manager, a staff member, another organization's
  # owner, an expired act-as seat, a disabled admin, a signed-out caller and
  # a password-only session that owes an authenticator step are refused; the
  # device words take letters, digits, spaces and ( ) + . - only; the city
  # rule is 0472's text; the purge keeps 90 days, 5,000 a call; both tables
  # go with the account.
  supabase/tests/0474_sign_in_alerts.test.sql
  # Passkeys as the second step (0475): no API role reads or writes
  # member_passkeys, passkey_bridges, passkey_challenges or
  # organization_passkey_switches directly (RLS on, no policy), and
  # service_role writes a passkey only through passkey_register() (column
  # grants for a use and a name), a bridge and a challenge only through the
  # functions; a stored passkey was made with user verification and a
  # bridge secret is only ever ciphertext; a member reads their own active
  # passkeys with no key material, and nobody signed in, a disabled account
  # and a session that owes the second step are refused; a passkey may be
  # added only with both platform switches on and every organization of the
  # account switched on (act-as seats and invitations count for nothing),
  # at most ten; a bridge row is inserted only when the account has none,
  # only for a reserved-name TOTP factor of the same account, and goes in
  # the same transaction as the last active passkey (and only then); a
  # bridge row is never dropped while a passkey is active, and a verified
  # bridge is never replaced by an unverified one; a challenge is spent
  # once, only for its account, session, purpose and browser before it
  # ends, and never while the kill switch is off; a member and a signed-out
  # caller can neither read nor change the platform switches; a recovery
  # code is spent and every passkey and the bridge row removed together, by
  # service_role only; the health list names every unhealthy account and
  # tells a removal not finished from a factor made after it; the purge
  # keeps a day of challenges and 90 days of removed passkeys (longer for an
  # unfinished removal), 5,000 a call; everything goes with the account.
  # The session list gives each bridge-raised session its raise time and
  # holds it when either time is in the window. service_role can end ONE
  # Auth session, and only one held now (aal2) by the account's recorded
  # bridge factor, through passkey_end_bridge_session(), the check and the
  # delete in one statement (no member and no signed-out caller can call
  # it); every other session is refused, nothing else is touched, and two
  # calls at once end it once. A member and a signed-out caller cannot
  # change the third setting (passkey_check_ends_sessions, default off).
  # The races between two sessions are
  # scripts/db-concurrency/0475_passkey_races.sh; the migration's and its
  # rollback's locks are scripts/db-concurrency/0475_migration_lock_footprint.sh.
  supabase/tests/0475_passkeys.test.sql
  # The platform console's words for the passkey switches (0476): the
  # platform audit check accepts passkeys_switched and org_passkeys_switched
  # and every word it accepted before, and still refuses any other word (by
  # the action check itself, not the actor check); it is validated; row
  # security stays on with no policy.
  supabase/tests/0476_passkey_console_audit_words.test.sql
  # The platform console's security briefing (0477): six read-only functions
  # and no table. anon and authenticated hold EXECUTE on none of them,
  # service_role on the four public ones only, nobody on the two private ones:
  # the grant is the whole control. No body names a gate word, so if EXECUTE
  # ever reached authenticated INV-25 would name the function (shown with the
  # grant made inside a savepoint), and even then the second lock in each body
  # refuses a signed-in owner and a signed-out caller. A member is accepted,
  # not an act-as seat and not disabled; a second step is any verified factor;
  # a sign-in is idle only when it has not ended and was last used before now
  # minus 30 days (refreshed_at read as UTC in any session time zone). The
  # all-organizations numbers equal the per-organization read's, and totals
  # count a person in two organizations once. Reported sign-ins come from
  # sign_in_alerts, never from security_events. Events are split by outcome
  # and by week, with the two passkey reasons and the rows about no
  # organization kept apart. Admin changes: promoted, demoted or removed,
  # ownership moved once per transfer (never as an admin added or removed,
  # never set aside for an invitation), both shapes of a role change; the
  # sign-in policy loosened, tightened or neither. Only an invitation
  # acceptance seen twice is set aside: the same member, the same UTC day in
  # any session time zone, the role the invitation gave, recorded no later
  # than the acceptance; a member named by a membership id is looked up in the
  # row's own organization. Admins added counts people, not rows. The counting
  # rules are written once (a private function): one organization's detail
  # carries the object the read of all organizations gives for it, exact also
  # when its list of rows is cut short. Every object has exactly its
  # documented keys (no session id, address, user agent, device or factor
  # detail), before and after are cut down to four known keys, a member's name
  # to 200 characters, and the caps (500 organizations, 200 people, 200
  # changes) say when they cut. 7, 14 and 30 days are 168, 336 and 720 hours,
  # also where a zone changed its clocks inside the window.
  supabase/tests/0477_platform_security_briefing.test.sql
  # The platform console's attack map (0478): three read-only functions and no
  # table. anon and authenticated hold EXECUTE on none, service_role on the
  # public one only, nobody on the two private ones: the grant is the whole
  # control. No body names a gate word, so if EXECUTE ever reached
  # authenticated INV-25 would name the function (shown with the grant made
  # inside a savepoint), and even then the second lock in each body refuses a
  # signed-in member and a signed-out caller. The counting rules are written
  # once, in the private units function, with their four lists and the fold's
  # constant held to the letter: a sign-in event recorded once in each
  # organization of one account counts once, as a floor (the largest count
  # among its rows or a fifth of their sum, never their sum), and every number
  # that holds such a floor is named; a reason that can be a count of other
  # rows is in no total, cell or feed entry, only in the list of tallies; a row
  # that stands for events past a cap is counted with no place, whatever the
  # row holds; the phone and the api are marked late and left out of the
  # 1-minute cells. Every number of a made-up record is worked out by hand:
  # totals, events with no country, groups by country, the timeline's cells,
  # both feeds, blocked since a day start. A row is in the window when its
  # minute starts at or after the start and before the end; the 10-minute
  # buckets sit on the UTC clock. A window that holds more than the row
  # ceiling (400,000) is read from a later whole minute and says so, exactly
  # at the ceiling it is read as asked, and a newest minute that alone holds
  # more is refused. The caps (4,000 cells, 2,000 groups, 60 entries) say when
  # they cut and keep the flagged first; the flagged feed holds the newest 20
  # flagged entries; a window shorter than 30 minutes has no 10-minute cells
  # and no groups by country. A window out of order, longer than 26 hours,
  # ending more than a minute after now or not a time is answered with a fixed
  # word, never raised, and the answer never repeats the argument. Every object
  # has exactly its documented keys (no source hash, row key or row id), an
  # organization's name is cut at 200 characters, and every time is written in
  # UTC whatever the session's time zone is.
  supabase/tests/0478_platform_security_map.test.sql
  # What scanners asked for (0479): one table and three functions. The table
  # has exactly its designed columns (no organization, account, address,
  # header or hash), its row key computed by the database, two indexes, no
  # foreign key and no trigger; its category, kind, source and method lists
  # are held to the letter and are a subset of what the security events
  # record accepts. anon and authenticated hold nothing on the table or the
  # functions; service_role SELECT on the table and EXECUTE on the three, and
  # cannot write a row directly; PUBLIC nothing. No body names a gate word, so
  # if EXECUTE ever reached authenticated INV-25 would name each function
  # (shown with the grant made inside a savepoint), and even then the second
  # lock in each body refuses a signed-in member and a signed-out caller.
  # Every CHECK refuses a bad row from the table's owner, and the writer
  # applies the same text rules (printable ASCII only, no @, no run of six
  # digits, no id, a path or one of two fixed words): every target and query
  # string the table refuses the writer skips, every one it accepts it
  # stores. The writer never raises: inputs and elements of many wrong shapes
  # are skipped and counted, an unusable country, count or time is left empty
  # or defaulted, only the first 50 elements are read. One row per hour and
  # content; at most 50 new rows a kind and 300 in all an hour, then one
  # overflow row a kind that only counts, while an existing row still adds.
  # The writer and the purge take their own advisory lock, never the security
  # events'; the read takes none. The purge keeps the events' 90 days, on the
  # hour either side of the cutoff, oldest first, 5,000 a call. The read's
  # numbers are worked out by hand for a made-up record: targets, their
  # method and query string pairs and the overflow counts, most first then the
  # newest, filtered by kind, category and country, the window's edges, the
  # limit (10 by default, 50 at most, 5 pairs a target); every refusal is a
  # fixed word, never raised and never repeating the argument; every time is
  # in UTC; it writes nothing; a window over the row ceiling (60,000) is read
  # from a later whole hour and says so, exactly at the ceiling it is read as
  # asked, and an hour that alone holds more is refused. The two-session
  # checks are scripts/db-concurrency/0479_security_event_samples_race.sh.
  supabase/tests/0479_security_event_samples.test.sql
  # The platform console's security alerts (0480): three tables and nine
  # functions. The tables have exactly their designed columns (an alert holds
  # no address, account, path or sample; its subject is NOT NULL, '' for
  # none), their checks, the alert key (rule, subject, event_key, phase), no
  # foreign key, no trigger and no policy; the one state row starts with every
  # switch off and the default thresholds. anon, authenticated and
  # service_role hold nothing on the tables; service_role EXECUTE on the nine
  # functions and nothing else; PUBLIC nothing. No body names a gate word, so
  # if EXECUTE ever reached authenticated INV-25 would name each function
  # (shown with the grant made inside a savepoint), and even then the second
  # lock in each body refuses a signed-in member and a signed-out caller.
  # Every write takes this file's own advisory lock, never the security
  # events' or the samples', before its first read of the alerts tables (a
  # text pin); the reads take none. The inputs count 8 hours of the record as
  # the map counts it (folded, tallies apart; worked out by hand for a
  # made-up record), never give a source hash, say when the row ceiling cut
  # the window, and list the serious flags due their retry apart from the
  # others. The claim keeps one row per alert however often it is claimed (a
  # subject of null and '' the same; the key from the event's hour, not the
  # run's clock), hands an alert with no result out once more after 5
  # minutes and then marks it not_sent; a serious flag's retry is never lost
  # (not swept for 10 hours, taken after its hour left the window); serious
  # flags have their own 6 pushes an hour and 4 a day for one reason (each a
  # threshold that is never 0), then go by email even with email alerts off
  # (the row says why; so at the least thresholds every new flag still
  # sends), and by push and email as far as the switches go; volume and
  # record alerts 8 pushes a day together and 4 for one rule and subject, 24
  # volume emails and 6 of record trouble a day, each its own, then held for
  # the summary when it is on, else held with one notice in 6 hours that
  # alerts are held (none unsent and unreported); a start with an ended
  # state's key is refused; a
  # planned check holds volume and record alerts and never a serious flag,
  # and is refused while one is on, within 30 minutes of the last and past 4
  # a day; with both switches off an alert is still recorded. Every refusal
  # of all nine is a fixed word, never raised. The result (a serious push that
  # reached no one owes its email), the heartbeat (missed runs, three
  # failures reported at most once in 6 hours, a run that could not check
  # fully), the set (ranges, compare-and-set, a change row for every change),
  # the console's list (the latest change of every setting however old), the
  # baseline (the 99th percentile of a week's buckets, worked out by hand),
  # the purge (400 days, 5,000 a call, change rows kept) and the push
  # recipients (a confirmed sign-in email, no disabled, banned, deleted, SSO
  # or anonymous account, at most 20 addresses) each answer as documented. The
  # two-session checks are scripts/db-concurrency/0480_platform_security_alerts_race.sh.
  supabase/tests/0480_platform_security_alerts.test.sql
  # Vendor risk reviews (0481): no API role reads or writes
  # supplier_risk_reviews, supplier_risk_items or supplier_risk_events
  # directly (RLS on, no policy, no privilege for anon, authenticated or
  # service_role; every direct read and write refused); the nine admin functions are
  # authenticated only and open with has_org_role(organization, 'admin') and
  # 0472's authenticator check, so a manager, a staff member, a viewer, an
  # admin of another organization, a disabled admin, an invitation, an expired
  # act-as seat, an outsider and a session with no account are refused every
  # read and write, and the second step is asked for where it is owed; the
  # two reminder functions are service_role only with a second lock that
  # refuses a member even with EXECUTE. A supplier of another organization is
  # never reviewed. The answers are held to the fixed question list and a
  # final's result to the rules by the table's own CHECKs (the case table is
  # core's too: vendor-risk.parity.test.ts); an override needs its reason;
  # no stored text holds a hidden character (one list, core's too) and a
  # reason is counted over what can be seen; a Yes on the security report or
  # the insurance needs its date, never later than tomorrow in UTC;
  # one current review and one draft per supplier; a final review and an
  # item's finding are kept as written on every path; an account deleted
  # keeps the name and loses the link; the reminder claim stamps once. Every
  # finish, override, discarded draft and item change (a risk accepted, an
  # acceptance withdrawn) keeps one row of supplier_risk_events in its own
  # transaction, after its checks (a refused call none), with fixed keys per
  # kind and never an answer or a question key; no API role reads, writes,
  # changes, deletes or truncates it, a trigger refuses every change and
  # delete but an account deletion's SET NULL and the organization's own
  # deletion, and only owners and admins read it (not managers, who read the
  # shared audit log, where nothing about vendor risk is written). The
  # two-session checks are scripts/db-concurrency/0481_supplier_risk_reminder_race.sh.
  supabase/tests/0481_supplier_risk_reviews.test.sql
  # Policy sign-off (0482): four tables and thirteen functions. RLS on with no
  # policy; anon and authenticated hold nothing on the tables and service_role
  # SELECT only; authenticated EXECUTE on the twelve member and admin
  # functions, service_role on the reminder claim only, nobody on the helpers
  # and trigger functions, PUBLIC nothing; every authenticated function gates
  # in its body (INV-25) and the claim refuses authenticated even if granted.
  # A draft is read and written by the organization's owners and admins
  # only; the first publish is a version; a correction asks nobody again and a
  # new version asks every current member. A published version never changes
  # and is never deleted, by any API role or the tables' owner. An
  # acknowledgement is for the caller's own account only, a current member by
  # the 0422 rule (never an act-as seat, a disabled account, an invitation or
  # another organization), of the current version of a published policy, with
  # the hash of the words shown, the second step held where an authenticator
  # is set up, once per version; no API role, function or the owner changes,
  # deletes or truncates one; an account deletion keeps it with the kept name
  # (never an email) and an empty person, and only the organization's
  # deletion removes it. The lists of who has not acknowledged follow the current-member
  # rule with invitations apart; Remind now is once a day and stamps first;
  # the claim follows 3, 7, then weekly, at most 6, never within 3 days of the
  # last reminder, oldest first. Every admin function asks for the
  # authenticator rule (0472's helper: mfa_required, aal2_required); a member's
  # own reads and acknowledgement do not; a support (act-as) seat reads what
  # an admin reads and is refused every write. A correction is never silent: each
  # version keeps who published it and when, the admin's lists and the record
  # say which version each person acknowledged and that the current text
  # corrects it, the member reads both texts, one notice per correction is
  # claimed once, and a correction keeps the title and kind. A deleted account
  # with no name keeps a neutral label and when its membership began; a body
  # holds at most 600 lines. The two-session checks are
  # scripts/db-concurrency/0482_org_policies_race.sh.
  supabase/tests/0482_org_policies.test.sql
  # Held files (0483): three tables, eleven functions and the private bucket
  # held-uploads. RLS on with no policy and no privilege to any API role on
  # the tables; EXECUTE to service_role only on the eleven, nobody on the
  # helpers and trigger functions, PUBLIC nothing; a grant that slipped to
  # authenticated or anon is refused in each body, and INV-25 would name
  # every one. The bucket is private, 25 MiB, application/octet-stream only,
  # with no storage policy (INV-42 keeps every storage policy limited to its
  # own bucket): a member and anon neither see nor write an object in it,
  # even under their own folder. A hold refuses every argument it will not
  # take and writes nothing then; it keeps an original key only in its
  # surface's strict form (lowercase uuids, fixed words, a listed extension,
  # its own organization) and never for an avatar, a logo or a support
  # screenshot; one hold per path: the same hold again answers its row and
  # adds nothing, any other file there is refused held_other and the row is
  # never changed, too large is decided first; held again only after it was
  # closed; the caps (an account 20 files and 100 MiB, an organization 100
  # and 500 MiB, all 2,000 and 5 GiB, 25 MiB a file) are exact and counted per
  # organization, day and reason; the organization's and the account's rows
  # are locked before the cap lock. The list's cursor never skips or repeats
  # rows that share a microsecond. A release or a removal claims the row
  # first (busy for 15 minutes, then taken over, the late close lost, the
  # wrong claim refused) and can be given up; retention claims due files in
  # bounded batches and expires only the confirmed rows of its own claim, a
  # crash after the claim loses nothing, and its sweep names the bucket's
  # keys no held row leads to. Rows and history are not deleted, changed but
  # by design, or truncated, by any API role or the owner while the guards
  # are on. An organization's deletion keeps its held files (no organization,
  # no put-back place) and the purge takes them at once; an account's
  # deletion empties the person, and its own avatar and screenshot go at the
  # next purge. The preflight, replayed, refuses every name taken and any
  # storage policy that could reach a new bucket; the file resets its
  # lock_timeout. The two-session checks are
  # scripts/db-concurrency/0483_held_uploads_race.sh.
  supabase/tests/0483_held_uploads.test.sql
  # Automatic response, the foundation (0484): nothing acts. Seven tables, RLS
  # on with no policy, no privilege for anon, authenticated or service_role;
  # service_role EXECUTE on the ten functions and nothing else, nobody on the
  # helpers and trigger functions, PUBLIC nothing; no body names a gate word,
  # so INV-25 names every one if EXECUTE reached authenticated, and the second
  # lock still refuses a member and a signed-out caller. The eight kinds start
  # off. The decision answers acted only when every condition holds (armed,
  # the signature, the kind on under the database's current epoch, all-off
  # not pressed, not tripped, every cap with room, the admin checks clear);
  # its body writes neither all_off nor a mode. A kind goes on only through
  # the setter (7 days of record only, a REVIEW-nnnn reference, one kind in 72
  # hours, a fresh step-up, a well-formed signature with its change id, time
  # and epoch; every refusal a fixed word) and the guards refuse an on, a
  # released all-off and a cleared trip written any other way, also by the
  # tables' owner with the flag raised by hand. Pressing all-off, lowering, an
  # undo and a decision of a kind that is off never wait on a decision;
  # lowering a preservation needs a fresh code. The live caps count actions
  # only, the shadow tally the decisions that would not act; a source or
  # people kind's hour trips the kind, a pool's hour the pool's kinds that are
  # on, never another pool or a kind off or in record only. The two "not me"
  # kinds are in no pool and never trip: their hour is one organization's,
  # the account's own as its memberships say (a full one stops one decision);
  # across organizations 200 an hour flags the kind and 1,000 stops it for
  # the hour. A preservation's hour is one
  # organization's, its runaway bound across organizations stops new ones and
  # flags; nothing trips one. The per-target cap is per kind; an undo and an
  # applied of one decision never cross. The in-force read: a
  # restriction is not in force once undone or expired, its kind not on,
  # all-off pressed, decided before the last release, on the admin or when the
  # list cannot be read; a preservation until it is undone with a fresh code
  # or expires. The record holds no email, address, name, path, long number or
  # typed words; follow-ups once per step, apply_failed at most 10; the source
  # hash cleared 24 hours after expiry; the purge 400 days for an action, 90
  # for the rest. The two-session checks are
  # scripts/db-concurrency/0484_platform_auto_response_race.sh.
  supabase/tests/0484_platform_auto_response.test.sql
  # The platform console's next tools (0485): admin_list_user_sessions lists
  # one account's sessions with exactly list_my_sessions()'s columns (never
  # a token, a token hash or a key), newest activity first, at most 50;
  # admin_revoke_session ends a session only when it belongs to the account
  # named and returns that account (another account's session, a null, an
  # unknown or an ended id: null, nothing deleted; the account's other
  # sessions and everyone else's survive; its refresh tokens, claims and
  # name go with it by Auth's own cascades). Both SECURITY DEFINER with
  # search_path pg_catalog, pg_temp, EXECUTE for service_role only, and the
  # second lock refuses a member and a signed-out caller even if a grant
  # slipped. The platform audit check accepts the fourteen words it had and
  # the twenty-two for the console's tools, the held files' and automatic
  # response's presses, and still refuses any other word (by the action
  # check itself); it is validated; row security stays on with no policy.
  supabase/tests/0485_platform_console_tools.test.sql
  # Who may change a stored API key (0486): signed out, nothing; an admin of
  # the key's organization makes a key (the server stamps its maker and its
  # time) and revokes one, and writes nothing else of a key, deletes none and
  # never clears or moves a revocation, by privileges and, if those ever
  # slipped, by the trigger alone; a plain member and an admin of another
  # organization reach none; the service role keeps the public API's read and
  # last-used stamp and the console's revoke and expiry writes, but a revoked
  # key stays revoked, a key's id, hash, prefix, maker and creation time never
  # change, a revoked or paused key is not deleted and the table cannot be
  # emptied; foreign key actions (an organization's or an account's removal)
  # run as the owner. The platform's pause lives in three columns only its
  # functions write: pause (of that organization, not revoked, not paused,
  # an end after now), release (paused, not revoked) and the timed release
  # (due pauses of keys not revoked, oldest first, 200 a call), each
  # SECURITY DEFINER, service_role only, with the second lock, and INV-25
  # silent as granted and loud if a grant slipped.
  supabase/tests/0486_api_key_changes_and_platform_pause.test.sql
  # What a member's token reads of a stored API key (0487): twelve named
  # columns, with nothing on the table itself; not key_hash and not who
  # paused a key. The exact table and column ACLs; an admin of the key's
  # organization lists, creates (returning id, or nothing) and revokes
  # (returning name) as the app does and reads the pause's start and end;
  # a read, filter, order, RETURNING list or conflict target that names the
  # hash, who paused, or the whole row is refused; a plain member and an
  # admin of another organization read no more than before; signed out,
  # nothing; the service role reads every column. No view, rule, function or
  # other table's policy reads the table as its caller.
  supabase/tests/0487_api_key_columns_members_read.test.sql
  # The record of upload scans (0488): one table with exactly the designed
  # columns (no free text, no jsonb, no column for a file name, a path, a
  # link or content), RLS on with no policy and no privilege to any API role
  # or PUBLIC: signed out, a plain member, an admin and an owner reach no
  # row and no function, and service_role reaches rows only through
  # record_upload_scan, upload_scan_summary and purge_upload_scans (EXECUTE
  # to it alone; nobody on the helper); a grant that slipped is refused in
  # each body and INV-25 would name all three. Every check refuses its
  # impossible row. The record stores each verdict as sent, stores anything
  # that does not fit together as not_scanned / record_invalid (never clean),
  # leaves a bad engine, library date or organization empty, refuses a bad
  # surface or size, never raises for an input, and keeps its daily bounds by
  # kind. The summary's counts, window edge, clamp, newest library date and
  # engine, organizations at their ceiling and bound days on a fixed set,
  # with no organization named. Retention after 90 days, 5,000 a call; an
  # organization's deletion keeps its rows with no organization. The
  # preflight and the post-condition, replayed, refuse every wrong state;
  # the lock prelude takes one lock; the file resets its lock_timeout.
  supabase/tests/0488_upload_scans.test.sql
  # The stored copy of the anonymizing-network exit list and the sign-in
  # alert's mark (0489): one row only, RLS on with no policy, nothing for
  # PUBLIC, anon or authenticated, service_role SELECT, INSERT and UPDATE
  # only (no DELETE); the alert's mark is boolean, not null, default false,
  # never makes an alert on its own, and is read by the member and an
  # organization's admins through the two reads, whose arguments, grants and
  # gates are 0474's (a caller that names 0474's columns only reads as
  # before). The map folds sign_in_tor_exit like the other per-organization
  # sign-in reasons.
  supabase/tests/0489_sign_in_network_list.test.sql
  # The request context reads the caller's own rows by index (0471): the same
  # answer as 0413's body for every kind of caller (several organizations, an
  # invitation not accepted, a disabled account, live and expired Act-as
  # seats, no profile, nobody signed in), row level security still deciding
  # (an expired seat and a disabled account hidden), invoker rights, no anon
  # EXECUTE, and a change seen on the next call.
  supabase/tests/0471_request_context_reads_by_index.test.sql
  # Who may post a receipt on a purchase order, and reverse a posted one, for
  # every role and the overrides that could change it: manager or above with
  # stock:adjust and purchase_orders:read; staff granted
  # purchase_orders:manage are refused. Its case table is the one the app's
  # rule is checked against (receipt-post-rule.parity.test.ts).
  supabase/tests/receipt_post_rule.test.sql
  # Purchase order access by warehouse (0491): purchase_orders_write (FOR
  # ALL) is split into INSERT and UPDATE policies that need the writer floor,
  # purchase_orders:read and, below manager, write access to the
  # destination's warehouse (plus the organization checks), so no policy
  # widens the read and a viewer changes nothing in a warehouse they only
  # view; the line write policy is split into INSERT, UPDATE and DELETE
  # policies that need the parent purchase order readable and, below manager,
  # writable; recurring template writes take the same rule; lines and
  # templates stay readable by every member; a purchase order file (row and
  # stored object) is read, added and removed only on a purchase order the
  # caller may read; next_po_number is SECURITY DEFINER with a manager or
  # purchase_orders:manage gate (with no user: the service role or no
  # claims), so numbers still count every purchase order; a receipt reversal
  # locks its purchase order as the caller first; and a place cannot be moved
  # to another warehouse below manager (tg_location_warehouse_move_guard).
  # The lock footprint is
  # scripts/db-concurrency/0491_migration_lock_footprint.sh.
  supabase/tests/0491_purchase_order_access_by_warehouse.test.sql
  # Purchase order notices (0492): the PO status and receipt notices go to
  # the purchase order's creator and to the owners, admins and managers who
  # hold Manage and View purchase orders, and only to those of them who may
  # read that purchase order (its warehouse included). Both helper functions
  # answer service_role only.
  supabase/tests/0492_purchase_order_notices_follow_permission.test.sql
  # PO import approval (0493): approve_po_import_commit asks Manage and View
  # purchase orders and, below manager, write access to the destination's
  # warehouse (the rule purchase_orders_insert applies; a place in no
  # warehouse is open to every approver). Its signature, settings, owner,
  # grants and comment are 0360's, and its body is 0360's text plus the two
  # marked additions.
  supabase/tests/0493_po_import_approval_follows_purchase_order_access.test.sql
  # Cycle counts follow what the member may see (0512, docket S48 and S52):
  # counts by warehouse (every warehouse for managers and all-warehouses
  # members), count lines also by item, AI scans for their creator and
  # managers, scan photos for managers by their own token and written only by
  # the service role; progress parity per persona; a counter recounts a line
  # another person recorded from an AI scan; an AI scan row is filed by a
  # manager, or by staff holding stock:adjust on a count assigned to them or
  # to no one; the item page's last count and open count come only from a
  # count line in the caller's warehouses (0512's line rule; 0513 adds no
  # count permission to the card, so a viewer's card is not a direct read),
  # and its movement counts are read past the caller's movement rule. The
  # lock footprint is
  # scripts/db-concurrency/0512_migration_lock_footprint.sh.
  supabase/tests/0512_cycle_count_warehouse_scope.test.sql
  supabase/tests/0512_cycle_count_item_scope.test.sql
  supabase/tests/0512_cycle_count_ai_scan_recount.test.sql
  supabase/tests/0512_cycle_count_edges.test.sql
  supabase/tests/0512_cycle_count_item_page_parity.test.sql

  # Cycle count rows are read by members who hold a count permission
  # (0513, docket S93): both read rules also ask cycle_counts:read or
  # stock:adjust, as hashed sets once per statement; progress follows; the
  # Exception Center's recount facts come from exception_recount_facts, for
  # an exception the caller may see and that exception's item only. The
  # lock footprint is scripts/db-concurrency/0513_migration_lock_footprint.sh.
  supabase/tests/0513_cycle_count_reads_follow_count_permission.test.sql
  # Count reads by helper functions follow the same rules (0513): the
  # functions that hand back a count's id or row answer only what
  # cycle_counts_select lets the caller read.
  supabase/tests/0513_cycle_count_helpers_follow_count_reads.test.sql
  # Write rules follow the app's checks, part A (0514,
  # docket S11, slice S11-A): an admin's Resend renews an open invite (an
  # UPDATE rule on organization_invites, and a pin trigger that lets an API
  # member role change only the expiry, within 7 days); a delivery's live
  # point is written by its assigned driver with live_tracking on; and
  # rls_orgs_with_module, the module helper later slices call. The lock
  # footprint is scripts/db-concurrency/0514_migration_lock_footprint.sh.
  supabase/tests/0514_invite_resend_and_live_location_rules.test.sql
  # Member removal releases open work (0515, B94): an
  # AFTER DELETE trigger on organization_members (SECURITY DEFINER, owned by
  # postgres, EXECUTE for nobody) releases the deleted row's person's counts
  # in progress, picks, open deliveries, scheduled events, maintenance local
  # owner, escalation claims and warehouse manager in THAT organization only,
  # on every path that deletes the row (Team, a member leaving, an Act-as
  # seat ended), and returns at once inside an organization or account
  # deletion. It audits each release with reason null and a cause, keys the
  # actor on auth.uid() (never current_user), touches no stock, and agrees
  # with account deletion's release (PAR). member_open_work, the Remove
  # dialog's read (EXECUTE to authenticated only), answers only an admin
  # holding members:remove in the row's organization. The race and lock
  # proofs are scripts/db-concurrency/0515_member_release_race.sh and
  # 0515_migration_lock_footprint.sh.
  supabase/tests/0515_member_removal_releases_open_work.test.sql

  # Return dispositions are applied through close_return only (0516, docket
  # S21): members do not hold public.process_return_disposition, and a
  # returns manager's close still applies every disposition. The order behind
  # a presented signature code is found by order_for_signature_token, which
  # only the service role may run. The lock footprint is
  # scripts/db-concurrency/0516_migration_lock_footprint.sh.
  supabase/tests/0516_returns_disposition_grant_and_signature_lookup.test.sql
  # Opening stock through the stock ledger (docket S8): a new
  # item's opening holding, on-hand and 'initial' movement are written together
  # by open_item_stock (SECURITY DEFINER; the caller's own new item, within 15
  # minutes, not a kit, still empty; staff or above with stock:adjust; the
  # item's warehouse writable unless a manager). duplicate_inventory_item opens a copy's stock
  # through it, and no invoker function outside the ledger schema but the
  # postgres-only dedup helper and the postgres-only 0490 correction writes
  # stock_movements. An item whose warehouse is another organization's opens
  # in its own organization's Unplaced (0500's rule, which the seed trigger
  # and open_item_stock now share). Two-session proof:
  # scripts/db-concurrency/0518_opening_races.sh; lock footprint and
  # preflight: scripts/db-concurrency/0518_migration_lock_footprint.sh.
  supabase/tests/0518_opening_stock_function.test.sql

  # Portal Place order, placed once per key (0517): the B2B portal's write
  # (place_portal_order_request, service_role only) reads the customer's key
  # under 0391's key lock and answers the first order to a resend; the key is
  # (organization, user) scoped on 0391's order_submissions with the customer
  # in the hash, so another customer or organization never matches or sees
  # the order (a conflict names nothing); the one row is written only by a
  # flag-gated recorder (stockpilot.portal_order_submit, raised inline by the
  # writer alone; 0391's flag census unchanged). The two-session proof is
  # scripts/db-concurrency/0517_same_key_two_sessions.sh; the lock footprint is
  # scripts/db-concurrency/0517_migration_lock_footprint.sh.
  supabase/tests/portal_order_submission_key.test.sql
  # The customer pricing mode save, as the web sends it (no migration): an
  # admin on Business with the portal on updates the settings of the
  # b2b_portal row that is on (enabled and tier unchanged); the update changes
  # no row and adds none when the row is off or absent; the insert-or-update
  # the save used to send, which leaves tier out, is refused (23502).
  supabase/tests/portal_pricing_mode_save.test.sql

  # Reopening picking and a picker who is no longer a member (0521):
  # reopen_picking keeps the picker only while that person is an accepted
  # member of the order's organization (an ended support seat counts as
  # gone); otherwise the order returns with no picker and no claim, one
  # order.picking_released row records it (cause picker_not_member, reason
  # null, the caller as the actor), and a picker of the warehouse can claim
  # it. Every refusal is the one it was (no approve permission, no write
  # access to the warehouse, another organization, a blank reason), and the
  # body without the new block is the body it replaced, with the same owner,
  # search_path and EXECUTE list. One order holds picked stock: the units
  # come back once, on one movement linked to the order, with the hold
  # restored. The lock footprint is
  # scripts/db-concurrency/0521_migration_lock_footprint.sh; a reopen and a
  # removal in two sessions are
  # scripts/db-concurrency/0521_reopen_vs_removal_race.sh.
  supabase/tests/0521_reopen_picking_former_member_picker.test.sql

  # Who a cycle count can be assigned to, and who can be named a local owner
  # or member borrower (0524): assign_cycle_count and
  # force_reassign_cycle_count assign a count only to someone who can record
  # every line of it (staff or above on an account that is not disabled and
  # not an act-as seat, holding stock:adjust, with write access to every
  # warehouse of the count; a manager when a line has no warehouse), and a
  # Data API write of cycle_counts.assigned_to follows the same rule; a
  # member outside the count's warehouse, a viewer, a disabled account, a
  # seat, a removed member and another organization's member are each
  # refused, and every check of the caller comes first and is unchanged.
  # The two manager reads answer no one below manager, no other
  # organization's count or warehouse, and no count the caller does not
  # read; the four helpers have no EXECUTE for any API role. The maintenance
  # guard's local owner check and create_rental's member borrower check
  # refuse a disabled account. Each restated body without its tagged lines
  # is the body it replaced. The lock footprint is
  # scripts/db-concurrency/0524_migration_lock_footprint.sh.
  supabase/tests/0524_count_assignee_and_named_member_rules.test.sql

  # Staff hand out kits (0525, docket B160 step 2): a staff member who holds
  # bundles:distribute and is assigned to the warehouse hands out kits; a
  # viewer, a staff member without the permission or outside the warehouse,
  # a pending or disabled member and another organization's staff are still
  # refused; one hand-out per event and per retry key in every order; the
  # four ledger.kit_* helpers answer only inside a ledger call and only for
  # staff or above holding the permission. The two-session proof is
  # scripts/db-concurrency/0525_staff_hand_out_races.sh; the lock footprint is
  # scripts/db-concurrency/0525_migration_lock_footprint.sh.
  supabase/tests/0525_kit_hand_out_by_staff.test.sql

  # An industry template is applied in one transaction (0526, docket B9):
  # apply_industry_pack runs as the caller (SECURITY INVOKER, EXECUTE to
  # authenticated only), so every row passes the same row level security as
  # a direct write: an owner or admin of that organization only, and the
  # plan rule for a module. A refusal or a failure part-way keeps nothing; a
  # second apply changes nothing; the billing column guard still sees the
  # caller. The two-session proof is scripts/db-concurrency/0526_apply_races.sh;
  # the lock footprint is scripts/db-concurrency/0526_migration_lock_footprint.sh.
  supabase/tests/0526_apply_industry_pack.test.sql

  # The New order request notice names a member who placed the order for
  # themselves (0527, docket B20 part 11.8), and who is told stays as 0422 and
  # 0508 left it, pinned case by case: the approvers of the order's warehouse
  # once each; never another warehouse's approver, a viewer, a revoked
  # manager, a muted approver, a disabled account, an invitation, a live or
  # expired Act-as seat, a removed member or another organization; never an
  # email address in the title. The lock footprint is
  # scripts/db-concurrency/0527_migration_lock_footprint.sh.
  supabase/tests/0527_new_order_request_notice_names_requester.test.sql

  # The stock movement ledger is written only by the ledger functions (0538,
  # docket S8 step b): a write by anon or a signed-in user outside a ledger
  # function is refused by a row guard, anon holds no write privilege on
  # stock_movements and a signed-in user keeps SELECT and INSERT only (five
  # invoker ledger functions insert as the caller), and a new item is
  # created with nothing on hand (its stock goes through open_item_stock). The
  # ledger functions, opening stock, the note edit, service_role, the owner and
  # an account deletion's foreign key action keep working, and the migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0538_migration_lock_footprint.sh.
  supabase/tests/0538_ledger_lockdown_step3_enforce.test.sql

  # Organization setup writes need the permission (0539, docket S54): an admin
  # writes warehouses, charters and their links only while holding
  # organization:update, in USING and in WITH CHECK; the owner and an
  # owner-level Act-as seat hold it by role; a member below admin writes none of
  # them; reads, the organizations rule and the privileges are unchanged; the
  # link rule keeps its warehouse and stamp conjuncts. The migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0539_migration_lock_footprint.sh.
  supabase/tests/0539_org_setup_writes_need_the_permission.test.sql

  # The sign-in policy changes only from the second sign-in level (0540,
  # docket S113): a change of organizations.mfa_policy, in either direction,
  # by a signed-in user or anon whose session is not at the second level is
  # refused (42501, aal2_required); service_role, the owner and SECURITY
  # DEFINER bodies are not held, other columns of the row still update, the
  # other organization triggers still fire, and the migration's preflight,
  # lock prelude and post-check are replayed from the recorded statements. The
  # lock footprint is scripts/db-concurrency/0540_migration_lock_footprint.sh.
  supabase/tests/0540_sign_in_policy_change_needs_second_step.test.sql

  # Admin writes follow the permission (0541, docket S61 part A): invites,
  # warehouse access, procedure categories and the export preset delete ask the
  # permission the app asks (members:invite, organization:update, items:export)
  # beside the admin role; organization_modules gains a guard trigger for module
  # switches (organization:update) and the maintenance settings
  # (maintenance_requests:configure). The owner and an owner-level Act-as seat
  # hold every permission by role; members below admin write none of these
  # tables; reads and the privileges are unchanged. The migration's preflight,
  # lock prelude and post-check are replayed from the recorded statements. The
  # lock footprint is scripts/db-concurrency/0541_migration_lock_footprint.sh.
  supabase/tests/0541_admin_writes_follow_permission.test.sql

  # The module plan check names every module with a minimum plan (docket S65):
  # org_can_enable_module is true for an organization's plan exactly when it
  # reaches the module's rank, for every plan shape and every module and
  # through the policies on organization_modules (insert, update and the
  # upsert the web switch sends), answers only a member of the organization
  # asked about (or a context with no end user), and org_effective_tier is run
  # only by the owner and service_role. A row already on below its plan stays;
  # the migration's preflight and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0543_migration_lock_footprint.sh.
  supabase/tests/0543_module_plan_check_names_every_module.test.sql

  # A portal user's invitation and acceptance times, and the customer and
  # account a customer_users row joins, are recorded by the server (0544,
  # docket S64): for every writer except service_role, postgres and
  # supabase_admin an insert leaves accepted_at null and invited_at now(),
  # and an update that changes accepted_at, invited_at, user_id or
  # customer_id is refused (42501, customer_users_server_managed). The app's
  # invite and re-invite, an email change and a removal keep working for
  # every role the table's rules admit, the service role's acceptance stamp
  # and the foreign key actions of an account deletion pass, and the
  # migration's preflight, lock prelude and post-check are replayed from the
  # recorded statements. The lock footprint is
  # scripts/db-concurrency/customer_users_server_stamps_migration_lock_footprint.sh.
  supabase/tests/0544_customer_users_server_stamps.test.sql

  # Integration records follow their permission (0545, docket S27 part b):
  # connection rows follow Manage shipping (EasyPost) or Manage integrations
  # (every other provider), the replay of a failed export either key (with
  # 0465's connection and event terms), webhook endpoints and deliveries
  # Manage integrations, all through rls_orgs_with_permission with no role
  # floor (16 personas); connection_mappings and carrier_shipments take no
  # signed-in write; a connection keeps its id and provider. The preflight and
  # post-check are replayed from the recorded statements; the lock footprint is
  # scripts/db-concurrency/0545_migration_lock_footprint.sh.
  supabase/tests/0545_integration_records_follow_their_permission.test.sql

  # Replacement order rules (0546, docket S7, INV-C7): a replacement order's
  # lines are fixed for every role: only the workflow columns change, within
  # their value rules (what was handed over and what came back never go
  # down, and stay within what was asked and handed over; what was picked
  # stays within what was asked and what was packed within what was picked,
  # neither lowered outside picking but by the hand-over), unless an RMA
  # function holds the transaction-bound flag. The guard reads the line's
  # order as its owner, only in the line's own organization (and for an API
  # writer only in one it is a member of), and refuses when it is not there.
  # The flag, in the lines guard and the header guard (both SECURITY
  # INVOKER), counts only for postgres and supabase_admin, an allowlist, and
  # the header guard also asks it of a replacement's move into cancelled or
  # denied (the status gate is SECURITY DEFINER and cannot ask the role). The
  # login and API roles are pinned. Release early, Cancel replacement,
  # Change replacement, Close the rest and the RMA cancel ask write access to
  # the replacement's own warehouse (through the definer-only twin of the
  # access check) before their first row lock, and again under the
  # replacement's lock. The 13 writers of order lines are pinned, picking by
  # racks included. Each restated body is the one before with its added lines
  # removed, taking each addition out lets the refused write or call
  # through, the returns and replacement flow is pinned for the owner, admin,
  # manager, staff and viewer, and the migration's preflight, lock prelude and
  # post-check are replayed from the recorded statements. The two-session
  # proof is scripts/db-concurrency/0546_replacement_warehouse_gate_race.sh;
  # the lock footprint is
  # scripts/db-concurrency/0546_migration_lock_footprint.sh.
  supabase/tests/0546_replacement_guards.test.sql

  # Who reads and removes a Wet signature photo on an order and its stored
  # file (its uploader, people who hold orders:approve and the order's driver),
  # which stored file an attachment row may name (its path, its file name and
  # a file the caller reads, one row per file), the table privileges anon and
  # signed-in users hold on order attachments, the legacy shipment tables and
  # orders, and what a Schedule event write asks (schedule:manage, the Schedule
  # module, a kit of the organization) (0547, docket S3). The migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0547_migration_lock_footprint.sh.
  supabase/tests/0547_order_photo_audience_and_grants.test.sql

  # The recovery-code check holds its own rule (0548; no check reads the
  # number): consume_mfa_recovery_code() counts every call of a signed-in
  # account with a non-empty code, before it compares any code, in
  # rate_limit_buckets through increment_rate_limit (key 'mfa-recovery-fn:'
  # and the account id, nothing of the code; 10 per 15 minutes), and past
  # that raises P0001 with hint rate_limited even for a right code, marking
  # nothing. Another account's count is its own; a counter that errors or
  # answers nothing fails the call (closed); a read-only transaction counts
  # nothing and answers nothing; a refused call does not move the window; the
  # count is committed with the call (no pgrst.db_tx_end setting). The body is
  # 0103's plus the eight lines tagged "-- attempts", the header and the ACL
  # are as before, anon cannot execute it, service_role without an account id
  # is refused as before, and the migration's own preflight (which pins the
  # counter's body too) and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0548_migration_lock_footprint.sh.
  supabase/tests/0548_recovery_code_check_holds_its_rule.test.sql

  # The default organization must be a membership (0550, docket S74 database
  # half): a signed-in write that changes it is refused unless the account
  # holds an accepted membership there, clearing it, the service role, the
  # owner and definer bodies are not checked, and the completed email-change
  # audit row is filed under the account's audit organization (default
  # membership, else oldest, never an Act-as seat). The lock footprint is
  # scripts/db-concurrency/0550_migration_lock_footprint.sh.
  supabase/tests/0550_default_organization_must_be_a_membership.test.sql

  # The logo bucket's read rule (0551, docket S76): the bucket's object list is
  # read only by an admin of the folder's organization, from the first folder of
  # the object name; the three write rules are unchanged; the migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0551_migration_lock_footprint.sh.
  supabase/tests/0551_logo_bucket_read_rule.test.sql

  # A return link expires 90 days after it was issued (0552, docket S24),
  # unless a return on the order is open, and a link issued before 2026-09-21
  # no longer opens: the lookup opens nothing for a code that is not live, the
  # mint stamps what it issues and replaces a code that is not live, the
  # reader for links handed out never mints, and a new-link request replaces a
  # code that is not live once. The five functions are service_role only, the
  # rule's helper is run by nobody, no stored row is rewritten, and the
  # migration's preflight, lock prelude and post-check are replayed from the
  # recorded statements. The lock footprint is
  # scripts/db-concurrency/0552_migration_lock_footprint.sh.
  supabase/tests/0552_return_links_expire_after_90_days.test.sql

  # Member writes recorded by the database (docket S122, S114): every change
  # a signed-in member makes to a schedule event, a serial number, a
  # customer or an item picture writes an audit row in its own transaction,
  # whichever client made it; writes by the service role, by stored
  # functions and by deletions that cascade are not recorded here. The lock
  # footprint is scripts/db-concurrency/0556_migration_lock_footprint.sh and
  # the cost of a recorded write is measured by
  # scripts/db-concurrency/0556_recorded_write_timing.sh.
  supabase/tests/0556_member_writes_recorded_by_the_database.test.sql

  # Serial numbers follow the item and the warehouse (0558, docket S123): a
  # member reads a serial row only when they may read its warehouse and open
  # its item; staff rank or above writes one only when they may write to its
  # warehouse and change its item (manager rank passes the warehouse terms);
  # the item must be the row's own organization's; one rule per command, none
  # for all commands; the permission items:update is not part of the rule;
  # the statements the phone's older versions send, the receipt functions and
  # a manager whose items:update is revoked keep working; the read rule's set
  # helpers answer as the per-row gates did for every kind of member; the migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0558_migration_lock_footprint.sh.
  supabase/tests/0558_serial_rows_follow_item_and_warehouse_access.test.sql

  # Item saves follow the member's charters (0559): a member below manager
  # inserts or changes an item under a charter only when they work in it (an
  # assignment to the whole warehouse, or to that charter in that warehouse),
  # or as generic stock; managers, admins and owners are not held. The
  # duplicate, opening-stock and kit flows, the all-warehouses flag and every
  # default role keep working, and the migration's preflight, lock prelude
  # and post-check are replayed from the recorded statements. The lock
  # footprint is scripts/db-concurrency/0559_migration_lock_footprint.sh.
  supabase/tests/0559_item_saves_need_the_charter_the_member_works_in.test.sql

  # Receipts and purchase order lines follow the warehouse (0560): a member
  # below manager rank reads and writes receipts, receipt lines and lots only
  # of the warehouses they work in, and reads a purchase order line only when
  # they may read its purchase order; managers keep every line and receipt of
  # the organization. Posting and reversing a receipt, the purchase order page,
  # the weekly digest, the service role and a member with every warehouse keep
  # working; the migration's preflight, lock prelude and post-check are
  # replayed from the recorded statements. The lock footprint is
  # scripts/db-concurrency/0560_migration_lock_footprint.sh.
  supabase/tests/0560_receipts_and_po_lines_follow_warehouse_access.test.sql

  # Changing an order's needed-by date moves the order's Schedule event only
  # when the member may write the event's warehouse (0561); the order's date
  # changes in every case, and the preflight and post-check are replayed.
  supabase/tests/0561_order_date_moves_only_events_the_member_may_write.test.sql

  # Membership changes recorded by the database (0562, docket S107): a
  # signed-in member's removal of a membership, change of the delivery driver
  # or all warehouses flag, change of warehouse assignments and change of
  # permission exceptions write an audit row in their own transaction,
  # whichever client made them; the service role, stored functions and
  # cascades write none here and are never blocked. The lock footprint is
  # scripts/db-concurrency/0562_migration_lock_footprint.sh and the cost of a
  # recorded write is measured by
  # scripts/db-concurrency/0562_recorded_write_timing.sh.
  supabase/tests/0562_membership_changes_recorded_by_the_database.test.sql

  # Membership writes follow the permission (0566, docket S61 part B): a
  # change of a member's role or delivery-driver flag asks members:update_role,
  # a change of warehouse access asks members:invite, and removing a member
  # asks members:remove (a member still removes their own row), each beside
  # the admin role. The owner and an owner-level Act-as seat hold every
  # permission by role; members below admin write none of it; reads and the
  # privileges are unchanged. The migration's preflight, lock prelude and
  # post-check are replayed from the recorded statements. The lock footprint
  # is scripts/db-concurrency/0566_migration_lock_footprint.sh.
  supabase/tests/0566_member_writes_follow_permission.test.sql

  # A portal user row (customer_users) is created and changed only by the
  # server (0568, docket S84): INSERT and UPDATE are revoked from anon and
  # authenticated, SELECT and DELETE stay, service_role keeps every privilege;
  # the invite and re-invite (server client), the acceptance stamp, the
  # removal and the cascades keep working, and the migration's preflight and
  # post-check are replayed from the recorded statements. The lock footprint
  # is scripts/db-concurrency/0568_migration_lock_footprint.sh.
  supabase/tests/0568_portal_user_rows_are_written_by_the_server.test.sql

  # Private Realtime channels (0570, docket S55 and S59): the per-person
  # channels user:<id>:sessions and user:<id>:perms are read by their own
  # member only (two SELECT rules on realtime.messages, no write rule for any
  # role); another member, a suffix or prefix, a differently cased id, any
  # other topic, no user id and anon read nothing; a disabled account still
  # reads its own two topics; the service role is not held. The migration's
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0570_migration_lock_footprint.sh.
  supabase/tests/0570_private_realtime_channels.test.sql

  # AI read scoping.
  supabase/tests/0320_semantic_search_org_scope.test.sql
  # Write rules follow the app's checks, part B (0542, docket S11, slice
  # S11-B): vendor_item_mappings, po_imports, po_import_lines and the
  # po-imports bucket are written by the people who hold purchase_orders:manage
  # (and, for imports and lines, an organization with the po_imports module
  # on). The lock footprint is
  # scripts/db-concurrency/0542_migration_lock_footprint.sh.
  supabase/tests/0542_purchasing_write_rules.test.sql


  # Retry key retention (0553, docket S105): rows of public.idempotency_keys
  # older than their scope's floor are removed by a service-role-only function
  # in batches of 5,000 and nothing else is; the migration deletes nothing; the
  # replay of a key inside its floor answers as before, and what a replay does
  # once its row is gone is pinned per kind of request. The lock footprint is
  # scripts/db-concurrency/0553_migration_lock_footprint.sh.
  supabase/tests/0553_retry_key_retention.test.sql

  # Grants and rules nobody uses, part one (0564, docket S9): the six report
  # functions answer a signed-in caller only, the API roles hold none of
  # TRUNCATE, REFERENCES, TRIGGER or MAINTAIN (nor by default for new tables)
  # and no INSERT on the maintenance photo table. The lock footprint is
  # scripts/db-concurrency/0564_migration_lock_footprint.sh.
  supabase/tests/0564_privileges_no_caller_uses.test.sql

  # Grants and rules nobody uses, part two (0569, docket S9): the unused
  # attachment policies and the empty bucket are gone, and a maintenance photo
  # row names its own request's folder. The lock footprint is
  # scripts/db-concurrency/0569_migration_lock_footprint.sh.
  supabase/tests/0569_unused_attachment_rules_and_photo_path_check.test.sql

  # Write rules follow the app's checks, part C (0567, docket S11, slice
  # S11-C): item_tags, uom_conversions, lot_pick_events and
  # item_price_observations are written by the people who hold items:update
  # (a tag may also be added by the member who created the item and holds
  # items:create), with the lot_serial and price_tracking modules where the
  # app asks them. The lock footprint is
  # scripts/db-concurrency/0567_migration_lock_footprint.sh.
  supabase/tests/0567_item_detail_write_rules.test.sql

  # Session factor helper (0571): schema gate, not served by the Data API,
  # holds gate.session_meets_mfa() and gate.factor_read_state(). The helper
  # answers true with no account on the request, at aal2, or for an account
  # with no verified factor, and false otherwise (a planted verified factor at
  # aal1 answers false, so a helper that could not see factor rows fails the
  # file); a catalog error reading the factor table answers true, sets
  # sp_gate.catalog_error and logs once, any other error is raised (on a twin
  # of the helper's own text); the premise check reads both columns the helper
  # filters on. Both functions are SECURITY DEFINER owned by postgres with
  # search_path empty; EXECUTE for authenticated only (the helper) and anon
  # only (the premise check); the migration's own preflight is replayed from
  # the recorded statements. The lock footprint is
  # scripts/db-concurrency/0571_migration_lock_footprint.sh; the catalog error
  # cases on the real factor table, as a local superuser, are
  # scripts/db-concurrency/0571_gate_catalog_errors.sh.
  supabase/tests/0571_gate_schema_and_helper.test.sql
  # Password changes and verified authenticators added or removed are
  # recorded by the database (0572, docket S92): one audit row per change in
  # the transaction of the change, whichever client made it, with no secret,
  # and a recorder that never fails the auth server's own write. The lock
  # footprint is scripts/db-concurrency/0572_migration_lock_footprint.sh.
  supabase/tests/0572_sign_in_changes_recorded_by_the_database.test.sql
  # Write rules follow the app's checks, part D (0573, docket S11, slice D):
  # bins and the default bin ask locations:manage and write access to the
  # warehouse; tags, procedures, procedure videos, procedure comments and the
  # procedure-videos bucket ask categories:manage (and the procedures module
  # where the app does). Lock footprint:
  # scripts/db-concurrency/0573_migration_lock_footprint.sh.
  supabase/tests/0573_setup_write_rules.test.sql

  # Write rules follow the app's checks, part E (0574, docket S11, slice
  # S11-E): size counts, their events and training samples need stock:adjust
  # and the instant_size_count module (a count or an event of a warehouse also
  # needs write access to it); AI shelf scans need stock:adjust and the
  # ai_shelf_scan module. The lock footprint is
  # scripts/db-concurrency/0574_migration_lock_footprint.sh.
  supabase/tests/0574_size_count_and_shelf_scan_rules.test.sql

  # Write rules complete, slice G (0575, docket S11): five tables no app
  # writes and the size-count-training bucket lose their member write rules
  # and the API roles' write privileges; the server's own role and every
  # reader are unchanged. The lock footprint is
  # scripts/db-concurrency/0575_migration_lock_footprint.sh.
  supabase/tests/0575_unused_table_and_bucket_writes.test.sql

  # Write rules follow the app's checks, part F (0576, docket S11, slice
  # S11-F): an order's attachment rows and stored files are added, changed and
  # removed by members who hold orders:approve with the Orders module on and
  # write access to the order's warehouse; a calendar event is changed or
  # removed by members who hold schedule:manage with the Schedule module on,
  # when the event has no warehouse or one they may write in. The lock
  # footprint is scripts/db-concurrency/0576_migration_lock_footprint.sh.
  supabase/tests/0576_order_attachment_and_calendar_rules.test.sql

  # Data API request gate, first stage, report only (0577): schema gate gains
  # gate.aal2_pre_request(), SECURITY INVOKER with search_path empty and EXECUTE
  # for anon, authenticated and service_role, and the role authenticator gains
  # the setting that names it as the Data API's pre-request function. The
  # function refuses nothing and never raises (every cell of a session, verb,
  # path and request-headers matrix, also with the helper and the premise check
  # made to fail); it sets the X-SP-Gate response header and logs one line for
  # a session that owes its code on a path off the allowlist (read through a
  # twin that keeps each log line); anon and service_role never reach the
  # helper; the migration's preflight and post-check are replayed from the
  # recorded statements. The lock footprint is
  # scripts/db-concurrency/0577_migration_lock_footprint.sh.
  supabase/tests/0577_data_api_request_gate_report_only.test.sql

  # Three actions need the authenticator code (0578): approve_po_import_commit,
  # create_rental and set_user_category_access start with the helper check, so
  # a session that has a verified authenticator factor and is not at aal2 is
  # refused with 42501 and the hint aal2_required, while a session at aal2, an
  # account with no verified factor and a call with no account on the request
  # behave as before; each body is its old body plus the check (md5), posture,
  # grants and comments are unchanged, and the migration's own preflight and
  # post-check are replayed from the recorded statements. The lock footprint
  # is scripts/db-concurrency/0578_migration_lock_footprint.sh.
  supabase/tests/0578_three_actions_need_the_authenticator_code.test.sql

  # Ending the account's sessions (0579): public.revoke_my_other_sessions and
  # public.revoke_my_session start with the check that the session has met its
  # account's sign-in factors (gate.session_meets_mfa()), refusing 42501 with
  # hint aal2_required and the sentence "Enter your authenticator code to
  # continue."; nothing else in either function changes, and
  # public.list_my_sessions is untouched. The file covers the refusal for a
  # verified factor at aal1 (both request shapes and the older setup), what
  # keeps working (aal2, no factor, an unverified factor, the service role),
  # the bodies, attributes and ACLs, mutation controls, and the preflight and
  # post-check replayed from the recorded statements. The lock footprint is
  # scripts/db-concurrency/0579_migration_lock_footprint.sh.
  supabase/tests/0579_session_functions_need_the_authenticator_code.test.sql
  # The request context for a session that has not met its account's sign-in
  # factors (0582): gate.request_context_org(uuid) answers four fields of the
  # caller's own organization (id, name, mfa_policy, all_modules_comp) only to
  # such a session that is a member of it by public.is_org_member, and
  # public.get_request_context() is 0471's body with one changed expression:
  # the organization row the caller's row level security shows, and only when
  # that answers nothing, those four fields. The answer is 0471's for every
  # caller, role and level while organizations is readable (compared with a
  # copy of 0471's body); the preflight and post-check are replayed from the
  # recorded statements. The lock footprint is
  # scripts/db-concurrency/0582_migration_lock_footprint.sh.
  supabase/tests/0582_request_context_for_sessions_owing_the_code.test.sql

  # Four session rules on public.user_profiles (0583): RESTRICTIVE, one per
  # command, for authenticated; a request is accepted by them only when its
  # session has met its account's sign-in factors (gate.session_meets_mfa()),
  # and the select rule also accepts the account's own row. The three rules
  # the table had, its grants, triggers and rows are as before. The matrix
  # (six kinds of session and the service role against select of the own row,
  # of a co-member's row and of another organization's, insert, update and
  # delete), the paths a session that owes its code still uses, and the
  # preflight and post-check replayed from the recorded statements. The lock
  # footprint is scripts/db-concurrency/0583_migration_lock_footprint.sh.
  supabase/tests/0583_user_profiles_need_the_authenticator_code.test.sql

  # Membership rows need the authenticator code (0584, docket S6, slice
  # S6d-3): four RESTRICTIVE rules on public.organization_members for
  # authenticated. A session that owes its authenticator code reads only the
  # rows with its own user id and writes none; the second level, an account
  # with no verified factor (or only an unverified one), anon and the service
  # role are unchanged in every cell, in every table of the sweep, and in the
  # answers of the definer helpers. The migration's own preflight, lock
  # prelude and post-check are replayed from the recorded statements. The lock
  # footprint is scripts/db-concurrency/0584_migration_lock_footprint.sh.
  supabase/tests/0584_membership_rows_need_the_authenticator_code.test.sql

  # Set-up rows need the authenticator code (0585, docket S6, slice S6d-5):
  # four RESTRICTIVE rules, for authenticated, on each of public.user_onboarding,
  # public.user_appearance and public.push_tokens. A session that owes its
  # authenticator code reads its own rows (user_id), writes none, and deletes
  # only its own push token rows; the second level, an account with no verified
  # factor (or only an unverified one), anon and the service role are unchanged
  # in every cell and in every table of the sweep. The migration's own
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0585_migration_lock_footprint.sh.
  supabase/tests/0585_setup_rows_need_the_authenticator_code.test.sql

  # One session rule on public.organizations (0586): RESTRICTIVE, for all
  # commands, for authenticated, with no exception for the own organization; a
  # request is accepted by it only when its session has met its account's
  # sign-in factors (gate.session_meets_mfa()). The three rules the table had,
  # its grants, triggers (the sign-in policy guard among them) and rows are as
  # before. The matrix (kinds of session and the service role against select,
  # update, delete and insert), the four fields a session that owes its code
  # still gets through get_request_context(), the sign-in policy change at the
  # second level, and the preflight and post-check replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0586_migration_lock_footprint.sh.
  supabase/tests/0586_organization_rows_need_the_authenticator_code.test.sql

  # One session rule on storage.objects (0587): RESTRICTIVE, for all commands,
  # for authenticated, with no exception; a request is accepted by it only when
  # its session has met its account's sign-in factors
  # (gate.session_meets_mfa()). The table's 33 rules, grants, triggers, buckets
  # and rows are as before. The matrix (kinds of session and the service role
  # against select, insert, update and delete, on a planted bucket so the rule
  # alone decides), the table's real rules for a member's own avatar folder,
  # and the preflight and post-check replayed from the recorded statements.
  # The lock footprint is scripts/db-concurrency/0587_migration_lock_footprint.sh.
  supabase/tests/0587_stored_files_need_the_authenticator_code.test.sql

  # Live tables need the authenticator code (0589, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.inventory_items. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0589_migration_lock_footprint.sh.
  supabase/tests/0589_inventory_items_need_the_authenticator_code.test.sql
  # Live tables need the authenticator code (0590, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.stock_movements. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0590_migration_lock_footprint.sh.
  supabase/tests/0590_stock_movements_need_the_authenticator_code.test.sql
  # Live tables need the authenticator code (0591, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.notifications. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0591_migration_lock_footprint.sh.
  supabase/tests/0591_notifications_need_the_authenticator_code.test.sql
  # Live tables need the authenticator code (0592, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.order_requests. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0592_migration_lock_footprint.sh.
  supabase/tests/0592_order_requests_need_the_authenticator_code.test.sql
  # Live tables need the authenticator code (0593, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.purchase_orders, public.rentals and public.po_imports. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0593_migration_lock_footprint.sh.
  supabase/tests/0593_purchasing_rows_need_the_authenticator_code.test.sql
  # Live tables need the authenticator code (0594, docket S6, slice S6f): one
  # RESTRICTIVE rule named aal2_gate (for all, to authenticated, both clauses
  # ask gate.session_meets_mfa()) on public.stock_reservations, public.role_permission_overrides and public.user_permission_overrides. A session that owes
  # its authenticator code reads and writes none of those rows; the second
  # level, an account with no verified factor (or only an unverified one),
  # anon and the service role are unchanged in every cell, in every table of
  # the sweep, and in the answers of the definer and invoker dependents. The
  # preflight, lock prelude and post-check are replayed from the recorded
  # statements. The lock footprint is
  # scripts/db-concurrency/0594_migration_lock_footprint.sh.
  supabase/tests/0594_reservations_and_overrides_need_the_authenticator_code.test.sql

  # 0595: the table(s) of migration 0595 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0595_quiet_rows_01_need_the_authenticator_code.test.sql
  # 0596: the table(s) of migration 0596 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0596_quiet_rows_02_need_the_authenticator_code.test.sql
  # 0597: the table(s) of migration 0597 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0597_quiet_rows_03_need_the_authenticator_code.test.sql
  # 0598: the table(s) of migration 0598 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0598_quiet_rows_04_need_the_authenticator_code.test.sql
  # 0599: the table(s) of migration 0599 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0599_quiet_rows_05_need_the_authenticator_code.test.sql
  # 0600: the table(s) of migration 0600 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0600_quiet_rows_06_need_the_authenticator_code.test.sql
  # 0601: the table(s) of migration 0601 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0601_quiet_rows_07_need_the_authenticator_code.test.sql
  # 0602: the table(s) of migration 0602 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0602_quiet_rows_08_need_the_authenticator_code.test.sql
  # 0603: the table(s) of migration 0603 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0603_charters_need_the_authenticator_code.test.sql
  # 0604: the table(s) of migration 0604 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0604_cycle_counts_need_the_authenticator_code.test.sql
  # 0605: the table(s) of migration 0605 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0605_order_request_lines_need_the_authenticator_code.test.sql
  # 0606: the table(s) of migration 0606 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0606_item_images_need_the_authenticator_code.test.sql
  # 0607: the table(s) of migration 0607 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0607_categories_need_the_authenticator_code.test.sql
  # 0608: the table(s) of migration 0608 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0608_item_stock_levels_need_the_authenticator_code.test.sql
  # 0609: the table(s) of migration 0609 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0609_locations_need_the_authenticator_code.test.sql
  # 0610: the table(s) of migration 0610 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0610_user_warehouse_assignments_need_the_authenticator_code.test.sql
  # 0611: the table(s) of migration 0611 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0611_organization_modules_need_the_authenticator_code.test.sql
  # 0612: the table(s) of migration 0612 carry the session rule (aal2_gate, one
  # restrictive rule for authenticated): an enrolled account at the first level is
  # refused per command, and the second level, no factor and the service role
  # keep working; the preflight, lock prelude and post-check are replayed.
  supabase/tests/0612_warehouses_need_the_authenticator_code.test.sql
  # The guard: every reachable table has the session rule or is listed as left out.
  supabase/tests/aal2_gate_catalog.test.sql
  # The callers: views, functions, triggers, cron and the service role keep working.
  supabase/tests/aal2_gate_callers.test.sql

  # Order and return actions need the authenticator code (0613):
  # approve_order_request, approve_partial, complete_picking,
  # complete_picking_with_racks, approve_return, receive_return,
  # create_return_request and apply_level_delta start with the helper check, so
  # a session that has a verified authenticator factor and is not at aal2 is
  # refused with 42501 and the hint aal2_required, while a session at aal2, an
  # account with no verified factor and a call with no account on the request
  # behave as before; a return approval that issues a replacement is refused
  # and done on the same terms; each body is its old body plus the check (md5),
  # posture, grants and comments are unchanged, and the migration's own
  # preflight and post-check are replayed from the recorded statements. The
  # lock footprint is scripts/db-concurrency/0613_migration_lock_footprint.sh.
  supabase/tests/0613_order_and_return_actions_need_the_authenticator_code.test.sql

  # The Data API's request gate, stage writes (0614): a session that owes its
  # authenticator code is refused (42501, hint aal2_required) on every verb
  # except GET and HEAD, off the allowlist; GET and HEAD are still only
  # logged. The file replays the preflight and post-check from the recorded
  # statements and kills its mutation controls.
  supabase/tests/0614_data_api_request_gate_writes.test.sql
  # public.request_api_config_reload() (0615): asks the Data API to reload its
  # config; executable by the service role only.
  supabase/tests/0615_api_config_reload_on_detection.test.sql
  # The Data API's request gate, stage all (0616): GET and HEAD are refused
  # too, off the allowlist.
  supabase/tests/0616_data_api_request_gate_all_verbs.test.sql

  # Customer-portal rows name rows of their own organization (0619): the
  # write rules of customers, price_list_items and customer_catalog ask that
  # the price list, or the item, a row names belongs to the row's own
  # organization; the rule of customer_users and every grant are unchanged;
  # rows that already name another organization stay readable and removable.
  # The file replays the preflight, lock prelude and post-check from the
  # recorded statements and kills its mutation controls. The lock footprint is
  # scripts/db-concurrency/0619_migration_lock_footprint.sh.
  supabase/tests/0619_portal_rows_reference_own_organization.test.sql

  # A price list stays in its organization (0622): for the API roles an
  # update that changes organization_id is refused (42501) by
  # tg_organization_id_fixed, bound on price_lists the way 0463 binds it on
  # customers; renames, inserts and deletes are as before for every default
  # role; the service role and definer bodies are not held. The file replays
  # the preflight, lock prelude and post-check from the recorded statements
  # and kills its mutation controls. The lock footprint is
  # scripts/db-concurrency/0622_migration_lock_footprint.sh.
  supabase/tests/0622_price_list_keeps_its_organization.test.sql

  # Three columns of organizations are read through the service role only
  # (0620): authenticated holds SELECT on the other 31 columns by name and no
  # whole-table SELECT, so a select naming billing_notes, custom_price_cents or
  # custom_price_interval, or asking for every column, is refused (42501); the
  # request-context function, the dashboard organization read, the API context
  # reads and the phone's membership embed answer for every default role; the
  # service role reads and writes all three; the migration's own preflight,
  # lock prelude and post-check are replayed from the recorded statements.
  # The lock footprint is scripts/db-concurrency/0620_migration_lock_footprint.sh.
  supabase/tests/0620_organization_platform_notes_readable_by_the_platform_only.test.sql

  # Two tables only the server's role uses (0621): the API roles hold no
  # privilege on inventory_stock and putaway_moves.
  supabase/tests/0621_two_unused_warehouse_tables_closed_to_member_roles.test.sql

  # A procedure video row holds the paths of its own organization and
  # procedure (0623): the insert and update rules of procedure_videos ask that
  # the video path and the poster path are {organization}/{procedure}/{file}
  # of the row; reads, deletes, every grant and the constraints are as before.
  # The file replays the preflight, lock prelude and post-check from the
  # recorded statements and kills its mutation controls. The lock footprint is
  # scripts/db-concurrency/0623_migration_lock_footprint.sh.
  supabase/tests/0623_procedure_video_rows_name_paths_of_their_own_procedure.test.sql

  # Reading an organization's invitations (0624): organization_invites_select
  # asks the admin role and members:invite, as the table's write rules do;
  # members below admin, a disabled account, an expired Act-as seat, another
  # organization, a non-member and anon read none; the service role and
  # SECURITY DEFINER code are untouched. The file replays the preflight, lock
  # prelude and post-check from the recorded statements and kills its mutation
  # controls. The lock footprint is
  # scripts/db-concurrency/0624_migration_lock_footprint.sh.
  supabase/tests/0624_pending_invitations_read_asks_the_invite_permission.test.sql

  # The upload rules of the maintenance-photos and exception-evidence buckets
  # (0625): each asks the permission (and for maintenance the module) its
  # feature asks, first folder compared as text; the session rule is untouched.
  # The file replays the preflight, lock prelude and post-check from the
  # recorded statements and kills its mutation controls. The lock footprint is
  # scripts/db-concurrency/0625_migration_lock_footprint.sh.
  supabase/tests/0625_two_upload_rules_ask_the_feature_permission.test.sql

  # The rows of po_attachments and order_request_attachments are written by the
  # service-role client (no trigger of their own, the service role may insert,
  # defaults, the checks still run, and the two functions the service asks
  # again right before the write answer for the caller).
  supabase/tests/attachment_rows_written_by_the_server.test.sql

  # The limiter's counting step (0627): every request is answered and counted,
  # including requests that are the first of their key and arrive together; the
  # cap and the window hold; the grants are as before (service_role only). The
  # file replays the preflight and post-check from the recorded statements and
  # kills its mutation controls. The real-session check is
  # scripts/db-concurrency/0627_rate_limit_first_requests_race.sh.
  supabase/tests/0627_rate_limit_counts_concurrent_first_requests.test.sql

  # The list of members with no verified authenticator (0628):
  # members_without_authenticator(organization) answers an admin who holds
  # members:invite, past the security events check, with the accepted, enabled,
  # non-seat members who have no verified factor and whether the setting asks
  # their role for one; everyone else, anon and the service role are refused;
  # grants, definer, search path, the migration's own preflight and post-check
  # replayed, and mutation controls.
  supabase/tests/0628_members_without_authenticator_list.test.sql

  # The rows of po_attachments and order_request_attachments are inserted by the
  # server only (0629): the member insert rule of each table and the INSERT
  # privilege of the signed-in role are removed; reading and deleting with the
  # member's own client, the session rule and the service role's privileges are
  # as before; anon holds nothing on po_attachments and no signed-in role may
  # update a row. The file replays the preflight, lock prelude and post-check
  # from the recorded statements and kills its mutation controls. The lock
  # footprint is scripts/db-concurrency/0629_migration_lock_footprint.sh.
  supabase/tests/0629_attachment_rows_are_inserted_by_the_server_only.test.sql

  # A quick stock adjustment carrying an operation id is applied once (0630,
  # F11-4): stock_operations (own rows, flag-gated insert, no update or delete),
  # adjust_stock_once (replay, conflict with no detail, isolation between
  # members and organizations, refusals leave no record), stock_operation_status
  # (exact answers), the 400-day retention (service_role only), the migration's
  # own preflight and post-check replayed, and public.adjust_stock unchanged.
  # The real-session proofs are scripts/db-concurrency/0630_adjust_once_races.sh
  # and 0630_migration_lock_footprint.sh.
  supabase/tests/0630_stock_operations_quick_adjust_once.test.sql
  # The paged list read (0631, F11-6): inventory_list_page is SECURITY INVOKER
  # and answers each member only the rows their own row level security lets
  # them read, in unit mode and plain mode, with a refused cursor and a
  # cursor replayed by another member.
  supabase/tests/0631_inventory_list_page_modes.test.sql
  supabase/tests/0631_unit_key_parity.test.sql

  # Every inventory record keeps a warehouse (0632): inventory_items.warehouse_id
  # is NOT NULL, the reference to warehouses refuses the delete of a warehouse
  # that still holds a record (no action, same name, validated), the charter
  # reference is unchanged, an organization delete and an account delete still
  # pass, and the migration's own preflight and post-check are replayed.
  supabase/tests/0632_every_record_keeps_a_warehouse.test.sql

  # An order is created only through the placing function (0635): an order
  # header or line inserted by a signed-in or signed-out role is accepted only
  # while the placing function (or, for a line, the add-lines function) holds
  # its transaction-bound flag; the service role, the owner and the definer
  # functions pass; the public link's eligible list holds no rental item or kit.
  # The real-session proof of the file's lock footprint is
  # scripts/db-concurrency/0635_migration_lock_footprint.sh.
  supabase/tests/0635_orders_are_created_through_the_placing_function.test.sql

  # An order with a rental item is not approved or held (0636): an order that
  # has a rental line does not move into approved or pick_slip_generated, and a
  # stock hold for an order is never for a rental item, for every role with no
  # exemption; each refusal names only the item id; other status moves,
  # Rentals' own holds and ordinary orders (replacement orders included) are
  # untouched. The lock footprint is
  # scripts/db-concurrency/0636_migration_lock_footprint.sh.
  supabase/tests/0636_an_order_with_a_rental_item_is_not_approved_or_held.test.sql
  supabase/tests/0637_factor_confirm_permissions_table.test.sql
  supabase/tests/0638_factor_confirm_follows_permission.test.sql
  # Policies evaluate the caller once (0639): the 76 policies on 41 tables that
  # named auth.uid() or current_setting() directly now name them in a
  # sub-select, so the database works the caller out once for the statement
  # and not once for every row; every policy keeps its command, its roles and
  # its meaning. The lock footprint is
  # scripts/db-concurrency/0639_migration_lock_footprint.sh.
  supabase/tests/0639_policies_evaluate_the_caller_once.test.sql
  # Foreign key indexes (0640): a performance change. 31 keys on the large
  # tables get an index that starts with their columns; nothing is dropped, and
  # no row, rule, grant or constraint changes.
  supabase/tests/0640_foreign_key_indexes.test.sql
)

# ═══════════════════════════════════════════════════════════════════════════
# MANIFEST 2 — apps/web vitest, paths relative to apps/web/
# ═══════════════════════════════════════════════════════════════════════════
WEB_TESTS=(
  # The paged list read past the web cap (F11-6 step b): the route validates
  # every input and re-derives scope from the session; the service reads with
  # the member's own client (never the admin one), passes only the list's own
  # filters, and a cursor replayed by another member answers that member's own
  # rows only.
  src/app/api/inventory/list-page/route.test.ts
  src/server/services/inventory.keyset-page.test.ts
  # The request context is asked once per page load and again on every new
  # request: a role change, a removal or an override bites on the next one,
  # in a page load and in a Server Action (nothing is kept across requests).
  src/lib/auth/request-context.calls-per-request.test.ts

  # 0470: the inventory list's value total takes the list's own scope (the
  # caller's readable warehouses, a chosen warehouse only for a manager, a
  # viewer's category grants) and every row filter; a filter added later
  # cannot be left out of it (the drift guard).
  src/server/services/inventory.list-value-filters.test.ts
  # Storage path traversal (HI-8) and upload content verification.
  src/lib/storage-path.test.ts
  src/server/services/storage-path-traversal.test.ts
  src/lib/image-signature.test.ts
  src/server/actions/profile.test.ts
  src/server/services/item-images.test.ts
  src/server/services/public-items.test.ts

  # Item photos are signed only for items the caller can read (2026-09-28):
  # item_images_select was org-member wide until 0381 (item visibility is
  # scoped); the route and the service still authorize the item themselves.
  # (item-images.test.ts above carries the service half.)
  'src/app/api/items/[id]/image-master/route.test.ts'
  # The New rental catalog reads its items with the caller's own client, so a
  # charter- or category-scoped member sees (and gets photos for) only the
  # rental items they can read (2026-09-28).
  'src/app/(dashboard)/dashboard/rentals/new/page.test.tsx'

  # Declared-type spoofing: the bytes decide the type, never the caller's word.
  # The 2026-08-21 wave (see project_upload_security_hardening) — a sniffer, a
  # PDF/zip threat scanner, and the three write paths that must consult them.
  # A regression here re-opens "upload an HTML/JS payload as image/png".
  src/lib/file-signature.test.ts
  src/lib/document-threat-scan.test.ts
  src/server/services/attachment-byte-guard.test.ts
  src/server/services/capture-byte-guard.test.ts
  src/server/services/po-imports.scan-byte-verification.test.ts
  # Photo evidence (F1-4): the byte check against the declared type, the
  # strict path before any storage call, delete-and-no-row on every refusal
  # (the refusals before the storage steps included), the upload and
  # finalize limiters failing closed, the photo's EXIF (GPS location
  # included) stripped from what is stored, the thumbnail under a fresh
  # uuid, and a recorded photo's files never deleted or rewritten by a later
  # finalize (review fixes 2026-09-27).
  src/server/services/exception-evidence.test.ts
  src/lib/image-reencode.test.ts
  # Escalate to maintenance (F1-5): the module and submit floors before any
  # read, the item and location taken from the occurrence (client ids
  # ignored), one request per escalation (a duplicate answers the linked
  # one), a request that could not be linked cancelled as its requester only
  # on a definite refusal (never while the link may still land), and the web
  # action limited as the phone's route is.
  src/server/services/exception-escalation.test.ts
  src/server/actions/exceptions.escalate.test.ts
  # Confirm this count (0386): the app gate before the RPC (items:read,
  # stock:adjust, write access to the item's LIVE warehouse, not the row's
  # stamp), the RPC's refusals mapped by SQLSTATE and hint (EXECUTE revoked
  # answers unavailable, never a 500; an unknown hint is unknown), one audit
  # row per confirm and none on a replay, the D6 switch refusing before the
  # RPC, the stock on record at the confirm never sent, the route and the web
  # action under one rate limit (the act bucket), and internal errors never
  # carrying database text.
  src/server/services/exception-occurrences.confirm.test.ts
  src/app/api/v1/exceptions/confirm-count-route.test.ts
  src/server/actions/exceptions.confirm.test.ts
  # Exception recount facts (0513): one function read with the active
  # organization; only "function missing" (PGRST202 or 42883 naming it) takes
  # the direct read; any other error, or an answer that is not a list, fails
  # the list and the detail.
  src/server/services/exception-occurrences.recount-facts.test.ts
  # Maintenance photos (2026-09-27): what finalize stores carries no EXIF,
  # GPS, XMP or ICC (real sharp on GPS-tagged JPEG, PNG and WEBP), the
  # thumbnail is the server's, made from the clean photo at the mint's name,
  # every refusal deletes the upload (still the original) and records nothing,
  # the finalize limiter fails closed, and a recorded photo's files are never
  # rewritten or deleted by a later finalize.
  src/server/services/maintenance-attachments.metadata.test.ts
  # Every upload path's one check (security tools part 6, stage 6a): the
  # verdict from the bytes (kind, active content, a hidden file, could not be
  # checked within the scanner's time and work budgets); one malware / blocked
  # event per refusal with the organization and no file name, path or byte; a
  # recorder failure changes no answer; a clean file unchanged; a refused
  # stored copy removed (kept when another record names it or that look
  # fails), with an audit line for each removal; each stored file read within
  # its bucket's size ceiling (pinned to the migrations), a video from its
  # first window only. The registry guard lists every way a file comes in
  # (a mint, a form, a raw, base64 or remote read, bytes handed to a model,
  # a recorded object path, a stored-object read, a storage copy or write, a
  # signed-URL write) with the check that covers it, or a later stage by
  # reference, and pins a producer for each reason. Blocked activity names
  # the kind "Refused file".
  src/lib/upload-inspect.test.ts
  src/server/security/upload-checks.test.ts
  src/lib/upload-size-limits.test.ts
  src/server/services/upload-still-named.test.ts
  src/server/security/upload-checks.registry.guard.test.ts
  src/server/security/upload-checks.capture-paths.test.ts
  src/server/security/upload-checks.support-paths.test.ts
  src/server/security/upload-checks.isbn-paths.test.ts
  src/server/services/item-images.upload-checks.test.ts
  src/server/services/po-imports.upload-checks.test.ts
  src/server/services/procedure-videos.upload-checks.test.ts
  # The finalize check with the real storage reader through Next's fetch over
  # a socket, and every storage step's time limit and each check's one
  # deadline (review round 3).
  src/server/security/upload-checks.seam.test.ts
  src/lib/storage-steps.test.ts
  # Held, not deleted (part 6, stage 6b): a stored object refused with one of
  # the four verdicts is held for the console in the contract's order (read
  # whole, record, remove the original, write the held copy with upsert
  # false); a cap, another file at a held place, a refusal word, an error, no
  # answer in time, a surface that is not held or a removal that is not a
  # verdict removes it exactly as 6a did; nothing of the file's name, the
  # uploader's path or its content reaches the database or a report. The
  # console's Release (a PO import file only: checked again as the parse
  # checks it, put back never overwriting, W3 and W4) and Remove, gated by a
  # fresh step-up and a typed word; the retention job's two-step purge and
  # its sweep (W1, W2). The guard holds the two modules that call the held
  # files' functions, the one module that names the held bucket, and that
  # nothing mints a link to, copies or shows a held file.
  src/server/security/upload-checks.held.test.ts
  src/server/security/held-uploads.guard.test.ts
  src/server/services/platform/held-uploads.test.ts
  src/server/actions/platform/held-uploads.test.ts
  src/components/platform/held-uploads-panel.test.tsx
  # The known-malware scan, record only (part 6, stage 6e-2): the client signs
  # with the scanner's own rule (a vector from its signer), takes only an https
  # address with a public host name from the settings, sends the platform
  # token only to a .vercel.app host, never follows a redirect, answers by its
  # deadline, and reads any answer that is not the contract's as an error,
  # never as clean; a stored object the check passed is scheduled once, after
  # the answer, never awaited and never able to change it; the ceilings (an
  # organization's before everyone's, closed); a link minted for that object
  # alone; a record of exactly eight fields (the organization from the
  # server-built context, and no name, path or link); trouble reported in
  # fixed words. The registry guard holds every surface's scan decision to
  # the code. The console card's states.
  src/server/security/upload-scan-client.test.ts
  src/server/security/upload-scan.test.ts
  src/server/security/upload-checks.scan.test.ts
  src/components/platform/platform-upload-scan-card.test.tsx
  src/app/api/orders/sign/route.test.ts
  src/server/services/security-events.test.ts
  # More of our own structural checks (part 6, stage 6d): a picture walked
  # forward to the end its own structure states, a file that begins there
  # refused, its stated pixels held to a ceiling; HEIC and AVIF boxes; a PDF
  # stream read by its own /Length and filters (LZW, RunLength) and refused
  # only when a text filter it names decodes none of it; a Word or Excel
  # file's expansion bounded before any parser, from the directory the
  # parsers read; what is noted and never refused counted; no path takes an
  # SVG.
  src/lib/image-structure.test.ts
  src/lib/document-threat-scan.6d.test.ts
  src/lib/upload-inspect.office.test.ts
  src/server/security/upload-checks.notes.test.ts
  src/server/security/upload-svg.guard.test.ts

  # AI boundaries: org-scoped tool reads, prompt-injection containment, SSRF.
  src/lib/ai/tools.security.test.ts
  src/lib/ai/untrusted.test.ts
  src/lib/ai/chat.write-guard.test.ts
  src/app/api/books/extract-isbns-ai/route.gates.test.ts
  src/app/api/v1/items/upc-lookup/route.gates.test.ts
  src/lib/ssrf-guard.test.ts
  # The book-cover rehost is the one place the server fetches a caller-supplied
  # URL and stores the bytes; these pin the host allowlist and redirect posture.
  src/server/services/books-import.ssrf.test.ts
  # The inventory export's image fetch (lib/item-image-fetch.ts, shared with the
  # PDF image prefetch): the project's storage by plain fetch, any other http(s)
  # URL only through safeFetch with the cover allowlist, anything else refused
  # before a request, and a refused URL a final skip that is never retried,
  # while a failed lookup of an allowed host is retried and a lookup still out
  # when the attempt times out is cut off with it.
  src/lib/exports/export-images.test.ts
  # The webhook delivery's use of the same guard (docket B49), with the guard
  # and safeFetch run for real: a refused URL (a private address, a scheme
  # other than http or https, a Slack or Teams URL on another host) is final
  # and never sent, while a failed lookup of the host is retried with backoff.
  src/server/services/integration-events.delivery-lookup.test.ts
  # Slack and Teams show an event's text as text (docket S56): every text field
  # of every alert card type, and the operator's error report, is escaped for
  # its channel by one rule (lib/chat-text.ts); a card field is also put on one
  # line and capped, a report keeps its lines and its length, and the generic
  # webhook body is the data as it was sent. A web sign-in's device is named in
  # the organization's alerts by browser and system, from fixed words
  # (login-device.test.ts, listed with the sign-in notes).
  src/lib/chat-text.test.ts
  src/server/services/integration-events.chat-text.test.ts
  src/lib/error-reporter.chat-text.test.ts
  src/lib/auth/user-agent.test.ts
  # That routing itself, with the real fetch against loopback servers: plain
  # fetch only for a Storage read on the exact project origin, and it never
  # follows a redirect (the origin's GoTrue verify answers a bogus token with a
  # 303 to an allow-listed redirect_to); any other path there, or another
  # project's host, goes through the guard and is refused.
  src/lib/item-image-fetch.test.ts
  # The org logo in branded PDF headers is bytes, never a URL or path that
  # react-pdf would fetch or read itself: the headers draw only a PNG or JPEG
  # data: URI, and every route that reads logo_url for a PDF fetches it as
  # bytes through the guarded image fetch first.
  src/lib/pdf/branding.test.tsx
  src/lib/pdf/org-logo-bytes.guard.test.ts

  # Authorization gates on server actions and routes.
  # Ungroup (0399): the phone's bearer route authenticates, then rate-limits,
  # and a 403 keeps its MFA reason; the service checks items:update before any
  # read or call and refuses another organization or actor.
  src/app/api/v1/items/ungroup/route.test.ts
  src/server/services/item-grouping.test.ts
  # Group selected (0400): the phone's bearer routes authenticate, then
  # rate-limit, and map refusals by reason (a 403 keeps its MFA reason); the
  # service checks items:update before any read or call, refuses another
  # organization or actor, and never imports InventoryService (no fan-out);
  # no consumer path (exchange, PO import, reports, exports, order catalog,
  # kits, families, scan) reads a display group.
  src/app/api/v1/items/grouping/route.test.ts
  src/server/services/item-grouping.group.test.ts
  src/server/services/display-groups-consumers.guard.test.ts
  # Ungroup anything (owner 2026-10-12, with 0400): the phone's two bearer
  # routes authenticate, then rate-limit, and map a refusal before any write
  # by reason (a 403 keeps its MFA reason); the service runs the items:update
  # gate first, refuses another organization or actor, asks sports:manage
  # with the sports module on before a family step writes anything, reuses
  # the existing writes in a fixed order, and names every step's records
  # (never a half-applied Save without saying so); the web actions keep the
  # same buckets and never send a raw message.
  src/app/api/v1/items/ungroup-selected/route.test.ts
  src/server/services/ungroup-selected.test.ts
  src/server/actions/item-grouping.ungroup-selected.test.ts
  src/app/api/orders/[id]/signature/route.test.ts
  src/server/actions/po-imports.gates.test.ts
  src/server/actions/purchase-orders.gates.test.ts
  src/server/actions/purchase-orders.destination-gate.test.ts
  src/server/services/po-imports.approval-threshold.test.ts
  src/server/services/po-imports.presign.test.ts
  src/server/services/purchase-orders.approval.test.ts

  # Permissions and escalation.
  src/server/actions/permissions.override-clear.test.ts
  src/server/actions/permissions.restriction-rewrite.test.ts
  src/server/actions/permissions.auditor-preset.test.ts
  'src/app/(dashboard)/dashboard/auditor-read-gates.test.tsx'

  # Identity, MFA, sessions, API keys.
  src/lib/auth/api-context.aal.test.ts
  # HI-6 pinned on BOTH auth paths: an ENROLLED user under an 'optional' org
  # policy still requires AAL2, so a stolen password alone cannot pass the gates.
  # context.mfa.test.ts below is the web twin — keep the pair together.
  src/lib/auth/api-context.mfa.test.ts
  # An organization authenticator policy that cannot be read (the read errors
  # or throws) is held to the strictest policy, as a hidden row is: a session
  # at aal2 with an authenticator passes, any other is stopped exactly as
  # all_required stops it, and nothing passes that a readable policy refuses.
  # Both API paths and the page path (withContext).
  src/lib/auth/api-context.policy-unreadable.test.ts
  src/server/services/context.policy-unreadable.test.ts
  # The API gives the authenticator answer the pages give: every policy, role,
  # authenticator and level, on both API paths and through both reads, against
  # withContext over the same rows. A policy that requires an authenticator is
  # met only by an account that has one. Setting up a first authenticator, and
  # the routes allowed before the code, do not pass through the gate.
  src/lib/auth/api-context.page-parity.test.ts
  # A password alone reads nothing through the API (docket S43a): withApiContext
  # refuses an account with a verified authenticator factor whose session is
  # not aal2, on both paths, right after the identity check and before any
  # read (the route's own 401); the phone's snapshot end to end; the client
  # crash beacon, on the AAL1 allowlist; the two OAuth callbacks
  # that build their own principal ask the same question; and the sweep that
  # holds every route handler under src/app to the rule or to a reviewed list
  # (core's stepUpOwed truth table is in MANIFEST 4).
  src/lib/auth/api-context.step-up.test.ts
  # A session that owes its authenticator code makes only the Data API calls the
  # database's request function lets through, and no member-client call is
  # reachable from a route that answers before the code, except the reviewed
  # allowlist.
  src/lib/auth/aal-gate-allowlist.guard.test.ts
  # The factor list is read before the organization's policy: a list that
  # cannot be read throws before any organization read.
  src/lib/auth/api-context.factor-list-order.test.ts
  # The level those refusals and the MFA label read is the validated user's
  # own (S43a review round 1): a cookie carrying another account's refresh
  # token, timed to refresh after getUser(), reads as not aal2. The real server
  # client and auth-js against the fixture's Auth server.
  src/lib/auth/api-context.refresh-swap.test.ts
  # The organization an API request is served in (docket S90): only an answer
  # moves the membership choice along. A membership or profile read that does
  # not answer refuses with a retryable 5xx (the gate's 503 marker on the
  # writes the phone cannot send twice), and nothing is read for any
  # organization; "no row" answers exactly as before. Both paths, the routes
  # behind them, and the answers the real PostgREST client resolves.
  src/lib/auth/api-context.membership-answer-shapes.test.ts
  src/lib/auth/api-context.membership-unreadable.test.ts
  src/app/api/v1/membership-unreadable.routes.test.ts
  # An organization's module state on the web: a state that could not be read
  # is neither on nor off. withContext() holds it as unknown, so a Server
  # Action answers its try-again sentence and a page says it could not check;
  # the single-module check behind the public API key, the webhook
  # subscriptions and the accounting connect callbacks throws for it (a 503
  # with Retry-After, or the connect page's transient code); the public
  # catalog's photo map never caches an answer built on a failed read; the
  # public link resolver keeps a failed read only as "unread", reads again
  # directly, and never serves an entry past its window or from before a link
  # change (driven through the real unstable_cache); the public tracker says
  # when the return link could not be checked; the customer portal does not
  # take a failed read for "not a portal user", and its actions answer that
  # as a result the page can show. The guard lists every file that reads the
  # module table with what an unread answer becomes, so a new reader has to
  # be listed. Nothing is granted on a read that failed.
  src/lib/modules/module-state-readers.guard.test.ts
  # Every catch in the Server Action modules reaches the shared mapping of a
  # check that could not be read (or is listed with its reason), so a module
  # with its own error mapping answers "Your access could not be checked.
  # Please try again." and not its generic sentence.
  src/server/actions/unchecked-access.guard.test.ts
  src/lib/modules/module-state.test.ts
  src/lib/modules/org-may-use-module.test.ts
  src/lib/dashboard/request-cache.modules.test.ts
  src/server/services/context.module-state.test.ts
  src/server/actions/module-state-unread.actions.test.ts
  src/lib/auth/api-key.module-gate.test.ts
  src/lib/auth/public-api.module-state.test.ts
  src/app/api/public/v1/hooks/route.test.ts
  src/server/services/public-catalog.token-resolution.test.ts
  src/server/services/portal.module-state.test.ts
  src/server/actions/portal.module-state.test.ts
  'src/app/(dashboard)/layout.module-state.test.tsx'
  # The organization row the cookie session reads (its authenticator policy
  # and settings) is the same kind of check: a read that did not answer is
  # never a row with default settings. The dashboard layout reaches the plain
  # "We couldn't check your access just now" state with Try again, and a
  # Server Action answers "Your access could not be checked. Please try
  # again.", with nothing written.
  src/lib/dashboard/request-cache.organization-row.test.ts
  'src/app/(dashboard)/layout.organization-row.test.tsx'
  src/server/actions/organization-row-unread.actions.test.ts
  # An organization row that came back hidden, or with a value that is not a
  # policy: the member is held to the strictest policy, and one with no
  # verified authenticator is told their access could not be checked (the
  # page's card, the action's try-again sentence from the context or from the
  # service gate on an open page, the layout's strip), never sent to set-up,
  # and nothing is written. A policy that was read keeps set-up; a verified
  # authenticator at aal2 writes. An API context keeps the service gate's 403
  # (src/server/lib/api-context-gate.policy-unread.test.ts, listed below).
  src/server/actions/policy-unread.actions.test.ts
  'src/app/(dashboard)/layout.authenticator-set-up.test.tsx'
  src/components/dashboard/access-unchecked-banner.test.tsx
  src/app/api/v1/mobile/snapshot/route.step-up.test.ts
  # A later page of the phone's items (?itemsAfter) gets every refusal page one gets,
  # the caller's warehouse scope and the since filter, and its own bucket keyed on
  # the verified user.
  src/app/api/v1/mobile/snapshot/route.items-paging.test.ts
  src/app/api/client-error/route.test.ts
  # A session that still owes its authenticator code gets no organization
  # context (docket S43c): requireOrgContext() sends it to /signin/mfa, so
  # every dashboard page by itself and every Server Action that works for an
  # organization is held to the rule (the real loader, gate and withContext());
  # the code page shows its form to exactly that session, and the actions that
  # run before the code still run; an /api route keeps its own 401 or 403
  # instead of the page redirect; and two sweeps on the TypeScript syntax tree
  # hold every Server Action, and every dashboard page and layout, to the gate
  # or to a reviewed list (src/test/gate-reach.ts reads what each can call).
  # platform-admin.gates.test.ts and platform-admin.refresh-swap.test.ts
  # (below) hold the platform-admin gates to the same rule, on the allowlisted
  # account's own session level. The customer portal is its own identity
  # funnel (resolvePortalContext, service-role reads): portal.step-up.test.ts
  # holds it to the rule too, on the real session client, before the
  # service-role client is made. Each file carries the "Security invariant"
  # marker.
  src/lib/auth/session.step-up.test.ts
  src/server/actions/step-up.actions.test.ts
  'src/app/(auth)/signin/mfa/page.step-up.test.tsx'
  src/app/api/v1/me/permissions/route.step-up.test.ts
  src/server/services/portal.step-up.test.ts
  src/test/action-step-up.guard.test.ts
  src/test/page-step-up.guard.test.ts
  # Under a policy that requires an authenticator, every Server Action, every
  # write handler under app/api/v1 and every writing service method gives the
  # authenticator answer before its first write, or is on a reviewed list with
  # a kind, a reason and the writes it makes (a sweep on the syntax tree, with
  # a mutation table that takes each gate out and expects it reported).
  src/test/authenticator-write.guard.test.ts
  # A write through the API context gate from a member whose organization's
  # authenticator policy could not be read, with no verified authenticator,
  # gets the gate's retryable 503 before the route does anything; a member
  # whose policy was read keeps the route's own answer (the real API context
  # for every policy, role, factor and level; the phone's outbox routes).
  src/server/lib/api-context-gate.policy-unread.test.ts
  src/app/api/v1/outbox-writes.phone-contract.test.ts
  'src/app/api/v1/items/[id]/adjust/route.phone-contract.test.ts'
  # Only the reviewed routes load the gate, and each calls it as its first
  # statement (after at most one read of the clock).
  src/server/lib/api-context-gate.test.ts
  # A receipt checks the module, the permission and the role before it reads
  # the order, and a retry is answered from the receipt its key names.
  'src/app/api/v1/po/[id]/receive-line/route.test.ts'
  # Every GET handler under /api, and every handler there by another method
  # that writes nothing, answers a member who owes authenticator set-up 403
  # `forbidden` with core's sentence and reason `mfa_required` as its first
  # step, before any read of its own (or, when their organization's policy
  # could not be read, the retryable 503 `check_failed`), through the read
  # wrapper or the returns routes' two shared gates; or it is on a reviewed
  # list with its reason (routes that read no member session or no
  # organization data, the member's own account, and the returns from a
  # connected service's sign-in). A member who owes
  # nothing gets exactly the context withApiContext gives; a handler that
  # writes is held only when it asks for the read answer. The guard reads
  # the syntax tree; the route sweep calls every handler the guard counts as
  # held; the matrix runs the real context on both sign-in paths and both
  # reads.
  src/test/authenticator-read.guard.test.ts
  src/server/lib/api-read-context.test.ts
  src/server/lib/api-read-context.set-up-reads.test.ts
  src/app/api/v1/set-up-owed-reads.routes.test.ts
  # A member who owes authenticator set-up is sent to it by every page and
  # action through requireOrgContext(); only Security and Profile open; no
  # layout reaches that check or redirects to a path under itself, and only
  # dashboard layouts use the resolver without it.
  src/lib/auth/authenticator-set-up.guard.test.ts
  # The same rule through the real session loader: requireOrgContext() sends
  # such a member to set-up on every page and policy, and the layouts' own
  # answer (authenticatorSetUpOwedForLayout) is the page's, with no redirect;
  # the dashboard, settings and purchase-order layouts render for them and
  # never redirect.
  src/lib/auth/session.authenticator-set-up.test.ts
  'src/app/(dashboard)/layouts.set-up.test.tsx'
  # A layout that shows a panel in place of its pages (the purchase orders
  # access panel, the PO imports manager-only panel) renders the page for such
  # a member, so the page's own rule sends them to set-up, and redirects nobody.
  'src/app/(dashboard)/dashboard/purchase-orders/layout.test.tsx'
  'src/app/(dashboard)/dashboard/purchase-orders/imports/layout.test.tsx'
  # The sign-in email change gives such a member the answer the profile's
  # name and avatar give (set up an authenticator first), on the website
  # through the real session loader and on the phone's request and resend
  # routes, before a limit is spent, the password is checked or anything is
  # sent; cancelling a pending change still runs, and an account with no
  # organization keeps its rules.
  src/server/actions/email-change.set-up.actions.test.ts
  src/server/actions/email-change.test.ts
  src/app/api/v1/account/email/set-up-first.routes.test.ts
  src/app/api/v1/account/email/set-up-first.real-context.test.ts
  # The phone's four email change routes answer the try-again 503 through the
  # API context gate when the caller's access cannot be read, before anything
  # is spent, checked, minted, sent or recorded.
  src/app/api/v1/account/email/context-unavailable.routes.test.ts
  # The Audit log shows an API key row's stored name and scopes as its details,
  # from a list named one by one per event: no listed field is named like a
  # key, a secret, a hash or a token, and such a field in a row is never shown.
  src/lib/audit/format.test.ts
  src/components/audit/metadata-diff.test.tsx
  # The phone's sign-in and sign-out notes (S5a), the other two routes on the
  # AAL1 allowlist: an aal1 session of an account with an authenticator writes
  # the sign-in row (code owed) and the device note, and its sign-out revokes
  # and names the other sessions, through the REAL withApiContext; the same
  # session still gets 401 from the push registration beside them, and
  # withApiContext without the opt-out still answers it null.
  src/app/api/v1/auth/step-up-pending.test.ts
  src/app/api/integrations/quickbooks/callback/route.test.ts
  src/app/api/integrations/sage_intacct/callback/route.test.ts
  src/test/api-step-up.guard.test.ts
  # Cross-site cookie writes (docket S14, INV-E5): the one rule (a write with
  # no Bearer token is refused when Sec-Fetch-Site is not same-origin, when
  # Origin names another host, or when neither header is present),
  # withApiContext's cookie path refusing it before the session is read, the
  # sweep that holds every route that can write to it or to a reviewed
  # exemption (and every gate call to its own request), and two routes end to
  # end through Next's route module. auth/confirm/route.test.ts below carries
  # the login-CSRF half (a confirmation link posted from another site never
  # signs this browser in; a browser sent there by another site is told which
  # account it is signed in as). The GETs that spend something of the
  # person's: another origin's page cannot end a live session
  # (auth/session-ended) or spend the export budget (export-rate-limit, and
  # export-routes.limit-order below holds every export route to it), and a
  # confirmation link lands where its type says (confirm-landing).
  # Docket S25 adds the navigate-and-press half: every emailed link carries a
  # signed reference to the account it is for (confirm-recipient, its server
  # side confirm-link), which the page checks and names before anyone presses,
  # and the press counts only after a quiet second in front, with every
  # address the page names on screen (press-gate).
  # route.recipient-session runs the real session libraries: a press that
  # GoTrue answers for another account leaves the browser with no session.
  # route.email-change-replaced runs the real email-change link builder: a
  # link GoTrue no longer holds (corrected, completed, resent) names no
  # address.
  src/lib/auth/cross-site-request.test.ts
  src/lib/auth/api-context.cross-site.test.ts
  src/test/cookie-write-routes.guard.test.ts
  'src/app/api/v1/cycle-counts/[id]/lines/[lineId]/record/route.cross-site.test.ts'
  src/app/api/v1/me/release-state/route.cross-site.test.ts
  src/app/auth/session-ended/route.test.ts
  src/lib/export-rate-limit.test.ts
  src/lib/auth/confirm-landing.test.ts
  src/lib/auth/confirm-recipient.test.ts
  src/lib/auth/confirm-link.test.ts
  src/app/auth/confirm/press-gate.test.ts
  src/app/auth/confirm/route.recipient-session.test.ts
  src/app/auth/confirm/route.email-change-replaced.test.ts
  # A portal invitation opens the customer workspace it was sent for: the
  # press leaves a short-lived pass for the link's own account and customer
  # (HttpOnly, sent to the portal only, never in the address), the signed
  # reference and its recipient check cover a customer invitation, and the
  # portal takes the pass only for the signed-in account it names and falls
  # back to the member's own choice of workspace without one.
  src/app/auth/confirm/route.portal-pass.test.ts
  src/lib/auth/confirm-link.customer.test.ts
  src/lib/auth/confirm-recipient.customer.test.ts
  src/lib/auth/portal-invite-pass.test.ts
  src/server/services/portal-invite-choice.test.ts
  src/server/services/portal.invite-pass.test.ts
  src/lib/auth/platform-admin.test.ts
  src/lib/auth/platform-passphrase.test.ts
  src/lib/auth/api-key.test.ts
  # The platform's API key pause (migration 0486): no shipped web code writes
  # the pause columns, deletes a key, or writes a key's expiry but the release
  # of a pause made the earlier way; the three pause functions are called only
  # by the console's pause and release and by the timed-release cron, whose
  # route fails closed without CRON_SECRET and records each release. Both
  # files carry the "Security invariant" marker.
  src/test/api-key-platform-pause.guard.test.ts
  src/app/api/cron/release-api-key-pauses/route.test.ts
  # The platform columns of organizations (migration 0620): billing_notes,
  # custom_price_cents and custom_price_interval are named only by the two
  # service-role files that read and write them, and no shipped code selects
  # every column of organizations. The file carries the "Security invariant"
  # marker.
  src/lib/auth/organization-platform-columns.guard.test.ts
  # The gate canary: reads the stage word the Data API's pre-request
  # function sets on a signed-out request and reports a word below the minimum.
  # The cron secret fails closed.
  src/server/security/gate-canary.test.ts
  src/app/api/cron/gate-canary/route.test.ts
  src/lib/auth/access-predicate.test.ts
  src/lib/auth/account-status.test.ts
  src/server/services/context.mfa.test.ts
  src/app/auth/confirm/route.test.ts
  src/server/actions/auth.change-password.test.ts
  src/server/actions/auth.password-reset.test.ts
  src/server/actions/auth.account-disabled.test.ts
  src/server/actions/auth-error-classify.test.ts
  src/server/actions/mfa-recovery.test.ts
  src/server/services/platform/sessions.test.ts
  src/server/services/team.remove-member-sessions.test.ts
  # Server session reads are verified (2026-10): the AAL2 gates (dashboard
  # layout, withContext, assertCurrentAal2, recovery-code minting, the
  # platform console and its fresh step-up) and the current session id ("sign
  # out other devices", change password, the Security page) come from the
  # access token's claims once its signature checks out
  # (lib/auth/verified-claims), never from the auth cookie as stored. The
  # suites run the real server client and auth-js against generated ES256
  # keys: a forged, re-signed, unsigned or expired token is refused. The guard
  # lists every server-side getSession() and no-argument
  # getAuthenticatorAssuranceLevel() call that remains, with why it is safe.
  src/lib/auth/verified-claims.test.ts
  src/lib/auth/server-session-reads.guard.test.ts
  src/lib/auth/platform-admin.gates.test.ts
  # The claims count only for the account the request already validated (S43a
  # review round 1): a cookie whose refresh token belongs to another account's
  # session, timed to refresh between the identity read and the claims read,
  # passed the console's fresh step-up with that account's claims. The
  # withContext gate and assertCurrentAal2 cases are in
  # context.verified-aal.test.ts.
  src/lib/auth/platform-admin.refresh-swap.test.ts
  src/server/services/context.verified-aal.test.ts
  src/server/actions/sessions.test.ts
  src/server/actions/mfa-recovery.generate.test.ts
  'src/app/(dashboard)/layout.aal.test.tsx'
  # The dashboard layout's gate for an enrolled member holds the claims to the
  # member its context resolved (S43a): another account's aal2 session,
  # refreshed in from the cookie's own refresh token, sends the member to the
  # code page. The real server client, auth-js, requireOrgContext() and
  # get_request_context(), with the shared claims read in both orders.
  'src/app/(dashboard)/layout.refresh-swap.test.tsx'
  # And the factor list, the gates' other input (S43a review round s43ar): a
  # list that refreshed into an account with no authenticator read as "not
  # enrolled". It now says whose list it is (lib/auth/mfa-factors.ts), and
  # only the member's own counts: the layout sends them to the code page,
  # withContext's gate fails closed, and the ownership transfer refuses before
  # the service role moves the organization. The layout's cases are in
  # layout.refresh-swap.test.tsx above.
  src/lib/auth/mfa-factors.test.ts
  src/server/services/context.factor-swap.test.ts
  src/server/actions/team.transfer-refresh-swap.test.ts
  # Each security check in the recovery codes, account deletion and the email
  # change reads the factors and sign-in level of the account the action
  # already validated (docket S50a). A recovery code is spent, and codes are
  # minted, with that account's verified access token on a client that acts as
  # it alone (lib/supabase/access-token-client.ts); account deletion reads that
  # account's factors, level and email, and checks once more right before the
  # delete (server/services/step-up-held.ts); the email change takes the
  # factors from the getUser() answer that names the user. The real server
  # client, auth-js and requireSession() in the three action files.
  src/server/services/step-up-held.test.ts
  src/server/actions/mfa-recovery.held-reads.test.ts
  src/server/actions/profile.held-reads.test.ts
  src/server/actions/email-change.held-reads.test.ts
  # S5a: the phone's sign-in and sign-out reach the server. Each is one Audit
  # log row per session, with a hashed session reference and never the session
  # id, written only for a verified bearer token of the account itself; the
  # phone's sign-out revokes the account's other sessions and names them on
  # the sessions channel only after the revoke answered. That channel is
  # public, so no path names a live session on it: "Sign out all other devices",
  # Change password and the phone name the sessions they ended, never the one
  # that stays (the guard holds every server keepId to the literal null), and
  # "Sign out all other devices" names them only after its revoke answered
  # without error. The new-device email goes out only for a device the call
  # itself recorded (one per phone install) and its webhook event reaches
  # accepted, non-act-as memberships only. The phone's device name comes from
  # the allowlisted fields alone, never its User-Agent, and the sign-in note
  # keeps only the device family in the Audit row and the organization's
  # activity. The auth audit helpers are server code, never Server Actions.
  src/app/api/v1/auth/signed-in/route.test.ts
  src/app/api/v1/auth/signed-in/route.device-feed.test.ts
  src/app/api/v1/auth/signed-out/route.test.ts
  src/lib/auth/login-device.test.ts
  src/test/session-revoked-payload.guard.test.ts
  src/server/services/auth-audit.guard.test.ts
  # S79: the caller's address is read in one place (lib/client-ip.ts:
  # x-forwarded-for only on Vercel; clientIpForRecord stores an IP literal or
  # null), and no other source file reads, names or builds an address header
  # (the guard carries the "Security invariant" marker). New-device alerts are
  # counted per account and per organization with closed buckets, and the
  # limiter says when it could not answer (login-device.test.ts above).
  src/test/request-address-headers.guard.test.ts
  src/lib/client-ip.test.ts
  src/lib/rate-limit.failed.test.ts
  src/server/services/auth-audit.address.test.ts
  src/app/api/v1/auth/password-reset/route.address.test.ts
  # S80: an audit row's id is chosen by the writer, never by its caller, and a
  # row that was not written is sent again as an insert that skips a row
  # already there (no upsert on audit_logs may overwrite one). While the
  # limiter cannot answer, the phone's sign-in and sign-out notes are bounded
  # per instance.
  src/server/services/audit.retry.test.ts
  src/server/services/audit-writes.guard.test.ts
  src/lib/auth/session-note.test.ts

  # Only a platform admin creates a workspace (S20, owner decision b.9):
  # createOrganizationAction runs checkPlatformAdmin({ requireStepUp: true })
  # before it reads its input, the real check against every caller type (each
  # role, no membership, a portal user, a rewritten profile email, a failed
  # verified-email lookup, a stale step-up); and every insert into
  # organizations and every owner seat in apps/web/src runs after that check
  # or is a reviewed entry whose callers do. A team invite never creates the
  # account of an allowlisted address (the token is handed to the inviter, so
  # it is not proof of the mailbox), and its refusal is the existing-account
  # answer word for word. All three files carry the "Security invariant"
  # marker.
  src/server/actions/organization.create-gate.test.ts
  src/server/organization-create-sites.guard.test.ts
  src/server/actions/team.invite-signup-platform-admin.test.ts

  # Output safety and information leakage.
  src/server/services/service-error.test.ts
  src/lib/safe-return-path.test.ts
  src/lib/exports/filename.test.ts
  src/server/security/monitors.test.ts
  src/server/services/maintenance-share-links.test.ts
  'src/app/m/[token]/photo/[n]/route.test.ts'
  # MED-26 / migration 0330 — a /r or /m share token is a bearer credential, so
  # only its hash may exist at rest; the plaintext column is gone and the value
  # is shown once. The DB half is 0330 in MANIFEST 1.
  src/server/services/public-links-token-hash.test.ts
  # Signed storage URLs, tokens and keys must never reach a log line or an
  # error payload.
  src/lib/redact-urls.test.ts
  # MED-24 — attribute-context escaping in the shared email components. These
  # templates interpolate org- and user-supplied text into href/style contexts.
  src/lib/email/es/components.escaping.test.ts
  # MED-27/28 — the emitted header set: no Supabase CSP wildcard, popup-safe
  # COOP, CORP. Asserted as properties, not as the literal strings.
  src/test/security-headers.test.ts
  # D1 (Supabase stops default grants on 2026-10-30): a migration from 0402 on
  # decides, in the same file, what anon, authenticated and service_role get
  # on each public table, view and sequence it creates, a no-access object by
  # an explicit REVOKE; a schema-wide grant never counts, and a schema-wide
  # GRANT or REVOKE on public or an ALTER DEFAULT PRIVILEGES ... GRANT fails
  # the file on its own.
  src/test/migration-grants.guard.test.ts
  # 0529 (docket B126; the database half is in MANIFEST 1): the last
  # definition of org_can_enable_module in the migrations names the customer
  # portal, and every module it names, at the rank of that module's minPlan
  # in the registry the web switch reads.
  src/test/module-plan-check.guard.test.ts
  # T24: a pgTAP pin that says a database function writes nothing, or only
  # what the pin names, reads the write forms of the invariant suite
  # (_sec_inv_writer_re in security_invariants.test.sql, proved form by form
  # by INV-30b): the whole pattern or its UPDATE arm byte for byte, or the
  # five bare verbs. A pin with a narrower list of its own fails. The five
  # pins that carry the suite's forms keep, beside them, the public-qualified
  # form they held before; taking that line out fails too.
  src/test/pgtap-write-pins.guard.test.ts
  # S6-A — rental checkout, return and cancel answer an internal failure with
  # a fixed sentence, never the raw PostgREST text (the phone and the web
  # toast both show the message verbatim). The route and action pin the
  # boundary; rentals.hardening pins the service half (an unmapped function
  # error keeps its raw text only in internalDetail, S13). The overdue cron
  # emails people OUTSIDE the organization: a failed module read fails the run
  # with nothing sent, the explicit rentals row (never the comp) decides, and
  # a rental is claimed before its email so overlapping runs cannot send twice.
  # Each file carries the "Security invariant" marker, so PRE-CHECK 2 fails if
  # one is dropped from this list.
  src/app/api/v1/rentals/route.test.ts
  src/server/actions/rentals.test.ts
  src/server/services/rentals.hardening.test.ts
  src/app/api/cron/rental-overdue/route.test.ts
  # Restore points (Ungroup PR stage, SEC-T2): create, restore and the
  # SKU-change check answer an internal failure with fixed words and no
  # details, never the raw PostgREST or network text (logged on the server);
  # every other refusal keeps its words and its reason. The file carries the
  # "Security invariant" marker.
  src/server/actions/restore-points.test.ts
  # Duplicate (2026-10-24): an internal failure gets fixed words and no
  # details, never the raw exception text; every other refusal keeps its
  # details (the new-rack question rides them). The file carries the
  # "Security invariant" marker.
  src/server/actions/duplicate-item.test.ts
  # S16: no API route answers an unexpected error's own text. The caller gets
  # a fixed sentence with the route's status and code, and the error goes to
  # reportError with the route's tag (server/lib/api-error-response.ts, whose
  # suite pins that answer). The guard reads, on the TypeScript syntax tree,
  # every module under app/api, every response helper and every module a
  # route imports directly, finds an error's text however it is spelled
  # (message, stack, String(), a template, a cast, a destructured message, a
  # whole error in a JSON answer), and lists each line that keeps one with
  # why it never reaches a caller. The guard carries the "Security invariant"
  # marker.
  src/app/api/no-raw-error-text.guard.test.ts
  src/server/lib/api-error-response.test.ts
  # A route with no error shape of its own answers a ServiceError by its code
  # (server/lib/service-error-response.ts): a refusal keeps its words and is
  # not reported; an internal_error answers the fixed sentence, never the
  # database's text or its details, and is reported once with the route's tag.
  src/server/lib/service-error-response.test.ts
  # The routes that answer by it, per code, plus a warehouse refusal (403, or
  # the retryable 503 when the caller's access could not be read); and the
  # census that every other hand-written ServiceError answer under app/api is
  # listed with its reason.
  src/app/api/service-error-routes.test.ts
  src/app/api/service-error-answers.guard.test.ts
  # The server-log text for a failed PostgREST call keeps its status, code and
  # hint, never a server error's `details` (row values): reports carry it.
  src/server/services/lib/postgrest-error.test.ts
  # S31: a Server Action answers a failure it did not expect with a fixed
  # sentence, never the error's own text, and reports it with the action's
  # tag (server/lib/action-error-result.ts). The same census reads every
  # Server Action and service and their imports. The file carries the
  # "Security invariant" marker.
  src/server/lib/action-error-result.test.ts
  # S34: a member's session never leaves with an analytics request. PostHog's
  # SDK sends to /ingest on our own origin, so the browser attaches every
  # cookie of this host. app/ingest/[...path]/route.ts builds each request to
  # PostHog from a list of headers: never a cookie, Authorization only as the
  # app's own PostHog project key (Bearer <key>), no Set-Cookie back. It
  # passes on only the requests posthog-js makes with the app's init options,
  # each by the method the SDK uses (404 for any other path, 405 for another
  # method; OPTIONS, PUT, PATCH and DELETE are answered by the route, not by
  # Next), the remote config only for the app's own project key and with no
  # query (another project's config.js would run that project's code as
  # ours), a query token= or api_key= only when it is that key, PostHog's
  # content type only when it is JSON, a script or text, every answer
  # nosniff, and no body over the platform's request body limit (413); each
  # refusal is logged with its path only. The census test fails when an
  # installed posthog-js names a path or ships a bundle the list has not been
  # checked against, and checks each request by every method. The guard
  # fails if a /ingest rewrite (which forwards the browser's headers as they
  # came) or a proxy matcher for /ingest comes back; it carries the
  # "Security invariant" marker.
  src/test/ingest-proxy.guard.test.ts
  'src/app/ingest/[...path]/route.test.ts'
  'src/app/ingest/[...path]/route.census.test.ts'
  # Request lists and bodies have upper limits. Every zod list in source has a
  # .max() or .length() and every keyed object goes through boundedRecord
  # (a short allowlist names the schemas that never see a request); the guard
  # also fails when the zod patch that stops at the first over-long list is
  # not applied. The three public form posts (order requests, return requests,
  # return options) take at most 256 KB and answer 413 before parsing a larger
  # body. Each file carries the "Security invariant" marker.
  src/test/zod-array-bounds.guard.test.ts
  src/lib/http/read-json-limited.test.ts
  src/app/api/v1/public/body-limit.test.ts
  # A request holds a total number of list entries (withEntryBudget, core):
  # a schema with a list inside a list sits behind it (the guard above), and
  # the receipt route and action refuse lines times serial numbers past it
  # before the receipt schema parses anything.
  'src/app/api/v1/po/[id]/receipts/route.entry-budget.test.ts'
  src/server/actions/receiving.entry-budget.test.ts

  # Warehouse scoping (defence in depth behind the RLS policies).
  src/lib/warehouse-scope.test.ts
  src/lib/locations/scope.test.ts
  # A warehouse must belong to the active organization: assertWarehouseAccess
  # refuses, for read and write, a warehouse id that is not one of the active
  # organization's for every caller (owners, admins, managers and
  # all-warehouses members included), in the words a member outside the
  # warehouse gets; item create (route and action) and an item's warehouse
  # move write nothing on it; a parent location is read in the active
  # organization before a location is created or moved under it.
  src/lib/auth/warehouse.active-organization.test.ts
  src/app/api/v1/items/route.warehouse-organization.test.ts
  src/server/services/locations.parent-organization.test.ts

  # S39: a write named by a row id reads that row in the ACTIVE organization,
  # through the caller's own client, before its function runs; a miss answers
  # the site's not-found sentence and nothing runs (lib/in-active-org.ts). A
  # member of two organizations whose page or phone screen was left open after
  # a switch sent the other organization's id with this one's context: the
  # function changed the row there while the audit row, the webhook, the
  # outbox row and the notices were written here. Twelve sites: order cancel
  # and paper signature, cycle count release and reassign, receipt post and
  # reversal, rental checkout, kit save, assembly and hand-out, and the
  # movement note (action and phone route). The guard classifies every .rpc(
  # call under apps/web/src and removes each of the twelve reads in turn to
  # prove it is what holds. Each file carries the "Security invariant" marker.
  src/test/rpc-active-organization.guard.test.ts
  src/server/services/lib/in-active-org.test.ts
  src/server/services/order-requests.other-organization.test.ts
  src/server/services/cycle-counts.other-organization.test.ts
  src/server/services/receiving.other-organization.test.ts
  src/server/services/rentals.other-organization.test.ts
  src/server/services/bundles.other-organization.test.ts
  src/server/actions/movements.other-organization.test.ts

  # S41: the same rule for table writes. A write filtered to the active
  # organization asks its row back and answers not_found, with no audit row,
  # when none came back; a write to a child table reads its parent in the
  # active organization first; a write keyed by an id alone carries the
  # organization. The guard above reads every update, delete and upsert chain
  # under apps/web/src, holds each to both rules, and takes the row proof,
  # the read or the filter out of each changed site in turn.
  src/server/services/row-writes.other-organization.test.ts
  # The same "no row changed" rule for writes the guard above takes as proved
  # by the read that precedes them (the public request message and a
  # warehouse's public orders switch read their row first, for the audit row):
  # a write that changed no row is refused with no audit row. Also the
  # refusals of bins, member charters, unit conversions and vendor mappings.
  src/server/services/settings-writes.audit-and-refusals.test.ts

  # Book Order Totals (0379): the service gate (reports:read with the MFA
  # step-up, orders and books modules) before any read, the verified
  # organization only, fixed error words, not_found for a hidden book, order
  # links only for orders:approve or the caller's own order, covers only for
  # books the caller's RLS read returned and only from trusted URLs; the read
  # routes (gate before query, warehouse required, never the view cookie);
  # the export route (reports:export before the rate limit, one export-mode
  # statement, refused above its ceiling before any byte or audit row, audit
  # awaited, streamed, no-store); the CSV (formula guard, CR quoting,
  # sanitized one-cell metadata lines, parsed back with exceljs and
  # papaparse); the PDF image prefetch (SSRF: safeFetch with the cover
  # allowlist for any non-storage host, byte cap) and the cover trust filter.
  src/server/services/book-order-totals.test.ts
  src/app/api/v1/reports/book-order-totals/route.test.ts
  src/app/api/v1/reports/book-order-totals/export/route.test.ts
  src/lib/reports/book-order-totals/export-content.test.ts
  src/lib/reports/book-order-totals/trusted-cover-url.test.ts
  src/lib/pdf/image-prefetch.test.ts
  # The page: one awaited answer for every number, no figures on a failure,
  # the MFA state, the concrete warehouse in every derived URL, export
  # controls only for reports:export; the drill-down: order links only where
  # openable, late or mismatched answers dropped. 0382: a charter in the link
  # the caller may not use is dropped on the server (never named, never
  # zeros), and the drawer drops an answer for another charter.
  src/components/reports/book-order-totals/report-body.test.tsx
  src/components/reports/book-order-totals/orders-drawer.test.tsx
  # 0382 (plan D17): the order page's "Back to Book Order Totals" renders a
  # user-controlled ?return= only when it passes safeReturnPath AND is the
  # report's own path; every open-redirect shape falls back.
  src/components/reports/book-order-totals/return-path.test.ts

  # Every other report (2026-09-28, 0380): ReportsService reads with the
  # CALLER'S client (never the service role) and checks reports:read (MFA
  # step-up first) and the report's modules before its first read; an
  # aggregate's own gate maps to its real error; the cost-history report
  # answers only for an item the caller can read. Each report page checks
  # for itself (not only the layout): no reports:read redirects before any
  # read, a module that is off shows its card, the MFA step-up is a state;
  # the hub lists a card only where its modules are on. The lot reports'
  # data path (traceLot, agingReport) needs reports:read too. The CSV, PDF,
  # snapshot PDF and XLSX exports check reports:export (MFA first), the
  # report gate and the request BEFORE the shared export limit, and answer
  # each ServiceError with its real status (401/403/404/400), never 500.
  src/server/services/reports.scope-gate.test.ts
  src/server/services/lots.report-gate.test.ts
  # The lot reports list only lots of items the reader can read: lots,
  # receipts and lot picks are member-wide, so both report reads inner-join
  # the item (row level security decides) and drop a null item; picking's
  # FEFO suggestions are unchanged.
  src/server/services/lots.report-scope.test.ts
  'src/app/(dashboard)/dashboard/reports/report-pages.gate.test.tsx'
  'src/app/(dashboard)/dashboard/reports/page.test.tsx'
  'src/app/api/reports/[slug]/csv/route.test.ts'
  'src/app/api/reports/[slug]/pdf/route.test.ts'
  src/app/api/reports/inventory-snapshot/pdf/route.test.tsx
  src/app/api/reports/item-cost-history/xlsx/route.test.ts
  # The weekly digest (2026-10-05): the cron reads each org with the service
  # role, so it builds every recipient's email with that recipient's reader,
  # a restatement of inventory_items_select (warehouse, charter, category),
  # purchase_orders_select (purchase_orders:read, destination warehouse),
  # warehouses_select, and (S48) cycle_counts_select and
  # cycle_count_lines_select; the role and the all-warehouses flag are read at
  # send time, an item with no
  # warehouse goes to nobody, and a failed read of what decides a view sends
  # the org nothing. The route test: a disabled account and a platform
  # admin's "act as" grant are not recipients, and the CRON_SECRET gate.
  src/app/api/cron/weekly-digest/route.scope.test.ts
  src/app/api/cron/weekly-digest/route.test.ts
  # The whole-count gate (S48): a no-warehouse count's line warehouses are
  # read with the service role, since row level security shows a member only
  # their own warehouses' lines; a failed read never passes.
  src/server/services/cycle-counts.session-access.test.ts
  # The embeddings sweep (2026-10-13): the hourly cron embeds items left
  # without a search embedding, on the service role, so the organization
  # filters are its only tenant boundary. It works only for organizations
  # whose own organization_modules row switches AI on (a comp does not
  # count, as for every cron); any other organization's items are never
  # read, sent to Gemini or written. Every item read and every write
  # names one organization (each write also the item), only the embedding
  # column is written, no log line, alert or summary names an item (by its
  # text or its id; a failed item is counted, not logged), the run's summary
  # line is counts and the first failure's message, an organization is
  # named (by id) only in the error report of its own failed read, as
  # every cron reports one, and the CRON_SECRET gate fails closed when the
  # secret is unset. Both files carry the "Security invariant" marker.
  src/app/api/cron/embeddings-sweep/route.test.ts
  src/lib/ai/embeddings-sweep.test.ts
  # Unlinked escalation requests (B29, F1-5 follow-up): the daily check reads
  # each organization's maintenance requests and exception links on its own,
  # under its own cap, with the service role, and only reads, so one
  # organization's requests cannot hide another's; the run's one alert names
  # each request by id, handle and EX reference and its organization by id in
  # the text the alerts channel receives, never its subject, description or
  # requester; an organization that reached its cap, or was not reached, is
  # named in one error alert; a failed read in any organization alerts
  # nothing about requests (a failed link read would make every request look
  # unlinked); the CRON_SECRET gate fails closed when the secret is unset.
  src/app/api/cron/maintenance-orphan-escalations/route.test.ts

  # Order secrets (0389, and since 0392 no legacy branch). Who may complete a
  # hand-over through the sign route: a raw token whose sha256 is the order's
  # column (a printed QR, the panel's link; 0392 hashed every older raw
  # column, so an old QR is one too), with no session; a value equal to the
  # column is always a digest, never a session-free link; the DIGEST every
  # member reads only for a
  # signed-in member of the order's organization with effective
  # orders:approve or the assigned driver (installed phones' request shape).
  # Every other refusal is one byte-identical 404, an entitled member whose
  # MFA is unsatisfied gets 403, the member path is limited to 60 an hour per
  # member and never counts against a per-token bucket, and a link counts
  # against its own (keyed by the token's hash), so no member can use up
  # another's; every digital hand-over is audited without the token. The sign
  # page verifies its session locally without refreshing it. The warehouse
  # slip is for the same people, its QR is never the digest, and it and the
  # order page's raw link are held back while an MFA step-up is owed. The
  # signature image route is listed above. GET /api/v1/orders/[id] returns an
  # allow-listed order (no token, signature or internal note). The image
  # route reads the side table first; return and track tokens are read from
  # the side table only (0392: an order column value opens no tracker, no
  # return portal and no email link) and written only there; the scan lookup
  # hashes before it matches.
  src/server/lib/order-secrets.test.ts
  src/server/lib/sign-page-session.test.ts
  src/app/api/orders/sign/route.member.test.ts
  'src/app/orders/sign/[token]/page.test.tsx'
  'src/app/api/orders/[id]/packing-slip-warehouse.pdf/route.test.ts'
  'src/app/api/v1/orders/[id]/route.test.ts'
  src/app/api/v1/orders/signature-lookup/route.test.ts
  'src/app/api/v1/public/order-requests/[id]/route.test.ts'
  src/server/services/order-requests.packing-slips.test.ts
  src/server/services/returns.requester.test.ts
  src/lib/email/order-requests.test.ts

  # Every export route (2026-09-29): the caller's session, permission and
  # request are checked BEFORE the shared export budget, so a refused caller
  # never spends it, never writes a security.export_rate_limited audit row and
  # never trips the abuse alert; the order slips answer a ServiceError with
  # its real status. Self-policing: a route that calls the limiter must be
  # listed there, and the limiter-first idiom fails it.
  src/app/api/export-routes.limit-order.test.ts

  # Account deletion (0388): the web action, the phone route and the
  # platform console ask account_deletion_check before they change anything
  # (blocked, lock or deadlock, check failure and an unknown answer all change
  # nothing and fail closed), write no profile tombstone, write the
  # user.deactivated row only after the delete succeeded (user_id null), are
  # rate limited before the check, and report a failed delete honestly (the
  # phone used to answer 200). Only an integrity refusal (class 23) is
  # "linked to records"; any other error the dry run caught is a reported
  # check failure. A deleteUser error is settled against GoTrue, so an
  # account that is gone is never reported as kept. The platform cleanup
  # counts kept and failed accounts apart instead of claiming them deleted.
  # Every member (0393): the only owner of an organization that has other
  # members is refused before anything changes (the trigger's own predicate:
  # impersonation seats and pending members do not count; a failed read fails
  # closed), and the check's P0001 organization_last_owner is read before the
  # class-23 rule; a platform admin's verified email on the allowlist is
  # refused (O-A3-7); avatar files go only after the delete; the deletion's
  # audit row is stamped "Deleted user". A requester who deleted their account
  # is never emailed again (status emails, the signature receipt and notices,
  # the return prompt), not even at the address the order kept.
  src/server/lib/account-deletion.test.ts
  src/app/api/v1/account/delete/route.test.ts
  src/server/services/order-requests.deleted-requester-email.test.ts

  # How a deletion is confirmed, on the web and the phone: an account with an
  # authenticator needs aal2; one with none its password (checked on a
  # separate client) or a six-digit code emailed to its current address, ten
  # minutes, for that account and address only; each with its own per-account
  # limit, never reported. The last check before the delete reads the factors
  # again. Without either, the phone route answers by the policy as before.
  src/lib/auth/account-delete-code.test.ts
  src/server/lib/account-deletion-credential.test.ts
  # The web's delete-account words and its authenticator policy rule are
  # core's own values, and core's reading of the two delete routes' answers
  # (for the phone) has a row for every answer they give.
  src/app/api/v1/account/delete/answers.core.test.ts

  # One create path, no duplicate order (0391, phone ordering PO-2). The
  # service gates (Orders module, the MFA step-up, orders:request) come before
  # anything is read; the body's placer goes to place_order_request unchanged
  # (never the session's, so the database's placer check means something);
  # every raise and recorded refusal maps to its code and details, a recorded
  # one final (settled); a replay runs no audit, email or webhook. The routes
  # answer no-store with the organization echoed, the settle routes need only
  # membership, and every new order goes through the one service method (no
  # product code calls create_order_request). The New order page keeps the
  # pending send under the signed-in account only: a shared browser's next
  # person never sees, reads or sends it (judge X-1), and the cart draft is
  # per account too (a legacy draft is adopted without its on-behalf name and
  # email). Review round 1: every call names the page's organization and the
  # settle calls the account that sent the key, refused before any key work
  # when they differ; an answer for another organization never settles a key;
  # the pending slot is compare-and-set across tabs.
  src/server/services/order-requests.create.test.ts
  src/server/actions/order-requests.place-action.test.ts
  src/app/api/v1/orders/route.test.ts
  'src/app/api/v1/orders/submissions/[key]/route.test.ts'
  src/server/services/create-order-request-callers.guard.test.ts
  src/components/orders/storefront/order-submission.test.ts
  src/components/orders/storefront/order-submission.hook.test.tsx
  src/components/orders/storefront/orders-storefront.submit-once.test.tsx
  src/components/orders/v2/cart-context.drafts.test.tsx
  src/server/actions/platform-admin.remove-org.test.ts
  # Portal Place order, placed once per key: the service reads the key before
  # the catalog checks (a resend after a change still answers the first
  # order), takes the organization, customer and requester from the portal
  # context only, and its conflict answer names no order; a write whose answer
  # was lost is answered as unknown (never "nothing placed"), class by class;
  # the portal shop sends one key per cart, the same key on every retry of
  # that cart, and holds the cart as sent until a definite answer
  # (portal-shop.test.tsx, listed below).
  src/server/services/portal.submission-key.test.ts
  # Approval follows the permission (0390): the app asks the effective
  # orders:approve where the database does. Delivery assignment and the
  # in-transit mark write through their SECURITY DEFINER functions (no
  # user-client UPDATE of the order left), with every refusal mapped by hint;
  # assignment asks orders:approve as well as orders:assign_delivery; a staff
  # driver without orders:approve is refused in true words (owner decision
  # O3, default); the requester self-cancel window follows the permission,
  # not the role; on-behalf ordering is refused for a revoked manager and
  # allowed for granted staff, and the New order page computes that on the
  # server. The order panel offers Reassign picker, Reopen picking and Mark
  # in transit by the permission (the picker override stays manager rank),
  # and Assign delivery only with orders:assign_delivery as well.
  src/server/services/order-requests.approve-permission.test.ts
  src/server/actions/order-requests.on-behalf.test.ts
  src/components/orders/storefront/storefront-on-behalf.guard.test.ts
  src/components/orders/manager-actions-panel.test.tsx
  src/components/orders/manager-actions-panel.assign-delivery.guard.test.ts
  # The phone storefront's reads (phone ordering PO-3, INV-E4). Bearer-safe:
  # every per-caller read is ctx.supabase, driven as a viewer with category
  # grants and a charter-scoped assignment while the cookie client and the
  # request-cached module read throw, and no route, service or loader of the
  # slice names a cookie-session helper. The warehouse perimeter (the caller's
  # own warehouses) comes before any shared admin-client read, so a foreign, a
  # hidden or an archived warehouse is refused and never reaches the sites
  # loader; the gates (Orders module, MFA step-up, orders:request) come before
  # any read; the item is built without its price; recent requesters are read
  # only for an orders:approve holder; the photo map is filtered to the
  # caller's own catalog and signed in calls of at most 1,000 paths, never
  # cached photo-less; the kill switch covers these reads only, never placing
  # or settling an order; the loaders' caller parameters use the caller's
  # client and modules and the cookie path's key is unchanged.
  src/app/api/v1/orders/storefront/bearer-safe.guard.test.ts
  src/app/api/v1/orders/storefront/route.test.ts
  src/app/api/v1/orders/storefront/kill-switch.test.ts
  src/app/api/v1/orders/catalog/route.test.ts
  src/app/api/v1/orders/catalog/photos/route.test.ts
  src/server/services/order-storefront.test.ts
  src/server/loaders/orders-phone-catalog.test.ts
  src/server/loaders/orders-new-catalog.test.ts
  # The realtime watcher's Server Action expires the Items/Books list caches
  # of the SESSION's organization only (never one the client names), and only
  # for a caller whose pages read them (manager and above with items:read).
  src/server/actions/revalidate-inventory-view.test.ts
  src/server/loaders/orders-kits.test.ts
  src/server/loaders/orders-frequently-ordered.test.ts

  # Returns RX-1 (0394): RMAService calls only the gated functions, checks
  # the module, the MFA floor and returns:manage before any write, maps every
  # refusal by hint (never raw database text), and writes audit, outbox and
  # webhooks only on a real change. The v1 routes answer cookie and Bearer
  # callers for their own organization, never cached; a foreign RMA is a 404
  # like a missing one, for a write too (the service reads the RMA or order
  # in the active organization before any function runs, so a member of two
  # organizations never acts on the other one's RMA and logs it here); the
  # legacy create body mints a key, and the web create dialog mints one per
  # open and the requester token form one per page load (an edited resend
  # after a lost answer is a conflict, never a second RMA). The public submit
  # keeps its honeypot and unit cap, keys its bucket by the token's hash and
  # gives one generic answer for every failure; the requester and portal
  # paths copy identity from the order and go through the service-role
  # function only. The workbench reads a return's legs and picks from the
  # ledger only, so a member's direct movement insert never reads as one
  # (review). The migration guard pins the grants and the guard triggers the
  # app relies on.
  src/server/services/returns.test.ts
  src/server/services/returns.portal.test.ts
  src/server/services/returns-migration.guard.test.ts
  # Returns RX-4: 0397 restates two 0396 bodies by adding lines only and
  # touches no policy; 0398 only revokes the old tabs' INSERT and UPDATE.
  src/server/services/returns-rx4-migrations.guard.test.ts
  # Returns RX-4 (0398, the contract): no product code writes returns or
  # return_lines through a client, or calls the frozen disposition wrapper.
  src/server/services/returns-raw-writes.guard.test.ts
  src/server/services/returns-workbench.test.ts
  src/app/api/v1/returns/routes.test.ts
  'src/app/api/v1/orders/[id]/returns/route.test.ts'
  src/app/api/v1/public/returns/route.test.ts
  src/components/returns/create-return-dialog.test.tsx
  'src/app/returns/request/[token]/requester-return-form.test.tsx'
  # 0395: each database refusal (the cancel window, a missing stock or kit
  # permission, an item that holds stock) reaches the user as its own
  # sentence, mapped before the older 'forbidden' arms; the notes editor asks
  # write access to the order's warehouse, as the update policy now does.
  src/server/services/lib/db-guard-refusal.test.ts
  src/server/services/db-guard-refusal.wiring.test.ts
  src/server/services/order-requests.db-guard.test.ts
  src/server/services/inventory.db-guard.test.ts
  # 0415: the kit refusals (no required component, another organization's
  # item or event, a missing bundles:distribute, a component that is the kit's
  # own item, a kit item that is not the kit's own) reach the Bundles page, the
  # phone and the Schedule's completion as sentences; a component set with no
  # required component is refused when it is saved, before anything is
  # written; the Schedule hands out only the kit the event was saved with.
  src/server/services/bundles.rpc-refusals.test.ts
  src/server/services/bundles.save.test.ts
  src/server/services/schedule.batching.test.ts
  src/server/actions/bundles.test.ts
  # 0395 review: an approver's cancel asks write access to the order's
  # warehouse, as every other approver action does, and every refusal outside
  # the caller's warehouses (and a failed read of their own access) reads one
  # sentence, never a warehouse id.
  src/server/services/order-requests.warehouse-words.test.ts
  # Returns RX-2 (0396): the exchange functions one call each, audit, events
  # and messages only on a real change, every exchange hint mapped, the kill
  # switch refusing a new exchange before any call (RX-3: on every requester
  # path too, which otherwise pass the exchange to the database); the
  # order paths map the gate, the cancel guard and the fixed lines by hint
  # and refuse a replacement's line edits before any write; the prepare chain
  # skips what is done, stops at the first refusal and never signs; a
  # replacement never gets the ordinary order emails, and its links never
  # carry a token it does not have; the exchange routes answer cookie and
  # Bearer callers, never cached.
  src/server/services/returns-exchange.test.ts
  src/server/services/order-requests.replacement.test.ts
  src/server/services/order-replacement.test.ts
  src/server/email/replacement-update.test.ts
  src/lib/email/order-requests.replacement.test.ts
  src/app/api/v1/returns/exchange-routes.test.ts
  src/components/returns/return-workbench.exchange.test.tsx
  # Returns RX-3 (no migration): the requester's own exchange. The token
  # page's sizes are POST only (the token never in a URL), never cached, one
  # 404 for every closed door, rate-limited per IP and per sha256(token),
  # reading nothing but the token; the submit and the member routes strip
  # every forged field (and refuse one inside the exchange), refuse a zero,
  # fractional or over-returned quantity, answer an unknown item and another
  # group's item with the same words; a member reaches only their own order
  # (a disabled account 401); the kill switch alone holds a requester
  # exchange back; every payload carries core's requester keys only (no SKU,
  # free count, rack, disposition, note, reason or person) and photos are
  # signed for the order's own items and sizes only; no requester path reads
  # the decision log, the restock options or the order row's token column.
  src/server/services/returns-requester.test.ts
  src/server/services/returns-requester.guard.test.ts
  src/app/api/v1/public/returns/options/route.test.ts
  # "Email me a new link" (0552, docket S24): the public request, its service
  # (one answer for every code, the order's own address only, three
  # fail-closed limits keyed by hashes), the two lookups, the email, the page's
  # button and its form.
  src/app/api/v1/public/returns/new-link/route.test.ts
  src/server/services/return-link-renewal.test.ts
  src/server/lib/order-secrets.new-link.test.ts
  src/lib/email/es/families/fulfillment.return-link.test.ts
  'src/app/returns/request/[token]/new-link-form.test.tsx'
  'src/app/returns/request/[token]/page.new-link.test.tsx'
  'src/app/api/v1/orders/[id]/return-request/route.test.ts'
  src/server/actions/portal.test.ts
  # RX-3 fix round 1 (completeness critic L3): the redaction the requester
  # sees (tracking in their words, never a staff field), the portal's sheet
  # and the token page, the public submit's no-store and stripping (its suite,
  # src/app/api/v1/public/returns/route.test.ts, is listed once, under RX-1
  # above), and the web order page showing a requester each own request
  # once, never the staff card beside it.
  src/components/returns/requester-tracking.test.tsx
  src/components/portal/portal-shop.test.tsx
  'src/app/returns/request/[token]/page.test.tsx'
  'src/app/(dashboard)/dashboard/orders/[id]/page.returns.test.tsx'

  # The catalog photo maps: /api/v1/public/catalog-thumbnails is rate limited
  # per IP before the link token is looked up, closed on a limiter outage,
  # with a 429 the CDN never caches; /api/orders/catalog-thumbnails per user
  # before any read, and it answers only the New rental page's rentalsOnly=1
  # (the two old shapes that signed every orderable item are refused). The
  # same two suites pin ordering visibility (0413, step 2b, below): the
  # legacy public token answers an empty map, a link signs only its eligible
  # items, and the refused picker set signs no hidden item.
  src/app/api/v1/public/catalog-thumbnails/route.test.ts
  src/app/api/orders/catalog-thumbnails/route.test.ts

  # The Security Scan's dependency audit (scripts/dependency-audit): a
  # critical advisory in a production dependency fails the job unless the
  # allow-list dismisses it by advisory id and package until its review date,
  # and only as it was reviewed (at or below the severity the entry records,
  # and for an untilPatched entry only while no patched version is listed);
  # unreadable audit output or a malformed allow-list entry fails it closed;
  # registry text cannot form a runner command; the job holds no secret, no
  # expression and no install. The file carries the "Security invariant"
  # marker.
  src/test/dependency-audit.guard.test.ts
  # A workflow that calls a server with a secret never prints the answer
  # (S16 review): the Actions logs of this public repository are public, and
  # the deploy hook printed the prewarm route's answer (every warmed
  # organization's ids, counts and any failed read's text). It reads every
  # run: block and local action, and the scripts, package scripts and pnpm or
  # turbo fan-outs they run, one command at a time. It counts a secret in a
  # header, -u, data, a URL, an expression (secrets, env., inputs., steps.
  # outputs) or a variable mapped, assigned or named like one. Such a curl
  # must send every answer to /dev/null (one -o per URL, --globoff for a URL
  # it cannot see whole), print no headers, trace or URL, and use only
  # options curl's manual lists. What it cannot read (node, python, make,
  # xargs, an action passed a secret) fails until it is read by hand. The
  # file carries the "Security invariant" marker.
  src/test/workflow-secret-curl.guard.test.ts

  # The export budget's trip row (security.export_rate_limited, which the
  # hourly audit-anomaly cron counts to spot sustained export abuse) is
  # written through insertAuditRowReported: kept alive past the 429 and
  # reported when lost. A service client that cannot be made never turns the
  # 429 into a 500. Its suite, src/lib/export-rate-limit.test.ts, is listed
  # once, with the cross-site cookie checks (docket S14) above.

  # Server code leaves nothing running with `void` that the response can cut
  # off: the error reporter (security alerts), dispatchEvent (the security
  # feed to Slack, Teams and webhooks), the audit writers and the realtime
  # broadcasts keep their own work alive, and every other `void` call is
  # reviewed. Every module that can run on the server is scanned, Server
  # Component pages and modules without the 'server-only' marker included;
  # the few browser-only modules skipped are checked to be imported only from
  # client code. Client code reports through the isomorphic core reporter,
  # never the server one, which is server-only and would fail the build.
  src/server/fire-and-forget.guard.test.ts

  # The per-person session and permission channels are private: only their
  # owner receives and only the server sends (service role key, one module).
  # The listeners join them after the person's token is on the socket and
  # never a channel anyone can join; a join that fails is said once.
  src/lib/realtime/broadcast.test.ts
  src/lib/realtime/broadcast.guard.test.ts
  src/lib/realtime/broadcast.private-channels.guard.test.ts
  src/components/realtime/session-revocation-listener.test.tsx
  src/components/realtime/permissions-realtime.listener.test.tsx

  # One-click unsubscribe in member emails (B15): a link names one member, one
  # organization and one email kind under an HMAC keyed on UNSUBSCRIBE_SECRET,
  # domain-separated from the address links; a changed part, an unknown kind,
  # a malformed link and an unset signing value are all refused. GET changes
  # nothing and touches no database. POST is rate limited per link (its hash)
  # and per address after the signature check, failing closed; it is honoured
  # only for an accepted, non-act-as member of the organization the link names,
  # and every refusal (a removed member included) is the same page. It turns
  # off exactly the switch the signed-in Notifications page shows, for that
  # member only, through the page's own write.
  src/lib/email/member-unsubscribe.test.ts
  src/server/services/member-email-unsubscribe.test.ts
  src/app/unsubscribe/route.members.test.ts
  src/app/unsubscribe/route.settings-parity.test.tsx

  # Ordering visibility (0413, step 2b). Manage order items checks the Orders
  # module, the rollout switch (ORDER_ITEMS_MANAGE_ORGS), the MFA floor and the
  # platform-managed orders:manage_catalog_visibility before any read or write;
  # its list and family reads use the caller's own client (RLS is the scope);
  # Show or Hide goes through set_order_catalog_visibility only, refusals are
  # mapped by hint and never carry database text, foreign ids are echoed only
  # when the caller sent them, and the catalog tags are expired with
  # { expire: 0 } (never 'max' or the global tag). No requester surface offers
  # a hidden item: the storefront loader filters and overlays recent hides, the
  # public link page overlays every render, the legacy public thumbnails answer
  # an empty map, and the picker thumbnails' set is refused outright (both
  # thumbnail suites are listed once, with the catalog photo maps' rate limits
  # above); Add items is one atomic database call, and
  # a raise, the portal and the public form refuse a hidden item; PO-import
  # charter siblings and restore points keep a hidden choice.
  src/server/services/order-catalog-visibility.test.ts
  src/server/actions/order-catalog-visibility.test.ts
  src/app/api/v1/orders/catalog-visibility/route.test.ts
  src/server/services/order-requests.add-lines.test.ts
  src/server/services/order-requests.edit-lines.test.ts
  src/server/services/portal.pricing-mode.test.ts
  src/app/api/v1/public/order-requests/route.order-visibility.test.ts
  src/server/services/public-catalog.order-visibility.test.ts
  src/server/services/po-imports.charter-decoupling.test.ts
  src/server/services/po-imports-lines.charter-sibling.test.ts
  src/server/services/restore-points.test.ts
  src/server/services/inventory.order-catalog-visible.test.ts

  # Ordering visibility (0413, step 2a): orders:manage_catalog_visibility is
  # platform-managed. Only setOrderItemsAccessAction (fresh step-up) reaches
  # PermissionExceptionsService.set (GoTrue-verified allowlisted actor), the one
  # caller of platform_set_permission_exception; every other override writer
  # refuses the key first (the guard pins the single caller and the writers).
  # The web resolvers honour an explicit deny for the owner too, and fail
  # closed for the key when the permission read fails.
  src/server/services/platform/permission-exceptions.guard.test.ts
  src/server/services/platform/permission-exceptions.test.ts
  src/server/actions/platform/permission-exceptions.test.ts
  src/lib/auth/effective-permissions.test.ts

  # Notice audience (0422, docket S36a; the database half is in MANIFEST 1):
  # every notice and push the app writes (createNotification), and every
  # email to a member's own address, goes only to a current member of the
  # record's organization: an accepted membership that is not an Act-as seat,
  # on an account that is not disabled. A membership or profile read that
  # fails, or answers no list, writes nothing and sends nothing, and is
  # reported. An address the order recorded for an outside person is emailed
  # whoever placed the order.
  src/server/lib/current-member.test.ts
  src/server/services/notifications.requester-paths.test.ts
  src/server/services/order-requests.member-email.test.ts
  src/server/email/maintenance-resolved.member.test.ts

  # Maintenance photo share links follow the organization's
  # includeShareLinksInEmail setting. A setting never written means on; a
  # settings read that returns an error means off (no link is created, shown
  # or emailed) and is reported.
  src/server/services/maintenance-share-links.setting.test.ts
  src/server/services/maintenance-requests.link-setting.test.ts
  src/server/email/maintenance-resolved.setting.test.ts

  # Connector export events (outbox_events) are recorded only by
  # server/lib/outbox-events.ts, through the service client, after the action
  # that causes them: a member action in the organization of its checked
  # context, once that context holds the action's permission; a requester's
  # return or a public request in the organization the server resolved. The
  # guard pins the one publish_outbox call to createAdminClient(), every site
  # to its topic and its permission check, and refuses the function's name
  # anywhere else on the web, the phone and core.
  src/test/outbox-publish-sites.guard.test.ts
  src/server/lib/outbox-events.test.ts
  # The run that records the export events an action could not record when
  # it happened (docket B85, migration 0528): the payload is rebuilt from the
  # stored record in the note's organization, the database function decides
  # (once, 24 hours, the record's state), and a database without the table
  # or the function is today's behaviour.
  src/server/services/missed-export-events.test.ts
  # Which cycle counts a member reads: one rule (lib/auth/count-read-scope.ts)
  # for the count list, the count page and count sheet, a count's linked
  # exceptions, and the open counts the phone's sync sends. Managers and
  # above, and members with every warehouse, read every count; anyone else
  # reads the counts of the warehouses they can read, and a count with no
  # warehouse only when it is assigned to them; a member with no readable
  # warehouse reads none.
  src/lib/auth/count-read-scope.test.ts
  src/server/services/cycle-counts.read-scope.test.ts
  src/server/services/cycle-counts.list.test.ts
  src/app/api/v1/mobile/snapshot/route.count-scope.test.ts
  'src/app/api/v1/cycle-counts/[id]/exceptions/route.count-read-scope.test.ts'
  # The email change an account holds: Settings shows it whenever the account
  # has a pending address (a change with no request time shows as expired,
  # with Resend and Cancel), and links are minted only once the auth server
  # has recorded the request's time.
  src/server/services/email-change.test.ts
  src/components/settings/email-settings-card.test.tsx
  # The app's own record of the email changes it starts (docket S121, 0511):
  # only a change the record names is re-sent (Resend refuses any other with
  # 409 and sends nothing), status says startedHere, one audit row per change
  # it did not start, and a session that has not stepped up is asked to before
  # anything is read or written. The guard checks on the syntax tree that every
  # function minting email-change links writes the record first and (except the
  # request) checks it.
  src/server/services/email-change.own-record.test.ts
  src/app/api/v1/account/email/own-record.routes.test.ts
  src/test/email-change-own-record.guard.test.ts

  # Member role and category access over /api/v1 (routes the phone can
  # call). PATCH /api/v1/members/[id]/role changes a role through
  # TeamService.updateMemberRole and nothing else, and
  # POST /api/v1/members/[id]/category-access grants or revokes ONE category
  # through UserCategoriesService.setMemberCategoryGrant and nothing else:
  # each builds its context with withApiContext, through the API context gate,
  # so the service's permission check, the organization's authenticator rule,
  # its audit row and its security event are the web's own; a context that
  # could not be read answers the gate's 503 before any work; a refusal keeps
  # its code, words and reason; a database failure answers a fixed sentence.
  # The role body is one of admin, manager, staff and viewer. The category
  # body is exactly one category and one flag (a list is refused), the member and the
  # category are read in the caller's organization, and the write is the one
  # row, never the member's set. A save of the role a member already has, or
  # of the authenticator policy an organization already has, changes nothing:
  # no update, no audit row, no security event. The two route suites and the
  # single-grant suite carry the "Security invariant" marker. An account with
  # an authenticator, on a session signed in with the password alone, reaches
  # neither service: the real gate and withApiContext refuse it before any
  # read and both routes answer their 401, and each route's Answers list says
  # so instead of promising that session a 403 aal2_required.
  'src/app/api/v1/members/[id]/role/route.test.ts'
  'src/app/api/v1/members/[id]/category-access/route.test.ts'
  src/app/api/v1/members/step-up-answer.test.ts
  src/server/services/user-categories.single-grant.test.ts
  src/server/services/team.update-member-role.test.ts
  src/server/actions/mfa.policy-unchanged.test.ts

  # The routes the phone's outbox sends queued changes to (record and clear a
  # count, receive a PO line, distribute a kit, append size-count events): a
  # refusal carries only a string `details.reason` from the ServiceError
  # (server/lib/refusal-reason.ts), so the authenticator answers
  # ('mfa_required', 'aal2_required') are told apart from a missing
  # permission; no other field of `details` is forwarded; an internal error
  # keeps its fixed sentence with no details and none of the raw text. Both
  # files carry the "Security invariant" marker. The reason is forwarded only
  # when it is a fixed lower-case word of at most 64 characters. The size-count
  # suite pins that the other size-count handlers answer the code and message
  # alone, with no details.
  src/app/api/v1/outbox-refusal-details.routes.test.ts
  src/server/lib/refusal-reason.test.ts
  src/app/api/v1/size-counts/route.test.ts

  # Schedule events, serial numbers and customer status over /api/v1 (cookie
  # or Bearer). POST /api/v1/schedule, POST
  # /api/v1/items/[id]/serials, PATCH and DELETE /api/v1/serials/[id] and
  # PATCH /api/v1/customers/[id]/status each build their context with
  # withApiContext, through the API context gate, and call the service the
  # website calls (ScheduleService.create, SerialsService.add, updateSerial and
  # remove, CustomersService.setStatus), so the module, the permission, the
  # organization's authenticator rule and the reads in the caller's
  # organization are the website's own, and the service writes the one audit
  # row with the caller's organization and account. A refused request writes
  # nothing and no audit row. The parity suite runs the real audit writer: a
  # route's row and the website action's row for the same change are the same
  # but for the user agent, and a row the database refuses never undoes or
  # refuses the change. A warehouse check on a new event that could not read
  # the caller's own access keeps that apart from a real refusal: the web
  # action answers the shared "could not check" sentence and the route the
  # retryable 503, where a warehouse outside the scope is forbidden. A change
  # to an event checks every warehouse it depends on before anything is
  # written, the kit's warehouse too when the change completes the event, with
  # the same two answers and sentences that name no warehouse id; an update
  # the row policy refuses is a plain forbidden. All seven files carry the
  # "Security invariant" marker.
  src/app/api/v1/schedule/route.test.ts
  'src/app/api/v1/items/[id]/serials/route.test.ts'
  'src/app/api/v1/serials/[id]/route.test.ts'
  'src/app/api/v1/customers/[id]/status/route.test.ts'
  src/app/api/v1/change-routes.audit-rows.test.ts
  src/server/services/schedule.create-warehouse-check.test.ts
  src/server/services/schedule.complete-warehouse-check.test.ts

  # Load tests reach this machine only. Every k6 scenario imports the shared
  # guard (load-tests/k6/lib/safety.js) and calls it before any request, every
  # request passes assertRequestUrl, no scenario follows a redirect, no file of
  # the suite holds an address that is not 127.0.0.1 or [::1], and the guard
  # refuses the parser tricks that make a remote address look local. The Node
  # tools fetch only with redirects refused and refuse to run behind Node's
  # environment proxy, the app env they write sets every outside-service key
  # the app reads to empty, and the app server the runner starts carries an
  # outbound guard that refuses any connection off this machine.
  src/test/load-tests-safety.guard.test.ts
  # A kit is handed out only by a member whose role the database accepts for
  # it (core roleCanHandOutKits: manager or above, the floor distribute_bundle
  # applies). The Bundles service, its website action and the hand-out route
  # refuse anyone below it with one sentence before anything is read or
  # written (the route: 403), and the rule is the one the bundle page offers
  # Distribute by. Completing a schedule event whose kit is still to be handed
  # out is refused for such a member before anything is saved, by role only
  # (a manager whose bundles:distribute is revoked completes and the kit is
  # handed out); the sentence after a hand-out that failed names no path or id.
  src/server/services/bundles.hand-out-role.test.ts
  src/server/services/schedule.complete-kit-role.test.ts
  # A receipt is posted or reversed only by a member the database accepts for
  # it (core canPostReceipt: manager or above with stock:adjust).
  # ReceivingService and the receive-line route refuse anyone else before
  # anything is read, the role refusal with one sentence and no details, the
  # same for a real and a made-up receipt; the rule is checked against every
  # row of the pgTAP case table in receipt_post_rule.test.sql.
  src/server/services/receiving.receipt-rule.test.ts
  src/server/services/lib/receipt-post-rule.parity.test.ts
  # A receipt's audit row, export event and webhook / Slack / Teams message
  # are written once per receipt: the call that records the export event
  # (its key is unique) writes the rest; a retry with the same key writes
  # nothing again, and the same key with other lines is the conflict.
  src/server/services/receiving.replay-writes-once.test.ts
  # Security events: the recorder and its helpers are server-only and are
  # never exported from a server action file; an event's organization is
  # passed to the recorder only from inside server/security; every limiter
  # key that is recorded is on a reviewed list. The recorder never throws,
  # never waits on the database, sends no address, keeps one buffer per
  # server instance however many copies of the module a build makes, gives
  # each organization its own slice of it, and makes one call at a time.
  src/server/security/events.guard.test.ts
  src/server/security/limiter-events.guard.test.ts
  src/server/security/events.test.ts
  src/server/security/events.one-buffer.test.ts
  # A passkey's bridge factor (a TOTP factor whose secret only the server
  # holds): the record is read only when a factor carries the reserved name.
  # The Security page's list leaves out the recorded bridge, and the set-up,
  # the removal and the set-up clean-up refuse it. Where a code is typed (the
  # code check, the step-up list, the reset's pick, the code page) no factor
  # that carries the reserved name is ever offered or checked, whatever the
  # record read answered: one that no record names is refused as a second
  # step that cannot be used here, and while the record cannot be read or
  # the table is missing every one is refused (fail closed): the code check,
  # the step-up list and the code page with try-again words, the code page
  # keeping its recovery code and sign-out, and the reset with no code box,
  # saying to try again and that the password was not changed. A reserved-name
  # factor that is not recorded is listed in Settings like an app and
  # reported (limited per account); the records missing with a reserved-name
  # factor listed is reported (limited); an unreadable record hides nothing
  # from the Settings list, and the removal, the set-up confirmation and the
  # set-up clean-up then leave every reserved-name factor alone (the table
  # missing holds nothing back there). The removal looks
  # at the names the context already read. A recovery code spends the code
  # and removes the passkeys in one service-role call, made only after the
  # three limits, the password and the held session, with today's path when
  # the function does not exist. The step-up list is limited per account at
  # an address and per account, closed.
  src/lib/auth/passkey-bridge.test.ts
  src/server/actions/mfa.passkey-bridge.test.ts
  src/server/actions/auth.reset-bridge.test.ts
  src/server/actions/mfa-recovery.passkeys.test.ts
  'src/app/(auth)/signin/mfa/page.passkey-bridge.test.tsx'
  'src/app/(dashboard)/dashboard/settings/security/page.passkey-bridge.test.tsx'
  src/components/auth/step-up-modal.passkey-bridge.test.tsx
  # The code page's form with no authenticator app to offer (an account whose
  # only second step is the passkey's bridge): no code box and no code ever
  # sent, so nothing can be typed at the bridge; the recovery code still
  # sends the account password with the code.
  src/components/auth/mfa-challenge-form.recovery-only.test.tsx
  # Membership rows are added by the server (0473): no later migration grants
  # INSERT or ALL on organization_members, or on a column of it, to anon,
  # authenticated or PUBLIC, and none drops, disables or restates the trigger
  # that refuses a row inserted as either role, or its function. The file
  # carries the "Security invariant" marker.
  src/test/membership-insert-stays-revoked.guard.test.ts
  # Sign-in alerts, the "This was not me" link: a tag for one alert and one
  # account opens no other, compared in constant time, good for 7 days, and
  # nothing is signed without the key. Its page outside the login wall reads
  # the account from the alert's own row, gives every bad link one page, byte
  # for byte, changes nothing on GET (counted per address before the alert is
  # read), refuses a post from another site first, counts each press per
  # address and per alert, all closed, and gives a reported alert a page with
  # no button and no form.
  src/lib/auth/sign-in-alert-link.test.ts
  src/lib/auth/sign-in-alert-url.test.ts
  src/app/sign-in-alert/route.test.ts
  # Sign-in alerts, the report: it ends every session of the alert's own
  # account first and changes nothing else when that fails; only the press
  # that marks the alert forgets its device or country row and tells the
  # member, the owners and admins (accepted, not act-as, at most 5
  # organizations; never managers or staff), the audit log and the security
  # events, once. One alert, one sign-out: an alert already reported ends no
  # session again, from the link or from Settings. The signed-in action acts
  # only on the caller's own alert (another account's and a made-up id are
  # refused alike) and is counted per account, closed.
  src/server/services/sign-in-alert-report.test.ts
  src/server/actions/sign-in-alerts.test.ts
  # Sign-in alerts, the reads: a member's own alerts and "This was me" (one
  # update of the caller's own open alert, and when it changes nothing one
  # read of the caller's own alert; refused while the authenticator
  # step is owed), and the organization's list for owners and admins only,
  # asked in the order authenticator step, role, read, with the active
  # organization, naming the device family and never the member's label.
  src/server/services/sign-in-alerts.test.ts
  'src/app/(dashboard)/dashboard/settings/security/sign-ins/page.test.tsx'
  # Sign-in alerts, what a notice or an email to other people may carry of a
  # member's own name (cut to 80 characters, no control or invisible
  # character, never in a title or a subject), the city a row may hold, and
  # the security event of an alert (the member's organizations only).
  src/lib/auth/sign-in-alert-words.test.ts
  src/lib/place-name.test.ts
  src/server/security/sign-in-alert-events.test.ts
  # A sign-in by a password-reset link is noted after the answer, which does
  # not change and cannot be reached by anything the note does; a magic link,
  # an invite, an email change and a sign-up note nothing.
  src/app/auth/confirm/route.sign-in-alert.test.ts
  # Refused sign-ins read from Supabase's gateway log (the hourly cron
  # security-events-auth-logs): the cron secret is checked first; without the
  # logs token nothing is done; the token is sent only as the Authorization
  # header to api.supabase.com and is in no report, answer or log line, even
  # when the service repeats it back; the SQL is two constants that return
  # counts and codes, never an address, a raw log line or the client string;
  # every returned field is checked; an hour is written once; our own
  # server's lines are not stored. The guard pins that no other writer sends
  # source phone or api with the job's reasons, which its "already stored"
  # check relies on. The net guard pins that no database function, table,
  # view, bucket or Edge Function of ours holds the words the reader's wide
  # net reads (it would flag our own refusals), and that the app's ordinary
  # sign-in requests are exact forms there. The file carries the "Security
  # invariant" marker.
  src/server/security/auth-logs.test.ts
  src/server/security/auth-logs.guard.test.ts
  src/server/security/auth-logs-net.guard.test.ts
  src/app/api/cron/security-events-auth-logs/route.test.ts
  # The refusals our own server records on its live sign-in paths (the
  # reader above compares their count with the sign-in service's log): a
  # refused sign-in, a refused current password and a refused set-up code are
  # recorded after the response, never change the member's answer and never
  # throw; the organization is found on the server, and a refusal that is not
  # a wrong password is recorded with none. Each file carries the "Security
  # invariant" marker.
  src/server/security/account-events.test.ts
  src/server/actions/auth.sign-in.security-events.test.ts
  # A device that has signed in before has its own sign-in attempt allowance;
  # every other attempt is still counted on the allowance shared by the address.
  # Both files carry the "Security invariant" marker.
  src/server/actions/auth.sign-in.known-device.test.ts
  src/lib/auth/known-device.test.ts
  src/lib/auth/verify-password.security-events.test.ts
  src/server/actions/mfa.set-up.security-events.test.ts
  # Passkeys (stage 4): the ceremonies run the real WebAuthn library against
  # a software authenticator. Adding a passkey needs both switches, the
  # bridge key and every organization of the member (each condition alone);
  # the second step needs the site, the key and the platform switch, and an
  # organization switched off never takes it from an existing holder; a
  # member always lists and removes their own passkeys on an aal2 session. A
  # challenge is used once, by its own account, session, purpose, binding
  # cookie and site; the answer must name this account and come from this
  # site, not from a frame; a passkey's backup flag and counter may not go
  # back; the raised session must be the same session and account; a use
  # that cannot be stored refuses. The last second-step method (apps, and
  # passkeys that can serve now) stays while a policy requires one; what
  # cannot be read is "try again", never allowed. Removing an authenticator
  # app from an account with no passkey is exactly the rule from before
  # passkeys (the active organization's policy, the same words), with no
  # passkey table read. The account states
  # read times to the microsecond. The console refuses a bridge holder. The
  # Security page has no trace of passkeys unless the server allows them.
  # The scheduled sweep never finishes a fail-closed state; the bridge
  # session check acts only after its own read finds no row near the raise,
  # ends only that session, and never deletes a factor or a passkey.
  src/server/security/passkeys.test.ts
  src/server/security/passkey-state.test.ts
  src/server/security/passkey-maintenance.test.ts
  # The server's short-lived permission for confirming a factor: written
  # with the factor id, the account id and a 90 second expiry, by delete then
  # insert, only after every earlier check of the set-up and of both passkey
  # first-time sites has passed, and removed after the answer; a failed write
  # is a plain sentence (set-up) or a failed answer (passkeys) and the
  # confirmation is not asked for; where the answer is for an existing
  # factor nothing is written; the retention step removes rows a day past
  # their expiry and tolerates a missing table. Each file carries the
  # "Security invariant" marker.
  src/server/security/factor-confirm-permission.test.ts
  src/server/actions/mfa.set-up.permission.test.ts
  src/server/security/passkeys.permission.test.ts
  src/app/api/cron/security-events-retention/route.permissions.test.ts
  src/server/security/passkey-detector.test.ts
  src/server/security/second-step-methods.test.ts
  src/server/actions/mfa.unenroll-no-change.test.ts
  src/lib/auth/platform-admin.passkeys.test.ts
  'src/app/(auth)/signin/mfa/page.passkeys.test.tsx'
  'src/app/(dashboard)/dashboard/settings/security/page.passkeys.test.tsx'
  src/components/settings/passkeys-panel.test.tsx
  src/components/auth/step-up-modal.passkeys.test.tsx
  # A recovery code is spent only by a session Auth still holds: Auth is asked
  # with the held token after the limits and the password and before any code
  # is checked; a refused token, another account, or no answer spends no
  # code, removes no method, ends no session and sends no mail.
  src/server/actions/mfa-recovery.session-live.test.ts
  # The password reset of a passkey holder: the emailed link alone never sets
  # the password; the passkey is offered only when it serves now, and its
  # ceremony is bound to the reset, the link's own session and this browser;
  # a sign-in session, a link over an hour old, another account's passkey, a
  # used answer or the limits are refused with the password unchanged.
  src/server/actions/auth.reset-passkey.test.ts
  # A used recovery code ends the account's OTHER sessions as the held token
  # and keeps this one; the security email goes only to the address Auth
  # answers (none when it gives none) and says only what is true; the words
  # after the press count only methods that were set up; a refused press
  # ends nothing and sends nothing.
  src/server/actions/mfa-recovery.other-sessions.test.ts
  # The console's passkey switches (stage 6): the kill switch, new passkeys
  # and one organization's switch are pressed only by a platform admin on a
  # fresh step-up with the typed word PASSKEYS, checked before anything is
  # read or written; the settings row is written with only its own column,
  # and only while the switch still holds the value read (an update, or an
  # insert when there is no row); every change has its platform audit row
  # with the email Auth verified. Turning on writes the row first and
  # switches nothing without it; turning off always proceeds, a row that
  # cannot be written then is reported at error level and said in the
  # answer, and the answer is the switch as read again after the press (when
  # that read fails, what the write itself answered; the page is refreshed
  # after every answer). The confirm dialog keeps the direction it was
  # opened for.
  src/server/actions/platform/passkeys.test.ts
  src/components/platform/passkey-switch-control.test.tsx
  # The platform console's security briefing (platform administrators only;
  # no member can open it). Its reads are made with the service role, so the
  # doors are pinned: the service is imported by the briefing section alone,
  # and the section by the gated platform Security page alone. The
  # all-organizations part is counts only (no person's name, no email). One
  # organization's part names members across a tenant boundary, so: the
  # ?org= value is checked to be a uuid before anything is read, the
  # organization is found, the viewed_org audit row is written, and only
  # then is the detail read; an id that names no organization, or a row that
  # could not be written, reads nothing. Links to an organization's briefing
  # or console page are never prefetched. Each read stands alone with its own
  # time budget; a failed read, or an answer with a key the contract does not
  # name (a session id, an address, a factor id), is "could not check",
  # never a zero. The section sits after the Passkeys section and inside
  # Suspense, so the kill switch never waits for it. Each new file carries
  # the "Security invariant" marker.
  src/server/services/platform/security-briefing.test.ts
  src/server/services/platform/security-briefing.callers.test.ts
  src/components/platform/platform-security-briefing-section.test.tsx
  'src/app/(platform)/platform/security/page.test.tsx'

  # The platform console's attack map (platform administrators only). Its
  # read covers every organization and none with the service role, so the
  # doors are pinned: the read is imported by the map section and the poll's
  # Server Action alone; the section is rendered by the gated map page alone;
  # the action is called by the map's island alone. The poll asks
  # checkPlatformConsoleRead() first, exactly the console page's rule
  # (allowlisted verified email, aal2 outright, no recorded bridge), and
  # answers one fixed refusal for every failure: an allowlisted session at
  # aal1 with no factor is refused. The answer is read twice against the
  # contract and trimmed to what the page draws; a category the map does not
  # show never leaves the server and is never drawn; flagged is never called
  # or drawn as blocked; a floor says "at least"; a failed read is "could not
  # check", never a zero; after two failed reads the page says it is not
  # updating and nothing moves; a name that looks like markup is plain text.
  # Each file carries the "Security invariant" marker.
  src/lib/auth/platform-admin.console-read.test.ts
  src/server/services/platform/security-map.test.ts
  src/server/services/platform/security-map.callers.test.ts
  src/server/actions/platform/security-map.test.ts
  src/components/platform/platform-security-map-section.test.tsx
  src/components/platform/security-map/security-map-client.test.tsx
  'src/app/(platform)/platform/security/map/page.test.tsx'
  # Policy sign-off (security tools part 8, migration 0482). The owners' and
  # admins' steps are asked in the order authenticator step, role, support
  # seat (read-only), database; a member acknowledges only the version and
  # text hash they were shown, never from a support seat, and never on the
  # website for words the server's reader would show as a replacement
  # character (review round 3, S2). A posted title or body is checked for its
  # raw size and runs of marks before anything normalises it. A read that
  # could not be checked is never shown as nothing. The words are drawn from
  # core's parsed blocks as text only (no HTML, no link from the text). The
  # API's acknowledgement is recorded 'phone' only for a Bearer session that
  # says it drew every character, and 'web' (with the website's rule) for a
  # browser's cookie session; idempotent, rate limited. Publish and Remind now
  # write the audit row (counts only, never a person) before any notice. The
  # banner reads nothing once hidden and never on a support (act-as) seat.
  # The daily job fails closed without its secret, claims (stamps) before it
  # sends and sends a claimed batch in full; the record's CSV guards formulas.
  src/server/services/policies.test.ts
  src/server/actions/policies.test.ts
  src/lib/policies/policy-record-csv.test.ts
  src/components/policies/policy-blocks.test.tsx
  src/components/policies/admin-page-gate.test.ts
  src/app/api/v1/policies/route.test.ts
  'src/app/api/v1/policies/[id]/route.test.ts'
  'src/app/api/v1/policies/[id]/acknowledge/route.test.ts'
  src/app/api/cron/policy-reminders/route.test.ts
  'src/app/(dashboard)/dashboard/policies/[id]/page.test.tsx'
  'src/app/(dashboard)/dashboard/settings/policies/page.test.tsx'
  'src/app/(dashboard)/dashboard/settings/policies/[id]/page.test.tsx'
  src/components/policies/acknowledge-button.test.tsx
  src/components/policies/policy-owed-banner.test.tsx
  'src/app/(dashboard)/layout.policy-banner.test.tsx'

  # What scanners asked for (part 5, stage 3): a sample is kept only when the
  # path the request carries is taken by a rule of the route's own kind (the
  # re-match), never under a path that can carry a token or key (the list is
  # read from the route tree and fails on a new token route outside it),
  # never for a method outside the seven, with the rule's own rewrite
  # parameters dropped from the query string, and only after the core scrub.
  # The scanner route's answer and its event are the same byte for byte with
  # or without a sample, and a failing sample changes neither. The recorder
  # has its own buffer (at most 50, merged, counts capped), never throws and
  # is never waited on, drops a batch on 55P03 or a missing writer, and logs
  # one count line of numbers only after every call. Its flush is on the
  # security events' delay and never starts after their flush, so a probe
  # request is held no longer with its sample than with its event alone
  # (review 3B S5; event-samples.hold runs both real recorders). Every
  # made-up scanner path comes out of the scrub as it was sent
  # (probe-paths). The new files carry the "Security invariant" marker.
  src/lib/security/probe-paths.test.ts
  src/lib/security/probe-match.test.ts
  src/lib/security/probe-sample.test.ts
  'src/app/api/security/probe/[kind]/route.test.ts'
  src/server/security/event-samples.test.ts
  src/server/security/event-samples.hold.test.ts

  # What was asked for, on the platform console (part 5, stage 3b): the read
  # is imported by the panel's Server Action alone, which asks the console's
  # own rule (checkPlatformConsoleRead) before its input or the table, and
  # answers one fixed refusal; every argument is checked on both sides (a
  # probe kind, a whole UTC hour within 7 days, two capitals); a missing
  # function, a failed or refused read and an answer this build does not know
  # are "could not check", never an empty list; what leaves the server is the
  # view's keys alone (no organization). The panel's section reads once when
  # it opens and renders every path and query string as text only, never a
  # link, never markup; neither panel folder sets HTML from a string.
  src/server/services/platform/security-event-samples.test.ts
  src/server/services/platform/security-event-samples.callers.test.ts
  src/server/actions/platform/security-event-samples.test.ts
  src/components/platform/security-response/security-response-samples.test.tsx
  src/components/platform/security-response/security-panels-no-raw-html.guard.test.ts
  # Vendor risk reviews (part 7, the web half; 0481 is the database's half):
  # every read and write asks, before anything is read, the Suppliers module,
  # then the authenticator step, then owners and admins; then 0481's function
  # with the context's own organization. A support (act-as) seat reads and
  # never writes, and a seat that could not be read writes nothing. A missing
  # function or a failed read is "could not check", never "not reviewed" or
  # an empty register. Refusals map to core's words by the hint alone.
  # Nothing about a review is written to the shared audit log (every holder
  # of activity_logs:read, a manager by default, reads all of it): a manager's
  # read of the log after every admin write shows no review; the history is
  # the database's own admin-only record, read like every other read (a
  # missing function is "could not check"), every value drawn as text. Every
  # action checks its argument with zod before anything is asked. The pages
  # give Page not found to anyone else and to another organization's
  # supplier, no write control to a seat that may not write, names in <bdi>
  # and typed text as text; notes and reasons are cleaned of hidden
  # characters with core's list and shown cleaned. The register CSV guards
  # every cell against formulas. The daily reminder checks the cron secret
  # first, reads the module per organization before anything is claimed,
  # claims before it sends, confirms after, retries the confirmation and
  # never the send, and sends each reminder once across overlapping runs.
  src/server/services/supplier-risk.test.ts
  src/server/services/supplier-risk.audit-log.test.ts
  src/server/actions/supplier-risk.test.ts
  'src/app/(dashboard)/dashboard/suppliers/risk/page.test.tsx'
  'src/app/(dashboard)/dashboard/suppliers/[id]/risk/page.test.tsx'
  src/components/suppliers/risk/supplier-risk-components.test.tsx
  src/components/suppliers/suppliers-manager.risk.test.tsx
  src/lib/supplier-risk/list-risk.test.ts
  src/lib/supplier-risk/supplier-risk-helpers.test.ts
  src/app/api/cron/supplier-risk-reminders/route.test.ts

  # The security alerts (part 5, stage 4a: RECORD ONLY). Nothing is sent: the
  # setter and the recipients' lookup are called from nowhere, each of 0480's
  # functions only from its one module, and each module of the alerts imports
  # exactly its listed modules and the listed names from each, calls only its
  # listed functions and tables, writes nothing and names no fetch or sender,
  # its imports followed one level deep, where network, process and
  # code-loading names are held to the uses judged (alerts-record-only, an
  # allow-list and a tripwire, not a proof: review stays the control). The
  # alert job fails closed on its cron secret, makes its calls in the
  # contract's order (every serious flag before any other claim), opens a new
  # state after a refused start only under a bucket where the condition
  # holds, takes every refusal as an answer, closes a
  # handed-out channel, the email floor's second result and the held notice as
  # skipped, always finishes the heartbeat it started, ends inside its
  # deadline, never throws, and reports three missed or failed runs once.
  # Every report of the two jobs goes through one helper: a fixed tag, counts
  # and codes only, each tag at most once in 6 hours on an instance, the
  # failing report when the database says so (alerts-reports). The
  # daily job only computes the baseline and says it sent nothing. On the
  # console the read is imported by the alerts section and the Check again
  # action alone, the action asks checkPlatformConsoleRead() first and
  # answers one frozen refusal, a failed read is "could not check" (never an
  # empty list), and the page says it is record only first and never says
  # anything was sent. Each file carries the "Security invariant" marker.
  src/server/security/alerts-record-only.guard.test.ts
  src/server/security/alerts-reports.test.ts
  src/app/api/cron/security-alerts/route.test.ts
  src/app/api/cron/security-summary/route.test.ts
  src/server/services/platform/security-alerts.test.ts
  src/server/services/platform/security-alerts.callers.test.ts
  src/server/actions/platform/security-alerts.test.ts
  src/components/platform/platform-security-alerts-section.test.tsx
  src/components/platform/security-alerts/security-alerts-client.test.tsx
  'src/app/(platform)/platform/security/alerts/page.test.tsx'

  # Automatic response, the foundation (part 5, stage 5, release S5-R1): NOTHING
  # ACTS. The host setting arms only on the exact word, read at every call and
  # named by armed.ts alone. The one decision module checks the ask's shape,
  # passes the allowlist on every call, verifies an on's signature over the
  # database's epoch now (a kept read only ever says no), takes a lock wait or
  # a time limit as "did not act" (one retry for the two "not me" kinds), runs
  # only after the response, and applies nothing: its table of enforcements is
  # empty and an acted answer is recorded as not applied. The in-force read
  # holds a restriction in force only when armed and signed, and keeps a
  # preservation when it cannot read. The admin's network is noted only after
  # the console's full gate. The upkeep's sweep and purge run beside the
  # existing jobs with counts only. The console's all-off press is one tap
  # with no code, on its own route so it never waits behind a read, bounded
  # end to end, its gate read from the cookie session alone (no identity
  # header under /api), and shown whatever the record's read does; a name or a row
  # the read cannot use never breaks the section; every press that loosens
  # asks for a fresh code and its typed
  # word; every refusal is said in plain words. The guard holds each module's
  # imports and functions, who imports each (the decision: only the detectors
  # pinned from release S5-R3a; the in-force read: no one yet), the acting
  # doors' reviewed callers, an empty enforce/,
  # the presses' gates, and CONTRACT 6's tripwire over every later migration
  # and the seed (a tripwire, not a proof: review stays the control).
  src/server/security/auto-response/auto-response.guard.test.ts
  src/server/security/auto-response/armed.test.ts
  src/server/security/auto-response/decide.test.ts
  src/server/security/auto-response/in-force.test.ts
  src/server/security/auto-response/admin-network.test.ts
  src/server/security/auto-response/upkeep.test.ts
  src/server/services/platform/auto-response.test.ts
  src/server/actions/platform/auto-response.test.ts
  src/components/platform/auto-response/auto-response-panel.test.tsx
  src/components/platform/auto-response/auto-response-off-control.test.tsx
  src/components/platform/platform-auto-response-section.test.tsx
  src/app/api/platform/auto-response/off/route.test.ts
  # The off route's gate, for real (review R2-M1): the platform-admin module,
  # the session and the cookie client unmocked; a route under /api gets no
  # identity header from the proxy, so the gate reads the cookie session
  # alone, and one the client forges changes no answer.
  src/app/api/platform/auto-response/off/route.real-gate.test.ts
  src/lib/auth/platform-admin.route-handler.test.ts
  'src/app/(platform)/layout.test.tsx'
  # Automatic response, release S5-R3a (record only; still acts on nothing).
  # The first detectors ask the decision module after the response, each as
  # its last step: the passkey finding, a sign-in's new-device or
  # new-country alert, the export limiter's refusal, the hourly mass delete
  # or archive finding, and the member's "This was not me" report. Each
  # call site's answer and side effects are the same whether the ask
  # succeeds, throws or never settles, and nothing is asked when the signal
  # did not fire. The decision against a database double that counts every
  # call: with every kind off, one kept kinds read per instance and nothing
  # else, and a sign-in gains no database call; in record only, core's
  # words, the admin's exemption first, the organization read from the
  # account's current memberships (read again on a mismatch), the restore
  # point from before the burst.
  src/server/security/auto-response/decide.signals.test.ts
  src/server/security/passkey-detector.auto-response.test.ts
  src/lib/auth/login-device.auto-response.test.ts
  src/lib/auth/login-device.kinds-off.test.ts
  src/lib/export-rate-limit.auto-response.test.ts
  src/app/api/cron/audit-anomalies/route.auto-response.test.ts
  src/server/services/sign-in-alert-report.auto-response.test.ts

  # The apps only read the movement ledger (docket S8): every
  # .from('stock_movements') in the web app, the phone and the packages is a
  # read (.select( first, no write later in the chain), the table is named
  # nowhere else but in the listed read holders, and no builder takes a
  # computed table name. Movements are written by the database's ledger
  # functions, opening stock by open_item_stock. The guard carries the
  # "Security invariant" marker.
  src/server/services/stock-movements-writers.guard.test.ts

  # An order's attachment is added or removed by a member who holds
  # orders:approve with the Orders module on and write access to the order's
  # warehouse, and a removal answers only a row that was deleted (0576, docket
  # S11, slice S11-F); a calendar event write answers only a row the database
  # changed or removed.
  src/server/services/order-attachments.write-rules.test.ts
  src/server/services/schedule.write-refusals.test.ts

  # A row of po_attachments or order_request_attachments is written only by the
  # server, with the service-role client, after its own checks of the caller
  # (every term of the database's insert rule and of the authenticator rule,
  # asked again of the database right before the write) and of the stored file.
  # Both files carry the "Security invariant" marker.
  src/server/services/po-attachments.row-writer.test.ts
  src/server/services/order-attachments.row-writer.test.ts

  # A quick stock adjustment that carries an operation id is applied once (0630):
  # an id without a reason code is refused, a replay and the status read answer
  # only "applied" and the time (no stock number), a conflict and a busy lock
  # are answered as such, a missing database function is the marked refusal and
  # never falls back to the unkeyed write, and the purge is the service-role
  # job behind its own flag.
  src/app/api/v1/items/[id]/adjust/route.operation-id.test.ts
  src/app/api/v1/stock-operations/quick-adjust/[operationId]/route.test.ts
  src/server/services/inventory.adjust-operation-id.test.ts
  src/server/services/stock-operations.test.ts
  src/server/services/stock-operation-retention.test.ts
)

# ═══════════════════════════════════════════════════════════════════════════
# MANIFEST 3 — apps/mobile vitest, paths relative to apps/mobile/
#
# Mobile's security surface is narrower by construction: it holds no RLS policy
# and signs no storage URL. What it does own is the disabled-account eviction
# path, scope filtering over its offline cache, and the offline OUTBOX: whose
# queued work is sent under which account and workspace, and that it is never
# lost to a sign-out or a schema change.
# ═══════════════════════════════════════════════════════════════════════════
MOBILE_TESTS=(
  src/lib/account-disabled-probe.test.ts
  src/lib/account-disabled-state.test.ts
  src/lib/account-disabled-wiring.test.ts
  src/lib/account-eviction.test.ts
  src/lib/remembered-identity.test.ts
  src/lib/cta-gating.test.ts
  src/lib/warehouse-scope.test.ts

  # S4 — the offline outbox. A queued change is sent only under the account
  # that queued it and the workspace it was queued in, checked before EACH send
  # (another account's work is held, never sent as someone else); every pending
  # counter is per account; sign-out honours signOut's result (no wipe, and no
  # biometric/MFA gate lifted, while a session survives) and keeps queued work;
  # the outbox survives every schema version; a cache pulled for another account
  # is reset before use; an unrelated ROLLBACK cannot undo an outbox write.
  src/lib/outbox-scope.test.ts
  src/lib/outbox-owner.sqlite.test.ts
  src/lib/sync.drain.test.ts
  src/lib/cycle-count-sync.drain.test.ts
  src/lib/api.outbox-scope.test.ts
  src/lib/sign-out-flow.test.ts
  src/lib/db.ensure-schema.test.ts
  src/lib/db.get-db.test.ts
  src/lib/db.addColumnIfMissing.test.ts
  src/lib/db.transaction-queue.test.ts
  src/lib/cache-owner.test.ts
  src/lib/sync.snapshot-removals.test.ts
  src/lib/draft-debouncer.test.ts

  # A sign-out, an account eviction and a pull for another account (where the
  # fallback sign-outs, a revoked session and an expired refresh token, which
  # never wipe, all arrive) clear the photo caches (expo-image's memory and
  # disk caches, and the item-photo links held in memory) with the SQLite
  # wipe, even when that wipe fails, so the next account on a shared phone
  # finds no photo the previous one saw. The record of whose cache it is
  # outlives the wipes that keep the photos (a workspace switch, the
  # workspace repair, Clear offline cache), is forgotten only after the
  # photos are gone, and names the new account once a reset has cleared the
  # old one. A photo clear that failed is recorded beside it as still owed:
  # that account's own pulls clear the photos again, and do nothing else,
  # while any other account still resets. A pull that finds no record clears
  # the photos and trusts none of the rows: its full pull keeps only what it
  # returns and the counts with this account's unsent work. The count screen
  # stores a count only for the cache, the account and the workspace it
  # fetched it for, never into a cache still recorded as another account's,
  # and fetches it once more when one of them changed while it was loading.
  # The next account's first sync never joins a pull still out for the
  # previous one, whose answer is discarded once the account has changed: it
  # runs after that pull and resets at once. A clear of a line's count,
  # queued from an emptied count box, follows every rule of an unsent count:
  # another account's is held for it, never sent under the next account, and
  # gives way at that account's pull. A stored file's one-hour link
  # (proof of delivery, purchase order files) is signed again at the tap once
  # it is about to expire, never opened stale.
  src/lib/photo-cache-wipe.test.ts
  src/lib/cache-owner.sqlite.test.ts
  src/lib/db-clear-keys.wiring.test.ts
  src/lib/photo-links-wiring.test.ts
  src/lib/cycle-count-detail-wiring.test.ts
  src/lib/stored-file-link.test.ts

  # S4 review — WHO holds the session is read from the stored session, never
  # from getSession(), which answers "no session" offline once the access token
  # has expired while auth-js keeps it: a sign-out that failed offline must not
  # lift the biometric/MFA gate, and offline work keeps its owner (never a NULL
  # owner another account would adopt). The storage key is pinned to
  # supabase-js's default. The workspace key has one definition. A count still
  # in retry backoff never lands after its correction.
  src/lib/auth-storage.test.ts
  src/lib/session-scope.test.ts
  src/lib/workspace-keys.wiring.test.ts
  src/lib/cycle-count-sync.backoff.sqlite.test.ts

  # S5a: a signed-out phone stops showing the account's notifications. Every
  # deliberate sign-out deletes this phone's push token row while the session
  # still exists (awaited, bounded, by the token it registered), and so does a
  # sign-out from another device; registration is held for the whole sign-out
  # (a token refresh re-running it binds nothing) and never runs while the
  # session still owes its authenticator code. The registration goes through
  # register_push_token (SP-073). The phone's install id lives in the Keychain
  # only, outlives every sign-out, and is never made up when the Keychain
  # refuses. A "signed out from another device" message on the public sessions
  # channel is a claim: the phone asks the Auth server about its own session
  # first, outside auth-js, and a message about a live session, or one it gets
  # no answer for, deletes no push row, signs nothing out and clears nothing.
  src/lib/push-unbind.test.ts
  src/lib/use-push-notifications.test.ts
  src/lib/push-register-wiring.test.ts
  src/lib/use-session-revocation.test.ts
  src/lib/use-session-revocation.forged.test.ts
  src/lib/session-check.test.ts
  src/lib/supabase.fetch-auth-user.test.ts
  src/lib/install-id.test.ts

  # S43b: the phone asks for the authenticator code before anything of the
  # account renders or syncs. Whether a session still owes its code is worked
  # out from the session itself (the token's level and the user's factors), so
  # the code screen shows with no connection and in the same render the
  # session arrives in; the sync, the held order requests, the "last seen"
  # beacon and both outbox drains wait for the code (the drains' own hold is
  # executed in sync.drain.test.ts and cycle-count-sync.drain.test.ts, listed
  # under S4); the gate follows the server's own factor list in both
  # directions and comes down only through a session the server issued. The
  # wiring test lists every file of the phone that reads the level, the factors
  # or the gate. All three files carry the "Security invariant" marker.
  src/lib/mfa-level.test.ts
  src/lib/mfa-reconcile.test.ts
  src/lib/code-gate-wiring.test.ts

  # Queued work while an organization requires an authenticator the account
  # has not set up: no queued change is parked for that answer. A 403 on a
  # queued send is final at once when it names another reason; with no
  # reason, only when a read that started after that row's own kept refusal
  # returned the row's workspace and finds no set-up owed there. Until then
  # the row is kept (sent again after a backoff), and while its workspace
  # owes set-up it is held (per row and per workspace, from the policy as
  # read, the role and the server's factor list; an organization row that
  # cannot be read is never read as a policy) and sent once, with its own
  # key, after set-up. The inputs are saved, never the answer, under an
  # account-scoped key. A row in Unsent work whose stored message is the
  # server's sentence for that answer is not sent and reads a plain sentence.
  # (The drains themselves: sync.drain.test.ts and
  # cycle-count-sync.drain.test.ts, listed under the outbox above.)
  src/lib/set-up-inputs.test.ts
  src/lib/set-up-inputs.wiring.test.ts
  src/lib/drain-failure.test.ts
  src/lib/parked-set-up-words.test.ts

  # The authenticator set-up screen takes the app's place while the
  # workspace's policy, as read, asks this account for an authenticator it
  # has not set up, or while a check that answered could not tell; the code
  # screen and the Face ID lock come first, and with no connection and
  # nothing saved the app opens. While it holds, the data hooks are handed
  # nobody and this phone's push token row is deleted once; the push hook
  # registers again on release. The stored session's factor list decides
  # only the screen, never the queue's answers; the screen's reads write to
  # the same store the queue asks and never set a refusal mark; any route's
  # 403 with details.reason mfa_required only asks for a read.
  src/lib/set-up-hold.test.ts
  src/lib/set-up-hold.reads.test.ts
  src/lib/authenticator-set-up-screen-structure.test.ts

  # Deleting your own account from the phone: an account with no authenticator
  # confirms with its current password or a six-digit code emailed to it, and
  # one with an authenticator with the typed word, as the website's dialog
  # does. Every answer is read through core's accountDeleteAnswer; the phone
  # signs out and discards the account's queued work only when the delete
  # route answered that the account is gone (an empty or unparseable answer is
  # never "deleted", a 401 is left to the account probe); only the newest
  # emailed-code challenge is sent; every request goes out as the sheet's own
  # account (checked through the real api() helper); one delete at a time in
  # the app; the password field uses secure entry, and nothing typed is
  # logged, stored or kept after a cancel or a switch of method.
  src/lib/account-delete.test.ts
  src/lib/account-delete.api.test.ts
  src/lib/delete-account-confirm-sheet-structure.test.ts

  # The saved workspace records the account that saved it, and only that
  # account's requests, queued work and workspace load use it: another
  # account's, left by a fallback sign-out or a session the server ended, is
  # never sent as this account's organization (docket B10, the 401 burst).
  # A cache repair (another account's workspace, one the account has left,
  # an older app's key) is recorded as owed before the save that erases its
  # signal, and recorded done only after a wipe that worked, so a wipe that
  # failed or never ran is run again by the next load (the switch too).
  src/lib/workspace-keys.test.ts
  src/lib/api.org-header.test.ts
  src/lib/use-workspace.owner.test.ts
  # Every screen that calls fetch itself passes the account of the session
  # whose token it sends, so the workspace it names is never another
  # account's, nor dropped when the stored session cannot be read.
  src/lib/org-header-wiring.test.ts

  # Book Order Totals on the phone: an answer for another workspace, warehouse
  # or account (a sign-out, a switch) is dropped, never shown; remembered
  # answers are keyed by account, workspace, every filter and the page, and
  # offline shows only the exact key with its time. The export download sends
  # the Bearer token and the REPORT's workspace to the API origin only, deletes
  # a refused or late file, and is never shared after the account changed.
  src/lib/book-order-totals-api.test.ts
  src/lib/report-export-download.test.ts

  # Item photo uploads (0381): the database refuses any path that is not
  # {org}/items/{item}/{file} or the books {org}/{item}/{file}, lowercase
  # uuids. The phone's three uploaders (new item, replace photo, scan capture)
  # build it with the one core builder, and the phone's outputs pass the
  # parser read from the migrations. (packages/core carries the builder half.)
  src/lib/item-photo-path.wiring.test.ts

  # Order secrets (0389): the scan tab's departure check asks the server's
  # lookup (which hashes the scanned token) instead of matching the order
  # column, and View signature reads the image through the gated route
  # (approvers and the assigned driver); both never throw.
  src/lib/scan-signature-departure.test.ts
  src/lib/order-signature-image.test.ts

  # Approval follows the permission (0390): the order screen's actions follow
  # the rule the server applies to each (the effective orders:approve for
  # approval-class actions, orders:assign_delivery for the driver, a manager
  # or the driver for a paper signature), as the web page does: a granted
  # staff member sees Approve, a revoked manager does not, a staff driver
  # never sees Mark in transit (owner decision O3, default).
  src/lib/order-manager-actions.test.ts

  # Returns RX-1 (0394): every return action is online only (no outbox kind
  # exists for a return, queue.ts kinds pinned), the next-step bar follows
  # the server's viewer booleans, never a role, and the client sends the
  # caller's Bearer token to the gated routes only.
  src/lib/returns-api.test.ts
  src/lib/returns-screen-wiring.test.ts
  # Returns RX-2 (0396): every exchange action is online only (the picker
  # asks nothing offline, each sheet says it needs a connection, no outbox
  # kind), a replacement order shows the gate instead of its pick slip and
  # has no Add items, line edits or Cancel, and the helpers follow core.
  src/lib/returns-exchange-wiring.test.ts
  src/lib/returns-view.exchange.test.ts
  # Returns RX-3 (no migration; fix round 1, completeness critic L3): the
  # member's own Return or exchange on the phone is online only (no outbox
  # kind), names the order by id alone (no token anywhere), parses only
  # core's requester keys, shows a requester each own request once in their
  # words, and never sends a second request from a press alone after a
  # conflict.
  src/lib/requester-returns.test.ts
  src/lib/requester-returns-api.test.ts
  src/lib/requester-returns-wiring.test.ts
  # Group selected (0400): every grouping write (Group, Remove from group) is
  # online only (no outbox kind) and sent under the record's organization and
  # only the signed-in account; a review or an outcome for another
  # organization, account or selection is refused, never shown; memberships
  # are read as the member (RLS), and a failed read groups nothing.
  src/lib/display-groups.test.ts
  # Ungroup anything (owner 2026-10-12): the phone's Ungroup review and Save
  # are online only, sent under the record's organization and only the
  # signed-in account; a review for another organization, account or
  # selection, or an answer for another organization, is refused, never
  # shown; the select bar offers a size family only with sports:manage and
  # the sports module on.
  src/lib/ungroup-selected.test.ts
  # Accounts: archive and restore a customer account go through PATCH
  # /api/v1/customers/[id]/status with the bearer and the workspace on
  # screen, only under the account the list was read for, one change per
  # row at a time (the server checks the module, customers:manage and the
  # authenticator rule, and records the change); the screen writes no
  # customer row itself; every answer is plain words, never a permission,
  # module id or code word; the row keeps its status after a refusal and the
  # list is read again where the answer leaves it unknown.
  src/lib/customer-status.test.ts
  src/lib/customer-status.wire.test.ts
  # A new Schedule event, and a serial number added, given a status or
  # deleted on the item screen, are saved through the routes the website
  # shares, under the organization and account on screen, one request per
  # control at a time (the server checks who may make the change and records
  # it); the two screens write neither table themselves, and a scan of the
  # phone's source holds every use of the two tables to a read; only an
  # answered success, or a read that shows the change, counts as saved; every
  # answer is plain words, never a permission, a module id or a code word.
  src/lib/schedule-create.test.ts
  src/lib/serials-api.test.ts
  src/lib/schedule-serials-server.wiring.test.ts
  src/lib/schedule-serials.wire.test.ts
  # A passkey's bridge factor (a TOTP factor whose secret only the server
  # holds, named with the reserved prefix sp-passkey-bridge-): the code
  # screen never answers for it, whatever the order the factors are listed
  # in; an account whose only verified factors are bridges sees a plain
  # screen in place of the code box, right before the code screen in
  # RootGate; the gate itself is unchanged (it still owes aal2, the data
  # hooks are still handed nobody). A session copy and a server answer that
  # disagree on the kind of step are refreshed like any stale copy, and the
  # screen's Check again reads only the user (one Auth user read, no
  # membership read and no token refresh).
  src/lib/mfa-level.passkey-bridge.test.ts
  src/lib/passkey-only-notice-structure.test.ts
)

# ═══════════════════════════════════════════════════════════════════════════
# MANIFEST 4 — packages/core vitest, paths relative to packages/core/
# ═══════════════════════════════════════════════════════════════════════════
CORE_TESTS=(
  # The unit key of the paged list read: one corpus the database function and
  # the TypeScript side must both answer the same (0631 parity guard).
  src/inventory/unit-key-corpus.test.ts
  src/constants/permissions.test.ts
  # zod stops at the first over-long list (patches/zod@3.25.76.patch, ESM and
  # CommonJS builds), and a keyed object over its bound is refused before any
  # key is validated (boundedRecord).
  src/zod-array-early-stop.test.ts
  src/schemas/bounded-record.test.ts
  # The request entry budget: every list entry at any depth counted without
  # recursion, refused before the schema runs.
  src/schemas/entry-budget.test.ts
  # 0395: the database refusals' hints and words, shared by web and phone.
  src/guards/db-guard-copy.test.ts
  src/auth/account-status.test.ts
  # S43a: the one rule for "this session still owes its authenticator code"
  # (web API context now; the phone's code gate next).
  src/auth/step-up.test.ts
  # The policy a reader enforces from an organization row as read: a missing
  # or odd value, a hidden row and an empty embed are held to all_required;
  # both embed shapes (object, array of one) read the same policy.
  src/auth/step-up.enforced-policy.test.ts
  # The set-up address and words, and the phone's reading of the delete
  # routes' answers: every code, an unknown code, 401 and no answer.
  src/auth/set-up-copy.test.ts
  src/account/delete-account-copy.test.ts
  # The exact text of the delete-account words and the set-up address and
  # title the website and the API show, written out in the test.
  src/shared-words.literals.test.ts
  # Who owes authenticator set-up (the policy requires one of the role and the
  # account has no verified factor), the rule the API context decides with.
  src/auth/step-up.set-up.test.ts
  # The one "refused before any write" marker: only the API context gate's
  # exact body is read as nothing written.
  src/auth/context-unavailable.test.ts
  src/schemas/inventory.test.ts
  src/signature/signature.test.ts
  # The one item-images path builder (web presign and thumbnail, phone
  # uploads, books cover) against 0381's database parser, read from the
  # newest migration that defines public.item_image_path_item_id.
  src/inventory/item-photo-path.test.ts
  # Approval follows the permission (0390): the shared order state machine
  # (web panel and phone) takes the effective orders:approve; given it, the
  # approval-class actions follow it and the picker override stays manager
  # rank, as the database decides each.
  src/order-state-machine.test.ts
  # One create path (0391, phone ordering PO-2): the create body's schema and
  # the X-1 owner check on a stored pending send (a record another account
  # left is never shown or sent; one of this account whose body no longer
  # reads stays locked), and the parity fixture the database's shape rules
  # are generated from.
  src/orders/place-order.test.ts
  src/orders/place-order.parity.test.ts
  # Returns RX-1 (0394): the actions a viewer is offered follow the server's
  # booleans (returns:manage, warehouse write), the request schemas share
  # their case table with the pgTAP file, and every database hint maps to
  # its own words, specific before general, never by message text.
  src/returns/return-actions.test.ts
  src/returns/return-schemas.test.ts
  src/returns/return-error-map.test.ts
  # Returns RX-2 (0396): the exchange rows of the actions table (replacement
  # actions need orders:approve, the class decides change and cancel), the
  # status CASE pinned code for code against the migration, and the review
  # decisions and candidate rows the web and the phone share.
  src/returns/exchange-status.test.ts
  src/returns/exchange-view.test.ts
  # Returns RX-3: the requester's contract: the key lists every server
  # payload is pinned against, the words no key may carry, two-state
  # availability, and the tracking sentences.
  src/returns/requester-exchange-types.test.ts
  # The one mailto rule for stored addresses (web support triage and order
  # emails, phone Team, Users and Suppliers): one plain ASCII address or no
  # link, so a link can add no recipient or parameter and opens only the
  # address the screen shows.
  src/email/mailto-link.test.ts
  # Appearance sync (Liquid Glass): one person's unsaved or synced choice is
  # never written under, or adopted by, another account on the same device; an
  # unsaved choice not known to be in step with the account is checked against
  # the account's row first; a choice made signed out reaches only an account
  # that signs in in the same flow within 30 minutes, and only where its row
  # holds nothing; a malformed stored or account value is dropped and counts
  # as never chosen.
  src/appearance/reconcile.test.ts
  # The phone's screen for an account whose only second step it cannot take
  # yet: the words claim nothing about a passkey (a factor with the reserved
  # name may not be one the server made), promise nothing about a later
  # version, and send the member to the website's security page.
  src/auth/passkey-copy.test.ts
  # The security briefing's rules (the platform console): a part that could
  # not be read is "could not check", never a zero and never "in good shape";
  # a rise counts blocked events only; a reported sign-in comes from the
  # reported number, never from the events; sign-ins nobody uses are never an
  # item; the words name no address, reason code or detection number.
  src/security/security-briefing.test.ts
  # The attack map's rules (the platform console): the lists the database
  # counts with, a strict reader of its answer, the view that leaves the
  # server (a hidden category is taken out there), the playback plan, and
  # every sentence; a flagged event is never called blocked, a floor says
  # "at least", and a number that could not be read is never a zero.
  src/security/security-map.test.ts
  # The scrub of what scanners asked for (part 5, stage 3): a path or query
  # string is kept only as printable ASCII, cut to length, with anything that
  # reads as an email, an id, a number, an address, a long value or a token
  # (a 22-character invite token in every position) replaced by a fixed
  # marker, and a secret-named key's value removed; a second scrub never
  # shows more than the first; the last step is the table's own predicate; the
  # ways through that the independent review found (3B) are pinned. Generated hostile
  # inputs; ordinary scanner shapes come out unchanged (apps/web's
  # probe-paths.test.ts holds every made-up scanner path to that too).
  src/security/request-scrub.test.ts
  # What was asked for, on the console (part 5, stage 3b): the browser's
  # reader takes exactly the view's keys, each path and query string passing
  # the table's own text rules, else "could not check"; the refusal is one
  # fixed answer; an entry asks for its own kind and UTC hour, never one more
  # than 7 days back.
  src/security/security-event-samples.test.ts
  # Vendor risk reviews, the pages' cleaner and counter: a note or reason is
  # cleaned with the hidden-character list the database refuses (0481), and
  # the reason counter is the database's rule, never looser (a reason the
  # page passes is one the database takes).
  src/vendor-risk/page-helpers.test.ts
  # The security alerts' rules (part 5, stage 4a): the contract's lists, a
  # strict reader of every answer, the keys, the state model (a start, its
  # reminders at 1, 6 and 24 hours, an end only after three quiet whole
  # buckets and never from a partial read), built from the events and the
  # database's own time, never this machine's clock, every serious flag
  # first; and the console's words, none of which says anything was sent.
  src/security/security-alerts.test.ts
  # Held files (part 6, stage 6b): the strict key forms, the limits, the
  # kinds and reasons held equal to migration 0483 (the parity test reads the
  # migration), the kept key never anything outside its strict form, Release
  # offered for a PO import file only, strict readers of every answer, and no
  # word that offers a preview or a download.
  src/security/held-uploads.test.ts
  src/security/held-uploads.parity.test.ts
  # Automatic response (part 5, stage 5): the eight kinds, their pools, lives,
  # signal words, caps, ranges and every fixed word held equal to migration
  # 0484 (the parity test reads the newest definition of each function), the
  # signed text of an on (version 2, with the epoch) as the database writes
  # it, what each console change needs, and strict readers of every answer.
  src/security/auto-response.test.ts
  src/security/auto-response.parity.test.ts
  # Policy sign-off's text (web and phone): the normal form the database
  # stores, the refused invisible and direction-changing characters, and a
  # parser that knows headings, bullets and paragraphs only, so the words are
  # shown as text and never as markup or a link; the hash of the exact words;
  # the same rules as migration 0482, read out of it; every text function
  # runs in time linear in the text (a hostile body cannot hold a thread):
  # nothing normalises a run of more than 30 combining marks (refused before
  # normalising; the reader shows it as one character), and the marks counted
  # hold every code point this engine's normaliser can reorder.
  src/policies/policy-text.test.ts
  src/policies/policy-text.parity.test.ts
  src/policies/policy-text.time.test.ts
  src/policies/policy-text.marks.test.ts
  src/policies/policy-hash.test.ts
)

# ═══════════════════════════════════════════════════════════════════════════
# PRE-CHECK — every manifest entry must exist.
# ═══════════════════════════════════════════════════════════════════════════
head2 "Manifest pre-check"
MISSING=()
for f in "${PGTAP_TESTS[@]}";  do [ -f "$ROOT/$f" ]                || MISSING+=("$f"); done
for f in "${WEB_TESTS[@]}";    do [ -f "$ROOT/apps/web/$f" ]       || MISSING+=("apps/web/$f"); done
for f in "${MOBILE_TESTS[@]}"; do [ -f "$ROOT/apps/mobile/$f" ]    || MISSING+=("apps/mobile/$f"); done
for f in "${CORE_TESTS[@]}";   do [ -f "$ROOT/packages/core/$f" ]  || MISSING+=("packages/core/$f"); done

if [ ${#MISSING[@]} -gt 0 ]; then
  fail "${#MISSING[@]} manifest entr(y/ies) do not exist on disk:"
  for f in "${MISSING[@]}"; do say "       $f"; done
  say ""
  say "A vitest path filter that matches nothing is NOT an error, so a stale"
  say "manifest would shrink this gate silently. Fix the path or remove the"
  say "entry in scripts/security-test.sh — deliberately, with the reason in the"
  say "commit message."
  exit 1
fi
pass "$(( ${#PGTAP_TESTS[@]} + ${#WEB_TESTS[@]} + ${#MOBILE_TESTS[@]} + ${#CORE_TESTS[@]} )) manifest entries all present"

# Each entry once (Ungroup PR stage, evidence review EV-7). vitest runs a file
# named twice once, so a duplicate adds no coverage; it only makes this gate's
# own count wrong (the web section said 165 files and ran 164, because the
# public returns route test was listed under RX-1 and again under RX-3).
dupes_in() { printf '%s\n' "$@" | sort | uniq -d; }
DUPES="$(
  dupes_in "${PGTAP_TESTS[@]}"
  dupes_in "${WEB_TESTS[@]}"
  dupes_in "${MOBILE_TESTS[@]}"
  dupes_in "${CORE_TESTS[@]}"
)"
if [ -n "$DUPES" ]; then
  fail "manifest entr(y/ies) listed more than once:"
  printf '%s\n' "$DUPES" | while IFS= read -r f; do say "       $f"; done
  say ""
  say "Keep one entry, under the section that matches the property it pins, and"
  say "name the other sections in its comment instead."
  exit 1
fi
pass "every manifest entry is listed once"

# ═══════════════════════════════════════════════════════════════════════════
# PRE-CHECK 2 — the apps/web manifest must also be COMPLETE.
#
# WHY THIS EXISTS (2026-09, audit finding SP-029)
# -----------------------------------------------
# The pre-check above only catches manifest entries that DISAPPEAR. It says
# nothing about security suites that were never added, and between #92 and this
# audit nine of them accumulated unlisted — the byte-verification wave
# (file-signature, document-threat-scan, the three byte guards), the /r token
# hash, the api-context MFA inversion, the books-import SSRF properties, and URL
# redaction. Each one still ran under `pnpm test`, so CI went red on a
# regression, but the step named "Security invariants" stayed GREEN — and this
# script's whole reason to exist (see the header) is that the LABEL on a red
# build decides whether it gets merged around. A gate that silently stops
# growing rots exactly as fast as one that silently shrinks.
#
# This is a DISCOVERY check, not a selection glob. The manifests above are still
# explicit paths; nothing is ever run because it matched a pattern. All this
# does is refuse to let a file that announces itself as a security suite sit
# outside the manifest unnoticed.
#
# WEB ONLY, DELIBERATELY. The same idea over supabase/tests/ is useless: the
# words that mark a pgTAP file as security-relevant ('RLS', 'security definer',
# 'grants', 'search_path') appear in the first 40 lines of 81 of the 145 files
# there, because almost every table in this schema has RLS and almost every
# fixture mentions it. That check would demand classifying half the suite and
# would be turned off within a week. pgTAP additions stay a human decision.
#
# It is a FLOOR, not a ceiling. Most of WEB_TESTS matches no pattern at all and
# was added by judgement; five of the nine suites this audit added (the sniffer,
# the threat scanner, two byte guards, the api-context MFA twin) do not match
# this marker either. Passing it does not mean the manifest is complete — it
# means nothing that ANNOUNCED itself was ignored.
#
# If this fails on a file that is NOT a security-property suite, the answer is
# to reword its header comment, not to weaken the pattern. Do not extend the
# marker to the filename conventions listed in the header above: `*-guard`
# alone pulls in rack-shape.inventory-guard.test.ts, which is a warehouse
# labelling regression guard with no security content.
# ═══════════════════════════════════════════════════════════════════════════
WEB_SECURITY_MARKER='Security (wave|MED-|HI-|invariant)|SSRF|token hash at rest|byte guard'

UNLISTED=()
while IFS= read -r abs; do
  rel="${abs#apps/web/}"
  # Exact-element membership: every entry is a bare `src/...` path, so padding
  # both sides with spaces cannot match a prefix of a longer path.
  case " ${WEB_TESTS[*]} " in
    *" $rel "*) continue ;;
  esac
  UNLISTED+=("$rel")
done < <(
  find apps/web/src \( -name '*.test.ts' -o -name '*.test.tsx' \) -print \
    | sort \
    | while IFS= read -r f; do
        head -40 "$f" | grep -qE "$WEB_SECURITY_MARKER" && printf '%s\n' "$f"
      done
)

if [ ${#UNLISTED[@]} -gt 0 ]; then
  fail "${#UNLISTED[@]} apps/web suite(s) announce themselves as security tests but are not in WEB_TESTS:"
  for f in "${UNLISTED[@]}"; do say "       $f"; done
  say ""
  say "Add each to the WEB_TESTS manifest in scripts/security-test.sh, under the"
  say "section that matches the property it pins. If one of these is not really a"
  say "security-property suite, reword its header comment — do not loosen the"
  say "marker pattern, because that turns this check off for everything."
  exit 1
fi
pass "no unlisted apps/web security suites"

# ═══════════════════════════════════════════════════════════════════════════
# PRE-CHECK 3 — the place-order parity block must be current.
#
# place_order_request's shape rules and core's create-body schema are held
# equal by ONE fixture (packages/core/src/orders/place-order-parity-cases.json).
# The pgTAP file's data block is generated from it; a block older than the
# fixture would let the two engines drift while both suites stayed green.
# ═══════════════════════════════════════════════════════════════════════════
if node scripts/gen-place-order-parity-sql.mjs --check; then
  pass "place-order parity block is current"
else
  fail "place-order parity block is stale or malformed: run node scripts/gen-place-order-parity-sql.mjs"
  exit 1
fi

FAILED=()

# ═══════════════════════════════════════════════════════════════════════════
# 1. pgTAP database invariants
# ═══════════════════════════════════════════════════════════════════════════
head2 "Database invariants — pgTAP (${#PGTAP_TESTS[@]} files)"
if [ "${SECURITY_TEST_SKIP_DB:-0}" = "1" ]; then
  warn "pgTAP skipped because SECURITY_TEST_SKIP_DB=1. The database half of the"
  warn "security gate did NOT run. Do not read this run as a pass."
else
  if pnpm exec supabase test db "${PGTAP_TESTS[@]}"; then
    pass "pgTAP database invariants"
  else
    fail "pgTAP database invariants"
    say ""
    say "If this failed to CONNECT rather than to assert, the local Supabase"
    say "stack is not running: \`pnpm exec supabase start\`. If you have added a"
    say "migration since the stack came up, \`pnpm db:reset\` first — a pass"
    say "against a stale schema means nothing."
    FAILED+=("pgTAP")
  fi
fi

# ═══════════════════════════════════════════════════════════════════════════
# 2-4. Application-layer suites
# ═══════════════════════════════════════════════════════════════════════════
run_vitest() {
  local label="$1" pkg="$2"; shift 2
  head2 "$label — vitest ($# files)"
  if pnpm --filter "$pkg" exec vitest run "$@"; then
    pass "$label"
  else
    fail "$label"
    FAILED+=("$label")
  fi
}

run_vitest "Web application"  "@stockpilot/web"    "${WEB_TESTS[@]}"
run_vitest "Mobile client"    "@stockpilot/mobile" "${MOBILE_TESTS[@]}"
run_vitest "Shared core"      "@stockpilot/core"   "${CORE_TESTS[@]}"

# ═══════════════════════════════════════════════════════════════════════════
# Verdict
# ═══════════════════════════════════════════════════════════════════════════
head2 "Security gate"
if [ ${#FAILED[@]} -gt 0 ]; then
  fail "${#FAILED[@]} section(s) failed: ${FAILED[*]}"
  say ""
  say "Treat a failure here as a security regression until proven otherwise."
  say "Do not adjust an assertion to make it pass — the assertions are the"
  say "specification. See docs/security/SECURITY-INVARIANTS.md."
  exit 1
fi
pass "all sections passed"
if [ "${SECURITY_TEST_SKIP_DB:-0}" = "1" ]; then
  warn "reminder: the pgTAP half was skipped, so this is a partial result."
fi
