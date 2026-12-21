/** The most movements one Export CSV file holds (newest first). */
export const MOVEMENTS_EXPORT_ROW_CAP = 10_000;

/**
 * The line the Movements page shows before the download when the filter on
 * screen matches more movements than the file holds. Null when the file holds
 * them all (or the count is unknown). The file's own last line says the same
 * after the fact (`# truncated: exported N of M rows`).
 */
export function movementsExportCutCopy(total: number | null): string | null {
  if (total === null || !(total > MOVEMENTS_EXPORT_ROW_CAP)) return null;
  return `Export CSV holds the newest ${MOVEMENTS_EXPORT_ROW_CAP.toLocaleString('en-US')} of the ${total.toLocaleString('en-US')} movements that match. The last line of the file says how many were left out.`;
}
