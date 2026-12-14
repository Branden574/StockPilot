/**
 * The files an account leaves in the phone's cache folder: its last report
 * export (report-export-download.ts, which empties it only before the next
 * export) and the print files a scan's PDF is written to (document-scanner.ts,
 * expo-print's own folder). They go in the same step as the photo caches
 * (photo-cache-wipe.ts), so every place that clears the photos clears these.
 * A session ended from the server side clears the photos at the next different
 * account's first pull, but these files go at once (auth-context.tsx).
 *
 * Best-effort, and never throws: a file that cannot be deleted is reported and
 * stops nothing, least of all a sign-out. Only the folders are named here; the
 * cache folder's other files belong to other parts of the app.
 */
// Kept equal to REPORT_EXPORT_DIR_NAME (a test reads both).
export const EXPORT_DIR_NAME = 'report-exports/';
// expo-print writes printToFileAsync's PDFs under <cache>/Print/.
export const PRINT_DIR_NAME = 'Print/';

export async function clearSessionFiles(
  warn: (message: string, err: unknown) => void = (message, err) => console.warn(message, err),
): Promise<void> {
  // Loaded when needed, so a module the running binary cannot load is one
  // more reported failure and not a failure of every file that imports this.
  let FileSystem: typeof import('expo-file-system/legacy');
  try {
    FileSystem = await import('expo-file-system/legacy');
  } catch (err) {
    warn('[auth] could not remove the report export files', err);
    warn('[auth] could not remove the scan print files', err);
    return;
  }
  const cache = FileSystem.cacheDirectory;
  if (!cache) return;
  const folders: [string, string][] = [
    [EXPORT_DIR_NAME, '[auth] could not remove the report export files'],
    [PRINT_DIR_NAME, '[auth] could not remove the scan print files'],
  ];
  await Promise.all(
    folders.map(async ([name, message]) => {
      try {
        await FileSystem.deleteAsync(`${cache}${name}`, { idempotent: true });
      } catch (err) {
        warn(message, err);
      }
    }),
  );
}
