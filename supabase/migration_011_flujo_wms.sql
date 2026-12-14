-- =====================================================================
--  StockFácil · Migración 011: el stock se mueve por su flujo
--  Correr DESPUÉS de migration_008. Se puede correr más de una vez.
--
--  Hasta ahora cualquier pantalla (Productos, Movimientos), el bot, el
--  asistente o el conector MCP podían meter o sacar stock con un movimiento
--  "suelto" (sin documento), salteando Recepción y Pedidos. En un negocio
--  con depósito eso rompe las reglas: lo reservado en pedidos se vende por
--  otro lado, entra mercadería sin remito ni posición, y los ajustes no
--  dicen por qué ni dónde.
--
--  Reglas (para movimientos sin documento; los que crean Recepción,
--  Pedidos/despacho y Conteos traen documento y no cambian).
--  Dependen del rubro y de los módulos prendidos:
--    · Recepciones prendido: no hay "compra" suelta. La mercadería entra
--      por Recepción. Excepción: el stock inicial de un producto nuevo
--      (todavía sin ningún movimiento).
--    · Rubro estructurado (industria / depósito): no hay "venta" suelta ni
--      ticket de mostrador. Sale siempre por un pedido. Los rubros no
--      estructurados (kiosco, ropa, tienda) venden suelto aunque usen Pedidos.
--    · Rubro estructurado o módulos de control de stock (ubicaciones, lotes,
--      series, recepciones, conteos): el ajuste lleva motivo, y con
--      Ubicaciones, también la posición.
--    · Siempre: quien carga desde el panel tiene que tener el permiso
--      (reponer, vender o ajustar). El bot y el asistente ya lo controlan.
--  El comercio simple (sin esos módulos) sigue igual que antes.
-- =====================================================================

do $$
begin
  if to_regprocedure('public.has_perm(uuid,text,uuid)') is null
     or to_regprocedure('public.module_enabled(uuid,text)') is null then
    raise exception 'Primero corré las migraciones 003 a 008';
  end if;
end $$;

-- Rubros estructurados: la salida es siempre por pedido
create or replace function public.structured_business(bid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select rubro in ('industria') from public.businesses where id = bid), false);
$$;

create or replace function public.movements_flow_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  t text := new.type::text;
  depot boolean;
  perm text;
  pname text;
begin
  -- En un rubro estructurado no hay ticket de mostrador: la venta sale por pedido
  if t = 'venta' and public.structured_business(new.business_id)
     and (new.document_id is null or exists (select 1 from public.documents where id = new.document_id and type = 'ticket')) then
    raise exception 'En este rubro la mercadería sale por un pedido (Preparación → Pedidos), no hay venta de mostrador.';
  end if;

  -- Lo que viene de un documento (recepción, pedido, conteo) ya siguió su flujo
  if new.document_id is not null or t not in ('compra','venta','ajuste') then
    return new;
  end if;

  -- Permiso de quien lo carga desde el panel (el servidor entra sin usuario y controla por su lado)
  perm := case t when 'compra' then 'reponer' when 'venta' then 'vender' else 'ajustar' end;
  if auth.uid() is not null and not public.has_perm(new.business_id, perm, auth.uid()) then
    raise exception 'No tenés permiso para registrar este movimiento (%).', t;
  end if;

  if t = 'compra' and public.module_enabled(new.business_id, 'recepciones')
     and exists (select 1 from public.movements where product_id = new.product_id) then
    raise exception 'Con Recepción activa, la mercadería entra por Recepción → Recibir mercadería (proveedor, remito y posición).';
  end if;

  if t = 'ajuste' then
    -- Pedidos solo no cuenta: un kiosco que toma pedidos sigue siendo un comercio simple
    depot := public.structured_business(new.business_id) or (select coalesce(modules && array['ubicaciones','lotes','series','recepciones','auditoria'], false)
                from public.businesses where id = new.business_id);
    if depot then
      if nullif(trim(coalesce(new.note, '')), '') is null then
        raise exception 'Indicá el motivo del ajuste (rotura, vencido, faltante, error de carga…).';
      end if;
      if public.module_enabled(new.business_id, 'ubicaciones') and new.location_id is null then
        select name into pname from public.products where id = new.product_id;
        raise exception 'Indicá en qué posición está el ajuste de "%". Para revisar todo un sector usá Depósito → Conteos.', coalesce(pname, 'producto');
      end if;
    end if;
  end if;
  return new;
end $$;

-- Corre antes que movements_bi (el que actualiza el stock): los disparadores van por orden alfabético
drop trigger if exists movements_a_flow_guard on public.movements;
create trigger movements_a_flow_guard before insert on public.movements
  for each row execute function public.movements_flow_guard();
