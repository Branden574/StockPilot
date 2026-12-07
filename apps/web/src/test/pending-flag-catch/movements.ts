import type { AreaSites } from './sites';

/** Movements (components/movements): converted as a whole area in slice 7. */
export const movements: AreaSites = {
  area: 'Movements',
  folders: ['components/movements'],
  whole: true,
  converted: [
    // Slice 7.
    { file: 'components/movements/editable-movement-note.tsx', action: 'editMovementNoteAction' },
  ],
  unconverted: [],
  ownShape: [],
};
