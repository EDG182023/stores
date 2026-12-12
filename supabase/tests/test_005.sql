-- =====================================================================
--  Pruebas de la migración 005 (planes y suscripción autogestionada).
--  Se corre con supabase/tests/run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set eli   '00000000-0000-0000-0000-0000000000e1'
\set fede  '00000000-0000-0000-0000-0000000000e2'
\set shop  '10000000-0000-0000-0000-0000000000e1'
\set as_eli  'select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000e1","email":"eli@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_anon 'reset role; select set_config(''request.jwt.claims'', ''{"role":"anon"}'', false); set role anon;'
\set as_server 'reset role; select set_config(''request.jwt.claims'', ''{"role":"service_role"}'', false);'

reset role;
insert into auth.users(id, email) values (:'eli','eli@test.com'), (:'fede','fede@test.com');
-- La 004 dio de alta pruebas para negocios viejos: las sacamos para no mezclar
:as_eli
reset role;
insert into businesses(id, owner_id, name, rubro) values (:'shop', :'eli', 'Dietética Eli', 'industria');
set role authenticated;

-- ---------- Prueba gratis: todo habilitado ----------
select t.ok((select status = 'trial' and trial_ends_at = current_date + 14 from subscriptions where business_id = :'shop'),
            'negocio nuevo: 14 días de prueba');
select t.ok((select plan = 'industrial' and 'lotes' = any(modules) and 'pedidos' = any(modules) from businesses where id = :'shop'),
            'en la prueba tiene los módulos industriales de su rubro');
select t.ok(cardinality(entitled_modules(:'shop')) = (select count(*) from modules), 'entitled_modules en prueba = todos');
select t.fails($$update businesses set plan = 'industrial'$$, 'permission denied', 'el dueño sigue sin poder tocar el plan');
select t.fails($$select billing_apply('10000000-0000-0000-0000-0000000000e1', '{"status":"activa"}')$$, 'permission denied', 'billing_apply sólo el servidor');
update plan_prices set price_month = 1;   -- con RLS no afecta ninguna fila
reset role;
select t.ok((select price_month from plan_prices where code = 'emprendedor') = 14900, 'el dueño no puede cambiar precios');

-- ---------- Cotización ----------
:as_anon
select t.ok((quote_subscription('emprendedor')->>'total')::numeric = 14900, 'emprendedor mensual 14.900 (visible sin sesión)');
select t.ok((quote_subscription('comercio', '{lotes}', 2)->>'total')::numeric = 29900 + 9900 + 2*2900, 'comercio + lotes + 2 usuarios');
select t.ok((quote_subscription('comercio', '{}', 0, 'anual')->>'total')::numeric = 299000, 'anual = 10 meses');
select t.ok((quote_subscription('industrial', '{lotes}', 3)->>'total')::numeric = 69900, 'industrial ignora add-ons incluidos y usuarios extra');
select t.ok(quote_subscription('comercio', '{lotes,pedidos,auditoria,ubicaciones}')->'suggest'->>'code' = 'industrial', 'sugiere industrial si sale más barato');
select t.ok(quote_subscription('comercio', '{lotes}')->'suggest' = 'null'::jsonb or quote_subscription('comercio', '{lotes}')->'suggest' is null, 'no sugiere si no conviene');
select t.ok(quote_subscription('comercio', '{inventado}')->'addons' = '[]'::jsonb, 'add-ons desconocidos se ignoran');
select t.fails($$select quote_subscription('gratis')$$, 'Plan inválido', 'plan inexistente');

-- ---------- Suscribe Emprendedor + lotes ----------
:as_server
select billing_apply(:'shop', '{"payer_email":"eli@test.com","requested":{"plan":"emprendedor","addons":["lotes"],"cycle":"mensual","mp_preapproval_id":"pre1"}}');
select t.ok((select status = 'trial' and requested->>'plan' = 'emprendedor' from subscriptions where business_id = :'shop'), 'pendiente de pago no cambia nada');
select billing_apply(:'shop', '{"status":"activa","plan":"emprendedor","addons":["lotes"],"extra_users":0,"cycle":"mensual","amount":24800,"mp_preapproval_id":"pre1","requested":null}');
select t.ok((select plan = 'basico' and 'lotes' = any(modules) and not ('pedidos' = any(modules)) and not ('notificaciones' = any(modules))
               from businesses where id = :'shop'), 'activa: quedan sólo los módulos del plan + add-on');
select t.ok((select requested is null and status = 'activa' from subscriptions where business_id = :'shop'), 'suscripción activa');

-- Tope de usuarios: Emprendedor = 2 (dueña + 1)
:as_eli
select invite_member(:'shop', 'fede@test.com', 'vendedor');
select t.fails($$select invite_member('10000000-0000-0000-0000-0000000000e1', 'otro@test.com', 'vendedor')$$, 'hasta 2 usuarios', 'tope de usuarios del plan');
select t.ok((invite_member(:'shop', 'fede@test.com', 'vendedor')->>'status') is not null, 'reinvitar al mismo no suma');
update businesses set modules = modules || '{pedidos}' where id = :'shop';
select t.ok((select not ('pedidos' = any(modules)) from businesses where id = :'shop'), 'prender un módulo fuera del plan no tiene efecto');

-- Tope de IA: 150 por mes
:as_server
select t.ok((ai_consume(:'shop')->>'allowed')::boolean, 'primer mensaje permitido');
update ai_usage set used = 150 where business_id = :'shop';
select t.ok(not (ai_consume(:'shop')->>'allowed')::boolean, 'mensaje 151 bloqueado');
select billing_apply(:'shop', '{"plan":"comercio","addons":["lotes"]}');
select t.ok((ai_consume(:'shop')->>'allowed')::boolean, 'en comercio sin tope');
:as_eli
select t.ok((invite_member(:'shop', 'otro@test.com', 'vendedor')->>'status') = 'invitado', 'comercio permite más usuarios');

-- ---------- Cobros y estado de cuenta ----------
:as_server
select billing_record_payment(:'shop', 'mp-1', 39800, 'pagado', now(), date_trunc('month', now())::date, current_date + 30);
select billing_record_payment(:'shop', 'mp-1', 39800, 'pagado', now(), date_trunc('month', now())::date, current_date + 30);
select t.ok((select count(*) = 1 from payments where business_id = :'shop' and mp_payment_id = 'mp-1'), 'el mismo aviso dos veces no duplica');
select billing_record_payment(:'shop', 'mp-2', 39800, 'pagado', now(), date_trunc('month', now())::date, current_date + 30);
select t.ok((select count(*) = 2 from payments where business_id = :'shop'), 'dos cobros en el mismo mes no chocan');
select t.ok((select current_period_end = current_date + 30 from subscriptions where business_id = :'shop'), 'el pago extiende el período');
:as_eli
select t.ok(t.cnt('select * from payments') = 2, 'la dueña ve su estado de cuenta');

-- ---------- Vencimientos ----------
:as_server
update subscriptions set current_period_end = current_date - 8 where business_id = :'shop';
select billing_sweep();
select t.ok((select not active and disabled_reason like 'Pago:%' from businesses where id = :'shop'), 'sin pago tras 7 días de gracia: solo lectura');
:as_eli
select t.fails($$insert into products(business_id, name) values ('10000000-0000-0000-0000-0000000000e1', 'X')$$, 'desactivada', 'en solo lectura no se carga nada');
:as_server
select billing_record_payment(:'shop', 'mp-3', 39800, 'pagado', now(), date_trunc('month', now())::date, current_date + 30);
select t.ok((select active and disabled_reason is null from businesses where id = :'shop'), 'al pagar se reactiva sola');
-- Una desactivación del admin no se reactiva con un pago
update businesses set active = false, disabled_reason = 'Fraude' where id = :'shop';
select billing_record_payment(:'shop', 'mp-4', 39800, 'pagado', now(), (date_trunc('month', now()) + interval '1 month')::date, current_date + 60);
select t.ok((select not active from businesses where id = :'shop'), 'la desactivación del admin se respeta');
update businesses set active = true, disabled_reason = null where id = :'shop';
-- Prueba vencida
update subscriptions set status = 'trial', trial_ends_at = current_date - 1 where business_id = :'shop';
select billing_sweep();
select t.ok((select not active and disabled_reason like 'Prueba:%' from businesses where id = :'shop'), 'prueba vencida: solo lectura');

delete from businesses where id = :'shop';
\echo '==== PRUEBAS 005 PASARON ===='
