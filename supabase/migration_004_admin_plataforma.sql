-- =====================================================================
-- StockFácil · migración 004: administración de la plataforma
--   * Tiendas activas / desactivadas (una tienda desactivada sólo se puede ver)
--   * Suscripción y cobros mensuales por negocio (estado de cuenta)
--   * Funciones para el administrador: lista de negocios, tickets, auditoría,
--     plan, cobros y activar/desactivar
-- Requiere migration_003. Se puede correr más de una vez.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TIENDA ACTIVA / DESACTIVADA
-- ---------------------------------------------------------------------
alter table public.businesses
  add column if not exists active          boolean not null default true,
  add column if not exists disabled_at     timestamptz,
  add column if not exists disabled_reason text;

-- ¿Se puede escribir en este negocio? (si no existe, p. ej. borrándose en cascada, sí)
create or replace function public.business_writable(bid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select active from public.businesses where id = bid), true)
         or public.is_platform_admin();
$$;

create or replace function public.block_inactive_business()
returns trigger language plpgsql security definer set search_path = public as $$
declare bid uuid := case when tg_op = 'DELETE' then old.business_id else new.business_id end;
begin
  if not public.business_writable(bid) then
    raise exception 'La tienda está desactivada. Contactá a StockFácil para reactivarla.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

do $$
declare t text;
begin
  foreach t in array array['products','movements','documents','document_lines','locations',
                           'business_members','business_invites'] loop
    execute format('drop trigger if exists %1$s_inactive on public.%1$I', t);
    execute format('create trigger %1$s_inactive before insert or update or delete on public.%1$I
                    for each row execute function public.block_inactive_business()', t);
  end loop;
end $$;

-- El acceso informa si la tienda está activa (el panel, el bot y el asistente lo muestran)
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
    'timezone', b.timezone, 'active', b.active, 'disabled_reason', b.disabled_reason,
    'platform_admin', exists (select 1 from public.platform_admins where user_id = p_user));
end $$;

-- ---------------------------------------------------------------------
-- 2. SUSCRIPCIÓN Y COBROS
--   subscriptions.plan es el código del plan de precios (lo define el pricing);
--   businesses.plan sigue indicando las prestaciones (basico/industrial).
--   La tienda desactivada (sólo lectura) es businesses.active = false.
-- ---------------------------------------------------------------------
create table if not exists public.subscriptions (
  business_id        uuid primary key references public.businesses(id) on delete cascade,
  plan               text not null default 'basico',          -- código del plan de precios
  addons             text[] not null default '{}',
  amount             numeric(14,2) not null default 0,        -- monto mensual
  currency           text not null default 'ARS',
  status             text not null default 'trial'
                     check (status in ('trial','activa','pausada','vencida','suspendida','cancelada')),
  billing_day        int not null default 1 check (billing_day between 1 and 28),
  trial_ends_at      date,
  current_period_end date,
  mp_preapproval_id  text,                                    -- suscripción de Mercado Pago
  notes              text,
  updated_at         timestamptz not null default now()
);

-- Estado de cuenta: cada cargo mensual o pago, con su estado
create table if not exists public.payments (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses(id) on delete cascade,
  period        date not null,                       -- primer día del mes facturado
  concept       text not null default 'Abono mensual',
  amount        numeric(14,2) not null check (amount >= 0),
  currency      text not null default 'ARS',
  status        text not null default 'pendiente' check (status in ('pendiente','pagado','rechazado','anulado')),
  due_on        date,
  paid_at       timestamptz,
  payment_ref   text,                                -- referencia manual (transferencia, efectivo...)
  mp_payment_id text,                                -- pago de Mercado Pago
  created_by    uuid,
  created_at    timestamptz not null default now()
);
create index if not exists payments_business_idx on public.payments(business_id, period desc);
create unique index if not exists payments_period_uq
  on public.payments(business_id, period, concept) where status in ('pendiente','pagado');

-- Días de prueba: se cambian sólo acá
create or replace function public.trial_days()
returns int language sql immutable as $$ select 14 $$;

-- Negocios existentes y nuevos: suscripción en período de prueba
insert into public.subscriptions(business_id, plan, trial_ends_at)
select id, plan, (current_date + public.trial_days()) from public.businesses
on conflict (business_id) do nothing;

create or replace function public.businesses_subscription()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.subscriptions(business_id, plan, trial_ends_at)
  values (new.id, new.plan, current_date + public.trial_days()) on conflict (business_id) do nothing;
  return new;
end $$;
drop trigger if exists businesses_subscription on public.businesses;
create trigger businesses_subscription after insert on public.businesses
  for each row execute function public.businesses_subscription();

alter table public.subscriptions   enable row level security;
alter table public.payments enable row level security;

-- El dueño ve su suscripción y su estado de cuenta; el admin ve todo. Escribe sólo el admin (con funciones).
drop policy if exists "subscriptions_select" on public.subscriptions;
create policy "subscriptions_select" on public.subscriptions for select
  using (public.owns_business(business_id) or public.is_platform_admin());
drop policy if exists "payments_select" on public.payments;
create policy "payments_select" on public.payments for select
  using (public.owns_business(business_id) or public.is_platform_admin());
revoke insert, update, delete on public.subscriptions, public.payments from anon, authenticated;
grant select on public.subscriptions, public.payments to authenticated;

-- Auditoría de los cambios de suscripción y cobros
do $$
declare t text;
begin
  foreach t in array array['subscriptions','payments'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                    for each row execute function public.audit_trigger()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. EL ADMINISTRADOR VE TICKETS Y AUDITORÍA DE CUALQUIER NEGOCIO
-- ---------------------------------------------------------------------
drop policy if exists "documents_admin" on public.documents;
create policy "documents_admin" on public.documents for select using (public.is_platform_admin());
drop policy if exists "audit_admin" on public.audit_log;
create policy "audit_admin" on public.audit_log for select using (public.is_platform_admin());

create or replace function public._require_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Sólo el administrador de StockFácil';
  end if;
end $$;

-- Lista de negocios con sus números
create or replace function public.admin_businesses()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc) from (
      select b.id, b.name, b.rubro, b.plan, b.modules, b.active, b.disabled_at, b.disabled_reason,
             b.currency, b.created_at,
             (select u.email from auth.users u where u.id = b.owner_id) as owner_email,
             (select count(*) from public.business_members m where m.business_id = b.id) as members,
             (select count(*) from public.products p where p.business_id = b.id and not p.is_group) as products,
             (select count(*) from public.documents d where d.business_id = b.id and d.type = 'ticket'
                 and d.status <> 'anulado' and d.created_at > now() - interval '30 days') as tickets_30d,
             (select coalesce(sum(d.total),0) from public.documents d where d.business_id = b.id
                 and d.type = 'ticket' and d.status <> 'anulado' and d.created_at > now() - interval '30 days') as sales_30d,
             greatest((select max(created_at) from public.movements mv where mv.business_id = b.id),
                      (select max(created_at) from public.audit_log a where a.business_id = b.id)) as last_activity,
             (select coalesce(sum(c.amount),0) from public.payments c
                 where c.business_id = b.id and c.status = 'pendiente') as balance,
             (select to_jsonb(s) from public.subscriptions s where s.business_id = b.id) as subscription
        from public.businesses b) x), '[]'::jsonb);
end $$;

-- Tickets (u otros documentos) de un negocio, con sus líneas
create or replace function public.admin_documents(p_business uuid, p_type text default null, p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc) from (
      select d.id, d.type, d.number, d.status, d.party, d.payment_method, d.note, d.total, d.created_at,
             (select coalesce(m.name, m.email) from public.business_members m
               where m.business_id = d.business_id and m.user_id = d.created_by) as created_by_name,
             (select jsonb_agg(jsonb_build_object('product', l.product_name, 'quantity', l.quantity,
                       'unit_price', l.unit_price, 'lot', l.lot, 'serial', l.serial) order by l.position)
                from public.document_lines l where l.document_id = d.id) as lines
        from public.documents d
       where d.business_id = p_business and (p_type is null or d.type = p_type)
       order by d.created_at desc limit least(greatest(coalesce(p_limit,100),1),500)) x), '[]'::jsonb);
end $$;

-- Registro de auditoría de un negocio
create or replace function public.admin_audit(p_business uuid, p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc) from (
      select a.id, a.actor, a.table_name, a.action, a.row_id, a.changes, a.created_at
        from public.audit_log a where a.business_id = p_business
       order by a.created_at desc limit least(greatest(coalesce(p_limit,200),1),1000)) x), '[]'::jsonb);
end $$;

-- Activar / desactivar una tienda
create or replace function public.admin_set_active(p_business uuid, p_active boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  update public.businesses
     set active = p_active,
         disabled_at = case when p_active then null else now() end,
         disabled_reason = case when p_active then null else nullif(trim(p_reason), '') end
   where id = p_business;
  if not found then raise exception 'Negocio inexistente'; end if;
end $$;

-- Suscripción (el admin puede forzar plan, monto, estado o regalar meses con trial_ends_at)
create or replace function public.admin_set_subscription(
  p_business uuid, p_plan text, p_amount numeric, p_currency text default 'ARS',
  p_status text default 'activa', p_billing_day int default 1, p_trial_ends_at date default null,
  p_notes text default null, p_addons text[] default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  insert into public.subscriptions as s (business_id, plan, addons, amount, currency, status, billing_day, trial_ends_at, notes, updated_at)
  values (p_business, coalesce(nullif(trim(p_plan),''),'basico'), coalesce(p_addons,'{}'), coalesce(p_amount,0),
          coalesce(p_currency,'ARS'), coalesce(p_status,'activa'), coalesce(p_billing_day,1), p_trial_ends_at, p_notes, now())
  on conflict (business_id) do update
    set plan = excluded.plan, addons = coalesce(p_addons, s.addons), amount = excluded.amount,
        currency = excluded.currency, status = excluded.status, billing_day = excluded.billing_day,
        trial_ends_at = excluded.trial_ends_at, notes = excluded.notes, updated_at = now();
end $$;

-- Cargo manual (ajuste, extra, etc.)
create or replace function public.admin_add_charge(
  p_business uuid, p_amount numeric, p_concept text default 'Abono mensual',
  p_period date default null, p_due_on date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare id uuid; cur text;
begin
  perform public._require_admin();
  select coalesce(s.currency, b.currency, 'ARS') into cur
    from public.businesses b left join public.subscriptions s on s.business_id = b.id where b.id = p_business;
  if not found then raise exception 'Negocio inexistente'; end if;
  insert into public.payments(business_id, period, concept, amount, currency, due_on, created_by)
  values (p_business, date_trunc('month', coalesce(p_period, current_date))::date,
          coalesce(nullif(trim(p_concept),''),'Abono mensual'), p_amount, cur, p_due_on, auth.uid())
  returning payments.id into id;
  return id;
end $$;

-- Genera el abono del mes para las suscripciones activas cobradas a mano (no duplica)
create or replace function public.admin_generate_month(p_period date default null)
returns int language plpgsql security definer set search_path = public as $$
declare per date := date_trunc('month', coalesce(p_period, current_date))::date; n int;
begin
  perform public._require_admin();
  insert into public.payments(business_id, period, concept, amount, currency, due_on, created_by)
  select s.business_id, per, 'Abono mensual', s.amount, s.currency,
         per + (s.billing_day - 1) + 10, auth.uid()
    from public.subscriptions s join public.businesses b on b.id = s.business_id
   where s.status = 'activa' and s.amount > 0 and b.active
     and s.mp_preapproval_id is null   -- las de Mercado Pago se cobran solas (webhook)
     and not exists (select 1 from public.payments c where c.business_id = s.business_id
                       and c.period = per and c.concept = 'Abono mensual' and c.status in ('pendiente','pagado'));
  get diagnostics n = row_count;
  return n;
end $$;

-- Marcar un cobro como pagado / anulado / pendiente
create or replace function public.admin_set_payment_status(p_payment uuid, p_status text, p_ref text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if p_status not in ('pendiente','pagado','rechazado','anulado') then raise exception 'Estado inválido'; end if;
  update public.payments
     set status = p_status,
         paid_at = case when p_status = 'pagado' then now() else null end,
         payment_ref = case when p_status = 'pagado' then nullif(trim(p_ref),'') else payment_ref end
   where id = p_payment;
  if not found then raise exception 'Movimiento de cuenta inexistente'; end if;
end $$;

-- ---------------------------------------------------------------------
-- 4. PERMISOS DE FUNCIONES
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'business_writable(uuid)', 'member_access(uuid,uuid)', '_require_admin()', 'admin_businesses()',
    'admin_documents(uuid,text,integer)', 'admin_audit(uuid,integer)',
    'admin_set_active(uuid,boolean,text)',
    'admin_set_subscription(uuid,text,numeric,text,text,integer,date,text,text[])',
    'admin_add_charge(uuid,numeric,text,date,date)', 'admin_generate_month(date)',
    'admin_set_payment_status(uuid,text,text)', 'is_platform_admin()'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- member_access recibe un usuario arbitrario: sólo el servidor
  revoke execute on function public.member_access(uuid,uuid) from authenticated;
end $$;
