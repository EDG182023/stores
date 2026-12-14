import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { dateOnly, locLabel, money, num, toNumber, unitLabel } from '../lib/format.js';
import Scanner from '../components/Scanner.jsx';
import { onDataChanged, rpc } from '../lib/api.js';
import { useSearchParams } from 'react-router-dom';

/** Reposición (compras) y, en el nivel industrial, recepción con ubicación, lote, vencimiento y serie */
export default function Replenish() {
  const { business, can, hasModule, isOperario } = useBusiness();
  const cur = business.currency;
  const costs = can('ver_costos');
  const reception = hasModule('recepciones');
  const useLoc = hasModule('ubicaciones');
  const useLot = hasModule('lotes');
  const useSerial = hasModule('series');
  const [suggested, setSuggested] = useState([]);
  const [products, setProducts] = useState([]);
  const [locations, setLocations] = useState([]);
  const [lines, setLines] = useState([]);    // [{ key, product, quantity, cost, location_id, lot, expires_on, serial }]
  const [party, setParty] = useState('');
  const [remito, setRemito] = useState('');
  const [auto, setAuto] = useState([]);       // ubicación automática sugerida por línea
  const [placed, setPlaced] = useState(null); // dónde quedó cada cosa al registrar
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [sug, { data: p }, { data: l }] = await Promise.all([
      rpc('replenishment_list', { p_business: business.id }).catch(() => []),
      supabase.from('catalog').select('id, name, sku, barcode, stock, unit, is_group, track_lot, track_expiry, track_serial')
        .eq('business_id', business.id).eq('active', true).eq('is_group', false).order('name'),
      useLoc ? supabase.from('locations').select('id, code, name, zone, kind, is_default').eq('business_id', business.id).eq('active', true).order('code') : { data: [] },
    ]);
    setSuggested(sug || []);
    setProducts(p || []);
    setLocations(l || []);
  }, [business.id, useLoc]);
  useEffect(() => { load(); }, [load]);

  // Desde Productos → "Recibir": arranca la recepción con ese producto cargado
  const [params, setParams] = useSearchParams();
  const pre = params.get('producto');
  useEffect(() => {
    if (!pre || !products.length) return;
    const p = products.find((x) => x.id === pre);
    if (p) add(p);
    setParams({}, { replace: true });
  }, [pre, products]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onDataChanged(load), [load]);

  const byId = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return products.filter((p) => p.name.toLowerCase().includes(s) || (p.sku || '').toLowerCase().includes(s) || p.barcode === s).slice(0, 8);
  }, [products, q]);

  const add = (product, quantity = 1, cost = '') => {
    setMsg(null); setPlaced(null);
    setLines((ls) => [...ls, { key: Math.random(), product, quantity: String(quantity), cost: cost === null ? '' : String(cost), location_id: '', lot: '', expires_on: '', serial: '' }]);
    setQ('');
  };
  const addAllSuggested = () => suggested.forEach((s) => byId[s.product_id] && add(byId[s.product_id], s.suggested, s.unit_cost ?? ''));
  const setLine = (i, k) => (e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));
  const total = lines.reduce((t, l) => t + toNumber(l.quantity) * toNumber(l.cost), 0);

  // Escáner: un producto agrega una línea (o suma 1 si es el mismo); una posición la asigna a la última línea
  async function onScan(code) {
    setMsg(null);
    const c = code.trim().toLowerCase();
    const loc = locations.find((l) => l.code.toLowerCase() === c);
    if (loc) {
      if (!lines.length) { setMsg({ ok: false, text: `Primero escaneá un producto; después la posición (${loc.code}).` }); return; }
      setLines((ls) => ls.map((l, j) => (j === ls.length - 1 ? { ...l, location_id: loc.id } : l)));
      return;
    }
    const p = products.find((x) => (x.barcode && x.barcode.toLowerCase() === c) || (x.sku && x.sku.toLowerCase() === c));
    if (!p) { setQ(code); setMsg({ ok: false, text: `No encontré el código "${code}". Buscalo por nombre o cargalo en Productos.` }); return; }
    const lastL = lines[lines.length - 1];
    if (lastL && lastL.product.id === p.id && !p.track_serial) {
      setLines((ls) => ls.map((l, j) => (j === ls.length - 1 ? { ...l, quantity: String(toNumber(l.quantity) + 1) } : l)));
    } else add(p);
  }

  // Ubicación automática: se muestra antes de confirmar
  useEffect(() => {
    if (!useLoc || !lines.length) { setAuto([]); return undefined; }
    const t = setTimeout(() => {
      rpc('suggest_putaway', { p_business: business.id, p_lines: lines.map((l) => ({ product_id: l.product.id, lot: l.lot || null })) })
        .then((r) => setAuto(r || [])).catch(() => setAuto([]));
    }, 400);
    return () => clearTimeout(t);
  }, [useLoc, lines, business.id]);

  const serials = (l) => String(l.serial || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

  async function submit() {
    setBusy(true); setMsg(null); setPlaced(null);
    try {
      const out = [];
      lines.forEach((l) => {
        const base = { product_id: l.product.id, unit_price: toNumber(l.cost), location_id: l.location_id || 'auto',
                       lot: l.lot || null, expires_on: l.expires_on || null };
        const sn = serials(l);
        if (useSerial && l.product.track_serial && sn.length > 0) sn.forEach((x) => out.push({ ...base, quantity: 1, serial: x }));
        else out.push({ ...base, quantity: toNumber(l.quantity), serial: sn[0] || null });
      });
      const d = await rpc('receive_goods', { p_business: business.id, p_lines: out, p_header: { party, note: remito ? `Remito ${remito}` : null } });
      setMsg({ ok: true, text: `${reception ? 'Recepción' : 'Compra'} #${d.number} registrada${costs ? ` · ${money(d.total, cur)}` : ''}. El stock ya se actualizó.` });
      if (useLoc) setPlaced(d.placed || []);
      setLines([]); setParty(''); setRemito('');
      load();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{reception ? 'Recepción de mercadería' : 'Compras'}</h1>
          <p className="muted">{reception ? 'Proveedor, productos, lote o serie, vencimiento y cantidad. La ubicación se asigna sola (o la elegís / escaneás).' : 'Armá la compra y se suma al stock.'}</p>
        </div>
      </header>

      {/* Qué comprar es cosa del dueño o del encargado; el operario sólo registra lo que llegó */}
      {!isOperario && suggested.length > 0 && (
        <div className="card no-pad">
          <div className="page-head" style={{ padding: '14px 16px 0' }}>
            <h3>⚠️ Para reponer ({suggested.length})</h3>
            <button className="btn ghost small" onClick={addAllSuggested}>Agregar todo lo sugerido</button>
          </div>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Producto</th><th className="r">Stock</th><th className="r">Mínimo</th><th className="r">Sugerido</th><th /></tr></thead>
              <tbody>
                {suggested.map((s) => (
                  <tr key={s.product_id}>
                    <td>{s.name}</td><td className="r neg">{num(s.stock)}{unitLabel(s.unit)}</td><td className="r">{num(s.min_stock)}</td>
                    <td className="r strong">{num(s.suggested)}</td>
                    <td><button className="btn small blue" onClick={() => byId[s.product_id] && add(byId[s.product_id], s.suggested, s.unit_cost ?? '')}>Agregar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card">
        <h3>{reception ? '📥 Lo que llegó' : '🛒 Compra'}</h3>
        <div className="form">
          {reception && (
            <div className="row">
              <label>Proveedor<input value={party} onChange={(e) => setParty(e.target.value)} placeholder="Opcional" /></label>
              <label>Remito / factura<input value={remito} onChange={(e) => setRemito(e.target.value)} placeholder="Opcional" /></label>
            </div>
          )}
          {reception && <Scanner onScan={onScan} autoFocus={false} placeholder={useLoc ? 'Escaneá el producto (y después la posición si querés elegirla)' : 'Escaneá el código del producto'} />}
          <input className="search" style={{ maxWidth: 'none' }} placeholder={reception ? 'O buscá el producto por nombre o código…' : 'Buscá o escaneá un producto para agregarlo…'} value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && results.length) { e.preventDefault(); add(results[0]); } }} />
          {results.length > 0 && (
            <div className="list">{results.map((p) => (
              <button type="button" key={p.id} className="pick" style={{ width: '100%', background: 'none', border: 0, color: 'inherit' }} onClick={() => add(p)}>
                <span>{p.name}</span><span className="muted small">stock {num(p.stock)}</span>
              </button>
            ))}</div>
          )}
        </div>

        {lines.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table lines-table">
              <thead>
                <tr><th>Producto</th><th>Cantidad</th>{costs && <th>Costo unit.</th>}
                  {useLoc && <th>Ubicación</th>}{useLot && <th>Lote</th>}{useLot && <th>Vence</th>}{useSerial && <th>Serie</th>}<th /></tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.key}>
                    <td>{l.product.name}</td>
                    <td><input type="number" step="any" min="0" value={l.quantity} onChange={setLine(i, 'quantity')} aria-label="Cantidad" /></td>
                    {costs && <td><input type="number" step="any" min="0" value={l.cost} onChange={setLine(i, 'cost')} placeholder="actual" aria-label="Costo" /></td>}
                    {useLoc && <td><select value={l.location_id} onChange={setLine(i, 'location_id')} aria-label="Ubicación" style={{ minWidth: 170 }}>
                      <option value="">Automática{auto[i] ? ` → ${auto[i].code}` : ''}</option>
                      {locations.map((x) => <option key={x.id} value={x.id}>{locLabel(x)}</option>)}
                    </select></td>}
                    {useLot && <td><input value={l.lot} onChange={setLine(i, 'lot')} placeholder={l.product.track_lot ? 'obligatorio' : ''} aria-label="Lote" /></td>}
                    {useLot && <td><input type="date" value={l.expires_on} onChange={setLine(i, 'expires_on')} aria-label="Vencimiento" style={{ width: 140 }} /></td>}
                    {useSerial && <td><input value={l.serial} onChange={(e) => setLines((ls) => ls.map((x, j) => {
                      if (j !== i) return x;
                      const n = e.target.value.split(/[\s,;]+/).filter(Boolean).length;
                      return { ...x, serial: e.target.value, quantity: x.product.track_serial && n > 0 ? String(n) : x.quantity };
                    }))} placeholder={l.product.track_serial ? 'una o varias: SN1, SN2…' : ''} aria-label="Serie" /></td>}
                    <td><button className="icon-btn" title="Quitar" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="form" style={{ marginTop: 12 }}>
          {!reception && <label>Proveedor (opcional)<input value={party} onChange={(e) => setParty(e.target.value)} /></label>}
          {costs && <div className="summary"><span>Total invertido</span><span className="strong">{money(total, cur)}</span></div>}
          {msg && <div className={msg.ok ? 'notice' : 'alert'}>{msg.text}</div>}
          {placed?.length > 0 && (
            <div className="card">
              <h3>📍 Dónde guardar lo recibido</h3>
              {placed.map((p, k) => (
                <div key={k} className="stop-item">
                  <div><div className="strong">{num(p.quantity)} × {p.product}</div>
                    <div className="muted small">{[p.lot && `lote ${p.lot}`, p.serial && `serie ${p.serial}`, p.expires_on && `vence ${dateOnly(p.expires_on)}`].filter(Boolean).join(' · ')}</div></div>
                  <span className="strong">{locLabel(p)}</span>
                </div>
              ))}
            </div>
          )}
          <button className="btn primary" disabled={busy || lines.length === 0} onClick={submit}>
            {busy ? 'Guardando…' : reception ? 'Registrar recepción' : 'Registrar compra'}
          </button>
        </div>
      </div>
    </div>
  );
}
