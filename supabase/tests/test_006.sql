-- =====================================================================
--  Pruebas de la migración 006 (cabecera de entrega en pedidos).
--  Se corre con supabase/tests/run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set gabi  '00000000-0000-0000-0000-0000000000f1'
\set hugo  '00000000-0000-0000-0000-0000000000f2'
\set shop  '10000000-0000-0000-0000-0000000000f1'
\set yerba '20000000-0000-0000-0000-0000000000f1'
\set as_gabi 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000f1","email":"gabi@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_hugo 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000f2","email":"hugo@test.com","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'gabi','gabi@test.com'), (:'hugo','hugo@test.com');
insert into businesses(id, owner_id, name, rubro) values (:'shop', :'gabi', 'Distribuidora Gabi', 'industria');
insert into products(id, business_id, name, sale_price) values (:'yerba', :'shop', 'Yerba 1kg', 3000);

:as_gabi
-- Alta con cabecera completa
select create_order(:'shop', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":2}]'::jsonb,
  '{"party":"Almacén Rosa","contact":"11 5555-1234","delivery_address":"Av. Siempreviva 742, Lanús","delivery_date":"2026-12-20","note":"Tocar timbre"}') as o1 \gset
select t.ok((select party = 'Almacén Rosa' and contact = '11 5555-1234' and delivery_address = 'Av. Siempreviva 742, Lanús'
                    and delivery_date = '2026-12-20' and note = 'Tocar timbre' and status = 'abierto' and total = 6000
               from documents where id = (:'o1'::jsonb->>'document_id')::uuid), 'create_order guarda la cabecera y las líneas');

-- Alta mínima: todo opcional, vacíos quedan en null
select create_order(:'shop', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":1}]'::jsonb,
  '{"party":"  ","delivery_date":""}') as o2 \gset
select t.ok((select party is null and contact is null and delivery_address is null and delivery_date is null
               from documents where id = (:'o2'::jsonb->>'document_id')::uuid), 'cabecera vacía se guarda en null');
select t.fails($$select create_order('10000000-0000-0000-0000-0000000000f1', '[{"product_id":"20000000-0000-0000-0000-0000000000f1","quantity":1}]', '{"delivery_date":"mañana"}')$$,
               'Fecha de entrega inválida', 'fecha inválida da un error claro');

-- Corrección parcial: sólo cambia lo que viene
select set_order_header((:'o1'::jsonb->>'document_id')::uuid, '{"delivery_address":"Calle Falsa 123","note":""}');
select t.ok((select delivery_address = 'Calle Falsa 123' and note is null and contact = '11 5555-1234' and party = 'Almacén Rosa'
               from documents where id = (:'o1'::jsonb->>'document_id')::uuid), 'set_order_header cambia sólo las claves enviadas');

-- Sugerencias de destinatarios con su último contacto y dirección
select t.ok((select order_recipients(:'shop')->0->>'delivery_address') = 'Calle Falsa 123'
            and jsonb_array_length(order_recipients(:'shop')) = 1, 'order_recipients sugiere clientes anteriores sin repetir');

-- Otro usuario no ve ni toca el pedido
:as_hugo
select t.fails(format('select set_order_header(%L, %L)', :'o1'::jsonb->>'document_id', '{"party":"x"}'), 'inexistente', 'un ajeno no modifica la cabecera');
select t.fails($$select order_recipients('10000000-0000-0000-0000-0000000000f1')$$, 'Sin acceso', 'un ajeno no ve los clientes');

-- Anulado: no se modifica
:as_gabi
select void_document((:'o2'::jsonb->>'document_id')::uuid);
select t.fails(format('select set_order_header(%L, %L)', :'o2'::jsonb->>'document_id', '{"party":"x"}'), 'anulado', 'pedido anulado no se modifica');

reset role;
delete from businesses where id = :'shop';
\echo '==== PRUEBAS 006 PASARON ===='
