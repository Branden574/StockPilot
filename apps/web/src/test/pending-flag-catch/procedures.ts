import type { AreaSites } from './sites';

/** Procedures (components/procedures): converted as a whole area in slice 7. */
export const procedures: AreaSites = {
  area: 'Procedures',
  folders: ['components/procedures'],
  whole: true,
  converted: [
    // Slice 7.
    { file: 'components/procedures/archive-button.tsx', action: 'archiveProcedureAction' },
    { file: 'components/procedures/comment-composer.tsx', action: 'createProcedureCommentAction' },
    { file: 'components/procedures/comment-thread.tsx', action: 'updateProcedureCommentAction' },
    { file: 'components/procedures/comment-thread.tsx', action: 'deleteProcedureCommentAction' },
    // The form's submit clears its busy state in one finally around the
    // whole handler; each save has its own try and catch inside it.
    {
      file: 'components/procedures/procedure-form.tsx',
      action: 'updateProcedureAction',
      busy: 'none',
    },
    {
      file: 'components/procedures/procedure-form.tsx',
      action: 'createProcedureAction',
      busy: 'none',
    },
    { file: 'components/procedures/restore-button.tsx', action: 'restoreProcedureAction' },
    { file: 'components/procedures/video-uploader.tsx', action: 'deleteProcedureVideoAction' },
    // The staged video uploads, which other items had already put in this
    // shape: each file's catch passes a redirect on to the submit handler,
    // then marks that file as not uploaded with its own sentence.
    {
      file: 'components/procedures/procedure-form.tsx',
      action: 'createProcedureVideoUploadAction',
      busy: 'none',
    },
    {
      file: 'components/procedures/procedure-form.tsx',
      action: 'recordProcedureVideoAction',
      busy: 'none',
    },
  ],
  unconverted: [],
  ownShape: [],
};
