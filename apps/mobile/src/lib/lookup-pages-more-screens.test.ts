import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (file: string) =>
  readFileSync(path.join(MOBILE_ROOT, file), 'utf8').replace(/\s+/g, '');

const IMPORT = "import{readAllLookupPages}from'@/lib/lookup-pages';";
const TAIL = ".order('id', { ascending: true }).range(from, to)";

// Each lookup read below used to be one request, which the server cuts at its
// 1,000-row answer cap. It now goes through readAllLookupPages, under the same
// organization filter, in a stable order that ends on id.
const READS: readonly (readonly [file: string, query: string])[] = [
  [
    'app/order/manage-items.tsx',
    "supabase.from('categories').select('id, name').eq('organization_id', scope.orgId).is('deleted_at', null).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'src/screens/categories.tsx',
    "supabase.from('categories').select('id, name, description, color, parent_id').eq('organization_id', orgId).is('deleted_at', null).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'src/screens/suppliers.tsx',
    "supabase.from('suppliers').select('id, name, contact_name, email, phone, website').eq('organization_id', orgId).is('deleted_at', null).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/(drawer)/admin/charters.tsx',
    "supabase.from('charters').select('id, name, code, description, status').eq('organization_id', orgId).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/maintenance/new.tsx',
    "supabase.from('charters').select('id, name').eq('organization_id', orgId).eq('status', 'active').order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/po-import/[id].tsx',
    "supabase.from('suppliers').select('id, name').eq('organization_id', orgId).is('deleted_at', null).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/po-import/[id].tsx',
    "supabase.from('charters').select('id, name').eq('organization_id', orgId).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/(drawer)/admin/warehouses.tsx',
    "supabase.from('warehouses').select('id, name, code, status, contact_name').eq('organization_id', orgId).order('name', { ascending: true })" +
      TAIL,
  ],
  [
    'app/(drawer)/admin/warehouses.tsx',
    "supabase.from('warehouse_charters').select('warehouse_id, charter_id').eq('organization_id', orgId).order('warehouse_id', { ascending: true }).order('charter_id', { ascending: true }).range(from, to)",
  ],
];

describe('the other phone lookup lists are read in full', () => {
  it.each([...new Set(READS.map(([f]) => f))])('%s reads through readAllLookupPages', (file) => {
    const src = read(file);
    expect(src).toContain(IMPORT);
    expect(src).toContain('readAllLookupPages<');
  });

  it.each(READS)('%s pages %#: organization filter kept, stable order, range', (file, query) => {
    expect(read(file)).toContain(query.replace(/\s+/g, ''));
  });

  it('none of these reads is left as one unpaged request', () => {
    const unpaged: readonly [string, RegExp][] = [
      [
        'app/order/manage-items.tsx',
        /supabase\.from\('categories'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\);/,
      ],
      [
        'src/screens/categories.tsx',
        /supabase\.from\('categories'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\);/,
      ],
      [
        'src/screens/suppliers.tsx',
        /supabase\.from\('suppliers'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\);/,
      ],
      [
        'app/(drawer)/admin/charters.tsx',
        /supabase\.from\('charters'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\);/,
      ],
      [
        'app/maintenance/new.tsx',
        /supabase\.from\('charters'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\),/,
      ],
      [
        'app/po-import/[id].tsx',
        /supabase\.from\('(suppliers|charters)'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\),/,
      ],
      [
        'app/(drawer)/admin/warehouses.tsx',
        /supabase\.from\('warehouses'\)(?:(?!range\()[^;])*?\.order\('name',\{ascending:true\}\),/,
      ],
      [
        'app/(drawer)/admin/warehouses.tsx',
        /supabase\.from\('warehouse_charters'\)(?:(?!range\()[^;])*?\.eq\('organization_id',orgId\)\),?\]/,
      ],
    ];
    for (const [file, re] of unpaged) expect(read(file)).not.toMatch(re);
  });

  it('a failed read still shows what each screen already showed (no new handling)', () => {
    // charters and warehouses keep their error checks on the read's own { error }.
    expect(read('app/(drawer)/admin/charters.tsx')).toContain('if(!read||read.error)');
    expect(read('app/(drawer)/admin/warehouses.tsx')).toContain('if(whResp.error)');
    expect(read('app/(drawer)/admin/warehouses.tsx')).toContain('Boolean(joinResp.error)');
    expect(read('app/order/manage-items.tsx')).toContain('if(cancelled||error)return;');
  });
});
