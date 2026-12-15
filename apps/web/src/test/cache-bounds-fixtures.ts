/**
 * Made-up rows for the cache-size tests: a catalog of items with holdings and
 * photos, and a list of delivery sites. Everything comes from a seeded
 * generator, so a run is the same every time, and every word is invented.
 * Ids are random-looking version 4 uuids, as the database makes them.
 * Tests only: nothing in the app imports it.
 */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function uuidFrom(rand: () => number): string {
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rand() * 4)]}${hex(3)}-${hex(12)}`;
}

const WORDS = [
  'Amber', 'Birch', 'Cobalt', 'Dune', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Juniper',
  'Kestrel', 'Lantern', 'Meadow', 'Nimbus', 'Opal', 'Pebble', 'Quartz', 'Ridge', 'Sable', 'Thistle',
];
const THINGS = [
  'Notebook', 'Marker Set', 'Backpack', 'Water Bottle', 'Calculator', 'Binder', 'Ruler', 'Tablet Case',
  'Headphones', 'Lunch Box', 'Folder', 'Stapler', 'Scissors', 'Glue Sticks', 'Pencil Box', 'Easel',
];

function pick<T>(rand: () => number, list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)] as T;
}

export interface MadeUpCatalog {
  organizationId: string;
  warehouseId: string;
  items: Record<string, unknown>[];
  levels: Record<string, unknown>[];
  images: Record<string, unknown>[];
}

/** `count` items with 1-3 holdings each and a photo on 60 % of them. */
export function madeUpCatalog(
  count: number,
  seed = 7,
  opts: {
    firstHexDigit?: string;
    organizationId?: string;
    /** The first items take these ids (ids on the edges of a slice), in order. */
    fixedIds?: readonly string[];
    /** Every third item also has a second, non-primary photo. */
    extraImages?: boolean;
  } = {},
): MadeUpCatalog {
  const rand = seeded(seed);
  const organizationId = opts.organizationId ?? uuidFrom(rand);
  const warehouseId = uuidFrom(rand);
  const rackIds = Array.from({ length: 40 }, () => uuidFrom(rand));
  const items: Record<string, unknown>[] = [];
  const levels: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i += 1) {
    const rawId = uuidFrom(rand);
    const id = opts.fixedIds?.[i] ?? (opts.firstHexDigit ? `${opts.firstHexDigit}${rawId.slice(1)}` : rawId);
    const name = `${pick(rand, WORDS)} ${pick(rand, THINGS)} ${pick(rand, ['Small', 'Large', 'Pack of 12', 'Classroom Set'])}`;
    items.push({
      id,
      organization_id: organizationId,
      sku: `${pick(rand, ['STA', 'BAG', 'ELE', 'ART'])}-${String(100000 + i)}`,
      barcode: rand() < 0.7 ? String(Math.floor(rand() * 1e12)).padStart(12, '0') : null,
      model_number: rand() < 0.4 ? `M-${Math.floor(rand() * 9000 + 1000)}` : null,
      name,
      description: rand() < 0.8 ? `${name}. Sturdy, easy to clean, sold in school colors for a classroom.` : null,
      status: rand() < 0.9 ? 'active' : 'archived',
      quantity_on_hand: Math.floor(rand() * 400),
      reorder_point: Math.floor(rand() * 20),
      unit_cost: Math.round(rand() * 5000) / 100,
      retail_price: Math.round(rand() * 9000) / 100,
      category_id: uuidFrom(rand),
      supplier_id: rand() < 0.5 ? uuidFrom(rand) : null,
      primary_location_id: null,
      warehouse_id: warehouseId,
      charter_id: null,
      tracking_type: 'none',
      item_type: 'product',
      is_rental: false,
      auto_archived: false,
      awaiting_first_receipt: false,
      custom_fields: rand() < 0.3 ? { color: pick(rand, WORDS), size: pick(rand, ['S', 'M', 'L']) } : null,
      group_id: null,
      variant_size: null,
      variant_size_system: null,
      jersey_number: null,
      variant_key: null,
      created_at: '2026-03-04T10:15:30.123456+00:00',
      updated_at: '2026-11-21T16:42:09.654321+00:00',
      created_by: uuidFrom(rand),
      updated_by: uuidFrom(rand),
      deleted_at: null,
    });
    const holdings = 1 + Math.floor(rand() * 3);
    for (let h = 0; h < holdings; h += 1) {
      const rack = rackIds[Math.floor(rand() * rackIds.length)] as string;
      levels.push({
        id: uuidFrom(rand),
        organization_id: organizationId,
        item_id: id,
        location_id: `${rack}`,
        quantity: 1 + Math.floor(rand() * 90),
        locations: { name: `Rack ${10 + (parseInt(rack.slice(0, 2), 16) % 40)}-${'ABCD'[h % 4]}`, kind: 'rack', type: null },
      });
    }
    if (rand() < 0.6) {
      const file = uuidFrom(rand).slice(0, 12);
      images.push({
        id: uuidFrom(rand),
        organization_id: organizationId,
        item_id: id,
        storage_path: `${organizationId}/items/${id}/${file}.jpg`,
        thumb_path: `${organizationId}/items/${id}/${file}-thumb.webp`,
        lqip: `data:image/webp;base64,${'UklGRkoAAABXRUJQVlA4ID4AAADQAQCdASoQAAsAAUAmJZwAAu'.repeat(5)}`,
        is_primary: true,
        sort_order: 0,
      });
    }
    if (opts.extraImages && i % 3 === 0) {
      const file2 = uuidFrom(rand).slice(0, 12);
      images.push({
        id: uuidFrom(rand),
        organization_id: organizationId,
        item_id: id,
        storage_path: `${organizationId}/items/${id}/${file2}.jpg`,
        thumb_path: `${organizationId}/items/${id}/${file2}-thumb.webp`,
        lqip: null,
        is_primary: false,
        sort_order: 1,
      });
    }
  }
  return { organizationId, warehouseId, items, levels, images };
}

/** Display groups whose members are picked across the whole id range. */
export function madeUpDisplayGroups(cat: MadeUpCatalog, groupCount: number, seed = 21) {
  const rand = seeded(seed);
  const groups = Array.from({ length: groupCount }, (_, g) => ({
    id: uuidFrom(rand),
    organization_id: cat.organizationId,
    name: `${pick(rand, WORDS)} Group ${g}`,
    version: 1 + g,
    closed_at: null,
  }));
  const members = cat.items
    .filter((_, i) => i % 41 === 0)
    .map((it, k) => ({
      id: uuidFrom(rand),
      organization_id: cat.organizationId,
      item_id: it.id as string,
      group_id: groups[k % groupCount]!.id,
    }));
  return { groups, members };
}

export interface MadeUpSiteLink {
  warehouse_id: string;
  charter_id: string;
  charter: {
    id: string;
    name: string;
    code: string | null;
    status: 'active' | 'archived';
    address: Record<string, string | null> | null;
  };
}

/** `count` links of one warehouse to charters with typical short names and a street address. */
export function madeUpSiteLinks(count: number, warehouseId: string, seed = 11, archivedEvery = 0): MadeUpSiteLink[] {
  const rand = seeded(seed);
  const links: MadeUpSiteLink[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = uuidFrom(rand);
    links.push({
      warehouse_id: warehouseId,
      charter_id: id,
      charter: {
        id,
        name: `${pick(rand, WORDS)} Valley Learning Site ${i}`,
        code: rand() < 0.8 ? `S${String(i).padStart(5, '0')}` : null,
        status: archivedEvery > 0 && i % archivedEvery === 0 ? 'archived' : 'active',
        address: {
          line1: `${Math.floor(rand() * 9000 + 100)} ${pick(rand, WORDS)} Street`,
          line2: null,
          city: pick(rand, ['Riverton', 'Lakeside', 'Hillview', 'Oakdale']),
          region: 'ZZ',
          postalCode: String(Math.floor(rand() * 90000 + 10000)),
          country: 'US',
        },
      },
    });
  }
  return links;
}
