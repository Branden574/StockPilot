import { describe, expect, it } from 'vitest';

import { readOwnCharterAssignments } from './own-charter-assignments';

function clientAnswering(answer: { data: unknown; error: unknown } | 'throws') {
  const asked: [string, string][] = [];
  const client = {
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: async (column: string, value: string) => {
          asked.push([`${table}.${columns}`, `${column}=${value}`]);
          if (answer === 'throws') throw new Error('offline');
          return answer;
        },
      }),
    }),
  };
  return { client: client as never, asked };
}

describe('readOwnCharterAssignments', () => {
  it('reads the member own rows and names them as the charter rule does', async () => {
    const { client, asked } = clientAnswering({
      data: [
        { warehouse_id: 'wh-main', charter_id: null },
        { warehouse_id: 'wh-annex', charter_id: 'chr-north' },
      ],
      error: null,
    });
    expect(await readOwnCharterAssignments(client, 'user-1')).toEqual([
      { warehouseId: 'wh-main', charterId: null },
      { warehouseId: 'wh-annex', charterId: 'chr-north' },
    ]);
    expect(asked).toEqual([['user_warehouse_assignments.warehouse_id, charter_id', 'user_id=user-1']]);
  });

  it('is null when the read failed or threw, never an empty list', async () => {
    expect(
      await readOwnCharterAssignments(clientAnswering({ data: null, error: { message: 'x' } }).client, 'u'),
    ).toBeNull();
    expect(await readOwnCharterAssignments(clientAnswering('throws').client, 'u')).toBeNull();
  });
});
