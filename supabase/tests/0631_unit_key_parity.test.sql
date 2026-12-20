-- supabase/tests/0631_unit_key_parity.test.sql
-- pgTAP proof for migration 0631 (F11-6 step a): the unit rule in the database equals the unit rule in
-- TypeScript. The corpus below is the SAME list as packages/core/src/inventory/unit-key-corpus.ts; the guard
-- in packages/core/src/inventory/unit-key-corpus.test.ts fails when the two differ.
--
-- P1  public.inventory_size_run_key(name) equals the run key the TypeScript rule gives, for every name.
-- P2  public.inventory_list_page on the Items view over the corpus (all of it in one set) gives every
--     record the unit key the TypeScript rule gives (display group, same SKU, stored group, size run).
-- P3  the same on the Books view (size runs off).
-- Fixtures as the test superuser, made-up names; calls as an API role. begin/rollback.

begin;

select plan(6);

\set orgA '\'06310000-0000-0000-0000-00000000000a\''
\set orgB '\'06310000-0000-0000-0000-00000000000b\''
\set whA  '\'06310000-0000-0000-0000-0000000000a1\''
\set whB  '\'06310000-0000-0000-0000-0000000000b1\''
\set mgr  '\'06310000-0000-0000-0000-000000000101\''

insert into auth.users (id, email, raw_user_meta_data) values (:mgr, 'mgr@t631.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, 'T631 Org A', 't631-org-a'), (:orgB, 'T631 Org B', 't631-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr, 'manager', now()), (:orgB, :mgr, 'manager', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'T631 Main', 'WH-T631A', 'active'), (:whB, :orgB, 'T631 Main', 'WH-T631B', 'active');

-- CORPUS-BEGIN
create temp table corpus on commit drop as
  select * from jsonb_to_recordset($corpus$[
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
{"id":"c0000000-0000-4000-8000-000000000113","name":"Hat C","sku":"HAT-3","group_id":"a1000000-0000-4000-8000-000000000002","display_group_id":null,"run":null,"items":null,"books":null}
]$corpus$::jsonb)
    as x(id uuid, name text, sku text, group_id uuid, display_group_id uuid, run text, items text, books text);
-- CORPUS-END

select cmp_ok((select count(*) from corpus), '>=', 60::bigint, 'P0 the corpus holds at least 60 rows');

-- Org A holds the corpus as Items; org B holds it as Books (the same names and SKUs; the stored and display
-- group ids of B are the same ids with their first letter changed, because a group id is global).
create function pg_temp.bgroup(p uuid) returns uuid language sql immutable as
  $$ select case when p is null then null else ('b' || substr(p::text, 2))::uuid end $$;

insert into public.product_groups (id, organization_id, name, group_key)
  select distinct group_id, :orgA::uuid, 'T631 family ' || group_id::text, 'k' || group_id::text from corpus where group_id is not null;
insert into public.product_groups (id, organization_id, name, group_key)
  select distinct pg_temp.bgroup(group_id), :orgB::uuid, 'T631 family B ' || group_id::text, 'kb' || group_id::text from corpus where group_id is not null;

insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, item_type, group_id, bin_location)
  select id, :orgA::uuid, :whA::uuid, sku, name, 'product', group_id, 'bin' || row_number() over (order by id) from corpus;
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, item_type, group_id, bin_location)
  select pg_temp.bgroup(id), :orgB::uuid, :whB::uuid, sku, name, 'book', pg_temp.bgroup(group_id), 'bin' || row_number() over (order by id) from corpus;

insert into public.item_display_groups (id, organization_id, item_type, name)
  select distinct display_group_id, :orgA::uuid, 'product', 'T631 group ' || display_group_id::text from corpus where display_group_id is not null;
insert into public.item_display_groups (id, organization_id, item_type, name)
  select distinct pg_temp.bgroup(display_group_id), :orgB::uuid, 'book', 'T631 group B ' || display_group_id::text from corpus where display_group_id is not null;
insert into public.item_display_group_members (item_id, organization_id, group_id)
  select id, :orgA::uuid, display_group_id from corpus where display_group_id is not null;
insert into public.item_display_group_members (item_id, organization_id, group_id)
  select pg_temp.bgroup(id), :orgB::uuid, pg_temp.bgroup(display_group_id) from corpus where display_group_id is not null;

-- The page function as the manager (an API role), ALWAYS undone: the whole filtered set in one page.
create function pg_temp.page_as(p_org uuid, p_view text) returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '06310000-0000-0000-0000-000000000101', true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    execute 'select public.inventory_list_page($1, $2, ''{}''::jsonb, ''updated_desc'', null, 500, 1000)'
      into v using p_org, p_view;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX631', message = v::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX631' then return v_msg::jsonb; end if;
  return jsonb_build_object('error', v_state, 'message', v_msg);
end $$;

-- P1
select is((select coalesce(array_agg(name order by id), '{}') from corpus
            where public.inventory_size_run_key(name) is distinct from run), '{}'::text[],
          'P1 inventory_size_run_key gives every corpus name the run key of the TypeScript rule');

create temp table pageA on commit drop as select pg_temp.page_as(:orgA, 'items') as j;
create temp table pageB on commit drop as select pg_temp.page_as(:orgB, 'books') as j;

select is((select (j ->> 'total')::int from pageA), (select count(*)::int from corpus),
          'P2a the Items page counts every corpus record');
select is((select coalesce(array_agg(c.name order by c.id), '{}') from corpus c
            left join (select (r ->> 'id')::uuid as id, r ->> 'unit' as unit
                         from pageA, jsonb_array_elements(j -> 'rows') r) p on p.id = c.id
           where p.id is null or p.unit is distinct from c.items), '{}'::text[],
          'P2 every record has the Items unit key of the TypeScript rule');

select is((select (j ->> 'total')::int from pageB), (select count(*)::int from corpus),
          'P3a the Books page counts every corpus record');
select is((select coalesce(array_agg(c.name order by c.id), '{}') from corpus c
            left join (select (r ->> 'id')::uuid as id, r ->> 'unit' as unit
                         from pageB, jsonb_array_elements(j -> 'rows') r) p on p.id = pg_temp.bgroup(c.id)
           where p.id is null
              or p.unit is distinct from case when c.books like 'grp:%' then 'grp:' || pg_temp.bgroup(substr(c.books, 5)::uuid)::text
                                              else c.books end), '{}'::text[],
          'P3 every record has the Books unit key of the TypeScript rule (group ids of B mapped)');

select * from finish();
rollback;
