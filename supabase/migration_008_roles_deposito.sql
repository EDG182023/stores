-- =====================================================================
--  StockFácil · Migración 008: roles por trabajo y picking con responsable
--  Correr DESPUÉS de la 007. Se puede correr más de una vez.
--
--  Roles del negocio:
--    dueno     : todo
--    encargado : (nuevo) maneja el depósito: recepción, picking, conteos,
--                ajustes, posiciones y reglas. NO ve costos, caja, plan
--                ni usuarios.
--    vendedor  : igual que antes
--    deposito  : se muestra como "Operario". El dueño le tilda las tareas
--                que hace (recibir, preparar, contar, mover). Sin "recibir"
--                no puede registrar recepciones.
--
--  Los roles de depósito ya no dependen del plan Industrial: alcanza con
--  tener prendido algún módulo de depósito (un Comercio con el adicional
--  Ubicaciones o Pedidos también puede sumar operarios).
--
--  Picking: el pedido queda a nombre de quien lo empieza a preparar.
--  Otro operario no lo puede tocar; el dueño o el encargado sí.
-- =====================================================================

do $$
begin
  if to_regclass('public.picking_rules') is null then
    raise exception 'Corré primero migration_007 (posiciones, picking y recepción)';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. ROLES Y TAREAS
-- ---------------------------------------------------------------------
do $$
declare c record;
begin
  -- Saca los checks viejos de rol (dueno, vendedor, deposito) para sumar "encargado"
  for c in
    select con.conname, rel.relname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace n on n.oid = rel.relnamespace
     where n.nspname = 'public' and rel.relname in ('business_members','business_invites')
       and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%role%'
       and con.conname not like '%_role_v2'
  loop
    execute format('alter table public.%I drop constraint %I', c.relname, c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conname = 'business_members_role_v2') then
    alter table public.business_members add constraint business_members_role_v2
      check (role in ('dueno','encargado','vendedor','deposito'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_invites_role_v2') then
    alter table public.business_invites add constraint business_invites_role_v2
      check (role in ('dueno','encargado','vendedor','deposito'));
  end if;
end $$;

alter table public.business_members
  add column if not exists tasks text[] not null default '{recibir,preparar,contar,mover}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'business_members_tasks_chk') then
    alter table public.business_members add constraint business_members_tasks_chk
      check (tasks <@ array['recibir','preparar','contar','mover']::text[]);
  end if;
end $$;

grant update (role, name, tasks) on public.business_members to authenticated;

-- ¿El negocio usa algo de depósito?
create or replace function public.has_depot_modules(bid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select modules && array['ubicaciones','lotes','series','recepciones','pedidos','auditoria']::text[]
                     from public.businesses where id = bid), false);
$$;

create or replace function public.role_perms(p_role text, p_settings jsonb default '{}'::jsonb)
returns text[] language sql immutable as $$
  select case p_role
    when 'dueno' then array['ver_costos','vender','reponer','ajustar','caja','productos','deshacer',
                            'configurar','usuarios','deposito','pedidos','configurar_deposito']
    when 'encargado' then array['reponer','ajustar','productos','deposito','pedidos','configurar_deposito']
    when 'vendedor' then array['vender','pedidos']
      || case when coalesce(p_settings->>'vendedor_puede_reponer', 'false') = 'true'
              then array['reponer'] else '{}'::text[] end
    when 'deposito' then array['reponer','deposito']
    else '{}'::text[] end;
$$;

-- Permisos de un usuario en un negocio: los del rol y, para el operario, los de sus tareas.
create or replace function public.member_perms(bid uuid, uid uuid default auth.uid())
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  r  text;
  s  jsonb;
  tk text[];
  all_tasks constant text[] := array['tarea_recibir','tarea_preparar','tarea_contar','tarea_mover'];
begin
  r := public.member_role(bid, uid);
  if r is null then return '{}'; end if;
  if r = 'deposito' then
    select tasks into tk from public.business_members where business_id = bid and user_id = uid;
    tk := coalesce(tk, array['recibir','preparar','contar','mover']);
    return array['deposito']
        || case when 'recibir' = any(tk) then array['reponer'] else '{}'::text[] end
        || array(select 'tarea_' || t from unnest(tk) t);
  end if;
  select settings into s from public.businesses where id = bid;
  return public.role_perms(r, s)
      || case when r in ('dueno','encargado') then all_tasks else '{}'::text[] end;
end $$;

create or replace function public.has_perm(bid uuid, p_perm text, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_perm = any(public.member_perms(bid, uid)), false);
$$;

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
    'role', r, 'perms', to_jsonb(public.member_perms(p_business, p_user)),
    'tasks', to_jsonb(coalesce((select tasks from public.business_members
                                 where business_id = p_business and user_id = p_user), '{}'::text[])),
    'modules', to_jsonb(b.modules), 'plan', b.plan, 'rubro', b.rubro, 'settings', b.settings,
    'timezone', b.timezone, 'active', b.active, 'disabled_reason', b.disabled_reason,
    'platform_admin', exists (select 1 from public.platform_admins where user_id = p_user));
end $$;

-- Al cambiar el rol a uno de depósito, el negocio tiene que usar algún módulo de depósito
create or replace function public.members_role_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and new.role in ('encargado','deposito')
     and not public.has_depot_modules(new.business_id) then
    raise exception 'Los roles Encargado y Operario necesitan algún módulo de depósito (ubicaciones, recepciones, pedidos, lotes, series o conteos)';
  end if;
  return new;
end $$;
drop trigger if exists members_role_guard on public.business_members;
create trigger members_role_guard before update on public.business_members
  for each row execute function public.members_role_guard();

-- Invitar usuarios (sólo el dueño)
create or replace function public.invite_member(p_business uuid, p_email text, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  em  text := lower(trim(p_email));
  uid uuid;
begin
  if not public.has_perm(p_business, 'usuarios') then raise exception 'Sólo el dueño puede invitar'; end if;
  if not public.module_enabled(p_business, 'multiusuario') then raise exception 'Prendé el módulo multiusuario'; end if;
  if p_role not in ('dueno','encargado','vendedor','deposito') then raise exception 'Rol inválido'; end if;
  if p_role in ('encargado','deposito') and not public.has_depot_modules(p_business) then
    raise exception 'Los roles Encargado y Operario necesitan algún módulo de depósito (ubicaciones, recepciones, pedidos, lotes, series o conteos)';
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

-- Posiciones y reglas: las configura el dueño o el encargado
drop policy if exists "locations_write" on public.locations;
create policy "locations_write" on public.locations for all
  using (public.has_perm(business_id, 'configurar_deposito')) with check (public.has_perm(business_id, 'configurar_deposito'));
drop policy if exists "picking_rules_write" on public.picking_rules;
create policy "picking_rules_write" on public.picking_rules for all
  using (public.has_perm(business_id, 'configurar_deposito')) with check (public.has_perm(business_id, 'configurar_deposito'));
drop policy if exists "putaway_rules_write" on public.putaway_rules;
create policy "putaway_rules_write" on public.putaway_rules for all
  using (public.has_perm(business_id, 'configurar_deposito')) with check (public.has_perm(business_id, 'configurar_deposito'));

-- ---------------------------------------------------------------------
-- 2. PICKING CON RESPONSABLE
-- ---------------------------------------------------------------------
alter table public.documents
  add column if not exists picker_id          uuid references auth.users(id) on delete set null,
  add column if not exists picking_started_at timestamptz;
create index if not exists documents_picker_idx on public.documents(business_id, picker_id)
  where type = 'pedido';

create or replace function public._member_name(bid uuid, uid uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(nullif(name, ''), email) from public.business_members
                    where business_id = bid and user_id = uid), 'otra persona');
$$;

-- Al tomar mercadería de un pedido: si no tiene responsable, queda a tu nombre;
-- si es de otro, sólo el dueño o el encargado pueden seguirlo.
-- (Sin sesión, desde el servidor, no se controla.)
create or replace function public.lines_picker_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d   public.documents%rowtype;
  uid uuid := auth.uid();
begin
  if new.picked is not distinct from old.picked or uid is null then return new; end if;
  select * into d from public.documents where id = new.document_id;
  if not found or d.type <> 'pedido' then return new; end if;
  if d.picker_id is null then
    update public.documents set picker_id = uid, picking_started_at = coalesce(picking_started_at, now())
     where id = d.id;
  elsif d.picker_id <> uid and not public.has_perm(d.business_id, 'configurar_deposito', uid) then
    raise exception 'Este pedido lo está preparando %. Pedile que lo suelte o al encargado que te lo pase.',
      public._member_name(d.business_id, d.picker_id);
  end if;
  return new;
end $$;
drop trigger if exists lines_picker_guard on public.document_lines;
create trigger lines_picker_guard before update of picked on public.document_lines
  for each row execute function public.lines_picker_guard();

-- Tomar un pedido (o pasárselo a otro, si sos dueño o encargado)
create or replace function public.take_order(p_document uuid, p_to uuid default null, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
  who uuid;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'pedido' then raise exception 'Pedido inexistente'; end if;
  if d.status not in ('abierto','preparando') then raise exception 'El pedido no está para preparar'; end if;
  if not public.has_perm(d.business_id, 'deposito', uid) then raise exception 'No tenés permiso'; end if;
  who := coalesce(p_to, uid);
  if (who <> uid or (d.picker_id is not null and d.picker_id <> uid))
     and not public.has_perm(d.business_id, 'configurar_deposito', uid) then
    raise exception 'Este pedido lo está preparando %', public._member_name(d.business_id, d.picker_id);
  end if;
  if public.member_role(d.business_id, who) is null then raise exception 'Esa persona no es del negocio'; end if;
  update public.documents set picker_id = who, picking_started_at = coalesce(picking_started_at, now())
   where id = d.id;
  return jsonb_build_object('document_id', d.id, 'number', d.number, 'picker_id', who);
end $$;

-- Soltar un pedido (vuelve a la cola)
create or replace function public.release_order(p_document uuid, p_user uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.type <> 'pedido' then raise exception 'Pedido inexistente'; end if;
  if d.picker_id is distinct from uid and not public.has_perm(d.business_id, 'configurar_deposito', uid) then
    raise exception 'Sólo quien lo prepara, el dueño o el encargado pueden soltarlo';
  end if;
  update public.documents set picker_id = null where id = d.id;
end $$;

-- Siguiente pedido: primero el que ya tengo empezado; si no, el más viejo sin responsable
create or replace function public.take_next_order(p_business uuid, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  d   public.documents%rowtype;
begin
  if not public.has_perm(p_business, 'deposito', uid) then raise exception 'No tenés permiso'; end if;
  select * into d from public.documents
   where business_id = p_business and type = 'pedido' and status in ('abierto','preparando') and picker_id = uid
   order by created_at limit 1;
  if not found then
    select * into d from public.documents
     where business_id = p_business and type = 'pedido' and status in ('abierto','preparando') and picker_id is null
     order by created_at
     limit 1 for update skip locked;
    if not found then return null; end if;
    update public.documents set picker_id = uid, picking_started_at = coalesce(picking_started_at, now())
     where id = d.id;
  end if;
  return jsonb_build_object('document_id', d.id, 'number', d.number, 'party', d.party);
end $$;

-- Lo que el operario tiene para hacer (pantalla Mis tareas y tablero del encargado)
create or replace function public.my_tasks(p_business uuid, p_user uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := public._actor(p_user);
  tz  text;
begin
  if public.member_role(p_business, uid) is null then raise exception 'Sin acceso a este negocio'; end if;
  select timezone into tz from public.businesses where id = p_business;
  return jsonb_build_object(
    'por_preparar', (select count(*) from public.documents
                      where business_id = p_business and type = 'pedido' and status in ('abierto','preparando')
                        and picker_id is null),
    'mios', (select count(*) from public.documents
              where business_id = p_business and type = 'pedido' and status in ('abierto','preparando')
                and picker_id = uid),
    'en_curso', (select coalesce(jsonb_agg(jsonb_build_object('document_id', d.id, 'number', d.number,
                                  'party', d.party, 'picker_id', d.picker_id,
                                  'picker', public._member_name(p_business, d.picker_id))
                                  order by d.created_at), '[]'::jsonb)
                   from public.documents d
                  where d.business_id = p_business and d.type = 'pedido' and d.status in ('abierto','preparando')
                    and d.picker_id is not null),
    'conteos_abiertos', (select count(*) from public.documents
                          where business_id = p_business and type = 'conteo' and status = 'abierto'),
    'despachados_hoy', (select count(*) from public.documents
                         where business_id = p_business and type = 'pedido' and status = 'despachado'
                           and (closed_at at time zone coalesce(tz, 'America/Argentina/Buenos_Aires'))::date
                             = (now() at time zone coalesce(tz, 'America/Argentina/Buenos_Aires'))::date),
    'recibidas_hoy', (select count(*) from public.documents
                       where business_id = p_business and type in ('recepcion','compra')
                         and (created_at at time zone coalesce(tz, 'America/Argentina/Buenos_Aires'))::date
                           = (now() at time zone coalesce(tz, 'America/Argentina/Buenos_Aires'))::date));
end $$;

-- ---------------------------------------------------------------------
-- 3. PERMISOS DE EJECUCIÓN
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'has_depot_modules(uuid)', 'member_perms(uuid,uuid)', 'role_perms(text,jsonb)', 'has_perm(uuid,text,uuid)',
    'invite_member(uuid,text,text)', '_member_name(uuid,uuid)',
    'take_order(uuid,uuid,uuid)', 'release_order(uuid,uuid)', 'take_next_order(uuid,uuid)', 'my_tasks(uuid,uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- member_access recibe un usuario arbitrario: sólo el servidor
  revoke execute on function public.member_access(uuid,uuid) from public, anon, authenticated;
  grant execute on function public.member_access(uuid,uuid) to service_role;
end $$;
