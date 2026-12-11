import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { dateTime } from '../lib/format.js';

const TABLES = { products: 'Productos', movements: 'Movimientos', documents: 'Documentos', business_members: 'Usuarios', locations: 'Ubicaciones', businesses: 'Negocio', business_invites: 'Invitaciones' };
const ACTIONS = { insert: 'alta', update: 'cambio', delete: 'baja' };
const fmt = (v) => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Registro de quién cambió qué y cuándo (sólo el dueño) */
export default function Audit() {
  const { business } = useBusiness();
  const [rows, setRows] = useState([]);
  const [members, setMembers] = useState({});
  const [table, setTable] = useState('');
  const [limit, setLimit] = useState(100);

  const load = useCallback(async () => {
    let q = supabase.from('audit_log').select('*').eq('business_id', business.id).order('id', { ascending: false }).limit(limit);
    if (table) q = q.eq('table_name', table);
    const [{ data }, { data: m }] = await Promise.all([q, supabase.from('business_members').select('user_id, email, name').eq('business_id', business.id)]);
    setRows(data || []);
    setMembers(Object.fromEntries((m || []).map((x) => [x.user_id, x.name || x.email])));
  }, [business.id, table, limit]);
  useEffect(() => { load(); }, [load]);

  const who = (r) => members[r.user_id] || members[r.actor] || (r.actor && /^\d+$/.test(r.actor) ? 'Telegram' : r.actor) || (r.user_id ? 'Usuario' : 'Sistema / bot');
  const summary = (r) => {
    const c = r.changes || {};
    if (r.action === 'update') return Object.entries(c).map(([k, v]) => `${k}: ${fmt(v.antes)} → ${fmt(v.despues)}`).join(' · ');
    return [c.name, c.product_name, c.type, c.code, c.email, c.role, c.quantity !== undefined ? `cant. ${c.quantity}` : null, c.number ? `#${c.number}` : null, c.status]
      .filter(Boolean).join(' · ');
  };

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Auditoría</h1><p className="muted">Quién cambió qué y cuándo.</p></div>
        <select value={table} onChange={(e) => setTable(e.target.value)} aria-label="Filtrar">
          <option value="">Todo</option>
          {Object.entries(TABLES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </header>
      <div className="card no-pad">
        {rows.length === 0 ? <p className="empty muted">Sin registros.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Fecha</th><th>Quién</th><th>Qué</th><th>Detalle</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{dateTime(r.created_at)}</td>
                    <td>{who(r)}</td>
                    <td className="nowrap">{TABLES[r.table_name] || r.table_name} · {ACTIONS[r.action] || r.action}</td>
                    <td className="small">{summary(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {rows.length >= limit && <button className="btn ghost" onClick={() => setLimit(limit + 100)}>Ver más</button>}
    </div>
  );
}
