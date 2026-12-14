// Remarcador con IA: lee la lista de precios de un proveedor (PDF, foto, Excel o CSV),
// la empareja con el catálogo y propone el costo nuevo y el precio que mantiene el margen.
//
// Lo puro (columnas, emparejamiento, precios) no usa red y se prueba en pricelist.test.js.
// La IA (Gemini) sólo se usa para leer PDFs/fotos, para entender planillas raras y para
// desempatar nombres dudosos. Nada se aplica sin que el dueño lo apruebe.
import { parseNumber } from './utils.js';

export const MAX_ROWS = 3000;

// ---------------------------------------------------------------------------
// Texto
// ---------------------------------------------------------------------------

const UNIT_ALIASES = [
  [/\b(\d+(?:[.,]\d+)?)\s*(?:lts?|litros?|l)\b/g, '$1l'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:ml|cc|cm3)\b/g, '$1ml'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:kgs?|kilos?)\b/g, '$1kg'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:grs?|gramos?|g)\b/g, '$1g'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:mts?|metros?|m)\b/g, '$1m'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:u|un|uds?|unid(?:ades)?)\b/g, '$1u'],
  [/\bx\s*(\d+)/g, 'x$1'],
];
const STOP = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'sin', 'y', 'en', 'para', 'por', 'a', 'x']);

export function normalize(text = '') {
  let s = String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[^a-z0-9.,\s]/g, ' ');
  for (const [re, rep] of UNIT_ALIASES) s = s.replace(re, rep);
  return s.replace(/(\d),(\d)/g, '$1.$2').replace(/,/g, ' ').replace(/\.(?!\d)|(?<!\d)\./g, ' ').replace(/\s+/g, ' ').trim();
}

export function tokens(text) {
  return normalize(text).split(' ').map((t) => t.replace(/^\.+|\.+$/g, '')).filter((t) => t && !STOP.has(t));
}

/** Código comparable: sin espacios, guiones ni ceros a la izquierda */
export function normCode(code) {
  const s = String(code ?? '').toUpperCase().replace(/[\s\-_./]/g, '').replace(/^0+(?=.)/, '');
  return s.length >= 2 ? s : '';
}

const hasDigit = (t) => /\d/.test(t);

/**
 * Parecido entre dos nombres, de 0 a 1 (Dice sobre palabras). Si los dos tienen medidas
 * o números y no coinciden (Coca 500ml vs Coca 1.5l) baja mucho: es otro producto.
 */
export function similarity(a, b) {
  const A = new Set(Array.isArray(a) ? a : tokens(a));
  const B = new Set(Array.isArray(b) ? b : tokens(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  else {
    // prefijos: "galletit" ~ "galletitas", "choc" ~ "chocolate"
    for (const u of B) if (t.length >= 4 && u.length >= 4 && (t.startsWith(u) || u.startsWith(t))) { inter += 0.7; break; }
  }
  let score = (2 * inter) / (A.size + B.size);
  const numA = [...A].filter(hasDigit);
  const numB = [...B].filter(hasDigit);
  if (numA.length && numB.length && !numA.some((n) => B.has(n))) score *= 0.35;
  return Math.min(1, score);
}

// ---------------------------------------------------------------------------
// Planillas: encontrar las columnas
// ---------------------------------------------------------------------------

const HEAD = {
  code: /^(cod(igo)?|art(iculo)?|sku|ref(erencia)?|id|item|ean|barras|nro)\b/i,
  desc: /(descrip|detalle|producto|articulo|nombre|denominaci)/i,
  price: /(precio|costo|p\.?\s*lista|lista|importe|valor|neto|unitario|\$)/i,
  brand: /^(marca)\b/i,
};
const PRICE_PREFER = /(neto|costo|lista|unitario|precio)/i;
const PRICE_AVOID = /(sugerid|publico|venta|pvp|final)/i;

/**
 * Busca la fila de encabezados y las columnas de código, descripción y precio.
 * Devuelve { header, code, desc, price, brand } (índices) o null si no se reconoce.
 */
export function detectColumns(rows) {
  const top = rows.slice(0, 30);
  for (let r = 0; r < top.length; r += 1) {
    const cells = (top[r] || []).map((c) => String(c ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    const find = (re, avoid = []) => cells.findIndex((c, i) => c && re.test(c) && !avoid.includes(i));
    const desc = find(HEAD.desc);
    if (desc < 0) continue;
    // Precio: preferimos costo/neto/lista y evitamos "precio sugerido al público"
    const priceCols = cells.map((c, i) => (c && i !== desc && HEAD.price.test(c) ? i : -1)).filter((i) => i >= 0);
    if (!priceCols.length) continue;
    const price = priceCols.find((i) => PRICE_PREFER.test(cells[i]) && !PRICE_AVOID.test(cells[i]))
      ?? priceCols.find((i) => !PRICE_AVOID.test(cells[i])) ?? priceCols[0];
    const code = find(HEAD.code, [desc, price]);
    const brand = find(HEAD.brand, [desc, price, code]);
    return { header: r, code: code >= 0 ? code : null, desc, price, brand: brand >= 0 ? brand : null };
  }
  return null;
}

/** Filas de datos según el mapeo de columnas. Saltea subtítulos y filas sin precio. */
export function rowsFromSheet(rows, map) {
  const out = [];
  for (let r = map.header + 1; r < rows.length && out.length < MAX_ROWS; r += 1) {
    const row = rows[r] || [];
    const desc = String(row[map.desc] ?? '').trim();
    const raw = row[map.price];
    const cost = typeof raw === 'number' ? raw : parseNumber(String(raw ?? '').replace(/[^\d.,-]/g, ''));
    if (!desc || !Number.isFinite(cost) || cost <= 0) continue;
    out.push({
      code: map.code !== null && map.code !== undefined ? String(row[map.code] ?? '').trim() || null : null,
      description: map.brand !== null && map.brand !== undefined && row[map.brand]
        ? `${desc} ${String(row[map.brand]).trim()}` : desc,
      cost,
    });
  }
  return out;
}

/** Texto de un CSV/TSV a filas */
export function parseDelimited(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  const first = lines.slice(0, 5).join('\n');
  const sep = ['\t', ';', ','].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  return lines.map((line) => {
    const cells = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i += 1; } else q = !q; }
      else if (ch === sep && !q) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    return cells.map((c) => c.trim());
  });
}

// ---------------------------------------------------------------------------
// Emparejar con el catálogo
// ---------------------------------------------------------------------------

export const AUTO_SCORE = 0.72;   // desde acá se empareja solo (si no hay otro muy parecido)
export const DOUBT_SCORE = 0.3;   // entre esto y AUTO_SCORE decide la IA (o queda para revisar)

/**
 * Para cada fila: match por código (código del proveedor guardado, SKU o código de barras)
 * y si no, por nombre. Devuelve [{ ...fila, i, product_id, by, score, candidates }].
 * `candidates` (hasta 5) sólo en las dudosas, para que decida la IA o el usuario.
 */
export function matchRows(rows, products) {
  const byCode = new Map();
  for (const p of products) {
    for (const c of [p.supplier_code, p.sku, p.barcode]) {
      const k = normCode(c);
      if (k && !byCode.has(k)) byCode.set(k, p);
    }
  }
  // Índice invertido por palabra para no comparar contra todo el catálogo
  const prodTokens = products.map((p) => tokens(`${p.name} ${p.brand || ''}`));
  const index = new Map();
  prodTokens.forEach((ts, idx) => {
    for (const t of new Set(ts)) {
      const key = t.slice(0, 4);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(idx);
    }
  });

  return rows.map((row, i) => {
    const base = { ...row, i, product_id: null, by: null, score: 0, candidates: [] };
    const k = normCode(row.code);
    if (k && byCode.has(k)) return { ...base, product_id: byCode.get(k).id, by: 'codigo', score: 1 };

    const ts = tokens(row.description);
    const pool = new Set();
    for (const t of ts) for (const idx of index.get(t.slice(0, 4)) || []) pool.add(idx);
    const scored = [...pool]
      .map((idx) => ({ id: products[idx].id, name: products[idx].name, score: similarity(ts, prodTokens[idx]) }))
      .sort((a, b) => b.score - a.score);
    const [best, second] = scored;
    if (!best || best.score < DOUBT_SCORE) return base;
    if (best.score >= AUTO_SCORE && (!second || best.score - second.score >= 0.12)) {
      return { ...base, product_id: best.id, by: 'nombre', score: round2(best.score) };
    }
    return { ...base, score: round2(best.score), candidates: scored.slice(0, 5).map((c) => ({ ...c, score: round2(c.score) })) };
  });
}

/** Si dos filas apuntan al mismo producto, se queda la de mejor puntaje */
export function dedupeMatches(matched) {
  const best = new Map();
  for (const m of matched) {
    if (!m.product_id) continue;
    const prev = best.get(m.product_id);
    if (!prev || m.score > prev.score) best.set(m.product_id, m);
  }
  return matched.map((m) => (m.product_id && best.get(m.product_id) !== m
    ? { ...m, duplicate_of: best.get(m.product_id).i, product_id: null, by: null } : m));
}

// ---------------------------------------------------------------------------
// Precios
// ---------------------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100;

/** Paso de redondeo: 'auto' depende del precio (kiosco: de a 10; caro: de a 100) */
export function roundStep(price, rounding = 'auto') {
  if (rounding !== 'auto') return Math.max(0, Number(rounding) || 0);
  if (price < 1000) return 10;
  if (price < 10000) return 50;
  return 100;
}

/** Redondea hacia arriba al paso (los comercios redondean para arriba) */
export function roundPrice(price, rounding = 'auto') {
  const step = roundStep(price, rounding);
  if (!step) return round2(price);
  return round2(Math.ceil(round2(price / step)) * step);
}

/** Costo final de la fila: aplica descuento del proveedor y suma IVA si la lista viene sin IVA */
export function finalCost(listCost, { discount = 0, iva = 0 } = {}) {
  return round2(listCost * (1 - (Number(discount) || 0) / 100) * (1 + (Number(iva) || 0) / 100));
}

/**
 * Propuesta para un producto.
 *  mode 'margen' (default): mantiene el recargo actual sobre el costo de referencia
 *    (costo del proveedor anterior, o si no hay, el costo promedio).
 *  mode 'recargo': aplica opts.markup % a todos.
 * Si el producto no tiene costo o precio, usa opts.markup.
 */
export function proposePrice(product, newCost, opts = {}) {
  const markupDefault = Number(opts.markup ?? 50) / 100;
  const refCost = Number(product.supplier_cost) > 0 ? Number(product.supplier_cost) : Number(product.unit_cost) || 0;
  const price = Number(product.sale_price) || 0;
  const keep = opts.mode !== 'recargo' && refCost > 0 && price > 0;
  const markup = keep ? price / refCost - 1 : markupDefault;
  const newPrice = roundPrice(newCost * (1 + markup), opts.rounding ?? 'auto');
  const costPct = refCost > 0 ? round2(((newCost - refCost) / refCost) * 100) : null;
  const pricePct = price > 0 ? round2(((newPrice - price) / price) * 100) : null;
  const flags = [];
  if (costPct !== null && Math.abs(costPct) > 60) flags.push('salto');   // ¿unidad distinta, caja vs unidad?
  if (costPct !== null && costPct < 0) flags.push('baja');
  if (newPrice <= newCost) flags.push('sin_margen');
  return {
    ref_cost: round2(refCost), new_cost: round2(newCost), cost_pct: costPct,
    old_price: price, new_price: newPrice, price_pct: pricePct,
    markup_pct: round2(markup * 100), kept_margin: keep, flags,
  };
}

/** Arma la propuesta completa (lo que ve el usuario) a partir de las filas ya emparejadas */
export function buildProposal(matched, products, opts = {}) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const items = matched.map((m) => {
    const cost = finalCost(m.cost, opts);
    const p = m.product_id ? byId.get(m.product_id) : null;
    const item = {
      i: m.i, code: m.code || null, description: m.description, list_cost: m.cost, cost,
      by: m.by, score: m.score, candidates: m.candidates?.length ? m.candidates : undefined,
      duplicate_of: m.duplicate_of,
      product: p ? { id: p.id, name: p.name, sku: p.sku || null, stock: Number(p.stock) || 0 } : null,
    };
    if (p) {
      Object.assign(item, proposePrice(p, cost, opts));
      // Por defecto se aplica salvo saltos raros (posible error de unidad) o emparejamientos dudosos
      item.selected = !item.flags.includes('salto') && (['codigo', 'ia', 'manual'].includes(m.by) || m.score >= AUTO_SCORE);
    }
    return item;
  });
  return { items, summary: summarize(items) };
}

export function summarize(items) {
  const matched = items.filter((x) => x.product);
  const pcts = matched.map((x) => x.cost_pct).filter((x) => x !== null && x !== undefined);
  return {
    rows: items.length,
    matched: matched.length,
    by_code: matched.filter((x) => x.by === 'codigo').length,
    to_review: matched.filter((x) => !x.selected).length + items.filter((x) => !x.product && x.candidates).length,
    unmatched: items.filter((x) => !x.product).length,
    avg_cost_pct: pcts.length ? round2(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
  };
}
