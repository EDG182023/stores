-- =====================================================================
--  Pruebas de la migración 009 (pedidos de baja y arrepentimiento).
--  Se corre con run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set adm '00000000-0000-0000-0000-0000000000b1'
\set usr '00000000-0000-0000-0000-0000000000b2'
\set as_adm 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'', false); set role authenticated;'
\set as_usr 'reset role; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}'', false); set role authenticated;'

reset role;
insert into auth.users(id, email) values (:'adm','adm@test.com'), (:'usr','usr@test.com') on conflict do nothing;
insert into platform_admins(user_id) values (:'adm') on conflict do nothing;
set role service_role;
insert into service_requests(code, kind, email) values ('BAJA-TEST01', 'baja', 'usr@test.com');
reset role;

:as_usr
select case when count(*) = 0 then 'ok  un usuario común no ve los pedidos' else 'FALLÓ usuario ve pedidos' end from service_requests;
do $$ begin
  insert into service_requests(code, kind, email) values ('X', 'baja', 'x@x.com');
  raise notice 'FALLÓ un usuario común pudo insertar';
exception when insufficient_privilege then raise notice 'ok  un usuario común no puede insertar';
end $$;

:as_adm
select case when count(*) = 1 then 'ok  el administrador ve los pedidos' else 'FALLÓ admin no ve' end from service_requests;
update service_requests set status = 'resuelta', resolved_at = now() where code = 'BAJA-TEST01';
select case when status = 'resuelta' then 'ok  el administrador cierra el pedido' else 'FALLÓ admin no cierra' end from service_requests where code = 'BAJA-TEST01';
do $$ begin
  update service_requests set email = 'otro@x.com';
  raise notice 'FALLÓ el admin pudo cambiar el email';
exception when insufficient_privilege then raise notice 'ok  el email del pedido no se puede cambiar';
end $$;
reset role;
select 'PASARON las pruebas de la 009';
