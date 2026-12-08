import type { AreaSites } from './sites';

/** Books (components/books): converted as a whole area in slice 2. */
export const books: AreaSites = {
  area: 'Books',
  folders: ['components/books'],
  whole: true,
  converted: [
    // Slice 2: Books.
    { file: 'components/books/books-scan-shortcut.tsx', action: 'lookupBookByIsbnAction' },
    { file: 'components/books/bulk-isbn-import.tsx', action: 'bulkCreateBooksAction' },
    // A Books call that another item had already put in this shape.
    { file: 'components/books/backfill-covers-button.tsx', action: 'backfillBookCoversAction' },
  ],
  unconverted: [],
  ownShape: [],
};
