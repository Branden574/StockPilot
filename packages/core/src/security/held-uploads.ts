/**
 * HELD FILES (part 6 of the security tools, stage 6b): the pure half.
 *
 * A stored upload the app's own file checks refused is kept for a while in a
 * private bucket only the server can read (`held-uploads`, migration 0483),
 * listed for the platform owner in the console, and removed by the
 * retention job within about 30 days.
 * This module holds what the website and its tests share and what does no
 * I/O: the twelve stored surfaces and their buckets, the strict form an
 * original key must have to be kept (a copy of 0483's _held_upload_key_ok,
 * pinned by held-uploads.parity.test.ts), the limits, the console's words,
 * and the readers that check the database's answers against the contract's
 * shape (a key this build does not read is ignored; a key it reads, missing
 * or of another type, is a failed read).
 *
 * Never a file name, a path an uploader typed, or a byte of a file: the
 * database keeps none, and nothing here reads one.
 */

/** The twelve surfaces whose objects reach storage before the check (0483's _held_upload_bucket_of). */
export const HELD_UPLOAD_SURFACES = [
  'item_photo',
  'item_photo_thumb',
  'avatar',
  'org_logo',
  'support_screenshot',
  'maintenance_photo',
  'exception_evidence',
  'procedure_video',
  'procedure_poster',
  'po_import_file',
  'po_attachment',
  'order_attachment',
] as const;
export type HeldUploadSurface = (typeof HELD_UPLOAD_SURFACES)[number];

export function isHeldUploadSurface(value: unknown): value is HeldUploadSurface {
  return typeof value === 'string' && (HELD_UPLOAD_SURFACES as readonly string[]).includes(value);
}

/** The bucket each surface's objects live in. */
export const HELD_UPLOAD_BUCKET_OF: Readonly<Record<HeldUploadSurface, string>> = {
  item_photo: 'item-images',
  item_photo_thumb: 'item-images',
  avatar: 'user-avatars',
  org_logo: 'org-logos',
  support_screenshot: 'support-attachments',
  maintenance_photo: 'maintenance-photos',
  exception_evidence: 'exception-evidence',
  procedure_video: 'procedure-videos',
  procedure_poster: 'procedure-videos',
  po_import_file: 'po-imports',
  po_attachment: 'po-attachments',
  order_attachment: 'order-attachments',
};

/** The private bucket of the held copies: only the service role reads or writes it. */
export const HELD_UPLOADS_BUCKET = 'held-uploads';

/** The one content type a held copy is written with (the bucket allows no other). */
export const HELD_UPLOAD_CONTENT_TYPE = 'application/octet-stream';

/** The kinds a hold may name: the upload check's kinds, or unknown when the bytes are none of them. */
export const HELD_UPLOAD_KINDS = [
  'png',
  'jpeg',
  'webp',
  'avif',
  'heic',
  'pdf',
  'mp4',
  'quicktime',
  'webm',
  'docx',
  'xlsx',
  'text',
  'unknown',
] as const;
export type HeldUploadKind = (typeof HELD_UPLOAD_KINDS)[number];

/** The verdicts a file is held for: the four families of the upload check, as the record names them. */
export const HELD_UPLOAD_REASONS = [
  'upload_wrong_type',
  'upload_active_content',
  'upload_hidden_file',
  'upload_could_not_check',
] as const;
export type HeldUploadReason = (typeof HELD_UPLOAD_REASONS)[number];

/** The check's family of a verdict, and the reason a hold records for it. */
export const HELD_UPLOAD_REASON_OF_FAMILY = {
  wrong_type: 'upload_wrong_type',
  active_content: 'upload_active_content',
  hidden_file: 'upload_hidden_file',
  could_not_check: 'upload_could_not_check',
} as const satisfies Record<string, HeldUploadReason>;
export type HeldUploadFamily = keyof typeof HELD_UPLOAD_REASON_OF_FAMILY;

export function isHeldUploadFamily(value: unknown): value is HeldUploadFamily {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(HELD_UPLOAD_REASON_OF_FAMILY, value)
  );
}

export const HELD_UPLOAD_STATES = ['held', 'released', 'removed', 'expired'] as const;
export type HeldUploadState = (typeof HELD_UPLOAD_STATES)[number];
/** What the console's list may be asked for. */
export const HELD_UPLOAD_LIST_STATES = [...HELD_UPLOAD_STATES, 'all'] as const;
export type HeldUploadListState = (typeof HELD_UPLOAD_LIST_STATES)[number];

/** 0483's _held_upload_limits(), the values this build relies on (the parity test reads the migration). */
export const HELD_UPLOAD_LIMITS = {
  maxObjectBytes: 26_214_400,
  uploaderRows: 20,
  uploaderBytes: 104_857_600,
  organizationRows: 100,
  organizationBytes: 524_288_000,
  globalRows: 2000,
  globalBytes: 5_368_709_120,
  keepDays: 30,
  claimMinutes: 15,
  refusalDays: 90,
} as const;

/** The answers of held_upload_record that hold nothing and write nothing (an argument the database refused). */
export const HELD_UPLOAD_ARGUMENT_REFUSALS = [
  'no_organization',
  'not_a_surface',
  'not_a_kind',
  'not_a_reason',
  'not_a_size',
  'not_an_object_ref',
  'no_uploader',
  'not_a_key',
  'unknown_organization',
  'unknown_uploader',
] as const;
/** The answers of held_upload_record that hold nothing and are counted for the day. */
export const HELD_UPLOAD_COUNTED_REFUSALS = [
  'too_large',
  'held_other',
  'uploader_cap',
  'organization_cap',
  'global_cap',
] as const;
export type HeldUploadCountedRefusal = (typeof HELD_UPLOAD_COUNTED_REFUSALS)[number];

/**
 * The surfaces this release offers Release for (CONTRACT section 6, Q10): a
 * PO import file only, because its import row still names the key, so putting
 * the file back is enough for a retry to read it. Every other surface is
 * remove-only until its put-back is designed.
 */
export const HELD_UPLOAD_RELEASE_SURFACES: readonly HeldUploadSurface[] = ['po_import_file'];

export function heldUploadReleaseOffered(surface: string): boolean {
  return (HELD_UPLOAD_RELEASE_SURFACES as readonly string[]).includes(surface);
}

// ───────────────────────── the strict key forms ─────────────────────────

/** A lower-case uuid, as 0483 writes it. */
const U = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The longest key 0483 keeps. */
export const HELD_UPLOAD_KEY_MAX = 200;

/**
 * The strict form of a kept original key, per surface (0483's
 * _held_upload_key_ok; held-uploads.parity.test.ts reads the migration and
 * compares). Null: never kept (a profile picture, a logo and a support
 * screenshot are saved again by the person, never put back). Every segment is
 * a lower-case uuid or a fixed word, and the extension is from a fixed list,
 * so a kept key can never carry a file name or text an uploader typed.
 */
export const HELD_UPLOAD_KEY_FORMS: Readonly<Record<HeldUploadSurface, string | null>> = {
  item_photo: `^${U}/items/${U}/${U}\\.(png|jpg|jpeg|webp|avif|heic|heif)$`,
  item_photo_thumb: `^${U}/items/${U}/${U}-thumb\\.(webp|jpg|png)$`,
  avatar: null,
  org_logo: null,
  support_screenshot: null,
  maintenance_photo: `^${U}/${U}/${U}\\.(jpg|jpeg|png|webp)$`,
  exception_evidence: `^${U}/${U}/${U}\\.(jpg|jpeg|png|webp)$`,
  procedure_video: `^${U}/${U}/${U}\\.(mp4|mov|webm|m4v)$`,
  procedure_poster: `^${U}/${U}/${U}\\.poster\\.jpg$`,
  po_import_file: `^${U}/po-imports/(${U}|[0-9a-f]{64})\\.(pdf|csv|jpg|jpeg|png|webp|heic)$`,
  po_attachment: `^${U}/${U}/${U}\\.(pdf|png|jpg|jpeg|webp|heic|heif)$`,
  order_attachment: `^${U}/${U}/${U}(\\.(pdf|png|jpg|jpeg|webp|heic|heif))?$`,
};

/**
 * The original key to keep for a hold: the key itself when it is its
 * surface's strict form and its first folder is the organization, else null
 * (the hold is then remove-only, and no part of the key is stored). The
 * database checks both again and refuses a key that is not.
 */
export function heldUploadKeptKey(
  surface: HeldUploadSurface,
  organizationId: string,
  key: string,
): string | null {
  const form = HELD_UPLOAD_KEY_FORMS[surface];
  if (form === null || key.length > HELD_UPLOAD_KEY_MAX) return null;
  if (!new RegExp(form).test(key)) return null;
  return key.split('/')[0] === organizationId ? key : null;
}

/**
 * The surface of ONE object of a refused upload. A refusal can remove two
 * objects (an item photo and its thumbnail; a video and its poster), and
 * each is held as what it is: the thumbnail as a thumbnail, the poster as a
 * poster. Any other surface is the object's own.
 */
export function heldSurfaceOfObject(surface: HeldUploadSurface, key: string): HeldUploadSurface {
  if (surface === 'item_photo' || surface === 'item_photo_thumb') {
    return /-thumb\.[a-z0-9]+$/.test(key) ? 'item_photo_thumb' : 'item_photo';
  }
  if (surface === 'procedure_video' || surface === 'procedure_poster') {
    return /\.poster\.jpg$/.test(key) ? 'procedure_poster' : 'procedure_video';
  }
  return surface;
}

/** True for a lower-case uuid (a held copy's key, a row id). */
export function isLowerUuid(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${U}$`).test(value);
}

// ───────────────────────── the console's words ─────────────────────────

export const HELD_SURFACE_LABEL: Readonly<Record<HeldUploadSurface, string>> = {
  item_photo: 'Item photo',
  item_photo_thumb: 'Item photo thumbnail',
  avatar: 'Profile picture',
  org_logo: 'Organization logo',
  support_screenshot: 'Support screenshot',
  maintenance_photo: 'Maintenance photo',
  exception_evidence: 'Exception evidence',
  procedure_video: 'Procedure video',
  procedure_poster: 'Procedure video poster',
  po_import_file: 'PO import file',
  po_attachment: 'PO attachment',
  order_attachment: 'Order attachment',
};

export const HELD_KIND_LABEL: Readonly<Record<HeldUploadKind, string>> = {
  png: 'PNG picture',
  jpeg: 'JPEG picture',
  webp: 'WebP picture',
  avif: 'AVIF picture',
  heic: 'HEIC picture',
  pdf: 'PDF',
  mp4: 'MP4 video',
  quicktime: 'QuickTime video',
  webm: 'WebM video',
  docx: 'Word document',
  xlsx: 'Excel workbook',
  text: 'Text',
  unknown: 'Not a kind the checks know',
};

/** The verdict, in the console's words (short forms of the events list's reasons). */
export const HELD_VERDICT_LABEL: Readonly<Record<HeldUploadReason, string>> = {
  upload_wrong_type: 'Wrong kind of file',
  upload_active_content: 'Could run something when opened',
  upload_hidden_file: 'Another file hidden inside',
  upload_could_not_check: 'Could not be checked',
};

export const HELD_STATE_LABEL: Readonly<Record<HeldUploadListState, string>> = {
  held: 'Held now',
  released: 'Released',
  removed: 'Removed',
  expired: 'Expired',
  all: 'All',
};

/** Why the retention job takes (or took) a held file. */
export const HELD_PURGE_WHY_LABEL: Readonly<Record<string, string>> = {
  retention: 'Held 30 days',
  organization_deleted: 'Organization deleted',
  account_deleted: 'Uploader’s account deleted',
};

/** The word a Remove needs typed, and the word a Release needs typed. */
export const HELD_REMOVE_CONFIRM_WORD = 'REMOVE';
export const HELD_RELEASE_CONFIRM_WORD = 'RELEASE';

/** The name shown for a person whose account was deleted. */
export const HELD_ACCOUNT_DELETED = '(account deleted)';

/** The name shown for an account: "(account deleted)", its name read now, or "Unknown" when that could not be read. */
export function heldPersonName(
  id: string | null,
  deleted: boolean,
  names: Readonly<Record<string, string>>,
): string {
  if (deleted || id === null) return HELD_ACCOUNT_DELETED;
  return names[id] ?? 'Unknown';
}

export const HELD_UPLOADS_WORDS = {
  title: 'Held files',
  subline:
    'Stored files the upload checks refused. The retention job removes each one within about 30 days. Only the server reads them and only this console lists them: the app has no preview or download for a held file.',
  loading: 'Loading held files...',
  readFailed: 'Held files could not be loaded just now. Refresh to try again.',
  empty: 'No held files.',
  emptyClosed: 'No files in this list.',
  more: 'Show more',
  loadingMore: 'Loading...',
  moreFailed: 'The next page could not be loaded. Try again.',
  remove: 'Remove',
  release: 'Release',
  releaseOnly:
    'Release is offered for a PO import file only: it checks the file again and puts it back only if it now passes.',
  stepUp: 'Needs a fresh authenticator code.',
  recorded: 'Recorded in the file’s history.',
  notAuthorized: 'Only a platform admin can do this.',
  stepUpAgain: 'Enter a fresh authenticator code to do this.',
  invalid: 'Something in the request was not right. Refresh and try again.',
  wrongWord: 'The word you typed does not match.',
  failed: 'That could not be done just now. Nothing was changed. Try again.',
  columns: {
    organization: 'Organization',
    what: 'What',
    size: 'Size',
    verdict: 'Verdict',
    who: 'Uploaded by',
    when: 'Held',
    left: 'Days left',
    state: 'State',
  },
  noOrganization: 'Organization deleted',
} as const;

/** What a Remove came to, in the console's words. */
export const HELD_REMOVE_SENTENCE = {
  removed: 'Removed. The held copy is deleted and the file is closed.',
  storage_error: 'Storage did not confirm the delete. The file is still held. Try again.',
  busy: 'Someone else is releasing or removing this file right now. Try again in a few minutes.',
  not_held: 'This file is no longer held.',
  not_found: 'This file is not in the list any more.',
  claim_lost: 'This took too long and someone else took the file over. Nothing was closed.',
  failed: 'That could not be done just now. Nothing was changed. Try again.',
} as const;
export type HeldRemoveOutcome = keyof typeof HELD_REMOVE_SENTENCE;

/** What a Release came to, in the console's words. */
export const HELD_RELEASE_SENTENCE = {
  released: 'Released. The file passed the checks and is back where it was uploaded.',
  still_fails: 'The file still fails the checks, so it was not put back. It stays held.',
  place_taken:
    'Another file is now where this one was uploaded, so it was not put back. It stays held.',
  object_missing:
    'The held copy is not in storage, so there is nothing to put back. Remove it instead.',
  nothing_names_it:
    'No import names this file any more, so there is nowhere to put it back. Remove it instead.',
  storage_error: 'Storage did not answer as expected. Nothing was put back. It stays held.',
  not_offered: 'Release is not offered for this kind of file. Remove it instead.',
  not_releasable:
    'This file cannot be put back: its place was not kept, or its organization was deleted. Remove it instead.',
  busy: 'Someone else is releasing or removing this file right now. Try again in a few minutes.',
  not_held: 'This file is no longer held.',
  not_found: 'This file is not in the list any more.',
  claim_lost:
    'This took too long and someone else took the file over. What this try put back has been taken away again, and the file stays held.',
  claim_lost_nothing_taken:
    'This took too long and someone else took the file over. Nothing of this try was taken away, and the file stays held.',
  unconfirmed:
    'This could not be confirmed: the file may already be back where it was uploaded. Check the list again.',
  failed: 'That could not be done just now. Nothing was changed. Try again.',
} as const;
export type HeldReleaseOutcome = keyof typeof HELD_RELEASE_SENTENCE;

/** Whole days left before the retention job takes a file (0 on its last day), or null with no date. */
export function heldDaysLeft(expiresAt: string | null, now: number): number | null {
  if (expiresAt === null) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((at - now) / 86_400_000));
}

/** A size in the console's words: bytes, KB or MB (1024s), one decimal past bytes. */
export function heldSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ───────────────────────── the readers ─────────────────────────

export type HeldRead<T> =
  { ok: true; refused: string | null; value: T } | { ok: false; where: string };

class ShapeError extends Error {
  constructor(readonly where: string) {
    super(where);
  }
}

type Obj = Record<string, unknown>;

function obj(v: unknown, where: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ShapeError(where);
  return v as Obj;
}
function str(o: Obj, k: string, where: string): string {
  const v = o[k];
  if (typeof v !== 'string') throw new ShapeError(`${where}.${k}`);
  return v;
}
function strOrNull(o: Obj, k: string, where: string): string | null {
  const v = o[k];
  if (v === null) return null;
  if (typeof v !== 'string') throw new ShapeError(`${where}.${k}`);
  return v;
}
function bool(o: Obj, k: string, where: string): boolean {
  const v = o[k];
  if (typeof v !== 'boolean') throw new ShapeError(`${where}.${k}`);
  return v;
}
function count(o: Obj, k: string, where: string): number {
  const v = o[k];
  // A bigint sum can come back as a numeric string from PostgREST.
  const n = typeof v === 'string' && /^\d{1,16}$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
    throw new ShapeError(`${where}.${k}`);
  return n;
}
function oneOf<T extends string>(o: Obj, k: string, list: readonly T[], where: string): T {
  const v = o[k];
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v))
    throw new ShapeError(`${where}.${k}`);
  return v as T;
}
function uuid(o: Obj, k: string, where: string): string {
  const v = o[k];
  if (!isLowerUuid(v)) throw new ShapeError(`${where}.${k}`);
  return v;
}
function uuidOrNull(o: Obj, k: string, where: string): string | null {
  return o[k] === null ? null : uuid(o, k, where);
}
function counts(o: Obj, k: string, where: string): Record<string, number> {
  const inner = obj(o[k], `${where}.${k}`);
  const out: Record<string, number> = {};
  for (const name of Object.keys(inner)) out[name] = count(inner, name, `${where}.${k}`);
  return out;
}

function read<T>(fn: () => { refused: string | null; value: T }): HeldRead<T> {
  try {
    const { refused, value } = fn();
    return { ok: true, refused, value };
  } catch (e) {
    if (e instanceof ShapeError) return { ok: false, where: e.where };
    return { ok: false, where: 'answer' };
  }
}

/** One held file as the console reads it (never the original key, the object reference or a claim id). */
export interface HeldUploadItem {
  id: string;
  organizationId: string | null;
  organizationName: string | null;
  organizationDeleted: boolean;
  surface: HeldUploadSurface;
  kind: HeldUploadKind;
  sizeBytes: number;
  reason: HeldUploadReason;
  uploadedBy: string | null;
  uploaderDeleted: boolean;
  heldAt: string;
  expiresAt: string;
  state: HeldUploadState;
  closedAt: string | null;
  closedBy: string | null;
  closerDeleted: boolean;
  expiredWhy: string | null;
  releasable: boolean;
  busy: boolean;
  busyAction: string | null;
  purgeDue: string | null;
}

export interface HeldUploadListPage {
  generatedAt: string;
  state: HeldUploadListState;
  items: HeldUploadItem[];
  /** Pass back exactly as given for the next page; null on the last page. */
  nextCursor: string | null;
}

function readItem(v: unknown, where: string): HeldUploadItem {
  const o = obj(v, where);
  return {
    id: uuid(o, 'id', where),
    organizationId: uuidOrNull(o, 'organization_id', where),
    organizationName: strOrNull(o, 'organization_name', where),
    organizationDeleted: bool(o, 'organization_deleted', where),
    surface: oneOf(o, 'surface', HELD_UPLOAD_SURFACES, where),
    kind: oneOf(o, 'kind', HELD_UPLOAD_KINDS, where),
    sizeBytes: count(o, 'size_bytes', where),
    reason: oneOf(o, 'reason', HELD_UPLOAD_REASONS, where),
    uploadedBy: uuidOrNull(o, 'uploaded_by', where),
    uploaderDeleted: bool(o, 'uploader_deleted', where),
    heldAt: str(o, 'held_at', where),
    expiresAt: str(o, 'expires_at', where),
    state: oneOf(o, 'state', HELD_UPLOAD_STATES, where),
    closedAt: strOrNull(o, 'closed_at', where),
    closedBy: uuidOrNull(o, 'closed_by', where),
    closerDeleted: bool(o, 'closer_deleted', where),
    expiredWhy: strOrNull(o, 'expired_why', where),
    releasable: bool(o, 'releasable', where),
    busy: bool(o, 'busy', where),
    busyAction: strOrNull(o, 'busy_action', where),
    purgeDue: strOrNull(o, 'purge_due', where),
  };
}

/** held_upload_list's answer. */
export function readHeldUploadList(data: unknown): HeldRead<HeldUploadListPage> {
  return read(() => {
    const o = obj(data, 'list');
    const refused = strOrNull(o, 'refused', 'list');
    const items = o.items;
    if (!Array.isArray(items)) throw new ShapeError('list.items');
    return {
      refused,
      value: {
        generatedAt: str(o, 'generated_at', 'list'),
        state: oneOf(o, 'state', HELD_UPLOAD_LIST_STATES, 'list'),
        items: refused === null ? items.map((it, i) => readItem(it, `list.items[${i}]`)) : [],
        nextCursor: strOrNull(o, 'next_cursor', 'list'),
      },
    };
  });
}

export interface HeldUploadCounts {
  generatedAt: string;
  held: {
    rows: number;
    bytes: number;
    oldestHeldAt: string | null;
    organizations: number;
    releasable: number;
    purgeDue: number;
    busy: number;
    expiringWithin7Days: number;
    bySurface: Record<string, number>;
    byReason: Record<string, number>;
  };
  closedLast30Days: { released: number; removed: number; expired: number };
  refusedToday: Record<HeldUploadCountedRefusal, number>;
  refusedLast7Days: Record<HeldUploadCountedRefusal, number>;
  atLimit: { global: boolean; organizations: number; uploaders: number };
}

function refusalCounts(o: Obj, k: string, where: string): Record<HeldUploadCountedRefusal, number> {
  const inner = obj(o[k], `${where}.${k}`);
  return Object.fromEntries(
    HELD_UPLOAD_COUNTED_REFUSALS.map((name) => [name, count(inner, name, `${where}.${k}`)]),
  ) as Record<HeldUploadCountedRefusal, number>;
}

/** held_upload_counts' answer. */
export function readHeldUploadCounts(data: unknown): HeldRead<HeldUploadCounts> {
  return read(() => {
    const o = obj(data, 'counts');
    const held = obj(o.held, 'counts.held');
    const closed = obj(o.closed_last_30_days, 'counts.closed_last_30_days');
    const atLimit = obj(o.at_limit, 'counts.at_limit');
    return {
      refused: null,
      value: {
        generatedAt: str(o, 'generated_at', 'counts'),
        held: {
          rows: count(held, 'rows', 'counts.held'),
          bytes: count(held, 'bytes', 'counts.held'),
          oldestHeldAt: strOrNull(held, 'oldest_held_at', 'counts.held'),
          organizations: count(held, 'organizations', 'counts.held'),
          releasable: count(held, 'releasable', 'counts.held'),
          purgeDue: count(held, 'purge_due', 'counts.held'),
          busy: count(held, 'busy', 'counts.held'),
          expiringWithin7Days: count(held, 'expiring_within_7_days', 'counts.held'),
          bySurface: counts(held, 'by_surface', 'counts.held'),
          byReason: counts(held, 'by_reason', 'counts.held'),
        },
        closedLast30Days: {
          released: count(closed, 'released', 'counts.closed_last_30_days'),
          removed: count(closed, 'removed', 'counts.closed_last_30_days'),
          expired: count(closed, 'expired', 'counts.closed_last_30_days'),
        },
        refusedToday: refusalCounts(o, 'refused_today', 'counts'),
        refusedLast7Days: refusalCounts(o, 'refused_last_7_days', 'counts'),
        atLimit: {
          global: bool(atLimit, 'global', 'counts.at_limit'),
          organizations: count(atLimit, 'organizations', 'counts.at_limit'),
          uploaders: count(atLimit, 'uploaders', 'counts.at_limit'),
        },
      },
    };
  });
}

export const HELD_UPLOAD_EVENTS = ['held', 'released', 'removed', 'abandoned', 'expired'] as const;
export type HeldUploadEvent = (typeof HELD_UPLOAD_EVENTS)[number];

export interface HeldUploadHistoryEntry {
  event: HeldUploadEvent;
  actorUserId: string | null;
  actorDeleted: boolean;
  happenedAt: string;
  /** abandoned: {action, why}; expired: {why}; else nothing. Only these fixed words are read. */
  action: string | null;
  why: string | null;
}

export interface HeldUploadHistory {
  id: string;
  events: HeldUploadHistoryEntry[];
  truncated: boolean;
}

/** held_upload_history's answer. */
export function readHeldUploadHistory(data: unknown): HeldRead<HeldUploadHistory> {
  return read(() => {
    const o = obj(data, 'history');
    const refused = strOrNull(o, 'refused', 'history');
    const events = o.events;
    if (!Array.isArray(events)) throw new ShapeError('history.events');
    return {
      refused,
      value: {
        id: refused === null ? uuid(o, 'id', 'history') : '',
        truncated: bool(o, 'truncated', 'history'),
        events: events.map((v, i) => {
          const where = `history.events[${i}]`;
          const e = obj(v, where);
          const detail = obj(e.detail, `${where}.detail`);
          const word = (k: string) =>
            typeof detail[k] === 'string' && /^[a-z_]{1,32}$/.test(detail[k] as string)
              ? (detail[k] as string)
              : null;
          return {
            event: oneOf(e, 'event', HELD_UPLOAD_EVENTS, where),
            actorUserId: uuidOrNull(e, 'actor_user_id', where),
            actorDeleted: bool(e, 'actor_deleted', where),
            happenedAt: str(e, 'happened_at', where),
            action: word('action'),
            why: word('why'),
          };
        }),
      },
    };
  });
}

/** A history entry in the console's words (the actor's name is added by the page). */
export function heldHistoryLine(entry: HeldUploadHistoryEntry): string {
  const why = entry.why ?? '';
  switch (entry.event) {
    case 'held':
      return 'Held by the upload checks';
    case 'released':
      return 'Released';
    case 'removed':
      return 'Removed';
    case 'expired':
      return `Removed by the retention job${HELD_PURGE_WHY_LABEL[why] ? ` (${HELD_PURGE_WHY_LABEL[why]})` : ''}`;
    case 'abandoned': {
      const what = entry.action === 'release' ? 'Release' : 'Remove';
      const because: Record<string, string> = {
        check_refused: 'the file still failed the checks',
        object_missing: 'the held copy was not in storage',
        storage_error: 'storage did not answer as expected',
        cancelled: 'it was stopped',
      };
      return `${what} given up${because[why] ? `: ${because[why]}` : ''}`;
    }
  }
}
