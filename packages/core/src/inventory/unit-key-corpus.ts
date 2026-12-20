/**
 * The parity corpus for the unit rule (F11-6, RULING 12): made-up names and SKUs with the unit key the rule
 * gives each row. The rule exists twice: in TypeScript (display-units.ts makeDisplayUnitKeyer, size-run.ts
 * sizeRunStyleKey) and in the database (public.inventory_size_run_key and public.inventory_list_page,
 * migration 0631). This one list is asserted against the TypeScript rule by unit-key-corpus.test.ts and
 * against the SQL by supabase/tests/0631_unit_key_parity.test.sql, whose literal copy of it between the
 * CORPUS-BEGIN and CORPUS-END lines the guard in unit-key-corpus.test.ts compares with this list: change one
 * and the guard fails until the other is changed too.
 *
 * Every row of the list is ONE record of ONE filtered set: the unit key of a row depends on the other rows
 * (two records make a family). Fields:
 *   run    sizeRunStyleKey(name): null when the name has no trailing size token; the empty string when the
 *          name is only a separator and a token
 *   items  the unit key on the Items view (display group, same SKU, stored group or size run), null for a single
 *   books  the unit key on the Books view (size runs off)
 * Escapes are written out for every character that is hard to see (tab, line breaks, no-break and other
 * spaces, zero-width, the byte-order mark, capital I with dot above).
 */
export interface UnitKeyCorpusRow {
  id: string;
  name: string;
  sku: string;
  group_id: string | null;
  display_group_id: string | null;
  run: string | null;
  items: string | null;
  books: string | null;
}

export const UNIT_KEY_CORPUS: readonly UnitKeyCorpusRow[] = [
  {"id":"c0000000-0000-4000-8000-000000000001","name":"Trail Jacket - S","sku":"J-01","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000002","name":"Trail Jacket - M","sku":"J-02","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000003","name":"trail jacket - xl","sku":"J-03","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000004","name":"TRAIL JACKET  2XL","sku":"J-04","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000005","name":"Trail Jacket\t- L","sku":"J-05","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000006","name":"Trail   Jacket - 3XL","sku":"J-06","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000007","name":"Trail Jacket - XS\n","sku":"J-07","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000008","name":"Trail Jacket -S","sku":"J-08","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000009","name":"Trail Jacket-M","sku":"J-09","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000010","name":"Trail Jacket XL ","sku":"J-10","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000011","name":"Trail Jacket\u00a0- M","sku":"J-11","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000012","name":"Trail Jacket\tXL","sku":"J-12","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000013","name":"Trail Jacket\u2003L","sku":"J-13","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000014","name":"Trail Jacket\u3000M","sku":"J-14","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000015","name":"Trail Jacket - M\ufeff","sku":"J-15","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000016","name":"Trail Jacket - 4XL","sku":"J-16","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000017","name":"Trail Jacket - 5XL","sku":"J-17","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000018","name":"Trail Jacket - 6XL","sku":"J-18","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000019","name":"Trail Jacket - XXXL","sku":"J-19","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000020","name":"Trail Jacket - XXXXL","sku":"J-20","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000021","name":"Trail Jacket - XXXXXL","sku":"J-21","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000022","name":"Trail Jacket - XXL","sku":"J-22","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000023","name":"Trail Jacket\u2028- S","sku":"J-23","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000024","name":"Trail Jacket \u1680 L","sku":"J-24","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000025","name":"Trail Jacket - m\u202f","sku":"J-25","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000026","name":"Trail Jacket\u205fXS","sku":"J-26","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000027","name":"Trail Jacket\u000b- S","sku":"J-27","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000028","name":"Trail Jacket\f- M","sku":"J-28","group_id":null,"display_group_id":null,"run":"trail jacket","items":"run:trail jacket","books":null},
  {"id":"c0000000-0000-4000-8000-000000000029","name":"\u00a0Fleece Vest - S","sku":"V-01","group_id":null,"display_group_id":null,"run":"fleece vest","items":"run:fleece vest","books":null},
  {"id":"c0000000-0000-4000-8000-000000000030","name":"\tFleece Vest - M","sku":"V-02","group_id":null,"display_group_id":null,"run":"fleece vest","items":"run:fleece vest","books":null},
  {"id":"c0000000-0000-4000-8000-000000000031","name":"\ufeffFleece Vest - L","sku":"V-03","group_id":null,"display_group_id":null,"run":"fleece vest","items":"run:fleece vest","books":null},
  {"id":"c0000000-0000-4000-8000-000000000032","name":"\u3000\u2003Fleece Vest - XL","sku":"V-04","group_id":null,"display_group_id":null,"run":"fleece vest","items":"run:fleece vest","books":null},
  {"id":"c0000000-0000-4000-8000-000000000033","name":"Fleece Vest - 2XL","sku":"V-05","group_id":null,"display_group_id":null,"run":"fleece vest","items":"run:fleece vest","books":null},
  {"id":"c0000000-0000-4000-8000-000000000034","name":"Trail Jacket - M\u200b","sku":"N-01","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000035","name":"Trail Jacket - M\u0085","sku":"N-02","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000036","name":"Trail Jacket - M\u180e","sku":"N-03","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000037","name":"Trail Jacket - Ｌ","sku":"N-04","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000038","name":"Trail Jacket - ſ","sku":"N-05","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000039","name":"Trail JacketXL","sku":"N-06","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000040","name":"Trail Jacket - 7XL","sku":"N-07","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000041","name":"Trail Jacket – M","sku":"N-20","group_id":null,"display_group_id":null,"run":"trail jacket –","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000042","name":"- S","sku":"E-01","group_id":null,"display_group_id":null,"run":"","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000043","name":" - M","sku":"E-02","group_id":null,"display_group_id":null,"run":"","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000044","name":"S","sku":"E-03","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000045","name":"L","sku":"E-04","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000046","name":"Court Shoe - 8","sku":"S-01","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000047","name":"Court Shoe - 9","sku":"S-02","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000048","name":"Court Shoe - 10","sku":"S-03","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000049","name":"Pegasus 41","sku":"S-04","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000050","name":"Pegasus 40","sku":"S-05","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000051","name":"Large Cargo Pants","sku":"S-06","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000052","name":"Summer Dress S","sku":"D-01","group_id":null,"display_group_id":null,"run":"summer dress","items":"run:summer dress","books":null},
  {"id":"c0000000-0000-4000-8000-000000000053","name":"Summer Dress M","sku":"D-02","group_id":null,"display_group_id":null,"run":"summer dress","items":"run:summer dress","books":null},
  {"id":"c0000000-0000-4000-8000-000000000054","name":"Tee X-L","sku":"T-01","group_id":null,"display_group_id":null,"run":"tee x","items":"run:tee x","books":null},
  {"id":"c0000000-0000-4000-8000-000000000055","name":"Tee X - M","sku":"T-02","group_id":null,"display_group_id":null,"run":"tee x","items":"run:tee x","books":null},
  {"id":"c0000000-0000-4000-8000-000000000056","name":"Pack - S - M","sku":"P-01","group_id":null,"display_group_id":null,"run":"pack - s","items":"run:pack - s","books":null},
  {"id":"c0000000-0000-4000-8000-000000000057","name":"Pack - S - L","sku":"P-02","group_id":null,"display_group_id":null,"run":"pack - s","items":"run:pack - s","books":null},
  {"id":"c0000000-0000-4000-8000-000000000058","name":"Rain\nCape - S","sku":"R-01","group_id":null,"display_group_id":null,"run":"rain cape","items":"run:rain cape","books":null},
  {"id":"c0000000-0000-4000-8000-000000000059","name":"rain cape - M","sku":"R-02","group_id":null,"display_group_id":null,"run":"rain cape","items":"run:rain cape","books":null},
  {"id":"c0000000-0000-4000-8000-000000000060","name":"Solo Item - XL","sku":"O-01","group_id":null,"display_group_id":null,"run":"solo item","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000061","name":"Café Apron - S","sku":"U-01","group_id":null,"display_group_id":null,"run":"café apron","items":"run:café apron","books":null},
  {"id":"c0000000-0000-4000-8000-000000000062","name":"CAFÉ APRON - M","sku":"U-02","group_id":null,"display_group_id":null,"run":"café apron","items":"run:café apron","books":null},
  {"id":"c0000000-0000-4000-8000-000000000063","name":"Ünïcode Cap - L","sku":"U-03","group_id":null,"display_group_id":null,"run":"ünïcode cap","items":"run:ünïcode cap","books":null},
  {"id":"c0000000-0000-4000-8000-000000000064","name":"ÜNÏCODE CAP - XL","sku":"U-04","group_id":null,"display_group_id":null,"run":"ünïcode cap","items":"run:ünïcode cap","books":null},
  {"id":"c0000000-0000-4000-8000-000000000065","name":"\u0130stanbul Hat - S","sku":"U-05","group_id":null,"display_group_id":null,"run":"i\u0307stanbul hat","items":"run:i\u0307stanbul hat","books":null},
  {"id":"c0000000-0000-4000-8000-000000000066","name":"i\u0307stanbul Hat - M","sku":"U-06","group_id":null,"display_group_id":null,"run":"i\u0307stanbul hat","items":"run:i\u0307stanbul hat","books":null},
  {"id":"c0000000-0000-4000-8000-000000000067","name":"ΟΔΟΣ Tee - S","sku":"U-07","group_id":null,"display_group_id":null,"run":"οδος tee","items":"run:οδος tee","books":null},
  {"id":"c0000000-0000-4000-8000-000000000068","name":"οδος Tee - M","sku":"U-08","group_id":null,"display_group_id":null,"run":"οδος tee","items":"run:οδος tee","books":null},
  {"id":"c0000000-0000-4000-8000-000000000069","name":"ΟΔΟΣ - S","sku":"U-09","group_id":null,"display_group_id":null,"run":"οδος","items":"run:οδος","books":null},
  {"id":"c0000000-0000-4000-8000-000000000070","name":"οδος - M","sku":"U-10","group_id":null,"display_group_id":null,"run":"οδος","items":"run:οδος","books":null},
  {"id":"c0000000-0000-4000-8000-000000000071","name":"𐐀 Cap - S","sku":"U-11","group_id":null,"display_group_id":null,"run":"𐐨 cap","items":"run:𐐨 cap","books":null},
  {"id":"c0000000-0000-4000-8000-000000000072","name":"𐐨 Cap - M","sku":"U-12","group_id":null,"display_group_id":null,"run":"𐐨 cap","items":"run:𐐨 cap","books":null},
  {"id":"c0000000-0000-4000-8000-000000000073","name":"STRASSE Mug - S","sku":"U-13","group_id":null,"display_group_id":null,"run":"strasse mug","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000074","name":"Straße Mug - M","sku":"U-14","group_id":null,"display_group_id":null,"run":"straße mug","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000075","name":"Box Cutter","sku":"FAM-1","group_id":null,"display_group_id":null,"run":null,"items":"sku:FAM-1","books":"sku:FAM-1"},
  {"id":"c0000000-0000-4000-8000-000000000076","name":"Box Cutter Heavy","sku":"FAM-1","group_id":null,"display_group_id":null,"run":null,"items":"sku:FAM-1","books":"sku:FAM-1"},
  {"id":"c0000000-0000-4000-8000-000000000077","name":"Wool Scarf - S","sku":"FAM-3","group_id":null,"display_group_id":null,"run":"wool scarf","items":"sku:FAM-3","books":"sku:FAM-3"},
  {"id":"c0000000-0000-4000-8000-000000000078","name":"Wool Scarf - M","sku":"FAM-3","group_id":null,"display_group_id":null,"run":"wool scarf","items":"sku:FAM-3","books":"sku:FAM-3"},
  {"id":"c0000000-0000-4000-8000-000000000079","name":"Wool Scarf - L","sku":"FAM-4","group_id":null,"display_group_id":null,"run":"wool scarf","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000080","name":"Glue Stick","sku":"fam-5","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000081","name":"Glue Pen","sku":"FAM-5","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000082","name":"Cap Gun","sku":"FAM-6 ","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000083","name":"Cap Gun Two","sku":"FAM-6","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000084","name":"Blank One","sku":"","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000085","name":"Blank Two","sku":"   ","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000086","name":"Blank Three","sku":"\t","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000087","name":"Blank Four","sku":"\u00a0","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000088","name":"Blank Five","sku":"","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000089","name":"Zero Width One","sku":"\u200b","group_id":null,"display_group_id":null,"run":null,"items":"sku:\u200b","books":"sku:\u200b"},
  {"id":"c0000000-0000-4000-8000-000000000090","name":"Zero Width Two","sku":"\u200b","group_id":null,"display_group_id":null,"run":null,"items":"sku:\u200b","books":"sku:\u200b"},
  {"id":"c0000000-0000-4000-8000-000000000091","name":"Next Line One","sku":"\u0085","group_id":null,"display_group_id":null,"run":null,"items":"sku:\u0085","books":"sku:\u0085"},
  {"id":"c0000000-0000-4000-8000-000000000092","name":"Next Line Two","sku":"\u0085","group_id":null,"display_group_id":null,"run":null,"items":"sku:\u0085","books":"sku:\u0085"},
  {"id":"c0000000-0000-4000-8000-000000000093","name":"Padded One","sku":" PAD-1","group_id":null,"display_group_id":null,"run":null,"items":"sku: PAD-1","books":"sku: PAD-1"},
  {"id":"c0000000-0000-4000-8000-000000000094","name":"Padded Two","sku":" PAD-1","group_id":null,"display_group_id":null,"run":null,"items":"sku: PAD-1","books":"sku: PAD-1"},
  {"id":"c0000000-0000-4000-8000-000000000095","name":"Mug Blue","sku":"MUG-1","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000001","run":null,"items":"grp:d1000000-0000-4000-8000-000000000001","books":"grp:d1000000-0000-4000-8000-000000000001"},
  {"id":"c0000000-0000-4000-8000-000000000096","name":"Mug Red","sku":"MUG-2","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000001","run":null,"items":"grp:d1000000-0000-4000-8000-000000000001","books":"grp:d1000000-0000-4000-8000-000000000001"},
  {"id":"c0000000-0000-4000-8000-000000000097","name":"Mug Green","sku":"MUG-3","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000001","run":null,"items":"grp:d1000000-0000-4000-8000-000000000001","books":"grp:d1000000-0000-4000-8000-000000000001"},
  {"id":"c0000000-0000-4000-8000-000000000098","name":"Lamp A","sku":"LAMP-1","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000002","run":null,"items":"sku:LAMP-1","books":"sku:LAMP-1"},
  {"id":"c0000000-0000-4000-8000-000000000099","name":"Lamp B","sku":"LAMP-1","group_id":null,"display_group_id":null,"run":null,"items":"sku:LAMP-1","books":"sku:LAMP-1"},
  {"id":"c0000000-0000-4000-8000-000000000100","name":"Vase One","sku":"VASE-1","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000003","run":null,"items":"grp:d1000000-0000-4000-8000-000000000003","books":"grp:d1000000-0000-4000-8000-000000000003"},
  {"id":"c0000000-0000-4000-8000-000000000101","name":"Vase Two","sku":"VASE-2","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000003","run":null,"items":"grp:d1000000-0000-4000-8000-000000000003","books":"grp:d1000000-0000-4000-8000-000000000003"},
  {"id":"c0000000-0000-4000-8000-000000000102","name":"Vase Three","sku":"VASE-1","group_id":null,"display_group_id":null,"run":null,"items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000103","name":"Belt - S","sku":"BELT-1","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000004","run":"belt","items":"grp:d1000000-0000-4000-8000-000000000004","books":"grp:d1000000-0000-4000-8000-000000000004"},
  {"id":"c0000000-0000-4000-8000-000000000104","name":"Belt - M","sku":"BELT-2","group_id":null,"display_group_id":"d1000000-0000-4000-8000-000000000004","run":"belt","items":"grp:d1000000-0000-4000-8000-000000000004","books":"grp:d1000000-0000-4000-8000-000000000004"},
  {"id":"c0000000-0000-4000-8000-000000000105","name":"Belt - L","sku":"BELT-3","group_id":null,"display_group_id":null,"run":"belt","items":null,"books":null},
  {"id":"c0000000-0000-4000-8000-000000000106","name":"Sock Alpha","sku":"SOCK-1","group_id":"a1000000-0000-4000-8000-000000000001","display_group_id":null,"run":null,"items":"run:group:a1000000-0000-4000-8000-000000000001","books":null},
  {"id":"c0000000-0000-4000-8000-000000000107","name":"Sock Beta","sku":"SOCK-2","group_id":"a1000000-0000-4000-8000-000000000001","display_group_id":null,"run":null,"items":"run:group:a1000000-0000-4000-8000-000000000001","books":null},
  {"id":"c0000000-0000-4000-8000-000000000108","name":"Sock Gamma - S","sku":"SOCK-3","group_id":"a1000000-0000-4000-8000-000000000001","display_group_id":null,"run":"sock gamma","items":"run:group:a1000000-0000-4000-8000-000000000001","books":null},
  {"id":"c0000000-0000-4000-8000-000000000109","name":"Sock Delta - S","sku":"SOCK-4","group_id":null,"display_group_id":null,"run":"sock delta","items":"run:sock delta","books":null},
  {"id":"c0000000-0000-4000-8000-000000000110","name":"Sock Delta - M","sku":"SOCK-5","group_id":null,"display_group_id":null,"run":"sock delta","items":"run:sock delta","books":null},
  {"id":"c0000000-0000-4000-8000-000000000111","name":"Hat A","sku":"HAT-1","group_id":"a1000000-0000-4000-8000-000000000002","display_group_id":null,"run":null,"items":"sku:HAT-1","books":"sku:HAT-1"},
  {"id":"c0000000-0000-4000-8000-000000000112","name":"Hat B","sku":"HAT-1","group_id":"a1000000-0000-4000-8000-000000000002","display_group_id":null,"run":null,"items":"sku:HAT-1","books":"sku:HAT-1"},
  {"id":"c0000000-0000-4000-8000-000000000113","name":"Hat C","sku":"HAT-3","group_id":"a1000000-0000-4000-8000-000000000002","display_group_id":null,"run":null,"items":null,"books":null},
];
