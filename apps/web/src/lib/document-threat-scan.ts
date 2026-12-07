/**
 * ACTIVE-CONTENT SCANNING for uploaded documents — phase 2c of the upload
 * hardening brief.
 *
 * ═══ WHAT THIS IS FOR, AND WHY IT IS NOT A VIRUS SCANNER ═══
 *
 * `sniffFile` (lib/file-signature.ts) answers "are these bytes really a PDF?".
 * It cannot answer "is this PDF safe to open?", and those are different
 * questions: a file can be a perfectly well-formed PDF whose whole purpose is
 * to run something on the machine of the warehouse manager who opens it.
 *
 * The brief asked for malware scanning, and the obvious answer was ClamAV.
 * That answer does not survive contact with this workload — the reasoning is
 * recorded in the PR, but the short version is that ClamAV needs ~30 seconds
 * to load its signature database on a cold instance, and at roughly two dozen
 * document uploads a MONTH essentially every upload is a cold instance. Every
 * attachment would take half a minute, and the baked signatures would go stale
 * between deploys.
 *
 * More importantly, signatures answer the wrong question here. ClamAV
 * recognises KNOWN malware. It has little to say about a freshly-authored PDF
 * whose only payload is `/OpenAction << /S /Launch ... >>` — no known family,
 * no signature, and a clean verdict. Structural inspection catches exactly
 * that file, deterministically, in single-digit milliseconds, with no
 * signature freshness problem and no external dependency.
 *
 * These are complementary layers, not substitutes, and this one is the layer
 * that matches the actual threat: a vendor emails an "invoice", someone
 * attaches it to a PO, and someone else opens it.
 *
 * ═══ WHY IT INFLATES STREAMS ═══
 *
 * A scanner that greps raw PDF bytes for `/JavaScript` is theatre. Every
 * modern producer packs objects into `/ObjStm` streams compressed with
 * `/FlateDecode`, so the marker a naive scan looks for is simply not present
 * as those bytes — not through any evasion effort, just as a side effect of
 * normal PDF writing. Anything hidden there passes.
 *
 * So this decompresses stream objects (bounded — see the constants) and scans
 * the inflated content too. Without that step the check would report clean on
 * the majority of real-world PDFs carrying active content, which is worse than
 * having no check at all, because it would be believed.
 *
 * ═══ WHY IT NORMALISES `#xx` ESCAPES ═══
 *
 * PDF name tokens may write any character as `#` plus two hex digits, so
 * `/JavaScript` and `/J#61vaScript` are the SAME name to a reader and
 * different byte strings to a grep. That is the oldest PDF evasion there is.
 * Each name token is decoded before it is compared, so both spellings land on
 * the same entry.
 *
 * Decoding is done per-token rather than across the whole document on purpose:
 * a global find-and-replace of `#xx` would let an innocuous run of text
 * assemble into a marker it never contained.
 */
import { constants as zlibConstants, inflateRawSync, inflateSync } from 'node:zlib';

import type { SniffedFile } from './file-signature';
import {
  HEIF_MAX_TOP_LEVEL_BOXES_WALKED,
  IMAGE_MAX_PIXELS,
  IMAGE_NOTE_PIXELS,
  pictureStructure,
  pixelsOf,
} from './image-structure';

export type DocumentThreatCode =
  | 'pdf_javascript'
  | 'pdf_launch_action'
  | 'pdf_embedded_file'
  | 'pdf_rich_media'
  | 'pdf_encrypted'
  | 'pdf_scan_limit'
  // Stage 6d: a stream whose own dictionary names a filter that carries
  // document text, and whose data no reading of ours could decode at all.
  | 'pdf_unreadable_stream'
  | 'appended_payload'
  // Stage 6d: a picture whose header states more pixels than IMAGE_MAX_PIXELS.
  | 'image_too_many_pixels'
  // Stage 6d: a HEIC or AVIF that does not open with an ftyp box that fits in the file.
  | 'image_malformed'
  // Stage 6d: a HEIC or AVIF with more top-level boxes than the walk reads.
  | 'image_scan_limit'
  // The scan's own time or total-work budget ran out (part 6): the file could
  // not be checked, which is refused like every other bound below.
  | 'scan_budget';

export type DocumentThreat = {
  code: DocumentThreatCode;
  /** Operator-facing detail — safe to log, never rendered to an end user. */
  detail: string;
};

/**
 * WHAT THE SCAN NOTES AND DOES NOT REFUSE (stage 6d). A fixed word for a
 * shape that is unusual but common enough in honest files that refusing it
 * would turn people away: bytes after a picture's own end that are not a
 * known file (a phone's motion photo, a camera's trailer), a picture whose
 * structure the walk could not follow to its end, a large pixel count under
 * the ceiling, and PDF features that are left on purpose (see
 * PDF_ACTIVE_CONTENT). The caller counts them; nothing here records anything.
 * `bytes` is a length, never content.
 */
export type ScanNoteWord =
  | 'image_trailer'
  | 'image_structure_unread'
  | 'image_size_unread'
  | 'image_pixels_high'
  | 'pdf_xfa_form'
  | 'pdf_remote_action'
  | 'pdf_image_codec'
  | 'pdf_filter_unresolved'
  // Record mode of PDF_UNREADABLE_STREAM_MODE: the file was accepted as it
  // would have been before the rule existed.
  | 'pdf_unreadable_stream';

export interface ScanNote {
  word: ScanNoteWord;
  bytes?: number;
}

/*
 * No sentence for a person lives here (lab walk 5, F3): what a person is told
 * is one of three plain sentences in server/security/upload-checks.ts, none
 * of which says what this scan looks for. The code above stays in the
 * security event's reason (by its family), for admins and the console.
 */

// ───────────────────────── bounds ─────────────────────────
//
// Every one of these exists because the INPUT IS HOSTILE. A scanner that can
// be made to allocate without limit by the file it is scanning has replaced
// the threat it was looking for with a denial-of-service it created itself.

/**
 * Streams inflated per document. Generous — a fifty-page PDF legitimately has
 * hundreds — because this is not a quality bar, it is the ceiling on how many
 * times one upload can make us call into zlib. A document of a hundred thousand
 * two-byte streams costs nothing to write and a great deal to inspect.
 */
const MAX_STREAMS_INFLATED = 4096;

/** Per-stream inflated ceiling, enforced by zlib itself via `maxOutputLength`
 *  — it ABORTS at the limit rather than decompressing and then measuring, so
 *  a 40-byte stream that expands to 4 GB (a zip bomb) costs us 32 MB and a
 *  thrown error, not the 4 GB. */
const MAX_INFLATED_BYTES_PER_STREAM = 32 * 1024 * 1024;

/** Total inflated budget across the whole document — the many-medium-streams
 *  shape that slips under the per-stream cap. Sized so no honest PDF inside
 *  our upload limits can reach it: the bulk of a large real PDF is image data,
 *  which is /DCTDecode or /CCITTFaxDecode and does not inflate here at all. */
const MAX_TOTAL_INFLATED_BYTES = 256 * 1024 * 1024;

/**
 * The scan's TIME budget (part 6). Every bound above caps an amount; none
 * capped the clock, and inflateSync is synchronous, so a hostile document
 * could hold the request for as long as its streams took to inflate and
 * read. The clock is read between steps (before each stream, before each
 * trailer signature), so one step can run past it by at most what one step
 * costs. Running out is a verdict (`scan_budget`), never a shrug, for the
 * reason scanFlateStreams gives below. An honest document inside our upload
 * limits is checked in milliseconds.
 */
export const SCAN_TIME_BUDGET_MS = 4_000;

/**
 * The scan's TOTAL-WORK budget (part 6): every byte any step reads counts
 * once for each pass over it (the document's own text for each of its three
 * passes, each stream's compressed bytes and what it inflated to, each
 * image's bytes and its trailer once for each signature). Sized above what
 * the bounds above already allow for the largest file any upload path takes
 * (three passes over 25 MB, its streams, and the whole inflate budget), so
 * it never refuses a document those bounds accept; it is the one ceiling on
 * the whole scan whatever the file, the size or the caller. Running out is
 * `scan_budget`.
 */
export const SCAN_WORK_BUDGET_BYTES = 512 * 1024 * 1024;

/** What one scan may still spend, and the clock it reads. */
export interface ScanBudget {
  deadline: number;
  workLeft: number;
  now: () => number;
}

/** Overrides for the two budgets and the clock: for tests, never for callers. */
export interface ScanBudgetOptions {
  timeBudgetMs?: number;
  workBudgetBytes?: number;
  now?: () => number;
}

/** The budgets, and where the scan puts what it notes and does not refuse (stage 6d). */
export interface ScanOptions extends ScanBudgetOptions {
  notes?: ScanNote[];
  /** Tests pass the mode in; production leaves it to PDF_UNREADABLE_STREAM_MODE. */
  unreadableStreamMode?: UnreadableStreamMode;
}

/** What the unreadable-stream rule does: count a note and accept, or refuse. */
export type UnreadableStreamMode = 'record' | 'refuse';

/**
 * THE SWITCH for the `pdf_unreadable_stream` rule. 'record' accepts the file
 * exactly as before the rule existed and counts a note (an honest but slightly
 * damaged file from a copier or a broken export would otherwise be refused).
 * Change it to 'refuse' to turn the refusal on; it is fully implemented and
 * tested in both modes.
 */
export const PDF_UNREADABLE_STREAM_MODE: UnreadableStreamMode = 'record';

function budgetOf(options: ScanBudgetOptions | undefined): ScanBudget {
  const now = options?.now ?? (() => performance.now());
  return {
    deadline: now() + (options?.timeBudgetMs ?? SCAN_TIME_BUDGET_MS),
    workLeft: options?.workBudgetBytes ?? SCAN_WORK_BUDGET_BYTES,
    now,
  };
}

/** Spends `units` of work and reads the clock: a verdict when either is spent, else null. */
function spend(budget: ScanBudget, units: number): DocumentThreat | null {
  budget.workLeft -= units;
  if (budget.workLeft < 0) return { code: 'scan_budget', detail: 'total work budget spent' };
  if (budget.now() > budget.deadline) return { code: 'scan_budget', detail: 'time budget spent' };
  return null;
}

/**
 * The same two budgets for a check outside this module (stage 6d: the Word
 * and Excel container check in lib/upload-inspect.ts), so every check of an
 * upload has one clock and one work ceiling.
 */
export const startScanBudget = budgetOf;
export const spendScanBudget = spend;

/**
 * PDF name tokens that mean active content, keyed by the DECODED name.
 *
 * DELIBERATELY NOT LISTED, and each for a reason:
 *
 *  - `/OpenAction` and `/AA` (additional actions) are how a PDF says "do this
 *    on open". Both are overwhelmingly benign — `/OpenAction` is usually just
 *    "start on page 1" — and both are only dangerous when they point AT one of
 *    the entries below, which is caught on its own. Listing them would reject
 *    a large share of ordinary invoices for nothing.
 *  - `/XFA` (XML Forms Architecture) is a genuine exploit surface, but real
 *    government and vendor forms use it and rejecting those would be a
 *    frequent, confusing refusal.
 *  - `/SubmitForm` and `/ImportData` move data rather than execute; they are a
 *    different (and much weaker) concern than the brief's "execution path".
 *  - The script entry's short name. Three bytes of it turn up by chance in
 *    compressed data, so it refused honest files in proportion to their size
 *    (part 6 review); the actions that run a script are listed instead.
 *
 * The bar for this table is: no legitimate purchase order, invoice, packing
 * slip or delivery photo has any business containing it.
 */
const PDF_ACTIVE_CONTENT: ReadonlyArray<
  readonly [name: string, code: DocumentThreatCode, detail: string]
> = [
  ['JavaScript', 'pdf_javascript', '/JavaScript action'],
  ['Launch', 'pdf_launch_action', '/Launch action'],
  ['EmbeddedFile', 'pdf_embedded_file', '/EmbeddedFile stream'],
  // The catalog-level name tree. Matched separately because the comparison is
  // exact, so the singular entry above does not cover the plural.
  ['EmbeddedFiles', 'pdf_embedded_file', '/EmbeddedFiles name tree'],
  ['RichMedia', 'pdf_rich_media', '/RichMedia annotation'],
  ['Movie', 'pdf_rich_media', '/Movie annotation'],
  ['Sound', 'pdf_rich_media', '/Sound annotation'],
  // The action that plays a media clip (part 6).
  ['Rendition', 'pdf_rich_media', '/Rendition action'],
];

/**
 * Signatures for things that must never follow the end of an image.
 *
 * `cat photo.png payload.zip > photo.png` produces a file that is a valid
 * image to every viewer and a valid archive to every archive tool, because
 * ZIP readers locate the central directory by scanning BACKWARDS from the end
 * of the file. The image half is the disguise.
 */
const APPENDED_PAYLOAD_SIGNATURES: ReadonlyArray<{
  magic: readonly number[];
  detail: string;
  /** True for signatures short enough that a deep scan would match noise. */
  atStartOnly?: boolean;
}> = [
  { magic: [0x50, 0x4b, 0x03, 0x04], detail: 'ZIP local file header' },
  { magic: [0x50, 0x4b, 0x05, 0x06], detail: 'ZIP end-of-central-directory' },
  { magic: [0x52, 0x61, 0x72, 0x21], detail: 'RAR archive' },
  { magic: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], detail: '7-Zip archive' },
  { magic: [0x7f, 0x45, 0x4c, 0x46], detail: 'ELF executable' },
  // `MZ` is TWO bytes, so roughly one random 64 KB region contains it by
  // chance. Anchoring it to offset 0 of the trailing run is what keeps it a
  // signature rather than a coin toss — and offset 0 is exactly where a
  // concatenation puts it.
  { magic: [0x4d, 0x5a], detail: 'DOS/PE executable', atStartOnly: true },
];

// ───────────────────────── entry point ─────────────────────────

/**
 * Inspect a document for active content or a hidden payload.
 *
 * Returns the FIRST threat found, or null for clean. First-wins rather than
 * collect-all because the caller's only decision is accept/reject; enumerating
 * every problem in a file we are about to delete buys nothing.
 *
 * ⚠️ REQUIRES THE WHOLE FILE. Unlike `sniffFile`, which decides from a 4 KB
 * prefix, active content lives anywhere in the document — commonly in the
 * cross-reference region at the very END. Handing this a prefix produces a
 * confident "clean" on a file that was never examined, which is the single
 * most dangerous way to misuse it.
 */
export function scanDocumentBytes(
  data: Uint8Array,
  kind: SniffedFile['kind'],
  options?: ScanOptions,
): DocumentThreat | null {
  const budget = budgetOf(options);
  const notes = options?.notes ?? [];
  if (kind === 'pdf') {
    return scanPdf(data, budget, notes, options?.unreadableStreamMode ?? PDF_UNREADABLE_STREAM_MODE);
  }
  return scanImageTrailer(data, kind, budget) ?? scanPictureStructure(data, kind, budget, notes);
}

// ───────────────────────── PDF ─────────────────────────

function scanPdf(
  data: Uint8Array,
  budget: ScanBudget,
  notes: ScanNote[],
  mode: UnreadableStreamMode,
): DocumentThreat | null {
  // The document's text is read twice below (the /Encrypt look and the
  // active-content look), and the stream search walks it once more.
  const over = spend(budget, data.byteLength * 3);
  if (over) return over;

  // latin1 maps each byte to exactly one code unit and back, so the string is
  // a lossless view of the bytes. utf8 would MANGLE high bytes into U+FFFD and
  // silently destroy the very stream offsets we go on to slice.
  const text = Buffer.from(data).toString('latin1');

  // Encryption is checked first and refused outright: with encrypted streams
  // every check below is blind, so passing such a file would mean reporting
  // "clean" to mean "we could not look". Elsewhere in this codebase an
  // unreadable object fails closed (fetchObjectPrefix returning null, the
  // archive guard on a holdings-read error) and this is the same rule.
  if (pdfNameTokens(text).has('Encrypt')) {
    return { code: 'pdf_encrypted', detail: '/Encrypt dictionary present' };
  }

  const direct = findActiveContent(text, notes);
  if (direct) return direct;

  // …and again on what the compressed objects were hiding.
  return scanFlateStreams(data, text, budget, notes, mode);
}

function findActiveContent(text: string, notes?: ScanNote[]): DocumentThreat | null {
  const names = pdfNameTokens(text);
  for (const [name, code, detail] of PDF_ACTIVE_CONTENT) {
    if (names.has(name)) return { code, detail };
  }
  if (notes) {
    for (const [name, word] of PDF_NOTED_NAMES) {
      if (names.has(name) && !notes.some((n) => n.word === word)) notes.push({ word });
    }
  }
  return null;
}

/**
 * Names that are noted and never refused (stage 6d, record only): an XFA
 * form, an action that goes to or sends data to another file or address,
 * and the two picture codecs whose decoders are the concern rather than any
 * action. PDF_ACTIVE_CONTENT above says why the first two stay off it;
 * scanners write the codecs all the time.
 */
const PDF_NOTED_NAMES: ReadonlyArray<readonly [name: string, word: ScanNoteWord]> = [
  ['XFA', 'pdf_xfa_form'],
  ['GoToR', 'pdf_remote_action'],
  ['GoToE', 'pdf_remote_action'],
  ['SubmitForm', 'pdf_remote_action'],
  ['ImportData', 'pdf_remote_action'],
  ['JBIG2Decode', 'pdf_image_codec'],
  ['JPXDecode', 'pdf_image_codec'],
];

/**
 * Every `/Name` token in the text, with `#xx` escapes decoded.
 *
 * The character class is the one PDF actually permits in a name after the
 * slash, plus `#` for the escapes. 127 is the practical cap on name length in
 * the spec and also stops a megabyte of slashes from becoming one token.
 */
const PDF_NAME_TOKEN = /\/([A-Za-z0-9#+._-]{1,127})/g;

function pdfNameTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(PDF_NAME_TOKEN)) {
    // `match[1]` is the capture group, which a match guarantees; the guard is
    // for noUncheckedIndexedAccess, not for a case that can occur.
    out.add(decodePdfNameEscapes(match[1] ?? ''));
  }
  return out;
}

/** `J#61vaScript` → `JavaScript`. Applied to ONE token, never to the document. */
function decodePdfNameEscapes(raw: string): string {
  if (!raw.includes('#')) return raw;
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_whole, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * Inflate the `/FlateDecode` streams and scan what comes out, bounded on every
 * axis — and REFUSING rather than skipping when a bound is reached.
 *
 * ═══ WHY EXCEEDING A LIMIT IS A VERDICT, NOT A SHRUG ═══
 *
 * The first cut of this skipped any stream that blew its budget and carried on.
 * That is a hole you can drive a document through: pad an object stream out
 * past the cap with compressible filler, put the `/JavaScript` after the
 * padding, and the scanner declines to look and then reports clean. Every
 * bound becomes a hiding place.
 *
 * Any scanner with finite resources faces this, and the resolution is the one
 * ClamAV reaches with `--alert-exceeds-max`: hitting a limit means the file
 * could not be inspected, and "could not inspect" must not return the same
 * verdict as "inspected and found nothing". So a document that exhausts the
 * budget, the per-stream ceiling or the stream count is REFUSED. Same posture
 * as `/Encrypt` above, and the same the rest of this codebase takes on an
 * object it cannot read.
 *
 * The two zlib failures are deliberately NOT treated alike:
 *
 *   Z_DATA_ERROR          these bytes are not Flate at all — a /DCTDecode
 *                         JPEG, a font, or a keyword match inside binary data.
 *                         Nothing was hidden from us, because there was
 *                         nothing to decompress. Skip, silently.
 *
 *   ERR_BUFFER_TOO_LARGE  these bytes ARE Flate and we chose to stop reading.
 *                         Content exists that we did not see. Refuse.
 *
 * Streams are located by their `stream` / `endstream` keywords rather than by
 * parsing the cross-reference table, because a PDF built to hide something is
 * exactly the PDF whose xref lies. Keyword scanning sees what is physically in
 * the file. A stream is read as far as its data goes (a run that ends early
 * is read up to where it ends, and a stream with no `endstream` up to the end
 * of the file), and a stream written in hex or ASCII85 text is decoded first.
 */
function scanFlateStreams(
  data: Uint8Array,
  text: string,
  scanBudget: ScanBudget,
  notes: ScanNote[],
  mode: UnreadableStreamMode,
): DocumentThreat | null {
  const state: StreamState = { inflateLeft: MAX_TOTAL_INFLATED_BYTES };
  const objects = new PdfObjects(text);
  let searchFrom = 0;

  for (let n = 0; ; n += 1) {
    const kw = text.indexOf('stream', searchFrom);
    if (kw === -1) return null;

    if (n >= MAX_STREAMS_INFLATED) {
      return { code: 'pdf_scan_limit', detail: `more than ${MAX_STREAMS_INFLATED} streams` };
    }

    // The clock, before each stream (part 6).
    const late = spend(scanBudget, 0);
    if (late) return late;

    // The data starts after the line end that follows the keyword, and any
    // white space before it is skipped: no Flate, hex or ASCII85 data starts
    // with a white-space byte, so nothing of a stream is lost by it.
    let start = kw + 'stream'.length;
    while (start < text.length && PDF_WHITE_SPACE.has(text.charCodeAt(start))) start += 1;

    const end = text.indexOf('endstream', start);
    // No `endstream` after this keyword, so none after any later one either:
    // this stream is read to the end of the file, and it is the last.
    const last = end === -1;
    const stop = last ? data.length : end;
    searchFrom = stop + 'endstream'.length;

    if (stop > start) {
      // ═══ THE BUDGET IS A VERDICT BEFORE IT IS A NUMBER ═══
      //
      // Once the total inflate budget is spent, any further Flate stream is
      // content we would not see. Refuse HERE, before touching zlib: passing
      // `maxOutputLength: 0` to inflateSync throws ERR_OUT_OF_RANGE (Node
      // requires >= 1), and the previous shape of this loop caught that in the
      // generic "not Flate" branch below — so a document made of eight
      // cap-sized streams followed by a /JavaScript stream scanned CLEAN: the
      // payload was skipped as if it were a JPEG. Reproduced 2026-09-02 against
      // the real module; the regression test builds exactly that file.
      if (state.inflateLeft <= 0) {
        return { code: 'pdf_scan_limit', detail: 'total inflate budget exhausted' };
      }

      const byKeyword = readByKeyword(data, text, start, stop, state, scanBudget, notes);
      if ('threat' in byKeyword) return byKeyword.threat;

      // Stage 6d: the stream read again by what its own dictionary states.
      const further = readStreamFurther({
        data,
        text,
        kw,
        stop,
        keyword: byKeyword.read,
        objects,
        state,
        scanBudget,
        notes,
        mode,
      });
      if (further) return further;
    }

    if (last) {
      // The keywords still ahead are counted once (a file of keywords must not
      // cost the square of its size), and as many as the stream ceiling refuse
      // the document as they always did.
      const ahead = MAX_STREAMS_INFLATED - n;
      return countKeywordsFrom(text, kw + 'stream'.length, ahead) >= ahead
        ? { code: 'pdf_scan_limit', detail: `more than ${MAX_STREAMS_INFLATED} streams` }
        : null;
    }
  }
}

/** What is left of the document's total inflate budget, shared by every reading of every stream. */
interface StreamState {
  inflateLeft: number;
}

/**
 * How the keyword reading went: inflated to the end of its Flate data
 * (`complete`), inflated as far as the bytes go (`partial`: the data stops
 * before the Flate stream does), decoded from hex or ASCII85 (`decoded`), or
 * nothing read (`none`).
 */
type KeywordRead = 'complete' | 'partial' | 'decoded' | 'none';

/**
 * THE KEYWORD READING, as it always was (part 6): the bytes between the
 * keywords inflated, or decoded from hex or ASCII85 and then inflated, and
 * what comes out scanned. Now it also says how far it got (stage 6d).
 */
function readByKeyword(
  data: Uint8Array,
  text: string,
  start: number,
  stop: number,
  state: StreamState,
  scanBudget: ScanBudget,
  notes: ScanNote[],
): { read: KeywordRead } | { threat: DocumentThreat } {
  const raw = data.subarray(start, stop);
  let inflated: Buffer | null = null;
  let read: KeywordRead = 'none';
  const first = inflateBounded(raw, state.inflateLeft);
  if ('threat' in first) return first;
  if ('bytes' in first) {
    inflated = first.bytes;
    read = first.complete ? 'complete' : 'partial';
  } else {
    // Not Flate as it stands: a stream written as hex or ASCII85 text
    // (alone, or before a Flate filter) is decoded, its text scanned, and
    // what it decodes to inflated in turn.
    const decoded = decodeTextFilter(text, start, stop);
    if (decoded && 'threat' in decoded) return decoded;
    if (decoded) {
      read = 'decoded';
      const cost = spend(scanBudget, stop - start + decoded.bytes.byteLength);
      if (cost) return { threat: cost };
      const hit = findActiveContent(Buffer.from(decoded.bytes).toString('latin1'), notes);
      if (hit) return { threat: { ...hit, detail: `${hit.detail} (inside an encoded stream)` } };
      const second = inflateBounded(decoded.bytes, state.inflateLeft);
      if ('threat' in second) return second;
      if ('bytes' in second) inflated = second.bytes;
    }
  }

  if (inflated) {
    state.inflateLeft -= inflated.byteLength;
    // What this stream cost: its compressed bytes, and what it inflated to,
    // read by the name scan below.
    const over = spend(scanBudget, stop - start + inflated.byteLength);
    if (over) return { threat: over };
    const hit = findActiveContent(inflated.toString('latin1'), notes);
    if (hit) return { threat: { ...hit, detail: `${hit.detail} (inside a compressed stream)` } };
  }
  return { read };
}

/** PDF white space: NUL, tab, line feed, form feed, carriage return, space. */
const PDF_WHITE_SPACE: ReadonlySet<number> = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);

/**
 * One bounded inflate, of a zlib stream or (`raw`) of deflate data with no
 * zlib header. A run that ends early is read up to where it ends (what a
 * reader would show of it), and says so (`complete: false`). The two zlib
 * answers that mean "these bytes are not Flate" are the skip; any other
 * failure means content we did not see, and is a refusal.
 */
function inflateBounded(
  bytes: Uint8Array,
  budget: number,
  raw = false,
): { bytes: Buffer; complete: boolean } | { skip: true } | { threat: DocumentThreat } {
  const inflate = raw ? inflateRawSync : inflateSync;
  const maxOutputLength = Math.min(MAX_INFLATED_BYTES_PER_STREAM, budget);
  try {
    return { bytes: inflate(bytes, { maxOutputLength }), complete: true };
  } catch (e) {
    if ((e as { code?: string }).code !== 'Z_BUF_ERROR') return inflateFailure(e);
  }
  // The bytes stop before the Flate stream does: read as far as they go.
  try {
    return {
      bytes: inflate(bytes, { maxOutputLength, finishFlush: zlibConstants.Z_SYNC_FLUSH }),
      complete: false,
    };
  } catch (e) {
    return inflateFailure(e);
  }
}

function inflateFailure(e: unknown): { skip: true } | { threat: DocumentThreat } {
  const code = (e as { code?: string }).code;
  if (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR') return { skip: true };
  return {
    threat: {
      code: 'pdf_scan_limit',
      detail:
        code === 'ERR_BUFFER_TOO_LARGE'
          ? 'a stream larger than we will decompress'
          : `decompression stopped (${code ?? 'unknown error'})`,
    },
  };
}

// ═══════════════════ STAGE 6D: A STREAM READ BY ITS OWN DICTIONARY ═══════════════════
//
// The keyword reading above sees what is physically between the keywords. A
// reader also uses what the stream's dictionary says: how long its data is
// (/Length) and which filters decode it (/Filter). So each stream is read
// again, the way a reader would read it:
//   - from the line after `stream`, for the length /Length states (a direct
//     number, or a reference to an object that is one), when that runs past
//     the keyword `endstream`;
//   - past an `endstream` that falls inside its data, while the data read so
//     far stops before its Flate stream ends (at most READ_PAST_ENDSTREAM
//     times);
//   - through every filter its /Filter names that carries document text:
//     Flate (also with no zlib header, or a checksum that does not match),
//     LZW, RunLength, ASCIIHex and ASCII85, in the order named; an image
//     filter (DCT, CCITT, JBIG2, JPX) ends the reading, as pixels follow.
// What each step decodes is scanned like the rest. All of it spends the same
// budgets as the keyword reading.
//
// A stream is REFUSED as could not be checked in one case only: its own
// dictionary names a text filter first (or names its filter by a reference
// that cannot be followed), it is not a picture, it holds data, and no
// reading at all (the keyword one, by /Length, past an `endstream`, through
// its filters) decoded any of it. A stream that decodes in part is read in
// part, as a reader reads it. Pictures, fonts in image filters and streams
// with no filter are never refused here.

/** The most times a stream is read on past an `endstream` inside its data. */
const READ_PAST_ENDSTREAM = 8;

/** The filters whose output can carry document text, by full name. */
const TEXT_FILTERS: ReadonlySet<string> = new Set([
  'FlateDecode',
  'LZWDecode',
  'RunLengthDecode',
  'ASCIIHexDecode',
  'ASCII85Decode',
]);

/** The short names a filter may be written as. */
const FILTER_SHORT_NAMES: Readonly<Record<string, string>> = {
  Fl: 'FlateDecode',
  LZW: 'LZWDecode',
  RL: 'RunLengthDecode',
  AHx: 'ASCIIHexDecode',
  A85: 'ASCII85Decode',
  DCT: 'DCTDecode',
  CCF: 'CCITTFaxDecode',
};

/** The chains the keyword reading already reads in full when it succeeds. */
function keywordReadingCovers(chain: readonly string[]): boolean {
  const key = chain.join(' ');
  return (
    key === 'FlateDecode' ||
    key === 'ASCIIHexDecode' ||
    key === 'ASCII85Decode' ||
    key === 'ASCIIHexDecode FlateDecode' ||
    key === 'ASCII85Decode FlateDecode'
  );
}

interface FurtherReading {
  data: Uint8Array;
  text: string;
  /** Where the `stream` keyword is. */
  kw: number;
  /** Where the keyword reading stopped: the next `endstream`, or the end of the file. */
  stop: number;
  keyword: KeywordRead;
  objects: PdfObjects;
  state: StreamState;
  scanBudget: ScanBudget;
  notes: ScanNote[];
  mode: UnreadableStreamMode;
}

/** Where a stream's data starts by the format: after `stream`, spaces or tabs, and one line end. */
function streamDataStart(text: string, kw: number): number {
  let at = kw + 'stream'.length;
  while (text.charCodeAt(at) === 0x20 || text.charCodeAt(at) === 0x09) at += 1;
  if (text.charCodeAt(at) === 0x0d) at += text.charCodeAt(at + 1) === 0x0a ? 2 : 1;
  else if (text.charCodeAt(at) === 0x0a) at += 1;
  return at;
}

/** Whether `from` to `to` holds at least eight bytes that are not white space (data, not a gap). */
function holdsData(data: Uint8Array, from: number, to: number): boolean {
  let seen = 0;
  for (let i = from; i < to && seen < 8; i += 1) if (!PDF_WHITE_SPACE.has(data[i]!)) seen += 1;
  return seen >= 8;
}

/** The positions of up to `count` `endstream` keywords after `from`. */
function nextEndstreams(text: string, from: number, count: number): number[] {
  const out: number[] = [];
  let at = from;
  while (out.length < count) {
    const next = text.indexOf('endstream', at);
    if (next === -1) break;
    out.push(next);
    at = next + 'endstream'.length;
  }
  return out;
}

function readStreamFurther(c: FurtherReading): DocumentThreat | null {
  const head = c.objects.streamHead(c.kw, c.scanBudget);
  if (head && 'threat' in head) return head.threat;
  // A picture's data is read as it always was (the keyword reading), and
  // nothing more: what it decodes to is pixels.
  if (head?.picture) return null;

  const dataStart = streamDataStart(c.text, c.kw);
  const filters = head?.filters ?? null;
  const chain = Array.isArray(filters) && filters.length > 0 && TEXT_FILTERS.has(filters[0]!) ? filters : null;
  const unresolved = filters === 'unresolved';
  const length = head?.length ?? null;
  const byLength = length !== null && dataStart + length <= c.data.length && dataStart + length > c.stop;

  let read = c.keyword !== 'none';
  let complete = c.keyword === 'complete' || c.keyword === 'decoded';
  // The `endstream` keywords step 4 reads on to, found once.
  let ahead: number[] | null = null;
  const endsAhead = () => (ahead ??= nextEndstreams(c.text, c.stop + 'endstream'.length, READ_PAST_ENDSTREAM));
  // Hex or ASCII85 named first is decoded once for every reading below (FirstTextFilter).
  const firstText =
    chain && (chain[0] === 'ASCIIHexDecode' || chain[0] === 'ASCII85Decode')
      ? new FirstTextFilter(c.text, dataStart, chain[0], c.scanBudget, () =>
          Math.max(c.stop, byLength ? dataStart + length! : 0, ...endsAhead()),
        )
      : null;
  /** One more reading of the data up to `to`: a refusal, 'unreadable', or null when it read something. */
  const readTo = (to: number, how: readonly string[], lenient: boolean): DocumentThreat | 'unreadable' | null => {
    const first = how === chain && firstText ? firstText.upTo(to) : undefined;
    const decoded = decodeChain(c.data.subarray(dataStart, to), how, c.state, c.scanBudget, c.notes, lenient, first);
    if ('threat' in decoded) return decoded.threat;
    if (decoded.outcome === 'unreadable') return 'unreadable';
    read = true;
    complete = complete || decoded.complete;
    return null;
  };

  if (chain) {
    // 1. The keyword span through the stream's own filters, when the keyword
    //    reading does not read that chain, or read nothing of it.
    if ((!keywordReadingCovers(chain) || c.keyword === 'none') && c.stop > dataStart) {
      const out = readTo(c.stop, chain, true);
      if (out && out !== 'unreadable') return out;
    }
    // 2. By the length the dictionary states, when that runs past `endstream`.
    if (byLength) {
      const out = readTo(dataStart + length!, chain, true);
      if (out && out !== 'unreadable') return out;
    }
  }

  // 3. Flate data that stops at an `endstream` before its own end: read on
  //    past each `endstream` (strict zlib, as the keyword reading found it)
  //    until the data ends, stops being Flate, or READ_PAST_ENDSTREAM is
  //    reached with more ahead (could not be checked).
  if (c.keyword === 'partial' && !complete && (!chain || chain[0] === 'FlateDecode')) {
    const how = chain ?? ['FlateDecode'];
    const ends = nextEndstreams(c.text, c.stop + 'endstream'.length, READ_PAST_ENDSTREAM + 1);
    const targets = ends.slice(0, READ_PAST_ENDSTREAM);
    if (targets.length < READ_PAST_ENDSTREAM) targets.push(c.data.length);
    for (const to of targets) {
      const out = readTo(to, how, false);
      if (out === 'unreadable') break;
      if (out) return out;
      if (complete) break;
    }
    if (!complete && ends.length > READ_PAST_ENDSTREAM) {
      const short = lastReadStillShort(c, dataStart, targets.at(-1)!);
      if (short !== false) {
        return short === true
          ? { code: 'pdf_scan_limit', detail: 'a stream read on past more endstream keywords than we follow' }
          : short;
      }
    }
  }

  // 4. Hex or ASCII85 text with no end marker before `endstream`: read on
  //    past each `endstream` until one reading decodes.
  if (!read && chain && (chain[0] === 'ASCIIHexDecode' || chain[0] === 'ASCII85Decode')) {
    for (const to of endsAhead()) {
      const out = readTo(to, chain, true);
      if (out && out !== 'unreadable') return out;
      if (read) break;
    }
  }

  if (read) {
    if (unresolved && !c.notes.some((n) => n.word === 'pdf_filter_unresolved')) {
      c.notes.push({ word: 'pdf_filter_unresolved' });
    }
    return null;
  }
  // THE ONE REFUSAL (see above): a stream that is not a picture, whose
  // dictionary names a text filter first or its filter by a reference that
  // cannot be followed, that holds data, and of which nothing was read.
  if (!head || !(chain || unresolved) || !holdsData(c.data, dataStart, c.stop)) return null;
  if (c.mode === 'record') {
    if (!c.notes.some((n) => n.word === 'pdf_unreadable_stream')) {
      c.notes.push({ word: 'pdf_unreadable_stream' });
    }
    return null;
  }
  return { code: 'pdf_unreadable_stream', detail: 'a stream its own filters name could not be read' };
}

/** Whether the strict Flate reading up to `to` still stops before its data ends (charged before it runs). */
function lastReadStillShort(c: FurtherReading, dataStart: number, to: number): boolean | DocumentThreat {
  const over = spend(c.scanBudget, to - dataStart);
  if (over) return over;
  const out = inflateBounded(c.data.subarray(dataStart, to), Math.max(1, c.state.inflateLeft));
  return 'bytes' in out && !out.complete;
}

/**
 * A stream whose own filters start with ASCIIHexDecode or ASCII85Decode is
 * read from the same place to several ends (steps 1, 2 and 4 above). The text
 * is decoded once, and where that decode stopped answers every reading (see
 * TextStop): one that ends after the stop gets the same answer, one that ends
 * before it runs out of data. Only when a decode ran out with no stop is the
 * text decoded again, once, to the farthest end any reading asks for. Each
 * decode is charged to the work budget, and the clock read, before it runs.
 */
class FirstTextFilter {
  private last: { answer: FilterStep; stop: TextStop } | null = null;

  constructor(
    private readonly text: string,
    private readonly from: number,
    private readonly filter: 'ASCIIHexDecode' | 'ASCII85Decode',
    private readonly scanBudget: ScanBudget,
    private readonly farthest: () => number,
  ) {}

  upTo(to: number): FilterStep {
    const last = this.last;
    if (last && (!last.stop.ranOut || to <= last.stop.at)) return to > last.stop.at ? last.answer : null;
    const end = last ? Math.max(to, this.farthest()) : to;
    const over = spend(this.scanBudget, end - this.from);
    if (over) return { threat: over };
    const stop: TextStop = { ranOut: true, at: end };
    const out =
      this.filter === 'ASCIIHexDecode'
        ? decodeAsciiHex(this.text, this.from, end, stop)
        : decodeAscii85(this.text, this.from, end, stop);
    const answer: FilterStep = !out || 'threat' in out ? out : { bytes: out.bytes, complete: true };
    this.last = { answer, stop };
    return to > stop.at ? answer : null;
  }
}

type ChainOutcome = { outcome: 'read' | 'unreadable'; complete: boolean } | { threat: DocumentThreat };

/**
 * The stream's data through `chain`, filter by filter, each step's output
 * scanned (`lenient`: see decodeOneFilter). Any filter not in TEXT_FILTERS
 * ends the reading: an image filter (DCT, CCITT, JBIG2, JPX), after which
 * pixels follow, or one no reader of ours decodes.
 * `unreadable` when a text filter decodes none of its input.
 */
function decodeChain(
  bytes: Uint8Array,
  chain: readonly string[],
  state: StreamState,
  scanBudget: ScanBudget,
  notes: ScanNote[],
  lenient: boolean,
  first?: FilterStep,
): ChainOutcome {
  let current = bytes;
  let complete = true;
  for (const [n, filter] of chain.entries()) {
    if (!TEXT_FILTERS.has(filter)) break;
    if (state.inflateLeft <= 0) {
      return { threat: { code: 'pdf_scan_limit', detail: 'total inflate budget exhausted' } };
    }
    // The first filter's answer, when the caller already has it (FirstTextFilter).
    const step =
      n === 0 && first !== undefined
        ? first
        : decodeOneFilter(filter, current, state.inflateLeft, lenient, scanBudget);
    if (step && 'threat' in step) return step;
    if (!step) return { outcome: 'unreadable', complete: false };
    state.inflateLeft -= step.bytes.byteLength;
    // Its input was charged before it ran; what it decoded to is read by the name scan.
    const over = spend(scanBudget, step.bytes.byteLength);
    if (over) return { threat: over };
    const hit = findActiveContent(Buffer.from(step.bytes).toString('latin1'), notes);
    if (hit) return { threat: { ...hit, detail: `${hit.detail} (inside a stream read by its own filters)` } };
    complete = complete && step.complete;
    current = step.bytes;
  }
  return { outcome: 'read', complete };
}

type FilterStep = { bytes: Uint8Array; complete: boolean } | { threat: DocumentThreat } | null;

/**
 * One filter over `bytes`, its output held to the per-stream ceiling and
 * `left`. Flate is read leniently (readFlateLeniently) unless `lenient` is
 * false: the reading on past an `endstream`, which follows zlib data the
 * keyword reading already found. Every attempt at the bytes, whether or not
 * it decodes, is charged to the work budget and the clock read before it
 * runs.
 */
function decodeOneFilter(
  filter: string,
  bytes: Uint8Array,
  left: number,
  lenient: boolean,
  scanBudget: ScanBudget,
): FilterStep {
  const cap = Math.min(MAX_INFLATED_BYTES_PER_STREAM, left);
  const over = spend(scanBudget, bytes.byteLength);
  if (over) return { threat: over };
  switch (filter) {
    case 'FlateDecode': {
      if (lenient) return readFlateLeniently(bytes, left, scanBudget);
      const strict = inflateBounded(bytes, left);
      return 'skip' in strict ? null : strict;
    }
    case 'LZWDecode': {
      const early = lzwDecode(bytes, 1, cap);
      if (early) return early;
      const again = spend(scanBudget, bytes.byteLength);
      return again ? { threat: again } : lzwDecode(bytes, 0, cap);
    }
    case 'RunLengthDecode':
      return runLengthDecode(bytes, cap);
    case 'ASCIIHexDecode':
    case 'ASCII85Decode': {
      const asText = Buffer.from(bytes).toString('latin1');
      const out =
        filter === 'ASCIIHexDecode'
          ? decodeAsciiHex(asText, 0, asText.length)
          : decodeAscii85(asText, 0, asText.length);
      if (!out || 'threat' in out) return out;
      return { bytes: out.bytes, complete: true };
    }
    default:
      return null;
  }
}

/**
 * Flate as a reader takes it: a zlib stream; else, when the first two bytes
 * are a zlib header, the deflate data after them (no checksum is compared);
 * else the bytes as deflate data with no header. The first attempt is charged
 * by the caller; each further one is charged here before it runs.
 */
function readFlateLeniently(bytes: Uint8Array, left: number, scanBudget: ScanBudget): FilterStep {
  const zlib = inflateBounded(bytes, left);
  if (!('skip' in zlib)) return zlib;
  if (hasZlibHeader(bytes)) {
    const over = spend(scanBudget, bytes.byteLength);
    if (over) return { threat: over };
    const afterHeader = inflateBounded(bytes.subarray(2), left, true);
    if (!('skip' in afterHeader)) return afterHeader;
  }
  const over = spend(scanBudget, bytes.byteLength);
  if (over) return { threat: over };
  const bare = inflateBounded(bytes, left, true);
  return 'skip' in bare ? null : bare;
}

/** A zlib header: deflate, a window of at most 32 KiB, no preset dictionary, and its check bits. */
function hasZlibHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  const cmf = bytes[0]!;
  const flg = bytes[1]!;
  return (cmf & 0x0f) === 8 && cmf >> 4 <= 7 && (flg & 0x20) === 0 && ((cmf << 8) | flg) % 31 === 0;
}

/**
 * LZWDecode (ISO 32000-1, 7.4.4): codes of 9 to 12 bits, 256 clears the
 * table, 257 ends the data, and the code width grows one code early when
 * `earlyChange` is 1 (the default). Read as far as the codes make sense;
 * null when not one byte came out. The output is held to `cap`.
 */
function lzwDecode(bytes: Uint8Array, earlyChange: 0 | 1, cap: number): FilterStep {
  const out = new DecodedBytes(cap);
  const prefix = new Int16Array(4096).fill(-1);
  const suffix = new Uint8Array(4096);
  const firstByte = new Uint8Array(4096);
  for (let i = 0; i < 256; i += 1) {
    suffix[i] = i;
    firstByte[i] = i;
  }
  const stack = new Uint8Array(4096);
  /** The bytes of table entry `code`, written out; false when the ceiling is passed. */
  const emit = (code: number): boolean => {
    let n = 0;
    for (let c = code; c !== -1 && n < stack.length; c = prefix[c]!) stack[n++] = suffix[c]!;
    while (n > 0) if (!out.push(stack[--n]!)) return false;
    return true;
  };
  const done = (complete: boolean): FilterStep =>
    out.length > 0 || complete ? { bytes: out.bytes(), complete } : null;
  let next = 258;
  let width = 9;
  let prev = -1;
  let bits = 0;
  let held = 0;
  let i = 0;
  for (;;) {
    while (held < width) {
      if (i >= bytes.length) return done(false);
      bits = ((bits << 8) | bytes[i++]!) & 0xffffff;
      held += 8;
    }
    held -= width;
    const code = (bits >>> held) & ((1 << width) - 1);
    if (code === 256) {
      next = 258;
      width = 9;
      prev = -1;
      continue;
    }
    if (code === 257) return done(true);
    let added: number;
    if (code < 256 || (code >= 258 && code < next)) {
      if (!emit(code)) return { threat: TOO_LARGE_DECODED };
      added = firstByte[code]!;
    } else if (code === next && prev !== -1) {
      // The entry this code is about to name: the previous entry and its own first byte.
      if (!emit(prev) || !out.push(firstByte[prev]!)) return { threat: TOO_LARGE_DECODED };
      added = firstByte[prev]!;
    } else {
      return done(false);
    }
    if (prev !== -1 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = added;
      firstByte[next] = firstByte[prev]!;
      next += 1;
      if (next + earlyChange >= 1 << width && width < 12) width += 1;
    }
    prev = code;
  }
}

/**
 * RunLengthDecode (ISO 32000-1, 7.4.5): a length byte of 0 to 127 copies
 * that many plus one bytes, 129 to 255 repeats the next byte 257 minus that
 * many times, and 128 ends the data. null when not one byte came out. The
 * output is held to `cap`.
 */
function runLengthDecode(bytes: Uint8Array, cap: number): FilterStep {
  const out = new DecodedBytes(cap);
  let i = 0;
  while (i < bytes.length) {
    const n = bytes[i++]!;
    if (n === 128) return { bytes: out.bytes(), complete: true };
    if (n < 128) {
      const stop = Math.min(i + n + 1, bytes.length);
      for (; i < stop; i += 1) if (!out.push(bytes[i]!)) return { threat: TOO_LARGE_DECODED };
    } else {
      if (i >= bytes.length) break;
      const b = bytes[i++]!;
      for (let k = 0; k < 257 - n; k += 1) if (!out.push(b)) return { threat: TOO_LARGE_DECODED };
    }
  }
  return out.length > 0 ? { bytes: out.bytes(), complete: false } : null;
}

// ─────────── the stream's dictionary: found by the object it opens ───────────

/** What a stream's dictionary states that the reading above uses. */
interface StreamHead {
  /** Full filter names in order; 'unresolved' when /Filter is a reference that cannot be followed; [] for none. */
  filters: string[] | 'unresolved';
  /** /Length, a direct number or a reference to one; null when neither. */
  length: number | null;
  /** A picture: /Subtype /Image, or /Width and /Height, and no /First (an object stream has one). */
  picture: boolean;
}

type PdfValue =
  | { kind: 'name'; name: string }
  | { kind: 'int'; value: number }
  | { kind: 'ref'; key: number }
  | { kind: 'array'; items: PdfValue[] }
  | { kind: 'dict'; entries: Map<string, PdfValue> }
  | { kind: 'other' };

/** An object header `N G obj`: the number, the generation, then the keyword. */
const PDF_OBJECT_HEADER = /(\d{1,10})[\0\t\n\f\r ]{1,64}(\d{1,5})[\0\t\n\f\r ]{1,64}obj(?![A-Za-z0-9_])/g;
/** The most objects whose position is kept to follow a reference. */
const PDF_MAX_OBJECTS_KEPT = 262_144;
/** The most bytes a stream's dictionary is read for. */
const PDF_MAX_HEAD_BYTES = 64 * 1024;
/** How many object headers back from a stream its dictionary is looked for. */
const PDF_HEADS_TRIED = 8;
/** The deepest a dictionary or array may nest before it is not read. */
const PDF_MAX_DEPTH = 32;

const refKey = (num: number, gen: number): number => num * 65_536 + gen;

/**
 * The document's object headers, found once (one pass over the text, the
 * first time a stream is read), and each stream's dictionary read from the
 * object header before it. Every object's head is read at most once; each
 * read spends its length against the work budget.
 */
class PdfObjects {
  private starts: number[] | null = null;
  private readonly positions = new Map<number, number>();
  private readonly heads = new Map<number, { dictEnd: number; streamAt: number; dict: Map<string, PdfValue> } | null>();
  private readonly resolved = new Map<number, PdfValue | null>();

  constructor(private readonly text: string) {}

  private index(budget: ScanBudget): DocumentThreat | null {
    if (this.starts) return null;
    const over = spend(budget, this.text.length);
    if (over) return over;
    this.starts = [];
    for (const m of this.text.matchAll(new RegExp(PDF_OBJECT_HEADER.source, 'g'))) {
      const body = m.index + m[0].length;
      this.starts.push(body);
      const key = refKey(Number(m[1]), Number(m[2]));
      if (this.positions.size < PDF_MAX_OBJECTS_KEPT || this.positions.has(key)) this.positions.set(key, body);
    }
    return null;
  }

  /** The dictionary of the stream whose `stream` keyword is at `kw`, or null when none opens it. */
  streamHead(kw: number, budget: ScanBudget): StreamHead | { threat: DocumentThreat } | null {
    const missing = this.index(budget);
    if (missing) return { threat: missing };
    const starts = this.starts!;
    // The last object header before the keyword.
    let lo = 0;
    let hi = starts.length - 1;
    let last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! < kw) {
        last = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    for (let k = 0; k < PDF_HEADS_TRIED && last - k >= 0; k += 1) {
      const at = starts[last - k]!;
      if (kw - at > PDF_MAX_HEAD_BYTES) break;
      const head = this.head(at, budget);
      if (head && 'threat' in head) return head;
      if (head && head.streamAt === kw) return this.describe(head.dict);
    }
    return null;
  }

  private head(at: number, budget: ScanBudget) {
    const known = this.heads.get(at);
    if (known !== undefined) return known;
    const reader = new PdfReader(this.text, at, Math.min(this.text.length, at + PDF_MAX_HEAD_BYTES));
    reader.space();
    let head: { dictEnd: number; streamAt: number; dict: Map<string, PdfValue> } | null = null;
    if (this.text.startsWith('<<', reader.pos)) {
      reader.pos += 2;
      const dict = reader.dict(1);
      if (dict) {
        const dictEnd = reader.pos;
        reader.space();
        head = { dictEnd, streamAt: this.text.startsWith('stream', reader.pos) ? reader.pos : -1, dict: dict.entries };
      }
    }
    this.heads.set(at, head);
    const over = spend(budget, reader.pos - at);
    if (over) return { threat: over };
    return head;
  }

  /** A reference followed to its value (at most two steps), or null. */
  private follow(value: PdfValue | undefined): PdfValue | null {
    let v: PdfValue | null = value ?? null;
    for (let hop = 0; hop < 2 && v?.kind === 'ref'; hop += 1) {
      const key = v.key;
      if (!this.resolved.has(key)) {
        const at = this.positions.get(key);
        this.resolved.set(key, at === undefined ? null : new PdfReader(this.text, at, Math.min(this.text.length, at + 4096)).value(0));
      }
      v = this.resolved.get(key) ?? null;
    }
    return v?.kind === 'ref' ? null : v;
  }

  private describe(dict: Map<string, PdfValue>): StreamHead {
    const filters = this.filterNames(dict.get('Filter'));
    const length = this.follow(dict.get('Length'));
    const subtype = dict.get('Subtype');
    const picture =
      ((subtype?.kind === 'name' && subtype.name === 'Image') || (dict.has('Width') && dict.has('Height'))) &&
      !dict.has('First');
    return { filters, length: length?.kind === 'int' ? length.value : null, picture };
  }

  private filterNames(value: PdfValue | undefined): string[] | 'unresolved' {
    if (value === undefined) return [];
    const v = this.follow(value);
    if (!v) return 'unresolved';
    const items = v.kind === 'array' ? v.items : [v];
    const names: string[] = [];
    for (const item of items) {
      const named = this.follow(item);
      if (!named) return 'unresolved';
      if (named.kind !== 'name') return names;
      names.push(FILTER_SHORT_NAMES[named.name] ?? named.name);
    }
    return names;
  }
}

/** PDF delimiters: ( ) < > [ ] { } / % */
const PDF_DELIMITERS: ReadonlySet<number> = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

/**
 * A reader of PDF values over the document text from `pos` up to `limit`:
 * enough to take a stream's dictionary apart (names, numbers, references,
 * arrays, nested dictionaries; strings are passed over). null for anything
 * it does not read, past `limit`, or nested deeper than PDF_MAX_DEPTH.
 */
class PdfReader {
  constructor(
    private readonly text: string,
    public pos: number,
    private readonly limit: number,
  ) {}

  private at(offset = 0): number {
    const i = this.pos + offset;
    return i < this.limit ? this.text.charCodeAt(i) : -1;
  }

  /** Passes over white space and comments. */
  space(): void {
    for (;;) {
      const c = this.at();
      if (c === -1) return;
      if (PDF_WHITE_SPACE.has(c)) {
        this.pos += 1;
      } else if (c === 0x25) {
        while (this.at() !== -1 && this.at() !== 0x0a && this.at() !== 0x0d) this.pos += 1;
      } else {
        return;
      }
    }
  }

  /** A run of regular characters. */
  private word(): string {
    const from = this.pos;
    for (let c = this.at(); c !== -1 && !PDF_WHITE_SPACE.has(c) && !PDF_DELIMITERS.has(c); c = this.at()) {
      this.pos += 1;
    }
    return this.text.slice(from, this.pos);
  }

  value(depth: number): PdfValue | null {
    if (depth > PDF_MAX_DEPTH) return null;
    this.space();
    const c = this.at();
    if (c === -1) return null;
    if (c === 0x3c && this.at(1) === 0x3c) {
      this.pos += 2;
      return this.dict(depth + 1);
    }
    if (c === 0x3c) {
      while (this.at() !== -1 && this.at() !== 0x3e) this.pos += 1;
      if (this.at() === -1) return null;
      this.pos += 1;
      return { kind: 'other' };
    }
    if (c === 0x28) return this.literalString() ? { kind: 'other' } : null;
    if (c === 0x5b) {
      this.pos += 1;
      const items: PdfValue[] = [];
      for (;;) {
        this.space();
        if (this.at() === -1) return null;
        if (this.at() === 0x5d) {
          this.pos += 1;
          return { kind: 'array', items };
        }
        const item = this.value(depth + 1);
        if (!item) return null;
        items.push(item);
      }
    }
    if (c === 0x2f) {
      this.pos += 1;
      return { kind: 'name', name: decodePdfNameEscapes(this.word()) };
    }
    if (PDF_DELIMITERS.has(c)) return null;
    const word = this.word();
    if (word === '') return null;
    if (/^\d{1,10}$/.test(word)) {
      // `N G R` is a reference; anything else is the number alone.
      const after = this.pos;
      this.space();
      const gen = this.word();
      this.space();
      if (/^\d{1,5}$/.test(gen) && this.word() === 'R') return { kind: 'ref', key: refKey(Number(word), Number(gen)) };
      this.pos = after;
      return { kind: 'int', value: Number(word) };
    }
    return { kind: 'other' };
  }

  /** A dictionary's entries after its `<<`, up to and past its `>>`; a later key wins, as readers take it. */
  dict(depth: number): { kind: 'dict'; entries: Map<string, PdfValue> } | null {
    if (depth > PDF_MAX_DEPTH) return null;
    const entries = new Map<string, PdfValue>();
    for (;;) {
      this.space();
      const c = this.at();
      if (c === -1) return null;
      if (c === 0x3e && this.at(1) === 0x3e) {
        this.pos += 2;
        return { kind: 'dict', entries };
      }
      if (c !== 0x2f) return null;
      this.pos += 1;
      const key = decodePdfNameEscapes(this.word());
      const value = this.value(depth);
      if (!value) return null;
      entries.set(key, value);
    }
  }

  /** Passes over a literal string: nested parentheses, and a backslash escapes the next character. */
  private literalString(): boolean {
    let depth = 0;
    for (let c = this.at(); c !== -1; c = this.at()) {
      this.pos += 1;
      if (c === 0x5c) {
        this.pos += 1;
      } else if (c === 0x28) {
        depth += 1;
      } else if (c === 0x29) {
        depth -= 1;
        if (depth === 0) return true;
      }
    }
    return false;
  }
}

/**
 * A stream written as ASCIIHexDecode or ASCII85Decode text, decoded; null
 * when the bytes from `from` are not that (the first character that is not
 * the filter's alphabet or white space ends the attempt, so binary data costs
 * one byte). The decoded size is held to the per-stream ceiling.
 */
function decodeTextFilter(
  text: string,
  from: number,
  to: number,
): { bytes: Uint8Array } | { threat: DocumentThreat } | null {
  const first = text.charCodeAt(from);
  const isHex = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
  if (isHex(first)) {
    const hex = decodeAsciiHex(text, from, to);
    if (hex) return hex;
  }
  // ASCII85's alphabet holds the hex digits too, so a stream that was not
  // hex is still tried as ASCII85.
  if ((first >= 0x21 && first <= 0x75) || first === 0x7a) return decodeAscii85(text, from, to);
  return null;
}

const TOO_LARGE_DECODED: DocumentThreat = {
  code: 'pdf_scan_limit',
  detail: 'a stream larger than we will decompress',
};

/** A byte buffer that grows as it is written, up to the per-stream ceiling (or a lower `cap`). */
class DecodedBytes {
  private buf = new Uint8Array(4096);
  length = 0;
  constructor(private readonly cap: number = MAX_INFLATED_BYTES_PER_STREAM) {}
  /** False when one more byte would pass the ceiling. */
  push(byte: number): boolean {
    if (this.length >= this.cap) return false;
    if (this.length >= this.buf.length) {
      const grown = new Uint8Array(Math.min(this.buf.length * 2, this.cap));
      grown.set(this.buf);
      this.buf = grown;
    }
    this.buf[this.length++] = byte;
    return true;
  }
  bytes(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }
}

/**
 * Where a hex or ASCII85 decode stopped (stage 6d), filled in when the caller
 * asks. `at` is the last position the answer depends on: a decode of the same
 * text from the same place that ends after `at` stops there with the same
 * answer, and one that ends at or before it runs out of data first (null).
 * `ranOut` means the decode reached its end with no stop at all.
 */
interface TextStop {
  ranOut: boolean;
  at: number;
}

type TextDecoded = { bytes: Uint8Array } | { threat: DocumentThreat } | null;

/** The decode's answer, with where it stopped written to `stop` when one is given. */
function stoppedAt(stop: TextStop | undefined, at: number, answer: TextDecoded): TextDecoded {
  if (stop) {
    stop.ranOut = false;
    stop.at = at;
  }
  return answer;
}

/** ASCIIHexDecode: hex digit pairs up to `>`, white space ignored. */
function decodeAsciiHex(text: string, from: number, to: number, stop?: TextStop): TextDecoded {
  const out = new DecodedBytes();
  let high = -1;
  for (let i = from; i < to; i += 1) {
    const c = text.charCodeAt(i);
    if (PDF_WHITE_SPACE.has(c)) continue;
    if (c === 0x3e /* > */) {
      if (high >= 0 && !out.push(high << 4)) return stoppedAt(stop, i, { threat: TOO_LARGE_DECODED });
      return stoppedAt(stop, i, out.length > 0 ? { bytes: out.bytes() } : null);
    }
    const v =
      c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
    if (v < 0) return stoppedAt(stop, i, null);
    if (high < 0) {
      high = v;
    } else {
      if (!out.push((high << 4) | v)) return stoppedAt(stop, i, { threat: TOO_LARGE_DECODED });
      high = -1;
    }
  }
  if (stop) Object.assign(stop, { ranOut: true, at: to });
  return null;
}

/** ASCII85Decode: an optional `<~`, groups of five up to `~>`, `z` for four zeros, white space ignored. */
function decodeAscii85(text: string, from: number, to: number, stop?: TextStop): TextDecoded {
  let i = from;
  if (text.charCodeAt(i) === 0x3c && text.charCodeAt(i + 1) === 0x7e) i += 2;
  const out = new DecodedBytes();
  const group: number[] = [];
  /** The group's value as `count` bytes (a short group is padded with `u`). */
  const emit = (count: number): 'ok' | 'not_ascii85' | 'too_large' => {
    let v = 0;
    for (let k = 0; k < 5; k += 1) v = v * 85 + (group[k] ?? 84);
    if (v > 0xffffffff) return 'not_ascii85';
    for (let k = 0; k < count; k += 1) if (!out.push((v >>> (24 - 8 * k)) & 0xff)) return 'too_large';
    return 'ok';
  };
  for (; i < to; i += 1) {
    const c = text.charCodeAt(i);
    if (PDF_WHITE_SPACE.has(c)) continue;
    if (c === 0x7e /* ~ */) {
      // The answer here also depends on the character after `~`.
      if (text.charCodeAt(i + 1) !== 0x3e || group.length === 1) return stoppedAt(stop, i + 1, null);
      if (group.length > 0) {
        const tail = emit(group.length - 1);
        if (tail === 'too_large') return stoppedAt(stop, i + 1, { threat: TOO_LARGE_DECODED });
        if (tail === 'not_ascii85') return stoppedAt(stop, i + 1, null);
      }
      return stoppedAt(stop, i + 1, out.length > 0 ? { bytes: out.bytes() } : null);
    }
    if (c === 0x7a /* z */ && group.length === 0) {
      for (let k = 0; k < 4; k += 1) if (!out.push(0)) return stoppedAt(stop, i, { threat: TOO_LARGE_DECODED });
      continue;
    }
    if (c < 0x21 || c > 0x75) return stoppedAt(stop, i, null);
    group.push(c - 0x21);
    if (group.length === 5) {
      const full = emit(4);
      if (full === 'too_large') return stoppedAt(stop, i, { threat: TOO_LARGE_DECODED });
      if (full === 'not_ascii85') return stoppedAt(stop, i, null);
      group.length = 0;
    }
  }
  if (stop) Object.assign(stop, { ranOut: true, at: to });
  return null;
}

/**
 * How many `stream` keywords start at or after `from`, counting at most
 * `cap` (one pass, never more than the text once).
 */
function countKeywordsFrom(text: string, from: number, cap: number): number {
  let count = 0;
  let at = from;
  while (count < cap) {
    const kw = text.indexOf('stream', at);
    if (kw === -1) break;
    count += 1;
    at = kw + 'stream'.length;
  }
  return count;
}

// ───────────────────────── images ─────────────────────────

/**
 * Whether anything recognisably archive- or executable-shaped follows the
 * image's own end-of-data marker.
 *
 * Note what this does NOT do: it does not reject trailing bytes as such.
 * Cameras and editors leave padding, thumbnails and metadata after the marker
 * all the time, and refusing those would reject a large share of genuine
 * phone photos. Only a recognised payload signature is a threat.
 */
function scanImageTrailer(
  data: Uint8Array,
  kind: Exclude<SniffedFile['kind'], 'pdf'>,
  budget: ScanBudget,
): DocumentThreat | null {
  // Finding the image's end reads it once, back from its last byte.
  const over = spend(budget, data.byteLength);
  if (over) return over;
  const end = imageDataEnd(data, kind);
  // null = we do not know where this format ends, so we cannot say anything
  // about what follows it. Reporting "clean" would be a guess; reporting a
  // threat would be a false positive. Silence is the honest answer, and the
  // sniffer has already established the file IS this format.
  if (end === null || end >= data.length) return null;
  return searchAfterPicture(data, end, budget);
}

/**
 * The search for an archive or program signature anywhere after `end` (only
 * at `end` for one that is too short to mean anything elsewhere).
 */
function searchAfterPicture(data: Uint8Array, end: number, budget: ScanBudget): DocumentThreat | null {
  const trailer = data.subarray(end);
  for (const sig of APPENDED_PAYLOAD_SIGNATURES) {
    // Each signature reads the trailer once more (part 6).
    const spent = spend(budget, trailer.byteLength);
    if (spent) return spent;
    const at = sig.atStartOnly
      ? startsWith(trailer, sig.magic)
        ? 0
        : -1
      : indexOfMagic(trailer, sig.magic);
    if (at !== -1) {
      return {
        code: 'appended_payload',
        detail: `${sig.detail} ${at + end} bytes into the file, after the image ends at ${end}`,
      };
    }
  }
  return null;
}

/**
 * THE PICTURE'S OWN STRUCTURE (stage 6d), after the search above, which is
 * kept exactly as it was (so nothing it refuses is accepted now, and a
 * motion photo is judged by it exactly as before):
 *   - the walk FORWARD along the picture's own structure (lib/image-
 *     structure.ts) to the end that structure states: PNG to its first IEND,
 *     JPEG through its segments and scans to its own EOI, WebP to its last
 *     chunk, HEIC and AVIF to the end of their top-level boxes;
 *   - what follows that end is REFUSED when it begins, or begins after
 *     a run of zero bytes, with a known file signature
 *     (TRAILER_START_SIGNATURES), and after a HEIC or AVIF also when an
 *     archive or program signature appears anywhere in it (the search the
 *     other kinds already get from their end marker). Zero padding is
 *     nothing. Anything else is
 *     NOTED by its length and accepted: a motion photo (a phone appends its
 *     video after the picture, and Ultra HDR phones a second picture), a
 *     camera's trailer;
 *   - a header that states more than IMAGE_MAX_PIXELS pixels is refused as
 *     the wrong type, and one of IMAGE_NOTE_PIXELS or more is noted;
 *   - a HEIC or AVIF that does not open with an ftyp box that fits in the
 *     file is the wrong type, and one with more top-level boxes than the walk
 *     reads could not be checked.
 * A walk that cannot reach the picture's end is noted, never refused.
 */
function scanPictureStructure(
  data: Uint8Array,
  kind: Exclude<SniffedFile['kind'], 'pdf'>,
  budget: ScanBudget,
  notes: ScanNote[],
): DocumentThreat | null {
  // The walk reads the file once at most (a JPEG's scan data once).
  const over = spend(budget, data.byteLength);
  if (over) return over;
  const structure = pictureStructure(data, kind);
  if (structure.malformed) {
    return { code: 'image_malformed', detail: `${kind} does not open with an ftyp box that fits in the file` };
  }
  if (structure.tooManyBoxes) {
    return { code: 'image_scan_limit', detail: `more than ${HEIF_MAX_TOP_LEVEL_BOXES_WALKED} top-level boxes` };
  }
  const pixels = pixelsOf(structure);
  if (pixels !== null && pixels > IMAGE_MAX_PIXELS) {
    return { code: 'image_too_many_pixels', detail: `${structure.width} x ${structure.height} pixels stated` };
  }
  if (pixels !== null && pixels >= IMAGE_NOTE_PIXELS) notes.push({ word: 'image_pixels_high' });
  if (pixels === null && (kind === 'heic' || kind === 'avif')) notes.push({ word: 'image_size_unread' });
  if (structure.end === null) {
    notes.push({ word: 'image_structure_unread' });
    return null;
  }
  if (structure.end >= data.length) return null;
  // Zero padding, then whatever follows it.
  let at = structure.end;
  while (at < data.length && data[at] === 0) at += 1;
  const spent = spend(budget, at - structure.end);
  if (spent) return spent;
  if (at === data.length) return null;
  const signature = trailerSignatureAt(data, structure.end) ?? trailerSignatureAt(data, at);
  if (signature) {
    return {
      code: 'appended_payload',
      detail: `${signature} at ${structure.end} bytes, where the ${kind} structure ends`,
    };
  }
  // A HEIC or AVIF has no end marker for the search in scanImageTrailer to
  // find, so the same search runs from the end its boxes state: as after a
  // PNG, a JPEG or a WebP, an archive or program signature anywhere after the
  // picture is refused.
  if (kind === 'heic' || kind === 'avif') {
    const appended = searchAfterPicture(data, structure.end, budget);
    if (appended) return appended;
  }
  notes.push({ word: 'image_trailer', bytes: data.length - structure.end });
  return null;
}

/**
 * Signatures of files that must not begin where a picture's own structure
 * ends (stage 6d): the archive and program signatures above, the other
 * common archive and compressed containers, installers and program formats,
 * a PDF, and the start of a script or a web page. Matched where the picture
 * ends (zero padding passed over), so a short one is a signature and not a
 * chance. None is a picture or a video: what a phone appends is not here.
 */
const TRAILER_START_SIGNATURES: ReadonlyArray<{ magic: readonly number[]; detail: string; anyCase?: boolean }> = [
  ...APPENDED_PAYLOAD_SIGNATURES.map(({ magic, detail }) => ({ magic, detail })),
  { magic: [0x50, 0x4b, 0x01, 0x02], detail: 'ZIP central directory' },
  { magic: [0x50, 0x4b, 0x07, 0x08], detail: 'ZIP data descriptor' },
  { magic: [0x1f, 0x8b, 0x08], detail: 'gzip data' },
  { magic: [0x42, 0x5a, 0x68], detail: 'bzip2 data' },
  { magic: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], detail: 'xz data' },
  { magic: [0x28, 0xb5, 0x2f, 0xfd], detail: 'Zstandard data' },
  { magic: [0x4d, 0x53, 0x43, 0x46, 0x00, 0x00, 0x00, 0x00], detail: 'Windows cabinet' },
  { magic: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], detail: 'compound file (installer or old Office)' },
  { magic: [0x21, 0x3c, 0x61, 0x72, 0x63, 0x68, 0x3e, 0x0a], detail: 'ar archive' },
  { magic: [0xfe, 0xed, 0xfa, 0xce], detail: 'Mach-O program' },
  { magic: [0xfe, 0xed, 0xfa, 0xcf], detail: 'Mach-O program' },
  { magic: [0xce, 0xfa, 0xed, 0xfe], detail: 'Mach-O program' },
  { magic: [0xcf, 0xfa, 0xed, 0xfe], detail: 'Mach-O program' },
  { magic: [0xca, 0xfe, 0xba, 0xbe], detail: 'Mach-O universal program or Java class' },
  { magic: [0x00, 0x61, 0x73, 0x6d], detail: 'WebAssembly module' },
  { magic: [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00], detail: 'Windows shortcut' },
  { magic: [0x25, 0x50, 0x44, 0x46, 0x2d], detail: 'PDF' },
  { magic: [0x23, 0x21, 0x2f], detail: 'script' },
  ...['<script', '<html', '<!doctype html', '<?php', '<svg'].map((start) => ({
    magic: [...start].map((ch) => ch.charCodeAt(0)),
    detail: 'script or web page',
    anyCase: true,
  })),
];

/** The known signature that begins at `at`, or null. */
function trailerSignatureAt(data: Uint8Array, at: number): string | null {
  for (const sig of TRAILER_START_SIGNATURES) {
    if (at + sig.magic.length > data.length) continue;
    let match = true;
    for (let i = 0; i < sig.magic.length && match; i += 1) {
      const b = data[at + i]!;
      // Only a capital letter is folded: no other byte may stand for one of these.
      match = (sig.anyCase && b >= 0x41 && b <= 0x5a ? b | 0x20 : b) === sig.magic[i];
    }
    if (match) return sig.detail;
  }
  return null;
}

/** Offset one past the last byte the image format itself accounts for. */
function imageDataEnd(
  data: Uint8Array,
  kind: Exclude<SniffedFile['kind'], 'pdf'>,
): number | null {
  switch (kind) {
    case 'png':
      return pngEnd(data);
    case 'jpeg':
      return jpegEnd(data);
    case 'webp':
      return riffEnd(data);
    // HEIC and AVIF are ISO-BMFF: a chain of boxes with no end marker to
    // search back for. Their end is found by walking the boxes
    // (scanPictureStructure, stage 6d).
    default:
      return null;
  }
}

/** PNG ends with the IEND chunk: length(4) type(4) data(0) crc(4). */
function pngEnd(data: Uint8Array): number | null {
  const IEND = [0x49, 0x45, 0x4e, 0x44];
  for (let i = data.length - 8; i >= 8; i -= 1) {
    if (startsWithAt(data, IEND, i)) return i + IEND.length + 4;
  }
  return null;
}

/** JPEG ends at the EOI marker, FFD9. */
function jpegEnd(data: Uint8Array): number | null {
  for (let i = data.length - 2; i >= 2; i -= 1) {
    if (data[i] === 0xff && data[i + 1] === 0xd9) return i + 2;
  }
  return null;
}

/** RIFF declares its own length at bytes 4-7 (little-endian), covering
 *  everything after the 8-byte header. */
function riffEnd(data: Uint8Array): number | null {
  if (data.length < 8) return null;
  const size = data[4]! | (data[5]! << 8) | (data[6]! << 16) | (data[7]! << 24);
  if (size <= 0) return null;
  return 8 + size;
}

// ───────────────────────── byte helpers ─────────────────────────

function startsWith(data: Uint8Array, magic: readonly number[]): boolean {
  return startsWithAt(data, magic, 0);
}

function startsWithAt(data: Uint8Array, magic: readonly number[], at: number): boolean {
  if (at + magic.length > data.length) return false;
  for (let i = 0; i < magic.length; i += 1) if (data[at + i] !== magic[i]) return false;
  return true;
}

function indexOfMagic(data: Uint8Array, magic: readonly number[]): number {
  for (let i = 0; i + magic.length <= data.length; i += 1) {
    if (startsWithAt(data, magic, i)) return i;
  }
  return -1;
}
