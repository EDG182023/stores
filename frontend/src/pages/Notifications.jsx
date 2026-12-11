import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { dateTime } from '../lib/format.js';

const ICON = { stock_bajo: '⚠️', vencimiento: '⏰', pedido_demorado: '📦', conteo: '📋' };

export default function Notifications() {
  const { business } = useBusiness();
  const [rows, setRows] = useState([]);
  const load = useCallback(async () => {
    await supabase.rpc('refresh_notifications', { p_business: business.id });
    const { data } = await supabase.from('notifications').select('*').eq('business_id', business.id)
      .order('created_at', { ascending: false }).limit(100);
    setRows(data || []);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);

  async function markAll() {
    await supabase.from('notifications').update({ read_at: new Date().toISOString() })
      .eq('business_id', business.id).is('read_at', null);
    window.dispatchEvent(new Event('stockfacil:avisos'));
    load();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Avisos</h1><p className="muted">Stock bajo, vencimientos, pedidos demorados y conteos. Al dueño también le llegan por Telegram.</p></div>
        <button className="btn ghost" onClick={markAll}>Marcar todo como leído</button>
      </header>
      <div className="card no-pad">
        {rows.length === 0 ? <p className="empty muted">Sin avisos. 👌</p> : (
          <ul className="list" style={{ padding: 12 }}>
            {rows.map((n) => (
              <li key={n.id} className={n.read_at ? 'muted' : ''}>
                <span>{ICON[n.kind] || '🔔'} <b>{n.title}</b>{n.body ? ` · ${n.body}` : ''}</span>
                <span className="small nowrap">{dateTime(n.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
