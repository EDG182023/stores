-- =====================================================================
--  StockFácil · Migración 007: posiciones, picking con recorrido y
--  recepción con ubicación automática.
--  Requiere la 003 (ubicaciones, lotes, pedidos). Se puede correr más de
--  una vez. No depende de la 006.
--
--  Todo tiene un valor por defecto razonable, así que sin configurar nada:
--    · Picking: FEFO si el producto tiene vencimientos, si no FIFO; sólo
--      mercadería disponible y sin vencer; recorrido por zona y código.
--    · Recepción: la mercadería va a donde ya está ese producto; si no hay,
--      a la ubicación General.
--  Las reglas (picking_rules, putaway_rules) son opcionales y cambian eso
--  por categoría o por producto.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. POSICIONES: zona, tipo, estado de la mercadería y orden de recorrido
--    El código de la posición es lo que va en el código de barras.
-- ---------------------------------------------------------------------
alter table public.locations
  add column if not exists zone        text not null default '',
  add column if not exists kind        text not null default 'picking',
  add column if not exists stock_state text not null default 'disponible',
  add column if not exists pick_seq    int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'locations_kind_chk') then
    alter table public.locations add constraint locations_kind_chk
      check (kind in ('picking','reserva','recepcion','despacho'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'locations_stock_state_chk') then
    alter table public.locations add constraint locations_stock_state_chk
      check (stock_state in ('disponible','cuarentena','danado','devolucion'));
  end if;
end $$;

-- Orden "natural" de códigos: A-2 va antes que A-10
create or replace function public._natkey(s text)
returns text language sql immutable as $$
  select coalesce(string_agg(case when r.arr[1] ~ '^[0-9]' then lpad(r.arr[1], 10, '0') else lower(r.arr[1]) end, '' order by r.n), '')
    from regexp_matches(coalesce(s, ''), '([0-9]+|[^0-9]+)', 'g') with ordinality as r(arr, n)
$$;

-- ---------------------------------------------------------------------
-- 2. REGLAS (opcionales)
--    Se aplica la regla del producto; si no hay, la de su categoría; si no,
--    la regla general (sin producto ni categoría); si no, los valores por defecto.
-- ---------------------------------------------------------------------
create table if not exists public.picking_rules (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name        text not null default '',
  priority    int not null default 100,
  category    text,                                   -- null = cualquier categoría
  product_id  uuid references public.products(id) on delete cascade,
  strategy    text not null default 'auto' check (strategy in ('auto','fefo','fifo','lifo')),
  zones       text[] not null default '{}',           -- zonas a buscar primero, en orden
  kinds       text[] not null default '{}',           -- tipos de posición permitidos, en orden ({} = picking y reserva)
  states      text[] not null default '{disponible}', -- estado en que tiene que estar la mercadería
  min_days_to_expiry int,                             -- no tomar lo que vence en menos de N días (null = sólo no vencido)
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists picking_rules_business_idx on public.picking_rules(business_id, priority);

create table if not exists public.putaway_rules (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name        text not null default '',
  priority    int not null default 100,
  category    text,
  product_id  uuid references public.products(id) on delete cascade,
  mode        text not null default 'consolidar' check (mode in ('consolidar','vacia','fija')),
  zone        text,                                   -- buscar sólo en esta zona
  kind        text,                                   -- y en este tipo de posición
  location_id uuid references public.locations(id) on delete cascade, -- modo "fija"
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists putaway_rules_business_idx on public.putaway_rules(business_id, priority);

-- Lo que el preparador ya tomó de cada posición (al escanear). Al despachar,
-- la venta sale exactamente de ahí.
create table if not exists public.pick_confirmations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  line_id     uuid not null references public.document_lines(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete restrict,
  lot         text not null default '',
  serial      text not null default '',
  quantity    numeric(14,3) not null check (quantity > 0),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index if not exists pick_confirmations_line_idx on public.pick_confirmations(line_id);
create index if not exists pick_confirmations_slot_idx on public.pick_confirmations(product_id, location_id);

alter table public.picking_rules      enable row level security;
alter table public.putaway_rules      enable row level security;
alter table public.pick_confirmations enable row level security;

drop policy if exists "picking_rules_select" on public.picking_rules;
drop policy if exists "picking_rules_write"  on public.picking_rules;
create policy "picking_rules_select" on public.picking_rules for select using (public.is_member(business_id));
create policy "picking_rules_write" on public.picking_rules for all
  using (public.has_perm(business_id, 'configurar')) with check (public.has_perm(business_id, 'configurar'));
drop policy if exists "putaway_rules_select" on public.putaway_rules;
drop policy if exists "putaway_rules_write"  on public.putaway_rules;
create policy "putaway_rules_select" on public.putaway_rules for select using (public.is_member(business_id));
create policy "putaway_rules_write" on public.putaway_rules for all
  using (public.has_perm(business_id, 'configurar')) with check (public.has_perm(business_id, 'configurar'));
drop policy if exists "pick_confirmations_select" on public.pick_confirmations;
create policy "pick_confirmations_select" on public.pick_confirmations for select using (public.is_member(business_id));
revoke insert, update, delete on public.pick_confirmations from anon, authenticated;
grant select, insert, update, delete on public.picking_rules, public.putaway_rules to authenticated;
grant select on public.pick_confirmations to authenticated;

-- Tienda desactivada: no se escribe (igual que el resto de las tablas)
do $$
declare t text;
begin
  if exists (select 1 from pg_proc where proname = 'block_inactive_business') then
    foreach t in array array['picking_rules','putaway_rules','pick_confirmations'] loop
      execute format('drop trigger if exists %1$s_inactive on public.%1$I', t);
      execute format('create trigger %1$s_inactive before insert or update or delete on public.%1$I
                      for each row execute function public.block_inactive_business()', t);
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 3. QUÉ REGLA APLICA
-- ---------------------------------------------------------------------
create or replace function public._picking_rule(p_business uuid, p_product uuid)
returns public.picking_rules language plpgsql stable security definer set search_path = public as $$
declare
  r   public.picking_rules%rowtype;
  cat text;
begin
  select category into cat from public.products where id = p_product;
  select * into r from public.picking_rules x
   where x.business_id = p_business and x.active
     and (x.product_id = p_product
          or (x.product_id is null and (x.category is null or lower(x.category) = lower(coalesce(cat, '')))))
   order by (x.product_id is not null) desc, (x.category is not null) desc, x.priority, x.created_at
   limit 1;
  if not found then
    r.name := 'Por defecto'; r.strategy := 'auto'; r.zones := '{}'; r.kinds := '{}';
    r.states := '{disponible}'; r.min_days_to_expiry := null;
  end if;
  return r;
end $$;

-- Estrategia efectiva: "auto" = FEFO si el producto vence, si no FIFO
create or replace function public._pick_strategy(p_rule public.picking_rules, p_product uuid)
returns text language sql stable security definer set search_path = public as $$
  select case when p_rule.strategy <> 'auto' then p_rule.strategy
              when exists (select 1 from public.products where id = p_product and track_expiry)
                or exists (select 1 from public.stock_items where product_id = p_product and quantity > 0 and expires_on is not null)
              then 'fefo' else 'fifo' end
$$;

create or replace function public._putaway_rule(p_business uuid, p_product uuid)
returns public.putaway_rules language plpgsql stable security definer set search_path = public as $$
declare
  r   public.putaway_rules%rowtype;
  cat text;
begin
  select category into cat from public.products where id = p_product;
  select * into r from public.putaway_rules x
   where x.business_id = p_business and x.active
     and (x.product_id = p_product
          or (x.product_id is null and (x.category is null or lower(x.category) = lower(coalesce(cat, '')))))
   order by (x.product_id is not null) desc, (x.category is not null) desc, x.priority, x.created_at
   limit 1;
  return r;   -- todo null si no hay regla
end $$;

-- ---------------------------------------------------------------------
-- 4. PLAN DE PICKING: de qué posición, lote y serie sale cada línea
--    p_mode: 'full'      → toda la cantidad del pedido (lista clásica)
--            'remaining' → lo que falta tomar (recorrido del preparador)
--            'dispatch'  → lo que se despacha de las líneas sin escaneo
--    Descuenta lo que otros pedidos abiertos ya tomaron de cada posición.
-- ---------------------------------------------------------------------
create or replace function public._pick_plan(p_document uuid, p_mode text default 'full')
returns table (line_id uuid, product_id uuid, stock_item_id uuid, location_id uuid,
               lot text, serial text, expires_on date, quantity numeric, missing numeric, strategy text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  d     public.documents%rowtype;
  ln    record;
  s     record;
  r     public.picking_rules%rowtype;
  strat text;
  used  jsonb := '{}'::jsonb;
  need  numeric;
  avail numeric;
  take  numeric;
begin
  select * into d from public.documents where id = p_document;
  if not found then return; end if;
  for ln in
    select l.*, exists (select 1 from public.pick_confirmations c where c.line_id = l.id) as scanned
      from public.document_lines l where l.document_id = d.id order by l.position
  loop
    need := case p_mode
              when 'remaining' then ln.quantity - ln.picked
              when 'dispatch'  then case when ln.scanned then 0
                                         when d.status = 'preparando' then ln.picked else ln.quantity end
              else ln.quantity end;
    continue when need <= 0;
    r := public._picking_rule(d.business_id, ln.product_id);
    strat := public._pick_strategy(r, ln.product_id);

    for s in
      select si.id, si.location_id, si.lot, si.serial, si.expires_on, si.created_at,
             si.quantity - coalesce((
               select sum(c.quantity) from public.pick_confirmations c
                 join public.documents cd on cd.id = c.document_id
                where c.product_id = si.product_id and c.location_id = si.location_id
                  and c.lot = si.lot and c.serial = si.serial
                  and cd.status in ('abierto','preparando')
                  and (p_mode <> 'full' or c.document_id <> d.id)), 0) as free
        from public.stock_items si
        join public.locations lo on lo.id = si.location_id
       where si.product_id = ln.product_id and si.business_id = d.business_id and si.quantity > 0
         and lo.stock_state = any(r.states)
         and (case when cardinality(r.kinds) > 0 then lo.kind = any(r.kinds)
                   else lo.kind in ('picking','reserva') end)
         and (si.expires_on is null or si.expires_on >= current_date + coalesce(r.min_days_to_expiry, 0))
       order by
         case when cardinality(r.zones) = 0 then 0 else coalesce(array_position(r.zones, lo.zone), 999) end,
         case when cardinality(r.kinds) = 0 then 0 else coalesce(array_position(r.kinds, lo.kind), 999) end,
         case when strat = 'fefo' then si.expires_on end nulls last,
         case when strat = 'lifo' then si.created_at end desc nulls last,
         case when strat <> 'lifo' then si.created_at end,
         public._natkey(lo.code), si.id
    loop
      exit when need <= 0;
      avail := s.free - coalesce((used->>s.id::text)::numeric, 0);
      continue when avail <= 0;
      take := least(avail, need);
      used := used || jsonb_build_object(s.id::text, coalesce((used->>s.id::text)::numeric, 0) + take);
      need := need - take;
      line_id := ln.id; product_id := ln.product_id; stock_item_id := s.id; location_id := s.location_id;
      lot := s.lot; serial := s.serial; expires_on := s.expires_on; quantity := take; missing := 0; strategy := strat;
      return next;
    end loop;
    if need > 0 then
      line_id := ln.id; product_id := ln.product_id; stock_item_id := null; location_id := null;
      lot := null; serial := null; expires_on := null; quantity := 0; missing := need; strategy := strat;
      return next;
    end if;
  end loop;
end $$;

-- Lista de picking (misma forma que antes; ahora respeta reglas, estado y vencidos)
create or replace function public.picking_list(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  out jsonb;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  with plan as materialized (
    select pp.* from public._pick_plan(d.id, 'full') with ordinality as pp(line_id, product_id, stock_item_id,
             location_id, lot, serial, expires_on, quantity, missing, strategy, n))
  select coalesce(jsonb_agg(x.j order by x.position), '[]'::jsonb) into out from (
    select l.position, jsonb_build_object(
             'line_id', l.id, 'product_id', l.product_id, 'product', l.product_name,
             'quantity', l.quantity, 'picked', l.picked,
             'missing', coalesce((select sum(p.missing) from plan p where p.line_id = l.id), 0),
             'from', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'location_id', p.location_id, 'location', lo.code, 'location_name', lo.name, 'zone', lo.zone,
                        'lot', nullif(p.lot, ''), 'serial', nullif(p.serial, ''),
                        'expires_on', p.expires_on, 'quantity', p.quantity) order by p.n)
                 from plan p join public.locations lo on lo.id = p.location_id
                where p.line_id = l.id), '[]'::jsonb)) as j
      from public.document_lines l where l.document_id = d.id) x;
  return jsonb_build_object('document_id', d.id, 'number', d.number, 'status', d.status, 'party', d.party, 'lines', out);
end $$;

-- Recorrido de picking: paradas ordenadas (orden de recorrido, zona, código)
-- con lo que falta tomar en cada una, y el avance por línea.
create or replace function public.picking_route(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := public._actor(p_user);
  d     public.documents%rowtype;
  stops jsonb;
  lines jsonb;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  create temp table if not exists _plan (line_id uuid, product_id uuid, stock_item_id uuid, location_id uuid,
    lot text, serial text, expires_on date, quantity numeric, missing numeric, strategy text) on commit drop;
  truncate _plan;
  insert into _plan select * from public._pick_plan(d.id, 'remaining');

  select coalesce(jsonb_agg(st.j order by st.seq_key, st.zone_key, st.code_key), '[]'::jsonb) into stops from (
    select coalesce(lo.pick_seq, 2147483647) as seq_key, public._natkey(lo.zone) as zone_key, public._natkey(lo.code) as code_key,
           jsonb_build_object('location_id', lo.id, 'code', lo.code, 'name', lo.name, 'zone', lo.zone, 'kind', lo.kind,
             'items', jsonb_agg(jsonb_build_object(
               'line_id', p.line_id, 'product_id', p.product_id, 'product', pr.name, 'sku', pr.sku, 'barcode', pr.barcode,
               'unit', pr.unit, 'image_url', pr.image_url, 'lot', nullif(p.lot, ''), 'serial', nullif(p.serial, ''),
               'expires_on', p.expires_on, 'quantity', p.quantity, 'strategy', p.strategy)
               order by pr.name, p.expires_on nulls last)) as j
      from _plan p
      join public.locations lo on lo.id = p.location_id
      join public.products pr on pr.id = p.product_id
     where p.location_id is not null
     group by lo.id) st;

  select coalesce(jsonb_agg(jsonb_build_object(
           'line_id', l.id, 'product_id', l.product_id, 'product', l.product_name, 'sku', pr.sku, 'barcode', pr.barcode,
           'unit', pr.unit, 'quantity', l.quantity, 'picked', l.picked,
           'missing', coalesce((select sum(p.missing) from _plan p where p.line_id = l.id), 0),
           'strategy', coalesce((select min(p.strategy) from _plan p where p.line_id = l.id),
                                public._pick_strategy(public._picking_rule(d.business_id, l.product_id), l.product_id)),
           'taken', coalesce((select jsonb_agg(jsonb_build_object('location', lo.code, 'lot', nullif(c.lot, ''),
                                                                  'serial', nullif(c.serial, ''), 'quantity', c.quantity)
                                               order by c.created_at)
                                from public.pick_confirmations c join public.locations lo on lo.id = c.location_id
                               where c.line_id = l.id), '[]'::jsonb))
           order by l.position), '[]'::jsonb) into lines
    from public.document_lines l join public.products pr on pr.id = l.product_id
   where l.document_id = d.id;

  return jsonb_build_object('document_id', d.id, 'number', d.number, 'status', d.status, 'party', d.party,
                            'note', d.note, 'stops', stops, 'lines', lines);
end $$;

-- ---------------------------------------------------------------------
-- 5. TOMAR AL ESCANEAR
--    El preparador escanea la posición y confirma lo que tomó. Si no indica
--    lote, se toma de lo que corresponde según la regla dentro de esa posición.
-- ---------------------------------------------------------------------
create or replace function public.confirm_pick(
  p_line uuid, p_location uuid, p_qty numeric,
  p_lot text default null, p_serial text default null, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := public._actor(p_user);
  ln    public.document_lines%rowtype;
  d     public.documents%rowtype;
  lo    public.locations%rowtype;
  r     public.picking_rules%rowtype;
  strat text;
  s     record;
  need  numeric;
  take  numeric;
  got   numeric;
begin
  select * into ln from public.document_lines where id = p_line;
  if not found then raise exception 'Línea inexistente'; end if;
  select * into d from public.documents where id = ln.document_id for update;
  if d.type <> 'pedido' or d.status not in ('abierto','preparando') then
    raise exception 'El pedido no está para preparar';
  end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'pedidos', uid)) then
    raise exception 'No tenés permiso';
  end if;
  select * into lo from public.locations where id = p_location and business_id = d.business_id;
  if not found then raise exception 'Posición inexistente'; end if;
  select * into ln from public.document_lines where id = p_line for update;
  if p_qty is null or p_qty <= 0 then raise exception 'Cantidad inválida'; end if;
  if ln.picked + p_qty > ln.quantity then
    raise exception 'Te pasaste: de "%" faltaban %', ln.product_name, trim_scale(ln.quantity - ln.picked);
  end if;
  if lo.stock_state = 'cuarentena' or lo.stock_state = 'danado' then
    r := public._picking_rule(d.business_id, ln.product_id);
    if not (lo.stock_state = any(r.states)) then
      raise exception 'La posición % tiene mercadería en %: no se puede tomar para un pedido', lo.code,
        case lo.stock_state when 'danado' then 'estado dañado' else 'cuarentena' end;
    end if;
  end if;
  r := public._picking_rule(d.business_id, ln.product_id);
  strat := public._pick_strategy(r, ln.product_id);

  need := p_qty;
  for s in
    select si.*, si.quantity - coalesce((
             select sum(c.quantity) from public.pick_confirmations c join public.documents cd on cd.id = c.document_id
              where c.product_id = si.product_id and c.location_id = si.location_id and c.lot = si.lot and c.serial = si.serial
                and cd.status in ('abierto','preparando')), 0) as free
      from public.stock_items si
     where si.product_id = ln.product_id and si.location_id = lo.id and si.quantity > 0
       and (nullif(trim(p_lot), '') is null or si.lot = trim(p_lot))
       and (nullif(trim(p_serial), '') is null or si.serial = trim(p_serial))
     order by (si.expires_on is not null and si.expires_on < current_date),   -- lo vencido, al final
              case when strat = 'fefo' then si.expires_on end nulls last,
              case when strat = 'lifo' then si.created_at end desc nulls last,
              case when strat <> 'lifo' then si.created_at end
     for update of si
  loop
    exit when need <= 0;
    continue when s.free <= 0;
    take := least(s.free, need);
    insert into public.pick_confirmations(business_id, document_id, line_id, product_id, location_id, lot, serial, quantity, created_by)
    values (d.business_id, d.id, ln.id, ln.product_id, lo.id, s.lot, s.serial, take, uid);
    need := need - take;
  end loop;
  if need > 0 then
    got := p_qty - need;
    raise exception 'En % no hay suficiente "%"%: hay % libre', lo.code, ln.product_name,
      case when nullif(trim(p_lot), '') is not null then ' del lote ' || trim(p_lot)
           when nullif(trim(p_serial), '') is not null then ' con serie ' || trim(p_serial) else '' end,
      trim_scale(got);
  end if;

  update public.document_lines set picked = picked + p_qty where id = ln.id returning picked into got;
  update public.documents set status = 'preparando' where id = d.id and status = 'abierto';
  return jsonb_build_object('ok', true, 'line_id', ln.id, 'picked', got, 'quantity', ln.quantity,
                            'complete', got >= ln.quantity);
end $$;

-- Marcar a mano (casilla o cantidad) borra lo escaneado de esa línea:
-- al despachar sale según la regla, como antes.
create or replace function public.set_line_picked(p_line uuid, p_qty numeric, p_user uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  ln  public.document_lines%rowtype;
  d   public.documents%rowtype;
begin
  select * into ln from public.document_lines where id = p_line;
  if not found then raise exception 'Línea inexistente'; end if;
  select * into d from public.documents where id = ln.document_id for update;
  if d.type <> 'pedido' or d.status not in ('abierto','preparando') then
    raise exception 'El pedido no está para preparar';
  end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'pedidos', uid)) then
    raise exception 'No tenés permiso';
  end if;
  if p_qty < 0 or p_qty > ln.quantity then raise exception 'Cantidad inválida'; end if;
  delete from public.pick_confirmations where line_id = p_line;
  update public.document_lines set picked = p_qty where id = p_line;
  update public.documents set status = 'preparando' where id = d.id and status = 'abierto';
end $$;

-- Despacha: lo escaneado sale de la posición donde se tomó; el resto, según la regla.
create or replace function public.dispatch_order(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := public._actor(p_user);
  d    public.documents%rowtype;
  ln   public.document_lines%rowtype;
  c    record;
  pp   record;
  m    public.movements%rowtype;
  tot  numeric := 0;
  n    int := 0;
  note text;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  if d.status not in ('abierto','preparando') then raise exception 'El pedido ya está %', d.status; end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'vender', uid)) then
    raise exception 'No tenés permiso para despachar';
  end if;
  note := 'Pedido #' || d.number || coalesce(' · ' || d.party, '');

  -- Plan para las líneas sin escaneo (se calcula antes de mover nada)
  create temp table if not exists _dplan (line_id uuid, product_id uuid, stock_item_id uuid, location_id uuid,
    lot text, serial text, expires_on date, quantity numeric, missing numeric, strategy text) on commit drop;
  truncate _dplan;
  insert into _dplan select * from public._pick_plan(d.id, 'dispatch');

  -- 1) Lo escaneado: de la posición, lote y serie exactos
  for c in select pc.*, l.unit_price from public.pick_confirmations pc join public.document_lines l on l.id = pc.line_id
            where pc.document_id = d.id order by l.position, pc.created_at loop
    insert into public.movements(business_id, product_id, type, quantity, unit_price, note, source, created_by,
                                 document_id, location_id, lot, serial)
    values (d.business_id, c.product_id, 'venta', c.quantity, c.unit_price, note, 'web', uid::text,
            d.id, c.location_id, nullif(c.lot, ''), nullif(c.serial, ''))
    returning * into m;
    tot := tot + m.total; n := n + 1;
  end loop;

  -- 2) Lo marcado a mano (o sin preparar): según la regla de picking
  for pp in select p.*, l.unit_price from _dplan p join public.document_lines l on l.id = p.line_id
             order by l.position loop
    if pp.location_id is not null then
      insert into public.movements(business_id, product_id, type, quantity, unit_price, note, source, created_by,
                                   document_id, location_id, lot, serial)
      values (d.business_id, pp.product_id, 'venta', pp.quantity, pp.unit_price, note, 'web', uid::text,
              d.id, pp.location_id, nullif(pp.lot, ''), nullif(pp.serial, ''))
      returning * into m;
    else
      -- Lo que la regla no encuentra: sale de donde haya (como antes); si no hay, avisa
      insert into public.movements(business_id, product_id, type, quantity, unit_price, note, source, created_by, document_id)
      values (d.business_id, pp.product_id, 'venta', pp.missing, pp.unit_price, note, 'web', uid::text, d.id)
      returning * into m;
    end if;
    tot := tot + m.total; n := n + 1;
  end loop;

  if n = 0 then raise exception 'No hay nada preparado para despachar'; end if;
  update public.documents set status = 'despachado', closed_at = now(), total = tot where id = d.id;
  return jsonb_build_object('ok', true, 'number', d.number, 'total', tot, 'lines', n);
end $$;

-- ---------------------------------------------------------------------
-- 6. RECEPCIÓN CON UBICACIÓN AUTOMÁTICA (put-away)
-- ---------------------------------------------------------------------
-- Dónde guardar un producto según la regla (o, sin regla, donde ya está)
create or replace function public._putaway_location(p_business uuid, p_product uuid, p_lot text default null)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  r   public.putaway_rules%rowtype;
  lid uuid;
begin
  r := public._putaway_rule(p_business, p_product);
  if r.id is not null and r.mode = 'fija' and r.location_id is not null then
    return r.location_id;
  end if;

  -- Consolidar: donde ya hay de ese producto (mismo lote primero)
  if r.id is null or r.mode = 'consolidar' then
    select si.location_id into lid
      from public.stock_items si join public.locations lo on lo.id = si.location_id
     where si.product_id = p_product and si.quantity > 0 and lo.active and lo.stock_state = 'disponible'
       and lo.kind in ('picking','reserva')
       and (r.zone is null or r.zone = '' or lower(lo.zone) = lower(r.zone))
       and (r.kind is null or r.kind = '' or lo.kind = r.kind)
     order by (si.lot = coalesce(p_lot, '')) desc, coalesce(lo.pick_seq, 2147483647), public._natkey(lo.code)
     limit 1;
    if lid is not null then return lid; end if;
  end if;

  -- Posición vacía (con regla de zona/tipo, o en modo "vacía")
  if r.id is not null then
    select lo.id into lid from public.locations lo
     where lo.business_id = p_business and lo.active and not lo.is_default and lo.stock_state = 'disponible'
       and (case when coalesce(r.kind, '') <> '' then lo.kind = r.kind else lo.kind in ('picking','reserva') end)
       and (r.zone is null or r.zone = '' or lower(lo.zone) = lower(r.zone))
       and not exists (select 1 from public.stock_items si where si.location_id = lo.id and si.quantity > 0)
     order by coalesce(lo.pick_seq, 2147483647), public._natkey(lo.code)
     limit 1;
    if lid is not null then return lid; end if;
  end if;

  return public.default_location(p_business);
end $$;

-- Sugerencia de ubicación para cada línea (para mostrar antes de confirmar)
-- p_lines: [{product_id, lot?}] → [{product_id, location_id, code, name, zone}]
create or replace function public.suggest_putaway(p_business uuid, p_lines jsonb, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  l   jsonb;
  lid uuid;
  out jsonb := '[]'::jsonb;
begin
  if public.member_role(p_business, uid) is null then raise exception 'Sin acceso'; end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    lid := public._putaway_location(p_business, (l->>'product_id')::uuid, nullif(l->>'lot', ''));
    out := out || coalesce((select jsonb_build_object('product_id', l->>'product_id', 'location_id', lo.id,
                                                      'code', lo.code, 'name', lo.name, 'zone', lo.zone)
                              from public.locations lo where lo.id = lid), 'null'::jsonb);
  end loop;
  return out;
end $$;

-- Recibe mercadería: proveedor, y por línea producto, cantidad, lote/serie,
-- vencimiento y ubicación (vacía = automática según reglas).
-- p_header: {party, note}. p_lines como register_document; location_id vacío o "auto" → automática.
create or replace function public.receive_goods(
  p_business uuid, p_lines jsonb, p_header jsonb default '{}'::jsonb,
  p_source text default 'web', p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  h     jsonb := coalesce(p_header, '{}'::jsonb);
  l     jsonb;
  lines jsonb := '[]'::jsonb;
  lid   uuid;
  res   jsonb;
  placed jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Agregá al menos un producto';
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    if public.module_enabled(p_business, 'ubicaciones')
       and coalesce(nullif(l->>'location_id', ''), 'auto') = 'auto' then
      lid := public._putaway_location(p_business, (l->>'product_id')::uuid, nullif(l->>'lot', ''));
      l := l || jsonb_build_object('location_id', lid);
    elsif l->>'location_id' = 'auto' then
      l := l - 'location_id';
    end if;
    lines := lines || jsonb_build_array(l);
  end loop;

  res := public.register_document(p_business,
           case when public.module_enabled(p_business, 'recepciones') then 'recepcion' else 'compra' end,
           lines, nullif(trim(h->>'party'), ''), null, nullif(trim(h->>'note'), ''), p_source, p_user);

  select coalesce(jsonb_agg(jsonb_build_object('product', dl.product_name, 'quantity', dl.quantity,
                    'lot', dl.lot, 'serial', dl.serial, 'expires_on', dl.expires_on,
                    'location', coalesce(lo.code, 'GENERAL'), 'location_name', coalesce(lo.name, ''), 'zone', coalesce(lo.zone, ''))
                  order by dl.position), '[]'::jsonb) into placed
    from public.document_lines dl left join public.locations lo on lo.id = dl.location_id
   where dl.document_id = (res->>'document_id')::uuid;
  return res || jsonb_build_object('placed', placed);
end $$;

-- ---------------------------------------------------------------------
-- 7. ESCANEO: ¿qué es este código? posición o producto
-- ---------------------------------------------------------------------
create or replace function public.scan_code(p_business uuid, p_code text, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := public._actor(p_user);
  c    text := trim(coalesce(p_code, ''));
  lo   public.locations%rowtype;
  pr   public.products%rowtype;
begin
  if public.member_role(p_business, uid) is null then raise exception 'Sin acceso'; end if;
  if c = '' then return null; end if;
  select * into lo from public.locations where business_id = p_business and lower(code) = lower(c);
  if found then
    return jsonb_build_object('type', 'location',
      'location', jsonb_build_object('id', lo.id, 'code', lo.code, 'name', lo.name, 'zone', lo.zone, 'kind', lo.kind,
                                     'stock_state', lo.stock_state, 'active', lo.active, 'is_default', lo.is_default),
      'contents', coalesce((select jsonb_agg(jsonb_build_object('stock_item_id', si.id, 'product_id', si.product_id,
                                 'product', p.name, 'unit', p.unit, 'lot', nullif(si.lot, ''), 'serial', nullif(si.serial, ''),
                                 'expires_on', si.expires_on, 'quantity', si.quantity) order by p.name, si.expires_on nulls last)
                              from public.stock_items si join public.products p on p.id = si.product_id
                             where si.location_id = lo.id and si.quantity > 0), '[]'::jsonb));
  end if;
  select * into pr from public.products
   where business_id = p_business and active and not is_group
     and (barcode = c or lower(sku) = lower(c))
   order by (barcode = c) desc limit 1;
  if found then
    return jsonb_build_object('type', 'product',
      'product', jsonb_build_object('id', pr.id, 'name', pr.name, 'sku', pr.sku, 'barcode', pr.barcode, 'unit', pr.unit,
                                    'track_lot', pr.track_lot, 'track_expiry', pr.track_expiry, 'track_serial', pr.track_serial),
      'where', coalesce((select jsonb_agg(jsonb_build_object('location_id', lo2.id, 'code', lo2.code, 'name', lo2.name,
                               'zone', lo2.zone, 'kind', lo2.kind, 'stock_state', lo2.stock_state,
                               'lot', nullif(si.lot, ''), 'serial', nullif(si.serial, ''), 'expires_on', si.expires_on,
                               'quantity', si.quantity) order by public._natkey(lo2.code))
                           from public.stock_items si join public.locations lo2 on lo2.id = si.location_id
                          where si.product_id = pr.id and si.quantity > 0), '[]'::jsonb));
  end if;
  return jsonb_build_object('type', 'unknown', 'code', c);
end $$;

-- ---------------------------------------------------------------------
-- 8. PERMISOS DE FUNCIONES
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'picking_list(uuid,uuid)', 'picking_route(uuid,uuid)', 'confirm_pick(uuid,uuid,numeric,text,text,uuid)',
    'set_line_picked(uuid,numeric,uuid)', 'dispatch_order(uuid,uuid)',
    'suggest_putaway(uuid,jsonb,uuid)', 'receive_goods(uuid,jsonb,jsonb,text,uuid)', 'scan_code(uuid,text,uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- Internas
  foreach f in array array[
    '_picking_rule(uuid,uuid)', '_putaway_rule(uuid,uuid)', '_pick_strategy(public.picking_rules,uuid)',
    '_pick_plan(uuid,text)', '_putaway_location(uuid,uuid,text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
