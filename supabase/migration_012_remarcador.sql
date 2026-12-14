-- =====================================================================
--  StockFácil · Migración 012: Remarcador con IA
--  Se puede correr más de una vez.
--
--  - products.supplier_cost: costo de reposición según la última lista del
--    proveedor. NO pisa unit_cost (costo promedio ponderado que mueven las
--    compras), así la ganancia histórica no cambia.
--  - price_updates: cada lista leída (propuesta), lo que se aplicó y el deshacer.
--  - apply_price_update / undo_price_update: las llama sólo el backend
--    (service_role) después de validar que el usuario puede ver costos.
-- =====================================================================

alter table public.products
  add column if not exists supplier_cost    numeric(14,2) check (supplier_cost >= 0),
  add column if not exists supplier_code    text,
  add column if not exists supplier_name    text,
  add column if not exists supplier_cost_at timestamptz;

create table if not exists public.price_updates (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id     uuid,
  supplier    text,
  file_name   text,
  source      text not null default 'web' check (source in ('web','telegram')),
  status      text not null default 'propuesta' check (status in ('propuesta','aplicada','deshecha')),
  options     jsonb not null default '{}'::jsonb,
  summary     jsonb not null default '{}'::jsonb,
  items       jsonb not null default '[]'::jsonb,   -- filas leídas, emparejamiento y propuesta
  applied     jsonb,                                -- [{product_id, name, antes:{...}, despues:{...}}]
  created_at  timestamptz not null default now(),
  applied_at  timestamptz,
  undone_at   timestamptz
);
create index if not exists price_updates_business_idx on public.price_updates(business_id, created_at desc);

alter table public.price_updates enable row level security;
drop policy if exists "price_updates_select" on public.price_updates;
create policy "price_updates_select" on public.price_updates for select
  using (public.owns_business(business_id));
revoke insert, update, delete on public.price_updates from anon, authenticated;
grant select on public.price_updates to authenticated;

-- ---------------------------------------------------------------------
-- Aplicar: p_items = [{product_id, new_price, new_cost, code}]
-- ---------------------------------------------------------------------
create or replace function public.apply_price_update(p_update uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u   public.price_updates%rowtype;
  it  jsonb;
  p   public.products%rowtype;
  np  numeric;
  nc  numeric;
  done jsonb := '[]'::jsonb;
begin
  select * into u from public.price_updates where id = p_update for update;
  if not found then raise exception 'No existe esa lista'; end if;
  if u.status <> 'propuesta' then raise exception 'Esta lista ya fue aplicada o deshecha'; end if;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    select * into p from public.products
     where id = (it->>'product_id')::uuid and business_id = u.business_id and active
     for update;
    if not found then continue; end if;
    np := nullif(it->>'new_price', '')::numeric;
    nc := nullif(it->>'new_cost', '')::numeric;
    if (np is not null and np < 0) or (nc is not null and nc < 0) then
      raise exception 'Precio o costo negativo en %', p.name;
    end if;
    update public.products set
      sale_price       = coalesce(round(np, 2), sale_price),
      supplier_cost    = coalesce(round(nc, 2), supplier_cost),
      supplier_cost_at = case when nc is not null then now() else supplier_cost_at end,
      supplier_code    = coalesce(nullif(it->>'code', ''), supplier_code),
      supplier_name    = coalesce(nullif(u.supplier, ''), supplier_name)
     where id = p.id;
    done := done || jsonb_build_object(
      'product_id', p.id, 'name', p.name,
      'antes',   jsonb_build_object('sale_price', p.sale_price, 'supplier_cost', p.supplier_cost,
                                    'supplier_code', p.supplier_code, 'supplier_name', p.supplier_name,
                                    'supplier_cost_at', p.supplier_cost_at),
      'despues', jsonb_build_object('sale_price', coalesce(round(np, 2), p.sale_price),
                                    'supplier_cost', coalesce(round(nc, 2), p.supplier_cost)));
  end loop;

  update public.price_updates set status = 'aplicada', applied = done, applied_at = now() where id = u.id;
  return jsonb_build_object('updated', jsonb_array_length(done));
end $$;

-- ---------------------------------------------------------------------
-- Deshacer: vuelve cada producto a como estaba, salvo los que alguien
-- cambió a mano después (esos se dejan y se informan).
-- ---------------------------------------------------------------------
create or replace function public.undo_price_update(p_update uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u  public.price_updates%rowtype;
  it jsonb;
  n  int := 0;
  skipped jsonb := '[]'::jsonb;
begin
  select * into u from public.price_updates where id = p_update for update;
  if not found then raise exception 'No existe esa lista'; end if;
  if u.status <> 'aplicada' then raise exception 'Sólo se puede deshacer una lista aplicada'; end if;

  for it in select * from jsonb_array_elements(coalesce(u.applied, '[]'::jsonb)) loop
    update public.products set
      sale_price       = (it->'antes'->>'sale_price')::numeric,
      supplier_cost    = nullif(it->'antes'->>'supplier_cost', '')::numeric,
      supplier_code    = it->'antes'->>'supplier_code',
      supplier_name    = it->'antes'->>'supplier_name',
      supplier_cost_at = nullif(it->'antes'->>'supplier_cost_at', '')::timestamptz
     where id = (it->>'product_id')::uuid and business_id = u.business_id
       and sale_price = (it->'despues'->>'sale_price')::numeric;
    if found then n := n + 1; else skipped := skipped || to_jsonb(it->>'name'); end if;
  end loop;

  update public.price_updates set status = 'deshecha', undone_at = now() where id = u.id;
  return jsonb_build_object('restored', n, 'skipped', skipped);
end $$;

revoke execute on function public.apply_price_update(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.undo_price_update(uuid) from public, anon, authenticated;
grant execute on function public.apply_price_update(uuid, jsonb) to service_role;
grant execute on function public.undo_price_update(uuid) to service_role;
