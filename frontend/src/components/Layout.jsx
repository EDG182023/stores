import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { GROUPS, ROLES } from '../lib/format.js';
import Assistant from './Assistant.jsx';

export default function Layout({ screens }) {
  const { business, businesses, session, role, hasModule, switchBusiness, access, can } = useBusiness();
  const [chatOpen, setChatOpen] = useState(false);
  // En el celular el menú es un panel que se abre desde la izquierda
  const [menuOpen, setMenuOpen] = useState(false);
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

  // Aviso de prueba gratis o cuenta en solo lectura
  const [sub, setSub] = useState(null);
  useEffect(() => {
    supabase.from('subscriptions').select('status, trial_ends_at').eq('business_id', business.id).maybeSingle()
      .then(({ data }) => setSub(data || null), () => setSub(null));
  }, [business.id]);
  const trialDays = sub?.status === 'trial' && sub.trial_ends_at
    ? Math.ceil((new Date(`${sub.trial_ends_at}T23:59:59`) - new Date()) / 86400000) : null;

  const item = (n) => (
    <NavLink key={n.path} to={n.path} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
      <span className="nav-icon">{n.icon}</span><span className="nav-label">{n.label}</span>
    </NavLink>
  );
  // Arriba lo de cada rol (Inicio, Tareas, Administración); después los grupos.
  // Los títulos de grupo sólo se muestran si hay más de un grupo con pantallas.
  // Cada grupo es un módulo grande que se abre y se cierra; el que tiene la pantalla
  // actual queda siempre abierto. Lo que el usuario cerró se recuerda en este equipo.
  const top = nav.filter((n) => !n.group);
  const groups = GROUPS.map(([k, l, ic]) => [k, l, ic, nav.filter((n) => n.group === k)]).filter(([, , , items]) => items.length);
  const titled = groups.length > 1;
  const { pathname } = useLocation();
  useEffect(() => { setMenuOpen(false); }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  const email = session.user.email || '';
  const initial = (business.name || email || '?').trim().charAt(0).toUpperCase();
  const current = nav.find((n) => pathname.startsWith(n.path));
  const [closed, setClosed] = useState(() => {
    try { return JSON.parse(localStorage.getItem('stockfacil:menu-cerrado')) || []; } catch { return []; }
  });
  const toggleGroup = (k) => setClosed((c) => {
    const next = c.includes(k) ? c.filter((x) => x !== k) : [...c, k];
    try { localStorage.setItem('stockfacil:menu-cerrado', JSON.stringify(next)); } catch { /* sin almacenamiento */ }
    return next;
  });

  return (
    <div className={`app${chatOpen ? ' chat-open' : ''}${menuOpen ? ' menu-open' : ''}`}>
      <header className="mobile-top">
        <button type="button" className="menu-btn" aria-label="Abrir menú" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
          <span /><span /><span />
        </button>
        <div className="mobile-title">
          <span className="brand-mark" aria-hidden="true">📦</span>
          <span className="ellipsis">{current ? current.label : 'StockFácil'}</span>
        </div>
        {alerts && (
          <Link to="/avisos" className="mobile-bell" aria-label="Avisos">🔔{unread > 0 && <span className="dot">{unread > 9 ? '9+' : unread}</span>}</Link>
        )}
      </header>
      <div className="menu-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">📦</span> StockFácil
          <button type="button" className="menu-close" aria-label="Cerrar menú" onClick={() => setMenuOpen(false)}>✕</button>
        </div>
        <div className="biz-card">
          <span className="biz-avatar" aria-hidden="true">{initial}</span>
          <div className="biz-info">
            {businesses.length > 1 ? (
              <select className="biz-switch" value={business.id} onChange={(e) => switchBusiness(e.target.value)} title="Cambiar de negocio">
                {businesses.map((m) => <option key={m.business.id} value={m.business.id}>{m.business.name}</option>)}
              </select>
            ) : <div className="biz-name" title={business.name}>{business.name}</div>}
            <div className="biz-role"><span className="live-dot" />{ROLES[role] || role}{business.plan === 'industrial' ? ' · Industrial' : ''}</div>
          </div>
        </div>
        <nav className="side-nav">
          {top.map(item)}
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
          {groups.map(([k, l, ic, items]) => {
            const here = items.some((n) => pathname.startsWith(n.path));
            const open = !titled || here || !closed.includes(k);
            return (
              <div key={k} className={`nav-group${open ? ' open' : ''}${here ? ' here' : ''}`} role="group" aria-label={l}>
                {titled && (
                  <button type="button" className="nav-group-title" aria-expanded={open} onClick={() => !here && toggleGroup(k)}>
                    <span className="nav-icon">{ic}</span><span className="nav-label">{l}</span><span className="chev">{open ? '▾' : '▸'}</span>
                  </button>
                )}
                <div className="nav-sub">{items.map(item)}</div>
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <div className="foot-links">
            <Link className="foot-link" to="/configuracion?seccion=cuenta">👤 Mi cuenta</Link>
            {can('configurar') && <Link className="foot-link" to="/plan">💳 Plan y facturación</Link>}
          </div>
          <div className="user-card">
            <span className="user-avatar" aria-hidden="true">{(email.charAt(0) || '?').toUpperCase()}</span>
            <div className="user-info">
              <div className="ellipsis strong" title={email}>{email}</div>
              <div className="muted small">{ROLES[role] || role}</div>
            </div>
            <button className="icon-btn" title="Cerrar sesión" aria-label="Cerrar sesión" onClick={() => supabase.auth.signOut()}>⎋</button>
          </div>
          <div className="legal-links small">
            <Link to="/terminos">Términos</Link> · <Link to="/privacidad">Privacidad</Link> · <Link to="/baja">Botón de baja</Link>
          </div>
        </div>
      </aside>
      <main className="main">
        {access?.active === false ? (
          <div className="disabled-banner" role="alert">
            {/^(Pago|Prueba):/.test(access.disabled_reason || '') ? (
              <>🔒 La cuenta está en solo lectura ({access.disabled_reason.replace(/^(Pago|Prueba):\s*/, '')}). Podés ver tus datos, no se borró nada.
                {can('configurar') && <> <Link className="btn primary small" to="/plan">Elegir plan</Link></>}</>
            ) : (
              <>⛔ La tienda está desactivada{access.disabled_reason ? ` (${access.disabled_reason})` : ''}. Podés ver tus datos, pero no vender ni cargar nada. Contactá a StockFácil para reactivarla.</>
            )}
          </div>
        ) : trialDays !== null && trialDays <= 14 && (
          <div className="trial-bar">
            <span>🎁 Prueba gratis: {trialDays > 0 ? `te quedan ${trialDays} días` : 'termina hoy'}.</span>
            {can('configurar') && <Link className="btn primary small" to="/plan">Ver planes</Link>}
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
