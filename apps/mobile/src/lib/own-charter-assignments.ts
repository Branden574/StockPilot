import type { CharterScopeAssignment } from '@stockpilot/core';

/** The one read this file makes, as supabase-js answers it. */
interface AssignmentsClient {
  from(table: 'user_warehouse_assignments'): {
    select(columns: string): {
      eq(column: 'user_id', value: string): PromiseLike<{
        data: { warehouse_id: string; charter_id: string | null }[] | null;
        error: unknown;
      }>;
    };
  };
}

/**
 * The member's own warehouse assignments, as the charter rule reads them
 * (@stockpilot/core canWorkInCharter): a row with no charter is the whole
 * warehouse. A member can read their own rows. Null when the read failed: the
 * screen then narrows nothing and the server's own check decides.
 */
export async function readOwnCharterAssignments(
  // The app's supabase client. Typed loosely: its full generated type makes the
  // compiler give up on this one call (TS2589), so the read is typed here.
  client: object,
  userId: string,
): Promise<CharterScopeAssignment[] | null> {
  try {
    const { data, error } = await (client as AssignmentsClient)
      .from('user_warehouse_assignments')
      .select('warehouse_id, charter_id')
      .eq('user_id', userId);
    if (error || data === null) return null;
    return data.map((r) => ({ warehouseId: r.warehouse_id, charterId: r.charter_id }));
  } catch {
    return null;
  }
}
