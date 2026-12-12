import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { DOC_STATUS, LOC_KINDS, dateOnly, dateTime, num, toNumber, unitLabel } from '../lib/format.js';
import Scanner from '../components/Scanner.jsx';
import { onDataChanged, rpc } from '../lib/api.js';

const STRAT = { fefo: 'FEFO', fifo: 'FIFO', lifo: 'LIFO' };

/** Picking: elegís un pedido y el sistema arma el recorrido por posiciones.
 *  Escaneás la posición, después el producto, y queda tomado. */
export default function Picking() {
  const { business, can, session } = useBusiness();
  const [orders, setOrders] = useState([]);
  const [names, setNames] = useState({});
  const [msg, setMsg] = useState(null);
  const boss = can('configurar_deposito');
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get('pedido'));

  const load = useCallback(async () => {
    const [{ data }, { data: m }] = await Promise.all([
      supabase.from('documents').select('id, number, status, party, note, created_at, picker_id, document_lines(quantity, picked)')
        .eq('business_id', business.id).eq('type', 'pedido').in('status', ['abierto', 'preparando'])
        .order('created_at', { ascending: true }).limit(200),
      supabase.from('business_members').select('user_id, name, email').eq('business_id', business.id),
    ]);
    setOrders(data || []);
    setNames(Object.fromEntries((m || []).map((x) => [x.user_id, x.name || x.email || 'otra persona'])));
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  async function next() {
    setMsg(null);
    try {
      const r = await rpc('take_next_order', { p_business: business.id });
      if (!r) { setMsg('No hay pedidos libres para preparar.'); return; }
      setOpen(r.document_id);
    } catch (e) { setMsg(e.message); }
  }
  async function release(e, id) {
    e.stopPropagation();
    try { await rpc('release_order', { p_document: id }); load(); } catch (err) { setMsg(err.message); }
  }

  if (open) return <Route id={open} business={business} onBack={() => { setOpen(null); window.history.replaceState(null, '', '/picking'); load(); }} />;

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Picking</h1><p className="muted">Tomá el siguiente pedido o elegí uno: te armo el recorrido por posiciones. El pedido queda a tu nombre para que nadie más lo toque.</p></div>
        {can('deposito') && <button className="btn primary" onClick={next}>▶ Tomar siguiente pedido</button>}
      </header>
      {msg && <div className="notice">{msg}</div>}
      <div className="card no-pad">
        {orders.length === 0 ? <p className="empty muted">No hay pedidos para preparar. Se cargan desde Pedidos.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>#</th><th>Cliente</th><th>Cargado</th><th>Avance</th><th>Prepara</th><th /></tr></thead>
              <tbody>
                {orders.map((o) => {
                  const q = o.document_lines.reduce((t, l) => t + Number(l.quantity), 0);
                  const p = o.document_lines.reduce((t, l) => t + Number(l.picked), 0);
                  const mine = o.picker_id === session.user.id;
                  const other = o.picker_id && !mine;
                  const locked = other && !boss;
                  return (
                    <tr key={o.id} className={locked ? '' : 'clickable'} onClick={() => !locked && setOpen(o.id)}>
                      <td className="strong">{o.number}</td>
                      <td>{o.party || '—'}{o.note && <div className="muted small">{o.note}</div>}</td>
                      <td className="nowrap">{dateTime(o.created_at)}</td>
                      <td style={{ minWidth: 120 }}><div className="progress"><div style={{ width: `${q ? (p / q) * 100 : 0}%` }} /></div><span className="muted small">{num(p)} de {num(q)}</span></td>
                      <td>{o.picker_id ? <span className={`badge ${mine ? 'green' : 'yellow'}`}>{mine ? 'Vos' : names[o.picker_id] || 'Otra persona'}</span>
                        : <span className={`badge ${DOC_STATUS[o.status]?.cls}`}>{DOC_STATUS[o.status]?.label}</span>}</td>
                      <td className="nowrap">
                        {!locked && <button className="btn small blue">{mine || o.status === 'preparando' ? 'Seguir' : 'Preparar'}</button>}
                        {o.picker_id && (mine || boss) && <button className="btn small ghost" onClick={(e) => release(e, o.id)}>Soltar</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Route({ id, business, onBack }) {
  const { can } = useBusiness();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState(null);
  const [here, setHere] = useState(null);       // posición escaneada { id, code, name, zone }
  const [busy, setBusy] = useState(false);
  const [qtyEdit, setQtyEdit] = useState({});   // cantidades a mano por ítem

  const load = useCallback(async () => {
    try { setData(await rpc('picking_route', { p_document: id })); } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const stops = data?.stops || [];
  const current = useMemo(() => (here ? stops.find((s) => s.location_id === here.id) : stops[0]) || null, [here, stops]);
  const totals = useMemo(() => {
    const ls = data?.lines || [];
    return { q: ls.reduce((t, l) => t + Number(l.quantity), 0), p: ls.reduce((t, l) => t + Number(l.picked), 0),
             missing: ls.reduce((t, l) => t + Number(l.missing), 0) };
  }, [data]);
  const complete = totals.q > 0 && totals.p >= totals.q;
  const isOpen = data && ['abierto', 'preparando'].includes(data.status);

  async function take(line, locationId, qty, lot, serial, label) {
    setBusy(true); setFlash(null);
    try {
      await rpc('confirm_pick', { p_line: line, p_location: locationId, p_qty: toNumber(qty), p_lot: lot || null, p_serial: serial || null });
      if (navigator.vibrate) navigator.vibrate(40);
      setFlash({ ok: true, text: `✓ ${label}` });
      await load();
    } catch (e) { setFlash({ ok: false, text: e.message }); } finally { setBusy(false); }
  }

  async function onScan(code) {
    setFlash(null);
    const c = code.trim().toLowerCase();
    // ¿Es una parada del recorrido?
    const stop = stops.find((s) => s.code.toLowerCase() === c);
    if (stop) { setHere({ id: stop.location_id, code: stop.code, name: stop.name, zone: stop.zone }); setFlash({ ok: true, text: `Estás en ${stop.code}: tomá lo que se ve abajo.` }); return; }
    let r;
    try { r = await rpc('scan_code', { p_business: business.id, p_code: code }); } catch (e) { setFlash({ ok: false, text: e.message }); return; }
    if (r?.type === 'location') {
      setHere(r.location);
      setFlash({ ok: false, text: `${r.location.code} no está en el recorrido. Si igual tomás de acá, escaneá el producto.` });
      return;
    }
    if (r?.type !== 'product') { setFlash({ ok: false, text: `No encontré "${code}".` }); return; }
    const pid = r.product.id;
    // Producto: se toma lo indicado en la posición actual (o en la primera parada que lo tenga)
    const atStop = current?.items.find((i) => i.product_id === pid) ? current : (!here && stops.find((s) => s.items.some((i) => i.product_id === pid)));
    const item = atStop?.items.find((i) => i.product_id === pid);
    if (item) {
      await take(item.line_id, atStop.location_id, qtyEdit[key(atStop, item)] || item.quantity, item.lot, item.serial,
        `Tomaste ${num(qtyEdit[key(atStop, item)] || item.quantity)} × ${item.product} de ${atStop.code}`);
      return;
    }
    // Fuera del recorrido: desde la posición escaneada, lo que falta de esa línea
    const line = data.lines.find((l) => l.product_id === pid && Number(l.picked) < Number(l.quantity));
    if (!line) { setFlash({ ok: false, text: `${r.product.name} no está en el pedido o ya está completo.` }); return; }
    if (!here) { setFlash({ ok: false, text: 'Escaneá primero la posición de donde lo sacás.' }); return; }
    await take(line.line_id, here.id, Number(line.quantity) - Number(line.picked), null, null,
      `Tomaste ${num(Number(line.quantity) - Number(line.picked))} × ${line.product} de ${here.code}`);
  }

  async function reset(line) {
    try { await rpc('set_line_picked', { p_line: line.line_id, p_qty: 0 }); await load(); } catch (e) { setFlash({ ok: false, text: e.message }); }
  }
  async function dispatch() {
    if (!confirm(complete ? '¿Despachar? Se registra la venta y se descuenta el stock de donde lo tomaste.'
      : `Falta preparar ${num(totals.q - totals.p)}. ¿Despachar sólo lo preparado?`)) return;
    setBusy(true);
    try { await rpc('dispatch_order', { p_document: id }); onBack(); } catch (e) { setFlash({ ok: false, text: e.message }); setBusy(false); }
  }

  if (!data) return <div className="page"><p className="muted">{error || 'Armando el recorrido…'}</p></div>;
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <button className="link" onClick={onBack}>← Pedidos para preparar</button>
          <h1>Pedido #{data.number} <span className={`badge ${DOC_STATUS[data.status]?.cls}`}>{DOC_STATUS[data.status]?.label}</span></h1>
          <p className="muted">{data.party || 'Sin cliente'}{data.note ? ` · ${data.note}` : ''}</p>
        </div>
        {isOpen && (can('deposito') || can('vender')) && totals.p > 0 && (
          <button className="btn primary" disabled={busy} onClick={dispatch}>{complete ? '✅ Despachar' : 'Despachar lo preparado'}</button>
        )}
      </header>

      <div className="card">
        <div className="form">
          <div className="progress"><div style={{ width: `${totals.q ? (totals.p / totals.q) * 100 : 0}%` }} /></div>
          <div className="muted small">{num(totals.p)} de {num(totals.q)} tomados · {stops.length} {stops.length === 1 ? 'parada' : 'paradas'} por recorrer
            {totals.missing > 0 && <span className="neg"> · faltan {num(totals.missing)} sin stock disponible</span>}</div>
          {isOpen && !complete && <Scanner onScan={onScan} busy={busy} placeholder={here ? `En ${here.code}: escaneá el producto (u otra posición)` : 'Escaneá la posición'} />}
          {flash && <div className={`flash ${flash.ok ? 'ok' : 'err'}`}>{flash.text}</div>}
          {complete && isOpen && <div className="flash ok">Todo tomado. Ya podés despachar.</div>}
        </div>
      </div>

      {stops.map((s, i) => {
        const on = current?.location_id === s.location_id;
        return (
          <div key={s.location_id} className={`stop${on ? ' current' : ''}`} onClick={() => setHere({ id: s.location_id, code: s.code, name: s.name, zone: s.zone })}>
            <div className="stop-head">
              <div className="row-inline">
                <span className="stop-seq">{i + 1}</span>
                <div><div className="stop-code">{s.code}</div>
                  <div className="muted small">{[s.name, s.zone && `zona ${s.zone}`, LOC_KINDS[s.kind]].filter(Boolean).join(' · ')}</div></div>
              </div>
              {on && <span className="badge blue">Estás acá</span>}
            </div>
            {s.items.map((it) => {
              const k = key(s, it);
              return (
                <div key={k} className="stop-item" onClick={(e) => e.stopPropagation()}>
                  <div>
                    <div className="strong">{it.product}</div>
                    <div className="muted small">{[it.lot && `lote ${it.lot}`, it.expires_on && `vence ${dateOnly(it.expires_on)}`, it.serial && `serie ${it.serial}`,
                      STRAT[it.strategy], it.barcode && `cód. ${it.barcode}`].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="row-inline">
                    <span className="qty">{num(it.quantity)}{unitLabel(it.unit)}</span>
                    {isOpen && <>
                      <input type="number" step="any" min="0" max={it.quantity} style={{ width: 70 }} placeholder={num(it.quantity)}
                        value={qtyEdit[k] ?? ''} onChange={(e) => setQtyEdit({ ...qtyEdit, [k]: e.target.value })} aria-label="Cantidad tomada" />
                      <button className="btn small green" disabled={busy}
                        onClick={() => take(it.line_id, s.location_id, qtyEdit[k] || it.quantity, it.lot, it.serial, `Tomaste ${num(qtyEdit[k] || it.quantity)} × ${it.product} de ${s.code}`)}>Tomé</button>
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}

      <div className="card">
        <h3>Detalle del pedido</h3>
        {data.lines.map((l) => {
          const done = Number(l.picked) >= Number(l.quantity);
          return (
            <div key={l.line_id} className={`tick${done ? ' done' : ''}`}>
              <span style={{ width: 22 }}>{done ? '✅' : '⬜'}</span>
              <div style={{ flex: 1 }}>
                <div className="strong">{num(l.picked)} / {num(l.quantity)}{unitLabel(l.unit)} × {l.product}</div>
                <div className="muted small">
                  {l.taken.map((t) => `${num(t.quantity)} de ${t.location}${t.lot ? ` (lote ${t.lot})` : ''}${t.serial ? ` (serie ${t.serial})` : ''}`).join(' + ') || 'nada tomado'}
                  {Number(l.missing) > 0 && <span className="neg"> · faltan {num(l.missing)}: no hay stock disponible según la regla ({STRAT[l.strategy]})</span>}
                </div>
              </div>
              {isOpen && Number(l.picked) > 0 && <button className="btn small ghost" onClick={() => reset(l)}>Deshacer</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const key = (s, it) => `${s.location_id}|${it.line_id}|${it.lot || ''}|${it.serial || ''}`;
