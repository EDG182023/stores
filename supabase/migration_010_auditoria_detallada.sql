-- =====================================================================
--  StockFácil · Migración 010: auditoría detallada
--  Correr DESPUÉS de migration_003 (y de la 004 si cobrás suscripciones).
--  Se puede correr más de una vez.
--
--  Hasta ahora todo lo que hacía el servidor (asistente IA, bot de
--  Telegram, cobros) quedaba como "Sistema / bot", sin saber quién lo
--  pidió. El servidor ahora manda en cada pedido a la base quién lo pidió
--  y por qué canal (encabezados x-sf-user, x-sf-source, x-sf-via). El
--  trigger de auditoría los guarda, pero SÓLO si el pedido viene con la
--  clave secreta del servidor: un usuario del panel no puede hacerse pasar
--  por otro.
--
--  audit_log.source       web | asistente | telegram | sistema
--  audit_log.on_behalf_of persona que lo pidió (si fue el asistente o el bot)
--  audit_log.via          por dónde le escribieron al asistente: web | telegram
-- =====================================================================

do $$
begin
  if to_regclass('public.audit_log') is null then
    raise exception 'Corré primero migration_003';
  end if;
end $$;

alter table public.audit_log
  add column if not exists source       text,
  add column if not exists on_behalf_of uuid,
  add column if not exists via          text;

create index if not exists audit_log_business_id_idx on public.audit_log(business_id, id desc);

create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j   jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  oj  jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  ch  jsonb;
  bid uuid;
  uid uuid := auth.uid();
  hdr jsonb;
  is_server boolean;
  src text;
  who uuid;
  via text;
  v   text;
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

  -- ¿Quién lo pidió? Con sesión del panel: esa persona. Con la clave del servidor: lo que diga el servidor.
  begin
    is_server := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
    hdr := case when is_server then nullif(current_setting('request.headers', true), '')::jsonb end;
  exception when others then
    is_server := false; hdr := null;
  end;

  if uid is not null then
    src := 'web';
  else
    v := hdr->>'x-sf-source';
    src := case when v in ('web','asistente','telegram','sistema') then v end;
    v := hdr->>'x-sf-user';
    if v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then who := v::uuid; end if;
    v := hdr->>'x-sf-via';
    via := case when v in ('web','telegram') then v end;
    -- Movimientos viejos o sin encabezados: el propio movimiento dice de dónde vino y quién
    if tg_table_name = 'movements' then
      src := coalesce(src, nullif(j->>'source', ''));
      if who is null and (j->>'created_by') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        who := (j->>'created_by')::uuid;
      end if;
    end if;
    src := coalesce(src, 'sistema');
  end if;

  insert into public.audit_log(business_id, user_id, actor, table_name, action, row_id, changes, source, on_behalf_of, via)
  values (bid, uid, case when tg_table_name = 'movements' then j->>'created_by' end,
          tg_table_name, lower(tg_op), coalesce(j->>'id', j->>'user_id', j->>'business_id'), ch, src, who, via);
  return null;
end $$;

-- Los triggers ya existen (003 y 004); se vuelven a crear por si falta alguno
do $$
declare t text;
begin
  foreach t in array array['products','movements','documents','business_members','locations','businesses','business_invites','subscriptions','payments'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
      execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                      for each row execute function public.audit_trigger()', t);
    end if;
  end loop;
end $$;

-- El administrador de la plataforma también ve las columnas nuevas
do $$
begin
  if to_regprocedure('public._require_admin()') is not null then
    execute $f$
      create or replace function public.admin_audit(p_business uuid, p_limit int default 200)
      returns jsonb language plpgsql stable security definer set search_path = public as $b$
      begin
        perform public._require_admin();
        return coalesce((
          select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc) from (
            select a.id, a.user_id, a.actor, a.table_name, a.action, a.row_id, a.changes, a.created_at,
                   a.source, a.on_behalf_of, a.via
              from public.audit_log a where a.business_id = p_business
             order by a.created_at desc limit least(greatest(coalesce(p_limit,200),1),1000)) x), '[]'::jsonb);
      end $b$;
    $f$;
  end if;
end $$;
