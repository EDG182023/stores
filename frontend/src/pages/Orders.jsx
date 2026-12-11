import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { DOC_STATUS, dateOnly, dateTime, money, num, toNumber } from '../lib/format.js';
import Modal from '../components/Modal.jsx';
import { onDataChanged, rpc } from '../lib/api.js';

/** Pedidos de clientes → picking (lista para tildar en el celular) → despacho */
export default function Orders() {
  const { business, can } = useBusiness();
  const cur = business.currency;
  const [orders, setOrders] = useState([]);
  const [tab, setTab] = useState('pendientes');
  const [creating, setCreating] = useState(false);
  const [picking, setPicking] = useState(null); // id

  const load = useCallback(async () => {
    let q = supabase.from('documents').select('id, number, status, party, total, note, created_at, closed_at, document_lines(id)')
      .eq('business_id', business.id).eq('type', 'pedido').order('created_at', { ascending: false }).limit(100);
    if (tab === 'pendientes') q = q.in('status', ['abierto', 'preparando']);
    const { data } = await q;
    setOrders(data || []);
  }, [business.id, tab]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Pedidos</h1><p className="muted">Cargá pedidos, prepará con la lista de picking y despachá.</p></div>
        {can('pedidos') && <button className="btn primary" onClick={() => setCreating(true)}>+ Nuevo pedido</button>}
      </header>
      <div className="toolbar">
        <div className="segmented">
          {[['pendientes', 'Pendientes'], ['todos', 'Todos']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
      </div>
      <div className="card no-pad">
        {orders.length === 0 ? <p className="empty muted">No hay pedidos {tab === 'pendientes' ? 'pendientes' : ''}.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>#</th><th>Fecha</th><th>Cliente</th><th>Ítems</th><th>Estado</th><th className="r">Total</th><th /></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="strong">{o.number}</td>
                    <td className="nowrap">{dateTime(o.created_at)}</td>
                    <td>{o.party || '—'}</td>
                    <td>{o.document_lines?.length || 0}</td>
                    <td><span className={`badge ${DOC_STATUS[o.status]?.cls}`}>{DOC_STATUS[o.status]?.label}</span></td>
                    <td className="r">{money(o.total, cur)}</td>
                    <td>{['abierto', 'preparando'].includes(o.status) && <button className="btn small blue" onClick={() => setPicking(o.id)}>Preparar</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {creating && (
        <Modal wide title="Nuevo pedido" onClose={() => setCreating(false)}>
          <OrderForm business={business} onDone={() => { setCreating(false); load(); }} />
        </Modal>
      )}
      {picking && (
        <Modal wide title="Preparar pedido" onClose={() => { setPicking(null); load(); }}>
          <Picking id={picking} business={business} onDone={() => { setPicking(null); load(); }} />
        </Modal>
      )}
    </div>
  );
}

function OrderForm({ business, onDone }) {
  const [products, setProducts] = useState([]);
  const [q, setQ] = useState('');
  const [lines, setLines] = useState([]);
  const [party, setParty] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    supabase.from('catalog').select('id, name, sku, barcode, sale_price, stock, committed').eq('business_id', business.id)
      .eq('active', true).eq('is_group', false).order('name').then(({ data }) => setProducts(data || []));
  }, [business.id]);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? products.filter((p) => p.name.toLowerCase().includes(s) || (p.sku || '').toLowerCase().includes(s) || p.barcode === s).slice(0, 8) : [];
  }, [products, q]);
  const add = (p) => { setLines((ls) => [...ls, { product: p, quantity: '1', price: String(p.sale_price) }]); setQ(''); };
  const setLine = (i, k) => (e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));
  const total = lines.reduce((t, l) => t + toNumber(l.quantity) * toNumber(l.price), 0);

  async function submit() {
    setBusy(true); setError('');
    try {
      await rpc('register_document', {
        p_business: business.id, p_type: 'pedido', p_party: party || null, p_note: note || null,
        p_lines: lines.map((l) => ({ product_id: l.product.id, quantity: toNumber(l.quantity), unit_price: toNumber(l.price) })),
      });
      onDone();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="form">
      <div className="row">
        <label>Cliente<input value={party} onChange={(e) => setParty(e.target.value)} autoFocus /></label>
        <label>Nota<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Entrega, horario…" /></label>
      </div>
      <input className="search" style={{ maxWidth: 'none' }} placeholder="Buscá un producto para agregarlo…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && results.length) { e.preventDefault(); add(results[0]); } }} />
      {results.length > 0 && <div className="list">{results.map((p) => (
        <button type="button" key={p.id} className="pick" style={{ width: '100%', background: 'none', border: 0, color: 'inherit' }} onClick={() => add(p)}>
          <span>{p.name}</span><span className="muted small">libre {num(Number(p.stock) - Number(p.committed || 0))}</span>
        </button>
      ))}</div>}
      {lines.map((l, i) => (
        <div className="cart-line" key={i}>
          <span className="ellipsis">{l.product.name}</span>
          <input type="number" step="any" min="0" value={l.quantity} onChange={setLine(i, 'quantity')} aria-label="Cantidad" />
          <input type="number" step="any" min="0" value={l.price} onChange={setLine(i, 'price')} aria-label="Precio" />
          <button className="icon-btn" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <div className="summary"><span>Total</span><b>{money(total, business.currency)}</b></div>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary" disabled={busy || !lines.length} onClick={submit}>{busy ? 'Guardando…' : 'Guardar pedido'}</button>
    </div>
  );
}

function Picking({ id, business, onDone }) {
  const { can } = useBusiness();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await rpc('picking_list', { p_document: id })); } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function pick(line, qty) {
    // Se marca al instante; si la base lo rechaza, se recarga y se muestra el error
    setData((d) => ({ ...d, lines: d.lines.map((x) => (x.line_id === line.line_id ? { ...x, picked: qty } : x)) }));
    try { await rpc('set_line_picked', { p_line: line.line_id, p_qty: qty }); } catch (e) { setError(e.message); load(); }
  }
  async function dispatch() {
    if (!confirm('¿Despachar? Se registra la venta y se descuenta el stock.')) return;
    setBusy(true);
    try { await rpc('dispatch_order', { p_document: id }); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  }
  async function cancel() {
    if (!confirm('¿Anular el pedido?')) return;
    try { await rpc('void_document', { p_document: id }); onDone(); } catch (e) { setError(e.message); }
  }
  if (!data) return <p className="muted">{error || 'Cargando…'}</p>;
  return (
    <div className="form">
      <p className="muted">Pedido #{data.number}{data.party ? ` · ${data.party}` : ''}. Tildá lo que vas juntando; se despacha lo preparado.</p>
      {data.lines.map((l) => {
        const done = Number(l.picked) >= Number(l.quantity);
        return (
          <div key={l.line_id} className={`tick${done ? ' done' : ''}`}>
            <input type="checkbox" checked={done} onChange={(e) => pick(l, e.target.checked ? l.quantity : 0)} aria-label={`Preparado ${l.product}`} />
            <div style={{ flex: 1 }}>
              <div className="strong">{num(l.quantity)} × {l.product}</div>
              <div className="muted small">
                {l.from.map((f) => `${num(f.quantity)} de ${f.location}${f.lot ? ` · lote ${f.lot}` : ''}${f.expires_on ? ` (vence ${dateOnly(f.expires_on)})` : ''}${f.serial ? ` · serie ${f.serial}` : ''}`).join(' + ') || 'sin stock'}
                {Number(l.missing) > 0 && <span className="neg"> · faltan {num(l.missing)}</span>}
              </div>
            </div>
            <input type="number" step="any" min="0" max={l.quantity} style={{ width: 80 }} value={l.picked}
              onChange={(e) => pick(l, toNumber(e.target.value))} aria-label="Cantidad preparada" />
          </div>
        );
      })}
      {error && <div className="alert">{error}</div>}
      <div className="row-inline">
        {(can('deposito') || can('vender')) && <button className="btn primary" disabled={busy} onClick={dispatch}>{busy ? 'Despachando…' : 'Despachar'}</button>}
        <button className="btn ghost" onClick={cancel}>Anular pedido</button>
      </div>
    </div>
  );
}
