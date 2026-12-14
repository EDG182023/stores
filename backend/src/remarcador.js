// Remarcador con IA: lectura de la lista con Gemini, propuesta guardada, aplicar y deshacer.
// La lógica pura (columnas, emparejamiento, precios) está en pricelist.js.
import { supabase } from './supabase.js';
import { AIError } from './llm.js';
import {
  MAX_ROWS, AUTO_SCORE, detectColumns, rowsFromSheet, parseDelimited, matchRows, dedupeMatches, buildProposal,
} from './pricelist.js';
import { parseNumber } from './utils.js';

const MODEL = () => process.env.AI_PRICELIST_MODEL || process.env.AI_MODEL || 'gemini-3.5-flash-lite';
const MAX_FILE = 8 * 1024 * 1024;

export const FILE_KINDS = {
  pdf: /pdf/,
  image: /^image\/(jpe?g|png|webp|heic|heif)/,
  xlsx: /spreadsheetml|officedocument\.spreadsheet/,
  csv: /csv|tab-separated|text\/plain/,
};
export function fileKind(mime = '', name = '') {
  const n = name.toLowerCase();
  if (FILE_KINDS.pdf.test(mime) || n.endsWith('.pdf')) return 'pdf';
  if (FILE_KINDS.xlsx.test(mime) || n.endsWith('.xlsx')) return 'xlsx';
  if (FILE_KINDS.csv.test(mime) || /\.(csv|tsv|txt)$/.test(n)) return 'csv';
  if (FILE_KINDS.image.test(mime) || /\.(jpe?g|png|webp|heic)$/.test(n)) return 'image';
  return null;
}

// ---------------------------------------------------------------------------
// Gemini con salida JSON
// ---------------------------------------------------------------------------

async function geminiJSON(parts, schema, { maxTokens = 8192 } = {}) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AIError('Para leer listas de precios hace falta GEMINI_API_KEY en Render.', 503);
  const body = (thinking) => JSON.stringify({
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      maxOutputTokens: maxTokens,
      temperature: 0,
      ...(thinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
    },
  });
  const send = (thinking) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL()}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: body(thinking),
  });
  let res = await send(true);
  let json = await res.json().catch(() => ({}));
  if (res.status === 400 && /think/i.test(JSON.stringify(json))) { res = await send(false); json = await res.json().catch(() => ({})); }
  if (!res.ok) throw new AIError('La IA no pudo leer la lista: ' + (json?.error?.message || res.status), res.status);
  const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  try {
    return JSON.parse(text);
  } catch {
    // Lista enorme: la respuesta se cortó. Rescatamos las filas completas.
    const cut = text.lastIndexOf('}');
    try { return JSON.parse(text.slice(0, cut + 1) + ']}'); } catch { /* sigue abajo */ }
    throw new AIError('La IA devolvió una respuesta que no se pudo leer. Probá con una parte de la lista.', 502);
  }
}

const ROWS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    proveedor: { type: 'STRING', nullable: true },
    iva_incluido: { type: 'BOOLEAN', nullable: true },
    filas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          codigo: { type: 'STRING', nullable: true },
          descripcion: { type: 'STRING' },
          precio: { type: 'NUMBER' },
        },
        required: ['descripcion', 'precio'],
      },
    },
  },
  required: ['filas'],
};

const READ_PROMPT = `Esto es una lista de precios de un proveedor de un comercio argentino.
Extraé TODOS los artículos, en el orden en que aparecen:
- codigo: el código o número de artículo del proveedor (null si no hay).
- descripcion: el nombre completo del artículo con marca, medida y presentación (ej. "Aceite Cocinero 1,5 L x 12").
- precio: el precio unitario de COSTO para el comercio, como número (en Argentina "1.234,50" es 1234.5).
  Si hay varias columnas de precio, usá el precio de lista o neto para el comercio, no el "sugerido al público".
No inventes filas. Saltá títulos, rubros y notas.
proveedor: nombre del proveedor si figura. iva_incluido: true/false si la lista lo aclara, si no null.`;

/** PDF o foto → filas */
async function readWithAI(buffer, mime) {
  if (buffer.length > MAX_FILE) throw new AIError('El archivo es muy grande (máximo 8 MB). Probá partir la lista.', 413);
  const out = await geminiJSON([
    { inline_data: { mime_type: mime, data: buffer.toString('base64') } },
    { text: READ_PROMPT },
  ], ROWS_SCHEMA, { maxTokens: 60000 });
  const rows = (out.filas || [])
    .map((f) => ({
      code: f.codigo ? String(f.codigo).trim() : null,
      description: String(f.descripcion || '').trim(),
      cost: typeof f.precio === 'number' ? f.precio : parseNumber(f.precio),
    }))
    .filter((r) => r.description && Number.isFinite(r.cost) && r.cost > 0)
    .slice(0, MAX_ROWS);
  return { supplier: out.proveedor || null, ivaIncluded: out.iva_incluido ?? null, rows };
}

/** Planilla con encabezados raros: la IA dice qué columna es cuál mirando las primeras filas */
async function mapColumnsWithAI(rows) {
  const sample = rows.slice(0, 25).map((r, i) => `${i}: ${(r || []).map((c, j) => `[${j}] ${String(c ?? '').slice(0, 40)}`).join(' | ')}`).join('\n');
  const out = await geminiJSON([{ text: `Estas son las primeras filas de una planilla de precios de un proveedor (fila: [columna] valor).
Decí qué fila es el encabezado (o -1 si no hay) y el índice de columna del código de artículo (null si no hay),
de la descripción del producto y del precio de costo/lista para el comercio (no el sugerido al público).

${sample}` }], {
    type: 'OBJECT',
    properties: {
      fila_encabezado: { type: 'INTEGER' },
      col_codigo: { type: 'INTEGER', nullable: true },
      col_descripcion: { type: 'INTEGER' },
      col_precio: { type: 'INTEGER' },
      proveedor: { type: 'STRING', nullable: true },
    },
    required: ['fila_encabezado', 'col_descripcion', 'col_precio'],
  }, { maxTokens: 1024 });
  return {
    map: { header: out.fila_encabezado, code: out.col_codigo ?? null, desc: out.col_descripcion, price: out.col_precio, brand: null },
    supplier: out.proveedor || null,
  };
}

/** Filas de planilla (array de arrays) → filas de la lista */
export async function readSheetRows(sheet) {
  let map = detectColumns(sheet);
  let supplier = null;
  if (!map) ({ map, supplier } = await mapColumnsWithAI(sheet));
  const rows = rowsFromSheet(sheet, map);
  if (!rows.length) throw new AIError('No encontré artículos con precio en la planilla. Revisá que tenga columnas de descripción y precio.', 422);
  return { supplier, ivaIncluded: null, rows };
}

/** Lee la lista desde un archivo (buffer) */
export async function readList({ buffer, mime, fileName }) {
  const kind = fileKind(mime, fileName);
  if (kind === 'pdf') return readWithAI(buffer, 'application/pdf');
  if (kind === 'image') return readWithAI(buffer, mime.startsWith('image/') ? mime : 'image/jpeg');
  if (kind === 'xlsx') {
    const { readSheet } = await import('read-excel-file/node');
    return readSheetRows(await readSheet(buffer));
  }
  if (kind === 'csv') return readSheetRows(parseDelimited(buffer.toString('utf8')));
  throw new AIError('Mandá la lista en PDF, Excel (.xlsx), CSV o una foto.', 415);
}

// ---------------------------------------------------------------------------
// Desempate con IA: filas dudosas con sus candidatos
// ---------------------------------------------------------------------------

async function resolveDoubts(matched) {
  const doubtful = matched.filter((m) => !m.product_id && m.candidates?.length);
  if (!doubtful.length || !process.env.GEMINI_API_KEY) return matched;
  const decided = new Map();
  const BATCH = 60;
  const batches = [];
  for (let k = 0; k < doubtful.length && k < 600; k += BATCH) batches.push(doubtful.slice(k, k + BATCH));
  await Promise.all(batches.map(async (batch) => {
    const text = batch.map((m) => `Fila ${m.i}: "${m.description}"${m.code ? ` (cód. ${m.code})` : ''}\n`
      + m.candidates.map((c, j) => `  ${j + 1}. ${c.name}`).join('\n')).join('\n');
    try {
      const out = await geminiJSON([{ text: `Para cada fila de la lista del proveedor, elegí cuál de los productos del catálogo del comercio es EL MISMO artículo
(misma marca, variedad y medida/presentación). Si ninguno es el mismo, respondé 0. No adivines.

${text}` }], {
        type: 'OBJECT',
        properties: { r: { type: 'ARRAY', items: { type: 'OBJECT', properties: { fila: { type: 'INTEGER' }, opcion: { type: 'INTEGER' } }, required: ['fila', 'opcion'] } } },
        required: ['r'],
      }, { maxTokens: 4096 });
      for (const x of out.r || []) decided.set(x.fila, x.opcion);
    } catch (e) {
      console.warn('[remarcador] desempate IA falló:', e.message);
    }
  }));
  return matched.map((m) => {
    const opt = decided.get(m.i);
    if (m.product_id || !opt || !m.candidates?.[opt - 1]) return m;
    const c = m.candidates[opt - 1];
    return { ...m, product_id: c.id, by: 'ia', score: Math.max(m.score, c.score) };
  });
}

// ---------------------------------------------------------------------------
// Propuesta, aplicar y deshacer
// ---------------------------------------------------------------------------

async function loadCatalog(businessId) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('products')
      .select('id, name, sku, barcode, brand, unit_cost, sale_price, stock, supplier_cost, supplier_code')
      .eq('business_id', businessId).eq('active', true).eq('is_group', false)
      .order('name').range(from, from + 999);
    if (error) {
      if (/supplier_/.test(error.message)) throw new Error('Falta correr migration_012_remarcador.sql en Supabase.');
      throw new Error(error.message);
    }
    all.push(...data);
    if (data.length < 1000) break;
  }
  return all;
}

export const DEFAULT_OPTIONS = { discount: 0, iva: 0, rounding: 'auto', mode: 'margen', markup: 50 };

export function cleanOptions(o = {}) {
  const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
  return {
    discount: num(o.discount, 0, 0, 90),
    iva: num(o.iva, 0, 0, 27),
    rounding: ['auto', '0', '1', '10', '50', '100', '500', '1000'].includes(String(o.rounding)) ? String(o.rounding) : 'auto',
    mode: o.mode === 'recargo' ? 'recargo' : 'margen',
    markup: num(o.markup, 50, 0, 1000),
  };
}

/**
 * Lee la lista, la empareja y guarda la propuesta. Devuelve la fila de price_updates.
 * Entrada: { file: {buffer, mime, fileName} } o { sheet: [[...]], fileName }.
 */
export async function createProposal({ businessId, userId, source = 'web', file, sheet, fileName, supplier, options, onStatus = () => {} }) {
  onStatus('Leyendo la lista…');
  const read = sheet ? await readSheetRows(sheet) : await readList(file);
  if (!read.rows.length) throw new AIError('No encontré artículos con precio en la lista.', 422);
  onStatus(`Leí ${read.rows.length} artículos. Buscándolos en tu catálogo…`);
  const opts = cleanOptions({ ...DEFAULT_OPTIONS, ...options });
  const products = await loadCatalog(businessId);
  let matched = matchRows(read.rows, products);
  const doubts = matched.filter((m) => !m.product_id && m.candidates?.length).length;
  if (doubts) {
    onStatus(`Revisando con IA ${doubts} nombres dudosos…`);
    matched = await resolveDoubts(matched);
  }
  matched = dedupeMatches(matched);
  const { items, summary } = buildProposal(matched, products, opts);
  const { data, error } = await supabase.from('price_updates').insert({
    business_id: businessId, user_id: userId || null, source,
    supplier: (supplier || read.supplier || '').slice(0, 120) || null,
    file_name: (fileName || file?.fileName || '').slice(0, 200) || null,
    options: { ...opts, iva_incluido: read.ivaIncluded }, summary, items,
  }).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}

/** Recalcula la propuesta con otras opciones (descuento, IVA, redondeo, recargo) sin volver a leer */
export async function recalcProposal({ businessId, id, options, matches = {} }) {
  const u = await getProposal(businessId, id);
  if (u.status !== 'propuesta') throw new Error('Esta lista ya fue aplicada.');
  const opts = cleanOptions({ ...u.options, ...options });
  const products = await loadCatalog(businessId);
  const valid = new Set(products.map((p) => p.id));
  let matched = u.items.map((it) => {
    const base = {
      i: it.i, code: it.code, description: it.description, cost: it.list_cost,
      product_id: it.product?.id || null, by: it.by, score: it.score ?? (it.product ? AUTO_SCORE : 0),
      candidates: it.candidates, duplicate_of: it.duplicate_of,
    };
    // Emparejamiento a mano: { [fila]: product_id | null }
    if (Object.prototype.hasOwnProperty.call(matches, it.i)) {
      const pid = matches[it.i];
      if (pid && valid.has(pid)) return { ...base, product_id: pid, by: 'manual', score: 1, duplicate_of: undefined };
      if (!pid) return { ...base, product_id: null, by: null };
    }
    return base;
  });
  matched = dedupeMatches(matched);
  const { items, summary } = buildProposal(matched, products, opts);
  const { data, error } = await supabase.from('price_updates')
    .update({ options: { ...u.options, ...opts }, items, summary }).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}

export async function getProposal(businessId, id) {
  const { data, error } = await supabase.from('price_updates').select('*').eq('id', id).eq('business_id', businessId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) { const e = new Error('No encontré esa lista'); e.status = 404; throw e; }
  return data;
}

export async function listProposals(businessId) {
  const { data, error } = await supabase.from('price_updates')
    .select('id, supplier, file_name, source, status, summary, created_at, applied_at, undone_at')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  return data;
}

/** items: [{product_id, new_price, new_cost, code}] (lo que el usuario dejó tildado, con sus ediciones) */
export async function applyProposal({ businessId, id, items }) {
  await getProposal(businessId, id);   // verifica que sea de este negocio
  const clean = (items || []).filter((x) => x?.product_id).map((x) => ({
    product_id: String(x.product_id),
    new_price: Number.isFinite(Number(x.new_price)) && x.new_price !== null && x.new_price !== '' ? Number(x.new_price) : null,
    new_cost: Number.isFinite(Number(x.new_cost)) && x.new_cost !== null && x.new_cost !== '' ? Number(x.new_cost) : null,
    code: x.code ? String(x.code).slice(0, 60) : null,
  }));
  if (!clean.length) throw new Error('No elegiste ningún producto para actualizar.');
  const { data, error } = await supabase.rpc('apply_price_update', { p_update: id, p_items: clean });
  if (error) throw new Error(error.message);
  return data;
}

export async function undoProposal({ businessId, id }) {
  await getProposal(businessId, id);
  const { data, error } = await supabase.rpc('undo_price_update', { p_update: id });
  if (error) throw new Error(error.message);
  return data;
}
