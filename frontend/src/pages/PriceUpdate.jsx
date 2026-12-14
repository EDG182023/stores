import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { apiGet, apiPost, apiPostStream, notifyDataChanged, wakeServer } from '../lib/api.js';
import { dateTime, money } from '../lib/format.js';

const MAX_MB = 8;
const FLAG_LABEL = {
  salto: ['yellow', 'Salto raro: ¿caja en vez de unidad?'],
  baja: ['blue', 'Bajó el costo'],
  sin_margen: ['red', 'Sin margen'],
};
const BY_LABEL = { codigo: 'por código', nombre: 'por nombre', ia: 'por IA', manual: 'elegido a mano' };
const STATUS = { propuesta: ['yellow', 'Sin aplicar'], aplicada: ['green', 'Aplicada'], deshecha: ['gray', 'Deshecha'] };

const pct = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${String(n).replace('.', ',')}%`);

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('No se pudo leer el archivo'));
    r.readAsDataURL(file);
  });
}

/**
 * Remarcador con IA: el dueño sube la lista del proveedor, revisa la propuesta y la aplica.
 * Nada cambia hasta que toca "Aplicar". Cada lista aplicada se puede deshacer.
 */
export default function PriceUpdate() {
  const { business } = useBusiness();
  const cur = business.currency;
  const [params, setParams] = useSearchParams();
  const listId = params.get('lista');

  const [supplier, setSupplier] = useState('');
  const [opts, setOpts] = useState({ discount: 0, iva: 0, rounding: 'auto', mode: 'margen', markup: 50 });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [list, setList] = useState(null);           // price_update actual
  const [edits, setEdits] = useState({});          // { [i]: { selected, new_price } }
  const [filter, setFilter] = useState('todos');
  const [history, setHistory] = useState([]);
  const [catalog, setCatalog] = useState([]);

  const loadHistory = useCallback(() => apiGet('/api/prices').then((r) => setHistory(r.lists || [])).catch(() => {}), []);

  useEffect(() => { wakeServer(); loadHistory(); }, [loadHistory]);
  useEffect(() => {
    supabase.from('products').select('id, name').eq('business_id', business.id).eq('active', true).eq('is_group', false).order('name')
      .then(({ data }) => setCatalog(data || []));
  }, [business.id]);
  useEffect(() => {
    if (!listId) { setList(null); return; }
    if (list?.id === listId) return;
    setBusy('Abriendo la lista…');
    apiGet(`/api/prices/${listId}`).then(show).catch((e) => setError(e.message)).finally(() => setBusy(''));
  }, [listId]); // eslint-disable-line react-hooks/exhaustive-deps

  function show(u) {
    setList(u); setEdits({}); setError('');
    if (u.options) setOpts((o) => ({ ...o, ...u.options }));
    if (params.get('lista') !== u.id) setParams({ lista: u.id }, { replace: true });
  }

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(''); setFlash('');
    if (file.size > MAX_MB * 1024 * 1024) { setError(`El archivo pesa más de ${MAX_MB} MB. Probá partir la lista.`); return; }
    setBusy('Subiendo la lista…');
    try {
      const body = { supplier: supplier.trim() || undefined, options: opts, file_name: file.name };
      if (/\.xlsx$/i.test(file.name)) {
        // Las planillas se leen acá: viaja menos y no hace falta IA si las columnas son claras
        const { readSheet } = await import('read-excel-file/browser');
        const rows = await readSheet(file);
        body.sheet = rows.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c)));
      } else if (/\.xls$/i.test(file.name)) {
        throw new Error('Es un .xls viejo: abrilo en Excel y guardalo como .xlsx, o mandá el PDF.');
      } else {
        body.file_base64 = await fileToBase64(file);
        body.mime = file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : /\.csv$/i.test(file.name) ? 'text/csv' : '');
      }
      const u = await apiPostStream('/api/prices/read', body, setBusy, { timeoutMs: 240000 });
      show(u);
      loadHistory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function recalc(matches) {
    if (!list) return;
    setBusy('Recalculando…'); setError('');
    try {
      const u = await apiPost(`/api/prices/${list.id}/recalc`, { options: opts, matches });
      const keep = matches ? edits : {};
      setList(u); setEdits(keep);
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  const items = useMemo(() => (list?.items || []).map((it) => {
    const e = edits[it.i] || {};
    return { ...it, sel: e.selected ?? Boolean(it.selected), price: e.new_price ?? it.new_price };
  }), [list, edits]);

  const toApply = items.filter((x) => x.product && x.sel);
  const shown = items.filter((x) => (filter === 'aplicar' ? x.product && x.sel
    : filter === 'revisar' ? (x.product && !x.sel) || (!x.product && x.candidates)
      : filter === 'nuevos' ? !x.product : true));

  const setEdit = (i, patch) => setEdits((m) => ({ ...m, [i]: { ...m[i], ...patch } }));

  async function apply() {
    setBusy('Aplicando precios…'); setError('');
    try {
      const r = await apiPost(`/api/prices/${list.id}/apply`, {
        items: toApply.map((x) => ({ product_id: x.product.id, new_price: Number(x.price), new_cost: x.cost, code: x.code })),
      });
      setFlash(`Listo: actualicé ${r.updated} precios. Si algo no te convence, lo podés deshacer.`);
      const u = await apiGet(`/api/prices/${list.id}`);
      setList(u); setEdits({});
      notifyDataChanged(); loadHistory();
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  async function undo(id) {
    setBusy('Deshaciendo…'); setError('');
    try {
      const r = await apiPost(`/api/prices/${id}/undo`);
      const skipped = r.skipped?.length ? ` ${r.skipped.length} no los toqué porque los cambiaste después: ${r.skipped.slice(0, 5).join(', ')}${r.skipped.length > 5 ? '…' : ''}.` : '';
      setFlash(`Volví ${r.restored} precios a como estaban.${skipped}`);
      if (list?.id === id) setList(await apiGet(`/api/prices/${id}`));
      notifyDataChanged(); loadHistory();
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  function newList() { setList(null); setEdits({}); setFlash(''); setParams({}, { replace: true }); }

  const s = list?.summary || {};
  const editable = list?.status === 'propuesta';

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Actualizar precios</h1>
          <p className="muted">Subí la lista del proveedor y te propongo los precios nuevos manteniendo tu margen. No cambia nada hasta que lo apliques.</p>
        </div>
        {list && <div className="btn-group"><button className="btn ghost" onClick={newList}>+ Otra lista</button></div>}
      </header>

      {error && <div className="alert">{error}</div>}
      {flash && <div className="notice">{flash}</div>}
      {busy && <div className="flash ok">⏳ {busy}</div>}

      <div className="card">
        <div className="form">
          {!list && (
            <div className="row">
              <label>Proveedor (opcional)
                <input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Ej. Distribuidora El Sol" />
              </label>
              <label>Lista (PDF, Excel, CSV o foto)
                <input type="file" accept=".pdf,.xlsx,.xls,.csv,.txt,image/*" onChange={onFile} disabled={Boolean(busy)} />
              </label>
            </div>
          )}
          <div className="row">
            <label>Descuento del proveedor %
              <input type="number" min="0" max="90" step="0.5" value={opts.discount} disabled={list && !editable}
                onChange={(e) => setOpts({ ...opts, discount: e.target.value })} />
            </label>
            <label>Sumar IVA a la lista
              <select value={String(opts.iva)} disabled={list && !editable} onChange={(e) => setOpts({ ...opts, iva: e.target.value })}>
                <option value="0">No sumar IVA</option>
                <option value="21">+ 21%</option>
                <option value="10.5">+ 10,5%</option>
              </select>
            </label>
            <label>Redondeo
              <select value={String(opts.rounding)} disabled={list && !editable} onChange={(e) => setOpts({ ...opts, rounding: e.target.value })}>
                <option value="auto">Automático (10, 50 o 100)</option>
                <option value="1">Sin redondear</option>
                <option value="10">De a $10</option>
                <option value="50">De a $50</option>
                <option value="100">De a $100</option>
                <option value="500">De a $500</option>
              </select>
            </label>
            <label>Precio nuevo
              <select value={opts.mode} disabled={list && !editable} onChange={(e) => setOpts({ ...opts, mode: e.target.value })}>
                <option value="margen">Mantener mi margen de cada producto</option>
                <option value="recargo">Mismo recargo para todos</option>
              </select>
            </label>
            <label>{opts.mode === 'recargo' ? 'Recargo %' : 'Recargo si no tiene costo %'}
              <input type="number" min="0" step="1" value={opts.markup} disabled={list && !editable}
                onChange={(e) => setOpts({ ...opts, markup: e.target.value })} />
            </label>
          </div>
          {list && editable && <div><button className="btn ghost" onClick={() => recalc()} disabled={Boolean(busy)}>Recalcular con estas opciones</button></div>}
          {list?.options?.iva_incluido === false && Number(opts.iva) === 0 && (
            <p className="muted small">La lista dice que los precios son <b>sin IVA</b>. Si tus costos los cargás con IVA, elegí "+ 21%".</p>
          )}
        </div>
      </div>

      {list && (
        <>
          <div className="kpis">
            <div className="kpi"><div className="kpi-label">Artículos en la lista</div><div className="kpi-value">{s.rows}</div>
              <div className="kpi-hint">{list.supplier || list.file_name || ''}</div></div>
            <div className="kpi"><div className="kpi-label">Encontrados en tu catálogo</div><div className="kpi-value">{s.matched}</div>
              <div className="kpi-hint">{s.by_code} por código</div></div>
            <div className="kpi"><div className="kpi-label">Para revisar</div><div className="kpi-value">{s.to_review}</div>
              <div className="kpi-hint">{s.unmatched} no los tenés cargados</div></div>
            <div className="kpi"><div className="kpi-label">Aumento promedio del costo</div><div className="kpi-value">{pct(s.avg_cost_pct)}</div>
              <div className="kpi-hint"><span className={`badge ${STATUS[list.status][0]}`}>{STATUS[list.status][1]}</span></div></div>
          </div>

          <div className="toolbar">
            <div className="segmented">
              {[['todos', 'Todos'], ['aplicar', `Para aplicar (${toApply.length})`], ['revisar', 'A revisar'], ['nuevos', 'No encontrados']].map(([k, l]) => (
                <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
              ))}
            </div>
            {editable && (
              <button className="btn green" disabled={!toApply.length || Boolean(busy)} onClick={apply}>
                Aplicar {toApply.length} precios
              </button>
            )}
            {list.status === 'aplicada' && <button className="btn ghost" disabled={Boolean(busy)} onClick={() => undo(list.id)}>↩ Deshacer esta lista</button>}
          </div>

          <div className="card no-pad">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th />
                    <th>En la lista del proveedor</th>
                    <th>Tu producto</th>
                    <th className="r">Costo</th>
                    <th className="r">Precio actual</th>
                    <th className="r">Precio nuevo</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, 500).map((x) => (
                    <tr key={x.i}>
                      <td>
                        {x.product && <input type="checkbox" checked={x.sel} disabled={!editable}
                          onChange={(e) => setEdit(x.i, { selected: e.target.checked })} style={{ width: 'auto' }} />}
                      </td>
                      <td>
                        <div className="strong">{x.description}</div>
                        <div className="muted small">{x.code ? `Cód. ${x.code} · ` : ''}{money(x.list_cost, cur)}{x.cost !== x.list_cost ? ` → ${money(x.cost, cur)}` : ''}</div>
                      </td>
                      <td>
                        {x.product ? (
                          <>
                            <div>{x.product.name}</div>
                            <div className="muted small">{BY_LABEL[x.by] || ''}{editable && <> · <button className="link" onClick={() => recalc({ [x.i]: null })}>no es este</button></>}</div>
                          </>
                        ) : editable ? (
                          <MatchPicker item={x} catalog={catalog} onPick={(id) => recalc({ [x.i]: id })} />
                        ) : <span className="muted">—</span>}
                        {x.duplicate_of !== undefined && x.duplicate_of !== null && !x.product && <div className="muted small">Repetido en la lista</div>}
                      </td>
                      <td className="r nowrap">
                        {x.product ? (
                          <>
                            <div>{money(x.new_cost, cur)}</div>
                            <div className={`small ${x.cost_pct > 0 ? 'neg' : x.cost_pct < 0 ? 'pos' : 'muted'}`}>{x.ref_cost ? `${money(x.ref_cost, cur)} · ${pct(x.cost_pct)}` : 'sin costo anterior'}</div>
                          </>
                        ) : ''}
                      </td>
                      <td className="r nowrap">{x.product ? money(x.old_price, cur) : ''}</td>
                      <td className="r nowrap">
                        {x.product && (editable ? (
                          <input type="number" min="0" step="any" value={x.price} style={{ width: 120, textAlign: 'right' }}
                            onChange={(e) => setEdit(x.i, { new_price: e.target.value, selected: true })} />
                        ) : money(x.new_price, cur))}
                        {x.product && <div className="muted small">recargo {String(x.markup_pct).replace('.', ',')}%</div>}
                      </td>
                      <td>
                        {(x.flags || []).map((f) => <span key={f} className={`badge ${FLAG_LABEL[f][0]}`} title={FLAG_LABEL[f][1]}>{FLAG_LABEL[f][1]}</span>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length > 500 && <p className="muted small" style={{ padding: 12 }}>Mostrando 500 de {shown.length}. Usá los filtros para ver el resto.</p>}
              {!shown.length && <p className="empty muted">No hay artículos en este filtro.</p>}
            </div>
          </div>
        </>
      )}

      {history.length > 0 && (
        <div className="card no-pad">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Fecha</th><th>Lista</th><th className="r">Artículos</th><th className="r">Aumento prom.</th><th>Estado</th><th /></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="nowrap">{dateTime(h.created_at)}</td>
                    <td>{h.supplier || h.file_name || 'Lista'}{h.source === 'telegram' ? ' 📱' : ''}</td>
                    <td className="r">{h.summary?.matched ?? '—'} / {h.summary?.rows ?? '—'}</td>
                    <td className="r">{pct(h.summary?.avg_cost_pct)}</td>
                    <td><span className={`badge ${STATUS[h.status][0]}`}>{STATUS[h.status][1]}</span></td>
                    <td className="nowrap">
                      <button className="link" onClick={() => setParams({ lista: h.id })}>Abrir</button>
                      {h.status === 'aplicada' && <> · <button className="link" onClick={() => undo(h.id)}>Deshacer</button></>}
                    </td>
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

/** Para las filas sin producto: elegir entre los candidatos o buscar en el catálogo */
function MatchPicker({ item, catalog, onPick }) {
  const [q, setQ] = useState('');
  const listId = `cat-${item.i}`;
  const pickByName = (name) => {
    const p = catalog.find((c) => c.name === name);
    if (p) onPick(p.id);
  };
  return (
    <div>
      {item.candidates?.length ? (
        <select defaultValue="" onChange={(e) => e.target.value && onPick(e.target.value)}>
          <option value="">¿Es alguno de estos?</option>
          {item.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      ) : <div className="muted small">No lo encontré en tu catálogo</div>}
      <input list={listId} value={q} placeholder="Buscar en mi catálogo…" style={{ marginTop: 4 }}
        onChange={(e) => { setQ(e.target.value); pickByName(e.target.value); }} />
      {q.length >= 2 && (
        <datalist id={listId}>
          {catalog.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 30).map((c) => <option key={c.id} value={c.name} />)}
        </datalist>
      )}
    </div>
  );
}
