import { shouldStackRow } from './dynamic-type-layout';

/**
 * The line under the sign-in heading (docket N119).
 *
 * At the accessibility text sizes the full sentence is a paragraph about 620
 * points tall (content text scales without a ceiling), so the email field
 * began about three swipes down and the first screen showed no form. From the
 * same text-size switch every other screen uses (shouldStackRow, past 1.4x)
 * the line is its first sentence, so the form is on the first screen. At the
 * default and ordinary larger sizes it is the full sentence, unchanged.
 */
export const SIGN_IN_INTRO_FULL =
  "Pick up where you left off. Counts, cycle audits, and pending POs sync as soon as you're back online.";
export const SIGN_IN_INTRO_SHORT = 'Pick up where you left off.';

export function signInIntro(fontScale: number | null | undefined): string {
  return shouldStackRow(fontScale) ? SIGN_IN_INTRO_SHORT : SIGN_IN_INTRO_FULL;
}
