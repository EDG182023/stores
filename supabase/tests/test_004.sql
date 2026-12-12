-- =====================================================================
--  Pruebas de la migración 004 (administración). Se corre después de test_003
--  con supabase/tests/run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set dora  '00000000-0000-0000-0000-0000000000d1'
\set vale  '00000000-0000-0000-0000-0000000000d2'
\set admin '00000000-0000-0000-0000-0000000000ad'
\set shop  '10000000-0000-0000-0000-0000000000d1'
\set prod  '20000000-0000-0000-0000-0000000000d1'
\set as_dora  'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000d1","email":"dora@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_vale  'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000d2","email":"vale@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_admin 'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000ad","email":"admin@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_server 'reset role; select set_config(''request.jwt.claims'', ''{"role":"service_role"}'', false);'

reset role;
insert into auth.users(id, email) values (:'dora','dora@test.com'), (:'vale','vale@test.com'), (:'admin','admin@test.com');
insert into platform_admins(user_id) values (:'admin');

-- ---------- Alta de negocio: suscripción de prueba ----------
:as_dora
reset role;  -- el id fijo sólo para la prueba (el panel no elige id)
insert into businesses(id, owner_id, name, rubro) values (:'shop', :'dora', 'Kiosco Dora', 'kiosco');
set role authenticated;
insert into products(id, business_id, name, sale_price, unit_cost) values (:'prod', :'shop', 'Alfajor', 1000, 500);
insert into movements(business_id, product_id, type, quantity, unit_cost) values (:'shop', :'prod', 'compra', 20, 500);
select invite_member(:'shop', 'vale@test.com', 'vendedor');
select t.ok((select status = 'trial' and trial_ends_at = current_date + public.trial_days() from subscriptions where business_id = :'shop'),
            'negocio nuevo arranca con suscripción de prueba');
select t.ok((my_access(:'shop')->>'active')::boolean, 'my_access informa tienda activa');
select t.fails($$insert into payments(business_id, period, amount) values ('10000000-0000-0000-0000-0000000000d1', current_date, 1)$$,
               'permission denied', 'el dueño no se carga pagos');
select t.fails($$update subscriptions set status = 'activa'$$, 'permission denied', 'el dueño no cambia su suscripción');
select t.fails($$update businesses set active = true$$, 'permission denied', 'el dueño no se reactiva solo');
select t.fails('select admin_businesses()', 'administrador', 'admin_businesses sólo admin');
select t.fails($$select admin_set_active('10000000-0000-0000-0000-0000000000d1', false)$$, 'administrador', 'desactivar sólo admin');
select t.fails($$select admin_documents('10000000-0000-0000-0000-0000000000d1')$$, 'administrador', 'tickets ajenos sólo admin');
:as_vale
select register_document(:'shop', 'ticket', '[{"product_id":"20000000-0000-0000-0000-0000000000d1","quantity":2}]'::jsonb, null, 'efectivo');
select t.ok(t.cnt('select * from subscriptions') = 0, 'el vendedor no ve la suscripción');
select t.ok(t.cnt('select * from payments') = 0, 'el vendedor no ve el estado de cuenta');

-- ---------- Administrador ----------
:as_admin
select t.ok((select x->>'owner_email' = 'dora@test.com' and (x->>'members')::int = 2 and (x->>'tickets_30d')::int = 1
                    and (x->>'sales_30d')::numeric = 2000
               from jsonb_array_elements(admin_businesses()) x where x->>'id' = :'shop'),
            'el admin ve el negocio con dueño, usuarios y ventas');
select t.ok((select (x->'lines'->0->>'quantity')::numeric = 2 and x->>'created_by_name' is not null
               from jsonb_array_elements(admin_documents(:'shop', 'ticket')) x),
            'el admin ve los tickets con sus líneas y quién los hizo');
select t.ok(jsonb_array_length(admin_audit(:'shop')) > 0, 'el admin ve la auditoría del negocio');
select t.ok(t.cnt($$select * from documents where business_id = '10000000-0000-0000-0000-0000000000d1'$$) = 1, 'el admin lee documentos de cualquier negocio');
select admin_set_subscription(:'shop', 'comercio', 15000, 'ARS', 'activa', 5, null, 'precio lanzamiento', '{asistente}');
select t.ok((select plan = 'comercio' and amount = 15000 and addons = '{asistente}' from subscriptions where business_id = :'shop'),
            'el admin define plan, monto y add-ons');
select t.ok(admin_generate_month() >= 1, 'genera el abono del mes');
select t.ok(admin_generate_month() = 0, 'no duplica el abono del mes');
reset role;
insert into businesses(owner_id, name) values (:'dora', 'Kiosco MP');
update subscriptions set status = 'activa', amount = 9000, mp_preapproval_id = 'pre-1'
 where business_id = (select id from businesses where name = 'Kiosco MP');
:as_admin
select t.ok(admin_generate_month() = 0 and not exists (select 1 from payments p join businesses b on b.id = p.business_id where b.name = 'Kiosco MP'),
            'no genera abono a las suscripciones de Mercado Pago (se cobran solas)');
select t.ok((select (x->>'balance')::numeric = 15000 from jsonb_array_elements(admin_businesses()) x where x->>'id' = :'shop'),
            'el saldo pendiente es el abono');
select admin_add_charge(:'shop', 3000, 'Usuario extra');
select admin_set_payment_status((select id from payments where business_id = :'shop' and concept = 'Abono mensual'), 'pagado', 'transf 123');
select t.ok((select (x->>'balance')::numeric = 3000 from jsonb_array_elements(admin_businesses()) x where x->>'id' = :'shop'),
            'al marcar pagado baja el saldo');
select t.fails($$select admin_set_payment_status(gen_random_uuid(), 'raro')$$, 'inválido', 'estado de pago inválido');
:as_dora
select t.ok(t.cnt('select * from payments') = 2, 'el dueño ve su estado de cuenta');

-- ---------- Desactivar tienda ----------
:as_admin
select admin_set_active(:'shop', false, 'Falta de pago');
:as_dora
select t.ok(not (my_access(:'shop')->>'active')::boolean and my_access(:'shop')->>'disabled_reason' = 'Falta de pago',
            'my_access informa tienda desactivada y el motivo');
select t.ok(t.cnt('select * from products') = 1, 'tienda desactivada: se puede ver');
select t.fails($$insert into products(business_id, name) values ('10000000-0000-0000-0000-0000000000d1', 'Chicle')$$, 'desactivada', 'tienda desactivada: no crea productos');
select t.fails($$update products set sale_price = 1 where id = '20000000-0000-0000-0000-0000000000d1'$$, 'desactivada', 'tienda desactivada: no edita productos');
select t.fails($$select register_document('10000000-0000-0000-0000-0000000000d1','ticket','[{"product_id":"20000000-0000-0000-0000-0000000000d1","quantity":1}]')$$,
               'desactivada', 'tienda desactivada: no vende');
select t.fails($$select invite_member('10000000-0000-0000-0000-0000000000d1', 'otro@test.com', 'vendedor')$$, 'desactivada', 'tienda desactivada: no invita');
:as_server
select t.fails($$select register_document('10000000-0000-0000-0000-0000000000d1','ticket','[{"product_id":"20000000-0000-0000-0000-0000000000d1","quantity":1}]',null,null,null,'telegram','00000000-0000-0000-0000-0000000000d2')$$,
               'desactivada', 'tienda desactivada: el bot tampoco vende');
:as_admin
select admin_set_active(:'shop', true);
:as_vale
select t.ok((register_document(:'shop', 'ticket', '[{"product_id":"20000000-0000-0000-0000-0000000000d1","quantity":1}]'::jsonb)->>'total')::numeric = 1000,
            'reactivada vuelve a vender');
reset role;
select t.invariant();
-- Desactivada y borrada: se borra igual
select admin_set_active(:'shop', false) from (select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000ad","role":"authenticated"}', false)) x;
delete from businesses where id = :'shop';
select t.ok(not exists (select 1 from payments where business_id = :'shop'), 'se puede borrar una tienda desactivada con su historia');
\echo '==== PRUEBAS 004 PASARON ===='
