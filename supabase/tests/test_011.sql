-- =====================================================================
--  Pruebas de la migración 011 (el stock se mueve por su flujo).
--  Se corre con run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set duo   '00000000-0000-0000-0000-0000000000c1'
\set ven   '00000000-0000-0000-0000-0000000000c2'
\set dep   '10000000-0000-0000-0000-0000000000c1'
\set kio   '10000000-0000-0000-0000-0000000000c2'
\set aceite '20000000-0000-0000-0000-0000000000c1'
\set nuevo  '20000000-0000-0000-0000-0000000000c2'
\set galle  '20000000-0000-0000-0000-0000000000c3'
\set pos    '30000000-0000-0000-0000-0000000000c1'
\set as_duo 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000c1","email":"duo10@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_ven 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000c2","email":"ven10@test.com","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'duo','duo10@test.com'), (:'ven','ven10@test.com') on conflict do nothing;
insert into businesses(id, owner_id, name, rubro) values (:'dep', :'duo', 'Depósito 010', 'industria');
insert into businesses(id, owner_id, name, rubro) values (:'kio', :'duo', 'Kiosco 010', 'kiosco');
update businesses set modules = modules || '{ubicaciones,recepciones,pedidos,auditoria,multiusuario}' where id = :'dep';
update businesses set modules = array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(
         modules, 'ubicaciones'), 'pedidos'), 'lotes'), 'series'), 'recepciones'), 'auditoria') || '{multiusuario}'
 where id = :'kio';
insert into products(id, business_id, name, sale_price, unit_cost) values
  (:'aceite', :'dep', 'Aceite 010', 350, 250), (:'nuevo', :'dep', 'Nuevo 010', 10, 5), (:'galle', :'kio', 'Galletitas 010', 100, 50);
insert into locations(id, business_id, code, name) values (:'pos', :'dep', 'A-01-01', 'Estante A');

:as_duo
select invite_member(:'kio', 'ven10@test.com', 'vendedor');
-- Stock inicial de un producto nuevo: se permite una vez
insert into movements(business_id, product_id, type, quantity, unit_price, note, source, created_by)
values (:'dep', :'aceite', 'compra', 200, 250, 'Stock inicial', 'web', :'duo');
select t.ok((select stock from products where id = :'aceite') = 200, 'el stock inicial de un producto nuevo entra aunque haya Recepción');
select t.fails($$insert into movements(business_id, product_id, type, quantity, unit_price, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c1', '20000000-0000-0000-0000-0000000000c1', 'compra', 5, 250, 'web', 'x')$$,
  'entra por Recepción', 'con Recepción activa no hay compra suelta');
select t.fails($$insert into movements(business_id, product_id, type, quantity, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c1', '20000000-0000-0000-0000-0000000000c1', 'venta', 1, 'web', 'x')$$,
  'sale por un pedido', 'en un rubro estructurado no hay venta suelta');
select t.fails($$select register_document('10000000-0000-0000-0000-0000000000c1', 'ticket',
  '[{"product_id":"20000000-0000-0000-0000-0000000000c1","quantity":1}]'::jsonb)$$,
  'no hay venta de mostrador', 'en un rubro estructurado no hay ticket de mostrador');
select t.fails($$insert into movements(business_id, product_id, type, quantity, location_id, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c1', '20000000-0000-0000-0000-0000000000c1', 'ajuste', -1, '30000000-0000-0000-0000-0000000000c1', 'web', 'x')$$,
  'motivo', 'el ajuste en depósito pide motivo');
select t.fails($$insert into movements(business_id, product_id, type, quantity, note, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c1', '20000000-0000-0000-0000-0000000000c1', 'ajuste', -1, 'rotura', 'web', 'x')$$,
  'posición', 'con Ubicaciones el ajuste pide la posición');
-- Con motivo y posición sí (primero se guarda en la posición)
select transfer_stock(:'dep', :'aceite', 10, :'pos');
insert into movements(business_id, product_id, type, quantity, note, location_id, source, created_by)
values (:'dep', :'aceite', 'ajuste', -1, 'Rotura', :'pos', 'web', :'duo');
select t.ok((select stock from products where id = :'aceite') = 199, 'ajuste con motivo y posición');
-- La recepción (con documento) sigue entrando
select receive_goods(:'dep', jsonb_build_array(jsonb_build_object('product_id', :'aceite', 'quantity', 5, 'unit_cost', 250)), '{}'::jsonb);
select t.ok((select stock from products where id = :'aceite') = 204, 'la Recepción sigue sumando stock');

-- Comercio no estructurado con Pedidos prendido: igual vende suelto y por ticket
reset role;
update businesses set modules = modules || '{pedidos}' where id = :'kio';
:as_duo
insert into movements(business_id, product_id, type, quantity, unit_price, source, created_by) values (:'kio', :'galle', 'compra', 10, 50, 'web', :'duo');
insert into movements(business_id, product_id, type, quantity, unit_price, source, created_by) values (:'kio', :'galle', 'compra', 5, 50, 'web', :'duo');
insert into movements(business_id, product_id, type, quantity, source, created_by) values (:'kio', :'galle', 'venta', 2, 'web', :'duo');
insert into movements(business_id, product_id, type, quantity, source, created_by) values (:'kio', :'galle', 'ajuste', -1, 'web', :'duo');
select t.ok((select stock from products where id = :'galle') = 12, 'en el kiosco (aun con Pedidos) compra, venta y ajuste sueltos siguen andando');

select register_document(:'kio', 'ticket', jsonb_build_array(jsonb_build_object('product_id', :'galle', 'quantity', 1)));
select t.ok((select stock from products where id = :'galle') = 11, 'en el kiosco con Pedidos el ticket de mostrador sigue andando');

-- Permisos: el vendedor no repone ni ajusta por la API
:as_ven
select t.fails($$insert into movements(business_id, product_id, type, quantity, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c2', '20000000-0000-0000-0000-0000000000c3', 'ajuste', -1, 'web', 'x')$$,
  'permiso', 'el vendedor no ajusta stock');
select t.fails($$insert into movements(business_id, product_id, type, quantity, unit_price, source, created_by)
  values ('10000000-0000-0000-0000-0000000000c2', '20000000-0000-0000-0000-0000000000c3', 'compra', 1, 50, 'web', 'x')$$,
  'permiso', 'el vendedor no repone stock');
reset role;
select 'PASARON las pruebas de la 011';
