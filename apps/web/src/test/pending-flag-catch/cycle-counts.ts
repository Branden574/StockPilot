import type { AreaSites } from './sites';

/** Cycle counts (components/cycle-counts): converted as a whole area in slice 7. */
export const cycleCounts: AreaSites = {
  area: 'Cycle counts',
  folders: ['components/cycle-counts'],
  whole: true,
  converted: [
    // Slice 7.
    { file: 'components/cycle-counts/count-notes.tsx', action: 'addCycleCountNoteAction' },
    {
      file: 'components/cycle-counts/cycle-count-detail.tsx',
      action: 'recordCycleCountLineAction',
    },
    { file: 'components/cycle-counts/cycle-count-detail.tsx', action: 'clearCycleCountLineAction' },
    { file: 'components/cycle-counts/cycle-count-detail.tsx', action: 'cancelCycleCountAction' },
    { file: 'components/cycle-counts/cycle-count-detail.tsx', action: 'postCycleCountAction' },
    { file: 'components/cycle-counts/cycle-count-detail.tsx', action: 'assignCycleCountAction' },
    { file: 'components/cycle-counts/selection-confirm.tsx', action: 'startCycleCountAction' },
    { file: 'components/cycle-counts/start-cycle-count-form.tsx', action: 'startCycleCountAction' },
    // F14-5: Filter inventory's start and its Try assigning again.
    { file: 'components/cycle-counts/filtered-count-form.tsx', action: 'startCycleCountAction' },
    { file: 'components/cycle-counts/filtered-count-form.tsx', action: 'assignCycleCountAction' },
    { file: 'components/cycle-counts/filtered-count-form.tsx', action: 'cycleCountAssigneeAction' },
  ],
  unconverted: [],
  ownShape: [],
};
