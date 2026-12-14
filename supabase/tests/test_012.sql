-- =====================================================================
--  Pruebas de la migración 012 (Remarcador con IA).
--  Se corre con run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set duo   '00000000-0000-0000-0000-0000000000d1'
\set otro  '00000000-0000-0000-0000-0000000000d2'
\set kio   '10000000-0000-0000-0000-0000000000d1'
\set ajeno '10000000-0000-0000-0000-0000000000d2'
\set coca  '20000000-0000-0000-0000-0000000000d1'
\set alfa  '20000000-0000-0000-0000-0000000000d2'
\set suyo  '20000000-0000-0000-0000-0000000000d3'
\set lista '40000000-0000-0000-0000-0000000000d1'
\set as_duo 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000d1","email":"duo12@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_otro 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000d2","email":"otro12@test.com","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'duo','duo12@test.com'), (:'otro','otro12@test.com') on conflict do nothing;
insert into businesses(id, owner_id, name, rubro) values (:'kio', :'duo', 'Kiosco 012', 'kiosco'), (:'ajeno', :'otro', 'Ajeno 012', 'kiosco');
insert into products(id, business_id, name, sale_price, unit_cost) values
  (:'coca', :'kio', 'Coca 500 012', 1000, 600), (:'alfa', :'kio', 'Alfajor 012', 500, 250), (:'suyo', :'ajeno', 'Otro 012', 100, 50);
grant usage on schema t to service_role;
grant execute on all functions in schema t to service_role;
insert into price_updates(id, business_id, user_id, supplier) values (:'lista', :'kio', :'duo', 'Distri SA');

-- Sólo el backend (service_role) aplica
:as_duo
select t.ok((select count(*) from price_updates where id = :'lista') = 1, 'el dueño ve sus listas');
select t.fails($$select apply_price_update('40000000-0000-0000-0000-0000000000d1', '[]')$$, 'permission denied', 'el usuario no puede aplicar directo');
select t.fails($$insert into price_updates(business_id) values ('10000000-0000-0000-0000-0000000000d1')$$, 'permission denied', 'el usuario no inserta listas');
:as_otro
select t.ok((select count(*) from price_updates where id = :'lista') = 0, 'otro negocio no ve la lista');

reset role;
set role service_role;
select apply_price_update(:'lista', jsonb_build_array(
  jsonb_build_object('product_id', :'coca', 'new_price', 1200, 'new_cost', 720, 'code', 'CC500'),
  jsonb_build_object('product_id', :'suyo', 'new_price', 1, 'new_cost', 1)));
select t.ok((select sale_price from products where id = :'coca') = 1200, 'aplica el precio nuevo');
select t.ok((select supplier_cost from products where id = :'coca') = 720, 'guarda el costo del proveedor');
select t.ok((select unit_cost from products where id = :'coca') = 600, 'no pisa el costo promedio');
select t.ok((select supplier_code || supplier_name from products where id = :'coca') = 'CC500Distri SA', 'guarda código y proveedor');
select t.ok((select sale_price from products where id = :'suyo') = 100, 'no toca productos de otro negocio');
select t.ok((select status from price_updates where id = :'lista') = 'aplicada', 'queda aplicada');
select t.fails($$select apply_price_update('40000000-0000-0000-0000-0000000000d1', '[]')$$, 'ya fue aplicada', 'no se aplica dos veces');

select undo_price_update(:'lista');
select t.ok((select sale_price from products where id = :'coca') = 1000, 'deshacer vuelve el precio');
select t.ok((select supplier_cost from products where id = :'coca') is null, 'deshacer vuelve el costo del proveedor');
select t.ok((select status from price_updates where id = :'lista') = 'deshecha', 'queda deshecha');

-- Si alguien cambió el precio a mano después, deshacer no lo pisa
insert into price_updates(id, business_id, supplier) values ('40000000-0000-0000-0000-0000000000d2', :'kio', 'Distri SA');
select apply_price_update('40000000-0000-0000-0000-0000000000d2', jsonb_build_array(jsonb_build_object('product_id', :'alfa', 'new_price', 600, 'new_cost', 300)));
update products set sale_price = 650 where id = :'alfa';
select t.ok((undo_price_update('40000000-0000-0000-0000-0000000000d2')->>'restored')::int = 0, 'deshacer saltea lo cambiado a mano');
select t.ok((select sale_price from products where id = :'alfa') = 650, 'el cambio a mano queda');
reset role;
select 'PASARON las pruebas de la 012';
