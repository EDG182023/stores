-- =====================================================================
--  Pruebas de la migración 003 (correr con supabase/tests/run_tests.sh
--  o en una base de prueba: NUNCA en producción, crea datos de prueba)
-- =====================================================================
\set ON_ERROR_STOP on
create schema t;
grant usage on schema t to authenticated, anon;
create function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALLÓ: %', msg; end if;
  raise notice 'ok  %', msg;
end $$;
create function t.fails(sql text, pattern text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if sqlerrm ~* pattern then raise notice 'ok  % (%)', msg, sqlerrm; return; end if;
    raise exception 'FALLÓ: % -> error inesperado: %', msg, sqlerrm;
  end;
  raise exception 'FALLÓ: % -> no dio error', msg;
end $$;
-- Cuenta filas que ve el usuario actual (respeta RLS)
create function t.cnt(sql text) returns bigint language plpgsql as $$
declare n bigint; begin execute 'select count(*) from (' || sql || ') x' into n; return n; end $$;
-- Invariante: stock total = suma de existencias detalladas
create function t.invariant() returns void language plpgsql security definer as $$
declare bad int;
begin
  select count(*) into bad from public.products p
   where p.stock <> coalesce((select sum(quantity) from public.stock_items s where s.product_id = p.id), 0);
  perform t.ok(bad = 0, 'stock total = suma de existencias (' || bad || ' distintos)');
end $$;
grant execute on all functions in schema t to authenticated, anon;

\set ana   '00000000-0000-0000-0000-00000000000a'
\set beto  '00000000-0000-0000-0000-00000000000b'
\set caro  '00000000-0000-0000-0000-00000000000c'
\set biz   '10000000-0000-0000-0000-00000000000a'
\set remera '20000000-0000-0000-0000-000000000001'
\set as_ana  'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-00000000000a","email":"duena@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_beto 'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-00000000000b","email":"vendedor@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_caro 'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-00000000000c","email":"caro@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_server 'reset role; select set_config(''request.jwt.claims'', ''{"role":"service_role"}'', false);'

-- ---------- 1. Migración de datos existentes ----------
select t.ok((select rubro = 'tienda' and plan = 'basico' and 'caja' = any(modules) and not ('lotes' = any(modules))
               from businesses where id = :'biz'), 'negocio existente queda como Tienda básica');
select t.ok((select role = 'dueno' and email = 'duena@test.com' from business_members
               where business_id = :'biz' and user_id = :'ana'), 'el dueño queda como miembro dueño');
select t.ok((select s.quantity = 7 and l.code = 'GENERAL' from stock_items s join locations l on l.id = s.location_id
               where s.product_id = :'remera'), 'stock existente pasa a la ubicación General');
select t.ok((select user_id = :'ana'::uuid from telegram_links where chat_id = 111), 'Telegram existente queda a nombre del dueño');
select t.invariant();

-- ---------- 2. Dueño ----------
:as_ana
select t.ok((my_access(:'biz')->>'role') = 'dueno', 'my_access: rol dueño');
select t.ok((my_access(:'biz')->'perms') ? 'ver_costos', 'el dueño ve costos');
select t.fails('select api_key from businesses', 'permission denied', 'la API key no se lee directo');
select t.ok(length(get_api_key(:'biz')) > 10, 'get_api_key funciona para el dueño');
select t.fails($$update businesses set plan = 'industrial'$$, 'permission denied', 'el dueño no puede cambiarse el plan');
select t.fails($$select set_business_plan('10000000-0000-0000-0000-00000000000a', 'industrial')$$, 'administrador', 'set_business_plan sólo admin');

-- deshacer un movimiento viejo (sin asignaciones) mantiene todo coherente
delete from movements where id = '30000000-0000-0000-0000-000000000002';
select t.ok((select stock from products where id = :'remera') = 10, 'deshacer venta vieja devuelve stock');
select t.invariant();

-- Crear negocios por rubro
insert into businesses(owner_id, name, rubro) values (:'ana', 'Ropa Ana', 'ropa');
select t.ok((select 'variantes' = any(modules) and not ('codigo_barras' = any(modules)) from businesses where name = 'Ropa Ana'),
            'rubro Ropa prende variantes');
select t.ok((select role from business_members m join businesses b on b.id = m.business_id where b.name = 'Ropa Ana') = 'dueno',
            'al crear un negocio el creador queda como dueño');
insert into businesses(owner_id, name, rubro, modules) values (:'ana', 'Depo Ana', 'industria', '{lotes,pedidos,caja}');
select t.ok((select plan = 'basico' and not ('lotes' = any(modules)) and 'stock' = any(modules) and 'ventas' = any(modules)
               from businesses where name = 'Depo Ana'), 'sin admin, industria queda básico y sin módulos industriales');
update businesses set modules = '{caja}' where id = :'biz';
select t.ok((select modules @> '{stock,ventas,caja}' and not ('asistente' = any(modules)) from businesses where id = :'biz'),
            'stock y ventas no se pueden apagar; el resto sí');
update businesses set modules = '{stock,ventas,reposicion,caja,multiusuario,codigo_barras,asistente,variantes}' where id = :'biz';

-- ---------- 3. Usuarios ----------
select t.ok((invite_member(:'biz', 'Vendedor@Test.com', 'vendedor')->>'status') = 'agregado', 'invitar a alguien con cuenta lo agrega');
select t.ok((invite_member(:'biz', 'caro@test.com', 'vendedor')->>'status') = 'invitado', 'invitar a alguien sin cuenta queda pendiente');
select t.fails($$select invite_member('10000000-0000-0000-0000-00000000000a', 'x@test.com', 'deposito')$$, 'industrial', 'rol depósito sólo en industrial');
select t.fails($$delete from business_members where user_id = '00000000-0000-0000-0000-00000000000a' and business_id = '10000000-0000-0000-0000-00000000000a'$$,
               'al menos un dueño', 'no se puede quitar el último dueño');

-- ---------- 4. Vendedor ----------
:as_beto
select t.ok((my_access(:'biz')->>'role') = 'vendedor', 'my_access: rol vendedor');
select t.ok(not ((my_access(:'biz')->'perms') ? 'ver_costos'), 'el vendedor no ve costos');
select t.ok(t.cnt('select id from businesses') = 1, 'el vendedor ve sólo su negocio');
select t.ok(t.cnt('select * from products') = 0, 'el vendedor no lee la tabla de productos (costos)');
select t.ok(t.cnt('select * from catalog') = 1, 'el vendedor ve el catálogo');
select t.fails('select unit_cost from catalog', 'does not exist', 'el catálogo no tiene costos');
select t.fails($$insert into movements(business_id, product_id, type, quantity) values ('10000000-0000-0000-0000-00000000000a','20000000-0000-0000-0000-000000000001','venta',1)$$,
               'row-level security|inexistente', 'el vendedor no inserta movimientos directo');
select t.fails($$select get_dashboard('10000000-0000-0000-0000-00000000000a')$$, 'sin acceso', 'el vendedor no ve el dashboard');
select t.ok(t.cnt('select * from movements') = 0, 'el vendedor no ve movimientos con costos');
update businesses set name = 'hack' where id = :'biz';
select t.ok((select name from businesses where id = :'biz') = 'Tienda Ana', 'el vendedor no edita el negocio');

select register_document(:'biz', 'ticket', jsonb_build_array(jsonb_build_object('product_id', :'remera', 'quantity', 2)),
                         null, 'efectivo') as tk \gset
select t.ok((:'tk'::jsonb->>'total')::numeric = 19000, 'ticket del vendedor usa el precio de lista');
select t.ok(((my_day(:'biz'))->>'tickets')::int = 1 and ((my_day(:'biz'))->>'total')::numeric = 19000, 'mis ventas de hoy');
select t.ok(t.cnt('select * from document_lines') = 1, 'el vendedor ve las líneas de su ticket');
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a', 'compra', '[{"product_id":"20000000-0000-0000-0000-000000000001","quantity":1}]')$$,
               'permiso', 'el vendedor no repone sin permiso');
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a', 'ticket', '[{"product_id":"20000000-0000-0000-0000-000000000001","quantity":100}]')$$,
               'insuficiente', 'no se vende más de lo que hay');
select t.ok((select stock from catalog where id = :'remera') = 8, 'un ticket fallido no deja nada a medias');
select void_document((:'tk'::jsonb->>'document_id')::uuid);
select t.ok((select stock from catalog where id = :'remera') = 10, 'el vendedor anula su ticket del día y vuelve el stock');
select t.fails(format('select void_document(%L)', :'tk'::jsonb->>'document_id'), 'anulado', 'no se anula dos veces');
select t.fails($$select set_business_plan('10000000-0000-0000-0000-00000000000a','industrial')$$, 'administrador', 'el vendedor no cambia el plan');
select t.fails($$select invite_member('10000000-0000-0000-0000-00000000000a','z@test.com','vendedor')$$, 'dueño', 'el vendedor no invita');
select t.ok(t.cnt('select * from audit_log') = 0, 'el vendedor no ve la auditoría');

-- Vendedor: ticket ajeno no lo puede anular
:as_ana
select register_document(:'biz', 'ticket', jsonb_build_array(jsonb_build_object('product_id', :'remera', 'quantity', 1, 'unit_price', 9000))) as tk2 \gset
select t.fails($$delete from movements where type = 'venta'$$, 'anulalo completo', 'no se borra una línea suelta de un ticket');
:as_beto
select t.fails(format('select void_document(%L)', :'tk2'::jsonb->>'document_id'), 'inexistente|tus ventas', 'el vendedor no anula tickets ajenos');

-- Dueño permite reponer al vendedor
:as_ana
update businesses set settings = settings || '{"vendedor_puede_reponer": true}' where id = :'biz';
:as_beto
select t.ok((register_document(:'biz', 'compra', jsonb_build_array(jsonb_build_object('product_id', :'remera', 'quantity', 5, 'unit_price', 6000)))->>'total')::numeric = 30000,
            'con el permiso, el vendedor repone');

-- Telegram por persona
insert into link_codes(code, business_id) values ('BETO1234', :'biz');
select t.ok((select user_id from link_codes where code = 'BETO1234') = :'beto'::uuid, 'el código de Telegram queda a nombre del vendedor');
select t.ok(t.cnt('select * from telegram_links') = 0, 'el vendedor no ve el Telegram del dueño');

-- Invitación pendiente
:as_server
insert into auth.users(id, email) values (:'caro', 'caro@test.com');
:as_caro
select t.ok(accept_invites() = 1, 'al entrar se aceptan las invitaciones pendientes');
select t.ok((my_access(:'biz')->>'role') = 'vendedor', 'la invitada queda como vendedora');

-- ---------- 5. Variantes y reposición ----------
:as_ana
insert into products(id, business_id, name, is_group) values ('20000000-0000-0000-0000-000000000010', :'biz', 'Jean recto', true);
insert into products(id, business_id, name, parent_id, attributes, unit_cost, sale_price, min_stock) values
  ('20000000-0000-0000-0000-000000000011', :'biz', 'Jean recto · 40', '20000000-0000-0000-0000-000000000010', '{"talle":"40"}', 10000, 20000, 2),
  ('20000000-0000-0000-0000-000000000012', :'biz', 'Jean recto · 42', '20000000-0000-0000-0000-000000000010', '{"talle":"42"}', 10000, 20000, 2);
select t.fails($$insert into movements(business_id, product_id, type, quantity) values ('10000000-0000-0000-0000-00000000000a','20000000-0000-0000-0000-000000000010','compra',1)$$,
               'variantes', 'no se mueve stock del modelo, sólo de las variantes');
select t.ok(jsonb_array_length(replenishment_list(:'biz')) = 2, 'reposición sugiere las variantes sin stock');
select t.ok((replenishment_list(:'biz')->0->>'suggested')::numeric = 4, 'sugerido = doble del mínimo menos el stock');
select t.ok(jsonb_array_length(get_dashboard(:'biz')->'bajo_stock') = 2, 'el dashboard no lista el modelo como stock bajo');

-- ---------- 6. Nivel industrial ----------
:as_server
insert into platform_admins(user_id) values (:'ana');
:as_ana
select set_business_plan(:'biz', 'industrial');
update businesses set modules = modules || '{ubicaciones,lotes,series,recepciones,pedidos,auditoria,notificaciones}' where id = :'biz';
select t.ok((select modules @> '{ubicaciones,lotes,series,recepciones,pedidos,auditoria,notificaciones}' from businesses where id = :'biz'),
            'el admin habilita el plan industrial y sus módulos');
select t.ok((invite_member(:'biz', 'deposito@test.com', 'deposito')->>'status') = 'invitado', 'en industrial se puede invitar al depósito');

insert into locations(id, business_id, code, name) values
  ('40000000-0000-0000-0000-000000000001', :'biz', 'A-01', 'Estante A1'),
  ('40000000-0000-0000-0000-000000000002', :'biz', 'B-01', 'Estante B1');
insert into products(id, business_id, name, unit, track_lot, track_expiry, unit_cost, sale_price, min_stock) values
  ('20000000-0000-0000-0000-000000000020', :'biz', 'Leche 1L', 'u', true, true, 800, 1200, 5);
insert into products(id, business_id, name, track_serial, unit_cost, sale_price) values
  ('20000000-0000-0000-0000-000000000030', :'biz', 'Taladro', true, 50000, 90000);

select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','recepcion','[{"product_id":"20000000-0000-0000-0000-000000000020","quantity":10}]')$$,
               'lote', 'con lotes prendido, la recepción pide el lote');
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','recepcion','[{"product_id":"20000000-0000-0000-0000-000000000020","quantity":10,"lot":"L1"}]')$$,
               'vencimiento', 'y el vencimiento');
select register_document(:'biz', 'recepcion', '[
  {"product_id":"20000000-0000-0000-0000-000000000020","quantity":10,"lot":"L1","expires_on":"2030-01-10","location_id":"40000000-0000-0000-0000-000000000001"},
  {"product_id":"20000000-0000-0000-0000-000000000020","quantity":5,"lot":"L2","expires_on":"2029-12-20","location_id":"40000000-0000-0000-0000-000000000002"}
]'::jsonb, 'Lácteos SA');
select t.ok((select stock from products where id = '20000000-0000-0000-0000-000000000020') = 15, 'recepción suma al total');
select t.invariant();

-- FEFO: la venta sale primero del lote que vence antes
select register_document(:'biz', 'ticket', '[{"product_id":"20000000-0000-0000-0000-000000000020","quantity":7}]'::jsonb) as tk3 \gset
select t.ok((select quantity from stock_items where lot = 'L2') = 0 and (select quantity from stock_items where lot = 'L1') = 8,
            'FEFO: salen 5 del L2 (vence antes) y 2 del L1');
select void_document((:'tk3'::jsonb->>'document_id')::uuid);
select t.ok((select quantity from stock_items where lot = 'L2') = 5 and (select quantity from stock_items where lot = 'L1') = 10,
            'anular devuelve a los mismos lotes y ubicaciones');
select t.invariant();

-- Transferencia entre ubicaciones
insert into movements(business_id, product_id, type, quantity, location_id, to_location_id, lot)
values (:'biz', '20000000-0000-0000-0000-000000000020', 'transferencia', 3,
        '40000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', 'L1');
select t.ok((select quantity from stock_items where lot = 'L1' and location_id = '40000000-0000-0000-0000-000000000002') = 3
            and (select stock from products where id = '20000000-0000-0000-0000-000000000020') = 15,
            'transferencia mueve entre ubicaciones sin cambiar el total');
:as_server
select t.fails($$select transfer_stock('10000000-0000-0000-0000-00000000000a','20000000-0000-0000-0000-000000000020',1,'40000000-0000-0000-0000-000000000002', null, null, null, '00000000-0000-0000-0000-00000000000b')$$,
               'permiso', 'el vendedor no transfiere');
:as_ana
select transfer_stock(:'biz', '20000000-0000-0000-0000-000000000020', 1, '40000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', 'L1');
select transfer_stock(:'biz', '20000000-0000-0000-0000-000000000020', 1, '40000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', 'L1');
select t.ok((select quantity from stock_items where lot = 'L1' and location_id = '40000000-0000-0000-0000-000000000002') = 3, 'transfer_stock ida y vuelta');
select t.fails($$insert into movements(business_id, product_id, type, quantity, location_id, to_location_id) values ('10000000-0000-0000-0000-00000000000a','20000000-0000-0000-0000-000000000020','transferencia',50,'40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002')$$,
               'no hay suficiente', 'no se transfiere más de lo que hay en la ubicación');
select t.invariant();

-- Series
select register_document(:'biz', 'recepcion', '[{"product_id":"20000000-0000-0000-0000-000000000030","quantity":1,"serial":"SN-1"},
                                                {"product_id":"20000000-0000-0000-0000-000000000030","quantity":1,"serial":"SN-2"}]'::jsonb);
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','recepcion','[{"product_id":"20000000-0000-0000-0000-000000000030","quantity":1,"serial":"SN-1"}]')$$,
               'ya está en stock', 'no se repite un número de serie');
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','recepcion','[{"product_id":"20000000-0000-0000-0000-000000000030","quantity":2,"serial":"SN-9"}]')$$,
               'de a 1', 'con serie se carga de a una unidad');
select register_document(:'biz', 'ticket', '[{"product_id":"20000000-0000-0000-0000-000000000030","quantity":1,"serial":"SN-2"}]'::jsonb);
select t.ok((select quantity from stock_items where serial = 'SN-2') = 0 and (select quantity from stock_items where serial = 'SN-1') = 1,
            'la venta descuenta la serie indicada');

-- Pedidos y picking
select register_document(:'biz', 'pedido', '[{"product_id":"20000000-0000-0000-0000-000000000020","quantity":6}]'::jsonb, 'Almacén Don Pepe') as ped \gset
select t.ok((select committed from catalog where id = '20000000-0000-0000-0000-000000000020') = 6, 'el pedido compromete stock');
select t.ok((select stock from products where id = '20000000-0000-0000-0000-000000000020') = 15, 'el pedido abierto no descuenta todavía');
select picking_list((:'ped'::jsonb->>'document_id')::uuid) as pk \gset
select t.ok((:'pk'::jsonb->'lines'->0->'from'->0->>'lot') = 'L2' and (:'pk'::jsonb->'lines'->0->'from'->0->>'quantity')::numeric = 5,
            'picking sugiere primero el lote que vence antes');
select set_line_picked((:'pk'::jsonb->'lines'->0->>'line_id')::uuid, 4);
select t.ok((select status from documents where id = (:'ped'::jsonb->>'document_id')::uuid) = 'preparando', 'al tildar pasa a preparando');
select t.ok((dispatch_order((:'ped'::jsonb->>'document_id')::uuid)->>'lines')::int = 1, 'despachar genera la venta');
select t.ok((select stock from products where id = '20000000-0000-0000-0000-000000000020') = 11, 'se despacha lo preparado (4)');
select t.ok((select committed from catalog where id = '20000000-0000-0000-0000-000000000020') = 0, 'despachado libera lo comprometido');
select t.fails(format('select dispatch_order(%L)', :'ped'::jsonb->>'document_id'), 'despachado', 'no se despacha dos veces');
select t.invariant();

-- Conteo de inventario
select start_count(:'biz', '40000000-0000-0000-0000-000000000001') as cnt \gset
select t.ok((:'cnt'::jsonb->>'lines')::int >= 1, 'el conteo arranca con lo que figura en la ubicación');
select set_counted(l.id, l.expected - 2) from document_lines l
 where l.document_id = (:'cnt'::jsonb->>'document_id')::uuid and l.lot = 'L1';
select t.ok((close_count((:'cnt'::jsonb->>'document_id')::uuid)->>'ajustes')::int = 1, 'cerrar el conteo ajusta las diferencias');
select t.ok((select stock from products where id = '20000000-0000-0000-0000-000000000020') = 9, 'el ajuste del conteo baja el total');
select t.invariant();

-- Notificaciones y auditoría
select t.ok(refresh_notifications(:'biz') >= 0, 'refresh_notifications corre');
reset role;
update stock_items set expires_on = current_date + 5 where lot = 'L1';
:as_ana
select t.ok(refresh_notifications(:'biz') >= 1, 'avisa vencimientos próximos');
select t.ok(refresh_notifications(:'biz') = 0, 'no repite el mismo aviso');
select register_document(:'biz', 'ticket', '[{"product_id":"20000000-0000-0000-0000-000000000020","quantity":5}]'::jsonb);
select t.ok(exists (select 1 from notifications where kind = 'stock_bajo'), 'avisa stock bajo al vender');
select t.ok(t.cnt('select * from audit_log where table_name = ''products'' and action = ''insert''') >= 3, 'la auditoría registra altas de productos');
update products set sale_price = 1300 where id = '20000000-0000-0000-0000-000000000020';
select t.ok((select changes ? 'sale_price' from audit_log where table_name = 'products' and action = 'update' order by id desc limit 1),
            'la auditoría guarda qué cambió');
select t.invariant();

-- ---------- 7. Servidor (service role) y anónimos ----------
:as_server
select t.ok((register_document(:'biz', 'ticket', '[{"product_id":"20000000-0000-0000-0000-000000000001","quantity":1}]'::jsonb,
                               null, null, null, 'telegram', :'beto')->>'total')::numeric = 9500,
            'el servidor registra a nombre del vendedor (Telegram)');
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','ticket','[{"product_id":"20000000-0000-0000-0000-000000000001","quantity":1}]')$$,
               'falta el usuario', 'sin sesión ni usuario no se registra nada');
set role anon;
select t.fails($$select register_document('10000000-0000-0000-0000-00000000000a','ticket','[]')$$, 'permission denied', 'anónimo no ejecuta funciones');
select t.fails('select * from catalog', 'permission denied', 'anónimo no ve el catálogo');
reset role;
select t.invariant();
-- Borrar un negocio entero (con tickets, lotes y conteos) funciona
delete from businesses where id = :'biz';
select t.ok(not exists (select 1 from movements where business_id = :'biz'), 'se puede borrar un negocio con toda su historia');
\echo '==== TODAS LAS PRUEBAS PASARON ===='
