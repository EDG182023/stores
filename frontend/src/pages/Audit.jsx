import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { dateTime, ROLES } from '../lib/format.js';
import {
  AUDIT_TABLES, AUDIT_ACTIONS, AUDIT_SOURCES, auditFields, auditRefs, auditTitle, auditWho, auditChangesLine,
  fieldLabel, fieldValue,
} from '../lib/audit.js';

const PAGE = 100;
const byId = (list, key = 'id') => Object.fromEntries((list || []).map((x) => [x[key], x]));

/** Busca los nombres de productos, ubicaciones y comprobantes que aparecen en los registros */
async function loadLookups(businessId, rows) {
  const ids = auditRefs(rows);
  const q = (table, cols, list) => (list.length
    ? supabase.from(table).select(cols).eq('business_id', businessId).in('id', list.slice(0, 300)).then((r) => r.data || [])
    : Promise.resolve([]));
  const movs = await q('movements', 'id, product_id, type', ids.movements);
  const prodIds = [...new Set([...ids.products, ...movs.map((m) => m.product_id).filter(Boolean)])];
  const [products, locations, documents] = await Promise.all([
    q('products', 'id, name, sku, unit', prodIds),
    q('locations', 'id, code, name, zone, kind', ids.locations),
    q('documents', 'id, type, number, status, party', ids.documents),
  ]);
  return { products: byId(products), locations: byId(locations), documents: byId(documents), movements: byId(movs) };
}

/** Registro de quién cambió qué y cuándo (sólo el dueño) */
export default function Audit() {
  const { business } = useBusiness();
  const currency = business.currency || 'ARS';
  const [rows, setRows] = useState(null);
  const [members, setMembers] = useState({});
  const [refs, setRefs] = useState({});
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(() => new Set());
  const [f, setF] = useState({ table: '', action: '', who: '', from: '', to: '', text: '' });
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  useEffect(() => {
    supabase.from('business_members').select('user_id, email, name, role').eq('business_id', business.id)
      .then(({ data }) => setMembers(byId(data, 'user_id')));
  }, [business.id]);

  const load = useCallback(async () => {
    const build = (detailed) => {
      let q = supabase.from('audit_log').select('*').eq('business_id', business.id).order('id', { ascending: false }).limit(limit);
      if (f.table) q = q.eq('table_name', f.table);
      if (f.action) q = q.eq('action', f.action);
      if (f.from) q = q.gte('created_at', new Date(`${f.from}T00:00:00`).toISOString());
      if (f.to) q = q.lt('created_at', new Date(new Date(`${f.to}T00:00:00`).getTime() + 86400000).toISOString());
      if (f.who && detailed) {
        if (['asistente', 'telegram', 'sistema'].includes(f.who)) q = q.eq('source', f.who);
        else q = q.or(`user_id.eq.${f.who},on_behalf_of.eq.${f.who},actor.eq.${f.who}`);
      } else if (f.who && !['asistente', 'telegram', 'sistema'].includes(f.who)) {
        q = q.or(`user_id.eq.${f.who},actor.eq.${f.who}`);
      }
      return q;
    };
    // Si la base todavía no tiene la migración 010 (columnas source / on_behalf_of), filtra sin ellas
    let { data, error } = await build(true);
    if (error) ({ data } = await build(false));
    const list = data || [];
    setRows(list);
    setRefs(await loadLookups(business.id, list));
  }, [business.id, limit, f.table, f.action, f.who, f.from, f.to]);
  useEffect(() => { load(); }, [load]);

  const L = useMemo(() => ({ ...refs, members }), [refs, members]);

  const view = useMemo(() => (rows || []).map((r) => {
    const who = auditWho(r, L);
    return { r, who, title: auditTitle(r, L, currency), line: auditChangesLine(r, L, currency) };
  }).filter((x) => {
    // Sin la migración 010, "Asistente / Telegram / Sistema" se filtran acá
    if (['asistente', 'telegram', 'sistema'].includes(f.who) && x.who.kind !== f.who) return false;
    if (!f.text.trim()) return true;
    const t = f.text.trim().toLowerCase();
    return [x.title, x.line, x.who.name, x.who.sub].some((s) => String(s || '').toLowerCase().includes(t));
  }), [rows, L, currency, f.who, f.text]);

  const toggle = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const filtered = Object.entries(f).some(([, v]) => v);

  function exportCsv() {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Fecha', 'Quién', 'Detalle de quién', 'Módulo', 'Acción', 'Qué pasó', 'Cambios'].map(esc).join(';')];
    for (const x of view) {
      lines.push([dateTime(x.r.created_at), x.who.name, x.who.sub, AUDIT_TABLES[x.r.table_name]?.label || x.r.table_name,
        AUDIT_ACTIONS[x.r.action]?.label || x.r.action, x.title, x.line].map(esc).join(';'));
    }
    const url = URL.createObjectURL(new Blob([`﻿${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `auditoria-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Auditoría</h1>
          <p className="muted">Quién cambió qué, cuándo y desde dónde. Tocá una fila para ver todos los datos.</p>
        </div>
        <button className="btn ghost" onClick={exportCsv} disabled={!view.length}>⬇️ Exportar</button>
      </header>

      <div className="card audit-filters">
        <label><span className="audit-lbl">Módulo</span>
          <select value={f.table} onChange={set('table')}>
            <option value="">Todos</option>
            {Object.entries(AUDIT_TABLES).map(([k, t]) => <option key={k} value={k}>{t.icon} {t.label}</option>)}
          </select>
        </label>
        <label><span className="audit-lbl">Acción</span>
          <select value={f.action} onChange={set('action')}>
            <option value="">Todas</option>
            {Object.entries(AUDIT_ACTIONS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
          </select>
        </label>
        <label><span className="audit-lbl">Quién</span>
          <select value={f.who} onChange={set('who')}>
            <option value="">Todos</option>
            {Object.values(members).map((m) => <option key={m.user_id} value={m.user_id}>{m.name || m.email} ({ROLES[m.role] || m.role})</option>)}
            <option value="asistente">🤖 Asistente IA</option>
            <option value="telegram">💬 Telegram</option>
            <option value="sistema">⚙️ Sistema</option>
          </select>
        </label>
        <label><span className="audit-lbl">Desde</span><input type="date" value={f.from} onChange={set('from')} /></label>
        <label><span className="audit-lbl">Hasta</span><input type="date" value={f.to} onChange={set('to')} /></label>
        <label className="audit-search"><span className="audit-lbl">Buscar</span>
          <input type="search" placeholder="Producto, ubicación, email…" value={f.text} onChange={set('text')} />
        </label>
        {filtered && <button className="btn ghost small" onClick={() => setF({ table: '', action: '', who: '', from: '', to: '', text: '' })}>Limpiar</button>}
      </div>

      <div className="card no-pad">
        {!rows ? <p className="empty muted">Cargando…</p> : view.length === 0 ? <p className="empty muted">Sin registros{filtered ? ' con esos filtros' : ''}.</p> : (
          <div className="table-wrap">
            <table className="table audit-table">
              <thead><tr><th>Fecha</th><th>Quién</th><th>Módulo</th><th>Qué pasó</th><th /></tr></thead>
              <tbody>
                {view.map(({ r, who, title, line }) => {
                  const t = AUDIT_TABLES[r.table_name];
                  const act = AUDIT_ACTIONS[r.action] || { label: r.action, cls: 'gray' };
                  const isOpen = open.has(r.id);
                  return (
                    <Fragment key={r.id}>
                      <tr className="clickable" onClick={() => toggle(r.id)} aria-expanded={isOpen}>
                        <td className="nowrap small">{dateTime(r.created_at)}</td>
                        <td>
                          <div className="strong">{who.icon} {who.name}</div>
                          {who.sub && <div className="muted small">{who.sub}</div>}
                        </td>
                        <td className="nowrap">
                          <div>{t ? `${t.icon} ${t.label}` : r.table_name}</div>
                          <span className={`badge ${act.cls}`}>{act.label}</span>
                        </td>
                        <td>
                          <div>{title}</div>
                          {line && <div className="muted small">{line}</div>}
                        </td>
                        <td className="muted">{isOpen ? '▾' : '▸'}</td>
                      </tr>
                      {isOpen && (
                        <tr className="audit-detail">
                          <td colSpan={5}><AuditDetail r={r} who={who} L={L} currency={currency} /></td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {rows && rows.length >= limit && <button className="btn ghost" onClick={() => setLimit(limit + PAGE)}>Ver más</button>}
    </div>
  );
}

function AuditDetail({ r, who, L, currency }) {
  const fields = auditFields(r);
  const fv = (k, v) => fieldValue(k, v, { L, table: r.table_name, currency });
  return (
    <div className="audit-box">
      <div className="audit-meta small">
        <span><b>Fecha exacta:</b> {new Date(r.created_at).toLocaleString('es-AR', { dateStyle: 'full', timeStyle: 'medium' })}</span>
        <span><b>Hecho por:</b> {who.name}{who.sub ? ` · ${who.sub}` : ''}</span>
        {r.source && <span><b>Canal:</b> {AUDIT_SOURCES[r.source] || r.source}{r.via ? ` (vía ${r.via === 'telegram' ? 'Telegram' : 'panel web'})` : ''}</span>}
        <span className="muted"><b>Registro:</b> #{r.id}{r.row_id ? ` · id ${r.row_id}` : ''}</span>
      </div>
      {fields.length === 0 ? <p className="muted small">Sin datos guardados.</p> : (
        <table className="table compact">
          <thead>
            {r.action === 'update'
              ? <tr><th>Campo</th><th>Antes</th><th>Después</th></tr>
              : <tr><th>Campo</th><th>{r.action === 'delete' ? 'Valor al borrarse' : 'Valor cargado'}</th></tr>}
          </thead>
          <tbody>
            {fields.map((x) => (
              <tr key={x.key}>
                <td className="nowrap muted">{fieldLabel(x.key)}</td>
                {r.action === 'update' ? (
                  <>
                    <td className="audit-before">{fv(x.key, x.before)}</td>
                    <td className="audit-after">{fv(x.key, x.after)}</td>
                  </>
                ) : <td>{fv(x.key, x.value)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
