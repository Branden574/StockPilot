/**
 * THE CONFIRM BEFORE A PICK IS COMPLETED, ON THE PHONE (F2-2).
 *
 * On SO-000100 a pick completed with the pen line at 0 of 60 and no prompt.
 * The phone's digital pick now shows core's completion confirm ("Before you
 * complete picking") whenever something will come up short, the pick would
 * fail, an item could not be checked, or stock could not be checked at all:
 * the confirm is never skipped for want of facts.
 *
 * WHAT IT SAYS IS CORE'S: digitalPickCompletionConfirm (readiness-copy.ts),
 * the web digital pick's own. It projects what the picker entered against
 * the order's readiness (core projectCompletePicking) and words it with
 * describeCompletionConfirm; when readiness is missing, failed or about
 * another set of lines, it names what was entered short and says stock
 * couldn't be checked.
 *
 * What lives here is the phone's half: the confirm as an `Alert.alert`
 * message and buttons. Core's labels, "Review short lines" (goes back to the
 * first short line) and "Complete picking" (goes ahead; the server decides,
 * as always).
 *
 * WHERE THE STOCK WILL COME FROM (0495/0496): with the racks read, the
 * confirm also lists, after its paragraphs, core's "Where the stock will come
 * from:" and one line an item ("Notebook: 30 from RC-A, 10 from RC-B"; built
 * in lib/pick-racks.ts), and offers "Change racks", which closes it and leaves
 * the picker on the pick, where the racks are. That makes it show every time
 * (lib/pick-racks.ts withPickRacks). Racks that could not be read say so in
 * the pick screen's own sentence instead. "Review short lines" shows only when
 * there is something above the list to review (the web's "Mark picking
 * complete" confirm).
 *
 * Pure: no React Native import.
 */

import type { CompletionConfirmCopy } from '@stockpilot/core';

import type { ConfirmButton } from './order-departure';

/** The confirm's message: its paragraphs, each on its own, then where the stock will come from. */
export function completionConfirmMessage(copy: CompletionConfirmCopy): string {
  const parts = [...copy.paragraphs];
  if (copy.racks?.heading) parts.push([copy.racks.heading, ...copy.racks.lines].join('\n'));
  if (copy.racks?.unavailable) parts.push(copy.racks.unavailable);
  return parts.join('\n\n');
}

/** "Cancel": the way back when the confirm offers neither review nor racks to change. */
export const COMPLETION_CANCEL_LABEL = 'Cancel';

/**
 * The confirm's buttons. Without racks: "Review short lines" (the cancel
 * button, so the safe choice is the default one; it hands the line to look at
 * to `onReview`), then "Complete picking". With racks: "Review short lines"
 * only when there is something to review, "Change racks" (closes the confirm;
 * the cancel button when there is nothing to review), then "Complete picking".
 * When the racks could not be read and nothing needs review, "Cancel" is the
 * way back. Exactly one cancel button (iOS allows no more).
 *
 * `onClose` runs first on every button that closes the confirm without
 * completing (Review short lines, Change racks, Cancel): the digital pick's
 * guard lets Complete be tapped again (lib/pick-racks.ts CompleteGate).
 */
export function completionConfirmButtons(
  copy: CompletionConfirmCopy,
  handlers: {
    onReview: (lineId: string | null) => void;
    onComplete: () => void;
    onChangeRacks?: () => void;
    onClose?: () => void;
  },
): ConfirmButton[] {
  const review: ConfirmButton = {
    text: copy.reviewLabel,
    style: 'cancel',
    onPress: () => {
      handlers.onClose?.();
      handlers.onReview(copy.focusLineId);
    },
  };
  const complete: ConfirmButton = { text: copy.confirmLabel, onPress: handlers.onComplete };
  if (!copy.racks) return [review, complete];
  const out: ConfirmButton[] = [];
  const reviewShown = copy.paragraphs.length > 0;
  if (reviewShown) out.push(review);
  if (copy.racks.changeLabel) {
    out.push({
      text: copy.racks.changeLabel,
      ...(reviewShown ? {} : { style: 'cancel' as const }),
      onPress: () => {
        handlers.onClose?.();
        handlers.onChangeRacks?.();
      },
    });
  } else if (!reviewShown) {
    out.push({ text: COMPLETION_CANCEL_LABEL, style: 'cancel', onPress: () => handlers.onClose?.() });
  }
  out.push(complete);
  return out;
}
