import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { onDataChanged, rpc } from '../lib/api.js';
import Kpi from '../components/Kpi.jsx';

/** Mis tareas (operario) y Tablero del depósito (encargado y dueño).
 *  Botones grandes para lo que hay que hacer, y cuántas cosas esperan en cada uno. */
export default function Tasks() {
  const { business, can, hasModule, isOperario, session } = useBusiness();
  const navigate = useNavigate();
  const [t, setT] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const boss = can('configurar_deposito');

  const load = useCallback(async () => {
    try { setT(await rpc('my_tasks', { p_business: business.id })); } catch (e) { setMsg({ ok: false, text: e.message }); }
  }, [business.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  async function nextOrder() {
    setBusy(true); setMsg(null);
    try {
      const r = await rpc('take_next_order', { p_business: business.id });
      if (!r) { setMsg({ ok: true, text: 'No hay pedidos para preparar. 🎉' }); load(); return; }
      navigate(`/picking?pedido=${r.document_id}`);
    } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }
  async function release(id) {
    try { await rpc('release_order', { p_document: id }); load(); } catch (e) { setMsg({ ok: false, text: e.message }); }
  }

  const n = (k) => Number(t?.[k] || 0);
  const pick = hasModule('pedidos') && can('tarea_preparar');
  const receive = hasModule('reposicion') && can('reponer') && (!isOperario || can('tarea_recibir'));
  const count = hasModule('auditoria') && can('tarea_contar');
  const move = hasModule('ubicaciones') && can('tarea_mover');
  const mine = (t?.en_curso || []).filter((o) => o.picker_id === session.user.id);
  const enCurso = boss ? (t?.en_curso || []) : [];

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{isOperario ? 'Mis tareas' : 'Tablero del depósito'}</h1>
          <p className="muted">{isOperario ? 'Elegí qué vas a hacer. El sistema te guía paso a paso.' : 'Lo que espera en el depósito hoy y quién está preparando qué.'}</p>
        </div>
      </header>

      {!isOperario && t && (
        <section className="kpis">
          <Kpi label="Pedidos por preparar" value={n('por_preparar')} hint="sin nadie asignado" tone={n('por_preparar') ? 'yellow' : undefined} />
          <Kpi label="En preparación" value={(t.en_curso || []).length} hint="con responsable" />
          <Kpi label="Despachados hoy" value={n('despachados_hoy')} tone="green" />
          <Kpi label="Recepciones hoy" value={n('recibidas_hoy')} />
        </section>
      )}

      <div className="task-grid">
        {pick && (
          <button className="task-btn primary" onClick={nextOrder} disabled={busy}>
            <span className="t-icon">🧭</span>
            <span className="t-label">{n('mios') ? 'Seguir mi pedido' : 'Preparar pedido'}</span>
            <span className="t-count">{n('mios') ? `Tenés ${n('mios')} empezado${n('mios') > 1 ? 's' : ''}` : `${n('por_preparar')} esperando`}</span>
          </button>
        )}
        {receive && (
          <Link className="task-btn" to={hasModule('recepciones') ? '/recepcion' : '/compras'}>
            <span className="t-icon">📥</span><span className="t-label">Recibir</span>
            <span className="t-count">Escaneá lo que llegó; te digo dónde guardarlo</span>
          </Link>
        )}
        {count && (
          <Link className="task-btn" to="/conteos">
            <span className="t-icon">🔢</span><span className="t-label">Contar</span>
            <span className="t-count">{n('conteos_abiertos') ? `${n('conteos_abiertos')} conteo${n('conteos_abiertos') > 1 ? 's' : ''} abierto${n('conteos_abiertos') > 1 ? 's' : ''}` : 'Contá una posición o un producto'}</span>
          </Link>
        )}
        {move && (
          <Link className="task-btn" to="/mover">
            <span className="t-icon">↔️</span><span className="t-label">Mover</span>
            <span className="t-count">Escaneá la posición y mové mercadería</span>
          </Link>
        )}
        {(hasModule('ubicaciones') || hasModule('lotes') || hasModule('series')) && (
          <Link className="task-btn" to="/existencias">
            <span className="t-icon">🔎</span><span className="t-label">Buscar</span>
            <span className="t-count">Dónde está un producto y cuánto hay</span>
          </Link>
        )}
      </div>

      {!pick && !receive && !count && !move && (
        <p className="muted" style={{ marginTop: 12 }}>No tenés tareas asignadas todavía. Pedile al dueño que te las habilite en Configuración → Usuarios y roles.</p>
      )}

      {msg && <div className={msg.ok ? 'notice' : 'alert'} style={{ marginTop: 12 }}>{msg.text}</div>}

      {isOperario && mine.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Mis pedidos empezados</h3>
          <ul className="list">
            {mine.map((o) => (
              <li key={o.document_id}>
                <span>Pedido #{o.number}{o.party ? ` · ${o.party}` : ''}</span>
                <span className="row-inline">
                  <Link className="btn small blue" to={`/picking?pedido=${o.document_id}`}>Seguir</Link>
                  <button className="btn ghost small" onClick={() => release(o.document_id)}>Soltar</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {enCurso.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>En preparación</h3>
          <ul className="list">
            {enCurso.map((o) => (
              <li key={o.document_id}>
                <span>Pedido #{o.number}{o.party ? ` · ${o.party}` : ''} <span className="muted small">· {o.picker}</span></span>
                <span className="row-inline">
                  <Link className="btn small ghost" to={`/picking?pedido=${o.document_id}`}>Ver</Link>
                  <button className="btn ghost small" onClick={() => release(o.document_id)}>Soltar</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
