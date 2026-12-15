import 'server-only';

import { z } from 'zod';

import {
  emailSchema,
  MODULE_REGISTRY,
  PLAN_IDS,
  PLANS,
  planAllowsB2bPortal,
  resolvePortalPricingMode,
  type OrgBillingState,
  type PlanId,
  type PortalPricingMode,
} from '@stockpilot/core';

import { confirmLinkUrl } from '@/lib/auth/confirm-link';
import { env } from '@/lib/env';
import { renderPortalInviteEmail } from '@/lib/email/es/families/invites';
import { sendEmail } from '@/lib/email/resend';
import {
  modulePlanRefusalMessage,
  planCoversModule,
  type ModulePlanOrgRow,
} from '@/lib/modules/module-plan';
import { createAdminClient } from '@/lib/supabase/admin';
import { CUSTOMERS_LIST_LIMIT, PRICE_LISTS_LIST_LIMIT } from '@/lib/list-limit-copy';

import {
  assertModuleEnabled,
  assertPermission,
  moduleTurnedOffMessage,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { audit } from './audit';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { assertInviteMailAllowed } from './lib/invite-mail-limits';

// ── Schemas ─────────────────────────────────────────────────────────────────

/**
 * What creating or editing a customer account sets: its name, notes and price
 * list. Its status is not here: archive and restore go through setStatus only,
 * which writes their own audit row. A status sent with an edit is dropped by
 * the parse and never written.
 */
export const customerSchema = z.object({
  name: z.string().trim().min(1).max(200),
  notes: z.string().max(2000).nullable().optional(),
  priceListId: z.string().uuid().nullable().optional(),
});
export type CustomerInput = z.infer<typeof customerSchema>;

/** Customer columns whose text an audit row never holds: only that they
 *  changed. */
const CUSTOMER_FREE_TEXT_FIELDS: ReadonlySet<string> = new Set(['notes']);

export interface CustomerUserRow {
  user_id: string;
  email: string;
  invited_at: string;
  accepted_at: string | null;
}

export interface CatalogEntryRow {
  item_id: string;
  name: string | null;
  sku: string | null;
}

export interface PriceRow {
  item_id: string;
  unit_price: number;
  name: string | null;
  sku: string | null;
}

/**
 * Catalog entries per customer, and prices per price list, that the Accounts
 * page shows: the cap each per-customer read had (`.limit(1000)`), kept when
 * the reads became one read per list of customers.
 *
 * The cap only limits the rows drawn. The numbers the page prints are the
 * database's own counts (`catalog_count` from list(), `item_count` from
 * listPriceLists(): embedded counts read through the same client, so the same
 * row security), and the panel says when it draws fewer rows than the count.
 */
const DETAIL_ROWS_PER_PARENT = 1000;

type ItemEmbed = { name: string | null; sku: string | null };

/** The `item:inventory_items(name, sku)` embed, which PostgREST may hand back as
 *  an object or a one-element array. */
function itemOf(raw: unknown): ItemEmbed | undefined {
  const item = raw as ItemEmbed | ItemEmbed[] | null;
  return (Array.isArray(item) ? item[0] : item) ?? undefined;
}

/** Group rows by `key` in the order they arrive, keeping at most `cap` per key.
 *  Every requested id gets an entry, empty when it has no rows. */
function groupRows<Row, Out>(
  ids: readonly string[],
  rows: readonly Row[],
  key: (row: Row) => string,
  map: (row: Row) => Out,
  cap = Number.POSITIVE_INFINITY,
): Record<string, Out[]> {
  const out: Record<string, Out[]> = {};
  for (const id of ids) out[id] = [];
  for (const row of rows) {
    const list = out[key(row)];
    if (list && list.length < cap) list.push(map(row));
  }
  return out;
}

export interface CustomerRow {
  id: string;
  name: string;
  status: 'active' | 'archived';
  notes: string | null;
  price_list_id: string | null;
  price_list_name: string | null;
  user_count: number;
  catalog_count: number;
  created_at: string;
}

/**
 * B2B customers — Phase 1 org-side management (spec:
 * docs/superpowers/specs/2026-07-09-b2b-portal-design.md).
 *
 * Every method gates on the b2b_portal module + customers:manage; mutations
 * that GROW the portal surface (create customer, invite user) additionally
 * require a Business+ effective plan. RLS (0250) re-enforces org scope and the
 * manager/permission floor on the user-authed client.
 */
export class CustomersService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser(): Promise<CustomersService> {
    return new CustomersService(await withContext());
  }

  private gate(): void {
    assertModuleEnabled(this.ctx, 'b2b_portal');
    assertPermission(this.ctx, 'customers:manage');
  }

  /** Reject a price_list_id that isn't this org's (the FK alone allows any). */
  private async assertPriceListInOrg(priceListId: string | null | undefined): Promise<void> {
    if (!priceListId) return;
    const { data } = await this.ctx.supabase
      .from('price_lists')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', priceListId)
      .maybeSingle();
    if (!data) throw new ServiceError('not_found', 'Price list not found.');
  }

  /** Business+ effective-plan check for surface-growing mutations. */
  private async assertPlanAllows(): Promise<void> {
    const { data } = await this.ctx.supabase
      .from('organizations')
      .select(
        'plan, access_tier, billing_arrangement, stripe_subscription_id, trial_ends_at, trial_tier',
      )
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    const billing = ((data as OrgBillingState | null) ?? { plan: null }) as OrgBillingState;
    if (!planAllowsB2bPortal(billing)) {
      throw new ServiceError(
        'plan_limit_exceeded',
        'The B2B customer portal needs the Business plan or above.',
      );
    }
  }

  // ── Customers ─────────────────────────────────────────────────────────────

  async list(): Promise<CustomerRow[]> {
    return (await this.listPage()).rows;
  }

  /**
   * The newest CUSTOMERS_LIST_LIMIT customers, and whether more exist. One
   * row more than the limit is read to know; it is never returned.
   */
  async listPage(): Promise<{ rows: CustomerRow[]; cut: boolean }> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('customers')
      .select(
        `id, name, status, notes, price_list_id, created_at,
         price_list:price_lists(name),
         customer_users(count),
         customer_catalog(count)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: false })
      .limit(CUSTOMERS_LIST_LIMIT + 1);
    if (error) throw new ServiceError('internal_error', error.message);
    const all = (data ?? []) as Array<Record<string, unknown>>;
    const rows = all.slice(0, CUSTOMERS_LIST_LIMIT).map((r) => {
      const pl = r.price_list as { name: string | null } | { name: string | null }[] | null;
      const plObj = Array.isArray(pl) ? pl[0] : pl;
      const users = r.customer_users as Array<{ count: number }> | null;
      const catalog = r.customer_catalog as Array<{ count: number }> | null;
      return {
        id: r.id as string,
        name: r.name as string,
        status: r.status as 'active' | 'archived',
        notes: (r.notes as string | null) ?? null,
        price_list_id: (r.price_list_id as string | null) ?? null,
        price_list_name: plObj?.name ?? null,
        user_count: users?.[0]?.count ?? 0,
        catalog_count: catalog?.[0]?.count ?? 0,
        created_at: r.created_at as string,
      };
    });
    return { rows, cut: all.length > CUSTOMERS_LIST_LIMIT };
  }

  async create(input: CustomerInput): Promise<{ id: string }> {
    this.gate();
    await this.assertPlanAllows();
    const parsed = customerSchema.parse(input);
    await this.assertPriceListInOrg(parsed.priceListId ?? null);
    const { data, error } = await this.ctx.supabase
      .from('customers')
      .insert({
        organization_id: this.ctx.organizationId,
        name: parsed.name,
        notes: parsed.notes ?? null,
        price_list_id: parsed.priceListId ?? null,
        created_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    await audit(
      { event: 'organization.updated', entityType: 'customer', entityId: data.id as string, extra: { action: 'customer_created', name: parsed.name } },
      this.ctx,
    );
    return { id: data.id as string };
  }

  /**
   * Edit one customer account's name, notes and price list (never its
   * status: see setStatus).
   *
   * The account is read in the caller's organization first: not_found when it
   * is not there, and the values it had. Only the fields that differ from that
   * read are written, so a save that carries a stale but unchanged name (or
   * notes, or price list) cannot undo someone else's change to it, and a save
   * that changes nothing writes nothing. The update is keyed by the
   * organization and the id and asks its row back, so a save that changed no
   * row answers not_found and records nothing.
   *
   * One audit row per save that changed something, in the shape the customer
   * rows already have (`organization.updated`, entity customer,
   * `extra.action`): `extra.changed_keys` names the fields that changed, and
   * before and after hold the name and price list among them. The notes are
   * free text and never stored in the row: a notes change is in changed_keys,
   * with `extra.has_note` (whether the account has notes now). A save that
   * changed nothing records nothing.
   */
  async update(id: string, input: CustomerInput): Promise<void> {
    this.gate();
    const parsed = customerSchema.parse(input);
    await this.assertPriceListInOrg(parsed.priceListId ?? null);

    const { data: current, error: readError } = await this.ctx.supabase
      .from('customers')
      .select('id, name, notes, price_list_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (readError) throw new ServiceError('internal_error', readError.message);
    if (!current) throw new ServiceError('not_found', 'Customer not found');
    const before = current as {
      name: string;
      notes: string | null;
      price_list_id: string | null;
    };

    const next = {
      name: parsed.name,
      notes: parsed.notes ?? null,
      price_list_id: parsed.priceListId ?? null,
    };
    const changedKeys = (Object.keys(next) as Array<keyof typeof next>).filter(
      (key) => (before[key] ?? null) !== next[key],
    );
    if (changedKeys.length === 0) return;
    // Only what differs from the row just read is written, so the audit row
    // below describes exactly the write.
    const patch = Object.fromEntries(changedKeys.map((key) => [key, next[key]]));
    const { data, error } = await this.ctx.supabase
      .from('customers')
      .update(patch)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Customer not found');

    // The notes are free text: the row records only that they changed (in
    // changed_keys) and whether the account has notes now, never their text,
    // as cycle_count.note_added and maintenance_request.resolved do.
    const recordedKeys = changedKeys.filter((key) => !CUSTOMER_FREE_TEXT_FIELDS.has(key));
    await audit(
      {
        event: 'organization.updated',
        entityType: 'customer',
        entityId: id,
        ...(recordedKeys.length > 0
          ? {
              before: Object.fromEntries(recordedKeys.map((key) => [key, before[key] ?? null])),
              after: Object.fromEntries(recordedKeys.map((key) => [key, next[key]])),
            }
          : {}),
        extra: {
          action: 'customer_updated',
          name: next.name,
          changed_keys: changedKeys,
          ...(changedKeys.includes('notes') ? { has_note: Boolean(next.notes) } : {}),
        },
      },
      this.ctx,
    );
  }

  /**
   * Archive or restore one customer account, and nothing else about it.
   *
   * The account is read in the caller's organization first: not_found when it
   * is not there, and the status it had, for the audit row. A save of the
   * status it already has writes nothing and records nothing
   * (`changed: false`). Otherwise the one column is updated, keyed by the
   * organization, the id and the status that was read, so a change made by
   * someone else in between answers conflict instead of being recorded over.
   *
   * One audit row per change, in the shape the customer rows already have
   * (`organization.updated`, entity customer, `extra.action`): before and
   * after status, and the account's name. Like every audit() row it is
   * best-effort: a row that cannot be written is reported, and the change
   * stands.
   */
  async setStatus(
    id: string,
    status: 'active' | 'archived',
  ): Promise<{ status: 'active' | 'archived'; changed: boolean }> {
    this.gate();
    const { data: current, error: readError } = await this.ctx.supabase
      .from('customers')
      .select('id, name, status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (readError) throw new ServiceError('internal_error', readError.message);
    if (!current) throw new ServiceError('not_found', 'Customer not found');
    const before = current as { id: string; name: string; status: 'active' | 'archived' };
    if (before.status === status) return { status, changed: false };

    const { data, error } = await this.ctx.supabase
      .from('customers')
      .update({ status })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('status', before.status)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) {
      throw new ServiceError('conflict', 'This account was just changed. Refresh and try again.');
    }

    await audit(
      {
        event: 'organization.updated',
        entityType: 'customer',
        entityId: id,
        before: { status: before.status },
        after: { status },
        extra: {
          action: status === 'archived' ? 'customer_archived' : 'customer_restored',
          name: before.name,
        },
      },
      this.ctx,
    );
    return { status, changed: true };
  }

  // ── Price lists ───────────────────────────────────────────────────────────

  async listPriceLists(): Promise<Array<{ id: string; name: string; item_count: number }>> {
    return (await this.listPriceListsPage()).rows;
  }

  /** The first PRICE_LISTS_LIST_LIMIT price lists by name, and whether more exist. */
  async listPriceListsPage(): Promise<{
    rows: Array<{ id: string; name: string; item_count: number }>;
    cut: boolean;
  }> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('price_lists')
      .select('id, name, price_list_items(count)')
      .eq('organization_id', this.ctx.organizationId)
      .order('name')
      .limit(PRICE_LISTS_LIST_LIMIT + 1);
    if (error) throw new ServiceError('internal_error', error.message);
    const all = (data ?? []) as Array<Record<string, unknown>>;
    const rows = all.slice(0, PRICE_LISTS_LIST_LIMIT).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      item_count: (r.price_list_items as Array<{ count: number }> | null)?.[0]?.count ?? 0,
    }));
    return { rows, cut: all.length > PRICE_LISTS_LIST_LIMIT };
  }

  async createPriceList(name: string): Promise<{ id: string }> {
    this.gate();
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 200) {
      throw new ServiceError('validation_error', 'Price list name is required (max 200 chars).');
    }
    const { data, error } = await this.ctx.supabase
      .from('price_lists')
      .insert({ organization_id: this.ctx.organizationId, name: trimmed })
      .select('id')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    return { id: data.id as string };
  }

  /**
   * Prices for every given price list, keyed by price list id (up to
   * DETAIL_ROWS_PER_PARENT each). One batched read for the whole page: the
   * page used to run one request per price list, all at once (up to 200),
   * next to one request per customer for users and for catalog entries.
   */
  async listPricesByList(priceListIds: readonly string[]): Promise<Record<string, PriceRow[]>> {
    this.gate();
    type Raw = { price_list_id: string; item_id: string; unit_price: unknown; item: unknown };
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<Raw>(
      priceListIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('price_list_items')
          .select('price_list_id, item_id, unit_price, item:inventory_items(name, sku)')
          .in('price_list_id', batch)
          .order('price_list_id')
          .order('item_id')
          .range(from, to),
    );
    return groupRows(
      priceListIds,
      rows,
      (r) => r.price_list_id,
      (r) => {
        const item = itemOf(r.item);
        return {
          item_id: r.item_id,
          unit_price: Number(r.unit_price) || 0,
          name: item?.name ?? null,
          sku: item?.sku ?? null,
        };
      },
      DETAIL_ROWS_PER_PARENT,
    );
  }

  async setPrice(priceListId: string, itemId: string, unitPrice: number): Promise<void> {
    this.gate();
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new ServiceError('validation_error', 'Price must be ≥ 0.');
    }
    // Verify BOTH parents belong to this org before writing the join row —
    // RLS re-checks the price list, and the item check stops cross-org ids.
    const [{ data: pl }, { data: item }] = await Promise.all([
      this.ctx.supabase
        .from('price_lists')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', priceListId)
        .maybeSingle(),
      this.ctx.supabase
        .from('inventory_items')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', itemId)
        .is('deleted_at', null)
        .maybeSingle(),
    ]);
    if (!pl) throw new ServiceError('not_found', 'Price list not found');
    if (!item) throw new ServiceError('not_found', 'Item not found');
    const { error } = await this.ctx.supabase
      .from('price_list_items')
      .upsert(
        { price_list_id: priceListId, item_id: itemId, unit_price: unitPrice },
        { onConflict: 'price_list_id,item_id' },
      );
    if (error) throw new ServiceError('internal_error', error.message);
  }

  /**
   * removePrice, removeCatalogItem and removeUser read their parent (the
   * price list or the customer) in THIS organization first (S41), as the
   * matching set and add methods do. The child tables carry no organization
   * column of their own, so the parent read is what keeps the delete in the
   * active organization. A miss answers not_found and nothing is deleted.
   */
  async removePrice(priceListId: string, itemId: string): Promise<void> {
    this.gate();
    await readInActiveOrg(this.ctx, 'price_lists', priceListId, 'Price list not found');
    const { error } = await this.ctx.supabase
      .from('price_list_items')
      .delete()
      .eq('price_list_id', priceListId)
      .eq('item_id', itemId);
    if (error) throw new ServiceError('internal_error', error.message);
  }

  // ── Catalog allowlist ─────────────────────────────────────────────────────

  /** Catalog entries for every given customer, keyed by customer id (up to
   *  DETAIL_ROWS_PER_PARENT each), in one batched read. */
  async listCatalogByCustomer(
    customerIds: readonly string[],
  ): Promise<Record<string, CatalogEntryRow[]>> {
    this.gate();
    type Raw = { customer_id: string; item_id: string; item: unknown };
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<Raw>(
      customerIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('customer_catalog')
          .select('customer_id, item_id, item:inventory_items(name, sku)')
          .in('customer_id', batch)
          .order('customer_id')
          .order('item_id')
          .range(from, to),
    );
    return groupRows(
      customerIds,
      rows,
      (r) => r.customer_id,
      (r) => {
        const item = itemOf(r.item);
        return { item_id: r.item_id, name: item?.name ?? null, sku: item?.sku ?? null };
      },
      DETAIL_ROWS_PER_PARENT,
    );
  }

  async addCatalogItem(customerId: string, itemId: string): Promise<void> {
    this.gate();
    const [{ data: cust }, { data: item }] = await Promise.all([
      this.ctx.supabase
        .from('customers')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', customerId)
        .maybeSingle(),
      this.ctx.supabase
        .from('inventory_items')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', itemId)
        .is('deleted_at', null)
        .maybeSingle(),
    ]);
    if (!cust) throw new ServiceError('not_found', 'Customer not found');
    if (!item) throw new ServiceError('not_found', 'Item not found');
    const { error } = await this.ctx.supabase
      .from('customer_catalog')
      .upsert({ customer_id: customerId, item_id: itemId }, { onConflict: 'customer_id,item_id' });
    if (error) throw new ServiceError('internal_error', error.message);
  }

  async removeCatalogItem(customerId: string, itemId: string): Promise<void> {
    this.gate();
    await readInActiveOrg(this.ctx, 'customers', customerId, 'Customer not found');
    const { error } = await this.ctx.supabase
      .from('customer_catalog')
      .delete()
      .eq('customer_id', customerId)
      .eq('item_id', itemId);
    if (error) throw new ServiceError('internal_error', error.message);
  }

  // ── Portal users ──────────────────────────────────────────────────────────

  /** Portal users for every given customer, keyed by customer id, newest
   *  invite first, in one batched read. */
  async listUsersByCustomer(
    customerIds: readonly string[],
  ): Promise<Record<string, CustomerUserRow[]>> {
    this.gate();
    type Raw = CustomerUserRow & { customer_id: string };
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<Raw>(
      customerIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('customer_users')
          .select('customer_id, user_id, email, invited_at, accepted_at')
          .in('customer_id', batch)
          .order('customer_id')
          .order('invited_at', { ascending: false })
          .order('user_id')
          .range(from, to),
    );
    return groupRows(
      customerIds,
      rows,
      (r) => r.customer_id,
      (r) => ({
        user_id: r.user_id,
        email: r.email,
        invited_at: r.invited_at,
        accepted_at: r.accepted_at ?? null,
      }),
    );
  }

  /**
   * Invite a portal user by email: mints a magic link via admin.generateLink
   * (NEVER inviteUserByEmail — Supabase's built-in mailer is rate-capped, see
   * the auth-emails memory/f812bb4a) and sends it via Resend. Creates the auth
   * user when new; safe to re-run for an existing portal user (re-sends).
   */
  async inviteUser(customerId: string, email: string): Promise<void> {
    this.gate();
    await this.assertPlanAllows();
    const normalized = email.trim().toLowerCase();
    // SP-136: this used to be a hand-rolled `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`, a
    // looser rule than the core `emailSchema` (zod) every action schema in front
    // of this service parses with — it accepted 'j.doe@school.c',
    // 'john..smith@acme.com', '.lead@acme.com' and a 500-char local part that
    // the action layer refuses. Two rules meant the answer to "is this a valid
    // address?" depended on which door you came through. One rule now: the same
    // schema object, so a future caller without a zod-parsing action in front of
    // it cannot mint a magic link for an address the rest of the app rejects.
    // (emailSchema also lowercases + trims; we normalize first so a padded
    // '  A@b.com  ' is judged on the same string we go on to use.)
    if (!emailSchema.safeParse(normalized).success) {
      throw new ServiceError('validation_error', 'Enter a valid email address.');
    }
    // Never a dashboard member of THIS org — the two principals must not mix.
    const { data: customer } = await this.ctx.supabase
      .from('customers')
      .select('id, name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', customerId)
      .maybeSingle();
    if (!customer) throw new ServiceError('not_found', 'Customer not found');

    const admin = createAdminClient();
    const { data: memberHit } = await admin
      .from('organization_members')
      .select('user_id, user:user_profiles!user_id(email)')
      .eq('organization_id', this.ctx.organizationId);
    const memberEmails = new Set(
      (
        (memberHit ?? []) as Array<{
          user: { email: string | null } | { email: string | null }[] | null;
        }>
      )
        .map((m) => (Array.isArray(m.user) ? m.user[0] : m.user))
        .map((u) => (u?.email ?? '').toLowerCase())
        .filter(Boolean),
    );
    if (memberEmails.has(normalized)) {
      throw new ServiceError(
        'validation_error',
        'That email belongs to a team member of this organization — portal customers must use a separate account.',
      );
    }

    await assertInviteMailAllowed(this.ctx);

    // Mint the link: 'invite' creates a brand-new auth user; for an existing
    // user it fails, so fall back to 'magiclink'. generateLink's response
    // carries the (possibly just-created) auth user — no directory scan needed.
    let linkType: 'invite' | 'magiclink' = 'invite';
    let linkRes = await admin.auth.admin.generateLink({ type: 'invite', email: normalized });
    if (linkRes.error) {
      linkType = 'magiclink';
      linkRes = await admin.auth.admin.generateLink({ type: 'magiclink', email: normalized });
      if (linkRes.error) {
        throw new ServiceError(
          'internal_error',
          `Could not create the invite link: ${linkRes.error.message}`,
        );
      }
    }
    const hashedToken = linkRes.data?.properties?.hashed_token;
    const authUserId = linkRes.data?.user?.id;
    // The link names the account GoTrue made it for (`r`, docket S25), signed
    // with the link's own type. Built before the mapping row below, so a link
    // that cannot be signed (no key, or no usable id) leaves nothing behind.
    const confirmUrl = hashedToken
      ? confirmLinkUrl({
          tokenHash: hashedToken,
          type: linkType,
          next: '/portal',
          userId: authUserId,
          // The link names the customer it is for (docket S84): the id read
          // above inside the caller's organization.
          portalCustomerId: (customer as { id: string }).id,
        })
      : null;
    if (!hashedToken || !authUserId || !confirmUrl) {
      throw new ServiceError('internal_error', 'Invite link was empty.');
    }

    // Sender identity for the external es portal-invite: the portal
    // belongs to THIS org (the supplier), so the email is branded
    // "<Org> via StockPilot" and replies route to the inviting supplier
    // user (registry: "Replies go to the supplier"). Render-data reads
    // only — the minting above is untouched.
    const [{ data: orgRow }, { data: inviterProfile }] = await Promise.all([
      this.ctx.supabase
        .from('organizations')
        .select('name')
        .eq('id', this.ctx.organizationId)
        .maybeSingle(),
      this.ctx.supabase
        .from('user_profiles')
        .select('email')
        .eq('id', this.ctx.userId)
        .maybeSingle(),
    ]);
    const supplierOrg = (orgRow?.name as string | null) ?? 'StockPilot';

    const message = renderPortalInviteEmail({
      email: normalized,
      supplierOrg,
      customerOrg: (customer as { name: string }).name,
      portalUrl: confirmUrl,
      supplierReplyTo: (inviterProfile?.email as string | null) ?? null,
      appUrl: env.NEXT_PUBLIC_APP_URL,
    });
    const sent = await sendEmail({
      to: normalized,
      subject: message.subject,
      html: message.html,
      text: message.text,
      from: message.from,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    });
    // (Also fixes the old `if (!sent)` check — sendEmail returns an object,
    // so failures previously never threw.)
    if (!sent.ok) throw new ServiceError('internal_error', 'The invite email could not be sent.');

    // The mapping is written only now, after the provider accepted the email,
    // and by the server's own client (docket S84): a row is made only for an
    // account this workspace just invited, and no pending row is left behind
    // when no email went out. The customer was read in the caller's
    // organization above, and `customer.id` is what the write names. The
    // member's token holds no INSERT or UPDATE on this table (0568).
    const { error: mapErr } = await admin.from('customer_users').upsert(
      {
        customer_id: (customer as { id: string }).id,
        user_id: authUserId,
        email: normalized,
        invited_by: this.ctx.userId,
      },
      { onConflict: 'customer_id,user_id' },
    );
    if (mapErr) throw new ServiceError('internal_error', mapErr.message);

    await audit(
      {
        event: 'organization.updated',
        entityType: 'customer',
        entityId: customerId,
        extra: { action: 'portal_user_invited', email: normalized },
      },
      this.ctx,
    );
  }

  async removeUser(customerId: string, userId: string): Promise<void> {
    this.gate();
    await readInActiveOrg(this.ctx, 'customers', customerId, 'Customer not found');
    const { error } = await this.ctx.supabase
      .from('customer_users')
      .delete()
      .eq('customer_id', customerId)
      .eq('user_id', userId);
    if (error) throw new ServiceError('internal_error', error.message);
  }

  // ── Portal pricing mode ───────────────────────────────────────────────────

  /**
   * The plan a b2b_portal module row needs to be on: the registry's minimum
   * when it names one, else the lowest plan whose limits include the portal
   * (the plan `assertPlanAllows` above asks for).
   */
  private portalMinPlan(): PlanId {
    return (
      MODULE_REGISTRY.b2b_portal.minPlan ??
      PLAN_IDS.find((id) => PLANS[id].limits.b2bPortal) ??
      'business'
    );
  }

  /**
   * Refuse a write to the b2b_portal module row below its plan, with the
   * sentence the Modules switch gives, and by the same resolution
   * (lib/modules/module-plan.ts): the effective plan, or every module
   * included. The write rules on organization_modules judge the row a write
   * leaves behind, so a save that leaves the row on is a database refusal
   * below the plan; asked here first, the person reads which plan it needs
   * instead of the internal-error sentence. An organization row that cannot be
   * read allows nothing.
   */
  private async assertPlanCoversPortalRow(): Promise<void> {
    const { data } = await this.ctx.supabase
      .from('organizations')
      .select(
        'plan, access_tier, billing_arrangement, stripe_subscription_id, trial_ends_at, trial_tier, all_modules_comp',
      )
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    const minPlan = this.portalMinPlan();
    if (!planCoversModule(data as ModulePlanOrgRow | null, minPlan)) {
      throw new ServiceError(
        'forbidden',
        modulePlanRefusalMessage(MODULE_REGISTRY.b2b_portal.title, minPlan),
      );
    }
  }

  /**
   * Set how this org's portal treats money ('no_charge' | 'priced'), stored
   * in the b2b_portal module's organization_modules.settings jsonb under
   * `pricingMode` (resolvePortalPricingMode in @stockpilot/core reads it back
   * on the portal-facing side). MERGES into whatever settings already exist
   * on that row — a wholesale replace would wipe any other setting stored
   * there.
   *
   * OWNER/ADMIN, not merely customers:manage. Writing organization_modules is
   * `has_org_role(..., 'admin')` at the RLS layer (mig 0219), so a manager who
   * passed the customers:manage gate would sail through the app and then hit a
   * raw Postgres RLS error. Gate at the same altitude the database does —
   * mirrors setPoApprovalSettingsAction, the other module-settings writer.
   *
   * THE WRITE IS AN UPDATE OF THE ROW THAT IS ON, like every other module
   * settings save (setPoApprovalSettingsAction and its five siblings). It used
   * to be an insert-or-update that named only the settings: `tier` on that
   * table must be filled on every inserted row and has no default (mig 0144),
   * and the database checks the row proposed for insertion before it looks for
   * the existing one, so the statement was refused for every organization.
   *
   * It never adds a row and never switches the module on. An organization
   * with every module included passes the module gate without a row that is
   * on (lib/modules/effective-modules.ts); the customer side of the portal
   * opens on that row alone (services/portal.ts), so there the pricing mode
   * would steer nothing: the update matches no row, the save answers with
   * the module's turned-off sentence, and the Modules switch stays the one way
   * to turn the portal on.
   */
  async setPricingMode(mode: PortalPricingMode): Promise<void> {
    this.gate();
    if (this.ctx.role !== 'owner' && this.ctx.role !== 'admin') {
      throw new ServiceError(
        'forbidden',
        'Only owners and admins can change the portal pricing mode.',
      );
    }
    await this.assertPlanCoversPortalRow();

    const { data: existing, error: readError } = await this.ctx.supabase
      .from('organization_modules')
      .select('settings')
      .eq('organization_id', this.ctx.organizationId)
      .eq('module_id', 'b2b_portal')
      .maybeSingle();
    if (readError) throw new ServiceError('internal_error', readError.message);

    const prev = (existing as { settings?: unknown } | null)?.settings;
    const prevSettings = prev && typeof prev === 'object' ? (prev as Record<string, unknown>) : {};
    const nextSettings = { ...prevSettings, pricingMode: mode };

    // Only the row that is ON is written (the last filter). The statement
    // names the settings alone, so `enabled` and `tier` stay as they are, and
    // an update cannot add a row.
    const { data: updated, error } = await this.ctx.supabase
      .from('organization_modules')
      .update({ settings: nextSettings })
      .eq('organization_id', this.ctx.organizationId)
      .eq('module_id', 'b2b_portal')
      .eq('enabled', true)
      .select('module_id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // No row changed: the organization has no portal row that is on (none at
    // all, one that is off, or one switched off a moment ago). Nothing was
    // saved, so nothing is reported as saved or audited.
    if (!updated) {
      throw new ServiceError('module_disabled', moduleTurnedOffMessage('b2b_portal'));
    }

    // Whether an org shows its customers prices is a money-facing setting, so
    // it leaves a trail like every other module-settings change
    // (po_approval_threshold.updated is the precedent). before/after so the
    // log answers "who turned pricing on, and what was it before".
    await audit(
      {
        event: 'portal_pricing_mode.updated',
        entityType: 'organization_module',
        entityId: 'b2b_portal',
        before: { pricingMode: resolvePortalPricingMode(prev) },
        after: { pricingMode: mode },
      },
      this.ctx,
    );
  }
}
