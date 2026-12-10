import { describe, expect, it } from 'vitest';

import { scopeLocationsToWarehouse } from './scope';

const WAREHOUSE_A = { id: 'a', warehouse_id: 'wh-warehouse-a' };
const LANCASTER = { id: 'b', warehouse_id: 'wh-etc' };
const UNLINKED = { id: 'c', warehouse_id: null };

describe('scopeLocationsToWarehouse', () => {
  it('returns everything when no warehouse is selected', () => {
    expect(scopeLocationsToWarehouse([WAREHOUSE_A, LANCASTER, UNLINKED], null)).toHaveLength(3);
  });

  it('hides rows tied to a different warehouse', () => {
    const scoped = scopeLocationsToWarehouse([WAREHOUSE_A, LANCASTER, UNLINKED], 'wh-warehouse-a');
    expect(scoped.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('keeps unlinked rows visible under any warehouse filter', () => {
    const scoped = scopeLocationsToWarehouse([UNLINKED], 'wh-etc');
    expect(scoped).toHaveLength(1);
  });
});
