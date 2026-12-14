import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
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
import { isStructured } from './lib/format.js';
import Plan from './pages/Plan.jsx';
import Picking from './pages/Picking.jsx';
import Positions from './pages/Positions.jsx';
import Tasks from './pages/Tasks.jsx';
import PriceUpdate from './pages/PriceUpdate.jsx';
import Landing from './pages/public/Landing.jsx';
import Baja from './pages/public/Baja.jsx';
import { Privacy, Terms } from './pages/public/Legal.jsx';

export default function App() {
  const [session, setSession] = useState(undefined);
  const { pathname: path } = useLocation();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <div className="center muted">Cargando…</div>;

  // Páginas públicas: se ven con o sin sesión (el botón de baja no puede pedir login)
  if (path.startsWith('/terminos')) return <Terms loggedIn={Boolean(session)} />;
  if (path.startsWith('/privacidad')) return <Privacy loggedIn={Boolean(session)} />;
  if (path.startsWith('/baja')) return <Baja session={session} />;
  if (!session) return path === '/' ? <Landing /> : <Login />;

  // Consentimiento OAuth (ChatGPT y otros conectores): va antes del negocio para no perder la URL
  if (path.startsWith('/oauth/consent')) return <OAuthConsent />;

  return (
    <BusinessProvider session={session}>
      <Shell />
    </BusinessProvider>
  );
}

/** Pantallas disponibles según rol y módulos (el menú usa la misma lista).
 *  Cada rol abre en su trabajo: el dueño en Inicio, el vendedor en Vender,
 *  el encargado y el operario en Tareas, el administrador en Administración. */
export function screens({ business, can, hasModule, hasDepot, isOperario, isPlatformAdmin, role }) {
  const s = [];
  const add = (x) => s.push(x);
  const reception = hasModule('recepciones');
  if (can('ver_costos')) add({ path: '/inicio', label: 'Inicio', icon: '📊', element: <Dashboard /> });
  if (hasDepot && can('deposito')) add({ path: '/tareas', label: isOperario ? 'Mis tareas' : 'Tablero', icon: isOperario ? '✅' : '🗂️', element: <Tasks /> });
  if (isPlatformAdmin) add({ path: '/admin', label: 'Administración', icon: '🛡️', element: <Admin /> });

  // Módulos grandes con submódulos (ver GROUPS en lib/format.js). Cada pantalla sigue
  // apareciendo sólo si el rubro tiene el módulo prendido y el rol tiene el permiso.
  const ubic = hasModule('ubicaciones');
  const depoAdmin = ubic && can('configurar_deposito');
  const mover = ubic && (can('configurar_deposito') || (can('deposito') && can('tarea_mover')));

  // ── Ventas: mostrador (no existe en los rubros estructurados: ahí todo sale por pedido) ──
  if (can('vender') && !isStructured(business)) add({ group: 'ventas', path: '/vender', label: 'Vender', icon: '🛒', element: <Sell /> });

  // ── Recepción: lo que llega al negocio ─────────────────────────────
  if (can('reponer') && hasModule('reposicion') && (!isOperario || can('tarea_recibir'))) {
    if (reception) add({ group: 'recepcion', path: '/recepcion', label: 'Recibir mercadería', icon: '📥', element: <Replenish /> });
    else add({ group: 'recepcion', path: '/compras', label: 'Compras', icon: '🚚', element: <Replenish /> });
  }

  // ── Preparación: pedido → picking → despacho ───────────────────────
  if (hasModule('pedidos') && can('pedidos')) add({ group: 'preparacion', path: '/pedidos', label: 'Pedidos', icon: '📋', element: <Orders /> });
  if (hasModule('pedidos') && can('deposito') && can('tarea_preparar')) add({ group: 'preparacion', path: '/picking', label: 'Picking', icon: '🧭', element: <Picking /> });

  // ── Depósito: guardar, mover, contar y el mapa de posiciones ───────
  if (mover) add({ group: 'deposito', path: '/mover', label: 'Guardar y mover', icon: '📷', element: <Positions view="mover" /> });
  if (hasModule('auditoria') && (can('ajustar') || (can('deposito') && can('tarea_contar')))) add({ group: 'deposito', path: '/conteos', label: 'Conteos', icon: '🔢', element: <Counts /> });
  if (depoAdmin) add({ group: 'deposito', path: '/posiciones', label: 'Posiciones', icon: '🏷️', element: <Positions view="posiciones" /> });
  // Link viejo: el operario que tenía /posiciones guardado cae en Guardar y mover
  else if (mover) add({ path: '/posiciones', label: 'Posiciones', icon: '🏷️', element: <Navigate to="/mover" replace />, hidden: true });
  if (depoAdmin) add({ group: 'deposito', path: '/reglas', label: 'Reglas del depósito', icon: '⚙️', element: <Positions view="reglas" /> });

  // ── Consultas: qué hay y qué pasó (sólo lectura) ────────────────────
  if (ubic || hasModule('lotes') || hasModule('series')) add({ group: 'consultas', path: '/existencias', label: 'Existencias', icon: '🏬', element: <Stock /> });
  if (can('ver_costos')) add({ group: 'consultas', path: '/movimientos', label: 'Movimientos', icon: '🧾', element: <Movements /> });
  if (hasModule('auditoria') && can('ver_costos')) add({ group: 'consultas', path: '/auditoria', label: 'Auditoría', icon: '🕵️', element: <Audit /> });

  // ── Administración: datos maestros y configuración ─────────────────
  // El operario busca desde Existencias o sus tareas: Productos queda accesible pero fuera del menú
  add({ group: 'admin', path: '/productos', label: 'Productos', icon: '📦', element: <Products />, hidden: isOperario });
  // Remarcador con IA: lista del proveedor → precios nuevos (sólo quien ve costos y edita productos)
  if (can('ver_costos') && can('productos')) add({ group: 'admin', path: '/precios', label: 'Actualizar precios', icon: '💲', element: <PriceUpdate /> });
  // Todos entran a /configuracion (Mi cuenta, Telegram); en el menú sólo quien configura algo
  add({ group: 'admin', path: '/configuracion', label: 'Configuración', icon: '🛠️', element: <Settings />, settings: true, hidden: !(can('configurar') || can('usuarios')) });
  if (hasModule('notificaciones')) add({ path: '/avisos', label: 'Avisos', icon: '🔔', element: <Notifications />, hidden: true });
  if (can('configurar')) add({ path: '/plan', label: 'Plan', icon: '💳', element: <Plan />, hidden: true });

  // Pantalla de inicio de cada rol
  const homeFor = isPlatformAdmin ? '/admin'
    : role === 'vendedor' ? (isStructured(business) ? '/pedidos' : '/vender')
    : (role === 'deposito' || role === 'encargado') ? '/tareas'
    : '/inicio';
  const home = s.find((x) => x.path === homeFor) || s.find((x) => !x.hidden) || s[0];
  return { list: s, home: home.path };
}

function Shell() {
  const ctx = useBusiness();
  const { business, access, loading, error } = ctx;
  if (loading) return <div className="center muted">Cargando negocio…</div>;
  if (error && !business) return <div className="center"><div className="alert">{error}</div></div>;
  if (!business) {
    // El administrador sin negocio propio igual puede entrar a Administración
    if (ctx.isPlatformAdmin && !window.location.pathname.startsWith('/nuevo')) {
      return (
        <div className="main">
          <div className="row-inline" style={{ justifyContent: 'flex-end' }}><a className="btn ghost small" href="/nuevo">Crear mi negocio</a></div>
          <Admin />
        </div>
      );
    }
    return <Onboarding />;
  }
  if (!access) return <div className="center muted">Cargando permisos…</div>;

  const { list, home } = screens(ctx);
  return (
    <Routes>
      <Route element={<Layout screens={list} />}>
        <Route index element={<Navigate to={home} replace />} />
        {list.map((s) => <Route key={s.path} path={s.path} element={s.element} />)}
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
