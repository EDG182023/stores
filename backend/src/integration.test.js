// Prueba de punta a punta del bot y el asistente contra una base real.
// Se corre sólo con INTEGRATION=1 y SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY de una base de PRUEBA
// con las migraciones aplicadas y un usuario postgres local accesible con `su postgres -c psql`.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const RUN = process.env.INTEGRATION === '1';
const DB = process.env.PGDATABASE || 'stocktest';
const sql = (q) => execFileSync('su', ['postgres', '-c', `psql -X -q -t -A -v ON_ERROR_STOP=1 -d ${DB}`], { input: q }).toString().trim();

const ANA = 'aaaaaaaa-0000-0000-0000-000000000001';
const BETO = 'bbbbbbbb-0000-0000-0000-000000000002';
const BIZ = 'cccccccc-0000-0000-0000-000000000003';
const REMERA = 'dddddddd-0000-0000-0000-000000000004';

let createBot; let getAccess; let runTool; let toolsFor; let supabase;
const sent = [];

async function tg(bot, chatId, text) {
  sent.length = 0;
  await bot.handleUpdate({
    update_id: Math.floor(Math.random() * 1e9),
    message: {
      message_id: 1, date: Math.floor(Date.now() / 1000), text,
      chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false, first_name: 'Test' },
      entities: text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0].length }] : [],
    },
  });
  return sent.map((m) => m.text).join('\n---\n');
}

before(async () => {
  if (!RUN) return;
  sql(`
    delete from public.telegram_links where chat_id in (901, 902);
    delete from public.businesses where id = '${BIZ}';
    delete from auth.users where id in ('${ANA}', '${BETO}');
    insert into auth.users(id, email) values ('${ANA}', 'ana.int@test.com'), ('${BETO}', 'beto.int@test.com');
    insert into public.businesses(id, owner_id, name, rubro) values ('${BIZ}', '${ANA}', 'Kiosco Int', 'kiosco');
    insert into public.products(id, business_id, name, unit_cost, sale_price, min_stock) values ('${REMERA}', '${BIZ}', 'Alfajor triple', 300, 700, 5);
    insert into public.business_members(business_id, user_id, role, email) values ('${BIZ}', '${BETO}', 'vendedor', 'beto.int@test.com');
    insert into public.link_codes(code, business_id, user_id) values ('ANAINT01', '${BIZ}', '${ANA}'), ('BETOINT1', '${BIZ}', '${BETO}');
  `);
  ({ createBot } = await import('./bot.js'));
  ({ getAccess } = await import('./access.js'));
  ({ _test: { runTool, toolsFor } } = await import('./agent.js'));
  ({ supabase } = await import('./supabase.js'));
});

const botWithCapture = () => {
  const bot = createBot('123:TEST');
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Bot', username: 'TestBot' };
  Object.getPrototypeOf(bot.telegram).callApi = async (method, payload) => { if (method === 'sendMessage') sent.push(payload); return { message_id: 1 }; };
  return bot;
};

test('vincular Telegram por persona y permisos de comandos', { skip: !RUN }, async () => {
  const bot = botWithCapture();
  assert.match(await tg(bot, 901, '/vincular ANAINT01'), /vinculado a <b>Kiosco Int<\/b> como <b>Dueño/);
  assert.match(await tg(bot, 902, '/vincular BETOINT1'), /como <b>Vendedor/);
  assert.equal(sql(`select user_id from telegram_links where chat_id = 902`), BETO);

  // Dueño repone; el vendedor no
  assert.match(await tg(bot, 901, '/compra Alfajor | 20 | 320'), /Compra registrada[\s\S]*total invertido/);
  assert.match(await tg(bot, 902, '/compra Alfajor | 5'), /no puede usar \/compra/);
  // Vendedor vende sin ver ganancia; el dueño la ve
  const v = await tg(bot, 902, '/venta Alfajor | 2');
  assert.match(v, /Venta registrada<\/b> \(ticket #1\)/);
  assert.doesNotMatch(v, /Ganancia/);
  assert.match(await tg(bot, 901, '/venta Alfajor | 1'), /Ganancia/);
  assert.match(await tg(bot, 902, '/resumen'), /no puede usar \/resumen/);
  assert.doesNotMatch(await tg(bot, 902, '/stock'), /Valor a costo/);
  assert.match(await tg(bot, 901, '/stock'), /Valor a costo/);
  assert.match(await tg(bot, 902, '/hoy'), /#1[\s\S]*Total: <b>\$\s?1\.400/);
  assert.match(await tg(bot, 902, '/gasto 100 | x'), /no puede usar \/gasto/);
  // Vendedor anula su última venta; stock vuelve
  assert.match(await tg(bot, 902, '/deshacer'), /Anulado el ticket #1/);
  assert.equal(Number(sql(`select stock from products where id = '${REMERA}'`)), 19);
  // Dueño deshace su venta (parte de un ticket => anula el ticket)
  assert.match(await tg(bot, 901, '/deshacer'), /se anuló el ticket completo/);
  assert.equal(Number(sql(`select stock from products where id = '${REMERA}'`)), 20);
  assert.match(await tg(bot, 902, '/ayuda'), /\/venta/);
  assert.doesNotMatch(await tg(bot, 902, '/ayuda'), /\/compra|\/resumen|\/gasto/);
  // Si sacan al vendedor del negocio, el chat deja de operar
  sql(`delete from business_members where user_id = '${BETO}' and business_id = '${BIZ}'`);
  assert.match(await tg(bot, 902, '/venta Alfajor | 1'), /Ya no tenés acceso/);
  sql(`insert into business_members(business_id, user_id, role) values ('${BIZ}', '${BETO}', 'vendedor')`);
});

test('herramientas del asistente según el rol', { skip: !RUN }, async () => {
  sql(`insert into movements(business_id, product_id, type, quantity, unit_price) values ('${BIZ}', '${REMERA}', 'compra', 10, 300)`);
  const owner = await getAccess(BIZ, ANA);
  const seller = await getAccess(BIZ, BETO);
  const names = (a) => toolsFor(a).map((t) => t.name);
  assert.ok(names(owner).includes('resumen_negocio'));
  assert.ok(names(owner).includes('registrar_caja'));
  assert.ok(!names(seller).includes('resumen_negocio'));
  assert.ok(!names(seller).includes('registrar_compra'));
  assert.ok(!names(seller).includes('crear_producto'));
  assert.ok(names(seller).includes('registrar_venta'));
  assert.ok(!names(owner).includes('transferir'), 'sin módulos industriales no aparecen herramientas industriales');

  const business = { id: BIZ, name: 'Kiosco Int', currency: 'ARS' };
  const mk = (access, userId) => ({ business, access, userId, source: 'asistente', allowed: new Set(names(access)), actions: [] });
  // El vendedor busca: no ve costos
  const found = JSON.parse((await runTool('buscar_productos', { texto: 'alfajor' }, mk(seller, BETO))).text);
  assert.equal(found.productos[0].costo, undefined);
  assert.equal(found.productos[0].precio, 700);
  // Venta multi-producto como ticket
  const sale = JSON.parse((await runTool('registrar_venta', { items: [{ producto_id: REMERA, cantidad: 3 }], medio_de_pago: 'efectivo' }, mk(seller, BETO))).text);
  assert.equal(sale.total, 2100);
  assert.equal(sale.ganancia, undefined);
  // Aunque el modelo invente una herramienta que no tiene, no se ejecuta
  const blocked = await runTool('resumen_negocio', { periodo: 'mes' }, mk(seller, BETO));
  assert.match(blocked.text, /No tenés permiso/);
  const anul = JSON.parse((await runTool('anular_ticket', { ticket_id: sale.ticket_id }, mk(seller, BETO))).text);
  assert.equal(anul.ok, true);
  // El dueño ve el resumen
  const res = JSON.parse((await runTool('resumen_negocio', { periodo: 'hoy' }, mk(owner, ANA))).text);
  assert.ok(res.kpis);
  // Historial persistido
  const { error } = await supabase.from('assistant_messages').insert({ business_id: BIZ, user_id: BETO, role: 'user', content: 'hola' });
  assert.equal(error, null);
});
