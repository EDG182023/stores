-- =====================================================================
--  StockFácil · Migración 006: cabecera de entrega en los pedidos
--  A quién se le entrega, cómo contactarlo, dónde y cuándo.
--  Requiere la 003 (pedidos). Se puede correr más de una vez.
--
--  Campos (todos opcionales; se pide como mínimo el destinatario en el panel):
--    party            → cliente / destinatario (ya existía)
--    contact          → teléfono o contacto de quien recibe
--    delivery_address → dirección de entrega
--    delivery_date    → fecha de entrega
--    note             → observaciones (ya existía)
-- =====================================================================

alter table public.documents
  add column if not exists contact          text,
  add column if not exists delivery_address text,
  add column if not exists delivery_date    date;

-- Normaliza los datos de cabecera que llegan del panel, el bot o el asistente
create or replace function public._order_header_value(h jsonb, k text)
returns text language sql immutable as $$
  select nullif(trim(h->>k), '')
$$;

-- Crea un pedido con su cabecera de entrega en una sola operación.
-- p_header: {party, contact, delivery_address, delivery_date (AAAA-MM-DD), note}
create or replace function public.create_order(
  p_business uuid, p_lines jsonb, p_header jsonb default '{}'::jsonb,
  p_source text default 'web', p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  h   jsonb := coalesce(p_header, '{}'::jsonb);
  res jsonb;
  dd  date;
begin
  begin
    dd := public._order_header_value(h, 'delivery_date')::date;
  exception when others then
    raise exception 'Fecha de entrega inválida';
  end;
  res := public.register_document(p_business, 'pedido', p_lines,
                                  public._order_header_value(h, 'party'), null,
                                  public._order_header_value(h, 'note'), p_source, p_user);
  update public.documents
     set contact          = public._order_header_value(h, 'contact'),
         delivery_address = public._order_header_value(h, 'delivery_address'),
         delivery_date    = dd
   where id = (res->>'document_id')::uuid;
  return res;
end $$;

-- Corrige la cabecera de un pedido que todavía no se despachó.
-- Sólo cambia las claves que vienen en p_header (una clave con "" la borra).
create or replace function public.set_order_header(p_document uuid, p_header jsonb, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  h   jsonb := coalesce(p_header, '{}'::jsonb);
  dd  date;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  if not (public.has_perm(d.business_id, 'pedidos', uid) or public.has_perm(d.business_id, 'deposito', uid)) then
    raise exception 'No tenés permiso para modificar pedidos';
  end if;
  if d.status in ('despachado', 'anulado') then
    raise exception 'El pedido ya está %: no se puede modificar', d.status;
  end if;
  if h ? 'delivery_date' then
    begin
      dd := public._order_header_value(h, 'delivery_date')::date;
    exception when others then
      raise exception 'Fecha de entrega inválida';
    end;
  end if;

  update public.documents set
    party            = case when h ? 'party'            then public._order_header_value(h, 'party')            else party end,
    contact          = case when h ? 'contact'          then public._order_header_value(h, 'contact')          else contact end,
    delivery_address = case when h ? 'delivery_address' then public._order_header_value(h, 'delivery_address') else delivery_address end,
    delivery_date    = case when h ? 'delivery_date'    then dd                                                 else delivery_date end,
    note             = case when h ? 'note'             then public._order_header_value(h, 'note')             else note end
  where id = d.id
  returning * into d;

  return jsonb_build_object('document_id', d.id, 'number', d.number, 'party', d.party, 'contact', d.contact,
                            'delivery_address', d.delivery_address, 'delivery_date', d.delivery_date, 'note', d.note);
end $$;

-- Sugerencias de destinatarios: los clientes de pedidos anteriores con su último contacto y dirección.
-- Así no hace falta un "alta de clientes": se reutiliza lo que ya se cargó.
create or replace function public.order_recipients(p_business uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
begin
  if public.member_role(p_business, uid) is null then raise exception 'Sin acceso'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('party', x.party, 'contact', x.contact, 'delivery_address', x.delivery_address)
                     order by x.created_at desc)
      from (select * from (
              select distinct on (lower(d.party)) d.party, d.contact, d.delivery_address, d.created_at
                from public.documents d
               where d.business_id = p_business and d.type = 'pedido' and d.party is not null
               order by lower(d.party), d.created_at desc) u
             order by u.created_at desc limit 300) x), '[]'::jsonb);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'create_order(uuid,jsonb,jsonb,text,uuid)', 'set_order_header(uuid,jsonb,uuid)',
    'order_recipients(uuid,uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  execute 'revoke execute on function public._order_header_value(jsonb,text) from public, anon';
end $$;
