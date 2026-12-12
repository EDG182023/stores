import { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { money, num } from '../lib/format.js';
import { downloadText, parseCsv, productsToCsv, sheetToProducts, TEMPLATE_ROWS } from '../lib/productSheet.js';

const CHUNK = 200;

/**
 * Importa productos desde una planilla. Si el nombre ya existe se actualizan sus
 * datos y precios (el stock no se toca); si es nuevo se crea con su stock inicial
 * (entra como compra, así queda el costo y el historial).
 */
export default function ImportProducts({ business, userId, onDone }) {
  const [plan, setPlan] = useState(null);   // { items, errors, toCreate, toUpdate, fileName }
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(''); setResult(null); setPlan(null); setBusy(true);
    try {
      let rows;
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import('read-excel-file/browser');
        rows = await readSheet(file);
      } else if (/\.(csv|txt|tsv)$/i.test(file.name)) {
        rows = parseCsv(await file.text());
      } else {
        throw new Error('Subí un archivo .xlsx o .csv. Si tenés un .xls viejo, abrilo en Excel y guardalo como .xlsx.');
      }
      const parsed = sheetToProducts(rows);
      if (!parsed.items.length && !parsed.errors.length) throw new Error('La planilla está vacía.');
      const { data: existing, error: err } = await supabase.from('products').select('id, name')
        .eq('business_id', business.id).eq('active', true);
      if (err) throw err;
      const byName = new Map((existing || []).map((p) => [p.name.trim().toLowerCase(), p.id]));
      const toCreate = [];
      const toUpdate = [];
      for (const it of parsed.items) {
        const id = byName.get(it.name.toLowerCase());
        if (id) toUpdate.push({ ...it, id }); else toCreate.push(it);
      }
      setPlan({ ...parsed, toCreate, toUpdate, fileName: file.name });
    } catch (err) {
      setError(err.message || 'No se pudo leer el archivo');
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    setBusy(true); setError('');
    const failed = [];
    let created = 0;
    let updated = 0;
    let stocked = 0;
    try {
      // 1) Nuevos, de a tandas (si una tanda falla, se prueba de a uno para saber cuál)
      const createdRows = [];
      for (let i = 0; i < plan.toCreate.length; i += CHUNK) {
        setProgress(`Creando productos… ${Math.min(i + CHUNK, plan.toCreate.length)} de ${plan.toCreate.length}`);
        const part = plan.toCreate.slice(i, i + CHUNK);
        const rows = part.map((it) => ({ ...it.fields, name: it.name, business_id: business.id }));
        const { data, error: err } = await supabase.from('products').insert(rows).select('id, name, unit_cost');
        if (!err) {
          const byName = new Map(part.map((it) => [it.name.toLowerCase(), it]));
          createdRows.push(...data.map((d) => ({ ...d, item: byName.get(d.name.toLowerCase()) })).filter((d) => d.item));
          continue;
        }
        for (let k = 0; k < part.length; k += 1) {
          const one = await supabase.from('products').insert(rows[k]).select('id, name, unit_cost').single();
          if (one.error) failed.push({ line: part[k].line, name: part[k].name, error: friendly(one.error) });
          else createdRows.push({ ...one.data, item: part[k] });
        }
      }
      created = createdRows.length;

      // 2) Stock inicial como compra (mantiene costo promedio e historial)
      const moves = createdRows.filter((r) => r.item.stock > 0).map((r) => ({
        business_id: business.id, product_id: r.id, type: 'compra', quantity: r.item.stock,
        unit_price: Number(r.unit_cost) || 0, note: 'Stock inicial (importación)', source: 'web', created_by: userId,
      }));
      for (let i = 0; i < moves.length; i += CHUNK) {
        setProgress(`Cargando stock inicial… ${Math.min(i + CHUNK, moves.length)} de ${moves.length}`);
        const part = moves.slice(i, i + CHUNK);
        const { error: err } = await supabase.from('movements').insert(part);
        if (!err) { stocked += part.length; continue; }
        for (const m of part) {
          const one = await supabase.from('movements').insert(m);
          if (one.error) {
            const r = createdRows.find((x) => x.id === m.product_id);
            failed.push({ line: r?.item.line, name: r?.name, error: `Se creó, pero no se cargó el stock: ${friendly(one.error)}` });
          } else stocked += 1;
        }
      }

      // 3) Existentes: se actualizan datos y precios, no el stock
      let n = 0;
      for (const it of plan.toUpdate) {
        n += 1;
        if (n % 20 === 0) setProgress(`Actualizando… ${n} de ${plan.toUpdate.length}`);
        if (!Object.keys(it.fields).length) continue;
        const { error: err } = await supabase.from('products').update(it.fields).eq('id', it.id);
        if (err) failed.push({ line: it.line, name: it.name, error: friendly(err) });
        else updated += 1;
      }
      setResult({ created, updated, stocked, failed: [...plan.errors, ...failed] });
      setPlan(null);
      onDone?.();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false); setProgress('');
    }
  }

  const sample = plan ? [...plan.toCreate, ...plan.toUpdate].sort((a, b) => a.line - b.line).slice(0, 8) : [];

  return (
    <div className="form">
      {!plan && !result && (
        <>
          <p className="muted">Subí una planilla de Excel (.xlsx) o CSV con tus productos. La primera fila tiene que tener los títulos; sólo <b>Nombre</b> es obligatorio. También reconoce Código, Código de barras, Categoría, Marca, Costo, Precio, Stock, Stock mínimo, Unidad y Descripción.</p>
          <p className="muted small">Si un producto ya existe (mismo nombre) se actualizan sus precios y datos; el stock no se toca. Los nuevos entran con su stock inicial.</p>
          <div className="btn-group">
            <label className="btn primary">
              {busy ? 'Leyendo…' : 'Elegir archivo'}
              <input type="file" accept=".xlsx,.csv,.txt,.tsv" hidden onChange={onFile} disabled={busy} />
            </label>
            <button type="button" className="btn ghost" onClick={() => downloadText('plantilla-productos.csv', productsToCsv(TEMPLATE_ROWS))}>Descargar plantilla</button>
          </div>
        </>
      )}

      {plan && (
        <>
          <p><b>{plan.fileName}</b>: {plan.toCreate.length} nuevos, {plan.toUpdate.length} para actualizar{plan.errors.length ? `, ${plan.errors.length} con problemas (se saltean)` : ''}.</p>
          {sample.length > 0 && (
            <div className="table-wrap">
              <table className="table compact">
                <thead><tr><th>Fila</th><th>Nombre</th><th className="r">Costo</th><th className="r">Precio</th><th className="r">Stock</th><th /></tr></thead>
                <tbody>
                  {sample.map((it) => (
                    <tr key={it.line}>
                      <td className="muted">{it.line}</td><td>{it.name}</td>
                      <td className="r">{it.fields.unit_cost !== undefined ? money(it.fields.unit_cost, business.currency) : ''}</td>
                      <td className="r">{it.fields.sale_price !== undefined ? money(it.fields.sale_price, business.currency) : ''}</td>
                      <td className="r">{it.id ? <span className="muted small">no cambia</span> : it.stock ? num(it.stock) : ''}</td>
                      <td>{it.id ? <span className="badge yellow">actualiza</span> : <span className="badge green">nuevo</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Problems list={plan.errors} />
          <div className="btn-group">
            <button type="button" className="btn primary" disabled={busy || !(plan.toCreate.length + plan.toUpdate.length)} onClick={run}>
              {busy ? progress || 'Importando…' : `Importar ${plan.toCreate.length + plan.toUpdate.length} productos`}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setPlan(null)}>Elegir otro archivo</button>
          </div>
        </>
      )}

      {result && (
        <>
          <div className="notice">Listo ✓ {result.created} productos nuevos{result.stocked ? ` (${result.stocked} con stock inicial)` : ''} y {result.updated} actualizados.</div>
          <Problems list={result.failed} />
          <div className="btn-group"><button type="button" className="btn ghost" onClick={() => setResult(null)}>Importar otra planilla</button></div>
        </>
      )}
      {error && <div className="alert">{error}</div>}
    </div>
  );
}

function Problems({ list }) {
  if (!list?.length) return null;
  return (
    <details className="card" open={list.length <= 5}>
      <summary><b>{list.length} filas con problemas</b></summary>
      <ul className="small">
        {list.slice(0, 100).map((e, i) => <li key={i}>Fila {e.line}{e.name ? ` (${e.name})` : ''}: {e.error}</li>)}
        {list.length > 100 && <li>…y {list.length - 100} más</li>}
      </ul>
    </details>
  );
}

function friendly(err) {
  const m = err?.message || String(err);
  if (err?.code === '23505') return 'Ya existe un producto con ese nombre';
  if (/column/.test(m)) return 'Falta actualizar la base: corré las migraciones en Supabase.';
  return m;
}
