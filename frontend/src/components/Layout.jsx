import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { ROLES } from '../lib/format.js';
import Assistant from './Assistant.jsx';

export default function Layout({ screens }) {
  const { business, businesses, session, role, hasModule, switchBusiness, access } = useBusiness();
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const nav = screens.filter((s) => !s.hidden);
  const assistant = hasModule('asistente');
  const alerts = hasModule('notificaciones');

  const loadUnread = useCallback(async () => {
    if (!alerts) return;
    const { count } = await supabase.from('notifications').select('id', { count: 'exact', head: true })
      .eq('business_id', business.id).is('read_at', null);
    setUnread(count || 0);
  }, [alerts, business.id]);

  useEffect(() => {
    loadUnread();
    if (!alerts) return undefined;
    const ch = supabase.channel(`avisos-${business.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `business_id=eq.${business.id}` }, loadUnread)
      .subscribe();
    window.addEventListener('stockfacil:avisos', loadUnread);
    return () => { supabase.removeChannel(ch); window.removeEventListener('stockfacil:avisos', loadUnread); };
  }, [alerts, business.id, loadUnread]);

  const item = (n) => (
    <NavLink key={n.path} to={n.path} end={n.path === '/'} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
      <span className="nav-icon">{n.icon}</span><span className="nav-label">{n.label}</span>
    </NavLink>
  );
  const last = nav[nav.length - 1]; // Ajustes va al final, después del asistente

  return (
    <div className={`app${chatOpen ? ' chat-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand"><span>📦</span> StockFácil</div>
        {businesses.length > 1 ? (
          <select className="biz-switch" value={business.id} onChange={(e) => switchBusiness(e.target.value)} title="Cambiar de negocio">
            {businesses.map((m) => <option key={m.business.id} value={m.business.id}>{m.business.name}</option>)}
          </select>
        ) : <div className="biz-name" title={business.name}>{business.name}</div>}
        <div className="biz-role muted small">{ROLES[role] || role}{business.plan === 'industrial' ? ' · Industrial' : ''}</div>
        <nav>
          {nav.slice(0, -1).map(item)}
          {alerts && (
            <NavLink to="/avisos" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
              <span className="nav-icon">🔔{unread > 0 && <span className="dot">{unread > 9 ? '9+' : unread}</span>}</span><span className="nav-label">Avisos</span>
            </NavLink>
          )}
          {assistant && (
            <button className={`nav-item nav-assistant${chatOpen ? ' active' : ''}`} onClick={() => setChatOpen((o) => !o)}>
              <span className="nav-icon">✨</span><span className="nav-label">Asistente</span>
            </button>
          )}
          {item(last)}
        </nav>
        <div className="sidebar-foot">
          <div className="muted small ellipsis">{session.user.email}</div>
          <Link className="btn ghost small" to="/configuracion">Mi cuenta</Link>
          <button className="btn ghost small" onClick={() => supabase.auth.signOut()}>Cerrar sesión</button>
        </div>
      </aside>
      <main className="main">
        {access?.active === false && (
          <div className="disabled-banner" role="alert">
            ⛔ La tienda está desactivada{access.disabled_reason ? ` (${access.disabled_reason})` : ''}. Podés ver tus datos, pero no vender ni cargar nada. Contactá a StockFácil para reactivarla.
          </div>
        )}
        <Outlet />
      </main>

      {assistant && !chatOpen && (
        <button className="fab" onClick={() => setChatOpen(true)} title="Abrir asistente">✨<span>Asistente</span></button>
      )}
      {assistant && <Assistant open={chatOpen} onClose={() => setChatOpen(false)} />}
    </div>
  );
}
