import 'server-only';

import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { sendRentalCheckoutEmail, sendRentalReturnedEmail } from '@/lib/email/rentals';

import { audit } from './audit';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceContext,
  ServiceError,
  withContext,
} from './context';
import { defer } from './lib/defer';
import { readInActiveOrg } from './lib/in-active-org';
import { fetchAllRows } from './lib/paginate';
import { postgrestErrorText } from './lib/postgrest-error';

import { overdueRemindersOn as remindersOnFromRow, RENTAL_OVERDUE_SWEEP } from '@stockpilot/core';

import type {
  CreateRentalInput,
  MarkReturnedInput,
  CancelRentalInput,
} from '@stockpilot/core';
import { aal2DatabaseRefusal } from './lib/aal2-database-refusal';

export type RentalStatus = 'out' | 'returned' | 'cancelled';

export interface RentalRow {
  id: string;
  organization_id: string;
  warehouse_id: string;
  borrower_user_id: string | null;
  borrower_name: string;
  borrower_email: string | null;
  checked_out_at: string;
  expected_return_at: string;
  returned_at: string | null;
  status: RentalStatus;
  notes: string | null;
  created_by: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  returned_by: string | null;
  return_notes: string | null;
  /** When the daily sweep reminded this overdue rental (0264); null = not yet. */
  overdue_reminder_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A team member the rental can be checked out to: the borrower picker's row,
 * on the web New rental page and the phone (GET /api/v1/rentals/borrowers).
 */
export interface RentalBorrowerMember {
  userId: string;
  displayName: string;
  email: string | null;
}

export interface RentalLineRow {
  id: string;
  rental_id: string;
  item_id: string;
  quantity: number;
  notes: string | null;
  created_at: string;
}

export interface ListRentalsFilters {
  status?: RentalStatus | 'overdue' | 'all';
  warehouseId?: string;
  /** 1-based page of RENTALS_PAGE_SIZE rows; anything else reads page 1. */
  page?: number;
}

/** Rentals per page on the web Rentals list. */
export const RENTALS_PAGE_SIZE = 50;

/** The highest page a URL can ask for: a larger `?page=` never becomes a huge
 *  offset (the page is clamped to the last one that exists anyway). */
const RENTALS_MAX_PAGE = 2_000;

function rentalsPage(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw < 1) return 1;
  return Math.min(Math.floor(raw), RENTALS_MAX_PAGE);
}

export class RentalsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser(): Promise<RentalsService> {
    return new RentalsService(await withContext());
  }

  /**
   * One page of rentals (RENTALS_PAGE_SIZE) with the exact total for the view,
   * checked out newest first. 'overdue' is derived (status='out' AND
   * expected_return_at < now()) so consumers don't need to know about the
   * underlying column shape.
   *
   * It read `.limit(500)` and nothing said so: on the All and Returned views of
   * an organization with more than 500 rentals, the older ones were not there.
   * The order ends on id, so two rentals checked out at the same instant have a
   * fixed order and never land on two pages or none. A page past the end (a
   * stale link, or rentals that left the view since) answers the last page and
   * its number, never an empty page beside a total that says otherwise.
   */
  async list(filters: ListRentalsFilters = {}): Promise<{
    rentals: Array<RentalRow & { lines: RentalLineRow[] }>;
    total: number;
    page: number;
    pageSize: number;
  }> {
    assertModuleEnabled(this.ctx, 'rentals');
    const pageSize = RENTALS_PAGE_SIZE;
    // One instant for every read of this listing, so the Overdue count and its
    // rows agree.
    const nowIso = new Date().toISOString();
    // The row read and the count read are two plain chains (the filters are
    // the same in both): the first page asks the row read for the exact count.
    const readPage = async (page: number) => {
      let query = this.ctx.supabase
        .from('rentals')
        .select('*, lines:rental_lines(*)', { count: 'exact' })
        .eq('organization_id', this.ctx.organizationId);
      if (filters.warehouseId) {
        query = query.eq('warehouse_id', filters.warehouseId);
      }
      if (filters.status === 'overdue') {
        query = query.eq('status', 'out').lt('expected_return_at', nowIso);
      } else if (filters.status && filters.status !== 'all') {
        query = query.eq('status', filters.status);
      }
      return query
        .order('checked_out_at', { ascending: false })
        .order('id', { ascending: false })
        .range((page - 1) * pageSize, page * pageSize - 1);
    };
    const countRentals = async () => {
      let query = this.ctx.supabase
        .from('rentals')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId);
      if (filters.warehouseId) {
        query = query.eq('warehouse_id', filters.warehouseId);
      }
      if (filters.status === 'overdue') {
        query = query.eq('status', 'out').lt('expected_return_at', nowIso);
      } else if (filters.status && filters.status !== 'all') {
        query = query.eq('status', filters.status);
      }
      return query;
    };

    // The first page is one read that carries the exact count. A later page
    // counts first (a head query, no rows), clamps to the last page that
    // exists, then reads only that page: a page far past the end never reads
    // rows at a large offset, and the one count serves the clamp and the answer.
    let page = rentalsPage(filters.page);
    let counted: number | null = null;
    if (page > 1) {
      const head = await countRentals();
      if (head.error) throw new ServiceError('internal_error', head.error.message);
      counted = head.count ?? 0;
      page = Math.min(page, Math.max(1, Math.ceil(counted / pageSize)));
    }
    const res = await readPage(page);
    if (res.error) throw new ServiceError('internal_error', res.error.message);
    const rentals = (res.data ?? []) as unknown as Array<RentalRow & { lines: RentalLineRow[] }>;
    const total =
      counted ?? (typeof res.count === 'number' ? res.count : (page - 1) * pageSize + rentals.length);
    return {
      rentals,
      total,
      page,
      pageSize,
    };
  }

  async get(id: string): Promise<(RentalRow & { lines: RentalLineRow[] }) | null> {
    assertModuleEnabled(this.ctx, 'rentals');
    const { data, error } = await this.ctx.supabase
      .from('rentals')
      .select('*, lines:rental_lines(*)')
      .eq('id', id)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    return data as (RentalRow & { lines: RentalLineRow[] }) | null;
  }

  /**
   * Whether the daily sweep sends overdue reminders for this organization:
   * its explicit Rentals row in Settings > Modules, read the way the sweep
   * reads it (cron/rental-overdue; @stockpilot/core overdueRemindersOn). The
   * comp is not consulted: it lets people use Rentals, it does not start the
   * emails (lib/modules/effective-modules.ts).
   *
   * Every member may read organization_modules (0144 org_modules_read), so
   * this is the caller's own client. A failed read is null, and the pages say
   * they could not check rather than promising or denying a reminder
   * (recurring pattern #1: a read that feeds a page fails closed, not loud).
   */
  async overdueRemindersOn(): Promise<boolean | null> {
    const { data, error } = await this.ctx.supabase
      .from('organization_modules')
      .select('enabled')
      .eq('organization_id', this.ctx.organizationId)
      .eq('module_id', RENTAL_OVERDUE_SWEEP.moduleId)
      .maybeSingle();
    if (error) {
      console.warn('[rentals] reminders switch unreadable:', postgrestErrorText(error));
      return null;
    }
    return remindersOnFromRow(data as { enabled?: boolean | null } | null);
  }

  /**
   * The team members a rental can be checked out to, for the borrower picker
   * on the web New rental page AND the phone (one query, pattern #26).
   *
   * ACCEPTED members only: create_rental (0361) refuses any other borrower_user_id
   * ('borrower_not_member'), so an invitee offered here could only fail.
   *
   * EMAILS: a picked member's rental emails go to their account address, so
   * the picker shows it. It is read through the caller's OWN client, where
   * user_profiles_select_orgmates (0003) already lets any accepted member read
   * a co-member's profile, email included; this shows nobody an address the
   * database would not already give them. It is gated on rentals:create, the
   * same gate as the web New rental page, and nothing else is returned (no
   * role, no warehouse, no account state).
   *
   * Paged (pattern #3: a team has no size cap). A failed read throws: the
   * callers show their own error (the page's boundary, the route's 500).
   */
  async listBorrowerMembers(): Promise<RentalBorrowerMember[]> {
    assertModuleEnabled(this.ctx, 'rentals');
    assertPermission(this.ctx, 'rentals:create');
    type MemberRow = {
      user_id: string;
      user:
        | { id: string; full_name: string | null; email: string | null }
        | Array<{ id: string; full_name: string | null; email: string | null }>
        | null;
    };
    const rows = await fetchAllRows<MemberRow>((from, to) =>
      this.ctx.supabase
        .from('organization_members')
        .select('user_id, user:user_profiles!user_id (id, full_name, email)')
        .eq('organization_id', this.ctx.organizationId)
        .not('accepted_at', 'is', null)
        .order('user_id', { ascending: true })
        .range(from, to),
    );
    const members: RentalBorrowerMember[] = [];
    for (const row of rows) {
      const user = Array.isArray(row.user) ? row.user[0] : row.user;
      // No profile the caller may read: nothing to show, and nothing to pick.
      if (!user) continue;
      const fullName = user.full_name?.trim() || null;
      const email = user.email?.trim() || null;
      members.push({
        userId: row.user_id,
        displayName: fullName ?? email ?? 'Unknown',
        email,
      });
    }
    return members.sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'en', { sensitivity: 'base' }) ||
        (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
    );
  }

  async create(input: CreateRentalInput): Promise<{ id: string }> {
    assertModuleEnabled(this.ctx, 'rentals');
    assertPermission(this.ctx, 'rentals:create');

    // Validate: expected_return_at must be in the future or "now-ish"
    // (within 1 hour of past — clock skew tolerance).
    const expected = new Date(input.expectedReturnAt);
    if (Number.isNaN(expected.getTime()) || expected.getTime() < Date.now() - 60 * 60 * 1000) {
      throw new ServiceError('validation_error', 'Expected return date must be in the future.');
    }

    // S39: the warehouse is read in THIS organization first, and a miss
    // refuses before the function. create_rental decides on the WAREHOUSE's
    // own organization (its module, its rentals:create, write on the
    // warehouse), so for a member of two organizations a checkout left open
    // after a switch made the rental in the other organization while the audit
    // row below (the borrower's name, the line count and the dates) went to
    // this one. It runs beside the borrower read; a miss rejects the pair, so
    // not_found is decided before that read's own answer.
    //
    // Resolve borrower name when a member is selected.
    //
    // The embed NAMES its foreign key: organization_members has two to
    // user_profiles (user_id, and invited_by), and PostgREST refuses an embed
    // that names neither with HTTP 300 PGRST201. Unnamed, this read failed on
    // every call and the rental silently kept the name the client sent. The
    // borrower's profile is the one this member row's user_id points at.
    const [, memberRes] = await Promise.all([
      readInActiveOrg(this.ctx, 'warehouses', input.warehouseId, 'Warehouse not found.'),
      input.borrowerUserId
        ? this.ctx.supabase
            .from('organization_members')
            .select('user:user_profiles!organization_members_user_id_fkey(full_name)')
            .eq('user_id', input.borrowerUserId)
            .eq('organization_id', this.ctx.organizationId)
            .maybeSingle()
        : null,
    ]);
    let borrowerName = input.borrowerName;
    if (memberRes) {
      // A FAILED read refuses the rental. Dropping this error is what hid the
      // PGRST201 for months: every read failed and the rental silently kept
      // the name the client sent. No row (not a member here, or a profile the
      // caller may not read) still keeps the sent name, as before.
      if (memberRes.error) {
        throw new ServiceError('internal_error', postgrestErrorText(memberRes.error, memberRes));
      }
      const memberFullName = (
        memberRes.data as { user?: { full_name?: string | null } | null } | null
      )?.user?.full_name;
      if (memberFullName) borrowerName = memberFullName;
    }

    // ONE TRANSACTION (create_rental, migration 0361). The function locks the
    // requested items in id order, checks each against on-hand minus every
    // active hold (order holds and other rentals alike, with duplicate lines
    // for one item summed), and writes the header, the lines and the holds
    // together.
    //
    // This used to be three requests after an unlocked availability read:
    // two checkouts at once could both claim the last unit (SP-052), and a
    // failed hold insert "rolled back" by deleting the header through the
    // user client. Rentals RESERVE rather than decrement on-hand, so the hold
    // IS the availability model; it must never be missing for a rental that
    // is out. The item and availability checks live only in the function now,
    // so there is one copy of that decision (pattern #26); its refusals carry
    // the same wording the service used.
    const { data: rentalId, error: createErr } = await this.ctx.supabase.rpc('create_rental', {
      p_warehouse_id: input.warehouseId,
      p_borrower_user_id: input.borrowerUserId ?? null,
      p_borrower_name: borrowerName,
      p_borrower_email: input.borrowerEmail ?? null,
      p_expected_return_at: input.expectedReturnAt,
      p_notes: input.notes ?? null,
      p_lines: input.lines.map((l) => ({
        item_id: l.itemId,
        quantity: l.quantity,
        notes: l.notes ?? null,
      })),
    });
    if (createErr) throw rentalRpcError(createErr, ITEMS_BUSY);
    if (typeof rentalId !== 'string' || rentalId.length === 0) {
      throw new ServiceError('internal_error', 'The rental was not created.');
    }

    void audit(
      {
        event: 'rental.created',
        entityType: 'rental',
        entityId: rentalId,
        extra: {
          borrower: borrowerName,
          line_count: input.lines.length,
          expected_return_at: input.expectedReturnAt,
        },
      },
      this.ctx,
    );

    // Checkout confirmation to the borrower (member or external), sent AFTER
    // the response. It used to be awaited here, so the caller waited on a
    // service-role read of the rental plus a Resend call after the checkout had
    // already committed. The phone gives up after 20 s and lets the operator
    // press Check out again with the same cart, and there is no idempotency
    // key yet (S6-B, deferred), so every second spent here after the commit
    // widened the window for a duplicate rental. defer (lib/defer.ts) registers
    // the send with next/server after(), which keeps the function alive until
    // it finishes, the guarantee the await gave.
    // The send is best-effort and never throws; it self-skips with no email.
    defer(() => sendRentalCheckoutEmail(rentalId));

    return { id: rentalId };
  }

  async markReturned(input: MarkReturnedInput): Promise<void> {
    assertModuleEnabled(this.ctx, 'rentals');
    assertPermission(this.ctx, 'rentals:create');

    const { data: row, error: readErr } = await this.ctx.supabase
      .from('rentals')
      // warehouse_id feeds the write-access assert below — the SELECT that
      // fetched this row only needed 'read' on that warehouse.
      .select('status, expected_return_at, warehouse_id')
      .eq('id', input.id)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    // A failed read is not a missing rental ("Rental not found" on a blip).
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    if (!row) throw new ServiceError('not_found', 'Rental not found.');
    const rental = row as {
      status: RentalStatus;
      expected_return_at: string;
      warehouse_id: string;
    };
    if (rental.status !== 'out') {
      // Idempotent — no-op for already-returned/cancelled rentals.
      return;
    }

    // SP-023 / recurring pattern #4: match the app gate to the RLS floor.
    // 0131 gives rentals_select `user_can_access_warehouse(..,'read')` but
    // rentals_update `..'write'`, and 0310 grants an assigned VIEWER read
    // only. `rentals:create` is per-user grantable (configurable permissions,
    // 0207/0208), so a viewer holding it passed assertPermission, passed the
    // SELECT, and then hit a write the DB silently refused. Assert write
    // access here so that user gets an honest refusal instead.
    await this.assertRentalWriteAccess(rental.warehouse_id);

    // One call flips it off 'out' and releases its holds (return_rental,
    // migration 0361). It locks the row, so two simultaneous returns cannot
    // both release and email: the second sees 'noop'. It used to be a user
    // UPDATE and then a service-role release, and nothing downstream may run
    // unless the status really changed (recurring pattern #2).
    const now = new Date();
    const { data: outcome, error: returnErr } = await this.ctx.supabase.rpc('return_rental', {
      p_rental_id: input.id,
      p_return_notes: input.returnNotes ?? null,
    });
    if (returnErr) throw rentalRpcError(returnErr, RENTAL_BUSY);
    // 'noop' means the rental stopped being out between the read above and
    // the function's row lock: someone else returned or cancelled it first.
    // That is the same end state the pre-read branch already treats as done,
    // so it is a quiet success, with no second audit row and no second email.
    // It used to answer 'forbidden' ("you may not have write access"), which
    // gave the second of two people returning the same rental a permission
    // error for a rental that WAS returned. A missing write grant does not
    // reach here: return_rental raises 'forbidden' for that (mapped below).
    if (outcome === 'noop') return;
    if (outcome !== 'returned') {
      throw new ServiceError('internal_error', `return_rental answered ${JSON.stringify(outcome)}`);
    }

    const expectedTime = new Date(rental.expected_return_at);
    const onTime = now.getTime() <= expectedTime.getTime();
    const daysOverdue = onTime
      ? null
      : Math.floor((now.getTime() - expectedTime.getTime()) / (24 * 60 * 60 * 1000));

    void audit(
      {
        event: 'rental.returned',
        entityType: 'rental',
        entityId: input.id,
        extra: {
          on_time: onTime,
          ...(daysOverdue !== null ? { days_overdue: daysOverdue } : {}),
        },
      },
      this.ctx,
    );

    // Return thank-you to the borrower (best-effort; self-skips with no email).
    await sendRentalReturnedEmail(input.id);
  }

  async cancel(input: CancelRentalInput): Promise<void> {
    assertModuleEnabled(this.ctx, 'rentals');
    assertPermission(this.ctx, 'rentals:manage');

    const { data: row, error: readErr } = await this.ctx.supabase
      .from('rentals')
      // warehouse_id feeds the write-access assert below (read ≠ write, 0131).
      .select('status, warehouse_id')
      .eq('id', input.id)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    // Same as markReturned: a failed read is not a missing rental.
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    if (!row) throw new ServiceError('not_found', 'Rental not found.');
    const rental = row as { status: RentalStatus; warehouse_id: string };
    if (rental.status !== 'out') {
      return; // Idempotent
    }

    // Same RLS floor as markReturned (SP-023) — see the comment there.
    await this.assertRentalWriteAccess(rental.warehouse_id);

    // One call: out -> cancelled and the holds released (cancel_rental,
    // migration 0361). See markReturned.
    const { data: outcome, error: cancelErr } = await this.ctx.supabase.rpc('cancel_rental', {
      p_rental_id: input.id,
      p_reason: input.reason,
    });
    if (cancelErr) throw rentalRpcError(cancelErr, RENTAL_BUSY);
    // Someone else closed it first: a quiet success, as in markReturned.
    if (outcome === 'noop') return;
    if (outcome !== 'cancelled') {
      throw new ServiceError('internal_error', `cancel_rental answered ${JSON.stringify(outcome)}`);
    }

    void audit(
      {
        event: 'rental.cancelled',
        entityType: 'rental',
        entityId: input.id,
        extra: { reason: input.reason },
      },
      this.ctx,
    );
  }

  /**
   * Warehouse WRITE gate for the rental status flips, translated into a
   * ServiceError. `assertWarehouseAccess` throws ForbiddenError (a different
   * class from ServiceError), which the rentals server actions would surface
   * as a generic `internal_error` — so map it here, the way cycle-counts.ts
   * does at its own warehouse asserts.
   */
  private async assertRentalWriteAccess(warehouseId: string): Promise<void> {
    try {
      await assertWarehouseAccess(warehouseId, 'write', this.ctx);
    } catch (e) {
      if (e instanceof ForbiddenError) {
        throw new ServiceError('forbidden', e.message);
      }
      throw e;
    }
  }
}

/**
 * Lock and statement timeouts (the `authenticator` role runs with
 * lock_timeout = 8s and statement_timeout = 8s). Nothing was written (each
 * rental function rolls back as a whole), so a timeout is a retryable
 * conflict, not a server fault. What the call was waiting on differs by
 * function, so the caller names it:
 *
 *   - create_rental locks the requested ITEMS in id order, and so do order
 *     approvals, so a checkout waits behind another checkout or an approval
 *     (ITEMS_BUSY);
 *   - return_rental and cancel_rental lock only the RENTAL row and then touch
 *     that rental's own holds (0361). Checkouts and approvals never lock
 *     either, so only another return or cancel of the same rental, or the
 *     overdue cron's claim of it, can hold them up (RENTAL_BUSY). Telling that
 *     operator "someone is checking out these items" sent them looking for a
 *     checkout that does not exist.
 */
const RENTAL_TIMEOUT_CODES = new Set(['55P03', '57014']);
const ITEMS_BUSY =
  'Someone else is checking out or approving these items right now. Try again in a moment.';
const RENTAL_BUSY = 'Someone else is updating this rental right now. Try again in a moment.';

/**
 * The rental functions (migration 0361) refuse with the service's own wording
 * and mark those refusals with hint 'rental_invalid'; their gates raise short
 * tokens. Map both onto ServiceErrors. A lock or statement timeout is a
 * conflict carrying `timeoutMessage`, the sentence for what this function
 * waits on (see RENTAL_TIMEOUT_CODES). Anything else is an internal_error,
 * whose public message ServiceError replaces with a generic one; the raw text
 * stays in `internalDetail` for the server log (S13).
 */
function rentalRpcError(
  err: {
    message?: string;
    code?: string;
    details?: string | null;
    hint?: string | null;
  },
  timeoutMessage: string,
): ServiceError {
  // A session that owes its authenticator code: the step-up refusal.
  const owesCode = aal2DatabaseRefusal(err);
  if (owesCode) return owesCode;
  const message = err.message ?? '';
  if (err.code && RENTAL_TIMEOUT_CODES.has(err.code)) {
    return new ServiceError('conflict', timeoutMessage);
  }
  if (err.hint === 'rental_invalid') {
    return new ServiceError(err.code === 'P0002' ? 'not_found' : 'validation_error', message);
  }
  switch (message) {
    case 'forbidden':
      return new ServiceError(
        'forbidden',
        "You don't have write access to this rental's warehouse.",
      );
    case 'warehouse_not_found':
      return new ServiceError('not_found', 'Warehouse not found.');
    case 'rental_not_found':
      return new ServiceError('not_found', 'Rental not found.');
    case 'borrower_not_member':
      return new ServiceError('validation_error', 'The borrower is not a member of this organization.');
    case 'borrower_required':
      return new ServiceError('validation_error', 'Enter who is borrowing the items.');
    case 'lines_required':
    case 'lines_invalid':
      return new ServiceError('validation_error', 'Each line needs an item and a quantity from 1 to 10,000.');
    default:
      return new ServiceError('internal_error', postgrestErrorText(err));
  }
}
