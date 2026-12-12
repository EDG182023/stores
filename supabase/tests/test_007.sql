-- =====================================================================
--  Pruebas de la migración 007 (posiciones, picking con recorrido,
--  recepción con ubicación automática). Se corre con run_tests.sh.
--  NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set gus   '00000000-0000-0000-0000-0000000000f1'
\set dep   '10000000-0000-0000-0000-0000000000f1'
\set yerba '20000000-0000-0000-0000-0000000000f1'
\set fideo '20000000-0000-0000-0000-0000000000f2'
\set a1    '40000000-0000-0000-0000-0000000000f1'
\set a2    '40000000-0000-0000-0000-0000000000f2'
\set a10   '40000000-0000-0000-0000-0000000000f3'
\set b1    '40000000-0000-0000-0000-0000000000f4'
\set cua   '40000000-0000-0000-0000-0000000000f5'
\set rec   '40000000-0000-0000-0000-0000000000f6'
\set as_gus 'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000f1","email":"gus@test.com","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'gus', 'gus@test.com') on conflict do nothing;
insert into businesses(id, owner_id, name, rubro) values (:'dep', :'gus', 'Distribuidora Gus', 'industria');
update businesses set modules = modules || '{ubicaciones,lotes,series,recepciones,pedidos}' where id = :'dep';
:as_gus
select t.ok((select modules @> '{ubicaciones,lotes,recepciones,pedidos}' from businesses where id = :'dep'), 'negocio industrial con módulos');

-- ---------- Posiciones ----------
insert into locations(id, business_id, code, name, zone, kind, stock_state) values
  (:'a1',  :'dep', 'A-1',  'Estante A nivel 1', 'A', 'picking', 'disponible'),
  (:'a2',  :'dep', 'A-2',  'Estante A nivel 2', 'A', 'picking', 'disponible'),
  (:'a10', :'dep', 'A-10', 'Estante A nivel 10', 'A', 'picking', 'disponible'),
  (:'b1',  :'dep', 'B-1',  'Rack B pallet', 'B', 'reserva', 'disponible'),
  (:'cua', :'dep', 'Q-1',  'Cuarentena', 'Q', 'reserva', 'cuarentena'),
  (:'rec', :'dep', 'REC',  'Muelle', '', 'recepcion', 'disponible');
select t.fails($$insert into locations(business_id, code, kind) values ('10000000-0000-0000-0000-0000000000f1', 'X', 'cualquiera')$$,
               'check', 'tipo de posición inválido');
select t.ok(public._natkey('A-2') < public._natkey('A-10'), 'orden natural: A-2 antes que A-10');
select t.ok((scan_code(:'dep', 'a-10')->'location'->>'code') = 'A-10', 'escanear una posición la encuentra (sin importar mayúsculas)');

insert into products(id, business_id, name, category, barcode, track_lot, track_expiry, unit_cost, sale_price) values
  (:'yerba', :'dep', 'Yerba 1kg', 'Almacén', '7790001', true, true, 1000, 2000),
  (:'fideo', :'dep', 'Fideos 500g', 'Almacén', '7790002', false, false, 500, 900);
select t.ok((scan_code(:'dep', '7790001')->'product'->>'name') = 'Yerba 1kg', 'escanear un producto lo encuentra');
select t.ok((scan_code(:'dep', 'nada')->>'type') = 'unknown', 'código desconocido');

-- ---------- Recepción ----------
-- Sin reglas y sin stock previo: va a General
select receive_goods(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f2","quantity":5}]', '{"party":"Molinos"}') as r0 \gset
select t.ok((:'r0'::jsonb->'placed'->0->>'location') = 'GENERAL', 'sin reglas ni stock previo: a General');
select t.ok((select party from documents where id = (:'r0'::jsonb->>'document_id')::uuid) = 'Molinos', 'guarda el proveedor');
-- Ubicación manual
select receive_goods(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f2","quantity":10,"location_id":"40000000-0000-0000-0000-0000000000f2"}]') as r1 \gset
select t.ok((:'r1'::jsonb->'placed'->0->>'location') = 'A-2', 'ubicación manual');
-- Automática: consolida donde ya está (A-2 antes que General porque General no tiene... ambos tienen; mismo lote '' → orden por código)
select t.ok((suggest_putaway(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f2"}]')->0->>'code') in ('A-2','GENERAL'), 'sugiere donde ya hay');
-- Regla: Almacén va a posición vacía de la zona A
insert into putaway_rules(business_id, name, category, mode, zone) values (:'dep', 'Almacén a zona A', 'almacén', 'vacia', 'A');
select receive_goods(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":10,"lot":"L1","expires_on":"2031-01-10"}]') as r2 \gset
select t.ok((:'r2'::jsonb->'placed'->0->>'location') = 'A-1', 'regla "vacía en zona A": primera posición libre A-1');
select receive_goods(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":6,"lot":"L2","expires_on":"2030-06-01"}]') as r3 \gset
select t.ok((:'r3'::jsonb->'placed'->0->>'location') = 'A-10', 'siguiente posición libre (A-2 ocupada): A-10');
-- Regla fija para un producto gana a la de categoría
insert into putaway_rules(business_id, name, product_id, mode, location_id) values (:'dep', 'Yerba a B-1', :'yerba', 'fija', :'b1');
select receive_goods(:'dep', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":4,"lot":"L3","expires_on":"2029-03-01"}]') as r4 \gset
select t.ok((:'r4'::jsonb->'placed'->0->>'location') = 'B-1', 'regla del producto (fija B-1) gana a la de categoría');
-- Mercadería en cuarentena (vence antes que todo)
insert into movements(business_id, product_id, type, quantity, location_id, lot, expires_on)
values (:'dep', :'yerba', 'ajuste', 3, :'cua', 'LQ', '2028-01-01');
select t.invariant();

-- ---------- Picking por defecto: FEFO, sin cuarentena ni vencidos ----------
select register_document(:'dep', 'pedido', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":8},
                                             {"product_id":"20000000-0000-0000-0000-0000000000f2","quantity":3}]', 'Almacén Rosa') as ped \gset
select picking_route((:'ped'::jsonb->>'document_id')::uuid) as rt \gset
select t.ok((:'rt'::jsonb->'lines'->0->>'strategy') = 'fefo', 'yerba (vence): FEFO automático');
select t.ok((:'rt'::jsonb->'lines'->1->>'strategy') = 'fifo', 'fideos (no vence): FIFO automático');
-- FEFO: 4 de L3 (B-1, 2029) + 4 de L2 (A-10, 2030); nunca de cuarentena
select t.ok(not (:'rt'::text like '%Q-1%'), 'no toma de cuarentena');
select t.ok((select sum((i->>'quantity')::numeric) from jsonb_array_elements(:'rt'::jsonb->'stops') s, jsonb_array_elements(s->'items') i
              where i->>'lot' = 'L3') = 4
            and (select sum((i->>'quantity')::numeric) from jsonb_array_elements(:'rt'::jsonb->'stops') s, jsonb_array_elements(s->'items') i
              where i->>'lot' = 'L2') = 4, 'FEFO: primero L3 y después L2');
select t.ok((select string_agg(s->>'code', ',' order by n) from jsonb_array_elements(:'rt'::jsonb->'stops') with ordinality x(s, n))
            = 'GENERAL,A-10,B-1', 'recorrido ordenado por zona y código; fideos FIFO desde General');
-- picking_list (vista vieja) sigue con la misma forma
select t.ok((picking_list((:'ped'::jsonb->>'document_id')::uuid)->'lines'->0->'from'->0->>'lot') = 'L3', 'picking_list respeta la regla');

-- ---------- Regla de picking: zona A primero, FIFO ----------
insert into picking_rules(business_id, name, product_id, strategy, zones) values (:'dep', 'Yerba: zona A primero', :'yerba', 'fifo', '{A}');
select picking_route((:'ped'::jsonb->>'document_id')::uuid) as rt2 \gset
select t.ok((select sum((i->>'quantity')::numeric) from jsonb_array_elements(:'rt2'::jsonb->'stops') s, jsonb_array_elements(s->'items') i
              where s->>'zone' = 'A' and i->>'product' = 'Yerba 1kg') = 8, 'regla zona A primero: los 8 salen de la zona A');
-- Regla que permite cuarentena
update picking_rules set states = '{disponible,cuarentena}', zones = '{Q}' where product_id = :'yerba';
select t.ok((picking_route((:'ped'::jsonb->>'document_id')::uuid)->'stops'->0->>'code') is not null
            and picking_route((:'ped'::jsonb->>'document_id')::uuid)::text like '%Q-1%', 'si la regla lo permite, toma de cuarentena');
delete from picking_rules where product_id = :'yerba';

-- ---------- Escanear y tomar ----------
select l.id as ly from document_lines l where l.document_id = (:'ped'::jsonb->>'document_id')::uuid and l.product_id = :'yerba' \gset
select l.id as lf from document_lines l where l.document_id = (:'ped'::jsonb->>'document_id')::uuid and l.product_id = :'fideo' \gset
select t.fails(format('select confirm_pick(%L, %L, 1)', :'ly', :'cua'), 'cuarentena', 'no se toma de cuarentena al escanear');
select t.fails(format('select confirm_pick(%L, %L, 5)', :'ly', :'b1'), 'no hay suficiente', 'no se toma más de lo que hay en la posición');
select confirm_pick(:'ly', :'b1', 4);
select t.ok((select picked from document_lines where id = :'ly') = 4 and (select status from documents where id = (:'ped'::jsonb->>'document_id')::uuid) = 'preparando',
            'tomar suma lo preparado y pasa a preparando');
select picking_route((:'ped'::jsonb->>'document_id')::uuid) as rt3 \gset
select t.ok(not exists (select 1 from jsonb_array_elements(:'rt3'::jsonb->'stops') s where s->>'code' = 'B-1'), 'lo tomado sale del recorrido');
select t.fails(format('select confirm_pick(%L, %L, 5)', :'ly', :'a10'), 'te pasaste', 'no se toma más de lo pedido');
select confirm_pick(:'ly', :'a10', 4, 'L2');
select confirm_pick(:'lf', :'a2', 3);
-- Otro pedido no ve lo que ya se tomó
select register_document(:'dep', 'pedido', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":14}]', 'Otro') as ped2 \gset
select t.ok((picking_list((:'ped2'::jsonb->>'document_id')::uuid)->'lines'->0->>'missing')::numeric = 2,
            'otro pedido descuenta lo ya tomado (quedan 12 libres sin cuarentena: faltan 2)');
select void_document((:'ped2'::jsonb->>'document_id')::uuid);

-- ---------- Despacho: sale exactamente de donde se tomó ----------
select dispatch_order((:'ped'::jsonb->>'document_id')::uuid);
select t.ok((select quantity from stock_items where location_id = :'b1' and lot = 'L3') = 0
            and (select quantity from stock_items where location_id = :'a10' and lot = 'L2') = 2
            and (select quantity from stock_items where location_id = :'a2' and product_id = :'fideo') = 7
            and (select quantity from stock_items where location_id = :'cua') = 3,
            'el despacho descuenta de las posiciones escaneadas');
select t.invariant();

-- ---------- Marcado a mano: despacha según la regla ----------
select register_document(:'dep', 'pedido', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":3}]', 'Manual') as ped3 \gset
select dispatch_order((:'ped3'::jsonb->>'document_id')::uuid);
select t.ok((select quantity from stock_items where location_id = :'a10' and lot = 'L2') = 0
            and (select quantity from stock_items where location_id = :'cua') = 3,
            'sin escanear: FEFO por la regla, sin tocar cuarentena');
select t.invariant();

reset role;
delete from businesses where id = :'dep';
\echo '==== PRUEBAS 007 PASARON ===='
