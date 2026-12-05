/**
 * How many ISBNs the AI Assistant previews and imports in one call
 * (BooksImportService's per-batch cap). The chat panel checks an uploaded
 * list against the same number before sending it (B76), so the two cannot
 * drift. Bulk ISBN import has its own, larger limit.
 */
export const ASSISTANT_ISBN_LIMIT = 50;

/** What the chat panel says for an uploaded list over the limit (B76). */
export const ASSISTANT_ISBN_LIST_TOO_LONG = `This list has more than ${ASSISTANT_ISBN_LIMIT} ISBNs. The assistant reads up to ${ASSISTANT_ISBN_LIMIT} at a time. Use Bulk ISBN import for larger lists.`;
