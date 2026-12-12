import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { DOC_STATUS, dateOnly, dateTime, num, toNumber } from '../lib/format.js';
import Modal from '../components/Modal.jsx';
import { rpc } from '../lib/api.js';

/** Conteos de inventario: se cuenta, se cierra y las diferencias se ajustan solas */
export default function Counts() {
  const { business, hasModule } = useBusiness();
  const [counts, setCounts] = useState([]);
  const [locations, setLocations] = useState([]);
  const [loc, setLoc] = useState('');
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [{ data }, { data: l }] = await Promise.all([
      supabase.from('documents').select('id, number, status, location_id, created_at, closed_at')
        .eq('business_id', business.id).eq('type', 'conteo').order('created_at', { ascending: false }).limit(50),
      supabase.from('locations').select('id, code, name').eq('business_id', business.id).eq('active', true).order('code'),
    ]);
    setCounts(data || []);
    setLocations(l || []);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  const locById = useMemo(() => Object.fromEntries(locations.map((l) => [l.id, l])), [locations]);

  async function start() {
    setError('');
    try {
      const d = await rpc('start_count', { p_business: business.id, p_location: loc || null });
      await load();
      setOpen(d.document_id);
    } catch (e) { setError(e.message); }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Conteos de inventario</h1><p className="muted">Contá lo que hay; al cerrar, las diferencias se ajustan solas.</p></div>
        <div className="inline-form">
          {hasModule('ubicaciones') && (
            <select value={loc} onChange={(e) => setLoc(e.target.value)} aria-label="Ubicación a contar">
              <option value="">Todo el depósito</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}
            </select>
          )}
          <button className="btn primary" onClick={start}>+ Empezar conteo</button>
        </div>
      </header>
      {error && <div className="alert">{error}</div>}
      <div className="card no-pad">
        {counts.length === 0 ? <p className="empty muted">Todavía no hiciste conteos.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>#</th><th>Fecha</th><th>Ubicación</th><th>Estado</th><th /></tr></thead>
              <tbody>
                {counts.map((c) => (
                  <tr key={c.id}>
                    <td className="strong">{c.number}</td><td>{dateTime(c.created_at)}</td>
                    <td>{c.location_id ? locById[c.location_id]?.code : 'Todo'}</td>
                    <td><span className={`badge ${DOC_STATUS[c.status]?.cls}`}>{DOC_STATUS[c.status]?.label}</span></td>
                    <td><button className="btn small ghost" onClick={() => setOpen(c.id)}>{c.status === 'abierto' ? 'Contar' : 'Ver'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && (
        <Modal wide title="Conteo" onClose={() => { setOpen(null); load(); }}>
          <CountSheet id={open} business={business} locById={locById} onDone={() => { setOpen(null); load(); }} />
        </Modal>
      )}
    </div>
  );
}

function CountSheet({ id, business, locById, onDone }) {
  const [doc, setDoc] = useState(null);
  const [lines, setLines] = useState([]);
  const [products, setProducts] = useState([]);
  const [extra, setExtra] = useState({ product: '', qty: '', lot: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const [{ data: d }, { data: l }] = await Promise.all([
      supabase.from('documents').select('id, number, status, location_id').eq('id', id).single(),
      supabase.from('document_lines').select('*').eq('document_id', id).order('position'),
    ]);
    setDoc(d); setLines(l || []);
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    supabase.from('catalog').select('id, name').eq('business_id', business.id).eq('active', true).eq('is_group', false)
      .order('name').then(({ data }) => setProducts(data || []));
  }, [business.id]);
  const editable = doc?.status === 'abierto';

  async function setCounted(l, v) {
    const val = v === '' ? null : toNumber(v);
    setLines((ls) => ls.map((x) => (x.id === l.id ? { ...x, counted: val } : x)));
    try { await rpc('set_counted', { p_line: l.id, p_qty: val }); } catch (e) { setError(e.message); }
  }
  async function addLine(e) {
    e.preventDefault();
    try {
      await rpc('add_count_line', { p_document: id, p_product: extra.product, p_qty: toNumber(extra.qty), p_location: doc.location_id, p_lot: extra.lot || null });
      setExtra({ product: '', qty: '', lot: '' }); load();
    } catch (err) { setError(err.message); }
  }
  async function close() {
    const pend = lines.filter((l) => l.counted === null).length;
    if (!confirm(`¿Cerrar el conteo?${pend ? ` ${pend} renglón(es) sin contar no se tocan.` : ''} Las diferencias se ajustan en el stock.`)) return;
    setBusy(true);
    try { const r = await rpc('close_count', { p_document: id }); alert(`Conteo cerrado: ${r.ajustes} ajuste(s).`); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  }
  if (!doc) return <p className="muted">Cargando…</p>;
  return (
    <div className="form">
      <p className="muted">Conteo #{doc.number}. Escribí lo que contaste; dejá vacío lo que no contaste.</p>
      <div className="table-wrap">
        <table className="table lines-table">
          <thead><tr><th>Producto</th><th>Ubicación</th><th>Lote / serie</th><th className="r">Figura</th><th>Contado</th><th className="r">Dif.</th></tr></thead>
          <tbody>
            {lines.map((l) => {
              const diff = l.counted === null ? null : Number(l.counted) - Number(l.expected || 0);
              return (
                <tr key={l.id}>
                  <td>{l.product_name}</td>
                  <td>{locById[l.location_id]?.code || ''}</td>
                  <td>{[l.lot, l.serial].filter(Boolean).join(' · ')}{l.expires_on ? ` (${dateOnly(l.expires_on)})` : ''}</td>
                  <td className="r">{num(l.expected)}</td>
                  <td>{editable ? <input type="number" step="any" min="0" defaultValue={l.counted ?? ''} onBlur={(e) => setCounted(l, e.target.value)} aria-label={`Contado ${l.product_name}`} /> : num(l.counted)}</td>
                  <td className={`r ${diff > 0 ? 'pos' : diff < 0 ? 'neg' : ''}`}>{diff === null ? '' : diff > 0 ? `+${num(diff)}` : num(diff)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editable && (
        <form className="inline-form" onSubmit={addLine}>
          <label>Apareció algo que no figuraba
            <select value={extra.product} onChange={(e) => setExtra({ ...extra, product: e.target.value })} required>
              <option value="">Producto…</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>Cantidad<input type="number" step="any" min="0" value={extra.qty} onChange={(e) => setExtra({ ...extra, qty: e.target.value })} required /></label>
          <label>Lote<input value={extra.lot} onChange={(e) => setExtra({ ...extra, lot: e.target.value })} /></label>
          <button className="btn ghost">Agregar</button>
        </form>
      )}
      {error && <div className="alert">{error}</div>}
      {editable && (
        <div className="row-inline">
          <button className="btn primary" disabled={busy} onClick={close}>Cerrar conteo y ajustar</button>
          <button className="btn ghost" onClick={async () => { if (confirm('¿Anular el conteo?')) { await rpc('void_document', { p_document: id }).catch((e) => setError(e.message)); onDone(); } }}>Anular</button>
        </div>
      )}
    </div>
  );
}
