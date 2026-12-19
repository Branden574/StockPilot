import 'server-only';

import { unstable_cache } from 'next/cache';

import { reportError } from '@/lib/error-reporter';
import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import {
  hasUnsafeStorageSegment,
  isValidStoragePath,
  orderAttachmentPathShape,
} from '@/lib/storage-path';
import { createAdminClient } from '@/lib/supabase/admin';
import { WAREHOUSE_ACCESS_REFUSED_COPY } from '@stockpilot/core';

import { assertCallerStillHolds } from './attachment-row-writer';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { withPhotoAddressReadSlot } from './lib/photo-address-read-gate';
import { withStorageSignSlot } from './lib/storage-sign-limiter';
import { verifyStoredDocumentOrDelete } from './upload-verification';

const BUCKET = 'order-attachments';

/**
 * Long-lived, CACHED signed URLs — same design as item-images.ts (sign 30d,
 * cache 25d). The old code minted fresh 1-hour URLs on every RSC render, so
 * the browser cache never hit: every order visit re-downloaded every proof
 * photo at full size (up to 15MB each). A stable URL per storage path makes
 * revisits free.
 *
 * Why service-role: signing a path is org-agnostic — authorization already
 * happened in list()'s RLS-scoped row select. THROWS on failure so
 * unstable_cache never persists a null for 25 days (recurring-bug pattern
 * #6); the wrappers below catch → null.
 */
const SIGNED_URL_TTL_SEC = 30 * 24 * 60 * 60;
const SIGNED_URL_CACHE_SEC = 25 * 24 * 60 * 60;

/**
 * Key of the full-size signer's entries.
 *
 * Stated key: unstable_cache keys an entry on the callback's COMPILED text plus
 * the key parts, and the bundler renames module-level names per chunk, so any
 * edit to this file (or to a module it imports that lands in the same chunk)
 * could silently move every stored entry. The callback states its own text:
 * its toString answers the constant, so the key is that constant in every chunk
 * and every build. It moves ONLY when the constant is bumped: change it only to
 * mean "drop every stored entry". The source pin in the test file asks the
 * question in the same commit as any edit to the callback.
 */
export const ORDER_ATTACHMENT_FULL_SIGNED_KEY = 'order-attachment-full-signed-v2';

/** Key of the thumbnail signer's entries; same rule as the full-size one. */
export const ORDER_ATTACHMENT_THUMB_SIGNED_KEY = 'order-attachment-thumb-signed-v3';

const signAttachmentFull = unstable_cache(
  Object.defineProperty(
  async (storagePath: string): Promise<string> => {
    const admin = createAdminClient();
    // Waits for a storage signing slot (storage-sign-limiter.ts).
    const { data, error } = await withStorageSignSlot(() =>
      admin.storage.from(BUCKET).createSignedUrl(storagePath, SIGNED_URL_TTL_SEC),
    );
    if (error || !data?.signedUrl) {
      throw new Error(`sign attachment failed: ${error?.message ?? 'no signedUrl'}`);
    }
    return data.signedUrl;
  },
  'toString',
  { value: () => ORDER_ATTACHMENT_FULL_SIGNED_KEY },
  ),
  [ORDER_ATTACHMENT_FULL_SIGNED_KEY],
  { revalidate: SIGNED_URL_CACHE_SEC, tags: ['order-attachment-signed-url'] },
);

/** ~400px grid variant via Supabase's server-side transform. resize:'contain'
 *  is EXPLICIT — the image fits within 400x400 with its aspect ratio intact.
 *  (A width-only transform was found to crop, which blew tiles up into
 *  unrecognizable close-ups on the order picker — never rely on the
 *  default.) Cached separately — transform params are part of the URL
 *  signature. */
const signAttachmentThumb = unstable_cache(
  Object.defineProperty(
  async (storagePath: string, width: number): Promise<string> => {
    const admin = createAdminClient();
    const { data, error } = await withStorageSignSlot(() =>
      admin.storage.from(BUCKET).createSignedUrl(storagePath, SIGNED_URL_TTL_SEC, {
        transform: { width, height: width, resize: 'contain' },
      }),
    );
    if (error || !data?.signedUrl) {
      throw new Error(`sign attachment thumb failed: ${error?.message ?? 'no signedUrl'}`);
    }
    return data.signedUrl;
  },
  'toString',
  { value: () => ORDER_ATTACHMENT_THUMB_SIGNED_KEY },
  ),
  // v3: the stated key. (v2 was the old explicit key part; v1 briefly cached
  // width-only implicit-crop variants.)
  [ORDER_ATTACHMENT_THUMB_SIGNED_KEY],
  { revalidate: SIGNED_URL_CACHE_SEC, tags: ['order-attachment-signed-url'] },
);

async function cachedFullUrl(storagePath: string): Promise<string | null> {
  try {
    // Reads of this kind run at most 64 at a time in one server process, shared with photo addresses (lib/photo-address-read-gate.ts).
    return await withPhotoAddressReadSlot(() => signAttachmentFull(storagePath));
  } catch (err) {
    console.warn(
      `[order-attachments] sign failed (${storagePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

async function cachedThumbUrl(storagePath: string, width: number): Promise<string | null> {
  try {
    // Reads of this kind run at most 64 at a time in one server process, shared with photo addresses (lib/photo-address-read-gate.ts).
    return await withPhotoAddressReadSlot(() => signAttachmentThumb(storagePath, width));
  } catch (err) {
    console.warn(
      `[order-attachments] thumb sign failed (${storagePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** Only raster images the transform pipeline can decode get a thumb request;
 *  HEIC/HEIF (iPhone) and non-images fall through to the full URL. */
export function attachmentWantsThumb(contentType: string | null): boolean {
  if (!contentType?.startsWith('image/')) return false;
  return !/heic|heif/i.test(contentType);
}

const GRID_THUMB_WIDTH = 400;

/**
 * Whether list() signs a stored row's path. The path is signed only when it
 * is under this organization's folder, contains no `?`, `#` or whitespace,
 * and passes the shared segment check (no empty, `.` or `..` segment, no
 * leading slash, `%`, `\` or control character). Any row is listed; a row
 * whose path fails this rule is listed without a link. Every path the web
 * panel and the phone mint (`{org}/{order}/{uuid}.{ext}`,
 * `{org}/{order}/{base36}.{ext}`) passes.
 */
export function isSignableAttachmentPath(storagePath: unknown, organizationId: string): boolean {
  if (typeof storagePath !== 'string') return false;
  if (!storagePath.startsWith(`${organizationId}/`)) return false;
  if (/[?#\s]/.test(storagePath)) return false;
  return !hasUnsafeStorageSegment(storagePath);
}

/** Row ids already reported as unsignable by this server instance, so each is
 *  reported once rather than on every render. */
const reportedUnsignableRows = new Set<string>();

function reportUnsignableRow(rowId: string, organizationId: string): void {
  if (reportedUnsignableRows.has(rowId)) return;
  reportedUnsignableRows.add(rowId);
  // The id and organization only: never the stored path itself.
  void reportError(
    new Error('Order attachment listed without a link: its stored path is not signable'),
    {
      tag: 'order-attachments.unsignable-path',
      level: 'warning',
      organizationId,
      extra: { attachmentId: rowId },
    },
  );
}

/** Statuses where proof-of-delivery attachments are allowed: from the
 *  moment an order is staged / out for delivery through completed. */
export const ATTACHABLE_ORDER_STATUSES = [
  'staged_for_pickup',
  'staged_for_delivery',
  'in_transit',
  'signature_requested',
  'completed',
] as const;

export type OrderAttachmentKind = 'signature' | 'dropoff_photo' | 'location' | 'other';

export interface OrderAttachment {
  id: string;
  orderRequestId: string;
  storagePath: string;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  kind: OrderAttachmentKind;
  uploadedBy: string | null;
  createdAt: string;
  /** Long-lived signed URL to the ORIGINAL (open/download). Null if signing failed. */
  url: string | null;
  /** ~400px grid variant for image attachments; falls back to `url` when the
   *  transform isn't applicable (HEIC, PDFs) or signing failed. */
  thumbUrl: string | null;
}

export class OrderAttachmentsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser(): Promise<OrderAttachmentsService> {
    return new OrderAttachmentsService(await withContext());
  }

  async list(orderRequestId: string): Promise<OrderAttachment[]> {
    const { data, error } = await this.ctx.supabase
      .from('order_request_attachments')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('order_request_id', orderRequestId)
      .order('created_at', { ascending: false });
    if (error) throw new ServiceError('internal_error', error.message);

    const rows = (data ?? []) as Array<Record<string, unknown>>;

    // Sign per path through the 25-day cache: same URL every render, so the
    // browser (and any CDN) can actually cache the bytes. Thumb + full sign
    // in parallel per row; a failed thumb falls back to the full URL.
    return Promise.all(
      rows.map(async (r) => {
        const storagePath = r.storage_path as string;
        const contentType = (r.content_type as string | null) ?? null;
        // A path that is not signable is listed without a link (and reported
        // once) instead of being handed to the service-role signer.
        const signable = isSignableAttachmentPath(storagePath, this.ctx.organizationId);
        if (!signable) reportUnsignableRow(r.id as string, this.ctx.organizationId);
        const [url, thumb] = signable
          ? await Promise.all([
              cachedFullUrl(storagePath),
              attachmentWantsThumb(contentType)
                ? cachedThumbUrl(storagePath, GRID_THUMB_WIDTH)
                : Promise.resolve(null),
            ])
          : [null, null];
        return {
          id: r.id as string,
          orderRequestId: r.order_request_id as string,
          storagePath,
          fileName: (r.file_name as string | null) ?? null,
          contentType,
          sizeBytes: (r.size_bytes as number | null) ?? null,
          kind: ((r.kind as string | null) ?? 'other') as OrderAttachmentKind,
          uploadedBy: (r.uploaded_by as string | null) ?? null,
          createdAt: r.created_at as string,
          url,
          thumbUrl: thumb ?? url,
        };
      }),
    );
  }

  /**
   * The row is written by the server, with the service-role client, after the
   * server's own checks (the database's insert rule, "order_request_attachments
   * manager insert" 0576, plus the session rule aal2_gate 0599, no longer runs
   * for it). Each term of the rule and the line that asks it:
   *
   *   1. the member holds orders:approve: assertPermission below (it gives the
   *      authenticator answer first, mfaGateError, which is aal2_gate's term),
   *      and again of the database right before the write
   *      (assertCallerStillHolds), which is where the account being accepted,
   *      not disabled and not on an ended act-as seat is asked fresh;
   *   2. the Orders module is on: assertModuleEnabled;
   *   3. the order is the organization's and one the caller may read, in one of
   *      ATTACHABLE_ORDER_STATUSES: readAttachableOrder, before the file is
   *      verified and again right before the write;
   *   4. the member may write in the order's warehouse: assertWarehouseAccess,
   *      and again of the database right before the write (writeAccessStillHeld);
   *   5. the first part of the path is the organization, the second is the
   *      order, the third is a file name of the rule's pattern: the one
   *      orderAttachmentPathShape (kept equal to the rule by
   *      storage-path.order-attachments-db-rule.guard.test.ts); the table's
   *      storage_path_safe check and its unique path index still run besides;
   *   6. the stored file exists in the bucket and the caller may read it: the
   *      file is verified (verifyStoredDocumentOrDelete reads it and refuses a
   *      missing one), and the caller holds orders:approve in an organization
   *      they are a member of (term 1), which is what the rule's file-read
   *      function asks of a file no row names yet; a file a row already names
   *      is refused by the verification and by the unique path index;
   *   7. the row's uploader is the caller: written from the context below and
   *      never from the input. Every other column is the input's or the
   *      table's own default (id, created_at); the table has no trigger.
   */
  async add(input: {
    orderRequestId: string;
    storagePath: string;
    fileName: string | null;
    contentType: string | null;
    sizeBytes: number | null;
    kind: OrderAttachmentKind;
  }): Promise<{ id: string }> {
    // assertPermission gives the authenticator answer first (mfaGateError).
    assertPermission(this.ctx, 'orders:approve');
    assertModuleEnabled(this.ctx, 'orders');
    // The order must belong to this org and be in an attachable status.
    const order = await this.readAttachableOrder(input.orderRequestId);
    await assertWarehouseAccess(order.warehouse_id, 'write', this.ctx);
    // HI-8: the uploaded object must match EXACTLY the path the uploader
    // mints — `{org}/{orderRequestId}/{file}`. This was a
    // `startsWith(`${orgId}/`)` prefix check, which is satisfied by
    // `${orgId}/../../item-images/<victim-org>/<victim-item>/cover.jpg`:
    // @supabase/storage-js interpolates the path into a fetch() URL and the
    // WHATWG parser resolves `..` before the request leaves Node, so the
    // prefix held while the path escaped the org folder AND the bucket, and
    // came back as a signed URL RLS never saw. Pinning the ORDER id as well
    // as the org id is new — the prefix check let a manager file order A's
    // attachment row against order B's uploaded delivery proof.
    if (
      !isValidStoragePath(
        input.storagePath,
        orderAttachmentPathShape(this.ctx.organizationId, input.orderRequestId),
      )
    ) {
      throw new ServiceError('validation_error', 'Invalid storage path.');
    }

    // ═══ VERIFY THE BYTES, AND THEN VERIFY WHAT THEY DO ═══
    //
    // order-attachments-panel.tsx uploads client-direct with
    // `contentType: file.type`, and the bucket's allowed_mime_types only
    // validates that client-sent header. Delivery proof and signed paperwork
    // are later signed and rendered, so an unverified object here is a payload
    // host on our own storage origin.
    //
    // The shared gate sniffs the leading bytes AND scans the whole object for
    // active content. On either failure it REMOVES the object and throws, so
    // no row is written pointing at something we did not verify.
    const sniffed = await verifyStoredDocumentOrDelete(this.ctx, BUCKET, input.storagePath);

    // The file took a moment to check: the caller, the order and the warehouse
    // are asked again, as the caller, right before the write (terms 1, 3, 4).
    const current = await this.readAttachableOrder(input.orderRequestId);
    await assertCallerStillHolds(this.ctx, 'orders:approve');
    await this.writeAccessStillHeld(current.warehouse_id);

    // The service-role client: this table's rows are written only here.
    const { data, error } = await createAdminClient()
      .from('order_request_attachments')
      .insert({
        organization_id: this.ctx.organizationId,
        order_request_id: input.orderRequestId,
        storage_path: input.storagePath,
        file_name: input.fileName,
        // The SNIFFED mime, never the declared one.
        content_type: sniffed.mime,
        size_bytes: input.sizeBytes,
        kind: input.kind,
        uploaded_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    return { id: (data as { id: string }).id };
  }

  /** The order, read as the caller in their organization, when it is in a status that takes files. */
  private async readAttachableOrder(orderRequestId: string): Promise<{ status: string; warehouse_id: string }> {
    const { data: order, error: oErr } = await this.ctx.supabase
      .from('order_requests')
      .select('id, status, warehouse_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', orderRequestId)
      .maybeSingle();
    if (oErr) throw new ServiceError('internal_error', oErr.message);
    if (!order) throw new ServiceError('not_found', 'Order not found.');
    const row = order as { status: string; warehouse_id: string };
    if (!ATTACHABLE_ORDER_STATUSES.includes(row.status as (typeof ATTACHABLE_ORDER_STATUSES)[number])) {
      throw new ServiceError(
        'validation_error',
        'Attachments can only be added once the order is out for delivery or completed.',
      );
    }
    return row;
  }

  /** The database's own answer for the caller's write access to the warehouse, the function the rule used. */
  private async writeAccessStillHeld(warehouseId: string): Promise<void> {
    const { data, error } = await this.ctx.supabase.rpc('user_can_access_warehouse', {
      p_user_id: this.ctx.userId,
      p_warehouse_id: warehouseId,
      p_op: 'write',
    });
    if (error) throw new ServiceError('internal_error', error.message);
    if (data !== true) throw new ForbiddenError(WAREHOUSE_ACCESS_REFUSED_COPY);
  }

  async remove(attachmentId: string): Promise<void> {
    // The same rule as add(): the Orders module, orders:approve, and write
    // access to the order's warehouse (the database's delete rule, 0576).
    // assertPermission gives the authenticator answer first (mfaGateError).
    assertPermission(this.ctx, 'orders:approve');
    assertModuleEnabled(this.ctx, 'orders');
    const { data: row, error } = await this.ctx.supabase
      .from('order_request_attachments')
      .select('id, storage_path, order_request_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', attachmentId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Attachment not found.');
    const { data: order, error: oErr } = await this.ctx.supabase
      .from('order_requests')
      .select('id, warehouse_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', (row as { order_request_id: string }).order_request_id)
      .maybeSingle();
    if (oErr) throw new ServiceError('internal_error', oErr.message);
    if (!order) throw new ServiceError('not_found', 'Attachment not found.');
    await assertWarehouseAccess((order as { warehouse_id: string }).warehouse_id, 'write', this.ctx);

    // Remove the stored object (best-effort) then the metadata row.
    const storagePath = (row as { storage_path: string }).storage_path;
    await this.ctx.supabase.storage.from(BUCKET).remove([storagePath]);
    // The deleted row is asked back: a filtered delete that matches no row is
    // not an error, so only the returned row proves the attachment was removed.
    const { data: gone, error: dErr } = await this.ctx.supabase
      .from('order_request_attachments')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', attachmentId)
      .select('id')
      .maybeSingle();
    if (dErr) throw new ServiceError('internal_error', dErr.message);
    if (!gone) throw new ServiceError('not_found', 'Attachment not found.');
  }
}
