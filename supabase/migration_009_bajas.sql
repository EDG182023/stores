-- =====================================================================
--  StockFácil · Migración 009: botón de baja y de arrepentimiento
--  Correr DESPUÉS de migration_004. No depende de la 006, 007 ni 008.
--  Se puede correr más de una vez.
--
--  Disposición 954/2025 (Defensa del Consumidor): quien contrata online
--  tiene que poder pedir la baja o arrepentirse desde un botón visible, sin
--  iniciar sesión, y recibir un código de trámite dentro de las 24 horas.
--  Cada pedido queda guardado acá con su código. Lo escribe sólo el servidor
--  (service_role); el administrador de la plataforma los ve y los cierra.
-- =====================================================================

do $$
begin
  if to_regprocedure('public.is_platform_admin()') is null then
    raise exception 'Corré primero migration_003 y migration_004';
  end if;
end $$;

create table if not exists public.service_requests (
  id           uuid primary key default gen_random_uuid(),
  code         text not null unique,                                   -- código de trámite que ve el cliente
  kind         text not null check (kind in ('baja','arrepentimiento')),
  email        text not null,
  business_id  uuid references public.businesses(id) on delete set null,
  user_id      uuid,
  business_name text,
  message      text,
  status       text not null default 'pendiente' check (status in ('pendiente','resuelta')),
  auto_cancelled boolean not null default false,                        -- la suscripción se canceló en el acto
  resolved_at  timestamptz,
  admin_note   text,
  created_at   timestamptz not null default now()
);
create index if not exists service_requests_status_idx on public.service_requests(status, created_at desc);

alter table public.service_requests enable row level security;

drop policy if exists "service_requests_admin_select" on public.service_requests;
create policy "service_requests_admin_select" on public.service_requests for select
  using (public.is_platform_admin());
drop policy if exists "service_requests_admin_update" on public.service_requests;
create policy "service_requests_admin_update" on public.service_requests for update
  using (public.is_platform_admin()) with check (public.is_platform_admin());

revoke all on public.service_requests from anon, authenticated;
grant select, update (status, resolved_at, admin_note) on public.service_requests to authenticated;
grant all on public.service_requests to service_role;
