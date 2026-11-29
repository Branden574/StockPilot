/**
 * THE APP'S OWN FILE CHECKS, as one pure verdict (part 6 of the security
 * tools). Bytes in, a verdict out: the kind the bytes really are among the
 * kinds the caller accepts, and whether what they are is safe to take.
 *
 * Nothing here records, removes or answers anyone: server/security/
 * upload-checks.ts wraps this with the security record and the plain sentence,
 * and every upload path calls that module. Like the sniffers this composes
 * (image-signature.ts, file-signature.ts), it reads ONLY bytes: no file name,
 * no declared type except a declared MIME a caller asks to have compared.
 *
 * What it adds to the sniffers and the scanner (document-threat-scan.ts):
 *   - video containers by their signature (MP4, QuickTime, WebM), never their
 *     contents: nothing here decodes a frame;
 *   - Word and Excel files (.docx, .xlsx) as ZIP containers: the file must
 *     start as a ZIP, its central directory must list the parts of the kind
 *     it claims to be, and it is refused when it lists a macro part (or its
 *     content types declare one). Stage 6d: the directory must be the one the
 *     parsers read, its part names may not leave the archive, and what the
 *     parts expand to is bounded, first by what the directory states and then
 *     by inflating each part with a ceiling, before any parser sees the file
 *     (inspectOfficeParts);
 *   - text (CSV, TXT): no NUL byte and no control character a text file does
 *     not hold, and not a PDF in disguise.
 *
 * NOT AN ANTIVIRUS: it holds no list of known viruses. It reads what kind of
 * file this is and how it is built.
 */
import { inflateRawSync } from 'node:zlib';

import {
  scanDocumentBytes,
  spendScanBudget,
  startScanBudget,
  type DocumentThreatCode,
  type ScanBudgetOptions,
  type ScanNote,
  type ScanNoteWord,
} from './document-threat-scan';
import { MIME_FOR_KIND, sniffImage, type SniffedImage } from './image-signature';

export type UploadImageKind = SniffedImage['kind'];
export type UploadVideoKind = 'mp4' | 'quicktime' | 'webm';
export type UploadOfficeKind = 'docx' | 'xlsx';
export type UploadKind = UploadImageKind | 'pdf' | UploadVideoKind | UploadOfficeKind | 'text';

export const UPLOAD_IMAGE_KINDS: readonly UploadImageKind[] = ['png', 'jpeg', 'webp', 'avif', 'heic'];

/** The MIME each kind is stored and named as. */
export const MIME_FOR_UPLOAD_KIND: Readonly<Record<UploadKind, string>> = {
  ...MIME_FOR_KIND,
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  quicktime: 'video/quicktime',
  webm: 'video/webm',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  text: 'text/plain',
};

/**
 * The kinds whose MIME a bucket's pin lists, so a path accepts exactly what
 * its bucket holds and the pin stays the one place that says so.
 */
export function uploadKindsForMimes(allowed: readonly string[]): UploadKind[] {
  return (Object.keys(MIME_FOR_UPLOAD_KIND) as UploadKind[]).filter((kind) =>
    allowed.includes(MIME_FOR_UPLOAD_KIND[kind]),
  );
}

/** The kinds of verdict a refusal can be. Each has one reason code in the record. */
export type UploadRefusalFamily = 'wrong_type' | 'active_content' | 'hidden_file' | 'could_not_check';

/** Why, in one word the caller can test; never shown to anyone. */
export type UploadRefusalCode =
  | DocumentThreatCode
  | 'not_accepted_kind'
  | 'not_declared_kind'
  | 'office_macro'
  | 'office_wrong_parts'
  | 'office_unreadable'
  // Stage 6d: a directory the parsers would read differently, a part name
  // that leaves the archive, and parts that expand past the ceilings.
  | 'office_directory'
  | 'office_part_name'
  | 'office_too_large'
  | 'not_text';

/**
 * What the checks note and do not refuse (stage 6d, record only): the
 * scanner's words (document-threat-scan.ts ScanNoteWord), a Word or Excel file
 * that expands unusually far for its size, and a part the inflate could not
 * read to its end (the parsers stop at the same place). `bytes` is a length,
 * never content. server/security/upload-checks.ts counts them.
 */
export type UploadNoteWord = ScanNoteWord | 'office_high_ratio' | 'office_part_unreadable';
export interface UploadNote {
  word: UploadNoteWord;
  bytes?: number;
}

export type UploadInspection =
  | {
      ok: true;
      kind: UploadKind;
      mime: string;
      /** From the image sniffer; null for every other kind and for WebP, AVIF and HEIC. */
      width: number | null;
      height: number | null;
    }
  | { ok: false; family: UploadRefusalFamily; code: UploadRefusalCode };

export interface UploadInspectOptions {
  /** The kinds this path takes. The bytes must be one of them. */
  accept: readonly UploadKind[];
  /** When given, the bytes' MIME must be this one (a client's declared type the path already pins). */
  declaredMime?: string;
  /**
   * Where a PDF's header may sit: at the start (the default, the polyglot
   * defence of file-signature.ts) or anywhere in the first kilobyte (the PO
   * import's long-standing rule: that file is parsed and never served).
   */
  pdfHeader?: 'at_start' | 'in_first_kilobyte';
}

/** Which family each of the scanner's verdicts belongs to. */
export const FAMILY_OF_THREAT: Readonly<Record<DocumentThreatCode, UploadRefusalFamily>> = {
  pdf_javascript: 'active_content',
  pdf_launch_action: 'active_content',
  pdf_rich_media: 'active_content',
  pdf_embedded_file: 'hidden_file',
  appended_payload: 'hidden_file',
  pdf_encrypted: 'could_not_check',
  pdf_scan_limit: 'could_not_check',
  pdf_unreadable_stream: 'could_not_check',
  image_too_many_pixels: 'wrong_type',
  image_malformed: 'wrong_type',
  image_scan_limit: 'could_not_check',
  scan_budget: 'could_not_check',
};

const refuse = (family: UploadRefusalFamily, code: UploadRefusalCode): UploadInspection => ({
  ok: false,
  family,
  code,
});

// ───────────────────────── which kind the bytes are ─────────────────────────

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

function startsWithAt(data: Uint8Array, magic: readonly number[], at: number): boolean {
  if (at < 0 || at + magic.length > data.length) return false;
  for (let i = 0; i < magic.length; i += 1) if (data[at + i] !== magic[i]) return false;
  return true;
}

function hasPdfHeader(data: Uint8Array, where: 'at_start' | 'in_first_kilobyte'): boolean {
  if (where === 'at_start') return startsWithAt(data, PDF_MAGIC, 0);
  const window = Math.min(data.length, 1024);
  for (let i = 0; i + PDF_MAGIC.length <= window; i += 1) {
    if (startsWithAt(data, PDF_MAGIC, i)) return true;
  }
  return false;
}

/** Four bytes as ASCII, or null when any is not printable. */
function fourCc(data: Uint8Array, at: number): string | null {
  if (at + 4 > data.length) return null;
  let out = '';
  for (let i = at; i < at + 4; i += 1) {
    const b = data[i]!;
    if (b < 0x20 || b > 0x7e) return null;
    out += String.fromCharCode(b);
  }
  return out;
}

const BE32 = (data: Uint8Array, at: number): number =>
  ((data[at]! << 24) >>> 0) + (data[at + 1]! << 16) + (data[at + 2]! << 8) + data[at + 3]!;

/**
 * ISO-BMFF brands of a video (the major brand at 8, the compatible brands
 * from 16 to the end of the ftyp box). QuickTime's own brand is `qt  `.
 */
const MP4_BRANDS: ReadonlySet<string> = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9',
  'mp41', 'mp42', 'mp71', 'avc1', 'hvc1', 'hev1', 'av01', 'M4V ', 'M4VP', 'M4VH',
  'dash', 'msnv', 'ndas', 'f4v ', 'mmp4', '3gp4', '3gp5', '3gp6', '3gp7', '3g2a', '3g2b',
]);
const QUICKTIME_BRAND = 'qt  ';
/** The first atom of a QuickTime movie written before ftyp was usual. */
const QUICKTIME_FIRST_ATOMS: ReadonlySet<string> = new Set(['moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/**
 * A video's container from its leading bytes: MP4, QuickTime or WebM, or
 * null, from its signature (a few dozen bytes).
 */
export function sniffVideoContainer(data: Uint8Array): UploadVideoKind | null {
  if (data.length >= 12 && fourCc(data, 4) === 'ftyp') {
    const boxSize = BE32(data, 0);
    if (boxSize < 16) return null;
    const brands: string[] = [];
    const major = fourCc(data, 8);
    if (major) brands.push(major);
    const end = Math.min(boxSize, data.length, 4096);
    for (let at = 16; at + 4 <= end; at += 4) {
      const b = fourCc(data, at);
      if (b) brands.push(b);
    }
    // QuickTime by its major brand; an MP4 may list qt among its compatible ones.
    if (major === QUICKTIME_BRAND) return 'quicktime';
    if (brands.some((b) => MP4_BRANDS.has(b))) return 'mp4';
    if (brands.includes(QUICKTIME_BRAND)) return 'quicktime';
    return null;
  }
  if (data.length >= 8) {
    const atom = fourCc(data, 4);
    const size = BE32(data, 0);
    // A size of 1 says a 64-bit size follows; 8 or more is an ordinary atom.
    if (atom && QUICKTIME_FIRST_ATOMS.has(atom) && (size === 1 || size >= 8)) return 'quicktime';
  }
  // EBML header, then a DocType element (0x42 0x82) of "webm" within it.
  if (startsWithAt(data, [0x1a, 0x45, 0xdf, 0xa3], 0)) {
    const window = Math.min(data.length, 64);
    for (let i = 4; i + 7 <= window; i += 1) {
      if (data[i] === 0x42 && data[i + 1] === 0x82) {
        const len = data[i + 2]! & 0x7f; // a one-byte EBML size (0x84 is 4)
        if ((data[i + 2]! & 0x80) !== 0 && len === 4 && fourCc(data, i + 3) === 'webm') return 'webm';
        return null;
      }
    }
  }
  return null;
}

// ───────────────────────── text ─────────────────────────

/**
 * Whether the bytes read as a text file (CSV, TXT): no NUL byte, no control
 * character other than tab, line feed, the two old page breaks, carriage
 * return and the end-of-file mark some old programs add, and not a PDF in
 * disguise. Any encoding of text passes (UTF-8, or the single-byte code pages
 * spreadsheet programs still write), because the parsers read it as they
 * always did; what is refused is a binary file named .csv.
 */
export function looksLikeText(data: Uint8Array): boolean {
  if (startsWithAt(data, PDF_MAGIC, 0)) return false;
  for (let i = 0; i < data.length; i += 1) {
    const b = data[i]!;
    if (b >= 0x20) continue;
    // \t \n \v \f \r and SUB (0x1a)
    if (b === 0x09 || b === 0x0a || b === 0x0b || b === 0x0c || b === 0x0d || b === 0x1a) continue;
    return false;
  }
  return true;
}

// ───────────────────────── Word and Excel (ZIP containers) ─────────────────────────

/** The most parts a Word or Excel file may list before it is not checked. */
export const MAX_OFFICE_PARTS = 5000;
/** The content-types part is inflated to at most this much. */
const MAX_CONTENT_TYPES_BYTES = 1024 * 1024;

const ZIP_LOCAL = [0x50, 0x4b, 0x03, 0x04];
const ZIP_CENTRAL = [0x50, 0x4b, 0x01, 0x02];
const ZIP_END = [0x50, 0x4b, 0x05, 0x06];

const LE16 = (d: Uint8Array, at: number): number => d[at]! | (d[at + 1]! << 8);
const LE32 = (d: Uint8Array, at: number): number =>
  (d[at]! | (d[at + 1]! << 8) | (d[at + 2]! << 16) | (d[at + 3]! << 24)) >>> 0;

/** The part each kind's container must list. */
const OFFICE_MAIN_PART: Readonly<Record<UploadOfficeKind, string>> = {
  docx: 'word/document.xml',
  xlsx: 'xl/workbook.xml',
};

/**
 * A part that carries code or a control that can run it: a VBA project and
 * its signature or data, an ActiveX control, an Excel 4 macro sheet or an
 * old dialog sheet. Matched on the part's name, lower-cased.
 */
function isMacroPart(name: string): boolean {
  return (
    name.endsWith('vbaproject.bin') ||
    name.endsWith('vbaprojectsignature.bin') ||
    name.endsWith('vbadata.xml') ||
    name.includes('/activex/') ||
    name.startsWith('xl/macrosheets/') ||
    name.startsWith('xl/dialogsheets/')
  );
}

/** The content types a part that carries code is declared under. */
const MACRO_CONTENT_TYPE = /vbaProject|macroEnabled|activeX|macrosheet|dialogsheet|vbaData/i;

/**
 * THE EXPANSION CEILINGS (stage 6d). The two ISBN routes hand a Word or Excel
 * file to mammoth and exceljs, which inflate each part they read WHOLE into
 * memory (exceljs every part, read or not), and compare a part's stated size
 * only after inflating it (measured 2026-11-28: a 262 KB file of one 256 MiB
 * part took either parser to about 800 MiB of memory). So before any parser
 * sees the file:
 *   - the sizes the directory states: one part at most
 *     MAX_OFFICE_PART_EXPANDED_BYTES, all parts together at most
 *     MAX_OFFICE_EXPANDED_BYTES;
 *   - each deflated part inflated with a ceiling of its own stated size, so a
 *     part that expands past what it states is refused when it passes it,
 *     not after.
 * Both refuse as too large to check (office_too_large). Generous: a school's
 * list of titles is a few hundred kilobytes expanded, and an honest sheet of
 * 20 MiB expanded still passes. The parsers hold several times the expanded
 * size in memory, and one server instance serves several requests at once,
 * so the ceilings are 64 MiB for one part and 128 MiB for all parts together
 * (measured 2026-11-28 at these ceilings: about 280 MiB of memory for one
 * 64 MiB part in either parser, about 350 MiB for exceljs with two), and the
 * two ISBN routes parse one Word or Excel file at a time on each instance
 * (lib/books/office-parse-slot.ts). An unusual ratio of expanded size to file
 * size alone is noted, never refused.
 */
export const MAX_OFFICE_EXPANDED_BYTES = 128 * 1024 * 1024;
export const MAX_OFFICE_PART_EXPANDED_BYTES = 64 * 1024 * 1024;
/** Stated expanded size over file size at or above which a file is noted (ordinary XML is about 10). */
export const OFFICE_NOTE_RATIO = 100;
/** ...when it states more than this in all. */
const OFFICE_NOTE_MIN_EXPANDED_BYTES = 1024 * 1024;

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  /** As the central directory states it (the ZIP64 extra field's value when the record says so). */
  uncompressedSize: number;
  localOffset: number;
}

type ZipRead =
  | { ok: true; entries: ZipEntry[] }
  | { ok: false; family: UploadRefusalFamily; code?: UploadRefusalCode };

type ZipSizes = Pick<ZipEntry, 'compressedSize' | 'uncompressedSize' | 'localOffset'>;

/**
 * A central record's sizes with its ZIP64 extra field (id 1) applied, read as
 * the parsers' zip reader (jszip) reads it: the extra fields one after
 * another while more than a field header is left, the last field with an id
 * winning, and from it the expanded size, the compressed size and the local
 * header's place, in that order, each only when its 32-bit field is all
 * ones. null when the field is short, runs past the file, or holds a value
 * of 2^31 or more, which that reader reads as another number (no file under
 * the upload limits has one).
 */
function withZip64Extra(
  data: Uint8Array,
  extraStart: number,
  extraLength: number,
  sizes: ZipSizes,
): ZipSizes | null {
  const extraEnd = extraStart + extraLength;
  let field: { at: number; end: number } | null = null;
  for (let at = extraStart; at + 4 < extraEnd; ) {
    const id = LE16(data, at);
    const length = LE16(data, at + 2);
    if (at + 4 + length > data.length) return null;
    if (id === 1) field = { at: at + 4, end: at + 4 + length };
    at += 4 + length;
  }
  if (!field) return sizes;
  const out = { ...sizes };
  let at = field.at;
  for (const key of ['uncompressedSize', 'compressedSize', 'localOffset'] as const) {
    if (sizes[key] !== 0xffffffff) continue;
    if (at + 8 > field.end) return null;
    const low = LE32(data, at);
    const high = LE32(data, at + 4);
    if (high !== 0 || low >= 0x8000_0000) return null;
    out[key] = low;
    at += 8;
  }
  return out;
}

/**
 * The central directory of a ZIP, as its readers see it. Refused as the
 * wrong kind when the file does not start as a ZIP or its records do not hold
 * together; not checked (could_not_check) when it is a ZIP64, lists more
 * parts than MAX_OFFICE_PARTS, or encrypts a part.
 *
 * THE DIRECTORY THE PARSERS READ (stage 6d). The end record is the one whose
 * comment runs exactly to the end of the file. The parsers' reader takes the
 * LAST end-record signature in the file, moves every offset when the
 * directory does not end where the end record starts, and reads central
 * records for as long as their signature follows. So the file is the wrong
 * kind (office_directory) unless those agree: no end-record signature after
 * the end record, the directory ending exactly where the end record starts,
 * no central record after the stated number, and every ZIP64 size read the
 * same way. Otherwise the limits below would bound a directory no parser
 * reads.
 */
function readZipDirectory(data: Uint8Array): ZipRead {
  if (!startsWithAt(data, ZIP_LOCAL, 0)) return { ok: false, family: 'wrong_type' };
  // The end record is 22 bytes plus a comment of up to 65535; it is the one
  // whose comment runs exactly to the end of the file.
  let end = -1;
  const lowest = Math.max(0, data.length - 22 - 0xffff);
  for (let at = data.length - 22; at >= lowest; at -= 1) {
    if (startsWithAt(data, ZIP_END, at) && at + 22 + LE16(data, at + 20) === data.length) {
      end = at;
      break;
    }
  }
  if (end === -1) return { ok: false, family: 'wrong_type' };
  for (let at = end + 1; at + 4 <= data.length; at += 1) {
    if (startsWithAt(data, ZIP_END, at)) {
      return { ok: false, family: 'wrong_type', code: 'office_directory' };
    }
  }
  const disk = LE16(data, end + 4);
  const cdDisk = LE16(data, end + 6);
  const onDisk = LE16(data, end + 8);
  const total = LE16(data, end + 10);
  const cdSize = LE32(data, end + 12);
  const cdOffset = LE32(data, end + 16);
  if (onDisk === 0xffff || total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { ok: false, family: 'could_not_check' };
  }
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) return { ok: false, family: 'wrong_type' };
  if (total > MAX_OFFICE_PARTS) return { ok: false, family: 'could_not_check' };
  if (cdOffset + cdSize > end) return { ok: false, family: 'wrong_type' };
  if (cdOffset + cdSize !== end) {
    return { ok: false, family: 'wrong_type', code: 'office_directory' };
  }
  const entries: ZipEntry[] = [];
  let at = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (at + 46 > end || !startsWithAt(data, ZIP_CENTRAL, at)) return { ok: false, family: 'wrong_type' };
    const flags = LE16(data, at + 8);
    const method = LE16(data, at + 10);
    const nameLength = LE16(data, at + 28);
    const extraLength = LE16(data, at + 30);
    const commentLength = LE16(data, at + 32);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end) return { ok: false, family: 'wrong_type' };
    const name = Buffer.from(data.subarray(at + 46, at + 46 + nameLength)).toString('utf8');
    if ((flags & 0x1) !== 0) return { ok: false, family: 'could_not_check' };
    const sizes = withZip64Extra(data, at + 46 + nameLength, extraLength, {
      compressedSize: LE32(data, at + 20),
      uncompressedSize: LE32(data, at + 24),
      localOffset: LE32(data, at + 42),
    });
    if (!sizes) return { ok: false, family: 'wrong_type', code: 'office_directory' };
    entries.push({ name, method, flags, ...sizes });
    at = next;
  }
  if (startsWithAt(data, ZIP_CENTRAL, at)) {
    return { ok: false, family: 'wrong_type', code: 'office_directory' };
  }
  return { ok: true, entries };
}

/** Where a part's data starts, after its local header, or -1 when that header is not there. */
function partDataStart(data: Uint8Array, entry: ZipEntry): number {
  const at = entry.localOffset;
  if (at + 30 > data.length || !startsWithAt(data, ZIP_LOCAL, at)) return -1;
  return at + 30 + LE16(data, at + 26) + LE16(data, at + 28);
}

/** The content-types part's text, inflated with a ceiling; null when it cannot be read. */
function contentTypesText(data: Uint8Array, entry: ZipEntry): string | null {
  const start = partDataStart(data, entry);
  if (start === -1) return null;
  const stop = start + entry.compressedSize;
  if (stop > data.length) return null;
  const raw = data.subarray(start, stop);
  try {
    if (entry.method === 0) {
      return raw.byteLength > MAX_CONTENT_TYPES_BYTES ? null : Buffer.from(raw).toString('latin1');
    }
    if (entry.method === 8) {
      return inflateRawSync(Buffer.from(raw), { maxOutputLength: MAX_CONTENT_TYPES_BYTES }).toString(
        'latin1',
      );
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A part name that leaves the archive: absolute (a leading slash or
 * backslash), with a drive letter, or with a parent-directory step. No
 * Office program writes one (stage 6d).
 */
function leavesArchive(name: string): boolean {
  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) return true;
  return name.split(/[\\/]/).some((step) => step === '..');
}

type OfficeRefusal = { ok: false; family: UploadRefusalFamily; code: UploadRefusalCode };
type OfficeVerdict = { ok: true; entries: ZipEntry[]; statedBytes: number } | OfficeRefusal;

/**
 * The container rules, from the directory alone (no part inflated but the
 * small content-types part): the kind it claims, no macro part, and (stage
 * 6d) no part name that leaves the archive and no stated size past the
 * expansion ceilings.
 */
function officeContainerVerdict(data: Uint8Array, kind: UploadOfficeKind): OfficeVerdict {
  const zip = readZipDirectory(data);
  if (!zip.ok) {
    return {
      ok: false,
      family: zip.family,
      code: zip.code ?? (zip.family === 'wrong_type' ? 'not_declared_kind' : 'office_unreadable'),
    };
  }
  const names = zip.entries.map((e) => e.name.toLowerCase());
  if (names.some(isMacroPart)) return { ok: false, family: 'active_content', code: 'office_macro' };
  const types = zip.entries.find((e) => e.name === '[Content_Types].xml');
  if (!types || !names.includes(OFFICE_MAIN_PART[kind])) {
    return { ok: false, family: 'wrong_type', code: 'office_wrong_parts' };
  }
  const declared = contentTypesText(data, types);
  if (declared === null) return { ok: false, family: 'could_not_check', code: 'office_unreadable' };
  if (MACRO_CONTENT_TYPE.test(declared)) {
    return { ok: false, family: 'active_content', code: 'office_macro' };
  }
  if (zip.entries.some((e) => leavesArchive(e.name))) {
    return { ok: false, family: 'wrong_type', code: 'office_part_name' };
  }
  let statedBytes = 0;
  for (const e of zip.entries) {
    if (e.uncompressedSize > MAX_OFFICE_PART_EXPANDED_BYTES) {
      return { ok: false, family: 'could_not_check', code: 'office_too_large' };
    }
    statedBytes += e.uncompressedSize;
  }
  if (statedBytes > MAX_OFFICE_EXPANDED_BYTES) {
    return { ok: false, family: 'could_not_check', code: 'office_too_large' };
  }
  return { ok: true, entries: zip.entries, statedBytes };
}

/**
 * A Word or Excel file: a ZIP whose central directory lists the main part of
 * the kind it claims (and the content-types part), with no macro part, and
 * whose content types declare none; and (stage 6d) whose directory is the
 * one the parsers read, whose part names stay inside it, and whose stated
 * sizes are under the ceilings. From the directory alone: what the parts
 * really inflate to is inspectOfficeParts'.
 */
export function inspectOfficeContainer(
  data: Uint8Array,
  kind: UploadOfficeKind,
): { ok: true } | OfficeRefusal {
  const verdict = officeContainerVerdict(data, kind);
  return verdict.ok ? { ok: true } : verdict;
}

/**
 * The whole Word or Excel check, as a whole-file verdict runs it: the
 * container rules above, then every deflated part inflated with a ceiling of
 * the size the directory states for it, inside the scan's time and work
 * budgets (document-threat-scan.ts). A part that expands past its stated
 * size is refused when it passes it (could not be checked, office_too_large).
 * A part that cannot be inflated to its end is noted, not refused: the
 * parsers fail on the same bytes, so it expands no further for them. Stored
 * parts are what they state; the parsers read no other method. `notes`
 * receives what is noted. Never throws.
 */
export function inspectOfficeParts(
  data: Uint8Array,
  kind: UploadOfficeKind,
  options?: ScanBudgetOptions,
  notes: UploadNote[] = [],
): { ok: true } | OfficeRefusal {
  const verdict = officeContainerVerdict(data, kind);
  if (!verdict.ok) return verdict;
  const budget = startScanBudget(options);
  const outOfBudget: OfficeRefusal = { ok: false, family: 'could_not_check', code: 'scan_budget' };
  // The search for the end record and the directory: the file, read once.
  if (spendScanBudget(budget, data.byteLength)) return outOfBudget;
  if (
    verdict.statedBytes > OFFICE_NOTE_MIN_EXPANDED_BYTES &&
    verdict.statedBytes >= OFFICE_NOTE_RATIO * data.byteLength
  ) {
    notes.push({ word: 'office_high_ratio', bytes: verdict.statedBytes });
  }
  let unreadable = false;
  for (const e of verdict.entries) {
    if (e.method !== 8) continue;
    if (spendScanBudget(budget, 0)) return outOfBudget;
    const start = partDataStart(data, e);
    if (start === -1 || start + e.compressedSize > data.length) {
      unreadable = true;
      continue;
    }
    let expanded = 0;
    try {
      expanded = inflateRawSync(data.subarray(start, start + e.compressedSize), {
        maxOutputLength: e.uncompressedSize + 1,
      }).byteLength;
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') {
        return { ok: false, family: 'could_not_check', code: 'office_too_large' };
      }
      unreadable = true;
    }
    if (spendScanBudget(budget, e.compressedSize + expanded)) return outOfBudget;
  }
  if (unreadable) notes.push({ word: 'office_part_unreadable' });
  return { ok: true };
}

// ───────────────────────── the verdict ─────────────────────────

function kindOf(
  data: Uint8Array,
  accept: readonly UploadKind[],
  pdfHeader: 'at_start' | 'in_first_kilobyte',
): { kind: UploadKind; width: number | null; height: number | null } | null {
  const takes = (k: UploadKind) => accept.includes(k);
  if (takes('pdf') && hasPdfHeader(data, pdfHeader)) return { kind: 'pdf', width: null, height: null };
  if (UPLOAD_IMAGE_KINDS.some(takes)) {
    const img = sniffImage(data);
    if (img && takes(img.kind)) return { kind: img.kind, width: img.width, height: img.height };
  }
  if (takes('mp4') || takes('quicktime') || takes('webm')) {
    const video = sniffVideoContainer(data);
    if (video && takes(video)) return { kind: video, width: null, height: null };
  }
  if (takes('docx') && startsWithAt(data, ZIP_LOCAL, 0)) return { kind: 'docx', width: null, height: null };
  if (takes('xlsx') && startsWithAt(data, ZIP_LOCAL, 0)) return { kind: 'xlsx', width: null, height: null };
  if (takes('text') && looksLikeText(data)) return { kind: 'text', width: null, height: null };
  return null;
}

/** Every kind the checks know, in the order kindOf tries them. */
const ALL_UPLOAD_KINDS: readonly UploadKind[] = Object.keys(MIME_FOR_UPLOAD_KIND) as UploadKind[];

/**
 * What a file's bytes are, among every kind the checks know, or null: for a
 * held file's record (part 6, stage 6b), which names the kind the bytes are
 * even when the path refused it for being another. No verdict, no scan.
 */
export function sniffUploadKind(
  data: Uint8Array,
  pdfHeader: 'at_start' | 'in_first_kilobyte' = 'at_start',
): UploadKind | null {
  try {
    const kind = kindOf(data, ALL_UPLOAD_KINDS, pdfHeader)?.kind ?? null;
    if (kind !== 'docx') return kind;
    // Every ZIP is tried as Word first: name it by the main part it has, and
    // none for a ZIP that is neither.
    for (const office of ['docx', 'xlsx'] as const) {
      const found = inspectOfficeContainer(data, office);
      if (found.ok || found.code !== 'office_wrong_parts') return office;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The kind of a file's LEADING bytes, for the cheap first look a finalize
 * takes before it reads an object whole: images (as lib/storage-object-prefix
 * hands them over, widened when a JPEG needs it), PDF and video containers.
 * A kind decided only by the whole file (text, Word, Excel) is never answered
 * here.
 */
export function inspectUploadPrefix(
  prefix: Uint8Array,
  options: UploadInspectOptions,
): UploadInspection {
  const prefixKinds = options.accept.filter((k) => k !== 'text' && k !== 'docx' && k !== 'xlsx');
  const found = kindOf(prefix, prefixKinds, options.pdfHeader ?? 'at_start');
  if (!found) return refuse('wrong_type', 'not_accepted_kind');
  const mime = MIME_FOR_UPLOAD_KIND[found.kind];
  if (options.declaredMime !== undefined && options.declaredMime !== mime) {
    return refuse('wrong_type', 'not_declared_kind');
  }
  return { ok: true, kind: found.kind, mime, width: found.width, height: found.height };
}

/**
 * The verdict on a WHOLE file: its kind from its bytes (one of `accept`, and
 * the declared MIME when one is given), then the check that kind has:
 *   - PDF and images: the scanner (active content, a hidden file, a file it
 *     could not finish within its budgets);
 *   - Word and Excel: the container check and the bounded inflate above;
 *   - video: the container's signature only;
 *   - text: the text rule only.
 * Never throws: a check that fails in a way nobody wrote for is "could not be
 * checked", which callers refuse.
 */
export function inspectUpload(data: Uint8Array, options: UploadInspectOptions): UploadInspection {
  return inspectUploadWithNotes(data, options).inspection;
}

/**
 * inspectUpload's verdict, and what the checks noted on the way without
 * refusing (stage 6d, record only): server/security/upload-checks.ts counts
 * the notes of a file it accepts. Lengths only, never content.
 */
export function inspectUploadWithNotes(
  data: Uint8Array,
  options: UploadInspectOptions,
): { inspection: UploadInspection; notes: UploadNote[] } {
  const notes: UploadNote[] = [];
  try {
    const found = kindOf(data, options.accept, options.pdfHeader ?? 'at_start');
    if (!found) {
      return {
        inspection: refuse('wrong_type', options.accept.includes('text') ? 'not_text' : 'not_accepted_kind'),
        notes,
      };
    }
    const mime = MIME_FOR_UPLOAD_KIND[found.kind];
    if (options.declaredMime !== undefined && options.declaredMime !== mime) {
      return { inspection: refuse('wrong_type', 'not_declared_kind'), notes };
    }
    if (found.kind === 'pdf' || (UPLOAD_IMAGE_KINDS as readonly string[]).includes(found.kind)) {
      const scanNotes: ScanNote[] = [];
      const threat = scanDocumentBytes(data, found.kind as 'pdf' | UploadImageKind, { notes: scanNotes });
      notes.push(...scanNotes);
      if (threat) return { inspection: refuse(FAMILY_OF_THREAT[threat.code], threat.code), notes };
    } else if (found.kind === 'docx' || found.kind === 'xlsx') {
      const office = inspectOfficeParts(data, found.kind, undefined, notes);
      if (!office.ok) return { inspection: refuse(office.family, office.code), notes };
    }
    return {
      inspection: { ok: true, kind: found.kind, mime, width: found.width, height: found.height },
      notes,
    };
  } catch {
    return { inspection: refuse('could_not_check', 'scan_budget'), notes };
  }
}
