-- =====================================================================
--  Pruebas de la migración 010 (auditoría detallada: quién pidió cada
--  cambio del asistente y del bot). Se corre con run_tests.sh. NUNCA en producción.
-- =====================================================================
\set ON_ERROR_STOP on
\set duo '00000000-0000-0000-0000-0000000000c1'
\set biz '10000000-0000-0000-0000-0000000000c1'

reset role;
insert into auth.users(id, email) values (:'duo', 'duo10@test.com') on conflict do nothing;
insert into businesses(id, owner_id, name, rubro) values (:'biz', :'duo', 'Negocio 010', 'kiosco');

-- 1. Desde el panel: la persona de la sesión, canal web
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', false);
set role authenticated;
insert into products(business_id, name) values (:'biz', 'Yerba panel');
reset role;
select case when user_id = :'duo' and source = 'web' then 'ok  un alta del panel queda a nombre de la persona, vía web'
            else 'FALLÓ panel: ' || coalesce(source, 'null') end
  from audit_log where business_id = :'biz' and table_name = 'products' and changes->>'name' = 'Yerba panel';

-- 2. El asistente (clave del servidor) a pedido de la persona por Telegram
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select set_config('request.headers', '{"x-sf-user":"00000000-0000-0000-0000-0000000000c1","x-sf-source":"asistente","x-sf-via":"telegram"}', false);
set role service_role;
insert into products(business_id, name) values (:'biz', 'Aceite asistente');
reset role;
select case when user_id is null and source = 'asistente' and on_behalf_of = :'duo' and via = 'telegram'
            then 'ok  lo que hace el asistente queda como asistente, a pedido de quién y por dónde'
            else 'FALLÓ asistente: ' || coalesce(source, 'null') end
  from audit_log where business_id = :'biz' and changes->>'name' = 'Aceite asistente';

-- 3. Un usuario del panel no puede hacerse pasar por el asistente ni por otro
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', false);
select set_config('request.headers', '{"x-sf-user":"00000000-0000-0000-0000-0000000000ff","x-sf-source":"asistente"}', false);
set role authenticated;
insert into products(business_id, name) values (:'biz', 'Falso');
reset role;
select case when source = 'web' and on_behalf_of is null and user_id = :'duo'
            then 'ok  los encabezados del panel se ignoran' else 'FALLÓ se aceptó un encabezado del panel' end
  from audit_log where business_id = :'biz' and changes->>'name' = 'Falso';

-- 4. Sin encabezados, con la clave del servidor: sistema
select set_config('request.headers', '', false);
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
set role service_role;
update products set sale_price = 99 where business_id = :'biz' and name = 'Falso';
reset role;
select case when source = 'sistema' and (changes->'sale_price'->>'despues')::numeric = 99
            then 'ok  sin encabezados queda como sistema' else 'FALLÓ sistema' end
  from audit_log where business_id = :'biz' and action = 'update' order by id desc limit 1;

-- 5. Idempotencia de columnas
select case when count(*) = 3 then 'ok  columnas nuevas' else 'FALLÓ columnas' end
  from information_schema.columns where table_name = 'audit_log' and column_name in ('source','on_behalf_of','via');

select set_config('request.jwt.claims', '', false);
delete from businesses where id = :'biz';
select 'PASARON las pruebas de la 010';
