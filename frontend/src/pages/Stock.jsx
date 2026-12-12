import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { Link } from 'react-router-dom';
import { STOCK_STATES, dateOnly, locLabel, num, toNumber, unitLabel } from '../lib/format.js';
import Modal from '../components/Modal.jsx';
import { onDataChanged, rpc } from '../lib/api.js';

const daysTo = (d) => Math.round((new Date(`${d}T12:00:00`) - new Date()) / 86400000);

/** Existencias por ubicación, lote, vencimiento y serie + ubicaciones y transferencias */
export default function Stock() {
  const { business, can, hasModule } = useBusiness();
  const useLoc = hasModule('ubicaciones');
  const useLot = hasModule('lotes');
  const useSerial = hasModule('series');
  const [items, setItems] = useState([]);
  const [products, setProducts] = useState({});
  const [locations, setLocations] = useState([]);
  const [loc, setLoc] = useState('');
  const [q, setQ] = useState('');
  const [soon, setSoon] = useState(false);
  const [transfer, setTransfer] = useState(null);

  const load = useCallback(async () => {
    const [{ data: s }, { data: p }, { data: l }] = await Promise.all([
      supabase.from('stock_items').select('id, product_id, location_id, lot, serial, expires_on, quantity')
        .eq('business_id', business.id).gt('quantity', 0),
      supabase.from('catalog').select('id, name, unit, sku').eq('business_id', business.id),
      supabase.from('locations').select('*').eq('business_id', business.id).order('code'),
    ]);
    setItems(s || []);
    setProducts(Object.fromEntries((p || []).map((x) => [x.id, x])));
    setLocations(l || []);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const locById = useMemo(() => Object.fromEntries(locations.map((l) => [l.id, l])), [locations]);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((i) => (!loc || i.location_id === loc)
      && (!s || (products[i.product_id]?.name || '').toLowerCase().includes(s) || i.lot.toLowerCase().includes(s) || i.serial.toLowerCase().includes(s))
      && (!soon || (i.expires_on && daysTo(i.expires_on) <= 30)))
      .sort((a, b) => (a.expires_on && b.expires_on ? a.expires_on.localeCompare(b.expires_on) : a.expires_on ? -1 : b.expires_on ? 1 : 0)
        || (locById[a.location_id]?.code || '').localeCompare(locById[b.location_id]?.code || '', 'es', { numeric: true })
        || (products[a.product_id]?.name || '').localeCompare(products[b.product_id]?.name || ''));
  }, [items, loc, q, soon, products, locById]);


  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Existencias</h1>
          <p className="muted">Dónde está cada cosa{useLot ? ', de qué lote y cuándo vence' : ''}.</p>
        </div>
        <div className="btn-group">
          {useLoc && can('deposito') && <button className="btn blue" onClick={() => setTransfer({})}>↔️ Transferir</button>}
          {useLoc && (can('configurar_deposito') || can('tarea_mover')) && <Link className="btn ghost" to="/posiciones">🏷️ Posiciones</Link>}
        </div>
      </header>

      <div className="toolbar">
        <input className="search" placeholder={`Buscar producto${useLot ? ', lote' : ''}${useSerial ? ' o serie' : ''}…`} value={q} onChange={(e) => setQ(e.target.value)} />
        {useLoc && (
          <select value={loc} onChange={(e) => setLoc(e.target.value)} aria-label="Ubicación">
            <option value="">Todas las ubicaciones</option>
            {locations.filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}
          </select>
        )}
        {useLot && <label className="check"><input type="checkbox" checked={soon} onChange={(e) => setSoon(e.target.checked)} /> Vence en 30 días</label>}
      </div>

      <div className="card no-pad">
        {rows.length === 0 ? <p className="empty muted">No hay existencias con ese filtro.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Producto</th>{useLoc && <th>Ubicación</th>}{useLot && <th>Lote</th>}{useLot && <th>Vence</th>}{useSerial && <th>Serie</th>}<th className="r">Cantidad</th></tr></thead>
              <tbody>
                {rows.map((i) => {
                  const d = i.expires_on ? daysTo(i.expires_on) : null;
                  const p = products[i.product_id];
                  return (
                    <tr key={i.id}>
                      <td className="strong">{p?.name || '—'}</td>
                      {useLoc && <td>{locLabel(locById[i.location_id])}{locById[i.location_id] && locById[i.location_id].stock_state !== 'disponible' && <> <span className={`badge ${STOCK_STATES[locById[i.location_id].stock_state]?.cls}`}>{STOCK_STATES[locById[i.location_id].stock_state]?.label}</span></>}</td>}
                      {useLot && <td>{i.lot || '—'}</td>}
                      {useLot && <td>{i.expires_on ? <span className={`badge ${d < 0 ? 'red' : d <= 30 ? 'yellow' : 'gray'}`}>{dateOnly(i.expires_on)}{d < 0 ? ' · vencido' : d <= 30 ? ` · ${d} días` : ''}</span> : '—'}</td>}
                      {useSerial && <td>{i.serial || '—'}</td>}
                      <td className="r strong">{num(i.quantity)}{unitLabel(p?.unit)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {transfer && (
        <Modal title="Transferir entre ubicaciones" onClose={() => setTransfer(null)}>
          <TransferForm business={business} items={items} products={products} locations={locations.filter((l) => l.active)}
            useLot={useLot} onDone={() => { setTransfer(null); load(); }} />
        </Modal>
      )}
    </div>
  );
}

function TransferForm({ business, items, products, locations, useLot, onDone }) {
  const [productId, setProductId] = useState('');
  const [from, setFrom] = useState('');
  const [lot, setLot] = useState('');
  const [to, setTo] = useState('');
  const [qty, setQty] = useState('1');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const withStock = [...new Set(items.map((i) => i.product_id))].map((id) => products[id]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const here = items.filter((i) => i.product_id === productId && (!from || i.location_id === from));
  const avail = here.filter((i) => !lot || i.lot === lot).reduce((t, i) => t + Number(i.quantity), 0);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await rpc('transfer_stock', { p_business: business.id, p_product: productId, p_qty: toNumber(qty), p_to: to, p_from: from || null, p_lot: lot || null });
      onDone();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <form className="form" onSubmit={submit}>
      <label>Producto
        <select value={productId} onChange={(e) => { setProductId(e.target.value); setLot(''); }} required>
          <option value="">Elegí…</option>
          {withStock.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="row">
        <label>Desde
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Cualquiera (vence primero)</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}
          </select>
        </label>
        <label>Hacia
          <select value={to} onChange={(e) => setTo(e.target.value)} required>
            <option value="">Elegí…</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}
          </select>
        </label>
      </div>
      <div className="row">
        {useLot && (
          <label>Lote
            <select value={lot} onChange={(e) => setLot(e.target.value)}>
              <option value="">Cualquiera</option>
              {[...new Set(here.map((i) => i.lot).filter(Boolean))].map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>
        )}
        <label>Cantidad (hay {num(avail)})<input type="number" step="any" min="0" value={qty} onChange={(e) => setQty(e.target.value)} required /></label>
      </div>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary" disabled={busy}>{busy ? 'Moviendo…' : 'Transferir'}</button>
    </form>
  );
}
