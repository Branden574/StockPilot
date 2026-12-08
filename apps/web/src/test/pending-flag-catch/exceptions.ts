import type { AreaSites } from './sites';

/**
 * Exceptions (components/exceptions). Slice 7 converted the two calls below.
 * Not a whole area: the folder's other calls (confirm a count, start a
 * recount, the recount targets, the photos) were already put in this shape by
 * their own items, but components/exceptions/confirm-count-call-sites.test.ts
 * reads every source file for the confirm action's name, so they are not
 * named in this list.
 */
export const exceptions: AreaSites = {
  area: 'Exceptions',
  folders: ['components/exceptions'],
  whole: false,
  converted: [
    // Slice 7.
    { file: 'components/exceptions/occurrence-actions.tsx', action: 'actOnExceptionAction' },
    // A transition clears its own pending flag.
    {
      file: 'components/exceptions/check-now-button.tsx',
      action: 'requestExceptionCheckAction',
      busy: 'none',
    },
  ],
  unconverted: [],
  ownShape: [],
};
