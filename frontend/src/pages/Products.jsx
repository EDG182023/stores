import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { UNITS, flowRules, margin, money, num, toNumber, unitLabel } from '../lib/format.js';
import { Link } from 'react-router-dom';
import Modal from '../components/Modal.jsx';
import MovementForm from '../components/MovementForm.jsx';
import { onDataChanged } from '../lib/api.js';
import { uploadImage } from '../lib/images.js';
import ImportProducts from '../components/ImportProducts.jsx';
import { downloadText, productsToCsv } from '../lib/productSheet.js';

const EMPTY = {
  name: '', sku: '', category: '', brand: '', barcode: '', description: '', unit_cost: '', sale_price: '', min_stock: '',
  initial_stock: '', image_url: '', weight_kg: '', length_cm: '', width_cm: '', height_cm: '', attributes: {},
  unit: 'u', track_lot: false, track_expiry: false, track_serial: false,
};
const ATTRS = [['talle', 'Talle'], ['color', 'Color'], ['material', 'Material']];
const CATALOG_FIELDS = 'id, name, sku, category, brand, barcode, description, sale_price, stock, min_stock, unit, image_url, attributes, parent_id, is_group, weight_kg, length_cm, width_cm, height_cm, committed';

/** Ordena: cada modelo seguido de sus variantes */
function withVariants(list) {
  const kids = new Map();
  for (const p of list) if (p.parent_id) kids.set(p.parent_id, [...(kids.get(p.parent_id) || []), p]);
  const out = [];
  for (const p of list) {
    if (p.parent_id && list.some((x) => x.id === p.parent_id)) continue;
    const ch = kids.get(p.id) || [];
    out.push({ ...p, _children: ch, _stock: p.is_group ? ch.reduce((t, c) => t + Number(c.stock), 0) : Number(p.stock) });
    for (const c of ch) out.push({ ...c, _variant: true, _stock: Number(c.stock) });
  }
  return out;
}

export default function Products() {
  const { business, session, can, hasModule } = useBusiness();
  const rules = flowRules(hasModule, business);
  const cur = business.currency;
  const owner = can('productos');
  const costs = can('ver_costos');
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [editing, setEditing] = useState(null);   // producto o EMPTY
  const [addingVariant, setAddingVariant] = useState(null); // modelo
  const [moving, setMoving] = useState(null);     // { type, product }
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    const { data } = owner
      ? await supabase.from('products').select('*').eq('business_id', business.id).eq('active', true).order('name')
      : await supabase.from('catalog').select(CATALOG_FIELDS).eq('business_id', business.id).eq('active', true).order('name');
    setProducts(data || []);
  }, [business.id, owner]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const match = (p) => !s || p.name.toLowerCase().includes(s) || (p.sku || '').toLowerCase().includes(s)
      || (p.category || '').toLowerCase().includes(s) || (p.brand || '').toLowerCase().includes(s) || (p.barcode || '').includes(s);
    const low = (p) => !p.is_group && Number(p.stock) <= Number(p.min_stock);
    const list = products.filter((p) => (match(p) || (p.parent_id && products.some((g) => g.id === p.parent_id && match(g))))
      && (!onlyLow || low(p) || (p.is_group && products.some((c) => c.parent_id === p.id && low(c)))));
    return withVariants(list);
  }, [products, search, onlyLow]);

  const sellable = useMemo(() => products.filter((p) => !p.is_group), [products]);
  const totals = useMemo(() => sellable.reduce((t, p) => ({
    costo: t.costo + p.stock * (p.unit_cost || 0), venta: t.venta + p.stock * p.sale_price,
  }), { costo: 0, venta: 0 }), [sellable]);

  async function remove(p) {
    const extra = p.is_group ? ' y todas sus variantes' : '';
    if (!confirm(`¿Eliminar "${p.name}"${extra}? Se ocultará del listado (el historial se conserva).`)) return;
    await supabase.from('products').update({ active: false }).eq('id', p.id);
    if (p.is_group) await supabase.from('products').update({ active: false }).eq('parent_id', p.id);
    load();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Productos</h1>
          <p className="muted">
            {sellable.length} productos{costs ? ` · stock a costo ${money(totals.costo, cur)}` : ''} · a precio de venta {money(totals.venta, cur)}
          </p>
        </div>
        {owner && (
          <div className="btn-group">
            <button className="btn ghost" onClick={() => setImporting(true)}>📥 Importar Excel</button>
            {costs && <Link className="btn ghost" to="/precios">💲 Actualizar precios con la lista del proveedor</Link>}
            {costs && sellable.length > 0 && (
              <button className="btn ghost" onClick={() => downloadText(`productos-${new Date().toISOString().slice(0, 10)}.csv`, productsToCsv(sellable))}>📤 Exportar</button>
            )}
            <button className="btn primary" onClick={() => setEditing(EMPTY)}>+ Nuevo producto</button>
          </div>
        )}
      </header>

      <div className="toolbar">
        <input className="search" placeholder="Buscar por nombre, SKU, código o categoría…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="check"><input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Sólo stock bajo</label>
      </div>

      <div className="card no-pad">
        {rows.length === 0 ? (
          <p className="empty muted">{products.length ? 'Sin resultados.' : owner ? 'Todavía no cargaste productos. Subí tu planilla con “Importar Excel”, cargalos con “Nuevo producto” o desde Telegram con /alta.' : 'Todavía no hay productos.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Producto</th><th className="r">Stock</th>
                  {costs && <th className="r">Costo</th>}<th className="r">Precio</th>
                  {costs && <th className="r">Margen</th>}{costs && <th className="r">Valor stock</th>}<th />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const low = !p.is_group && Number(p.stock) <= Number(p.min_stock);
                  return (
                    <tr key={p.id} className={p._variant ? 'variant' : p.is_group ? 'group-row' : ''}>
                      <td>
                        <div className="prod-cell">
                          {!p._variant && (p.image_url ? <img className="thumb" src={p.image_url} alt="" loading="lazy" /> : <div className="thumb empty">{p.is_group ? '🗂️' : '📦'}</div>)}
                          <div>
                            <div className="strong">{p._variant ? variantLabel(p) : p.name}</div>
                            <div className="muted small">
                              {p.is_group ? `${p._children.length} variantes` : [p.sku, p._variant ? null : p.category, p._variant ? null : p.brand,
                                ...(p._variant ? [] : Object.values(p.attributes || {})),
                                p.barcode, p.weight_kg ? `${num(p.weight_kg)} kg` : null,
                              ].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="r">
                        <span className={`badge ${p.is_group ? 'gray' : low ? 'red' : 'green'}`}>{num(p._stock)}{unitLabel(p.unit)}</span>
                        {Number(p.committed) > 0 && <div className="muted small">{num(p.committed)} en pedidos</div>}
                      </td>
                      {costs && <td className="r">{p.is_group ? '' : money(p.unit_cost, cur)}</td>}
                      <td className="r">{p.is_group ? '' : money(p.sale_price, cur)}</td>
                      {costs && <td className="r">{p.is_group ? '' : `${margin(p.sale_price, p.unit_cost).toFixed(0)}%`}</td>}
                      {costs && <td className="r">{p.is_group ? '' : money(p.stock * p.unit_cost, cur)}</td>}
                      <td className="actions">
                        {owner && !p.is_group && <>
                          {/* Con Pedidos o Recepción activos el stock entra y sale por su flujo, no desde acá */}
                          {rules.looseSale && <button className="btn small green" onClick={() => setMoving({ type: 'venta', product: p })}>Vender</button>}
                          {rules.looseBuy
                            ? <button className="btn small blue" onClick={() => setMoving({ type: 'compra', product: p })}>Reponer</button>
                            : hasModule('reposicion') && can('reponer') && <Link className="btn small blue" to={`/recepcion?producto=${p.id}`} title="Abre Recepción con este producto">Recibir</Link>}
                          <button className="icon-btn" title="Ajustar stock" onClick={() => setMoving({ type: 'ajuste', product: p })}>±</button>
                        </>}
                        {owner && p.is_group && <button className="btn small ghost" onClick={() => setAddingVariant(p)}>+ Variante</button>}
                        {owner && <button className="icon-btn" title="Editar" onClick={() => setEditing(p)}>✎</button>}
                        {owner && <button className="icon-btn" title="Eliminar" onClick={() => remove(p)}>🗑</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {importing && (
        <Modal wide title="Importar productos desde Excel o CSV" onClose={() => setImporting(false)}>
          <ImportProducts business={business} userId={session.user.id} onDone={load} />
        </Modal>
      )}
      {editing && (
        <Modal wide title={editing.id ? (editing.is_group ? 'Editar modelo' : 'Editar producto') : 'Nuevo producto'} onClose={() => setEditing(null)}>
          <ProductForm product={editing} business={business} userId={session.user.id} hasModule={hasModule}
            onDone={() => { setEditing(null); load(); }} />
        </Modal>
      )}

      {addingVariant && (
        <Modal title={`Nueva variante · ${addingVariant.name}`} onClose={() => setAddingVariant(null)}>
          <VariantForm group={addingVariant} products={products} onDone={() => { setAddingVariant(null); load(); }} />
        </Modal>
      )}

      {moving && (
        <Modal title={`${{ venta: 'Vender', compra: 'Reponer', ajuste: 'Ajustar' }[moving.type]} · ${moving.product.name}`} onClose={() => setMoving(null)}>
          <MovementForm products={sellable} initialType={moving.type} initialProductId={moving.product.id} lockType
            onDone={() => { setMoving(null); load(); }} />
        </Modal>
      )}
    </div>
  );
}

/** "M · Negro": talle, color y después el resto (jsonb no conserva el orden) */
const variantLabel = (p) => {
  const a = p.attributes || {};
  const v = [a.talle, a.color, ...Object.entries(a).filter(([k]) => !['talle', 'color'].includes(k)).map(([, x]) => x)].filter(Boolean);
  return v.join(' · ') || p.name;
};

const splitList = (s) => String(s || '').split(/[,;/]/).map((x) => x.trim()).filter(Boolean);

function ProductForm({ product, business, userId, hasModule, onDone }) {
  const isNew = !product.id;
  const isGroup = Boolean(product.is_group);
  const [f, setF] = useState(() => {
    const base = { ...EMPTY, ...product, attributes: { ...(product.attributes || {}) } };
    for (const k of ['weight_kg', 'length_cm', 'width_cm', 'height_cm', 'sku', 'category', 'brand', 'barcode', 'description', 'image_url']) {
      if (base[k] === null || base[k] === undefined) base[k] = '';
    }
    return base;
  });
  const [variants, setVariants] = useState({ on: false, talles: '', colores: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setBool = (k) => (e) => setF({ ...f, [k]: e.target.checked });
  const setAttr = (k) => (e) => setF({ ...f, attributes: { ...f.attributes, [k]: e.target.value } });

  const cost = toNumber(f.unit_cost);
  const price = toNumber(f.sale_price);
  const optNum = (v) => (v === '' || v === null ? null : toNumber(v));
  const optText = (v) => (String(v || '').trim() || null);
  const combos = variants.on ? (() => {
    const ts = splitList(variants.talles); const cs = splitList(variants.colores);
    const out = [];
    for (const t of ts.length ? ts : [null]) for (const c of cs.length ? cs : [null]) if (t || c) out.push({ talle: t, color: c });
    return out;
  })() : [];

  async function onPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true); setError('');
    try {
      const url = await uploadImage(business.id, file, 'prod');
      setF((cur) => ({ ...cur, image_url: url }));
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (variants.on && combos.length === 0) return setError('Escribí al menos un talle o un color.');
    setBusy(true); setError('');
    const attributes = Object.fromEntries(Object.entries(f.attributes || {}).filter(([, v]) => String(v || '').trim()));
    const row = {
      name: f.name.trim(), sku: optText(f.sku), category: optText(f.category), brand: optText(f.brand),
      barcode: optText(f.barcode), description: optText(f.description), image_url: optText(f.image_url),
      unit_cost: cost, sale_price: price, min_stock: toNumber(f.min_stock), unit: f.unit || 'u',
      weight_kg: optNum(f.weight_kg), length_cm: optNum(f.length_cm), width_cm: optNum(f.width_cm), height_cm: optNum(f.height_cm),
      attributes, track_lot: Boolean(f.track_lot), track_expiry: Boolean(f.track_expiry), track_serial: Boolean(f.track_serial),
    };
    const fail = (err) => {
      setBusy(false);
      return setError(err.code === '23505' ? 'Ya existe un producto con ese nombre.'
        : /column/.test(err.message) ? 'Falta actualizar la base: corré las migraciones en Supabase.' : err.message);
    };

    if (variants.on && isNew) {
      // Modelo + una variante por combinación (cada una con su stock)
      const { data: g, error: ge } = await supabase.from('products')
        .insert({ ...row, business_id: business.id, is_group: true, sku: null, barcode: null }).select().single();
      if (ge) return fail(ge);
      const kids = combos.map((c) => ({
        ...row, business_id: business.id, parent_id: g.id, barcode: null,
        sku: row.sku ? [row.sku, c.talle, c.color].filter(Boolean).join('-') : null,
        name: [row.name, c.talle, c.color].filter(Boolean).join(' · '),
        attributes: { ...attributes, ...(c.talle ? { talle: c.talle } : {}), ...(c.color ? { color: c.color } : {}) },
      }));
      const { error: ke } = await supabase.from('products').insert(kids);
      if (ke) return fail(ke);
      setBusy(false);
      return onDone();
    }

    let res;
    if (isNew) res = await supabase.from('products').insert({ ...row, business_id: business.id }).select().single();
    else res = await supabase.from('products').update(row).eq('id', product.id).select().single();
    if (res.error) return fail(res.error);

    const initial = toNumber(f.initial_stock);
    if (isNew && initial > 0) {
      const { error: err } = await supabase.from('movements').insert({
        business_id: business.id, product_id: res.data.id, type: 'compra', quantity: initial,
        unit_price: cost, note: 'Stock inicial', source: 'web', created_by: userId,
      });
      if (err) return fail(err);
    }
    setBusy(false);
    onDone();
  }

  const industrial = hasModule('lotes') || hasModule('series');
  return (
    <form className="form" onSubmit={submit}>
      <div className="photo-field">
        {f.image_url ? <img src={f.image_url} alt="" /> : <div className="photo-empty">📷</div>}
        <div className="photo-actions">
          <label className="btn ghost small">
            {uploading ? 'Subiendo…' : f.image_url ? 'Cambiar foto' : 'Subir foto'}
            <input type="file" accept="image/*" hidden onChange={onPhoto} disabled={uploading} />
          </label>
          {f.image_url && <button type="button" className="btn ghost small" onClick={() => setF({ ...f, image_url: '' })}>Quitar</button>}
        </div>
      </div>

      <label>Nombre<input value={f.name} onChange={set('name')} required autoFocus={isNew} /></label>
      <div className="row">
        <label>Categoría<input value={f.category} onChange={set('category')} /></label>
        <label>Marca<input value={f.brand} onChange={set('brand')} /></label>
      </div>

      {isNew && hasModule('variantes') && (
        <fieldset className="fieldset">
          <legend>
            <label className="check"><input type="checkbox" checked={variants.on} onChange={(e) => setVariants({ ...variants, on: e.target.checked })} /> Tiene talles o colores</label>
          </legend>
          {variants.on && <>
            <div className="row">
              <label>Talles (separados por coma)<input value={variants.talles} onChange={(e) => setVariants({ ...variants, talles: e.target.value })} placeholder="S, M, L, XL" /></label>
              <label>Colores (separados por coma)<input value={variants.colores} onChange={(e) => setVariants({ ...variants, colores: e.target.value })} placeholder="Negro, Blanco" /></label>
            </div>
            <p className="muted small">Se crean {combos.length} variantes, cada una con su stock. Cargá el stock después con “Reponer”.</p>
          </>}
        </fieldset>
      )}

      {!isGroup && !variants.on && (
        <div className="row">
          <label>SKU / código<input value={f.sku} onChange={set('sku')} /></label>
          <label>Código de barras<input value={f.barcode} onChange={set('barcode')} inputMode="numeric" /></label>
        </div>
      )}
      {!isGroup && <>
        <div className="row">
          <label>Costo unitario<input type="number" step="any" min="0" value={f.unit_cost} onChange={set('unit_cost')} required /></label>
          <label>Precio de venta<input type="number" step="any" min="0" value={f.sale_price} onChange={set('sale_price')} required /></label>
        </div>
        <div className="row">
          <label>Stock mínimo (alerta)<input type="number" step="any" min="0" value={f.min_stock} onChange={set('min_stock')} /></label>
          {isNew && !variants.on
            ? <label>Stock inicial<input type="number" step="any" min="0" value={f.initial_stock} onChange={set('initial_stock')} /></label>
            : !isNew && <label>Stock actual<input value={num(product.stock)} disabled title="Se modifica con compras, ventas o ajustes" /></label>}
          <label>Unidad
            <select value={f.unit} onChange={set('unit')}>{UNITS.map((u) => <option key={u} value={u}>{u === 'u' ? 'unidades' : u}</option>)}</select>
          </label>
        </div>
      </>}

      {industrial && !isGroup && (
        <fieldset className="fieldset">
          <legend>Seguimiento</legend>
          <div className="row-inline">
            {hasModule('lotes') && <label className="check"><input type="checkbox" checked={f.track_lot} onChange={setBool('track_lot')} /> Pide lote</label>}
            {hasModule('lotes') && <label className="check"><input type="checkbox" checked={f.track_expiry} onChange={setBool('track_expiry')} /> Pide vencimiento</label>}
            {hasModule('series') && <label className="check"><input type="checkbox" checked={f.track_serial} onChange={setBool('track_serial')} /> Número de serie por unidad</label>}
          </div>
        </fieldset>
      )}

      <fieldset className="fieldset">
        <legend>Medidas y peso (para envíos y tiendas online)</legend>
        <div className="row four">
          <label>Peso (kg)<input type="number" step="any" min="0" value={f.weight_kg} onChange={set('weight_kg')} /></label>
          <label>Largo (cm)<input type="number" step="any" min="0" value={f.length_cm} onChange={set('length_cm')} /></label>
          <label>Ancho (cm)<input type="number" step="any" min="0" value={f.width_cm} onChange={set('width_cm')} /></label>
          <label>Alto (cm)<input type="number" step="any" min="0" value={f.height_cm} onChange={set('height_cm')} /></label>
        </div>
        {!variants.on && (
          <div className="row">
            {ATTRS.map(([k, label]) => (
              <label key={k}>{label}<input value={f.attributes?.[k] || ''} onChange={setAttr(k)} /></label>
            ))}
          </div>
        )}
      </fieldset>

      <label>Descripción
        <textarea rows={3} value={f.description} onChange={set('description')} placeholder="Texto para publicar en tu tienda online" />
      </label>

      {!isGroup && (
        <div className="summary">
          <span>Margen: <b>{margin(price, cost).toFixed(1)}%</b></span>
          <span>Ganancia por unidad: <b>{money(price - cost, business.currency)}</b></span>
          {isNew && toNumber(f.initial_stock) > 0 && <span>Inversión inicial: <b>{money(toNumber(f.initial_stock) * cost, business.currency)}</b></span>}
        </div>
      )}
      {error && <div className="alert">{error}</div>}
      <button className="btn primary" disabled={busy || uploading}>{busy ? 'Guardando…' : variants.on ? `Crear ${combos.length} variantes` : 'Guardar'}</button>
    </form>
  );
}

function VariantForm({ group, products, onDone }) {
  const sample = products.find((p) => p.parent_id === group.id) || group;
  const [talle, setTalle] = useState('');
  const [color, setColor] = useState('');
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    if (!talle.trim() && !color.trim()) return setError('Escribí el talle o el color.');
    const attrs = { ...(group.attributes || {}), ...(talle.trim() ? { talle: talle.trim() } : {}), ...(color.trim() ? { color: color.trim() } : {}) };
    const { error: err } = await supabase.from('products').insert({
      business_id: group.business_id, parent_id: group.id, name: [group.name, talle.trim(), color.trim()].filter(Boolean).join(' · '),
      category: group.category, brand: group.brand, description: group.description, image_url: group.image_url,
      unit_cost: sample.unit_cost, sale_price: sample.sale_price, min_stock: sample.min_stock, unit: sample.unit || 'u', attributes: attrs,
    });
    if (err) return setError(err.code === '23505' ? 'Esa variante ya existe.' : err.message);
    onDone();
  }
  return (
    <form className="form" onSubmit={submit}>
      <div className="row">
        <label>Talle<input value={talle} onChange={(e) => setTalle(e.target.value)} autoFocus /></label>
        <label>Color<input value={color} onChange={(e) => setColor(e.target.value)} /></label>
      </div>
      <p className="muted small">Copia el costo y el precio de las otras variantes; después los podés editar.</p>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary">Agregar</button>
    </form>
  );
}
