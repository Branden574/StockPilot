/**
 * The lists the busy-state guard reads
 * (components/pending-flag-catch.guard.test.ts, B40), one file per area of components/, so that two slices built side by
 * side never edit the same lines. Each area's file holds its own calls and
 * nothing else; index.ts puts them together for the guard.
 */

export interface Site {
  /** The file, from apps/web/src. */
  file: string;
  /** The awaited Server Action. */
  action: string;
}

/**
 * A converted call. `busy: 'none'` is a call with no busy state of its own to
 * clear (a React transition clears its own pending flag, or the caller's
 * finally does): the try and the catch are still required, the finally is not.
 */
export type ConvertedSite = Site & { busy?: 'none' };

/** A call still in the old shape, with why it waits. */
export type UnconvertedSite = Site & { waitsFor: string };

/** A call that handles a rejected call another way, with how. */
export type OwnShapeSite = Site & { how: string };

export interface AreaSites {
  /** The area's name, for the guard's messages. */
  area: string;
  /** The folders of apps/web/src this area's entries live in (and below). */
  folders: readonly string[];
  /**
   * True once the area is converted as a whole: every awaited Server Action
   * in its folders is then accounted for (converted, unconverted or own
   * shape), and a new one fails the guard until it is listed.
   */
  whole: boolean;
  /** Every converted call. Add each call in the commit that converts it. */
  converted: readonly ConvertedSite[];
  /**
   * Calls still in the old shape. When one is converted, move it to
   * `converted`: the guard fails an entry here that is already in the
   * converted shape.
   */
  unconverted: readonly UnconvertedSite[];
  /** Calls that handle a rejected call another way than the converted shape. */
  ownShape: readonly OwnShapeSite[];
}
