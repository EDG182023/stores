import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { supabase } from './lib/supabase.js';
import { BusinessProvider, useBusiness } from './lib/BusinessContext.jsx';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import Onboarding from './pages/Onboarding.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Products from './pages/Products.jsx';
import Movements from './pages/Movements.jsx';
import Settings from './pages/Settings.jsx';
import Sell from './pages/Sell.jsx';
import Replenish from './pages/Replenish.jsx';
import Stock from './pages/Stock.jsx';
import Orders from './pages/Orders.jsx';
import Counts from './pages/Counts.jsx';
import Audit from './pages/Audit.jsx';
import Notifications from './pages/Notifications.jsx';
import OAuthConsent from './pages/OAuthConsent.jsx';
import Admin from './pages/Admin.jsx';
import Plan from './pages/Plan.jsx';
import Picking from './pages/Picking.jsx';
import Positions from './pages/Positions.jsx';

export default function App() {
  const [session, setSession] = useState(undefined);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <div className="center muted">Cargando…</div>;
  if (!session) return <Login />;

  // Consentimiento OAuth (ChatGPT y otros conectores): va antes del negocio para no perder la URL
  if (window.location.pathname.startsWith('/oauth/consent')) return <OAuthConsent />;

  return (
    <BusinessProvider session={session}>
      <Shell />
    </BusinessProvider>
  );
}

/** Pantallas disponibles según rol y módulos (el menú usa la misma lista) */
export function screens({ can, hasModule, isPlatformAdmin }) {
  const s = [];
  if (can('ver_costos')) s.push({ path: '/', label: 'Dashboard', icon: '📊', element: <Dashboard /> });
  if (can('vender')) s.push({ path: '/vender', label: 'Vender', icon: '🛒', element: <Sell /> });
  s.push({ path: '/productos', label: 'Productos', icon: '📦', element: <Products /> });
  if (can('reponer') && hasModule('reposicion')) s.push({ path: '/reponer', label: hasModule('recepciones') ? 'Recepción' : 'Reponer', icon: '🚚', element: <Replenish /> });
  if (hasModule('pedidos') && (can('pedidos') || can('deposito'))) s.push({ path: '/pedidos', label: 'Pedidos', icon: '📋', element: <Orders /> });
  if (hasModule('pedidos') && (can('deposito') || can('pedidos'))) s.push({ path: '/picking', label: 'Picking', icon: '🧭', element: <Picking /> });
  if (hasModule('ubicaciones') || hasModule('lotes') || hasModule('series')) s.push({ path: '/existencias', label: 'Existencias', icon: '🏬', element: <Stock /> });
  if (hasModule('ubicaciones') && (can('configurar') || can('deposito'))) s.push({ path: '/posiciones', label: 'Posiciones', icon: '🏷️', element: <Positions /> });
  if (hasModule('auditoria') && (can('deposito') || can('ajustar'))) s.push({ path: '/conteos', label: 'Conteos', icon: '🔢', element: <Counts /> });
  if (can('ver_costos')) s.push({ path: '/movimientos', label: 'Movimientos', icon: '🧾', element: <Movements /> });
  if (hasModule('auditoria') && can('ver_costos')) s.push({ path: '/auditoria', label: 'Auditoría', icon: '🕵️', element: <Audit /> });
  if (hasModule('notificaciones')) s.push({ path: '/avisos', label: 'Avisos', icon: '🔔', element: <Notifications />, hidden: true });
  if (isPlatformAdmin) s.push({ path: '/admin', label: 'Administración', icon: '🛡️', element: <Admin /> });
  if (can('configurar')) s.push({ path: '/plan', label: 'Plan', icon: '💳', element: <Plan />, hidden: true });
  s.push({ path: '/configuracion', label: 'Ajustes', icon: '⚙️', element: <Settings /> });
  return s;
}

function Shell() {
  const ctx = useBusiness();
  const { business, access, loading, error } = ctx;
  if (loading) return <div className="center muted">Cargando negocio…</div>;
  if (error && !business) return <div className="center"><div className="alert">{error}</div></div>;
  if (!business) {
    // El administrador sin negocio propio igual puede entrar a Administración
    if (ctx.isPlatformAdmin && window.location.pathname.startsWith('/admin')) return <div className="main"><Admin /></div>;
    return <Onboarding />;
  }
  if (!access) return <div className="center muted">Cargando permisos…</div>;

  const list = screens(ctx);
  const home = list[0].path;
  return (
    <Routes>
      <Route element={<Layout screens={list} />}>
        {list.map((s) => <Route key={s.path} path={s.path} element={s.element} />)}
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
