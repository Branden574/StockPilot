/**
 * The assistant's reply never says a change was made when none was (docket
 * B118).
 *
 * Both chat loops (chat.ts, chat-claude.ts) pass the model's text and every
 * tool call's outcome through one gate per turn. The gate knows, from the
 * server's own record of the turn, whether a write tool wrote anything
 * (aiWriteToolResult said `done`). That is the deciding fact:
 *
 *   - A write tool wrote in this turn: the text is shown as the model wrote
 *     it, and is not read at all.
 *   - No write tool wrote: the text is read sentence by sentence. A sentence
 *     that says a change was made is held back, with everything after it. At
 *     the end of the turn the held text is dropped and the approved sentence
 *     is shown in its place, followed by a reason a write tool gave only when
 *     that reason is on SHOWN_WRITE_REASONS (none are yet).
 *     Text with no such sentence is shown unchanged.
 *
 * Reading the text is the one part that is not exact. The record of the turn
 * also chooses how widely it is read (claimsACompletedChange): narrowly when
 * the turn only looked data up, so an answer that reports past changes is left
 * alone; widely when nothing was looked up or a write was tried and did not
 * write.
 *
 * No model is called here and nothing is sent anywhere.
 */

import type { AiWriteToolResult } from './tools';

/** Approved wording (owner, 2026-12-04). Shown as it is; never reworded. */
export const UNMADE_CHANGE_SENTENCE =
  'I did not make that change. Nothing was changed. Please try again.';

/**
 * Write-tool reason sentences that may be shown to a person after the approved
 * sentence. EMPTY on purpose: the reasons were written for the model, and each
 * entry needs the owner's approval before it is added. A reason is shown only
 * when it exactly equals an entry; the model still receives every reason.
 */
export const SHOWN_WRITE_REASONS: readonly string[] = [];

const VERBS =
  'adjusted|added|removed|subtracted|deducted|increased|decreased|reduced|updated|changed|set|applied|approved|denied|rejected|cancelled|canceled|created|imported|drafted|scheduled|recorded|saved|deleted|moved|transferred|backfilled|indexed|processed|placed|marked|restored';

const ADVERBS = '(?:(?:just|now|successfully|already|also|then) )*';

/** Read in every turn where no write tool wrote. */
const STRICT_CLAIMS: RegExp[] = [
  // "I've removed 1 unit", "I adjusted the stock", "I have now updated it"
  new RegExp(`\\bI(?:['’]ve| have)? ${ADVERBS}(?:${VERBS})\\b`, 'i'),
  // "I made that change", "I've made the adjustment"
  new RegExp(
    `\\bI(?:['’]ve| have)? ${ADVERBS}made (?:the|that|this|your|those|these) (?:change|adjustment|update)s?\\b`,
    'i',
  ),
  // "Successfully added 5 units"
  new RegExp(`\\bsuccessfully (?:${VERBS})\\b`, 'i'),
  // "Adjustment complete", "The change was made", "Import is now complete"
  /\b(?:adjustment|update|change|import|removal|addition|transfer)s? (?:(?:is|was|are|were|has been|have been) )?(?:now )?(?:complete|completed|done|applied|saved|made|successful)\b/i,
];

/**
 * Read as well when the turn looked nothing up, or a write tool was tried and
 * did not write. Left out when the turn only looked data up: there these
 * shapes are how an answer reports what the records say ("Order 1042 has been
 * approved").
 */
const BROAD_CLAIMS: RegExp[] = [
  // "The stock has been adjusted"
  new RegExp(`\\b(?:has|have) ${ADVERBS}been ${ADVERBS}(?:${VERBS})\\b`, 'i'),
  // "The reorder point is now set to 10"
  new RegExp(`\\b(?:is|are) now (?:${VERBS})\\b`, 'i'),
  // "Removed 1 unit of the item." at the start of a sentence
  new RegExp(`^(?:${VERBS})\\b`, 'i'),
  // "Done.", "Completed: ..." at the start of a sentence
  /^(?:all done|done|completed?|success)\b/i,
];

/** Words before the claim that make the sentence say something else. */
const NOT_A_CLAIM_BEFORE =
  /\b(?:not|never|nothing|no|none|unable|cannot|failed|if|once|unless|until|whether|would|should|will|shall|want me to|like me to)\b|n['’]t\b/i;

/** Leading list marks and emphasis a sentence can start with. */
function plain(sentence: string): string {
  return sentence
    .replace(/[*_`#>]/g, '')
    .replace(/^[\s\-–—•·✓✔✅:]+/u, '')
    .trim();
}

function sentenceClaims(raw: string, breadth: 'strict' | 'broad'): boolean {
  const sentence = plain(raw);
  if (!sentence || sentence.endsWith('?')) return false;
  const patterns = breadth === 'broad' ? [...STRICT_CLAIMS, ...BROAD_CLAIMS] : STRICT_CLAIMS;
  for (const pattern of patterns) {
    const hit = pattern.exec(sentence);
    if (hit && !NOT_A_CLAIM_BEFORE.test(sentence.slice(0, hit.index))) return true;
  }
  return false;
}

/** Where the first complete sentence of `text` ends (after its mark), or -1. */
function sentenceEnd(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') return i + 1;
    if ((ch === '.' || ch === '!' || ch === '?') && i + 1 < text.length && /\s/.test(text[i + 1]!)) {
      return i + 1;
    }
  }
  return -1;
}

function sentences(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (let end = sentenceEnd(rest); end !== -1; end = sentenceEnd(rest)) {
    out.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Whether the text has a sentence that says a change was made.
 *
 * It reads fixed shapes only (the lists above): the assistant speaking of its
 * own finished action, a "complete" announcement, and, for `broad`, a change
 * reported as just done. A question, and a sentence whose claim follows a
 * word such as "not", "nothing", "if" or "once", is not one. It is a narrow
 * reading on purpose: wording outside these shapes is not seen.
 */
export function claimsACompletedChange(text: string, breadth: 'strict' | 'broad'): boolean {
  return sentences(text).some((s) => sentenceClaims(s, breadth));
}

/** What the gate is told about one settled tool call. */
export interface SettledToolCall {
  /** The call returned a result (the tool badge's `ok`). */
  ok: boolean;
  /** For a write tool: what was written, and the sentence it gave when it was not. */
  write?: { result: AiWriteToolResult; reason?: string };
}

export interface ChangeClaimGate {
  /** A piece of the model's text. Returns the part that may be shown now. */
  text(delta: string): string;
  /** A tool call settled. Returns held text a successful write released. */
  toolSettled(call: SettledToolCall): string;
  /** The turn is over. Returns the last text to show. */
  finish(): string;
  /** Whether the model wrote any text at all in this turn. */
  readonly hasText: boolean;
  /** Everything returned so far: the reply as the person sees it. */
  readonly shown: string;
}

/** One gate per turn, shared across its rounds. */
export function createChangeClaimGate(
  shownReasons: readonly string[] = SHOWN_WRITE_REASONS,
): ChangeClaimGate {
  let shown = '';
  let pending = '';
  let holding = false;
  let hasText = false;
  let wrote = false;
  let writeTried = false;
  let lookedUp = false;
  const reasons: string[] = [];

  const show = (text: string): string => {
    shown += text;
    return text;
  };

  return {
    text(delta) {
      if (!delta) return '';
      hasText = true;
      if (wrote) return show(delta);
      pending += delta;
      if (holding) return '';
      let released = '';
      for (let end = sentenceEnd(pending); end !== -1; end = sentenceEnd(pending)) {
        const sentence = pending.slice(0, end);
        // Held on the wider reading; which reading applies is known only at
        // the end of the turn (finish).
        if (sentenceClaims(sentence, 'broad')) {
          holding = true;
          break;
        }
        released += sentence;
        pending = pending.slice(end);
      }
      return show(released);
    },

    toolSettled(call) {
      if (call.write) {
        if (call.write.result === 'done') {
          wrote = true;
          holding = false;
          const held = pending;
          pending = '';
          return show(held);
        }
        writeTried = true;
        const reason = call.write.reason?.trim();
        if (reason && shownReasons.includes(reason) && !reasons.includes(reason)) reasons.push(reason);
      } else if (call.ok) {
        lookedUp = true;
      }
      return '';
    },

    finish() {
      const held = pending;
      pending = '';
      holding = false;
      if (wrote || !held) return show(held);
      const breadth = writeTried || !lookedUp ? 'broad' : 'strict';
      if (!claimsACompletedChange(held, breadth)) return show(held);
      const gap = !shown || shown.endsWith('\n\n') ? '' : shown.endsWith('\n') ? '\n' : '\n\n';
      const why = reasons.length > 0 ? `\n\n${reasons.join(' ')}` : '';
      return show(`${gap}${UNMADE_CHANGE_SENTENCE}${why}`);
    },

    get hasText() {
      return hasText;
    },
    get shown() {
      return shown;
    },
  };
}
