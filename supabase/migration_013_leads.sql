-- =====================================================================
--  StockFácil · Migración 013: interesados que deja el vendedor IA de la landing
--  Correr DESPUÉS de migration_004 (usa is_platform_admin). Se puede correr
--  más de una vez.
--
--  Cada conversación de la landing en la que la persona deja algún dato queda
--  acá (una fila por conversación). Lo escribe sólo el servidor (service_role);
--  el administrador de la plataforma lo ve en Administración → Interesados y
--  le cambia el estado.
-- =====================================================================

do $$
begin
  if to_regprocedure('public.is_platform_admin()') is null then
    raise exception 'Corré primero migration_003 y migration_004';
  end if;
end $$;

create table if not exists public.leads (
  id             uuid primary key default gen_random_uuid(),
  session_id     text not null unique,                 -- conversación del navegador
  source         text not null default 'landing',      -- de dónde vino (landing, anuncio, utm)
  name           text,
  business_name  text,
  rubro          text,
  phone          text,
  email          text,
  problem        text,
  suggested_plan text check (suggested_plan in ('emprendedor','comercio','industrial')),
  needs_human    boolean not null default false,
  human_reason   text,
  status         text not null default 'nuevo'
                 check (status in ('nuevo','contactado','en_prueba','cliente','descartado')),
  admin_note     text,
  transcript     jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists leads_created_idx on public.leads(created_at desc);
create index if not exists leads_status_idx on public.leads(status, needs_human);

alter table public.leads enable row level security;

drop policy if exists "leads_admin_select" on public.leads;
create policy "leads_admin_select" on public.leads for select
  using (public.is_platform_admin());
drop policy if exists "leads_admin_update" on public.leads;
create policy "leads_admin_update" on public.leads for update
  using (public.is_platform_admin()) with check (public.is_platform_admin());

revoke all on public.leads from anon, authenticated;
grant select, update (status, admin_note, needs_human) on public.leads to authenticated;
grant all on public.leads to service_role;
