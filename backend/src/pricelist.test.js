import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize, similarity, normCode, detectColumns, rowsFromSheet, parseDelimited,
  matchRows, dedupeMatches, roundPrice, finalCost, proposePrice, buildProposal,
} from './pricelist.js';

const CATALOG = [
  { id: 'coca500', name: 'Coca Cola 500 ml', sku: 'CC-500', unit_cost: 600, sale_price: 1000, stock: 10 },
  { id: 'coca15', name: 'Coca Cola 1,5 L', sku: null, unit_cost: 1200, sale_price: 2000, stock: 5 },
  { id: 'aceite', name: 'Aceite Cocinero 900 cc', brand: 'Cocinero', unit_cost: 2000, sale_price: 3000, supplier_cost: 2100, stock: 3 },
  { id: 'alfa', name: 'Alfajor Guaymallén triple', barcode: '7790001234567', unit_cost: 250, sale_price: 500, stock: 50 },
  { id: 'yerba', name: 'Yerba Playadito 1 kg', unit_cost: 3000, sale_price: 4500, stock: 8 },
];

test('normalize unifica medidas', () => {
  assert.equal(normalize('Aceite 1,5 Lts.'), 'aceite 1.5l');
  assert.equal(normalize('Yerba 1 Kilo'), 'yerba 1kg');
  assert.equal(normalize('Gaseosa 500 CC'), 'gaseosa 500ml');
  assert.equal(normCode(' 00-123 '), '123');
});

test('similarity castiga medidas distintas', () => {
  assert.ok(similarity('Coca Cola 500ml', 'COCA COLA 500 CC') > 0.9);
  assert.ok(similarity('Coca Cola 500ml', 'Coca Cola 1,5 L') < 0.4);
});

test('detectColumns encuentra encabezado, código, descripción y precio de costo', () => {
  const rows = [
    ['DISTRIBUIDORA EL SOL', '', '', ''],
    ['Lista N° 45 - diciembre', '', '', ''],
    ['Cód.', 'Descripción', 'Precio lista', 'Precio sugerido al público'],
    ['CC-500', 'Coca Cola 500cc', '720,50', '1200'],
    ['', 'BEBIDAS', '', ''],
    ['A1', 'Alfajor Guaymallen Triple', 300, 550],
  ];
  const map = detectColumns(rows);
  assert.deepEqual(map, { header: 2, code: 0, desc: 1, price: 2, brand: null });
  const out = rowsFromSheet(rows, map);
  assert.deepEqual(out, [
    { code: 'CC-500', description: 'Coca Cola 500cc', cost: 720.5 },
    { code: 'A1', description: 'Alfajor Guaymallen Triple', cost: 300 },
  ]);
});

test('parseDelimited con ; y comillas', () => {
  assert.deepEqual(parseDelimited('a;"b;c";1.500,5\nx;y;2'), [['a', 'b;c', '1.500,5'], ['x', 'y', '2']]);
});

test('matchRows: por código, por nombre y dudosos', () => {
  const rows = [
    { code: 'cc500', description: 'Gaseosa cola chica', cost: 700 },        // código = SKU
    { code: '7790001234567', description: 'Alfajor', cost: 300 },            // código de barras
    { code: null, description: 'COCA COLA 1.5 LTS', cost: 1400 },           // nombre
    { code: null, description: 'Yerba Playadito 500 grs', cost: 1700 },     // otra medida: no es la de 1 kg
    { code: null, description: 'Fideos Matarazzo 500g', cost: 900 },       // no está
  ];
  const m = matchRows(rows, CATALOG);
  assert.equal(m[0].product_id, 'coca500'); assert.equal(m[0].by, 'codigo');
  assert.equal(m[1].product_id, 'alfa');
  assert.equal(m[2].product_id, 'coca15'); assert.equal(m[2].by, 'nombre');
  assert.equal(m[3].product_id, null);
  assert.equal(m[4].product_id, null); assert.equal(m[4].candidates.length, 0);
});

test('dedupe deja la mejor fila por producto', () => {
  const d = dedupeMatches([{ i: 0, product_id: 'a', score: 0.8 }, { i: 1, product_id: 'a', score: 1 }]);
  assert.equal(d[0].product_id, null); assert.equal(d[0].duplicate_of, 1);
  assert.equal(d[1].product_id, 'a');
});

test('redondeo y costo final', () => {
  assert.equal(roundPrice(1201), 1250);
  assert.equal(roundPrice(843), 850);
  assert.equal(roundPrice(12001), 12100);
  assert.equal(roundPrice(1201, '1'), 1201);
  assert.equal(roundPrice(1200), 1200);
  assert.equal(finalCost(1000, { discount: 10, iva: 21 }), 1089);
});

test('proposePrice mantiene el margen sobre el costo del proveedor anterior', () => {
  const p = proposePrice(CATALOG[2], 2520, {});   // costo proveedor 2100 → 2520 (+20%), precio 3000
  assert.equal(p.cost_pct, 20);
  assert.equal(p.new_price, 3600);
  assert.equal(p.kept_margin, true);
  const q = proposePrice({ unit_cost: 0, sale_price: 0 }, 1000, { markup: 40 });
  assert.equal(q.new_price, 1400);
  assert.equal(q.kept_margin, false);
  const r = proposePrice(CATALOG[0], 2000, {});  // +233%: ¿caja en vez de unidad?
  assert.ok(r.flags.includes('salto'));
});

test('buildProposal marca para revisar los saltos raros', () => {
  const m = matchRows([{ code: 'CC-500', description: 'x', cost: 6000 }, { code: null, description: 'Coca Cola 1,5 L', cost: 1320 }], CATALOG);
  const { items, summary } = buildProposal(m, CATALOG, {});
  assert.equal(items[0].selected, false);
  assert.equal(items[1].selected, true);
  assert.equal(items[1].new_price, 2200);
  assert.equal(summary.matched, 2);
  assert.equal(summary.to_review, 1);
});
