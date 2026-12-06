/**
 * The before and after an edit's audit row holds, for the Audit log's drawer
 * (components/audit/metadata-diff.tsx), which lists each field whose two
 * sides differ.
 *
 * `keys` are the fields the edit wrote; `before` is the record as it stood
 * (read before the write, or null when that read found no row) and `after`
 * what the edit sent or saved, keyed the same way. A field the edit cleared
 * reads null after, so the drawer lists it ("Back room -> —"); with no before
 * at all both sides read "—" and the cleared field was not listed (B158 d).
 */
export function editBeforeAfter(
  keys: readonly string[],
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of keys) {
    b[key] = before ? (before[key] ?? null) : null;
    a[key] = after[key] ?? null;
  }
  return { before: b, after: a };
}

/**
 * The record's stored values under the patch's own key names: `columns` maps
 * each patch key to its column. A key the patch leaves out is left out here
 * too; null when the record was not read.
 */
export function storedUnderPatchKeys(
  row: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown>,
  columns: Readonly<Record<string, string>>,
): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    if (patch[key] === undefined) continue;
    const column = columns[key];
    if (column) out[key] = row[column] ?? null;
  }
  return out;
}
