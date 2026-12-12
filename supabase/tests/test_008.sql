-- =====================================================================
--  Pruebas de la migración 008 (roles por trabajo y picking con
--  responsable). Se corre con run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set duo   '00000000-0000-0000-0000-0000000000a1'
\set enc   '00000000-0000-0000-0000-0000000000a2'
\set op1   '00000000-0000-0000-0000-0000000000a3'
\set op2   '00000000-0000-0000-0000-0000000000a4'
\set ven   '00000000-0000-0000-0000-0000000000a5'
\set dep   '10000000-0000-0000-0000-0000000000a1'
\set kio   '10000000-0000-0000-0000-0000000000a2'
\set yerba '20000000-0000-0000-0000-0000000000a1'
\set as_duo 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a1","email":"duo@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_enc 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a2","email":"enc@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_op1 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a3","email":"op1@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_op2 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a4","email":"op2@test.com","role":"authenticated"}'', false); set role authenticated;'
\set as_ven 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a5","email":"ven@test.com","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'duo','duo@test.com'), (:'enc','enc@test.com'), (:'op1','op1@test.com'),
  (:'op2','op2@test.com'), (:'ven','ven@test.com') on conflict do nothing;
insert into businesses(id, owner_id, name, rubro) values (:'dep', :'duo', 'Depósito Duo', 'industria');
insert into businesses(id, owner_id, name, rubro) values (:'kio', :'duo', 'Kiosco Duo', 'kiosco');
update businesses set modules = modules || '{ubicaciones,pedidos,multiusuario}' where id = :'dep';
update businesses set modules = array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(
         modules, 'ubicaciones'), 'pedidos'), 'lotes'), 'series'), 'recepciones'), 'auditoria') || '{multiusuario}'
 where id = :'kio';
insert into products(id, business_id, name, sale_price) values (:'yerba', :'dep', 'Yerba 1kg', 3000);

-- ---------- Roles ----------
:as_duo
select invite_member(:'dep', 'enc@test.com', 'encargado');
select invite_member(:'dep', 'op1@test.com', 'deposito');
select invite_member(:'dep', 'op2@test.com', 'deposito');
select invite_member(:'dep', 'ven@test.com', 'vendedor');
select t.ok((select count(*) from business_members where business_id = :'dep') = 5, 'el dueño invita encargado, operarios y vendedor');
select t.fails($$select invite_member('10000000-0000-0000-0000-0000000000a2', 'op1@test.com', 'deposito')$$,
               'módulo de depósito', 'sin módulos de depósito no se puede invitar operarios');
select t.fails($$select invite_member('10000000-0000-0000-0000-0000000000a2', 'enc@test.com', 'encargado')$$,
               'módulo de depósito', 'ni encargados');
select invite_member(:'kio', 'ven@test.com', 'vendedor');
select t.fails($$update business_members set role = 'deposito' where business_id = '10000000-0000-0000-0000-0000000000a2' and user_id = '00000000-0000-0000-0000-0000000000a5'$$,
               'módulo de depósito', 'tampoco se puede cambiar el rol a operario');

-- Tareas del operario: el dueño las cambia
update business_members set tasks = '{preparar}' where business_id = :'dep' and user_id = :'op2';
select t.fails($$update business_members set tasks = '{volar}' where business_id = '10000000-0000-0000-0000-0000000000a1' and user_id = '00000000-0000-0000-0000-0000000000a4'$$,
               'check', 'tarea inválida');

-- Permisos
select t.ok(has_perm(:'dep', 'configurar_deposito', :'enc') and has_perm(:'dep', 'ajustar', :'enc')
            and not has_perm(:'dep', 'ver_costos', :'enc') and not has_perm(:'dep', 'usuarios', :'enc')
            and not has_perm(:'dep', 'configurar', :'enc'), 'encargado: depósito y ajustes, sin costos ni usuarios');
select t.ok(has_perm(:'dep', 'reponer', :'op1') and has_perm(:'dep', 'tarea_contar', :'op1')
            and not has_perm(:'dep', 'configurar_deposito', :'op1'), 'operario con todas las tareas');
select t.ok(not has_perm(:'dep', 'reponer', :'op2') and has_perm(:'dep', 'tarea_preparar', :'op2')
            and not has_perm(:'dep', 'tarea_recibir', :'op2'), 'operario sin "recibir" no registra recepciones');
select t.ok(has_perm(:'dep', 'tarea_recibir', :'duo') and has_perm(:'dep', 'configurar_deposito', :'duo'), 'el dueño tiene todo');

:as_op2
select t.ok((my_access(:'dep')->>'role') = 'deposito' and (my_access(:'dep')->'tasks') = '["preparar"]'::jsonb,
            'my_access devuelve las tareas');
select t.fails($$select register_document('10000000-0000-0000-0000-0000000000a1', 'compra', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":5}]', 'Prov')$$,
               'permiso', 'operario sin "recibir" no puede cargar compras');
update business_members set tasks = '{recibir,preparar}' where user_id = :'op2';   -- RLS: no actualiza nada
select t.ok((select tasks from business_members where business_id = :'dep' and user_id = :'op2') = '{preparar}', 'el operario no se cambia sus tareas');

-- Posiciones: las crea el encargado, no el operario
:as_enc
insert into locations(business_id, code, name) values (:'dep', 'Z-1', 'Zona Z');
select t.ok((select count(*) from locations where business_id = :'dep' and code = 'Z-1') = 1, 'el encargado crea posiciones');
:as_op1
select t.fails($$insert into locations(business_id, code, name) values ('10000000-0000-0000-0000-0000000000a1', 'Z-2', 'x')$$,
               'row-level security', 'el operario no crea posiciones');

-- ---------- Picking con responsable ----------
:as_duo
select register_document(:'dep', 'pedido', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":3}]', 'Cliente 1') as p1 \gset
select register_document(:'dep', 'pedido', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1}]', 'Cliente 2') as p2 \gset

:as_op1
select t.ok((take_next_order(:'dep')->>'document_id')::uuid = (:'p1'::jsonb->>'document_id')::uuid, 'siguiente pedido: el más viejo');
select t.ok((take_next_order(:'dep')->>'document_id')::uuid = (:'p1'::jsonb->>'document_id')::uuid, 'si ya tengo uno, me devuelve ese');
select t.ok((my_tasks(:'dep')->>'mios')::int = 1 and (my_tasks(:'dep')->>'por_preparar')::int = 1, 'my_tasks cuenta mis pedidos y los libres');

:as_op2
select t.ok((take_next_order(:'dep')->>'document_id')::uuid = (:'p2'::jsonb->>'document_id')::uuid, 'el segundo operario recibe otro pedido');
select t.fails(format('select set_line_picked(%L, 1)', (select id from document_lines where document_id = (:'p1'::jsonb->>'document_id')::uuid)),
               'lo está preparando op1@test.com', 'no puede tocar el pedido de otro');
select t.fails(format('select take_order(%L)', :'p1'::jsonb->>'document_id'), 'lo está preparando', 'ni tomarlo');

:as_ven
select t.fails(format('select set_line_picked(%L, 1)', (select id from document_lines where document_id = (:'p1'::jsonb->>'document_id')::uuid)),
               'lo está preparando', 'el vendedor tampoco');

:as_op1
select set_line_picked((select id from document_lines where document_id = (:'p1'::jsonb->>'document_id')::uuid), 2);
select t.ok((select status = 'preparando' and picker_id = :'op1' and picking_started_at is not null
               from documents where id = (:'p1'::jsonb->>'document_id')::uuid), 'quien lo prepara sigue sin problema');

-- El encargado se lo pasa a otro
:as_enc
select take_order((:'p1'::jsonb->>'document_id')::uuid, :'op2');
select t.ok((select picker_id from documents where id = (:'p1'::jsonb->>'document_id')::uuid) = :'op2', 'el encargado reasigna el pedido');

-- Soltar
:as_op1
select t.fails(format('select release_order(%L)', :'p1'::jsonb->>'document_id'), 'Sólo quien lo prepara', 'no suelta un pedido ajeno');
:as_op2
select release_order((:'p1'::jsonb->>'document_id')::uuid);
select t.ok((select picker_id is null from documents where id = (:'p1'::jsonb->>'document_id')::uuid), 'quien lo prepara lo suelta');

-- Un pedido sin responsable queda a nombre de quien empieza a tomar
:as_op1
select set_line_picked((select id from document_lines where document_id = (:'p1'::jsonb->>'document_id')::uuid), 3);
select t.ok((select picker_id from documents where id = (:'p1'::jsonb->>'document_id')::uuid) = :'op1', 'al tomar mercadería queda a su nombre');

-- Ajenos
reset role;
insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000a9', 'ajeno@test.com') on conflict do nothing;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a9","email":"ajeno@test.com","role":"authenticated"}', false);
set role authenticated;
select t.fails($$select my_tasks('10000000-0000-0000-0000-0000000000a1')$$, 'Sin acceso', 'un ajeno no ve las tareas');
select t.fails($$select take_next_order('10000000-0000-0000-0000-0000000000a1')$$, 'permiso', 'ni toma pedidos');

reset role;
delete from businesses where id in (:'dep', :'kio');
\echo '==== PRUEBAS 008 PASARON ===='
