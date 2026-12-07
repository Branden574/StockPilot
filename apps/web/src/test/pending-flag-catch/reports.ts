import type { AreaSites } from './sites';

/** Reports (components/reports): converted as a whole area in slice 7. */
export const reports: AreaSites = {
  area: 'Reports',
  folders: ['components/reports'],
  whole: true,
  converted: [
    // Slice 7.
    {
      file: 'components/reports/draft-pos-from-reorder-button.tsx',
      action: 'createDraftPosFromReorderForecastAction',
    },
    // Already in this shape before slice 7, with its own sentence for no
    // answer (SERVER_UNREACHABLE_COPY).
    { file: 'components/reports/lot-trace-search.tsx', action: 'traceLotAction' },
  ],
  unconverted: [],
  ownShape: [],
};
