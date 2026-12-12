-- =====================================================================
--  StockFácil · Migración 003: rubros, módulos, usuarios con roles,
--  tickets con varios productos, variantes, reposición, historial del
--  asistente y nivel industrial (ubicaciones, lotes, vencimientos, series,
--  recepciones, pedidos, picking, conteos, auditoría y notificaciones).
--
--  Ejecutar UNA vez en Supabase > SQL Editor, después de schema.sql y
--  migration_002. Los negocios existentes quedan como rubro "Tienda" con
--  todo lo que ya usaban prendido y su dueño como usuario "dueño".
--
--  Para habilitar el nivel industrial en un negocio, agregate como
--  administrador de la plataforma (una sola vez):
--    insert into public.platform_admins(user_id)
--    select id from auth.users where email = 'TU_EMAIL';
--  y después cambiá el plan desde Ajustes del panel.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. RUBROS Y MÓDULOS
-- ---------------------------------------------------------------------
create table if not exists public.modules (
  code        text primary key,
  name        text not null,
  description text not null default '',
  level       text not null check (level in ('basico','industrial')),
  requires    text[] not null default '{}',
  core        boolean not null default false,   -- no se puede apagar
  sort        int not null default 0
);

insert into public.modules(code, name, description, level, requires, core, sort) values
  ('stock',          'Stock y productos',        'Productos, stock y alertas de stock mínimo',                 'basico',     '{}', true, 1),
  ('ventas',         'Ventas',                   'Tickets con uno o varios productos y medio de pago',        'basico',     '{stock}', true, 2),
  ('reposicion',     'Reposición',               'Compras y lista sugerida de lo que hay que reponer',        'basico',     '{stock}', false, 3),
  ('caja',           'Caja',                     'Gastos y otros ingresos',                                    'basico',     '{}', false, 4),
  ('multiusuario',   'Multiusuario',             'Invitá vendedores y otros usuarios',                         'basico',     '{}', false, 5),
  ('variantes',      'Variantes',                'Talles y colores con stock propio',                          'basico',     '{stock}', false, 6),
  ('codigo_barras',  'Código de barras',         'Vender y buscar escaneando el código',                       'basico',     '{stock}', false, 7),
  ('asistente',      'Asistente IA y Telegram',  'Cargá todo hablando, por texto, audio o foto',               'basico',     '{}', false, 8),
  ('notificaciones', 'Notificaciones',           'Avisos de stock bajo, vencimientos y pedidos demorados',     'basico',     '{}', false, 9),
  ('ubicaciones',    'Ubicaciones',              'Depósitos y posiciones, transferencias entre ellas',         'industrial', '{stock}', false, 20),
  ('lotes',          'Lotes y vencimientos',     'Lote y fecha de vencimiento; sale primero lo que vence antes','industrial', '{stock}', false, 21),
  ('series',         'Números de serie',         'Seguimiento unidad por unidad',                              'industrial', '{stock}', false, 22),
  ('recepciones',    'Recepciones',              'Ingreso de mercadería en un paso, con ubicación y lote',     'industrial', '{reposicion}', false, 23),
  ('pedidos',        'Pedidos y picking',        'Pedidos de clientes, lista de picking y despacho',           'industrial', '{ventas}', false, 24),
  ('auditoria',      'Auditoría y conteos',      'Registro de cambios y conteos de inventario',                'industrial', '{stock}', false, 25)
on conflict (code) do update set name = excluded.name, description = excluded.description,
  level = excluded.level, requires = excluded.requires, core = excluded.core, sort = excluded.sort;

create table if not exists public.rubros (
  code        text primary key,
  name        text not null,
  description text not null default '',
  icon        text not null default '🏪',
  modules     text[] not null,
  plan        text not null default 'basico' check (plan in ('basico','industrial')),
  sort        int not null default 0
);

insert into public.rubros(code, name, description, icon, modules, plan, sort) values
  ('ropa',      'Ropa y calzado',      'Talles, colores y temporadas',              '👕',
     '{stock,ventas,reposicion,caja,multiusuario,variantes,asistente}', 'basico', 1),
  ('kiosco',    'Kiosco o almacén',    'Muchos productos, código de barras',        '🍬',
     '{stock,ventas,reposicion,caja,multiusuario,codigo_barras,asistente}', 'basico', 2),
  ('tienda',    'Tienda en general',   'Regalería, librería, ferretería, bazar…',   '🏪',
     '{stock,ventas,reposicion,caja,multiusuario,codigo_barras,asistente}', 'basico', 3),
  ('industria', 'Industria o depósito','Ubicaciones, lotes, pedidos y picking',     '🏭',
     '{stock,ventas,reposicion,multiusuario,codigo_barras,asistente,notificaciones,ubicaciones,lotes,recepciones,pedidos,auditoria}', 'industrial', 4)
on conflict (code) do update set name = excluded.name, description = excluded.description, icon = excluded.icon,
  modules = excluded.modules, plan = excluded.plan, sort = excluded.sort;

alter table public.modules enable row level security;
alter table public.rubros  enable row level security;
drop policy if exists "modules_read" on public.modules;
drop policy if exists "rubros_read" on public.rubros;
create policy "modules_read" on public.modules for select using (true);
create policy "rubros_read"  on public.rubros  for select using (true);

-- Administradores de la plataforma (habilitan el plan industrial)
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.platform_admins enable row level security;

alter table public.businesses
  add column if not exists rubro    text not null default 'tienda' references public.rubros(code),
  add column if not exists plan     text not null default 'basico' check (plan in ('basico','industrial')),
  add column if not exists modules  text[],
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists timezone text not null default 'America/Argentina/Buenos_Aires';

-- Normaliza los módulos: sólo existentes, con sus dependencias, los básicos
-- siempre prendidos y los industriales sólo si el plan lo permite.
create or replace function public.normalize_modules(p_modules text[], p_plan text)
returns text[] language plpgsql stable set search_path = public as $$
declare
  result text[];
  added  boolean := true;
begin
  select coalesce(array_agg(code), '{}') into result
    from public.modules
   where (code = any(coalesce(p_modules, '{}')) or core)
     and (level = 'basico' or p_plan = 'industrial');
  while added loop
    added := false;
    select coalesce(array_agg(distinct r), '{}') into p_modules
      from public.modules m, unnest(m.requires) r
     where m.code = any(result) and not r = any(result);
    if array_length(p_modules, 1) > 0 then
      result := result || p_modules;
      added := true;
    end if;
  end loop;
  select array_agg(code order by sort) into result from public.modules where code = any(result);
  return result;
end $$;

create or replace function public.businesses_before_write()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- El plan industrial lo habilita un administrador; al crear siempre es básico
    -- salvo que lo cree el propio administrador.
    if new.plan = 'industrial' and not exists (select 1 from public.platform_admins where user_id = auth.uid())
       and auth.uid() is not null then
      new.plan := 'basico';
    end if;
    if new.modules is null or cardinality(new.modules) = 0 then
      select modules into new.modules from public.rubros where code = new.rubro;
    end if;
  end if;
  new.modules  := public.normalize_modules(new.modules, new.plan);
  new.settings := coalesce(new.settings, '{}'::jsonb);
  return new;
end $$;

drop trigger if exists businesses_bw on public.businesses;
create trigger businesses_bw
  before insert or update on public.businesses
  for each row execute function public.businesses_before_write();

-- Negocios existentes: rubro Tienda con lo que ya usaban
update public.businesses set modules = (select modules from public.rubros where code = 'tienda')
 where modules is null;

create or replace function public.module_enabled(bid uuid, p_code text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p_code = any(modules) from public.businesses where id = bid), false);
$$;

-- ---------------------------------------------------------------------
-- 2. USUARIOS Y ROLES
--    dueno    : todo
--    vendedor : vende, ve stock y precio de venta, toma pedidos, anula sus ventas del día
--               (+ reponer si el dueño lo permite en ajustes)
--    deposito : recepciones, transferencias, picking y conteos (nivel industrial)
-- ---------------------------------------------------------------------
create table if not exists public.business_members (
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null check (role in ('dueno','vendedor','deposito')),
  email       text,
  name        text,
  created_at  timestamptz not null default now(),
  primary key (business_id, user_id)
);
create index if not exists business_members_user_idx on public.business_members(user_id);

create table if not exists public.business_invites (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  email       text not null check (email = lower(trim(email)) and email like '%@%'),
  role        text not null check (role in ('dueno','vendedor','deposito')),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  accepted_at timestamptz
);
create unique index if not exists business_invites_pending_uq
  on public.business_invites(business_id, email) where accepted_at is null;

-- Dueños actuales como miembros
insert into public.business_members(business_id, user_id, role, email)
select b.id, b.owner_id, 'dueno', u.email
  from public.businesses b left join auth.users u on u.id = b.owner_id
on conflict do nothing;

create or replace function public.businesses_after_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.business_members(business_id, user_id, role, email)
  values (new.id, new.owner_id, 'dueno', (select email from auth.users where id = new.owner_id))
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists businesses_ai on public.businesses;
create trigger businesses_ai after insert on public.businesses
  for each row execute function public.businesses_after_insert();

create or replace function public.member_role(bid uuid, uid uuid default auth.uid())
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select role from public.business_members where business_id = bid and user_id = uid),
    (select 'dueno' from public.businesses where id = bid and owner_id = uid));
$$;

create or replace function public.role_perms(p_role text, p_settings jsonb default '{}'::jsonb)
returns text[] language sql immutable as $$
  select case p_role
    when 'dueno' then array['ver_costos','vender','reponer','ajustar','caja','productos','deshacer',
                            'configurar','usuarios','deposito','pedidos']
    when 'vendedor' then array['vender','pedidos']
      || case when coalesce(p_settings->>'vendedor_puede_reponer', 'false') = 'true'
              then array['reponer'] else '{}'::text[] end
    when 'deposito' then array['reponer','deposito']
    else '{}'::text[] end;
$$;

create or replace function public.has_perm(bid uuid, p_perm text, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_perm = any(public.role_perms(public.member_role(bid, uid),
           (select settings from public.businesses where id = bid))), false);
$$;

create or replace function public.is_member(bid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.member_role(bid, auth.uid()) is not null;
$$;

-- owns_business ahora significa "es dueño" (lo usan las políticas existentes)
create or replace function public.owns_business(bid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.member_role(bid, auth.uid()) = 'dueno';
$$;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

-- Usuario que actúa: el de la sesión; si no hay sesión (servidor con service role), el indicado.
create or replace function public._actor(p_user uuid)
returns uuid language plpgsql stable as $$
begin
  if auth.uid() is not null then return auth.uid(); end if;
  if p_user is null then raise exception 'Falta el usuario'; end if;
  return p_user;
end $$;

-- Acceso de un usuario a un negocio: rol, permisos y módulos (lo usan el panel, el bot y el asistente)
create or replace function public.member_access(p_business uuid, p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  b public.businesses%rowtype;
  r text;
begin
  select * into b from public.businesses where id = p_business;
  if not found then return null; end if;
  r := public.member_role(p_business, p_user);
  if r is null then return null; end if;
  return jsonb_build_object(
    'role', r, 'perms', to_jsonb(public.role_perms(r, b.settings)),
    'modules', to_jsonb(b.modules), 'plan', b.plan, 'rubro', b.rubro, 'settings', b.settings,
    'timezone', b.timezone,
    'platform_admin', exists (select 1 from public.platform_admins where user_id = p_user));
end $$;

create or replace function public.my_access(p_business uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select public.member_access(p_business, auth.uid());
$$;

-- Acepta las invitaciones pendientes del email con el que inició sesión
create or replace function public.accept_invites()
returns int language plpgsql security definer set search_path = public as $$
declare
  n int := 0;
  inv record;
  em text := lower(auth.email());
begin
  if auth.uid() is null or em is null then return 0; end if;
  for inv in select * from public.business_invites where email = em and accepted_at is null for update loop
    insert into public.business_members(business_id, user_id, role, email)
    values (inv.business_id, auth.uid(), inv.role, em)
    on conflict (business_id, user_id) do update set role = excluded.role;
    update public.business_invites set accepted_at = now() where id = inv.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Siempre tiene que quedar al menos un dueño
create or replace function public.members_keep_owner()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.role = 'dueno' and (tg_op = 'DELETE' or new.role <> 'dueno')
     and exists (select 1 from public.businesses where id = old.business_id)
     and not exists (select 1 from public.business_members
                      where business_id = old.business_id and role = 'dueno' and user_id <> old.user_id) then
    raise exception 'El negocio tiene que tener al menos un dueño';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists members_keep_owner on public.business_members;
create trigger members_keep_owner before update or delete on public.business_members
  for each row execute function public.members_keep_owner();

create or replace function public.set_business_plan(p_business uuid, p_plan text)
returns text[] language plpgsql security definer set search_path = public as $$
declare m text[];
begin
  if not public.is_platform_admin() then
    raise exception 'Sólo un administrador de la plataforma puede cambiar el plan';
  end if;
  if p_plan not in ('basico','industrial') then raise exception 'Plan inválido'; end if;
  update public.businesses set plan = p_plan,
         modules = case when p_plan = 'industrial' and rubro = 'industria'
                        then (select modules from public.rubros where code = 'industria') else modules end
   where id = p_business returning modules into m;
  if not found then raise exception 'Negocio inexistente'; end if;
  return m;
end $$;

-- ---------------------------------------------------------------------
-- 3. PRODUCTOS: variantes, unidad de medida y seguimiento
-- ---------------------------------------------------------------------
alter table public.products
  add column if not exists parent_id    uuid references public.products(id) on delete restrict,
  add column if not exists is_group     boolean not null default false,   -- "modelo" que agrupa variantes, sin stock propio
  add column if not exists unit         text not null default 'u'
    check (unit in ('u','kg','g','l','ml','m','cm','caja','pack','par','docena')),
  add column if not exists track_lot    boolean not null default false,
  add column if not exists track_expiry boolean not null default false,
  add column if not exists track_serial boolean not null default false;
create index if not exists products_parent_idx on public.products(parent_id);

-- ---------------------------------------------------------------------
-- 4. UBICACIONES Y EXISTENCIAS DETALLADAS
--    products.stock sigue siendo el total; stock_items lo detalla por
--    ubicación, lote y serie. Sin ubicaciones todo va a "General".
-- ---------------------------------------------------------------------
create table if not exists public.locations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  code        text not null check (length(trim(code)) > 0),
  name        text not null default '',
  is_default  boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists locations_code_uq on public.locations(business_id, lower(code));
create unique index if not exists locations_default_uq on public.locations(business_id) where is_default;

create or replace function public.default_location(bid uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare lid uuid;
begin
  if auth.uid() is not null and not public.is_member(bid) then raise exception 'Sin acceso'; end if;
  select id into lid from public.locations where business_id = bid and is_default;
  if lid is null then
    insert into public.locations(business_id, code, name, is_default)
    values (bid, 'GENERAL', 'General', true)
    on conflict do nothing
    returning id into lid;
    if lid is null then
      select id into lid from public.locations where business_id = bid and is_default;
    end if;
  end if;
  return lid;
end $$;

create table if not exists public.stock_items (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete restrict,
  lot         text not null default '',
  serial      text not null default '',
  expires_on  date,
  quantity    numeric(14,3) not null default 0 check (quantity >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (product_id, location_id, lot, serial)
);
create index if not exists stock_items_business_idx on public.stock_items(business_id, product_id);
create index if not exists stock_items_expiry_idx on public.stock_items(business_id, expires_on) where quantity > 0;

-- ---------------------------------------------------------------------
-- 5. DOCUMENTOS: tickets, compras, recepciones, pedidos y conteos
-- ---------------------------------------------------------------------
create table if not exists public.documents (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses(id) on delete cascade,
  type           text not null check (type in ('ticket','compra','recepcion','pedido','conteo')),
  number         int not null default 0,
  status         text not null default 'cerrado'
                 check (status in ('abierto','preparando','despachado','cerrado','anulado')),
  party          text,               -- cliente o proveedor
  payment_method text,               -- efectivo, tarjeta, transferencia, mercadopago...
  note           text,
  location_id    uuid references public.locations(id),
  total          numeric(14,2) not null default 0,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  closed_at      timestamptz
);
create unique index if not exists documents_number_uq on public.documents(business_id, type, number);
create index if not exists documents_business_idx on public.documents(business_id, created_at desc);

create table if not exists public.document_lines (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.documents(id) on delete cascade,
  business_id  uuid not null references public.businesses(id) on delete cascade,
  position     int not null default 0,
  product_id   uuid not null references public.products(id) on delete restrict,
  product_name text,
  quantity     numeric(14,3) not null default 0,
  unit_price   numeric(14,2) not null default 0,
  picked       numeric(14,3) not null default 0,
  expected     numeric(14,3),        -- conteo: lo que figuraba
  counted      numeric(14,3),        -- conteo: lo que se contó
  location_id  uuid references public.locations(id),
  lot          text,
  serial       text,
  expires_on   date,
  note         text
);
create index if not exists document_lines_doc_idx on public.document_lines(document_id, position);

create or replace function public.documents_before_insert()
returns trigger language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.business_id::text || new.type));
  select coalesce(max(number), 0) + 1 into new.number
    from public.documents where business_id = new.business_id and type = new.type;
  return new;
end $$;
drop trigger if exists documents_bi on public.documents;
create trigger documents_bi before insert on public.documents
  for each row execute function public.documents_before_insert();

-- ---------------------------------------------------------------------
-- 6. MOVIMIENTOS: nuevas columnas, transferencias y asignaciones
-- ---------------------------------------------------------------------
alter type public.movement_type add value if not exists 'transferencia';

alter table public.movements
  add column if not exists document_id    uuid references public.documents(id) on delete set null,
  add column if not exists location_id    uuid references public.locations(id),
  add column if not exists to_location_id uuid references public.locations(id),
  add column if not exists lot            text,
  add column if not exists serial         text,
  add column if not exists expires_on     date;
create index if not exists movements_document_idx on public.movements(document_id);

-- De qué existencias salió o a cuáles entró cada movimiento (para deshacer exacto)
create table if not exists public.movement_allocations (
  id            uuid primary key default gen_random_uuid(),
  movement_id   uuid not null references public.movements(id) on delete cascade,
  stock_item_id uuid not null references public.stock_items(id) on delete restrict,
  quantity      numeric(14,3) not null   -- + entra, − sale
);
create index if not exists movement_allocations_mov_idx on public.movement_allocations(movement_id);
create index if not exists movement_allocations_item_idx on public.movement_allocations(stock_item_id);

-- Validaciones, precios, costo promedio y total (antes de insertar)
create or replace function public.movements_before_insert()
returns trigger language plpgsql as $$
declare
  p public.products%rowtype;
  t text := new.type::text;
  entry boolean;
begin
  if t in ('gasto','ingreso') then
    new.product_id := null; new.quantity := 0; new.unit_price := 0; new.unit_cost := 0;
    new.location_id := null; new.to_location_id := null; new.lot := null; new.serial := null; new.expires_on := null;
    if new.total is null or new.total <= 0 then
      raise exception 'El monto debe ser mayor a 0';
    end if;
    return new;
  end if;

  select * into p from public.products
   where id = new.product_id and business_id = new.business_id
   for update;
  if not found then
    raise exception 'Producto inexistente';
  end if;
  if p.is_group then
    raise exception '"%" agrupa variantes: elegí el talle o color', p.name;
  end if;

  -- Datos industriales: sólo cuentan si el módulo está prendido
  new.lot    := nullif(trim(coalesce(new.lot, '')), '');
  new.serial := nullif(trim(coalesce(new.serial, '')), '');
  if not public.module_enabled(new.business_id, 'ubicaciones') then
    new.location_id := null; new.to_location_id := null;
  end if;
  if not public.module_enabled(new.business_id, 'lotes') then
    new.lot := null; new.expires_on := null;
  end if;
  if not public.module_enabled(new.business_id, 'series') then
    new.serial := null;
  end if;
  if new.location_id is not null and not exists
     (select 1 from public.locations where id = new.location_id and business_id = new.business_id) then
    raise exception 'Ubicación inexistente';
  end if;
  if new.to_location_id is not null and not exists
     (select 1 from public.locations where id = new.to_location_id and business_id = new.business_id) then
    raise exception 'Ubicación de destino inexistente';
  end if;

  entry := t = 'compra' or (t = 'ajuste' and new.quantity > 0);
  if entry then
    if p.track_lot and public.module_enabled(new.business_id, 'lotes') and new.lot is null then
      raise exception 'Indicá el lote de "%"', p.name;
    end if;
    if p.track_expiry and public.module_enabled(new.business_id, 'lotes') and new.expires_on is null then
      raise exception 'Indicá el vencimiento de "%"', p.name;
    end if;
    if p.track_serial and public.module_enabled(new.business_id, 'series') then
      if new.serial is null then raise exception 'Indicá el número de serie de "%"', p.name; end if;
      if new.quantity <> 1 then raise exception 'Con número de serie se carga de a 1 unidad'; end if;
    end if;
  end if;
  if new.serial is not null and abs(new.quantity) <> 1 and t <> 'transferencia' then
    raise exception 'Con número de serie se mueve de a 1 unidad';
  end if;

  if t = 'compra' then
    if new.quantity <= 0 then raise exception 'La cantidad debe ser mayor a 0'; end if;
    if coalesce(new.unit_price, 0) <= 0 then new.unit_price := p.unit_cost; end if;
    new.unit_cost := new.unit_price;
    new.total     := round(new.quantity * new.unit_price, 2);
    update public.products
       set unit_cost = case
             when p.stock > 0 and new.unit_price > 0
               then round((p.stock * p.unit_cost + new.quantity * new.unit_price) / (p.stock + new.quantity), 2)
             when new.unit_price > 0 then new.unit_price
             else p.unit_cost end,
           stock = p.stock + new.quantity
     where id = p.id;

  elsif t = 'venta' then
    if new.quantity <= 0 then raise exception 'La cantidad debe ser mayor a 0'; end if;
    if p.stock < new.quantity then
      raise exception 'Stock insuficiente de "%": hay % disponibles', p.name, trim_scale(p.stock);
    end if;
    if coalesce(new.unit_price, 0) <= 0 then new.unit_price := p.sale_price; end if;
    new.unit_cost := p.unit_cost;
    new.total     := round(new.quantity * new.unit_price, 2);
    update public.products set stock = p.stock - new.quantity where id = p.id;

  elsif t = 'ajuste' then
    if new.quantity = 0 then raise exception 'El ajuste no puede ser 0'; end if;
    if p.stock + new.quantity < 0 then
      raise exception 'El ajuste deja el stock de "%" en negativo (hay %)', p.name, trim_scale(p.stock);
    end if;
    new.unit_price := 0;
    new.unit_cost  := p.unit_cost;
    new.total      := 0;
    update public.products set stock = p.stock + new.quantity where id = p.id;

  elsif t = 'transferencia' then
    if not public.module_enabled(new.business_id, 'ubicaciones') then
      raise exception 'Prendé el módulo de ubicaciones para transferir';
    end if;
    if new.quantity <= 0 then raise exception 'La cantidad debe ser mayor a 0'; end if;
    if new.to_location_id is null then raise exception 'Indicá la ubicación de destino'; end if;
    if new.to_location_id = coalesce(new.location_id, public.default_location(new.business_id)) then
      raise exception 'El origen y el destino son la misma ubicación';
    end if;
    new.unit_price := 0;
    new.unit_cost  := p.unit_cost;
    new.total      := 0;
  end if;

  return new;
end $$;

-- Suma existencias en una ubicación/lote/serie y registra la asignación
create or replace function public.stock_in(
  p_mov uuid, p_business uuid, p_product uuid, p_location uuid,
  p_lot text, p_serial text, p_expires date, p_qty numeric)
returns void language plpgsql security definer set search_path = public as $$
declare si uuid;
begin
  if p_serial is not null and p_serial <> '' and exists (
      select 1 from public.stock_items
       where product_id = p_product and serial = p_serial and quantity > 0
         and not (location_id = p_location and lot = coalesce(p_lot, ''))) then
    raise exception 'El número de serie % ya está en stock', p_serial;
  end if;
  insert into public.stock_items(business_id, product_id, location_id, lot, serial, expires_on, quantity)
  values (p_business, p_product, p_location, coalesce(p_lot, ''), coalesce(p_serial, ''), p_expires, p_qty)
  on conflict (product_id, location_id, lot, serial) do update
     set quantity = public.stock_items.quantity + excluded.quantity,
         expires_on = coalesce(public.stock_items.expires_on, excluded.expires_on),
         updated_at = now()
  returning id into si;
  if p_serial is not null and p_serial <> '' and (select quantity from public.stock_items where id = si) > 1 then
    raise exception 'El número de serie % ya está en stock', p_serial;
  end if;
  if p_mov is not null then
    insert into public.movement_allocations(movement_id, stock_item_id, quantity) values (p_mov, si, p_qty);
  end if;
end $$;

-- Saca existencias: primero lo que vence antes y lo más antiguo (FEFO/FIFO).
-- Devuelve las partes tomadas (para transferirlas).
create or replace function public.stock_out(
  p_mov uuid, p_business uuid, p_product uuid, p_location uuid,
  p_lot text, p_serial text, p_qty numeric)
returns table (stock_item_id uuid, lot text, serial text, expires_on date, quantity numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  r record;
  remaining numeric := p_qty;
  take numeric;
  msg text;
begin
  for r in
    select s.* from public.stock_items s
     where s.product_id = p_product and s.business_id = p_business and s.quantity > 0
       and (p_location is null or s.location_id = p_location)
       and (p_lot is null or s.lot = p_lot)
       and (p_serial is null or s.serial = p_serial)
     order by s.expires_on nulls last, s.created_at, s.id
     for update
  loop
    exit when remaining <= 0;
    take := least(r.quantity, remaining);
    update public.stock_items set quantity = quantity - take, updated_at = now() where id = r.id;
    if p_mov is not null then
      insert into public.movement_allocations(movement_id, stock_item_id, quantity) values (p_mov, r.id, -take);
    end if;
    remaining := remaining - take;
    stock_item_id := r.id; lot := r.lot; serial := r.serial; expires_on := r.expires_on; quantity := take;
    return next;
  end loop;
  if remaining > 0 then
    select 'No hay suficiente "' || name || '"' into msg from public.products where id = p_product;
    if p_location is not null then msg := msg || ' en ' || (select code from public.locations where id = p_location); end if;
    if p_lot is not null then msg := msg || ' del lote ' || p_lot; end if;
    if p_serial is not null then msg := msg || ' con serie ' || p_serial; end if;
    raise exception '%: faltan %', msg, trim_scale(remaining);
  end if;
end $$;

-- Mueve las existencias detalladas (después de insertar)
create or replace function public.movements_after_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  t text := new.type::text;
  loc uuid;
  part record;
  p public.products%rowtype;
begin
  if new.product_id is null then return new; end if;
  loc := coalesce(new.location_id, public.default_location(new.business_id));

  if t = 'compra' or (t = 'ajuste' and new.quantity > 0) then
    perform public.stock_in(new.id, new.business_id, new.product_id, loc, new.lot, new.serial, new.expires_on, new.quantity);
  elsif t = 'venta' or (t = 'ajuste' and new.quantity < 0) then
    perform public.stock_out(new.id, new.business_id, new.product_id, new.location_id, new.lot, new.serial, abs(new.quantity));
  elsif t = 'transferencia' then
    for part in select * from public.stock_out(new.id, new.business_id, new.product_id, loc, new.lot, new.serial, new.quantity) loop
      perform public.stock_in(new.id, new.business_id, new.product_id, new.to_location_id,
                              nullif(part.lot, ''), nullif(part.serial, ''), part.expires_on, part.quantity);
    end loop;
  end if;

  -- Aviso de stock bajo
  if t in ('venta','ajuste') and public.module_enabled(new.business_id, 'notificaciones') then
    select * into p from public.products where id = new.product_id;
    if p.min_stock > 0 and p.stock <= p.min_stock then
      insert into public.notifications(business_id, kind, title, body, product_id, ref_key)
      values (new.business_id, 'stock_bajo', 'Stock bajo: ' || p.name,
              'Quedan ' || trim_scale(p.stock) || ' ' || p.unit || ' (mínimo ' || trim_scale(p.min_stock) || ')',
              p.id, 'stock_bajo:' || p.id || ':' || to_char(now(), 'YYYY-MM-DD'))
      on conflict (business_id, ref_key) do nothing;
    end if;
  end if;
  return new;
end $$;

-- Antes de borrar (deshacer): devuelve las existencias detalladas
create or replace function public.movements_before_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  a record;
  d numeric;
  pname text;
begin
  -- Se está borrando el negocio entero: no hay nada que revertir
  if not exists (select 1 from public.businesses where id = old.business_id) then return old; end if;
  if old.document_id is not null and coalesce(current_setting('stockfacil.voiding', true), '') <> 'on' then
    raise exception 'Este movimiento es parte del % #%: anulalo completo',
      (select case type when 'ticket' then 'ticket' when 'pedido' then 'pedido' when 'conteo' then 'conteo'
                        else 'documento de ' || type end from public.documents where id = old.document_id),
      (select number from public.documents where id = old.document_id);
  end if;
  if old.product_id is null then return old; end if;

  if exists (select 1 from public.movement_allocations where movement_id = old.id) then
    for a in select * from public.movement_allocations where movement_id = old.id loop
      update public.stock_items set quantity = quantity - a.quantity, updated_at = now()
       where id = a.stock_item_id and quantity - a.quantity >= 0;
      if not found then
        select name into pname from public.products where id = old.product_id;
        raise exception 'No se puede deshacer: ya no está la mercadería de "%" en esa ubicación/lote', pname;
      end if;
    end loop;
  else
    -- Movimientos anteriores a esta migración
    d := case old.type::text when 'compra' then -old.quantity when 'venta' then old.quantity
                             when 'ajuste' then -old.quantity else 0 end;
    if d > 0 then
      perform public.stock_in(null, old.business_id, old.product_id, public.default_location(old.business_id), null, null, null, d);
    elsif d < 0 then
      perform public.stock_out(null, old.business_id, old.product_id, null, null, null, -d);
    end if;
  end if;
  return old;
end $$;

drop trigger if exists movements_ai on public.movements;
create trigger movements_ai after insert on public.movements
  for each row execute function public.movements_after_insert();
drop trigger if exists movements_bd on public.movements;
create trigger movements_bd before delete on public.movements
  for each row execute function public.movements_before_delete();

-- Existencias iniciales: el stock actual queda en "General"
do $$
declare r record;
begin
  for r in select * from public.products where stock > 0
             and not exists (select 1 from public.stock_items s where s.product_id = products.id) loop
    insert into public.stock_items(business_id, product_id, location_id, quantity)
    values (r.business_id, r.id, public.default_location(r.business_id), r.stock);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. NOTIFICACIONES Y AUDITORÍA
-- ---------------------------------------------------------------------
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind        text not null,      -- stock_bajo, vencimiento, pedido_demorado, conteo
  title       text not null,
  body        text,
  product_id  uuid references public.products(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  ref_key     text not null,      -- evita avisos repetidos
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  sent_at     timestamptz,        -- enviado por Telegram
  unique (business_id, ref_key)
);
create index if not exists notifications_business_idx on public.notifications(business_id, created_at desc);

-- Genera avisos de vencimientos próximos y pedidos demorados
create or replace function public.refresh_notifications(p_business uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  n int := 0;
  dias int;
  k int;
  b public.businesses%rowtype;
begin
  select * into b from public.businesses where id = p_business;
  if not found or not ('notificaciones' = any(b.modules)) then return 0; end if;
  if auth.uid() is not null and not public.is_member(p_business) then raise exception 'Sin acceso'; end if;
  dias := coalesce(nullif(b.settings->>'dias_aviso_vencimiento', '')::int, 30);

  if 'lotes' = any(b.modules) then
    insert into public.notifications(business_id, kind, title, body, product_id, ref_key)
    select s.business_id, 'vencimiento',
           case when s.expires_on < current_date then 'Vencido: ' else 'Vence pronto: ' end || p.name,
           trim_scale(s.quantity) || ' ' || p.unit || coalesce(' del lote ' || nullif(s.lot, ''), '')
             || ' en ' || l.code || ' · vence ' || to_char(s.expires_on, 'DD/MM/YYYY'),
           p.id, 'vence:' || s.id || ':' || s.expires_on
      from public.stock_items s
      join public.products p on p.id = s.product_id
      join public.locations l on l.id = s.location_id
     where s.business_id = p_business and s.quantity > 0 and s.expires_on is not null
       and s.expires_on <= current_date + dias
    on conflict (business_id, ref_key) do nothing;
    get diagnostics k = row_count; n := n + k;
  end if;

  if 'pedidos' = any(b.modules) then
    insert into public.notifications(business_id, kind, title, body, document_id, ref_key)
    select d.business_id, 'pedido_demorado', 'Pedido #' || d.number || ' sin despachar',
           coalesce(d.party || ' · ', '') || 'cargado el ' || to_char(d.created_at at time zone b.timezone, 'DD/MM HH24:MI'),
           d.id, 'pedido:' || d.id
      from public.documents d
     where d.business_id = p_business and d.type = 'pedido' and d.status in ('abierto','preparando')
       and d.created_at < now() - interval '48 hours'
    on conflict (business_id, ref_key) do nothing;
    get diagnostics k = row_count; n := n + k;
  end if;
  return n;
end $$;

create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id     uuid,
  actor       text,
  table_name  text not null,
  action      text not null,
  row_id      text,
  changes     jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_log_business_idx on public.audit_log(business_id, created_at desc);

create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j  jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  oj jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  ch jsonb;
  bid uuid;
begin
  bid := coalesce(j->>'business_id', case when tg_table_name = 'businesses' then j->>'id' end)::uuid;
  if bid is null then return null; end if;
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(key, jsonb_build_object('antes', oj->key, 'despues', value)) into ch
      from jsonb_each(j)
     where value is distinct from oj->key
       and key not in ('updated_at','stock','unit_cost','api_key');   -- stock y costo los mueven los movimientos
    if ch is null then return null; end if;
  else
    ch := j - 'api_key';
  end if;
  if not exists (select 1 from public.businesses where id = bid) then return null; end if;
  insert into public.audit_log(business_id, user_id, actor, table_name, action, row_id, changes)
  values (bid, auth.uid(), case when tg_table_name = 'movements' then j->>'created_by' end,
          tg_table_name, lower(tg_op), coalesce(j->>'id', j->>'user_id'), ch);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['products','movements','documents','business_members','locations','businesses','business_invites'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                    for each row execute function public.audit_trigger()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 8. HISTORIAL DEL ASISTENTE
-- ---------------------------------------------------------------------
create table if not exists public.assistant_messages (
  id          bigint generated always as identity primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id     uuid,
  chat_id     bigint,                -- Telegram
  role        text not null check (role in ('user','assistant')),
  content     text not null,
  image_url   text,
  created_at  timestamptz not null default now()
);
create index if not exists assistant_messages_user_idx on public.assistant_messages(business_id, user_id, created_at desc);
create index if not exists assistant_messages_chat_idx on public.assistant_messages(chat_id, created_at desc);

-- ---------------------------------------------------------------------
-- 9. TELEGRAM POR PERSONA
-- ---------------------------------------------------------------------
alter table public.telegram_links add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.link_codes     add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.link_codes     alter column user_id set default auth.uid();
-- Vínculos existentes: los creó el dueño
update public.telegram_links t set user_id = b.owner_id from public.businesses b
 where b.id = t.business_id and t.user_id is null;

-- ---------------------------------------------------------------------
-- 10. OPERACIONES (funciones que usan el panel, el bot y el asistente)
-- ---------------------------------------------------------------------

-- Registra un ticket, una compra, una recepción o un pedido con varias líneas.
-- p_lines: [{product_id, quantity, unit_price?, location_id?, lot?, serial?, expires_on?, note?}]
create or replace function public.register_document(
  p_business uuid, p_type text, p_lines jsonb,
  p_party text default null, p_payment text default null, p_note text default null,
  p_source text default 'web', p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := public._actor(p_user);
  d    public.documents%rowtype;
  l    jsonb;
  m    public.movements%rowtype;
  p    public.products%rowtype;
  lid  uuid;
  tot  numeric := 0;
  pos  int := 0;
  perm text;
  q    numeric;
  price numeric;
begin
  if p_type not in ('ticket','compra','recepcion','pedido') then
    raise exception 'Tipo de documento inválido';
  end if;
  perm := case p_type when 'ticket' then 'vender' when 'pedido' then 'pedidos' else 'reponer' end;
  if not public.has_perm(p_business, perm, uid) then
    raise exception 'No tenés permiso para esta operación';
  end if;
  if p_type = 'recepcion' and not public.module_enabled(p_business, 'recepciones') then
    raise exception 'El módulo de recepciones no está prendido';
  end if;
  if p_type = 'pedido' and not public.module_enabled(p_business, 'pedidos') then
    raise exception 'El módulo de pedidos no está prendido';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Agregá al menos un producto';
  end if;
  if p_source not in ('web','telegram','asistente') then p_source := 'web'; end if;

  insert into public.documents(business_id, type, status, party, payment_method, note, created_by, closed_at)
  values (p_business, p_type, case when p_type = 'pedido' then 'abierto' else 'cerrado' end,
          nullif(trim(p_party), ''), nullif(trim(p_payment), ''), nullif(trim(p_note), ''), uid,
          case when p_type = 'pedido' then null else now() end)
  returning * into d;

  for l in select * from jsonb_array_elements(p_lines) loop
    pos := pos + 1;
    select * into p from public.products where id = (l->>'product_id')::uuid and business_id = p_business;
    if not found then raise exception 'Producto inexistente (línea %)', pos; end if;
    q := (l->>'quantity')::numeric;
    if q is null or q <= 0 then raise exception 'Cantidad inválida para "%"', p.name; end if;
    price := coalesce(nullif(l->>'unit_price', '')::numeric, 0);

    if p_type = 'pedido' then
      if p.is_group then raise exception '"%" agrupa variantes: elegí el talle o color', p.name; end if;
      if price <= 0 then price := p.sale_price; end if;
      tot := tot + round(q * price, 2);
    else
      insert into public.movements(business_id, product_id, type, quantity, unit_price, note, source, created_by,
                                   document_id, location_id, lot, serial, expires_on)
      values (p_business, p.id, (case when p_type = 'ticket' then 'venta' else 'compra' end)::public.movement_type,
              q, price, coalesce(nullif(l->>'note', ''), nullif(trim(p_note), '')), p_source, uid::text,
              d.id, nullif(l->>'location_id', '')::uuid, nullif(l->>'lot', ''), nullif(l->>'serial', ''),
              nullif(l->>'expires_on', '')::date)
      returning * into m;
      price := m.unit_price;
      tot := tot + m.total;
    end if;

    lid := nullif(l->>'location_id', '')::uuid;
    insert into public.document_lines(document_id, business_id, position, product_id, product_name, quantity,
                                      unit_price, location_id, lot, serial, expires_on, note)
    values (d.id, p_business, pos, p.id, p.name, q, price, lid,
            nullif(l->>'lot', ''), nullif(l->>'serial', ''), nullif(l->>'expires_on', '')::date, nullif(l->>'note', ''));
  end loop;

  update public.documents set total = tot where id = d.id;
  return jsonb_build_object('document_id', d.id, 'type', p_type, 'number', d.number, 'total', tot, 'lines', pos);
end $$;

-- Anula un documento: devuelve el stock de sus movimientos.
-- El vendedor sólo puede anular sus propios tickets del día.
create or replace function public.void_document(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  tz  text;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or public.member_role(d.business_id, uid) is null then
    raise exception 'Documento inexistente';
  end if;
  if d.status = 'anulado' then raise exception 'Ya estaba anulado'; end if;
  select timezone into tz from public.businesses where id = d.business_id;

  if d.type in ('ticket','compra','recepcion') then
    if not (public.has_perm(d.business_id, 'deshacer', uid)
            or (d.type = 'ticket' and d.created_by = uid and public.has_perm(d.business_id, 'vender', uid)
                and (d.created_at at time zone tz)::date = (now() at time zone tz)::date)) then
      raise exception 'Sólo podés anular tus ventas de hoy';
    end if;
    perform set_config('stockfacil.voiding', 'on', true);
    delete from public.movements where document_id = d.id;
    perform set_config('stockfacil.voiding', 'off', true);
  elsif d.type = 'pedido' then
    if d.status = 'despachado' then
      raise exception 'El pedido ya se despachó: anulá las ventas generadas desde Movimientos';
    end if;
    if not (public.has_perm(d.business_id, 'pedidos', uid) or public.has_perm(d.business_id, 'deposito', uid)) then
      raise exception 'No tenés permiso para anular pedidos';
    end if;
  elsif d.type = 'conteo' then
    if d.status = 'cerrado' then raise exception 'El conteo ya se cerró'; end if;
    if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'ajustar', uid)) then
      raise exception 'No tenés permiso';
    end if;
  end if;

  update public.documents set status = 'anulado', closed_at = now() where id = d.id;
  return jsonb_build_object('ok', true, 'document_id', d.id, 'number', d.number, 'type', d.type);
end $$;

-- Lista de picking: de qué ubicación y lote sacar cada línea (primero lo que vence antes)
create or replace function public.picking_list(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := public._actor(p_user);
  d    public.documents%rowtype;
  ln   record;
  s    record;
  used jsonb := '{}'::jsonb;
  need numeric;
  avail numeric;
  take numeric;
  sugg jsonb;
  out  jsonb := '[]'::jsonb;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  for ln in select * from public.document_lines where document_id = d.id order by position loop
    need := ln.quantity;
    sugg := '[]'::jsonb;
    for s in select si.*, l.code as loc_code, l.name as loc_name
               from public.stock_items si join public.locations l on l.id = si.location_id
              where si.product_id = ln.product_id and si.quantity > 0
              order by si.expires_on nulls last, l.code, si.created_at loop
      exit when need <= 0;
      avail := s.quantity - coalesce((used->>s.id::text)::numeric, 0);
      continue when avail <= 0;
      take := least(avail, need);
      used := used || jsonb_build_object(s.id::text, coalesce((used->>s.id::text)::numeric, 0) + take);
      need := need - take;
      sugg := sugg || jsonb_build_object('location_id', s.location_id, 'location', s.loc_code, 'location_name', s.loc_name,
                                         'lot', nullif(s.lot, ''), 'serial', nullif(s.serial, ''),
                                         'expires_on', s.expires_on, 'quantity', take);
    end loop;
    out := out || jsonb_build_object('line_id', ln.id, 'product_id', ln.product_id, 'product', ln.product_name,
                                     'quantity', ln.quantity, 'picked', ln.picked, 'missing', greatest(need, 0),
                                     'from', sugg);
  end loop;
  return jsonb_build_object('document_id', d.id, 'number', d.number, 'status', d.status, 'party', d.party, 'lines', out);
end $$;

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
  update public.document_lines set picked = p_qty where id = p_line;
  update public.documents set status = 'preparando' where id = d.id and status = 'abierto';
end $$;

-- Despacha un pedido: genera las ventas. Si se empezó el picking, sale lo preparado.
create or replace function public.dispatch_order(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  ln  record;
  q   numeric;
  m   public.movements%rowtype;
  tot numeric := 0;
  n   int := 0;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'pedido' or public.member_role(d.business_id, uid) is null then
    raise exception 'Pedido inexistente';
  end if;
  if d.status not in ('abierto','preparando') then raise exception 'El pedido ya está %', d.status; end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'vender', uid)) then
    raise exception 'No tenés permiso para despachar';
  end if;
  for ln in select * from public.document_lines where document_id = d.id order by position loop
    q := case when d.status = 'preparando' then ln.picked else ln.quantity end;
    continue when q <= 0;
    insert into public.movements(business_id, product_id, type, quantity, unit_price, note, source, created_by, document_id)
    values (d.business_id, ln.product_id, 'venta', q, ln.unit_price,
            'Pedido #' || d.number || coalesce(' · ' || d.party, ''), 'web', uid::text, d.id)
    returning * into m;
    tot := tot + m.total;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'No hay nada preparado para despachar'; end if;
  update public.documents set status = 'despachado', closed_at = now(), total = tot where id = d.id;
  return jsonb_build_object('ok', true, 'number', d.number, 'total', tot, 'lines', n);
end $$;

-- Conteo de inventario: arranca con lo que figura en una ubicación (o en todas)
create or replace function public.start_count(p_business uuid, p_location uuid default null, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  n   int;
begin
  if not (public.has_perm(p_business, 'deposito', uid) or public.has_perm(p_business, 'ajustar', uid)) then
    raise exception 'No tenés permiso para contar';
  end if;
  if not public.module_enabled(p_business, 'auditoria') then
    raise exception 'El módulo de auditoría y conteos no está prendido';
  end if;
  insert into public.documents(business_id, type, status, location_id, created_by)
  values (p_business, 'conteo', 'abierto', p_location, uid) returning * into d;
  insert into public.document_lines(document_id, business_id, position, product_id, product_name, expected,
                                    location_id, lot, serial, expires_on)
  select d.id, p_business, row_number() over (order by l.code, p.name, s.lot, s.serial), s.product_id, p.name, s.quantity,
         s.location_id, nullif(s.lot, ''), nullif(s.serial, ''), s.expires_on
    from public.stock_items s
    join public.products p on p.id = s.product_id and p.active
    join public.locations l on l.id = s.location_id
   where s.business_id = p_business and s.quantity > 0
     and (p_location is null or s.location_id = p_location);
  get diagnostics n = row_count;
  return jsonb_build_object('document_id', d.id, 'number', d.number, 'lines', n);
end $$;

create or replace function public.set_counted(p_line uuid, p_qty numeric, p_user uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  ln  public.document_lines%rowtype;
  d   public.documents%rowtype;
begin
  select * into ln from public.document_lines where id = p_line;
  if not found then raise exception 'Línea inexistente'; end if;
  select * into d from public.documents where id = ln.document_id;
  if d.type <> 'conteo' or d.status <> 'abierto' then raise exception 'El conteo no está abierto'; end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'ajustar', uid)) then
    raise exception 'No tenés permiso';
  end if;
  if p_qty is not null and p_qty < 0 then raise exception 'Cantidad inválida'; end if;
  update public.document_lines set counted = p_qty where id = p_line;
end $$;

-- Agrega al conteo algo que apareció y no figuraba
create or replace function public.add_count_line(
  p_document uuid, p_product uuid, p_qty numeric, p_location uuid default null,
  p_lot text default null, p_serial text default null, p_expires date default null, p_user uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  p   public.products%rowtype;
  lid uuid;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.type <> 'conteo' or d.status <> 'abierto' then raise exception 'El conteo no está abierto'; end if;
  if not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'ajustar', uid)) then
    raise exception 'No tenés permiso';
  end if;
  select * into p from public.products where id = p_product and business_id = d.business_id and not is_group;
  if not found then raise exception 'Producto inexistente'; end if;
  insert into public.document_lines(document_id, business_id, position, product_id, product_name, expected, counted,
                                    location_id, lot, serial, expires_on)
  values (d.id, d.business_id, (select coalesce(max(position), 0) + 1 from public.document_lines where document_id = d.id),
          p.id, p.name, 0, p_qty, coalesce(p_location, d.location_id, public.default_location(d.business_id)),
          nullif(trim(p_lot), ''), nullif(trim(p_serial), ''), p_expires)
  returning id into lid;
  return lid;
end $$;

-- Cierra el conteo: ajusta las diferencias contra el stock actual
create or replace function public.close_count(p_document uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := public._actor(p_user);
  d    public.documents%rowtype;
  ln   record;
  cur  numeric;
  diff numeric;
  n    int := 0;
  bset jsonb;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'conteo' or public.member_role(d.business_id, uid) is null then
    raise exception 'Conteo inexistente';
  end if;
  if d.status <> 'abierto' then raise exception 'El conteo ya está %', d.status; end if;
  select settings into bset from public.businesses where id = d.business_id;
  if coalesce(bset->>'conteo_requiere_aprobacion', 'false') = 'true' then
    if not public.has_perm(d.business_id, 'ajustar', uid) then
      raise exception 'El cierre del conteo lo aprueba el dueño';
    end if;
  elsif not (public.has_perm(d.business_id, 'deposito', uid) or public.has_perm(d.business_id, 'ajustar', uid)) then
    raise exception 'No tenés permiso';
  end if;

  for ln in select * from public.document_lines where document_id = d.id and counted is not null order by position loop
    select coalesce(sum(quantity), 0) into cur from public.stock_items
     where product_id = ln.product_id
       and location_id = coalesce(ln.location_id, public.default_location(d.business_id))
       and lot = coalesce(ln.lot, '') and serial = coalesce(ln.serial, '');
    diff := ln.counted - cur;
    continue when diff = 0;
    insert into public.movements(business_id, product_id, type, quantity, note, source, created_by, document_id,
                                 location_id, lot, serial, expires_on)
    values (d.business_id, ln.product_id, 'ajuste', diff, 'Conteo #' || d.number, 'web', uid::text, d.id,
            ln.location_id, ln.lot, ln.serial, ln.expires_on);
    n := n + 1;
  end loop;
  update public.documents set status = 'cerrado', closed_at = now() where id = d.id;

  if n > 0 and public.module_enabled(d.business_id, 'notificaciones') then
    insert into public.notifications(business_id, kind, title, body, document_id, ref_key)
    values (d.business_id, 'conteo', 'Conteo #' || d.number || ' con diferencias',
            n || ' producto(s) ajustados', d.id, 'conteo:' || d.id)
    on conflict do nothing;
  end if;
  return jsonb_build_object('ok', true, 'number', d.number, 'ajustes', n);
end $$;

-- Transferir stock entre ubicaciones (depósito o dueño)
create or replace function public.transfer_stock(
  p_business uuid, p_product uuid, p_qty numeric, p_to uuid,
  p_from uuid default null, p_lot text default null, p_note text default null, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  m   public.movements%rowtype;
begin
  if not public.has_perm(p_business, 'deposito', uid) then raise exception 'No tenés permiso para transferir'; end if;
  insert into public.movements(business_id, product_id, type, quantity, location_id, to_location_id, lot, note, source, created_by)
  values (p_business, p_product, 'transferencia', p_qty, p_from, p_to, nullif(trim(p_lot), ''), nullif(trim(p_note), ''), 'web', uid::text)
  returning * into m;
  return jsonb_build_object('ok', true, 'movement_id', m.id);
end $$;

-- Lista de reposición sugerida: lo que está en el mínimo o por debajo
create or replace function public.replenishment_list(p_business uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare uid uuid := public._actor(p_user);
begin
  if not public.has_perm(p_business, 'reponer', uid) then raise exception 'No tenés permiso'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'product_id', p.id, 'name', p.name, 'unit', p.unit, 'stock', p.stock, 'min_stock', p.min_stock,
             'unit_cost', case when public.has_perm(p_business, 'ver_costos', uid) then p.unit_cost end,
             'suggested', greatest(p.min_stock * 2 - p.stock, 1)) order by p.stock - p.min_stock, p.name)
      from public.products p
     where p.business_id = p_business and p.active and not p.is_group
       and p.min_stock > 0 and p.stock <= p.min_stock), '[]'::jsonb);
end $$;

-- Ventas propias de hoy (vista simple del vendedor)
create or replace function public.my_day(p_business uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  tz  text;
begin
  if public.member_role(p_business, uid) is null then raise exception 'Sin acceso'; end if;
  select timezone into tz from public.businesses where id = p_business;
  return (
    select jsonb_build_object(
      'tickets', count(*) filter (where status <> 'anulado'),
      'total', coalesce(sum(total) filter (where status <> 'anulado'), 0),
      'list', coalesce(jsonb_agg(jsonb_build_object(
          'id', d.id, 'number', d.number, 'total', d.total, 'status', d.status, 'payment_method', d.payment_method,
          'party', d.party, 'created_at', d.created_at,
          'lines', (select jsonb_agg(jsonb_build_object('product', l.product_name, 'quantity', l.quantity,
                                                        'unit_price', l.unit_price) order by l.position)
                      from public.document_lines l where l.document_id = d.id)) order by d.created_at desc), '[]'::jsonb))
      from public.documents d
     where d.business_id = p_business and d.type = 'ticket' and d.created_by = uid
       and (d.created_at at time zone tz)::date = (now() at time zone tz)::date);
end $$;

-- Invitar usuarios (sólo el dueño)
create or replace function public.invite_member(p_business uuid, p_email text, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  em  text := lower(trim(p_email));
  uid uuid;
begin
  if not public.has_perm(p_business, 'usuarios') then raise exception 'Sólo el dueño puede invitar'; end if;
  if not public.module_enabled(p_business, 'multiusuario') then raise exception 'Prendé el módulo multiusuario'; end if;
  if p_role not in ('dueno','vendedor','deposito') then raise exception 'Rol inválido'; end if;
  if p_role = 'deposito' and (select plan from public.businesses where id = p_business) <> 'industrial' then
    raise exception 'El rol depósito es del nivel industrial';
  end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email inválido'; end if;
  -- Si ya tiene cuenta, entra directo
  select id into uid from auth.users where lower(email) = em;
  if uid is not null then
    insert into public.business_members(business_id, user_id, role, email) values (p_business, uid, p_role, em)
    on conflict (business_id, user_id) do update set role = excluded.role;
    return jsonb_build_object('status', 'agregado');
  end if;
  insert into public.business_invites(business_id, email, role) values (p_business, em, p_role)
  on conflict (business_id, email) where accepted_at is null do update set role = excluded.role;
  return jsonb_build_object('status', 'invitado');
end $$;

-- ---------------------------------------------------------------------
-- 11. DASHBOARD (excluye los "modelos" de variantes)
-- ---------------------------------------------------------------------
create or replace function public.get_dashboard(
  p_business uuid,
  p_from     timestamptz default date_trunc('month', now()),
  p_to       timestamptz default now(),
  p_tz       text        default 'America/Argentina/Buenos_Aires'
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  k jsonb; serie jsonb; top jsonb; bajo jsonb; st jsonb; hist jsonb;
  ventas numeric; costo numeric; compras numeric; gastos numeric; ingresos numeric;
begin
  -- Sólo el dueño ve el dashboard. El bot (service role) no tiene auth.uid().
  if auth.uid() is not null and not public.owns_business(p_business) then
    raise exception 'Sin acceso a este negocio';
  end if;

  select coalesce(sum(total) filter (where type = 'venta'), 0),
         coalesce(sum(quantity * unit_cost) filter (where type = 'venta'), 0),
         coalesce(sum(total) filter (where type = 'compra'), 0),
         coalesce(sum(total) filter (where type = 'gasto'), 0),
         coalesce(sum(total) filter (where type = 'ingreso'), 0),
         jsonb_build_object(
           'cantidad_ventas',   coalesce(count(distinct coalesce(document_id, id)) filter (where type = 'venta'), 0),
           'unidades_vendidas', coalesce(sum(quantity) filter (where type = 'venta'), 0))
    into ventas, costo, compras, gastos, ingresos, k
    from public.movements
   where business_id = p_business and created_at >= p_from and created_at < p_to;

  k := k || jsonb_build_object(
    'ventas',          ventas,
    'costo_ventas',    round(costo, 2),
    'ganancia_bruta',  round(ventas - costo, 2),
    'margen',          case when ventas > 0 then round((ventas - costo) / ventas * 100, 1) else 0 end,
    'compras',         compras,
    'gastos',          gastos,
    'otros_ingresos',  ingresos,
    'ganancia_neta',   round(ventas - costo + ingresos - gastos, 2),
    'entradas',        ventas + ingresos,
    'salidas',         compras + gastos,
    'balance_caja',    ventas + ingresos - compras - gastos,
    'ticket_promedio', case when (k->>'cantidad_ventas')::int > 0
                            then round(ventas / (k->>'cantidad_ventas')::int, 2) else 0 end
  );

  select coalesce(jsonb_agg(jsonb_build_object(
           'fecha',    d::date,
           'ventas',   coalesce(x.ventas, 0),
           'ganancia', coalesce(x.ganancia, 0),
           'entradas', coalesce(x.entradas, 0),
           'salidas',  coalesce(x.salidas, 0)) order by d), '[]'::jsonb)
    into serie
    from generate_series((p_from at time zone p_tz)::date,
                         ((p_to - interval '1 second') at time zone p_tz)::date,
                         interval '1 day') d
    left join (
      select (created_at at time zone p_tz)::date as dia,
             sum(total) filter (where type = 'venta') as ventas,
             round(sum(total - quantity * unit_cost) filter (where type = 'venta'), 2) as ganancia,
             sum(total) filter (where type in ('venta','ingreso')) as entradas,
             sum(total) filter (where type in ('compra','gasto')) as salidas
        from public.movements
       where business_id = p_business and created_at >= p_from and created_at < p_to
       group by 1
    ) x on x.dia = d::date;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.ventas desc), '[]'::jsonb) into top
    from (
      select p.id, p.name as nombre,
             sum(m.quantity) as unidades,
             sum(m.total) as ventas,
             round(sum(m.total - m.quantity * m.unit_cost), 2) as ganancia
        from public.movements m
        join public.products p on p.id = m.product_id
       where m.business_id = p_business and m.type = 'venta'
         and m.created_at >= p_from and m.created_at < p_to
       group by p.id, p.name
       order by sum(m.total) desc
       limit 5
    ) t;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'nombre', name, 'stock', stock, 'min_stock', min_stock, 'unit', unit) order by stock), '[]'::jsonb)
    into bajo
    from public.products
   where business_id = p_business and active and not is_group and stock <= min_stock;

  select jsonb_build_object(
           'productos',   count(*),
           'unidades',    coalesce(sum(stock), 0),
           'valor_costo', round(coalesce(sum(stock * unit_cost), 0), 2),
           'valor_venta', round(coalesce(sum(stock * sale_price), 0), 2),
           'ganancia_potencial', round(coalesce(sum(stock * (sale_price - unit_cost)), 0), 2))
    into st
    from public.products
   where business_id = p_business and active and not is_group;

  select jsonb_build_object(
           'invertido_total', coalesce(sum(total) filter (where type = 'compra'), 0),
           'ventas_total',    coalesce(sum(total) filter (where type = 'venta'), 0),
           'gastos_total',    coalesce(sum(total) filter (where type = 'gasto'), 0),
           'ganancia_total',  round(
               coalesce(sum(total - quantity * unit_cost) filter (where type = 'venta'), 0)
             + coalesce(sum(total) filter (where type = 'ingreso'), 0)
             - coalesce(sum(total) filter (where type = 'gasto'), 0), 2))
    into hist
    from public.movements
   where business_id = p_business;

  return jsonb_build_object(
    'desde', p_from, 'hasta', p_to,
    'kpis', k, 'serie', serie, 'top', top,
    'bajo_stock', bajo, 'stock', st, 'historico', hist);
end $$;

-- ---------------------------------------------------------------------
-- 12. VISTA DEL CATÁLOGO PARA TODOS LOS USUARIOS (sin costos)
-- ---------------------------------------------------------------------
create or replace view public.catalog as
select p.id, p.business_id, p.name, p.sku, p.category, p.brand, p.barcode, p.description, p.sale_price,
       p.stock, p.min_stock, p.unit, p.image_url, p.attributes, p.parent_id, p.is_group,
       p.track_lot, p.track_expiry, p.track_serial, p.weight_kg, p.length_cm, p.width_cm, p.height_cm,
       p.active, p.created_at, p.updated_at,
       coalesce((select sum(l.quantity - l.picked) from public.document_lines l
                   join public.documents d on d.id = l.document_id
                  where l.product_id = p.id and d.type = 'pedido' and d.status in ('abierto','preparando')), 0) as committed
  from public.products p
 where public.is_member(p.business_id);

-- ---------------------------------------------------------------------
-- 13. SEGURIDAD (Row Level Security y permisos de columnas)
-- ---------------------------------------------------------------------
alter table public.business_members     enable row level security;
alter table public.business_invites     enable row level security;
alter table public.locations            enable row level security;
alter table public.stock_items          enable row level security;
alter table public.documents            enable row level security;
alter table public.document_lines       enable row level security;
alter table public.movement_allocations enable row level security;
alter table public.notifications        enable row level security;
alter table public.audit_log            enable row level security;
alter table public.assistant_messages   enable row level security;

-- Negocios: los miembros ven, el dueño edita
drop policy if exists "businesses_owner" on public.businesses;
drop policy if exists "businesses_select" on public.businesses;
drop policy if exists "businesses_insert" on public.businesses;
drop policy if exists "businesses_update" on public.businesses;
drop policy if exists "businesses_delete" on public.businesses;
create policy "businesses_select" on public.businesses for select using (public.is_member(id) or owner_id = auth.uid());
create policy "businesses_insert" on public.businesses for insert with check (owner_id = auth.uid());
create policy "businesses_update" on public.businesses for update using (public.owns_business(id)) with check (public.owns_business(id));
create policy "businesses_delete" on public.businesses for delete using (owner_id = auth.uid());

-- La API key y el plan no se leen/escriben directo: el plan lo cambia un admin,
-- la clave se lee con get_api_key() (sólo el dueño).
revoke select, insert, update on public.businesses from anon, authenticated;
grant select (id, owner_id, name, currency, created_at, rubro, plan, modules, settings, timezone)
  on public.businesses to authenticated;
grant insert (owner_id, name, currency, rubro, modules, timezone) on public.businesses to authenticated;
grant update (name, currency, rubro, modules, settings, timezone) on public.businesses to authenticated;

create or replace function public.get_api_key(p_business uuid)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_business(p_business) then raise exception 'Sin acceso'; end if;
  return (select api_key from public.businesses where id = p_business);
end $$;

-- Miembros
drop policy if exists "members_select" on public.business_members;
drop policy if exists "members_update" on public.business_members;
drop policy if exists "members_delete" on public.business_members;
create policy "members_select" on public.business_members for select using (public.is_member(business_id));
create policy "members_update" on public.business_members for update
  using (public.has_perm(business_id, 'usuarios')) with check (public.has_perm(business_id, 'usuarios'));
create policy "members_delete" on public.business_members for delete
  using (public.has_perm(business_id, 'usuarios') or user_id = auth.uid());
revoke insert, update on public.business_members from anon, authenticated;
grant update (role, name) on public.business_members to authenticated;

drop policy if exists "invites_owner" on public.business_invites;
create policy "invites_owner" on public.business_invites for select using (public.has_perm(business_id, 'usuarios'));
drop policy if exists "invites_delete" on public.business_invites;
create policy "invites_delete" on public.business_invites for delete using (public.has_perm(business_id, 'usuarios'));
revoke insert, update on public.business_invites from anon, authenticated;

-- Productos: tabla completa (con costos) sólo para el dueño; el resto usa la vista "catalog"
-- (la política products_owner de schema.sql sigue vigente con el nuevo owns_business)

-- Movimientos: el dueño ve y carga todo; el resto opera con las funciones de arriba
drop policy if exists "movements_select" on public.movements;
drop policy if exists "movements_insert" on public.movements;
drop policy if exists "movements_delete" on public.movements;
create policy "movements_select" on public.movements for select using (public.owns_business(business_id));
create policy "movements_insert" on public.movements for insert with check (public.owns_business(business_id));
create policy "movements_delete" on public.movements for delete using (public.owns_business(business_id));

-- Ubicaciones y existencias
drop policy if exists "locations_select" on public.locations;
drop policy if exists "locations_write" on public.locations;
create policy "locations_select" on public.locations for select using (public.is_member(business_id));
create policy "locations_write" on public.locations for all
  using (public.has_perm(business_id, 'configurar')) with check (public.has_perm(business_id, 'configurar'));
drop policy if exists "stock_items_select" on public.stock_items;
create policy "stock_items_select" on public.stock_items for select using (public.is_member(business_id));
revoke insert, update, delete on public.stock_items from anon, authenticated;
drop policy if exists "allocations_select" on public.movement_allocations;
create policy "allocations_select" on public.movement_allocations for select
  using (exists (select 1 from public.movements m where m.id = movement_id and public.owns_business(m.business_id)));
revoke insert, update, delete on public.movement_allocations from anon, authenticated;

-- Documentos: el dueño ve todo; cada uno ve los suyos; pedidos y conteos los ve todo el equipo
drop policy if exists "documents_select" on public.documents;
create policy "documents_select" on public.documents for select using (
  public.owns_business(business_id)
  or (public.is_member(business_id) and (created_by = auth.uid() or type in ('pedido','conteo'))));
drop policy if exists "document_lines_select" on public.document_lines;
create policy "document_lines_select" on public.document_lines for select using (
  exists (select 1 from public.documents d where d.id = document_id));   -- hereda la política de documents
revoke insert, update, delete on public.documents, public.document_lines from anon, authenticated;

-- Notificaciones: las ve el equipo; marcar como leída
drop policy if exists "notifications_select" on public.notifications;
drop policy if exists "notifications_update" on public.notifications;
create policy "notifications_select" on public.notifications for select using (public.is_member(business_id));
create policy "notifications_update" on public.notifications for update
  using (public.is_member(business_id)) with check (public.is_member(business_id));
revoke insert, update, delete on public.notifications from anon, authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Auditoría: sólo el dueño
drop policy if exists "audit_select" on public.audit_log;
create policy "audit_select" on public.audit_log for select using (public.owns_business(business_id));
revoke insert, update, delete on public.audit_log from anon, authenticated;

-- Historial del asistente: cada uno el suyo
drop policy if exists "assistant_select" on public.assistant_messages;
drop policy if exists "assistant_delete" on public.assistant_messages;
create policy "assistant_select" on public.assistant_messages for select using (user_id = auth.uid());
create policy "assistant_delete" on public.assistant_messages for delete using (user_id = auth.uid());
revoke insert, update on public.assistant_messages from anon, authenticated;

-- Telegram: cada uno vincula su chat; el dueño ve y desvincula todos
drop policy if exists "tg_links_select" on public.telegram_links;
drop policy if exists "tg_links_delete" on public.telegram_links;
create policy "tg_links_select" on public.telegram_links for select
  using (public.owns_business(business_id) or user_id = auth.uid());
create policy "tg_links_delete" on public.telegram_links for delete
  using (public.owns_business(business_id) or user_id = auth.uid());
drop policy if exists "link_codes_owner" on public.link_codes;
drop policy if exists "link_codes_member" on public.link_codes;
create policy "link_codes_member" on public.link_codes for all
  using (public.is_member(business_id) and user_id = auth.uid())
  with check (public.is_member(business_id) and user_id = auth.uid());

-- Fotos: cualquier miembro puede subir (p. ej. fotos al asistente); borrar sólo el dueño
drop policy if exists "product_images_insert" on storage.objects;
create policy "product_images_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images'
              and public.is_member(((storage.foldername(name))[1])::uuid));

-- Funciones: nada para usuarios anónimos; las que reciben p_user sólo las usa el servidor
-- con service role (con sesión siempre se usa el usuario de la sesión).
do $$
declare f text;
begin
  foreach f in array array[
    'normalize_modules(text[],text)', 'module_enabled(uuid,text)', 'member_role(uuid,uuid)',
    'role_perms(text,jsonb)', 'has_perm(uuid,text,uuid)', 'is_member(uuid)', 'owns_business(uuid)',
    'is_platform_admin()', '_actor(uuid)', 'member_access(uuid,uuid)', 'my_access(uuid)', 'accept_invites()',
    'set_business_plan(uuid,text)', 'default_location(uuid)',
    'stock_in(uuid,uuid,uuid,uuid,text,text,date,numeric)', 'stock_out(uuid,uuid,uuid,uuid,text,text,numeric)',
    'refresh_notifications(uuid)', 'register_document(uuid,text,jsonb,text,text,text,text,uuid)',
    'void_document(uuid,uuid)', 'picking_list(uuid,uuid)', 'set_line_picked(uuid,numeric,uuid)',
    'dispatch_order(uuid,uuid)', 'start_count(uuid,uuid,uuid)', 'set_counted(uuid,numeric,uuid)',
    'add_count_line(uuid,uuid,numeric,uuid,text,text,date,uuid)', 'close_count(uuid,uuid)',
    'replenishment_list(uuid,uuid)', 'my_day(uuid,uuid)', 'transfer_stock(uuid,uuid,numeric,uuid,uuid,text,text,uuid)', 'invite_member(uuid,text,text)',
    'get_api_key(uuid)', 'get_dashboard(uuid,timestamptz,timestamptz,text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- Internas: sólo el servidor
  foreach f in array array['stock_in(uuid,uuid,uuid,uuid,text,text,date,numeric)',
                           'stock_out(uuid,uuid,uuid,uuid,text,text,numeric)', 'member_access(uuid,uuid)'] loop
    execute format('revoke execute on function public.%s from authenticated', f);
  end loop;
end $$;

revoke all on public.catalog from anon;
grant select on public.catalog to authenticated, service_role;

-- Realtime: el panel se actualiza con ventas de otros usuarios y avisos
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.notifications; exception when others then null; end;
    begin alter publication supabase_realtime add table public.documents;     exception when others then null; end;
  end if;
end $$;
