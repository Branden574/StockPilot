/**
 * B162: the words the kit page's Distribute form uses when the kit is set for
 * an open event from the chosen warehouse. Every new sentence of that change
 * lives in this file, and nowhere else.
 *
 * An event that names a kit hands it out when the event is marked complete. A
 * hand-out made from the kit's page counts for the event only when it names
 * the event. So when such an event is open, the form asks: the event, or "not
 * for an event". The server asks the same (BundlesService.distribute).
 */

/** The field's label while a choice is required. Without one it keeps
 *  "Linked event (optional)". */
export const HAND_OUT_EVENT_LABEL = 'Linked event';

/** The field before anything is chosen (as the warehouse field's "Pick a warehouse"). */
export const HAND_OUT_EVENT_PLACEHOLDER = 'Pick an event';

/** The choice that records the hand-out with no event, as a hand-out always
 *  was before. */
export const HAND_OUT_NOT_FOR_AN_EVENT = 'Not for an event';

/** Nothing chosen: said by the form before it sends, and by the server to a
 *  page that sent neither. */
export const HAND_OUT_EVENT_CHOICE_REQUIRED =
  'An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed.';

/** The event picked already has its own hand-out (one per event): said as a
 *  conflict, by the website and, through the API, by the phone. */
export const HAND_OUT_EVENT_TAKEN = 'That event already has its hand-out. Nothing was distributed.';
