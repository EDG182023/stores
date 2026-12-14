import { Telegraf } from 'telegraf';
import { supabase, keyDiagnostics, uploadImage, withActor } from './supabase.js';
import {
  commandArgs, splitArgs, parseNumber, money, qty, esc, likeEscape, dateTime,
} from './utils.js';
import {
  UserError, fail, findProduct, registerDocument, voidDocument, myDay, deleteMovement,
} from './actions.js';
import { runAgent, aiEnabled } from './agent.js';
import { getAccess, can, hasModule, ROLE_LABEL, DISABLED_TEXT } from './access.js';
import { transcribe } from './llm.js';
import { createProposal, fileKind } from './remarcador.js';

const TZ = process.env.TZ_NEGOCIO || 'America/Argentina/Buenos_Aires';
const FRONTEND_URL = process.env.FRONTEND_URL || '';

/** Ayuda según lo que puede hacer cada usuario */
export function helpFor(access) {
  const c = (p) => !access || can(access, p);
  const parts = ['<b>📦 StockFácil — comandos</b>'];
  if (access?.readonly) parts.push(esc(DISABLED_TEXT(access)));
  const prod = [];
  if (c('productos')) prod.push('/alta Nombre | cantidad | costo | precio [| stock mín]\n   <i>ej: /alta Remera negra | 10 | 5000 | 9500 | 3</i>');
  if (c('reponer')) prod.push('/compra Producto | cantidad [| costo unitario]\n   <i>reponer stock</i>');
  if (c('vender')) prod.push('/venta Producto | cantidad [| precio unitario]');
  if (c('ajustar')) prod.push('/ajuste Producto | +/-cantidad [| motivo]');
  if (c('productos')) prod.push('/precio Producto | precio venta [| costo]');
  prod.push('/stock [búsqueda] — ver stock', '/bajo — productos con stock bajo');
  parts.push('<b>Productos y stock</b>\n' + prod.join('\n'));
  if (c('caja') && (!access || hasModule(access, 'caja'))) parts.push('<b>Caja</b>\n/gasto monto | descripción\n/ingreso monto | descripción');
  const datos = [];
  if (c('ver_costos')) datos.push('/resumen [hoy|semana|mes|anio]', '/ultimos — últimos movimientos');
  if (c('vender')) datos.push('/hoy — mis ventas de hoy');
  datos.push(c('deshacer') ? '/deshacer — borra tu último movimiento' : '/deshacer — anula tu última venta de hoy');
  datos.push('/negocio — info del negocio');
  parts.push('<b>Datos</b>\n' + datos.join('\n'));
  parts.push('Separá los datos con <code>|</code> o <code>;</code>. Los números aceptan 1.500,50 o 1500.5');
  if (!access || hasModule(access, 'asistente')) {
    parts.push('💬 <b>Asistente IA:</b> también podés escribirme normal ("vendí 2 remeras negras", "¿qué tengo con stock bajo?"), mandarme un <b>audio</b> o una <b>foto</b> de un artículo para reconocerlo.');
  }
  if (c('ver_costos') && c('productos')) {
    parts.push('🏷️ <b>Remarcar:</b> mandame la <b>lista de precios del proveedor</b> (PDF, Excel o una foto con la palabra "lista") y te preparo los precios nuevos manteniendo tu margen.');
  }
  return parts.join('\n\n');
}
export const HELP = helpFor(null);

const COMMANDS = [
  ['alta', 'Dar de alta un producto'],
  ['venta', 'Registrar una venta'],
  ['compra', 'Reponer stock'],
  ['gasto', 'Registrar un gasto'],
  ['ingreso', 'Registrar otro ingreso'],
  ['ajuste', 'Ajustar stock'],
  ['precio', 'Cambiar precio'],
  ['stock', 'Ver stock'],
  ['bajo', 'Stock bajo'],
  ['resumen', 'Resumen del negocio'],
  ['hoy', 'Mis ventas de hoy'],
  ['ultimos', 'Últimos movimientos'],
  ['deshacer', 'Deshacer último movimiento'],
  ['negocio', 'Info del negocio'],
  ['ayuda', 'Ver comandos'],
];

const ICON = { venta: '🟢', compra: '🔵', ajuste: '⚙️', gasto: '🔴', ingreso: '🟡' };

const html = (ctx, text, extra = {}) =>
  ctx.reply(text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

function num(value, label, { allowZero = true, allowNegative = false } = {}) {
  const n = parseNumber(value);
  if (Number.isNaN(n)) fail(`"${value}" no es un número válido para ${label}.`);
  if (!allowNegative && n < 0) fail(`${label} no puede ser negativo.`);
  if (!allowZero && n === 0) fail(`${label} debe ser mayor a 0.`);
  return n;
}

async function insertMovement(ctx, business, row) {
  const { data, error } = await supabase.from('movements').insert({
    business_id: business.id,
    source: 'telegram',
    created_by: ctx.state.userId || String(ctx.chat.id),
    ...row,
  }).select().single();
  if (error) fail(error.message);
  return data;
}

async function getProduct(id) {
  const { data } = await supabase.from('products').select('*').eq('id', id).single();
  return data;
}

function lowStockWarn(p) {
  return Number(p.stock) <= Number(p.min_stock)
    ? `\n⚠️ <b>Stock bajo</b> (mínimo ${qty(p.min_stock)})` : '';
}

export function createBot(token) {
  if (!token) {
    console.error('Falta TELEGRAM_BOT_TOKEN');
    process.exit(1);
  }
  const bot = new Telegraf(token);

  // Carga el negocio vinculado a este chat
  // Carga el negocio, la persona vinculada a este chat y su rol
  bot.use(async (ctx, next) => {
    if (ctx.chat) {
      const { data } = await supabase
        .from('telegram_links')
        .select('business_id, user_id, businesses(id, name, currency, owner_id)')
        .eq('chat_id', ctx.chat.id)
        .maybeSingle();
      const business = data?.businesses || null;
      if (business) {
        const userId = data.user_id || business.owner_id;
        const access = await getAccess(business.id, userId).catch((e) => { console.error('[acceso]', e.message); return null; });
        if (access) {
          ctx.state.business = { id: business.id, name: business.name, currency: business.currency };
          ctx.state.userId = userId;
          ctx.state.access = access;
          // Lo que haga este chat queda en la auditoría a nombre de su persona, vía Telegram
          return withActor({ userId, source: 'telegram', via: 'telegram' }, next);
        } else {
          ctx.state.revoked = true; // la persona ya no es parte del negocio
        }
      }
    }
    return next();
  });

  // Envoltorio: exige vínculo y maneja errores
  const cmd = (name, handler, perm) => bot.command(name, async (ctx) => {
    const business = ctx.state.business;
    if (ctx.state.revoked) return ctx.reply('⛔ Ya no tenés acceso a este negocio. Pedile al dueño que te invite de nuevo.');
    if (!business) {
      return html(ctx, '🔗 Este chat no está vinculado a ningún negocio.\n\n' +
        'Entrá al panel web → <b>Configuración</b> → <b>Vincular Telegram</b> y enviá aquí ' +
        '<code>/vincular CODIGO</code>.' + (FRONTEND_URL ? `\n\n${esc(FRONTEND_URL)}` : ''));
    }
    const perms = [].concat(perm || []);
    if (perms.length && !perms.some((p) => can(ctx.state.access, p))) {
      if (ctx.state.access.readonly) return ctx.reply(DISABLED_TEXT(ctx.state.access));
      return html(ctx, `⛔ Tu usuario (${esc(ROLE_LABEL[ctx.state.access.role] || ctx.state.access.role)}) no puede usar /${name}.`);
    }
    try {
      await handler(ctx, business, commandArgs(ctx.message.text));
    } catch (e) {
      if (!(e instanceof UserError)) console.error(`[/${name}]`, e);
      await html(ctx, '⚠️ ' + esc(e.message || 'Error inesperado'));
    }
  });

  // ---------- Vinculación ----------
  async function linkChat(ctx, rawCode) {
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) return html(ctx, 'Usá: <code>/vincular CODIGO</code>');
    const { data: lc, error: lcErr } = await supabase.from('link_codes').select('*').eq('code', code).maybeSingle();
    if (lcErr) console.error('[vincular] error leyendo link_codes', lcErr);
    if (!lc) {
      const d = keyDiagnostics();
      if (!d.ok) {
        console.error('[vincular] ' + d.mensaje);
        return ctx.reply('⚠️ El servidor está mal configurado (clave de Supabase incorrecta), por eso no encuentra el código. Avisale al administrador: ' + d.mensaje);
      }
      console.warn(`[vincular] código ${code} no encontrado (proyecto ${d.proyecto})`);
    }
    if (!lc || new Date(lc.expires_at) < new Date()) {
      return ctx.reply('❌ Código inválido o vencido. Generá uno nuevo desde el panel web.');
    }
    const { error } = await supabase.from('telegram_links').upsert({
      chat_id: ctx.chat.id,
      business_id: lc.business_id,
      user_id: lc.user_id || null,
      username: ctx.from?.username || null,
      first_name: ctx.from?.first_name || null,
    });
    if (error) {
      console.error(error);
      return ctx.reply('⚠️ No se pudo vincular. Probá de nuevo.');
    }
    await supabase.from('link_codes').delete().eq('code', code);
    const { data: b } = await supabase.from('businesses').select('name, owner_id').eq('id', lc.business_id).single();
    const access = await getAccess(lc.business_id, lc.user_id || b?.owner_id).catch(() => null);
    return html(ctx, `✅ Chat vinculado a <b>${esc(b?.name)}</b>` +
      (access ? ` como <b>${esc(ROLE_LABEL[access.role] || access.role)}</b>` : '') + `.\n\n${helpFor(access)}`);
  }

  bot.start(async (ctx) => {
    const payload = commandArgs(ctx.message.text);
    if (payload) return linkChat(ctx, payload);
    if (ctx.state.business) {
      return html(ctx, `👋 Hola! Estás en <b>${esc(ctx.state.business.name)}</b>.\n\n${helpFor(ctx.state.access)}`);
    }
    return html(ctx, '👋 <b>Bienvenido a StockFácil</b>\n\nGestioná el stock y las ventas de tu ' +
      'emprendimiento desde Telegram.\n\nPara empezar, creá tu cuenta en el panel web, andá a ' +
      '<b>Configuración → Vincular Telegram</b> y enviá aquí <code>/vincular CODIGO</code>.' +
      (FRONTEND_URL ? `\n\n${esc(FRONTEND_URL)}` : ''));
  });

  bot.command('vincular', (ctx) => linkChat(ctx, commandArgs(ctx.message.text)));
  bot.command(['ayuda', 'help'], (ctx) => html(ctx, helpFor(ctx.state.access || null)));

  // ---------- Productos ----------
  cmd('alta', async (ctx, b, args) => {
    const [name, c = '0', costo = '0', precio = '0', min = '0'] = splitArgs(args);
    if (!name) {
      return html(ctx, 'Usá: <code>/alta Nombre | cantidad | costo | precio | stock mín</code>\n' +
        '<i>ej: /alta Taza cerámica | 12 | 2500 | 6000 | 4</i>');
    }
    const cantidad = num(c, 'la cantidad');
    const unitCost = num(costo, 'el costo');
    const salePrice = num(precio, 'el precio');
    const minStock = num(min, 'el stock mínimo');

    const { data: p, error } = await supabase.from('products').insert({
      business_id: b.id, name, unit_cost: unitCost, sale_price: salePrice, min_stock: minStock,
    }).select().single();
    if (error) {
      if (error.code === '23505') fail(`Ya existe "${name}". Usá /compra para sumar stock.`);
      fail(error.message);
    }
    if (cantidad > 0) {
      await insertMovement(ctx, b, {
        type: 'compra', product_id: p.id, quantity: cantidad, unit_price: unitCost, note: 'Alta de producto',
      });
    }
    const margen = salePrice > 0 ? ((salePrice - unitCost) / salePrice) * 100 : 0;
    return html(ctx, `✅ <b>${esc(p.name)}</b> dado de alta\n` +
      `Stock: ${qty(cantidad)} u\nCosto: ${money(unitCost, b.currency)} · Precio: ${money(salePrice, b.currency)}\n` +
      `Margen: ${margen.toFixed(1)}%` +
      (cantidad > 0 ? `\nInvertido: ${money(cantidad * unitCost, b.currency)}` : ''));
  }, 'productos');

  cmd('compra', async (ctx, b, args) => {
    const [prod, c, costo] = splitArgs(args);
    if (!prod || !c) return html(ctx, 'Usá: <code>/compra Producto | cantidad | costo unitario</code>');
    const p = await findProduct(b.id, prod);
    const q = num(c, 'la cantidad', { allowZero: false });
    const d = await registerDocument(b.id, 'compra', [{
      product_id: p.id, quantity: q, unit_price: costo ? num(costo, 'el costo') : 0,
    }], { source: 'telegram', userId: ctx.state.userId });
    const np = await getProduct(p.id);
    const costs = can(ctx.state.access, 'ver_costos');
    return html(ctx, `🔵 <b>Compra registrada</b>\n${qty(q)} × ${esc(p.name)}` +
      (costs ? ` · total invertido <b>${money(d.total, b.currency)}</b>` : '') +
      `\nStock actual: ${qty(np.stock)} u` + (costs ? ` · costo prom. ${money(np.unit_cost, b.currency)}` : ''));
  }, 'reponer');

  cmd('venta', async (ctx, b, args) => {
    const [prod, c = '1', precio] = splitArgs(args);
    if (!prod) return html(ctx, 'Usá: <code>/venta Producto | cantidad | precio</code>\n<i>ej: /venta Remera negra | 2</i>');
    const p = await findProduct(b.id, prod);
    const q = num(c, 'la cantidad', { allowZero: false });
    const d = await registerDocument(b.id, 'ticket', [{
      product_id: p.id, quantity: q, unit_price: precio ? num(precio, 'el precio') : 0,
    }], { source: 'telegram', userId: ctx.state.userId });
    const np = await getProduct(p.id);
    let gan = '';
    if (can(ctx.state.access, 'ver_costos')) {
      const { data: m } = await supabase.from('movements').select('total, quantity, unit_cost').eq('document_id', d.document_id).single();
      gan = ` · Ganancia: ${money(Number(m.total) - Number(m.quantity) * Number(m.unit_cost), b.currency)}`;
    }
    return html(ctx, `🟢 <b>Venta registrada</b> (ticket #${d.number})\n${qty(q)} × ${esc(p.name)}\n` +
      `Total: <b>${money(d.total, b.currency)}</b>${gan}\n` +
      `Stock restante: ${qty(np.stock)} u${lowStockWarn(np)}`);
  }, 'vender');

  cmd('ajuste', async (ctx, b, args) => {
    const [prod, c, motivo] = splitArgs(args);
    if (!prod || !c) return html(ctx, 'Usá: <code>/ajuste Producto | -2 | rotura</code>');
    const p = await findProduct(b.id, prod);
    await insertMovement(ctx, b, {
      type: 'ajuste', product_id: p.id,
      quantity: num(c, 'la cantidad', { allowZero: false, allowNegative: true }),
      note: motivo || null,
    });
    const np = await getProduct(p.id);
    return html(ctx, `⚙️ Ajuste aplicado a <b>${esc(p.name)}</b>. Stock: ${qty(np.stock)} u${lowStockWarn(np)}`);
  }, 'ajustar');

  cmd('precio', async (ctx, b, args) => {
    const [prod, precio, costo] = splitArgs(args);
    if (!prod || !precio) return html(ctx, 'Usá: <code>/precio Producto | precio venta | costo</code>');
    const p = await findProduct(b.id, prod);
    const upd = { sale_price: num(precio, 'el precio') };
    if (costo) upd.unit_cost = num(costo, 'el costo');
    const { data: np, error } = await supabase.from('products').update(upd).eq('id', p.id).select().single();
    if (error) fail(error.message);
    const margen = np.sale_price > 0 ? ((np.sale_price - np.unit_cost) / np.sale_price) * 100 : 0;
    return html(ctx, `💲 <b>${esc(np.name)}</b>\nPrecio: ${money(np.sale_price, b.currency)} · ` +
      `Costo: ${money(np.unit_cost, b.currency)} · Margen: ${margen.toFixed(1)}%`);
  }, 'productos');

  cmd('stock', async (ctx, b, args) => {
    let q = supabase.from('products').select('name, stock, min_stock, sale_price, unit_cost')
      .eq('business_id', b.id).eq('active', true).eq('is_group', false).order('name').limit(60);
    if (args) q = q.ilike('name', `%${likeEscape(args)}%`);
    const { data, error } = await q;
    if (error) fail(error.message);
    if (!data.length) return ctx.reply(args ? `Sin resultados para "${args}".` : 'Todavía no hay productos. Usá /alta.');
    const valor = data.reduce((s, p) => s + p.stock * p.unit_cost, 0);
    const lines = data.map((p) => `${Number(p.stock) <= Number(p.min_stock) ? '⚠️' : '•'} ${esc(p.name)} — <b>${qty(p.stock)}</b> u · ${money(p.sale_price, b.currency)}`);
    return html(ctx, `<b>📦 Stock${args ? ` "${esc(args)}"` : ''}</b> (${data.length})\n\n${lines.join('\n')}` +
      (can(ctx.state.access, 'ver_costos') ? `\n\nValor a costo: <b>${money(valor, b.currency)}</b>` : ''));
  });

  cmd('bajo', async (ctx, b) => {
    const { data, error } = await supabase.rpc('get_dashboard_period', { p_business: b.id, p_period: 'hoy', p_tz: TZ });
    if (error) fail(error.message);
    const list = data.bajo_stock;
    if (!list.length) return ctx.reply('✅ Ningún producto está por debajo del stock mínimo.');
    return html(ctx, '<b>⚠️ Stock bajo</b>\n\n' + list.map((p) =>
      `• ${esc(p.nombre)} — ${qty(p.stock)} u (mín. ${qty(p.min_stock)})`).join('\n'));
  });

  // ---------- Caja ----------
  const cash = (type) => async (ctx, b, args) => {
    let [monto, desc] = splitArgs(args);
    if (monto && desc === undefined) {
      // permite "/gasto 5000 envío a cliente"
      const m = monto.match(/^(\S+)\s*(.*)$/);
      monto = m[1]; desc = m[2];
    }
    if (!monto) return html(ctx, `Usá: <code>/${type} monto | descripción</code>`);
    const total = num(monto, 'el monto', { allowZero: false });
    await insertMovement(ctx, b, { type, total, note: desc || null });
    return html(ctx, `${ICON[type]} ${type === 'gasto' ? 'Gasto' : 'Ingreso'} registrado: <b>${money(total, b.currency)}</b>` +
      (desc ? `\n${esc(desc)}` : ''));
  };
  const cashGuard = (type) => async (ctx, b, args) => {
    if (!hasModule(ctx.state.access, 'caja')) return ctx.reply('El módulo de caja está apagado. Prendelo en Administración → Configuración → Rubro y módulos.');
    return cash(type)(ctx, b, args);
  };
  cmd('gasto', cashGuard('gasto'), 'caja');
  cmd('ingreso', cashGuard('ingreso'), 'caja');

  // ---------- Datos ----------
  cmd('resumen', async (ctx, b, args) => {
    const period = (args || 'mes').toLowerCase().replace('año', 'anio');
    const names = { hoy: 'Hoy', semana: 'Esta semana', mes: 'Este mes', anio: 'Este año' };
    if (!names[period]) return html(ctx, 'Usá: <code>/resumen hoy|semana|mes|anio</code>');
    const { data, error } = await supabase.rpc('get_dashboard_period', { p_business: b.id, p_period: period, p_tz: TZ });
    if (error) fail(error.message);
    const k = data.kpis; const s = data.stock; const h = data.historico; const c = b.currency;
    const top = data.top.slice(0, 3).map((t, i) => `${i + 1}. ${esc(t.nombre)} — ${qty(t.unidades)} u · ${money(t.ventas, c)}`).join('\n');
    return html(ctx, `<b>📊 ${esc(b.name)} · ${names[period]}</b>

💰 Ventas: <b>${money(k.ventas, c)}</b> (${k.cantidad_ventas} ventas · ${qty(k.unidades_vendidas)} u)
📈 Ganancia bruta: ${money(k.ganancia_bruta, c)} · margen ${k.margen}%
🔴 Gastos: ${money(k.gastos, c)}
✅ <b>Ganancia neta: ${money(k.ganancia_neta, c)}</b>

🔵 Invertido en mercadería: ${money(k.compras, c)}
⬆️ Entradas: ${money(k.entradas, c)} · ⬇️ Salidas: ${money(k.salidas, c)}
💵 Balance de caja: <b>${money(k.balance_caja, c)}</b>

📦 Stock valorizado: ${money(s.valor_costo, c)} (a precio de venta ${money(s.valor_venta, c)})
⚠️ Productos con stock bajo: ${data.bajo_stock.length}
${top ? `\n<b>🏆 Más vendidos</b>\n${top}\n` : ''}
<i>Histórico: invertido ${money(h.invertido_total, c)} · ganancia ${money(h.ganancia_total, c)}</i>` +
      (FRONTEND_URL ? `\n\n📊 Dashboard completo: ${esc(FRONTEND_URL)}` : ''));
  }, 'ver_costos');

  // Ventas propias del día (sirve a cualquier vendedor)
  cmd('hoy', async (ctx, b) => {
    const d = await myDay(b.id, ctx.state.userId);
    if (!d.list.length) return ctx.reply('Hoy todavía no registraste ventas.');
    const lines = d.list.slice(0, 15).map((t) => `${t.status === 'anulado' ? '❌' : '🟢'} #${t.number} · ` +
      `${(t.lines || []).map((l) => `${qty(l.quantity)} × ${esc(l.product)}`).join(', ')} · ${money(t.total, b.currency)}`);
    return html(ctx, `<b>🧾 Tus ventas de hoy</b>\n\n${lines.join('\n')}\n\n` +
      `Total: <b>${money(d.total, b.currency)}</b> en ${d.tickets} ticket(s)`);
  }, 'vender');

  cmd('ultimos', async (ctx, b) => {
    const { data, error } = await supabase.from('movements')
      .select('type, quantity, total, note, created_at, products(name)')
      .eq('business_id', b.id).order('created_at', { ascending: false }).limit(10);
    if (error) fail(error.message);
    if (!data.length) return ctx.reply('Todavía no hay movimientos.');
    return html(ctx, '<b>🧾 Últimos movimientos</b>\n\n' + data.map((m) => {
      const what = m.products ? `${qty(m.quantity)} × ${esc(m.products.name)}` : esc(m.note || '');
      return `${ICON[m.type] || '↔️'} ${dateTime(m.created_at, TZ)} · ${m.type} · ${what}${!['ajuste', 'transferencia'].includes(m.type) ? ` · ${money(m.total, b.currency)}` : ''}`;
    }).join('\n'));
  }, 'ver_costos');

  cmd('deshacer', async (ctx, b) => {
    const uid = ctx.state.userId;
    if (!can(ctx.state.access, 'deshacer')) {
      // Vendedor: su última venta de hoy
      const d = await myDay(b.id, uid);
      const last = d.list.find((t) => t.status !== 'anulado');
      if (!last) return ctx.reply('No tenés ventas de hoy para anular.');
      await voidDocument(last.id, uid);
      return html(ctx, `↩️ Anulado el ticket #${last.number} (${money(last.total, b.currency)}). El stock volvió.`);
    }
    const { data: m } = await supabase.from('movements')
      .select('id, type, quantity, total, note, document_id, products(name)')
      .eq('business_id', b.id).in('created_by', [String(ctx.chat.id), uid].filter(Boolean))
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!m) return ctx.reply('No hay movimientos tuyos para deshacer.');
    await deleteMovement(b.id, m.id, uid);
    const what = m.products ? `${qty(m.quantity)} × ${esc(m.products.name)}` : esc(m.note || '');
    return html(ctx, `↩️ Deshecho: ${ICON[m.type] || ''} ${m.type} ${what} (${money(m.total, b.currency)})` +
      (m.document_id ? '\n<i>Era parte de un ticket: se anuló el ticket completo.</i>' : ''));
  });

  cmd('negocio', async (ctx, b) => {
    const { count } = await supabase.from('telegram_links').select('*', { count: 'exact', head: true }).eq('business_id', b.id);
    const a = ctx.state.access;
    return html(ctx, `🏪 <b>${esc(b.name)}</b>\nTu rol: ${esc(ROLE_LABEL[a.role] || a.role)}\nMoneda: ${b.currency}\nChats vinculados: ${count}` +
      (FRONTEND_URL ? `\nPanel: ${esc(FRONTEND_URL)}` : ''));
  });

  // ---------- Asistente IA: texto libre y fotos ----------
  async function askAgent(ctx, message, imageUrl) {
    const business = ctx.state.business;
    if (ctx.state.revoked) return ctx.reply('⛔ Ya no tenés acceso a este negocio.');
    if (!business) return ctx.reply('Primero vinculá este chat: /vincular CODIGO');
    if (!aiEnabled()) return ctx.reply('Usá un comando, por ejemplo /venta Remera | 1 — o /ayuda para ver todos.');
    await ctx.sendChatAction('typing').catch(() => {});
    try {
      const out = await runAgent({
        business, access: ctx.state.access, userId: ctx.state.userId, chatId: ctx.chat.id,
        message, imageUrl, source: 'telegram',
      });
      // Telegram no entiende Markdown de la IA tal cual: convertimos **negrita** a HTML
      const text = esc(out.reply).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      return html(ctx, text.slice(0, 4000));
    } catch (e) {
      console.error('[agente telegram]', e);
      return ctx.reply('⚠️ El asistente no pudo responder: ' + (e.message || 'error'));
    }
  }

  // ---------- Remarcador: lista de precios del proveedor (PDF, Excel, CSV o foto con "lista") ----------
  const PRICE_CAPTION = /\b(lista|precios?|proveedor|remarc)/i;
  async function readPriceList(ctx, fileId, mime, fileName) {
    const { business, access, userId } = ctx.state;
    if (!can(access, 'ver_costos') || !can(access, 'productos')) {
      return ctx.reply('Sólo el dueño puede actualizar precios con la lista del proveedor.');
    }
    if (!process.env.GEMINI_API_KEY) return ctx.reply('Para leer listas de precios hay que activar la IA (GEMINI_API_KEY).');
    try {
      await ctx.sendChatAction('typing').catch(() => {});
      await ctx.reply('📄 Recibí la lista. La leo y la comparo con tu catálogo, puede tardar un minuto…');
      const link = await ctx.telegram.getFileLink(fileId);
      const buffer = Buffer.from(await (await fetch(link.href)).arrayBuffer());
      const u = await createProposal({ businessId: business.id, userId, source: 'telegram', file: { buffer, mime, fileName }, fileName });
      const s = u.summary || {};
      const pct = s.avg_cost_pct !== null && s.avg_cost_pct !== undefined ? `${s.avg_cost_pct > 0 ? '+' : ''}${String(s.avg_cost_pct).replace('.', ',')}%` : '—';
      const url = FRONTEND_URL ? `${FRONTEND_URL.replace(/\/$/, '')}/precios?lista=${u.id}` : '';
      return html(ctx, [
        `🏷️ <b>Lista${u.supplier ? ` de ${esc(u.supplier)}` : ''}</b>: ${s.rows} artículos`,
        `✅ ${s.matched} encontrados en tu catálogo (${s.by_code} por código)`,
        s.to_review ? `👀 ${s.to_review} para revisar` : null,
        s.unmatched ? `➕ ${s.unmatched} que no tenés cargados` : null,
        `📈 Aumento promedio de costo: <b>${pct}</b>`,
        '',
        'Todavía no cambié ningún precio. ' + (url ? `Revisalo y aplicalo acá:\n${esc(url)}` : 'Revisalo y aplicalo en el panel, en Productos → Actualizar precios.'),
      ].filter((x) => x !== null).join('\n'));
    } catch (e) {
      console.error('[lista telegram]', e);
      return ctx.reply('⚠️ No pude leer la lista: ' + e.message);
    }
  }

  bot.on('document', async (ctx) => {
    if (!ctx.state.business) return ctx.reply('Primero vinculá este chat: /vincular CODIGO');
    const d = ctx.message.document;
    const kind = fileKind(d.mime_type || '', d.file_name || '');
    if (!kind) return ctx.reply('Puedo leer listas de precios en PDF, Excel (.xlsx), CSV o foto.');
    if (d.file_size > 8 * 1024 * 1024) return ctx.reply('El archivo es muy grande (máximo 8 MB).');
    if (kind === 'image' && !PRICE_CAPTION.test(ctx.message.caption || '')) {
      return ctx.reply('Si es una lista de precios, mandala de nuevo con la palabra "lista" en el texto.');
    }
    return readPriceList(ctx, d.file_id, d.mime_type || '', d.file_name || '');
  });

  bot.on('photo', async (ctx) => {
    const business = ctx.state.business;
    if (!business) return ctx.reply('Primero vinculá este chat: /vincular CODIGO');
    if (PRICE_CAPTION.test(ctx.message.caption || '')) {
      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      return readPriceList(ctx, photo.file_id, 'image/jpeg', 'lista.jpg');
    }
    if (!aiEnabled()) return ctx.reply('Para reconocer fotos hay que activar el asistente IA (GEMINI_API_KEY).');
    try {
      const photo = ctx.message.photo[ctx.message.photo.length - 1]; // mayor resolución
      const link = await ctx.telegram.getFileLink(photo.file_id);
      const buf = Buffer.from(await (await fetch(link.href)).arrayBuffer());
      const url = await uploadImage(business.id, buf, 'image/jpeg', 'tg');
      return askAgent(ctx, ctx.message.caption || '', url);
    } catch (e) {
      console.error('[foto]', e);
      return ctx.reply('⚠️ No pude procesar la foto: ' + e.message);
    }
  });

  bot.on(['voice', 'audio'], async (ctx) => {
    if (!ctx.state.business) return ctx.reply('Primero vinculá este chat: /vincular CODIGO');
    if (!aiEnabled()) return ctx.reply('Para entender audios hay que activar el asistente IA (GEMINI_API_KEY).');
    const media = ctx.message.voice || ctx.message.audio;
    if (media.duration > 120) return ctx.reply('El audio es muy largo: mandame uno de menos de 2 minutos.');
    try {
      await ctx.sendChatAction('typing').catch(() => {});
      const link = await ctx.telegram.getFileLink(media.file_id);
      const buf = Buffer.from(await (await fetch(link.href)).arrayBuffer());
      const text = await transcribe(buf, media.mime_type || 'audio/ogg');
      await html(ctx, `🎙️ <i>${esc(text)}</i>`);
      return askAgent(ctx, text);
    } catch (e) {
      console.error('[audio]', e);
      return ctx.reply('⚠️ No pude entender el audio: ' + e.message);
    }
  });

  bot.on('text', (ctx) => {
    if (ctx.message.text.startsWith('/')) return ctx.reply('Comando desconocido. Mirá /ayuda');
    return askAgent(ctx, ctx.message.text);
  });

  bot.catch((err, ctx) => {
    console.error('Error del bot', err);
    ctx.reply?.('⚠️ Ocurrió un error inesperado.').catch(() => {});
  });

  bot.registerCommands = () => bot.telegram.setMyCommands(
    COMMANDS.map(([command, description]) => ({ command, description })),
  );

  return bot;
}
