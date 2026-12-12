-- Datos "de antes" (estado de schema.sql + migration_002) para probar la migración 003
insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'duena@test.com'),
  ('00000000-0000-0000-0000-00000000000b', 'vendedor@test.com');
insert into public.businesses(id, owner_id, name) values
  ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000a', 'Tienda Ana');
insert into public.products(id, business_id, name, unit_cost, sale_price, min_stock) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-00000000000a', 'Remera negra', 5000, 9500, 3);
insert into public.movements(id, business_id, product_id, type, quantity, unit_price) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-000000000001', 'compra', 10, 5000),
  ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-000000000001', 'venta', 3, 0);
insert into public.telegram_links(chat_id, business_id, first_name) values (111, '10000000-0000-0000-0000-00000000000a', 'Ana');
