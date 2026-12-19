import 'server-only';

import { can, isManagerOrAbove, type Permission, type Role } from '@stockpilot/core';

import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { sha256Hex } from '@/lib/token-hash';
import { mfaGateError } from '@/server/services/context';

/**
 * ORDER SECRETS (migrations 0389 and 0392, slices B and C).
 *
 * Every order bearer secret used to sit raw on `order_requests`, which every
 * member of the organization reads (RLS `is_org_member`, column SELECT on
 * every column, the realtime publication, GET /api/v1/orders/[id]). Now:
 *
 *   - a signature token is minted by `generate_order_packing_slips` (0389):
 *     the raw token goes to `order_request_secrets` (service-only: no grant
 *     to anon or authenticated, never published) and the order column holds
 *     `sha256(raw)` as 64 lowercase hex, the same digest `sha256Hex` makes;
 *   - a return token is minted by `order_return_token_ensure` into the side
 *     table, and the public submit writes its track token there.
 *
 * 0392 (slice C) finished the move for everything older: every raw signature
 * token left in the order column was replaced by its digest (the ones that
 * can still be signed were copied to the side table first), and the return
 * and track tokens moved to the side table with the same values, so the
 * order columns are null. So every reader here reads the side table only, a
 * value that equals the order column is always a digest, and nothing falls
 * back to an order column any more (plan section 6.4: B's legacy branches are
 * gone).
 *
 * Every function takes the ADMIN client (service_role): nothing else can
 * read `order_request_secrets`. None of them logs, returns to a member, or
 * reports a raw token.
 */

/** The slice of a Supabase client these reads use (the admin client). */
export interface SecretsClient {
  from(table: string): unknown;
}

interface SelectChain {
  select(columns: string): SelectChain;
  eq(column: string, value: string): SelectChain;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
}

/** The admin client's rpc(), for the lookups that must POST (RX-4, docket S21). */
interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** A canonical uuid: the shape of every return token (order_request_secrets.return_token is uuid). */
const RETURN_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `signature_token` named as a column of its own in a select list. */
const SIGNATURE_TOKEN_COLUMN_RE = /(^|[\s,])signature_token(?=$|[\s,])/;

/**
 * Hand-overs one signed-in member may record per hour through the sign
 * route's member path (R4: 60; the busiest organization recorded at most 3 in
 * any hour and 6 in a day, and a pickup day can bunch them). Keyed by the
 * member, so nobody else can use it up.
 */
export const MEMBER_SIGN_LIMIT_PER_HOUR = 60;

/**
 * Attempts per hour on one signature LINK (the raw token of a printed QR or
 * the panel's link), keyed by the hash of the presented value. Applied only
 * once the token matched as a link: the member path (a digest, which every
 * member reads) never counts against it, so a member who cannot hand the
 * order over cannot lock the entitled phones out (desk check F3).
 */
export const LINK_SIGN_LIMIT_PER_HOUR = 10;

/** 64 hex characters: the shape of every signature token and digest. */
export const SIGNATURE_TOKEN_RE = /^[0-9a-f]{64}$/i;

export interface OrderSecrets {
  signatureToken: string | null;
  returnToken: string | null;
  publicTrackToken: string | null;
  signatureDataUrl: string | null;
}

/**
 * The order's side-table row. `ok: false` when the read failed (the caller
 * decides how to fail: closed for a signature, column fallback for a link that
 * was already emailed); `secrets: null` when the order has no side row.
 */
export async function readOrderSecrets(
  admin: SecretsClient,
  orderId: string,
): Promise<{ ok: true; secrets: OrderSecrets | null } | { ok: false }> {
  try {
    const { data, error } = await (admin.from('order_request_secrets') as SelectChain)
      .select('signature_token, return_token, public_track_token, signature_data_url')
      .eq('order_request_id', orderId)
      .maybeSingle();
    if (error) return { ok: false };
    if (!data) return { ok: true, secrets: null };
    const r = data as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
    return {
      ok: true,
      secrets: {
        signatureToken: str(r.signature_token),
        returnToken: str(r.return_token),
        publicTrackToken: str(r.public_track_token),
        signatureDataUrl: str(r.signature_data_url),
      },
    };
  } catch {
    return { ok: false };
  }
}

/** True when `raw` is the preimage of the order column's digest. */
export function sideTokenIsLive(sideRaw: string | null, column: string | null): boolean {
  return Boolean(sideRaw && column && sha256Hex(sideRaw) === column);
}

/**
 * The raw signature token to put in a link or a QR for an order whose column
 * holds `column`: the side token, when its digest is the column. Null when
 * the order has none (cleared by reopen or resume, never minted), when the
 * side token is stale (its digest is not the column), or when the side table
 * could not be read: the order column is a digest and is never put in a
 * link (the sign page would ask for a session). Since 0392 there is no raw
 * column to fall back to.
 */
export async function signatureLinkToken(
  admin: SecretsClient,
  orderId: string,
  column: string | null,
): Promise<string | null> {
  if (!column) return null;
  const read = await readOrderSecrets(admin, orderId);
  if (!read.ok) return null;
  const sideRaw = read.secrets?.signatureToken ?? null;
  return sideTokenIsLive(sideRaw, column) ? sideRaw : null;
}

/**
 * How a presented signature token reached its order:
 *   - `link`: sha256(presented) is the column. The presented value is the
 *     raw token from a printed QR or the panel's link (minted by
 *     generate_order_packing_slips, or before 0389 and hashed in place by
 *     0392).
 *   - `member`: the presented value IS the column, so it is a DIGEST, which
 *     every member reads (installed phones post it with their bearer). It
 *     completes the hand-over only for an entitled signed-in member (the
 *     caller checks). Since 0392 every column is a digest, so there is no
 *     third case: B's `legacy_link` (a raw column accepted with no session)
 *     is gone.
 * The digest passed to confirm_order_signature is always the column value.
 */
export type SignatureTokenVia = 'link' | 'member';

export interface SignatureTokenMatch<Row> {
  via: SignatureTokenVia;
  order: Row;
  /** The column value: what confirm_order_signature compares against. */
  columnToken: string;
}

/**
 * Resolve a presented signature token to its order through the admin client.
 * `columns` must include `id`. Null when nothing matches (or a lookup failed:
 * the caller answers its one not-found).
 *
 * Docket S21 (migration 0516): the presented value is asked about through the
 * service-role function order_for_signature_token with .rpc(), a POST, so it
 * travels in the request body and never in a PostgREST query string the API
 * gateway logs. That holds for a raw link token and for the digest a member's
 * phone posts alike, and the value's sha256 is never a filter either. The
 * function answers the order's id and how the value matched; the order is
 * then read by that id, and it is a match only while its column is still the
 * token the lookup matched (a reopen or a new mint in between is no match).
 * A lookup that fails is no match: nothing is asked a second way. A failure
 * (as opposed to "no such order") is also reported, so a lookup that cannot
 * be made is seen: the report names the step and the error's code, never its
 * text, the presented value or the value's sha256.
 */
export async function resolveSignatureToken<Row extends { id: string }>(
  admin: SecretsClient,
  presented: string,
  columns: string,
): Promise<SignatureTokenMatch<Row> | null> {
  if (!SIGNATURE_TOKEN_RE.test(presented)) return null;

  let found: { orderId: string; via: SignatureTokenVia } | null;
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_for_signature_token', {
      p_token: presented,
    });
    if (error) {
      reportSignatureLookupFailure('lookup', errorCode(error));
      return null;
    }
    found = signatureLookupAnswer(data);
    // null is the function's "no such order"; anything else it cannot answer.
    if (!found && data !== null && data !== undefined) reportSignatureLookupFailure('lookup', 'malformed_answer');
  } catch {
    reportSignatureLookupFailure('lookup', 'threw');
    return null;
  }
  if (!found) return null;

  // What the order's column must hold for this match: the sha256 of a link's
  // raw token, or the presented value itself on the member path.
  const columnToken = found.via === 'link' ? sha256Hex(presented) : presented;
  const callerAskedForColumn = SIGNATURE_TOKEN_COLUMN_RE.test(columns);
  const byId = await (admin.from('order_requests') as SelectChain)
    .select(callerAskedForColumn ? columns : `${columns}, signature_token`)
    .eq('id', found.orderId)
    .maybeSingle();
  if (byId.error) {
    reportSignatureLookupFailure('order_read', errorCode(byId.error));
    return null;
  }
  if (!byId.data) return null;
  const { signature_token: column, ...asked } = byId.data as Record<string, unknown>;
  if (column !== columnToken) return null;
  const order = callerAskedForColumn ? { ...asked, signature_token: column } : asked;
  return { via: found.via, order: order as unknown as Row, columnToken };
}

/**
 * Report that the signature lookup could not be made. A fixed message, a fixed
 * tag, the step and a code: nothing of the error's text (it can quote a
 * request) and nothing of the presented value.
 */
function reportSignatureLookupFailure(step: 'lookup' | 'order_read', code: string): void {
  void reportError(new Error('order signature lookup failed'), {
    tag: 'orders.signature_lookup',
    level: 'error',
    extra: { step, code },
  });
}

/** A PostgREST or Postgres error code (PGRST202, 42501), or 'unknown' for anything that is not a short plain code. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,12}$/.test(code) ? code : 'unknown';
}

/** order_for_signature_token's answer, or null for anything else (no match). */
function signatureLookupAnswer(data: unknown): { orderId: string; via: SignatureTokenVia } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const { orderId, via } = data as { orderId?: unknown; via?: unknown };
  if (typeof orderId !== 'string' || orderId.length === 0) return null;
  if (via !== 'link' && via !== 'member') return null;
  return { orderId, via };
}

/**
 * The hand-over AUDIENCE by role: the union of today's audiences, so no
 * installed phone loses its button: effective `orders:approve` (the web
 * actions panel and the signature route's gate; the phone shows the button by
 * manager rank, and every manager holds orders:approve unless an override
 * revoked it, which production has none of) or the order's assigned delivery
 * driver. The signature IMAGE route uses it as is. Every surface that hands
 * the order over uses handOverAllowed / mayHandOverOrder below, which add the
 * mint's warehouse rule for an approver below manager rank.
 */
export function isHandOverEntitled(
  ctx: HandOverCaller,
  order: { assigned_delivery_user_id: string | null },
): boolean {
  if (can(ctx, 'orders:approve')) return true;
  return isAssignedDriver(ctx, order);
}

type HandOverCaller = {
  readonly userId: string;
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
};

function isAssignedDriver(ctx: HandOverCaller, order: { assigned_delivery_user_id: string | null }): boolean {
  return order.assigned_delivery_user_id != null && order.assigned_delivery_user_id === ctx.userId;
}

/** The slice of the caller's warehouse access the hand-over rule reads. */
export interface HandOverWarehouseAccess {
  hasAllAccess: boolean;
  writableIds: readonly string[];
}

/**
 * Does an approver need their warehouse access read before the hand-over
 * rule can answer? Only one whose role does not decide it: not the assigned
 * driver, holding orders:approve, not a viewer, below manager rank.
 */
function handOverNeedsWarehouseAccess(ctx: HandOverCaller, order: { assigned_delivery_user_id: string | null }): boolean {
  return (
    !isAssignedDriver(ctx, order) &&
    can(ctx, 'orders:approve') &&
    ctx.role !== 'viewer' &&
    !isManagerOrAbove(ctx.role)
  );
}

/**
 * May this signed-in member HAND THE ORDER OVER: complete it through the sign
 * route's member path, get the warehouse slip whose QR completes it, or get
 * the order page's raw link? isHandOverEntitled, plus the warehouse rule the
 * mint applies (generate_order_packing_slips: user_can_access_inventory(uid,
 * warehouse, null, 'write')), so nobody can hand over an order they could not
 * have prepared (review finding 1):
 *   - the order's assigned delivery driver (a manager put them on it), as
 *     before, with no warehouse rule;
 *   - an approver (effective orders:approve) of manager rank: the role gives
 *     every warehouse (roleSeesEveryWarehouse; the SQL helper agrees);
 *   - any other approver only with write access to the order's warehouse:
 *     never a viewer, else the all-warehouses flag or the warehouse among
 *     their writable ones (assertWarehouseAccess 'write', as the needed-by
 *     change applies it). `access` null (not read, or a read that failed)
 *     and an order with no warehouse are no access.
 * Pure, so every surface applies one rule; mayHandOverOrder reads `access`.
 * The signature IMAGE route keeps isHandOverEntitled: an image completes
 * nothing, and its audience is unchanged since before 0389.
 */
export function handOverAllowed(
  ctx: HandOverCaller,
  order: { assigned_delivery_user_id: string | null; warehouse_id: string | null },
  access: HandOverWarehouseAccess | null,
): boolean {
  if (isAssignedDriver(ctx, order)) return true;
  if (!can(ctx, 'orders:approve')) return false;
  if (ctx.role === 'viewer') return false;
  if (isManagerOrAbove(ctx.role)) return true;
  if (!access || !order.warehouse_id) return false;
  return access.hasAllAccess || access.writableIds.includes(order.warehouse_id);
}

/**
 * handOverAllowed with the caller's warehouse access read through their own
 * client (getWarehouseAccess, request-cached), only when the role does not
 * decide. A read that throws is no access.
 */
export async function mayHandOverOrder(
  ctx: HandOverCaller & WarehouseAccessCtx,
  order: { assigned_delivery_user_id: string | null; warehouse_id: string | null },
): Promise<boolean> {
  let access: HandOverWarehouseAccess | null = null;
  if (handOverNeedsWarehouseAccess(ctx, order)) {
    try {
      access = await getWarehouseAccess(ctx);
    } catch {
      access = null;
    }
  }
  return handOverAllowed(ctx, order, access);
}

type WarehouseAccessCtx = NonNullable<Parameters<typeof getWarehouseAccess>[0]>;

/**
 * The MFA step-up that stands between an entitled member and the order's RAW
 * hand-over link (desk check F2). The sign route's member path answers an
 * entitled member whose session needs a step-up with 403 (R3); the order
 * page's link and the warehouse slip's QR hand over the same order with no
 * session at all, so they follow the same rule `assertPermission` applies to
 * every privileged action: MFA required and not satisfied means no raw link.
 * Null when nothing is in the way; else the reason and the shared words.
 */
export function handOverMfaBlock(ctx: {
  readonly mfaRequired: boolean;
  readonly mfaSatisfied: boolean;
  readonly mfaEnrolled?: boolean;
}): { reason: 'aal2_required' | 'mfa_required'; message: string } | null {
  if (!ctx.mfaRequired || ctx.mfaSatisfied) return null;
  const gate = mfaGateError({ mfaEnrolled: ctx.mfaEnrolled });
  const reason = gate.details?.reason === 'mfa_required' ? 'mfa_required' : 'aal2_required';
  return { reason, message: gate.message };
}

/**
 * The panel's words when the Collect signature link is held back for MFA:
 * what to do, in the panel's own terms (the gate's words name no action).
 */
export function handOverMfaPanelMessage(reason: 'aal2_required' | 'mfa_required'): string {
  return reason === 'mfa_required'
    ? 'Set up multi-factor authentication in Settings to collect a signature.'
    : 'Re-authenticate with MFA to collect a signature.';
}

/** The statuses an order can be signed for at (confirm_order_signature's). */
export const SIGNABLE_STATUSES: readonly string[] = ['staged_for_pickup', 'in_transit'];

/**
 * Does the order page hand the actions panel a "Collect signature" link? Only
 * while the order can be signed, only when the panel shows, only for someone
 * who may hand it over, only when no MFA step-up is outstanding (F2:
 * handOverMfaBlock), and only when a token was minted (the page then reads
 * the raw one with signatureLinkToken). Pure, so the page's rule is testable.
 */
export function handOverLinkWanted(v: {
  showActionsPanel: boolean;
  viewerMayHandOver: boolean;
  mfaBlocked: boolean;
  status: string;
  signatureTokenColumn: string | null;
}): boolean {
  return (
    v.showActionsPanel &&
    v.viewerMayHandOver &&
    !v.mfaBlocked &&
    SIGNABLE_STATUSES.includes(v.status) &&
    v.signatureTokenColumn !== null
  );
}

/**
 * Did the order capture a signature IMAGE (drives the panel's "View
 * signature")? A digital hand-over always did; the method says so even once
 * 0414 moves the image off the order row. A paper signature has no image.
 */
export function hasCapturedSignature(row: {
  signature_method?: string | null;
  signature_data_url?: string | null;
}): boolean {
  return row.signature_method === 'digital' || Boolean(row.signature_data_url);
}

/**
 * The order's return token for a link (the requester's /returns/request
 * link): the live code, a new one when the code is no longer live (a link
 * stops opening 90 days after it was issued, unless a return on the order is
 * open; 0552), or null when the order has no code or the call failed (the
 * link is then left out). Asked through order_return_token_fresh with .rpc(),
 * a POST; it never mints a code for an order that has none. The order column
 * is null since 0392.
 */
export async function resolveReturnToken(admin: SecretsClient, orderId: string): Promise<string | null> {
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_return_token_fresh', {
      p_order_id: orderId,
    });
    if (error || typeof data !== 'string' || !RETURN_TOKEN_RE.test(data)) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Creates the order's return link code when it has none (the tracking page,
 * for an order that was handed over): asked through order_return_token_ensure
 * with .rpc(), a POST. The function returns a live code unchanged and never
 * replaces one, sends nothing and claims no marker (0389, 0552). Null when the
 * call failed or answered with anything but a code (the link is then left out).
 * Callers ask only after every gate on who may see the link has passed.
 */
export async function ensureReturnToken(admin: SecretsClient, orderId: string): Promise<string | null> {
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_return_token_ensure', {
      p_order_id: orderId,
    });
    if (error || typeof data !== 'string' || !RETURN_TOKEN_RE.test(data)) return null;
    return data;
  } catch {
    return null;
  }
}

/** The order's public track token: the side table's (the column is null since 0392). */
export async function resolveTrackToken(admin: SecretsClient, orderId: string): Promise<string | null> {
  const read = await readOrderSecrets(admin, orderId);
  return read.ok ? (read.secrets?.publicTrackToken ?? null) : null;
}

/**
 * The order a requester return token opens (every return token lives in the
 * service-only order_request_secrets since 0392). Returns RX-4 (0397; RX-3
 * security review, finding 1): asked through the service-role function
 * order_id_for_return_token with .rpc(), a POST, so the raw token travels in
 * the request body and never in a PostgREST query string the API gateway
 * logs. Null when none matches, the token is not a uuid (nothing is asked),
 * or the call failed.
 */
export async function orderIdForReturnToken(
  admin: SecretsClient,
  token: string,
): Promise<string | null> {
  if (!RETURN_TOKEN_RE.test(token)) return null;
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_id_for_return_token', { p_token: token });
    if (error || typeof data !== 'string') return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * The order a return code belongs to, whether or not the link still opens
 * (0552): only the new-link request asks, so it can count that order's
 * requests before anything is issued. Null for an unknown code, a value that
 * is not a uuid (nothing is asked) or a failed call.
 */
export async function orderIdForAnyReturnToken(
  admin: SecretsClient,
  token: string,
): Promise<string | null> {
  if (!RETURN_TOKEN_RE.test(token)) return null;
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_id_for_any_return_token', {
      p_token: token,
    });
    if (error || typeof data !== 'string') return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * The code to email for a new-link request made with this code (0552): the
 * live code unchanged, or, for a code that is no longer live, a new one (the
 * old one then opens nothing). Null for an unknown code or a failed call.
 */
export async function renewReturnLink(admin: SecretsClient, token: string): Promise<string | null> {
  if (!RETURN_TOKEN_RE.test(token)) return null;
  try {
    const { data, error } = await (admin as unknown as RpcClient).rpc('order_return_link_renew', {
      p_token: token,
    });
    if (error || typeof data !== 'string' || !RETURN_TOKEN_RE.test(data)) return null;
    return data;
  } catch {
    return null;
  }
}
