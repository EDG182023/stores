// Importar y exportar productos con planillas (Excel .xlsx o CSV).
// Funciones puras: leer CSV, reconocer columnas, convertir números y armar filas.
import { UNITS } from './format.js';

/** Columnas de la plantilla, en orden. La primera de cada alias es el título que se exporta. */
export const COLUMNS = [
  { key: 'name', aliases: ['nombre', 'producto', 'articulo', 'item', 'descripcion del producto'], required: true },
  { key: 'sku', aliases: ['codigo', 'sku', 'cod', 'codigo interno', 'cod interno', 'referencia'] },
  { key: 'barcode', aliases: ['codigo de barras', 'cod barras', 'codigo barras', 'barcode', 'ean', 'ean13', 'upc'] },
  { key: 'category', aliases: ['categoria', 'rubro', 'familia', 'seccion'] },
  { key: 'brand', aliases: ['marca'] },
  { key: 'unit_cost', aliases: ['costo', 'precio de costo', 'precio costo', 'costo unitario', 'p costo'], number: true },
  { key: 'sale_price', aliases: ['precio', 'precio de venta', 'precio venta', 'pvp', 'precio final', 'p venta'], number: true },
  { key: 'stock', aliases: ['stock', 'cantidad', 'existencia', 'stock inicial', 'stock actual', 'cant'], number: true },
  { key: 'min_stock', aliases: ['stock minimo', 'minimo', 'stock min', 'min'], number: true },
  { key: 'unit', aliases: ['unidad', 'unidad de medida', 'um'] },
  { key: 'description', aliases: ['descripcion', 'detalle', 'observaciones'] },
];

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const ALIAS = new Map(COLUMNS.flatMap((c) => c.aliases.map((a) => [norm(a), c.key])));

/** Lee un CSV (separado por ; , o tab, con comillas) y devuelve filas como arrays */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => firstLine.split(ch).length - 1;
  const sep = [';', '\t', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ';');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

/** "1.500,50", "$ 1500", "1,5" o 1500 → número. Vacío → null. Texto inválido → NaN */
export function parseNumber(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let s = String(v).replace(/[$\s ]/g, '').replace(/^ARS/i, '');
  if (s === '' || s === '-') return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // El separador que aparece último es el decimal
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) && s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // 1.500 o 12.000.000 = miles
  }
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

/** Busca la fila de títulos (dentro de las primeras 10) y devuelve qué columna es cada campo */
export function detectHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i += 1) {
    const map = {};
    rows[i].forEach((title, col) => {
      const key = ALIAS.get(norm(title));
      if (key && map[key] === undefined) map[key] = col;
    });
    if (map.name !== undefined) return { headerRow: i, map };
  }
  return null;
}

const text = (v, max = 300) => {
  if (v === null || v === undefined) return null;
  const s = (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim();
  return s ? s.slice(0, max) : null;
};

/**
 * Convierte la planilla en productos listos para guardar.
 * Devuelve { items, errors, columns } — items: { line, name, fields, stock }.
 */
export function sheetToProducts(rows) {
  const head = detectHeader(rows);
  if (!head) return { items: [], errors: [{ line: 1, error: 'No encontramos la columna "Nombre". Usá la plantilla o poné los títulos en la primera fila.' }], columns: [] };
  const { headerRow, map } = head;
  const items = [];
  const errors = [];
  const seen = new Map();
  for (let i = headerRow + 1; i < rows.length; i += 1) {
    const r = rows[i];
    const line = i + 1;
    const get = (k) => (map[k] === undefined ? undefined : r[map[k]]);
    const name = text(get('name'), 200);
    if (!name) {
      if (r.some((c) => text(c))) errors.push({ line, error: 'Falta el nombre' });
      continue;
    }
    const fields = {};
    let bad = null;
    for (const c of COLUMNS) {
      if (c.key === 'name' || c.key === 'stock' || map[c.key] === undefined) continue;
      const raw = get(c.key);
      if (c.number) {
        const n = parseNumber(raw);
        if (n === null) continue;
        if (Number.isNaN(n) || n < 0) { bad = `"${raw}" no es un número válido en ${c.aliases[0]}`; break; }
        fields[c.key] = Math.round(n * 1000) / 1000;
      } else if (c.key === 'unit') {
        const u = norm(raw).replace(/\s/g, '');
        const unit = { un: 'u', unidad: 'u', unidades: 'u', kilo: 'kg', kilos: 'kg', litro: 'l', litros: 'l', lt: 'l', metro: 'm', metros: 'm', pares: 'par', cajas: 'caja' }[u] || u;
        if (unit) fields.unit = UNITS.includes(unit) ? unit : 'u';
      } else {
        const v = text(raw, c.key === 'description' ? 2000 : 200);
        if (v) fields[c.key] = c.key === 'barcode' ? v.replace(/\.0$/, '') : v;
      }
    }
    let stock = null;
    if (!bad && map.stock !== undefined) {
      const n = parseNumber(get('stock'));
      if (Number.isNaN(n) || n < 0) bad = `"${get('stock')}" no es una cantidad válida`;
      else stock = n;
    }
    if (bad) { errors.push({ line, name, error: bad }); continue; }
    const k = name.toLowerCase();
    if (seen.has(k)) { errors.push({ line, name, error: `Repetido (ya está en la fila ${seen.get(k)})` }); continue; }
    seen.set(k, line);
    items.push({ line, name, fields, stock });
  }
  return { items, errors, columns: Object.keys(map) };
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fmtNum = (n) => (n === null || n === undefined || n === '' ? '' : String(n).replace('.', ','));

/** CSV con ; y coma decimal, como lo abre Excel en español */
export function productsToCsv(products) {
  const titles = ['Nombre', 'Código', 'Código de barras', 'Categoría', 'Marca', 'Costo', 'Precio', 'Stock', 'Stock mínimo', 'Unidad', 'Descripción'];
  const lines = products.map((p) => [
    p.name, p.sku, p.barcode, p.category, p.brand, fmtNum(p.unit_cost), fmtNum(p.sale_price),
    fmtNum(p.stock), fmtNum(p.min_stock), p.unit || 'u', p.description,
  ].map(csvCell).join(';'));
  return `﻿${[titles.join(';'), ...lines].join('\r\n')}\r\n`;
}

export const TEMPLATE_ROWS = [
  { name: 'Remera negra talle M', sku: 'REM-N-M', barcode: '7790001000011', category: 'Remeras', brand: 'Propia', unit_cost: 5000, sale_price: 9500, stock: 10, min_stock: 3, unit: 'u', description: 'Algodón peinado' },
  { name: 'Yerba 1 kg', sku: 'YER-1', barcode: '7790387000014', category: 'Almacén', brand: '', unit_cost: 2800, sale_price: 3900, stock: 24, min_stock: 6, unit: 'u', description: '' },
];

export function downloadText(filename, content, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
