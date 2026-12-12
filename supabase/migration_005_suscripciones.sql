-- =====================================================================
--  StockFácil · Migración 005: planes, precios y suscripción autogestionada
--  Correr DESPUÉS de migration_004 (usa subscriptions y payments).
--  Se puede correr más de una vez. No pisa los precios que ya cambiaste.
--
--  - plan_prices: planes y add-ons con su precio (los edita el administrador).
--  - quote_subscription(): calcula el total de lo que elige el cliente.
--  - entitlement(): qué módulos, usuarios y mensajes de IA incluye la
--    suscripción (prueba gratis = todo).
--  - billing_apply / billing_record_payment / billing_sweep: las usa el
--    servidor (avisos de Mercado Pago y revisión de vencimientos).
-- =====================================================================

do $$
begin
  if to_regclass('public.subscriptions') is null or to_regclass('public.payments') is null then
    raise exception 'Corré primero migration_004 (crea subscriptions y payments)';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. PRECIOS
-- ---------------------------------------------------------------------
create table if not exists public.plan_prices (
  code        text primary key,
  kind        text not null check (kind in ('plan','addon')),
  name        text not null,
  description text not null default '',
  price_month numeric(12,2) not null check (price_month >= 0),
  price_year  numeric(12,2) check (price_year >= 0),     -- vacío = 10 meses (2 de regalo)
  modules     text[] not null default '{}',               -- plan: lo que incluye; add-on: el módulo que suma
  max_users   int,                                         -- vacío = ilimitados
  ai_monthly  int,                                         -- mensajes del asistente por mes; vacío = sin tope
  active      boolean not null default true,
  sort        int not null default 0,
  updated_at  timestamptz not null default now()
);

insert into public.plan_prices(code, kind, name, description, price_month, modules, max_users, ai_monthly, sort) values
  ('emprendedor', 'plan', 'Emprendedor', 'Para arrancar: stock, ventas, caja y el asistente.', 14900,
     '{stock,ventas,reposicion,caja,multiusuario,variantes,codigo_barras,asistente}', 2, 150, 1),
  ('comercio', 'plan', 'Comercio', 'Todo lo de un comercio, con avisos y asistente sin tope.', 29900,
     '{stock,ventas,reposicion,caja,multiusuario,variantes,codigo_barras,asistente,notificaciones}', 5, null, 2),
  ('industrial', 'plan', 'Industrial', 'Depósitos, lotes, series, pedidos, picking y auditoría.', 69900,
     '{stock,ventas,reposicion,caja,multiusuario,variantes,codigo_barras,asistente,notificaciones,ubicaciones,lotes,series,recepciones,pedidos,auditoria}', null, null, 3),
  ('ubicaciones', 'addon', 'Ubicaciones', 'Depósitos y posiciones, transferencias entre ellas', 9900, '{ubicaciones}', null, null, 10),
  ('lotes', 'addon', 'Lotes y vencimientos', 'Lote y vencimiento; sale primero lo que vence antes', 9900, '{lotes}', null, null, 11),
  ('series', 'addon', 'Números de serie', 'Seguimiento unidad por unidad', 9900, '{series}', null, null, 12),
  ('recepciones', 'addon', 'Recepciones', 'Ingreso de mercadería en un paso', 9900, '{recepciones}', null, null, 13),
  ('pedidos', 'addon', 'Pedidos y picking', 'Pedidos de clientes, picking y despacho', 9900, '{pedidos}', null, null, 14),
  ('auditoria', 'addon', 'Auditoría y conteos', 'Registro de cambios y conteos de inventario', 9900, '{auditoria}', null, null, 15),
  ('usuario_extra', 'addon', 'Usuario extra', 'Un usuario más sobre el tope del plan', 2900, '{}', null, null, 20)
on conflict (code) do update set kind = excluded.kind, name = excluded.name, description = excluded.description,
  modules = excluded.modules, max_users = excluded.max_users, ai_monthly = excluded.ai_monthly, sort = excluded.sort;

alter table public.plan_prices enable row level security;
drop policy if exists "plan_prices_read" on public.plan_prices;
create policy "plan_prices_read" on public.plan_prices for select using (true);
drop policy if exists "plan_prices_admin" on public.plan_prices;
create policy "plan_prices_admin" on public.plan_prices for all
  using (public.is_platform_admin()) with check (public.is_platform_admin());
grant select on public.plan_prices to anon, authenticated;
grant insert, update, delete on public.plan_prices to authenticated;   -- la política deja sólo al admin

-- ---------------------------------------------------------------------
-- 2. SUSCRIPCIÓN: columnas que usa el alta autogestionada
-- ---------------------------------------------------------------------
alter table public.subscriptions
  add column if not exists extra_users int not null default 0,
  add column if not exists cycle       text not null default 'mensual',
  add column if not exists payer_email text,
  add column if not exists requested   jsonb;        -- lo elegido mientras se espera el pago en Mercado Pago
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'subscriptions_cycle_check') then
    alter table public.subscriptions add constraint subscriptions_cycle_check check (cycle in ('mensual','anual'));
  end if;
end $$;
create index if not exists subscriptions_mp_idx on public.subscriptions(mp_preapproval_id);
create unique index if not exists payments_mp_payment_uq on public.payments(mp_payment_id) where mp_payment_id is not null;

-- Uso del asistente por mes (no se borra al limpiar el historial)
create table if not exists public.ai_usage (
  business_id uuid not null references public.businesses(id) on delete cascade,
  month       date not null,
  used        int not null default 0,
  primary key (business_id, month)
);
alter table public.ai_usage enable row level security;
drop policy if exists "ai_usage_read" on public.ai_usage;
create policy "ai_usage_read" on public.ai_usage for select using (public.is_member(business_id) or public.is_platform_admin());
grant select on public.ai_usage to authenticated;

-- ---------------------------------------------------------------------
-- 3. QUÉ INCLUYE CADA SUSCRIPCIÓN
-- ---------------------------------------------------------------------
-- p_plan_fallback: businesses.plan, para negocios sin suscripción (los de antes)
create or replace function public.entitlement(p_business uuid, p_plan_fallback text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  s   public.subscriptions%rowtype;
  p   public.plan_prices%rowtype;
  fb  text;
  mods text[];
begin
  select * into s from public.subscriptions where business_id = p_business;
  if found and s.status <> 'trial' and s.plan is not null then
    select * into p from public.plan_prices where code = s.plan and kind = 'plan';
  end if;
  if not found or s.business_id is null or s.status = 'trial' or p.code is null then
    -- Prueba gratis: todo. Sin suscripción o plan sin precio: lo que permite businesses.plan.
    if s.business_id is not null and s.status = 'trial' then
      fb := 'industrial';
    else
      fb := coalesce(p_plan_fallback, (select plan from public.businesses where id = p_business), 'basico');
    end if;
    select coalesce(array_agg(code order by sort), '{}') into mods
      from public.modules where level = 'basico' or fb = 'industrial';
    return jsonb_build_object('plan', coalesce(s.status, 'sin_suscripcion'), 'modules', to_jsonb(mods),
                              'max_users', null, 'ai_monthly', null);
  end if;
  select coalesce(array_agg(distinct m), '{}') into mods from (
    select unnest(p.modules) m
    union
    select unnest(a.modules) from public.plan_prices a
     where a.kind = 'addon' and a.code = any(coalesce(s.addons, '{}'))
  ) x;
  return jsonb_build_object('plan', p.code, 'modules', to_jsonb(mods),
    'max_users', case when p.max_users is null then null else p.max_users + coalesce(s.extra_users, 0) end,
    'ai_monthly', p.ai_monthly);
end $$;

create or replace function public.entitled_modules(p_business uuid)
returns text[] language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_member(p_business) and not public.is_platform_admin() then
    return null;
  end if;
  return array(select jsonb_array_elements_text(public.entitlement(p_business)->'modules'));
end $$;

-- Los módulos prendidos se limitan a los que incluye la suscripción.
-- (Reemplaza el control por businesses.plan de la migración 003.)
create or replace function public.businesses_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare allowed text[];
begin
  if tg_op = 'INSERT' then
    if new.plan = 'industrial' and not exists (select 1 from public.platform_admins where user_id = auth.uid())
       and auth.uid() is not null then
      new.plan := 'basico';
    end if;
    if new.modules is null or cardinality(new.modules) = 0 then
      select modules into new.modules from public.rubros where code = new.rubro;
    end if;
    -- Negocio nuevo: arranca en prueba gratis, con todo disponible
    allowed := array(select code from public.modules);
    new.plan := 'industrial';
  else
    allowed := array(select jsonb_array_elements_text(public.entitlement(new.id, new.plan)->'modules'));
  end if;
  new.modules := public.normalize_modules(
    array(select m from unnest(coalesce(new.modules, '{}')) m where m = any(allowed)), 'industrial');
  new.settings := coalesce(new.settings, '{}'::jsonb);
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 4. COTIZACIÓN (la usa la pantalla Plan y el servidor)
-- ---------------------------------------------------------------------
create or replace function public.quote_subscription(
  p_plan text, p_addons text[] default '{}', p_extra_users int default 0, p_cycle text default 'mensual')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  p      public.plan_prices%rowtype;
  a      public.plan_prices%rowtype;
  yearly boolean := p_cycle = 'anual';
  lines  jsonb := '[]'::jsonb;
  addons text[] := '{}';
  total  numeric := 0;
  amt    numeric;
  extra  int := greatest(0, least(coalesce(p_extra_users, 0), 100));
  ind    public.plan_prices%rowtype;
  ind_total numeric;
begin
  if p_cycle not in ('mensual','anual') then raise exception 'Ciclo inválido'; end if;
  select * into p from public.plan_prices where code = p_plan and kind = 'plan' and active;
  if not found then raise exception 'Plan inválido'; end if;
  amt := case when yearly then coalesce(p.price_year, p.price_month * 10) else p.price_month end;
  lines := lines || jsonb_build_object('code', p.code, 'name', 'Plan ' || p.name, 'qty', 1, 'amount', amt);
  total := amt;
  for a in select * from public.plan_prices
            where kind = 'addon' and active and code = any(coalesce(p_addons, '{}')) and code <> 'usuario_extra'
              and not (modules <@ p.modules) order by sort loop
    amt := case when yearly then coalesce(a.price_year, a.price_month * 10) else a.price_month end;
    lines := lines || jsonb_build_object('code', a.code, 'name', a.name, 'qty', 1, 'amount', amt);
    addons := addons || a.code;
    total := total + amt;
  end loop;
  if extra > 0 and p.max_users is not null then
    select * into a from public.plan_prices where code = 'usuario_extra' and active;
    if found then
      amt := (case when yearly then coalesce(a.price_year, a.price_month * 10) else a.price_month end) * extra;
      lines := lines || jsonb_build_object('code', a.code, 'name', a.name, 'qty', extra, 'amount', amt);
      total := total + amt;
    end if;
  else
    extra := 0;
  end if;
  -- Si el plan Industrial cuesta lo mismo o poco más (hasta 10%), se lo sugerimos
  select * into ind from public.plan_prices where code = 'industrial' and kind = 'plan' and active;
  if found and p.code <> ind.code then
    ind_total := case when yearly then coalesce(ind.price_year, ind.price_month * 10) else ind.price_month end;
  end if;
  return jsonb_build_object('plan', p.code, 'plan_name', p.name, 'cycle', p_cycle, 'addons', to_jsonb(addons),
    'extra_users', extra, 'lines', lines, 'total', total,
    'suggest', case when ind_total is not null and ind_total <= total * 1.1
                    then jsonb_build_object('code', ind.code, 'name', ind.name, 'total', ind_total) end);
end $$;

-- ---------------------------------------------------------------------
-- 5. TOPES: usuarios y mensajes del asistente
-- ---------------------------------------------------------------------
create or replace function public.enforce_user_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  lim int;
  n   int;
  em  text := lower(coalesce(new.email, ''));
begin
  lim := (public.entitlement(new.business_id)->>'max_users')::int;
  if lim is null then return new; end if;
  if tg_table_name = 'business_members' then
    if exists (select 1 from public.business_members where business_id = new.business_id and user_id = new.user_id) then
      return new;   -- cambio de rol, no suma
    end if;
  else
    if exists (select 1 from public.business_invites where business_id = new.business_id and email = em and accepted_at is null)
       or exists (select 1 from public.business_members where business_id = new.business_id and lower(coalesce(email, '')) = em) then
      return new;
    end if;
  end if;
  select (select count(*) from public.business_members where business_id = new.business_id)
       + (select count(*) from public.business_invites
           where business_id = new.business_id and accepted_at is null and email <> em)
    into n;
  if n >= lim then
    raise exception 'Tu plan permite hasta % usuarios. Sumá usuarios extra o cambiá de plan en Plan y facturación.', lim;
  end if;
  return new;
end $$;

drop trigger if exists members_user_limit on public.business_members;
create trigger members_user_limit before insert on public.business_members
  for each row execute function public.enforce_user_limit();
drop trigger if exists invites_user_limit on public.business_invites;
create trigger invites_user_limit before insert on public.business_invites
  for each row execute function public.enforce_user_limit();

-- Cuenta un mensaje del asistente. Devuelve { allowed, used, limit }
create or replace function public.ai_consume(p_business uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  lim int := (public.entitlement(p_business)->>'ai_monthly')::int;
  tz  text := coalesce((select timezone from public.businesses where id = p_business), 'America/Argentina/Buenos_Aires');
  mon date := date_trunc('month', now() at time zone tz)::date;
  u   int;
begin
  insert into public.ai_usage(business_id, month, used) values (p_business, mon, 0)
  on conflict (business_id, month) do nothing;
  update public.ai_usage set used = used + 1
   where business_id = p_business and month = mon and (lim is null or used < lim)
  returning used into u;
  if u is null then
    return jsonb_build_object('allowed', false, 'used', lim, 'limit', lim);
  end if;
  return jsonb_build_object('allowed', true, 'used', u, 'limit', lim);
end $$;

-- ---------------------------------------------------------------------
-- 6. COBROS (sólo el servidor, con service role)
-- ---------------------------------------------------------------------
-- Aplica cambios a la suscripción y sincroniza el negocio (plan, módulos y
-- reactivación si estaba en solo lectura por un tema de cobro).
create or replace function public.billing_apply(p_business uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.subscriptions%rowtype;
begin
  insert into public.subscriptions(business_id) values (p_business) on conflict (business_id) do nothing;
  update public.subscriptions set
    status             = coalesce(p_patch->>'status', status),
    plan               = coalesce(p_patch->>'plan', plan),
    addons             = case when p_patch ? 'addons'
                              then array(select jsonb_array_elements_text(p_patch->'addons')) else addons end,
    extra_users        = coalesce((p_patch->>'extra_users')::int, extra_users),
    cycle              = coalesce(p_patch->>'cycle', cycle),
    amount             = coalesce((p_patch->>'amount')::numeric, amount),
    mp_preapproval_id  = coalesce(p_patch->>'mp_preapproval_id', mp_preapproval_id),
    payer_email        = coalesce(p_patch->>'payer_email', payer_email),
    requested          = case when p_patch ? 'requested' then nullif(p_patch->'requested', 'null'::jsonb) else requested end,
    current_period_end = coalesce((p_patch->>'current_period_end')::date, current_period_end),
    updated_at         = now()
  where business_id = p_business
  returning * into s;

  update public.businesses set
    plan = case when s.status = 'trial' or s.plan = 'industrial' then 'industrial' else 'basico' end,
    modules = modules            -- el trigger los vuelve a limitar a lo que incluye el plan
  where id = p_business;

  if s.status = 'activa' then
    update public.businesses set active = true, disabled_reason = null
     where id = p_business and active = false and disabled_reason ~ '^(Pago|Prueba):';
  end if;
end $$;

-- Guarda un cobro de Mercado Pago en el estado de cuenta (idempotente)
create or replace function public.billing_record_payment(
  p_business uuid, p_mp_payment_id text, p_amount numeric, p_status text,
  p_paid_at timestamptz, p_period date, p_period_end date)
returns void language plpgsql security definer set search_path = public as $$
declare
  pname text;
begin
  if p_status not in ('pendiente','pagado','rechazado','anulado') then raise exception 'Estado inválido'; end if;
  select coalesce(pp.name, s.plan, 'StockFácil') into pname
    from public.subscriptions s left join public.plan_prices pp on pp.code = s.plan
   where s.business_id = p_business;
  begin
    insert into public.payments(business_id, period, concept, amount, status, due_on, paid_at, mp_payment_id)
    values (p_business, p_period, 'Suscripción ' || coalesce(pname, ''), p_amount, p_status,
            coalesce(p_paid_at::date, current_date), p_paid_at, p_mp_payment_id)
    on conflict (mp_payment_id) where mp_payment_id is not null do update set
      amount = excluded.amount, status = excluded.status, paid_at = excluded.paid_at;
  exception when unique_violation then
    -- Dos cobros en el mismo mes (p. ej. cambio de plan): el concepto lleva el número de pago
    insert into public.payments(business_id, period, concept, amount, status, due_on, paid_at, mp_payment_id)
    values (p_business, p_period, 'Suscripción ' || coalesce(pname, '') || ' #' || right(p_mp_payment_id, 8),
            p_amount, p_status, coalesce(p_paid_at::date, current_date), p_paid_at, p_mp_payment_id)
    on conflict (mp_payment_id) where mp_payment_id is not null do update set
      amount = excluded.amount, status = excluded.status, paid_at = excluded.paid_at;
  end;
  if p_status = 'pagado' then
    perform public.billing_apply(p_business, jsonb_build_object(
      'status', 'activa',
      'current_period_end', greatest(p_period_end,
         coalesce((select current_period_end from public.subscriptions where business_id = p_business), p_period_end))));
  end if;
end $$;

-- Pruebas vencidas y cobros atrasados (7 días de gracia): la cuenta queda en
-- solo lectura, sin borrar nada. Devuelve cuántos negocios cambió.
create or replace function public.billing_sweep()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; c int;
begin
  with x as (
    update public.subscriptions set status = 'vencida', updated_at = now()
     where status = 'trial' and trial_ends_at < current_date returning business_id)
  update public.businesses b set active = false, disabled_reason = 'Prueba: terminó la prueba gratis'
    from x where b.id = x.business_id and b.active;
  get diagnostics c = row_count; n := n + c;

  with x as (
    update public.subscriptions set status = 'vencida', updated_at = now()
     where status in ('activa','pausada') and current_period_end is not null
       and current_period_end + 7 < current_date returning business_id)
  update public.businesses b set active = false, disabled_reason = 'Pago: falta el pago de la suscripción'
    from x where b.id = x.business_id and b.active;
  get diagnostics c = row_count; n := n + c;

  update public.businesses b set active = false, disabled_reason = 'Pago: la suscripción está cancelada'
    from public.subscriptions s
   where s.business_id = b.id and b.active and s.status = 'cancelada'
     and coalesce(s.current_period_end, current_date - 1) < current_date;
  get diagnostics c = row_count; n := n + c;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- 7. NEGOCIOS QUE YA EXISTÍAN: sincroniza plan y módulos con la suscripción
-- ---------------------------------------------------------------------
update public.businesses b set
  plan = case when s.status = 'trial' or s.plan = 'industrial' then 'industrial' else b.plan end
  from public.subscriptions s where s.business_id = b.id and s.status = 'trial';

-- ---------------------------------------------------------------------
-- 8. PERMISOS DE LAS FUNCIONES
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['entitlement(uuid,text)', 'ai_consume(uuid)', 'billing_apply(uuid,jsonb)',
      'billing_record_payment(uuid,text,numeric,text,timestamptz,date,date)', 'billing_sweep()',
      'enforce_user_limit()'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  execute 'revoke execute on function public.entitled_modules(uuid) from public, anon';
  execute 'grant execute on function public.entitled_modules(uuid) to authenticated, service_role';
  execute 'grant execute on function public.quote_subscription(text,text[],int,text) to anon, authenticated, service_role';
end $$;
