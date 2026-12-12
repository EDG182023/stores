// Operaciones del negocio, compartidas por el bot de Telegram y el asistente IA.
import { supabase } from './supabase.js';
import { likeEscape } from './utils.js';

export class UserError extends Error {}
export const fail = (msg) => { throw new UserError(msg); };

export const PRODUCT_FIELDS = 'id, name, sku, category, brand, barcode, description, unit_cost, sale_price, stock, min_stock, unit, image_url, weight_kg, length_cm, width_cm, height_cm, attributes, track_lot, track_expiry, track_serial';

export async function findProduct(businessId, query) {
  const q = (query || '').trim();
  if (!q) fail('Indicá el producto.');
  const base = () => supabase.from('products').select('*')
    .eq('business_id', businessId).eq('active', true).eq('is_group', false);

  let { data } = await base().ilike('name', likeEscape(q)).limit(2);
  if (data?.length === 1) return data[0];
  ({ data } = await base().eq('sku', q).limit(2));
  if (data?.length === 1) return data[0];
  ({ data } = await base().ilike('name', `%${likeEscape(q)}%`).order('name').limit(8));
  if (!data?.length) fail(`No encontré "${q}".`);
  if (data.length > 1) {
    fail(`Hay varios productos con "${q}": ${data.map((p) => p.name).join(', ')}. Indicá cuál.`);
  }
  return data[0];
}

export async function getProduct(businessId, id) {
  const { data, error } = await supabase.from('products').select('*')
    .eq('business_id', businessId).eq('id', id).maybeSingle();
  if (error) fail(error.message);
  if (!data) fail('Producto inexistente');
  return data;
}

export async function searchProducts(businessId, { texto, soloStockBajo } = {}) {
  let q = supabase.from('products').select(PRODUCT_FIELDS)
    .eq('business_id', businessId).eq('active', true).eq('is_group', false).order('name').limit(150);
  if (texto) {
    const t = likeEscape(texto.trim().replace(/[,()]/g, ' '));
    q = q.or(`name.ilike.%${t}%,sku.ilike.%${t}%,category.ilike.%${t}%,brand.ilike.%${t}%,description.ilike.%${t}%,barcode.eq.${t}`);
  }
  const { data, error } = await q;
  if (error) fail(error.message);
  return soloStockBajo ? data.filter((p) => Number(p.stock) <= Number(p.min_stock)) : data;
}

export async function insertMovement(businessId, row, { source, createdBy }) {
  const { data, error } = await supabase.from('movements').insert({
    business_id: businessId, source, created_by: createdBy, ...row,
  }).select().single();
  if (error) fail(error.message);
  return data;
}

/** Mapea campos en castellano (asistente) a columnas */
export function productPatch(input = {}) {
  const map = {
    nombre: 'name', sku: 'sku', categoria: 'category', marca: 'brand', codigo_barras: 'barcode',
    descripcion: 'description', costo: 'unit_cost', precio: 'sale_price', stock_minimo: 'min_stock',
    peso_kg: 'weight_kg', largo_cm: 'length_cm', ancho_cm: 'width_cm', alto_cm: 'height_cm',
    atributos: 'attributes', foto_url: 'image_url', unidad: 'unit',
    controla_lote: 'track_lot', controla_vencimiento: 'track_expiry', controla_serie: 'track_serial',
  };
  const out = {};
  for (const [k, col] of Object.entries(map)) {
    if (input[k] !== undefined && input[k] !== null && input[k] !== '') out[col] = input[k];
  }
  return out;
}

export async function createProduct(businessId, input, ctx) {
  const patch = productPatch(input);
  if (!patch.name) fail('Falta el nombre del producto.');
  const { data: p, error } = await supabase.from('products')
    .insert({ business_id: businessId, unit_cost: 0, sale_price: 0, ...patch })
    .select().single();
  if (error) {
    if (error.code === '23505') fail(`Ya existe un producto llamado "${patch.name}".`);
    fail(error.message);
  }
  const qty = Number(input.cantidad_inicial || 0);
  if (qty > 0) {
    await insertMovement(businessId, {
      type: 'compra', product_id: p.id, quantity: qty, unit_price: p.unit_cost, note: 'Stock inicial',
    }, ctx);
  }
  return getProduct(businessId, p.id);
}

export async function updateProduct(businessId, id, input) {
  await getProduct(businessId, id);
  const patch = productPatch(input);
  if (patch.attributes) {
    const { data: cur } = await supabase.from('products').select('attributes').eq('id', id).single();
    patch.attributes = { ...(cur?.attributes || {}), ...patch.attributes };
  }
  if (!Object.keys(patch).length) fail('No hay cambios para guardar.');
  const { data, error } = await supabase.from('products').update(patch).eq('id', id).select().single();
  if (error) fail(error.code === '23505' ? 'Ya existe otro producto con ese nombre.' : error.message);
  return data;
}

export async function dashboard(businessId, periodo = 'mes', tz) {
  const { data, error } = await supabase.rpc('get_dashboard_period', {
    p_business: businessId, p_period: periodo, p_tz: tz,
  });
  if (error) fail(error.message);
  return data;
}

export async function lastMovements(businessId, n = 10) {
  const { data, error } = await supabase.from('movements')
    .select('id, type, quantity, unit_price, total, note, source, created_at, document_id, products(name)')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(Math.min(n, 30));
  if (error) fail(error.message);
  return data;
}

/** Deshace un movimiento; si es parte de un ticket o documento, anula el documento completo */
export async function deleteMovement(businessId, id, userId) {
  const { data: m } = await supabase.from('movements').select('id, document_id')
    .eq('business_id', businessId).eq('id', id).maybeSingle();
  if (!m) fail('Movimiento inexistente');
  if (m.document_id) return voidDocument(m.document_id, userId);
  const { error } = await supabase.from('movements').delete().eq('id', id);
  if (error) fail(error.message);
  return { ok: true };
}

// ---------- Documentos (tickets, compras, recepciones, pedidos) ----------
// Todas pasan por funciones de la base que validan permisos del usuario.

/** lines: [{product_id, quantity, unit_price?, location_id?, lot?, serial?, expires_on?}] */
export async function registerDocument(businessId, type, lines, { party, payment, note, source, userId } = {}) {
  const { data, error } = await supabase.rpc('register_document', {
    p_business: businessId, p_type: type, p_lines: lines,
    p_party: party || null, p_payment: payment || null, p_note: note || null,
    p_source: source || 'web', p_user: userId,
  });
  if (error) fail(error.message);
  return data;
}

/** Pedido con cabecera de entrega: header = {party, contact, delivery_address, delivery_date, note} */
export async function createOrder(businessId, lines, header = {}, { source, userId } = {}) {
  const { data, error } = await supabase.rpc('create_order', {
    p_business: businessId, p_lines: lines, p_header: header || {},
    p_source: source || 'web', p_user: userId,
  });
  if (error) fail(error.message);
  return data;
}

export async function voidDocument(documentId, userId) {
  const { data, error } = await supabase.rpc('void_document', { p_document: documentId, p_user: userId });
  if (error) fail(error.message);
  return data;
}

export async function myDay(businessId, userId) {
  const { data, error } = await supabase.rpc('my_day', { p_business: businessId, p_user: userId });
  if (error) fail(error.message);
  return data;
}

export async function replenishment(businessId, userId) {
  const { data, error } = await supabase.rpc('replenishment_list', { p_business: businessId, p_user: userId });
  if (error) fail(error.message);
  return data;
}

/** Existencias detalladas por ubicación, lote y serie */
export async function stockDetail(businessId, productId) {
  const { data, error } = await supabase.from('stock_items')
    .select('quantity, lot, serial, expires_on, locations(code, name)')
    .eq('business_id', businessId).eq('product_id', productId).gt('quantity', 0)
    .order('expires_on', { ascending: true, nullsFirst: false });
  if (error) fail(error.message);
  return data.map((s) => ({
    ubicacion: s.locations?.code, cantidad: Number(s.quantity), lote: s.lot || undefined,
    serie: s.serial || undefined, vence: s.expires_on || undefined,
  }));
}

export async function findLocation(businessId, code) {
  if (!code) return null;
  const { data } = await supabase.from('locations').select('id, code, name')
    .eq('business_id', businessId).eq('active', true).ilike('code', likeEscape(String(code).trim())).maybeSingle();
  if (!data) fail(`No existe la ubicación "${code}".`);
  return data;
}

export async function openOrders(businessId) {
  const { data, error } = await supabase.from('documents')
    .select('id, number, status, party, contact, delivery_address, delivery_date, note, total, created_at, document_lines(product_name, quantity, picked)')
    .eq('business_id', businessId).eq('type', 'pedido').in('status', ['abierto', 'preparando'])
    .order('created_at');
  if (error) fail(error.message);
  return data;
}

export async function dispatchOrder(documentId, userId) {
  const { data, error } = await supabase.rpc('dispatch_order', { p_document: documentId, p_user: userId });
  if (error) fail(error.message);
  return data;
}

// ---------- Historial del asistente ----------
export async function loadHistory({ businessId, userId, chatId, limit = 12 }) {
  let q = supabase.from('assistant_messages').select('role, content, image_url, created_at')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(limit);
  q = chatId ? q.eq('chat_id', chatId) : q.eq('user_id', userId).is('chat_id', null);
  const { data, error } = await q;
  if (error) { console.warn('[historial]', error.message); return []; }
  return data.reverse();
}

export async function saveHistory({ businessId, userId, chatId }, messages) {
  const rows = messages.filter((m) => m.content).map((m) => ({
    business_id: businessId, user_id: userId || null, chat_id: chatId || null,
    role: m.role, content: String(m.content).slice(0, 8000), image_url: m.image_url || null,
  }));
  if (!rows.length) return;
  const { error } = await supabase.from('assistant_messages').insert(rows);
  if (error) console.warn('[historial]', error.message);
}
