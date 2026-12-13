import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { LOC_KINDS, PICK_STRATEGIES, STOCK_STATES, dateOnly, locLabel, natCompare, num, toNumber, unitLabel } from '../lib/format.js';
import Modal from '../components/Modal.jsx';
import Scanner from '../components/Scanner.jsx';
import Barcode from '../components/Barcode.jsx';
import { onDataChanged, rpc } from '../lib/api.js';

/** Depósito, en tres pantallas que en un WMS viven en lugares distintos del menú:
 *  - 'posiciones' (Maestros): alta de a una o en serie y rótulos con código de barras.
 *  - 'mover' (Inventario): escanear una posición para ver, guardar o mover mercadería.
 *  - 'reglas' (Configuración): reglas de picking y de ubicación en la recepción. */
const VIEWS = {
  posiciones: ['Posiciones', 'El mapa del depósito: creá posiciones (de a una o en serie) e imprimí sus rótulos.'],
  mover: ['Guardar y mover', 'Escaneá una posición para ver qué hay, guardar mercadería o moverla a otra.'],
  reglas: ['Reglas del depósito', 'Cómo se elige de dónde sacar en el picking y dónde guardar lo que se recibe.'],
};

export default function Positions({ view = 'posiciones' }) {
  const { business } = useBusiness();
  const tab = VIEWS[view] ? view : 'posiciones';
  const [locations, setLocations] = useState([]);
  const [usage, setUsage] = useState({});

  const load = useCallback(async () => {
    const [{ data: l }, { data: s }] = await Promise.all([
      supabase.from('locations').select('*').eq('business_id', business.id),
      supabase.from('stock_items').select('location_id, product_id, quantity').eq('business_id', business.id).gt('quantity', 0),
    ]);
    setLocations((l || []).sort((a, b) => (a.pick_seq ?? 1e9) - (b.pick_seq ?? 1e9) || natCompare(a.zone, b.zone) || natCompare(a.code, b.code)));
    const u = {};
    (s || []).forEach((i) => {
      const x = (u[i.location_id] ||= { products: new Set(), qty: 0 });
      x.products.add(i.product_id); x.qty += Number(i.quantity);
    });
    setUsage(u);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const [title, hint] = VIEWS[tab];
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          <p className="muted">{hint}</p>
        </div>
      </header>
      {tab === 'posiciones' && <PositionsList business={business} locations={locations} usage={usage} reload={load} />}
      {tab === 'mover' && <ScanPanel business={business} locations={locations} reload={load} />}
      {tab === 'reglas' && <Rules business={business} locations={locations} />}
    </div>
  );
}

// ---------------------------------------------------------------------
// Lista, alta, generador y rótulos
// ---------------------------------------------------------------------
function PositionsList({ business, locations, usage, reload }) {
  const [q, setQ] = useState('');
  const [zone, setZone] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [edit, setEdit] = useState(null);
  const [gen, setGen] = useState(false);
  const [labels, setLabels] = useState(null);
  const zones = useMemo(() => [...new Set(locations.map((l) => l.zone).filter(Boolean))].sort(natCompare), [locations]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return locations.filter((l) => (!zone || l.zone === zone) && (!s || `${l.code} ${l.name} ${l.zone}`.toLowerCase().includes(s)));
  }, [locations, q, zone]);
  const toggle = (id) => setSelected((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((l) => selected.has(l.id));

  async function toggleActive(l) {
    const { error } = await supabase.from('locations').update({ active: !l.active }).eq('id', l.id);
    if (error) alert(error.message); else reload();
  }
  const toPrint = selected.size ? locations.filter((l) => selected.has(l.id)) : shown;

  return (
    <>
      <div className="toolbar">
        <input className="search" placeholder="Buscar código, nombre o zona…" value={q} onChange={(e) => setQ(e.target.value)} />
        {zones.length > 0 && (
          <select value={zone} onChange={(e) => setZone(e.target.value)} aria-label="Zona" style={{ width: 'auto' }}>
            <option value="">Todas las zonas</option>
            {zones.map((z) => <option key={z} value={z}>Zona {z}</option>)}
          </select>
        )}
        <div className="btn-group">
          <button className="btn primary" onClick={() => setEdit({})}>+ Nueva</button>
          <button className="btn blue" onClick={() => setGen(true)}>Generar varias</button>
          <button className="btn ghost" disabled={!toPrint.length} onClick={() => setLabels(toPrint)}>🖨️ Rótulos ({toPrint.length})</button>
        </div>
      </div>
      <div className="card no-pad">
        {shown.length === 0 ? <p className="empty muted">No hay posiciones. Creá una o generá varias de una vez (por ejemplo A-01-01 a A-05-04).</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr>
                <th><input type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(shown.map((l) => l.id)))} aria-label="Elegir todas" style={{ width: 'auto' }} /></th>
                <th>Código</th><th>Nombre</th><th>Zona</th><th>Tipo</th><th>Mercadería</th><th className="r">Orden</th><th className="r">Ocupación</th><th />
              </tr></thead>
              <tbody>
                {shown.map((l) => {
                  const u = usage[l.id];
                  return (
                    <tr key={l.id} className={l.active ? '' : 'muted'}>
                      <td><input type="checkbox" checked={selected.has(l.id)} onChange={() => toggle(l.id)} aria-label={`Elegir ${l.code}`} style={{ width: 'auto' }} /></td>
                      <td className="strong">{l.code}{l.is_default && <span className="muted small"> · por defecto</span>}</td>
                      <td>{l.name || '—'}</td>
                      <td>{l.zone || '—'}</td>
                      <td>{LOC_KINDS[l.kind] || l.kind}</td>
                      <td><span className={`badge ${STOCK_STATES[l.stock_state]?.cls}`}>{STOCK_STATES[l.stock_state]?.label}</span></td>
                      <td className="r">{l.pick_seq ?? '—'}</td>
                      <td className="r">{u ? `${u.products.size} prod. · ${num(u.qty)}` : <span className="muted">vacía</span>}</td>
                      <td className="nowrap">
                        <button className="btn small ghost" onClick={() => setEdit(l)}>Editar</button>{' '}
                        <button className="btn small ghost" onClick={() => setLabels([l])} title="Imprimir rótulo">🖨️</button>{' '}
                        {!l.is_default && <button className="btn small ghost" onClick={() => toggleActive(l)}>{l.active ? 'Desactivar' : 'Activar'}</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {edit && (
        <Modal title={edit.id ? `Posición ${edit.code}` : 'Nueva posición'} onClose={() => setEdit(null)}>
          <PositionForm business={business} value={edit} zones={zones} onDone={() => { setEdit(null); reload(); }} />
        </Modal>
      )}
      {gen && (
        <Modal title="Generar posiciones" onClose={() => setGen(false)}>
          <Generator business={business} existing={locations} onDone={(created) => { setGen(false); reload(); if (created?.length) setLabels(created); }} />
        </Modal>
      )}
      {labels && <Labels list={labels} onClose={() => setLabels(null)} />}
    </>
  );
}

function PositionForm({ business, value, zones, onDone }) {
  const [f, setF] = useState({
    code: value.code || '', name: value.name || '', zone: value.zone || '', kind: value.kind || 'picking',
    stock_state: value.stock_state || 'disponible', pick_seq: value.pick_seq ?? '',
  });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function save(e) {
    e.preventDefault();
    setError('');
    const row = { ...f, code: f.code.trim().toUpperCase(), name: f.name.trim(), zone: f.zone.trim().toUpperCase(),
      pick_seq: f.pick_seq === '' ? null : Math.round(toNumber(f.pick_seq)) };
    const { error: err } = value.id
      ? await supabase.from('locations').update(row).eq('id', value.id)
      : await supabase.from('locations').insert({ ...row, business_id: business.id });
    if (err) return setError(err.code === '23505' ? 'Ese código ya existe.' : err.message);
    onDone();
  }
  return (
    <form className="form" onSubmit={save}>
      <div className="row">
        <label>Código (va en el código de barras)<input value={f.code} onChange={set('code')} placeholder="A-01-01" required autoFocus disabled={value.is_default} /></label>
        <label>Zona<input value={f.zone} onChange={set('zone')} list="zones" placeholder="A, FRÍO, PATIO…" /></label>
      </div>
      <datalist id="zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
      <label>Nombre<input value={f.name} onChange={set('name')} placeholder="Estante A, pasillo 1, nivel 1 (opcional)" /></label>
      <div className="row">
        <label>Tipo
          <select value={f.kind} onChange={set('kind')}>{Object.entries(LOC_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <label>Estado de la mercadería
          <select value={f.stock_state} onChange={set('stock_state')}>{Object.entries(STOCK_STATES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select>
        </label>
      </div>
      <label>Orden en el recorrido (opcional)<input type="number" value={f.pick_seq} onChange={set('pick_seq')} placeholder="Si lo dejás vacío se recorre por zona y código" /></label>
      <p className="muted small">El picking toma de posiciones de picking y reserva con mercadería disponible. Recepción y despacho son lugares de paso; cuarentena y dañado no se pickean salvo que una regla lo permita.</p>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary">Guardar</button>
    </form>
  );
}

const pad = (n, w) => String(n).padStart(w, '0');
function Generator({ business, existing, onDone }) {
  const [f, setF] = useState({ zone: 'A', aisleFrom: '1', aisleTo: '1', modFrom: '1', modTo: '5', levFrom: '', levTo: '', kind: 'picking', digits: '2' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const range = (a, b) => {
    const x = parseInt(a, 10); const y = parseInt(b || a, 10);
    if (Number.isNaN(x)) return [null];
    const out = []; for (let i = Math.min(x, y); i <= Math.max(x, y) && out.length < 500; i += 1) out.push(i);
    return out;
  };
  const codes = useMemo(() => {
    const w = parseInt(f.digits, 10) || 1;
    const zone = f.zone.trim().toUpperCase();
    const out = [];
    for (const a of range(f.aisleFrom, f.aisleTo)) for (const m of range(f.modFrom, f.modTo)) for (const n of range(f.levFrom, f.levTo)) {
      const parts = [zone, a !== null && pad(a, w), m !== null && pad(m, w), n !== null && String(n)].filter(Boolean);
      const name = [zone && `Zona ${zone}`, a !== null && `pasillo ${a}`, m !== null && `módulo ${m}`, n !== null && `nivel ${n}`].filter(Boolean).join(', ');
      out.push({ code: parts.join('-'), name });
      if (out.length >= 1000) return out;
    }
    return out;
  }, [f]);
  const taken = new Set(existing.map((l) => l.code.toLowerCase()));
  const fresh = codes.filter((c) => c.code && !taken.has(c.code.toLowerCase()));

  async function create() {
    setBusy(true); setError('');
    const rows = fresh.map((c) => ({ business_id: business.id, code: c.code, name: c.name, zone: f.zone.trim().toUpperCase(), kind: f.kind }));
    const { data, error: err } = await supabase.from('locations').insert(rows).select('*');
    setBusy(false);
    if (err) return setError(err.message);
    onDone(data || []);
  }
  return (
    <div className="form">
      <div className="row">
        <label>Zona<input value={f.zone} onChange={set('zone')} placeholder="A" /></label>
        <label>Tipo<select value={f.kind} onChange={set('kind')}>{Object.entries(LOC_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <div className="row">
        <label>Pasillo desde<input type="number" value={f.aisleFrom} onChange={set('aisleFrom')} /></label>
        <label>hasta<input type="number" value={f.aisleTo} onChange={set('aisleTo')} /></label>
      </div>
      <div className="row">
        <label>Módulo desde<input type="number" value={f.modFrom} onChange={set('modFrom')} /></label>
        <label>hasta<input type="number" value={f.modTo} onChange={set('modTo')} /></label>
      </div>
      <div className="row">
        <label>Nivel desde (opcional)<input type="number" value={f.levFrom} onChange={set('levFrom')} /></label>
        <label>hasta<input type="number" value={f.levTo} onChange={set('levTo')} /></label>
      </div>
      <p className="muted small">
        Se crean {fresh.length} posiciones{codes.length > fresh.length ? ` (${codes.length - fresh.length} ya existían)` : ''}
        {fresh.length > 0 && <>: {fresh.slice(0, 3).map((c) => c.code).join(', ')}{fresh.length > 3 ? ` … ${fresh[fresh.length - 1].code}` : ''}</>}
      </p>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary" disabled={busy || !fresh.length} onClick={create}>{busy ? 'Creando…' : `Crear ${fresh.length} e imprimir rótulos`}</button>
    </div>
  );
}

/** Rótulos con código de barras: vista previa y se imprimen en hoja A4 o en etiquetas */
function Labels({ list, onClose }) {
  const [size, setSize] = useState('small');
  const sorted = [...list].sort((a, b) => natCompare(a.code, b.code));
  const print = () => {
    document.body.classList.add('printing-labels');
    const done = () => { document.body.classList.remove('printing-labels'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  };
  const label = (l) => (
    <div key={l.id || l.code} className={`label${size === 'big' ? ' big' : ''}`}>
      <div className="l-code">{l.code}</div>
      <Barcode value={l.code} height={size === 'big' ? 80 : 44} width={size === 'big' ? 2.4 : 1.6} displayValue={false} />
      <div className="l-name">{[l.name, l.zone && `Zona ${l.zone}`].filter(Boolean).join(' · ')}</div>
    </div>
  );
  return (
    <Modal wide title={`Rótulos (${sorted.length})`} onClose={onClose}>
      <div className="form">
        <div className="toolbar">
          <div className="segmented">
            <button className={size === 'small' ? 'on' : ''} onClick={() => setSize('small')}>Chicos (3 por fila)</button>
            <button className={size === 'big' ? 'on' : ''} onClick={() => setSize('big')}>Grandes (2 por fila)</button>
          </div>
          <button className="btn primary" onClick={print}>🖨️ Imprimir</button>
        </div>
        <div className="labels-preview">{sorted.slice(0, 60).map(label)}</div>
        {sorted.length > 60 && <p className="muted small">Vista previa de 60; se imprimen las {sorted.length}.</p>}
      </div>
      {createPortal(<div className={`print-area ${size}`}>{sorted.map(label)}</div>, document.body)}
    </Modal>
  );
}

// ---------------------------------------------------------------------
// Escanear: ver una posición, guardar mercadería ahí o moverla
// ---------------------------------------------------------------------
function ScanPanel({ business, locations, reload }) {
  const { can } = useBusiness();
  const [res, setRes] = useState(null);
  const [flash, setFlash] = useState(null);
  const [mode, setMode] = useState(null); // { type: 'bajar' } | { type: 'mover', item }
  const [busy, setBusy] = useState(false);

  const look = useCallback(async (code) => {
    try {
      const r = await rpc('scan_code', { p_business: business.id, p_code: code });
      return r;
    } catch (e) { setFlash({ ok: false, text: e.message }); return null; }
  }, [business.id]);

  async function onScan(code) {
    setFlash(null);
    const r = await look(code);
    if (!r) return;
    if (r.type === 'unknown') { setFlash({ ok: false, text: `No encontré "${code}" (ni posición ni producto).` }); return; }
    // Si estoy guardando/moviendo, el escaneo completa el formulario
    if (mode && r.type === 'location' && mode.type === 'mover') { setMode({ ...mode, to: r.location }); return; }
    if (mode && r.type === 'product' && mode.type === 'bajar') { setMode({ ...mode, product: r }); return; }
    setMode(null);
    setRes(r);
  }
  const refresh = async () => { if (res?.type === 'location') setRes(await look(res.location.code)); reload(); };

  async function doTransfer({ product_id: productId, qty, from, to, lot }) {
    setBusy(true); setFlash(null);
    try {
      await rpc('transfer_stock', { p_business: business.id, p_product: productId, p_qty: toNumber(qty), p_to: to, p_from: from || null, p_lot: lot || null });
      setFlash({ ok: true, text: 'Listo, mercadería movida.' });
      setMode(null);
      await refresh();
    } catch (e) { setFlash({ ok: false, text: e.message }); } finally { setBusy(false); }
  }

  const loc = res?.type === 'location' ? res.location : null;
  return (
    <div className="card">
      <div className="form">
        <Scanner onScan={onScan} busy={busy} placeholder={mode?.type === 'bajar' ? 'Escaneá el producto a guardar…' : mode?.type === 'mover' ? 'Escaneá la posición de destino…' : 'Escaneá una posición o un producto'} />
        {flash && <div className={`flash ${flash.ok ? 'ok' : 'err'}`}>{flash.text}</div>}

        {loc && (
          <div className="stop current">
            <div className="stop-head">
              <div><div className="stop-code">{loc.code}</div><div className="muted small">{[loc.name, loc.zone && `zona ${loc.zone}`, LOC_KINDS[loc.kind]].filter(Boolean).join(' · ')}</div></div>
              <span className={`badge ${STOCK_STATES[loc.stock_state]?.cls}`}>{STOCK_STATES[loc.stock_state]?.label}</span>
            </div>
            {res.contents.length === 0 ? <p className="muted">Posición vacía.</p> : res.contents.map((c) => (
              <div key={c.stock_item_id} className="stop-item">
                <div><div className="strong">{c.product}</div>
                  <div className="muted small">{[c.lot && `lote ${c.lot}`, c.expires_on && `vence ${dateOnly(c.expires_on)}`, c.serial && `serie ${c.serial}`].filter(Boolean).join(' · ') || '—'}</div></div>
                <div className="row-inline"><span className="qty">{num(c.quantity)}{unitLabel(c.unit)}</span>
                  {can('deposito') && <button className="btn small ghost" onClick={() => setMode({ type: 'mover', item: c, qty: String(c.quantity) })}>Mover</button>}</div>
              </div>
            ))}
            {can('deposito') && !mode && <button className="btn blue" onClick={() => setMode({ type: 'bajar' })}>⬇️ Guardar mercadería acá</button>}
          </div>
        )}

        {res?.type === 'product' && !mode && (
          <div className="stop">
            <div className="stop-head"><div className="stop-code" style={{ fontSize: 17 }}>{res.product.name}</div></div>
            {res.where.length === 0 ? <p className="muted">No hay stock en ninguna posición.</p> : res.where.map((w, i) => (
              <div key={i} className="stop-item">
                <div><div className="strong">{locLabel(w)}</div>
                  <div className="muted small">{[w.lot && `lote ${w.lot}`, w.expires_on && `vence ${dateOnly(w.expires_on)}`, w.serial && `serie ${w.serial}`, w.stock_state !== 'disponible' && STOCK_STATES[w.stock_state]?.label].filter(Boolean).join(' · ') || '—'}</div></div>
                <span className="qty">{num(w.quantity)}{unitLabel(res.product.unit)}</span>
              </div>
            ))}
          </div>
        )}

        {mode?.type === 'bajar' && loc && (
          <PutHere loc={loc} mode={mode} setMode={setMode} locations={locations} busy={busy} onSubmit={doTransfer} business={business} />
        )}
        {mode?.type === 'mover' && loc && (
          <div className="card">
            <h3>Mover {mode.item.product}{mode.item.lot ? ` (lote ${mode.item.lot})` : ''} desde {loc.code}</h3>
            <div className="form">
              <div className="row">
                <label>Cantidad<input type="number" step="any" min="0" value={mode.qty} onChange={(e) => setMode({ ...mode, qty: e.target.value })} /></label>
                <label>Hacia (escaneala o elegila)
                  <select value={mode.to?.id || ''} onChange={(e) => setMode({ ...mode, to: locations.find((l) => l.id === e.target.value) })}>
                    <option value="">Elegí…</option>
                    {locations.filter((l) => l.active && l.id !== loc.id).map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}
                  </select>
                </label>
              </div>
              <div className="row-inline">
                <button className="btn primary" disabled={busy || !mode.to} onClick={() => doTransfer({ product_id: mode.item.product_id, qty: mode.qty, from: loc.id, to: mode.to.id, lot: mode.item.lot })}>Mover</button>
                <button className="btn ghost" onClick={() => setMode(null)}>Cancelar</button>
              </div>
            </div>
          </div>
        )}
        {!res && <p className="muted small">Con un lector de códigos USB o Bluetooth escaneá directo en el campo. En el celular tocá 📷 para usar la cámara.</p>}
      </div>
    </div>
  );
}

/** Guardar mercadería en la posición escaneada: desde dónde la saco (muelle de recepción primero) */
function PutHere({ loc, mode, setMode, locations, busy, onSubmit, business }) {
  const [products, setProducts] = useState([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    supabase.from('catalog').select('id, name, sku, barcode').eq('business_id', business.id).eq('active', true).eq('is_group', false).order('name')
      .then(({ data }) => setProducts(data || []));
  }, [business.id]);
  const product = mode.product?.product;
  const sources = (mode.product?.where || []).filter((w) => w.location_id !== loc.id)
    .sort((a, b) => (b.kind === 'recepcion') - (a.kind === 'recepcion') || Number(b.quantity) - Number(a.quantity));
  const src = sources.find((s) => `${s.location_id}|${s.lot || ''}` === mode.src) || sources[0];
  const results = q.trim() ? products.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6) : [];
  const choose = async (p) => {
    const r = await rpc('scan_code', { p_business: business.id, p_code: p.barcode || p.sku || '' }).catch(() => null);
    if (r?.type === 'product' && r.product.id === p.id) setMode({ ...mode, product: r });
    else {
      const { data } = await supabase.from('stock_items').select('location_id, lot, serial, expires_on, quantity').eq('product_id', p.id).gt('quantity', 0);
      const byId = Object.fromEntries(locations.map((l) => [l.id, l]));
      setMode({ ...mode, product: { type: 'product', product: { id: p.id, name: p.name }, where: (data || []).map((w) => ({ ...w, ...byId[w.location_id], location_id: w.location_id, lot: w.lot || null })) } });
    }
    setQ('');
  };
  return (
    <div className="card">
      <h3>⬇️ Guardar en {loc.code}</h3>
      <div className="form">
        {!product ? (
          <>
            <p className="muted">Escaneá el producto o buscalo:</p>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar producto…" />
            {results.map((p) => <button key={p.id} type="button" className="pick" style={{ width: '100%', background: 'none', border: 0, color: 'inherit' }} onClick={() => choose(p)}>{p.name}</button>)}
          </>
        ) : (
          <>
            <div className="strong">{product.name}</div>
            {sources.length === 0 ? <div className="alert">No hay stock de este producto en otra posición. Si recién llega, cargalo desde Recepción.</div> : (
              <div className="row">
                <label>Desde
                  <select value={src ? `${src.location_id}|${src.lot || ''}` : ''} onChange={(e) => setMode({ ...mode, src: e.target.value })}>
                    {sources.map((s) => <option key={`${s.location_id}|${s.lot || ''}`} value={`${s.location_id}|${s.lot || ''}`}>{s.code}{s.lot ? ` · lote ${s.lot}` : ''} (hay {num(s.quantity)})</option>)}
                  </select>
                </label>
                <label>Cantidad<input type="number" step="any" min="0" value={mode.qty ?? (src ? String(src.quantity) : '')} onChange={(e) => setMode({ ...mode, qty: e.target.value })} /></label>
              </div>
            )}
          </>
        )}
        <div className="row-inline">
          {product && src && <button className="btn primary" disabled={busy}
            onClick={() => onSubmit({ product_id: product.id, qty: mode.qty ?? src.quantity, from: src.location_id, to: loc.id, lot: src.lot })}>Guardar acá</button>}
          <button className="btn ghost" onClick={() => setMode(null)}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Reglas de picking y de ubicación (opcionales)
// ---------------------------------------------------------------------
function Rules({ business, locations }) {
  const [pick, setPick] = useState([]);
  const [put, setPut] = useState([]);
  const [products, setProducts] = useState([]);
  const [edit, setEdit] = useState(null); // { table, row }
  const load = useCallback(async () => {
    const [{ data: a }, { data: b }, { data: p }] = await Promise.all([
      supabase.from('picking_rules').select('*').eq('business_id', business.id).order('priority'),
      supabase.from('putaway_rules').select('*').eq('business_id', business.id).order('priority'),
      supabase.from('catalog').select('id, name, category').eq('business_id', business.id).eq('active', true).eq('is_group', false).order('name'),
    ]);
    setPick(a || []); setPut(b || []); setProducts(p || []);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  const pName = (id) => products.find((p) => p.id === id)?.name || 'producto';
  const scope = (r) => (r.product_id ? pName(r.product_id) : r.category ? `Categoría ${r.category}` : 'Todos los productos');
  const locById = Object.fromEntries(locations.map((l) => [l.id, l]));
  async function remove(table, id) {
    if (!confirm('¿Borrar la regla?')) return;
    await supabase.from(table).delete().eq('id', id); load();
  }
  async function toggle(table, r) { await supabase.from(table).update({ active: !r.active }).eq('id', r.id); load(); }

  return (
    <div className="grid-2" style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
      <div className="card">
        <div className="page-head"><h3>🧭 Reglas de picking</h3><button className="btn small primary" onClick={() => setEdit({ table: 'picking_rules', row: {} })}>+ Regla</button></div>
        <p className="muted small">Sin reglas: FEFO si el producto vence, si no FIFO; sólo mercadería disponible y sin vencer, de posiciones de picking o reserva.</p>
        {pick.map((r) => (
          <div key={r.id} className={`rule${r.active ? '' : ' muted'}`}>
            <div>
              <div className="strong">{r.name || scope(r)}</div>
              <div className="muted small">{scope(r)} · {PICK_STRATEGIES[r.strategy]?.split(' ·')[0]}
                {r.zones?.length ? ` · zonas ${r.zones.join(' → ')}` : ''}
                {r.kinds?.length ? ` · ${r.kinds.map((k) => LOC_KINDS[k]).join(' → ')}` : ''}
                {` · ${r.states.map((s) => STOCK_STATES[s]?.label).join(', ')}`}
                {r.min_days_to_expiry ? ` · vence en más de ${r.min_days_to_expiry} días` : ''}</div>
            </div>
            <div className="nowrap">
              <button className="btn small ghost" onClick={() => setEdit({ table: 'picking_rules', row: r })}>Editar</button>{' '}
              <button className="btn small ghost" onClick={() => toggle('picking_rules', r)}>{r.active ? 'Pausar' : 'Activar'}</button>{' '}
              <button className="icon-btn" onClick={() => remove('picking_rules', r.id)} title="Borrar">✕</button>
            </div>
          </div>
        ))}
      </div>
      <div className="card">
        <div className="page-head"><h3>📥 Reglas de ubicación (recepción)</h3><button className="btn small primary" onClick={() => setEdit({ table: 'putaway_rules', row: {} })}>+ Regla</button></div>
        <p className="muted small">Sin reglas: lo que llega va a donde ya está ese producto; si no hay, a General. Siempre podés elegir la posición a mano.</p>
        {put.map((r) => (
          <div key={r.id} className={`rule${r.active ? '' : ' muted'}`}>
            <div>
              <div className="strong">{r.name || scope(r)}</div>
              <div className="muted small">{scope(r)} · {PUT_MODES[r.mode]}{r.mode === 'fija' && r.location_id ? ` ${locLabel(locById[r.location_id], { zone: false })}` : ''}
                {r.zone ? ` · zona ${r.zone}` : ''}{r.kind ? ` · ${LOC_KINDS[r.kind]}` : ''}</div>
            </div>
            <div className="nowrap">
              <button className="btn small ghost" onClick={() => setEdit({ table: 'putaway_rules', row: r })}>Editar</button>{' '}
              <button className="btn small ghost" onClick={() => toggle('putaway_rules', r)}>{r.active ? 'Pausar' : 'Activar'}</button>{' '}
              <button className="icon-btn" onClick={() => remove('putaway_rules', r.id)} title="Borrar">✕</button>
            </div>
          </div>
        ))}
      </div>
      {edit && (
        <Modal title={edit.table === 'picking_rules' ? 'Regla de picking' : 'Regla de ubicación'} onClose={() => setEdit(null)}>
          <RuleForm business={business} table={edit.table} value={edit.row} products={products} locations={locations}
            onDone={() => { setEdit(null); load(); }} />
        </Modal>
      )}
    </div>
  );
}

const PUT_MODES = { consolidar: 'Donde ya está el producto', vacia: 'Primera posición vacía', fija: 'Siempre en' };

function RuleForm({ business, table, value, products, locations, onDone }) {
  const picking = table === 'picking_rules';
  const zones = useMemo(() => [...new Set(locations.map((l) => l.zone).filter(Boolean))].sort(natCompare), [locations]);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category).filter(Boolean))].sort(natCompare), [products]);
  const [f, setF] = useState({
    name: value.name || '', scope: value.product_id ? 'product' : value.category ? 'category' : 'all',
    product_id: value.product_id || '', category: value.category || '', priority: value.priority ?? 100,
    strategy: value.strategy || 'auto', zones: value.zones || [], kinds: value.kinds || [], states: value.states || ['disponible'],
    min_days_to_expiry: value.min_days_to_expiry ?? '',
    mode: value.mode || 'consolidar', zone: value.zone || '', kind: value.kind || '', location_id: value.location_id || '',
  });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggleIn = (k, v) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });

  async function save(e) {
    e.preventDefault();
    setError('');
    const base = {
      name: f.name.trim(), priority: Math.round(toNumber(f.priority)) || 100,
      product_id: f.scope === 'product' ? f.product_id || null : null,
      category: f.scope === 'category' ? f.category.trim() || null : null,
    };
    if (f.scope === 'product' && !base.product_id) return setError('Elegí el producto.');
    if (f.scope === 'category' && !base.category) return setError('Indicá la categoría.');
    const row = picking
      ? { ...base, strategy: f.strategy, zones: f.zones, kinds: f.kinds, states: f.states.length ? f.states : ['disponible'],
          min_days_to_expiry: f.min_days_to_expiry === '' ? null : Math.round(toNumber(f.min_days_to_expiry)) }
      : { ...base, mode: f.mode, zone: f.zone.trim() || null, kind: f.kind || null, location_id: f.mode === 'fija' ? f.location_id || null : null };
    if (!picking && f.mode === 'fija' && !row.location_id) return setError('Elegí la posición.');
    const { error: err } = value.id
      ? await supabase.from(table).update(row).eq('id', value.id)
      : await supabase.from(table).insert({ ...row, business_id: business.id });
    if (err) return setError(err.message);
    onDone();
  }
  return (
    <form className="form" onSubmit={save}>
      <label>Nombre (opcional)<input value={f.name} onChange={set('name')} placeholder={picking ? 'Lácteos: frío primero' : 'Bebidas al rack B'} /></label>
      <label>Se aplica a
        <select value={f.scope} onChange={set('scope')}>
          <option value="all">Todos los productos</option><option value="category">Una categoría</option><option value="product">Un producto</option>
        </select>
      </label>
      {f.scope === 'category' && <label>Categoría<input value={f.category} onChange={set('category')} list="rule-cats" /><datalist id="rule-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></label>}
      {f.scope === 'product' && <label>Producto<select value={f.product_id} onChange={set('product_id')}><option value="">Elegí…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}

      {picking ? (
        <>
          <label>Qué sacar primero<select value={f.strategy} onChange={set('strategy')}>{Object.entries(PICK_STRATEGIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          {zones.length > 0 && (
            <div><div className="muted small strong">Zonas a buscar primero (en el orden que las tocás)</div>
              <div className="chips">{zones.map((z) => <button type="button" key={z} className={`chip${f.zones.includes(z) ? ' on' : ''}`} onClick={() => toggleIn('zones', z)}>
                {f.zones.includes(z) ? `${f.zones.indexOf(z) + 1}. ` : ''}{z}</button>)}</div></div>
          )}
          <div><div className="muted small strong">Tipo de posición (vacío = picking y reserva)</div>
            <div className="chips">{Object.entries(LOC_KINDS).map(([k, l]) => <button type="button" key={k} className={`chip${f.kinds.includes(k) ? ' on' : ''}`} onClick={() => toggleIn('kinds', k)}>
              {f.kinds.includes(k) ? `${f.kinds.indexOf(k) + 1}. ` : ''}{l}</button>)}</div></div>
          <div><div className="muted small strong">Estado de la mercadería que se puede tomar</div>
            <div className="chips">{Object.entries(STOCK_STATES).map(([k, s]) => <button type="button" key={k} className={`chip${f.states.includes(k) ? ' on' : ''}`} onClick={() => toggleIn('states', k)}>{s.label}</button>)}</div></div>
          <label>No tomar lo que vence en menos de (días, opcional)<input type="number" min="0" value={f.min_days_to_expiry} onChange={set('min_days_to_expiry')} placeholder="0 = sólo se descarta lo vencido" /></label>
        </>
      ) : (
        <>
          <label>Dónde guardar<select value={f.mode} onChange={set('mode')}>{Object.entries(PUT_MODES).map(([k, l]) => <option key={k} value={k}>{l}{k === 'fija' ? '…' : ''}</option>)}</select></label>
          {f.mode === 'fija' ? (
            <label>Posición<select value={f.location_id} onChange={set('location_id')}><option value="">Elegí…</option>{locations.filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}</select></label>
          ) : (
            <div className="row">
              <label>Zona (opcional)<select value={f.zone} onChange={set('zone')}><option value="">Cualquiera</option>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</select></label>
              <label>Tipo (opcional)<select value={f.kind} onChange={set('kind')}><option value="">Picking o reserva</option>{Object.entries(LOC_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            </div>
          )}
        </>
      )}
      <label>Prioridad (menor = se mira antes)<input type="number" value={f.priority} onChange={set('priority')} /></label>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary">Guardar regla</button>
    </form>
  );
}
