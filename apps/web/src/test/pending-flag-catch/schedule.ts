import type { AreaSites } from './sites';

/** Schedule (components/schedule): converted as a whole area in slice 7. */
export const schedule: AreaSites = {
  area: 'Schedule',
  folders: ['components/schedule'],
  whole: true,
  converted: [
    // Slice 7. Save changes and Create event share one try, catch and finally.
    { file: 'components/schedule/schedule-event-form.tsx', action: 'updateScheduleEventAction' },
    { file: 'components/schedule/schedule-event-form.tsx', action: 'createScheduleEventAction' },
    { file: 'components/schedule/schedule-event-form.tsx', action: 'deleteScheduleEventAction' },
    {
      file: 'components/schedule/schedule-status-actions.tsx',
      action: 'updateScheduleEventAction',
    },
  ],
  unconverted: [],
  ownShape: [],
};
