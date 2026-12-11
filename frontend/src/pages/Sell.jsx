import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { PAYMENTS, dateTime, money, num, toNumber, unitLabel } from '../lib/format.js';
import { onDataChanged, rpc } from '../lib/api.js';

/** Punto de venta: buscar o escanear, armar el ticket y cobrar */
export default function Sell() {
  const { business, hasModule } = useBusiness();
  const cur = business.currency;
  const [products, setProducts] = useState([]);
  const [q, setQ] = useState('');
  const [cart, setCart] = useState([]);       // [{ product, quantity, price }]
  const [payment, setPayment] = useState('efectivo');
  const [party, setParty] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);       // { ok, text }
  const [day, setDay] = useState(null);
  const searchRef = useRef(null);

  const load = useCallback(async () => {
    const [{ data }, d] = await Promise.all([
      supabase.from('catalog').select('id, name, sku, barcode, category, sale_price, stock, unit, image_url, is_group, committed')
        .eq('business_id', business.id).eq('active', true).eq('is_group', false).order('name'),
      rpc('my_day', { p_business: business.id }).catch(() => null),
    ]);
    setProducts(data || []);
    setDay(d);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return products.slice(0, 40);
    return products.filter((p) => p.name.toLowerCase().includes(s) || (p.sku || '').toLowerCase().includes(s)
      || (p.barcode || '') === s || (p.category || '').toLowerCase().includes(s)).slice(0, 40);
  }, [products, q]);

  function add(p) {
    setMsg(null);
    setCart((c) => {
      const i = c.findIndex((l) => l.product.id === p.id);
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, quantity: String(toNumber(l.quantity) + 1) } : l));
      return [...c, { product: p, quantity: '1', price: String(p.sale_price) }];
    });
    setQ('');
    searchRef.current?.focus();
  }

  // Escáner: el lector escribe el código y manda Enter
  function onKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const s = q.trim();
    const exact = products.find((p) => p.barcode === s || (p.sku || '').toLowerCase() === s.toLowerCase());
    if (exact) add(exact);
    else if (results.length === 1) add(results[0]);
  }

  const total = cart.reduce((t, l) => t + toNumber(l.quantity) * toNumber(l.price), 0);
  const setLine = (i, k) => (e) => setCart((c) => c.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));

  async function charge() {
    setBusy(true); setMsg(null);
    try {
      const d = await rpc('register_document', {
        p_business: business.id, p_type: 'ticket', p_payment: payment, p_party: party || null,
        p_lines: cart.map((l) => ({ product_id: l.product.id, quantity: toNumber(l.quantity), unit_price: toNumber(l.price) })),
      });
      setMsg({ ok: true, text: `Ticket #${d.number} registrado · ${money(d.total, cur)}` });
      setCart([]); setParty('');
      load();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  async function voidTicket(t) {
    if (!confirm(`¿Anular el ticket #${t.number}? El stock vuelve.`)) return;
    try { await rpc('void_document', { p_document: t.id }); load(); } catch (e) { alert(e.message); }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Vender</h1>
          <p className="muted">{day ? `Hoy vendiste ${money(day.total, cur)} en ${day.tickets} ticket(s)` : 'Buscá o escaneá productos'}</p>
        </div>
      </header>

      <div className="pos-grid">
        <div className="card no-pad">
          <div style={{ padding: 12 }}>
            <input ref={searchRef} className="search" style={{ maxWidth: 'none', width: '100%' }} autoFocus value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
              placeholder={hasModule('codigo_barras') ? 'Escaneá el código o buscá por nombre…' : 'Buscá por nombre o código…'} />
          </div>
          <div className="pick-list">
            {results.length === 0 && <p className="empty muted">Sin resultados.</p>}
            {results.map((p) => {
              const free = Number(p.stock) - Number(p.committed || 0);
              return (
                <div key={p.id} className={`pick${Number(p.stock) <= 0 ? ' out' : ''}`} onClick={() => Number(p.stock) > 0 && add(p)}>
                  <div>
                    <div className="strong">{p.name}</div>
                    <div className="muted small">{[p.sku, p.category].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="r">
                    <div className="strong">{money(p.sale_price, cur)}</div>
                    <div className={`small ${Number(p.stock) <= 0 ? 'neg' : 'muted'}`}>
                      stock {num(p.stock)}{unitLabel(p.unit)}{Number(p.committed) > 0 ? ` · libre ${num(free)}` : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <h3>🧾 Ticket</h3>
          {cart.length === 0 ? <p className="muted">Tocá un producto para agregarlo.</p> : (
            <div>
              <div className="cart-line muted small"><span>Producto</span><span>Cant.</span><span>Precio</span><span /></div>
              {cart.map((l, i) => (
                <div className="cart-line" key={l.product.id}>
                  <span className="ellipsis" title={l.product.name}>{l.product.name}</span>
                  <input type="number" step="any" min="0" value={l.quantity} onChange={setLine(i, 'quantity')} aria-label="Cantidad" />
                  <input type="number" step="any" min="0" value={l.price} onChange={setLine(i, 'price')} aria-label="Precio" />
                  <button className="icon-btn" title="Quitar" onClick={() => setCart((c) => c.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
            </div>
          )}
          <div className="form" style={{ marginTop: 12 }}>
            <div className="row">
              <label>Medio de pago
                <select value={payment} onChange={(e) => setPayment(e.target.value)}>
                  {PAYMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label>Cliente (opcional)<input value={party} onChange={(e) => setParty(e.target.value)} /></label>
            </div>
            <div className="summary"><span>Total</span><span className="total-big">{money(total, cur)}</span></div>
            {msg && <div className={msg.ok ? 'notice' : 'alert'}>{msg.text}</div>}
            <button className="btn primary" disabled={busy || cart.length === 0} onClick={charge}>
              {busy ? 'Registrando…' : `Cobrar ${money(total, cur)}`}
            </button>
          </div>
        </div>
      </div>

      {day?.list?.length > 0 && (
        <div className="card no-pad">
          <h3 style={{ padding: '14px 16px 0' }}>Mis ventas de hoy</h3>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>#</th><th>Hora</th><th>Detalle</th><th>Pago</th><th className="r">Total</th><th /></tr></thead>
              <tbody>
                {day.list.map((t) => (
                  <tr key={t.id} className={t.status === 'anulado' ? 'muted' : ''}>
                    <td>{t.number}</td>
                    <td className="nowrap">{dateTime(t.created_at)}</td>
                    <td>{(t.lines || []).map((l) => `${num(l.quantity)} × ${l.product}`).join(', ')}{t.party ? ` · ${t.party}` : ''}</td>
                    <td>{PAYMENTS.find(([k]) => k === t.payment_method)?.[1] || ''}</td>
                    <td className="r strong">{t.status === 'anulado' ? 'Anulado' : money(t.total, cur)}</td>
                    <td>{t.status !== 'anulado' && <button className="btn ghost small" onClick={() => voidTicket(t)}>Anular</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
