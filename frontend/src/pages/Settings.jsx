import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { BUSINESS_FIELDS } from '../lib/BusinessContext.jsx';
import { CURRENCIES, ROLES, TASKS, dateTime, money, dateOnly } from '../lib/format.js';
import { API_URL, rpc } from '../lib/api.js';
import Modal from '../components/Modal.jsx';
import { NewBusinessForm } from './Onboarding.jsx';
import { Link, useSearchParams } from 'react-router-dom';

const BOT = import.meta.env.VITE_TELEGRAM_BOT_USERNAME;

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = crypto.getRandomValues(new Uint32Array(8));
  return Array.from(arr, (n) => chars[n % chars.length]).join('');
}

export default function Settings() {
  const { business, setBusiness, can, role, businesses, switchBusiness, reload, session } = useBusiness();
  const owner = can('configurar');
  const [name, setName] = useState(business.name);
  const [currency, setCurrency] = useState(business.currency);
  const [saved, setSaved] = useState('');
  const [code, setCode] = useState(null);
  const [links, setLinks] = useState([]);
  const [error, setError] = useState('');
  const [newBiz, setNewBiz] = useState(false);
  // Secciones: antes todo iba en una sola página larga; ahora cada tema tiene la suya
  const sections = [
    ['negocio', '🏪 Negocio'],
    owner && ['modulos', '🧩 Rubro y módulos'],
    can('usuarios') && ['usuarios', '👥 Usuarios y roles'],
    owner && ['integraciones', '🔌 Integraciones'],
    ['cuenta', '📱 Mi cuenta y Telegram'],
  ].filter(Boolean);
  const [params, setParams] = useSearchParams();
  const asked = params.get('seccion');
  const sec = sections.some(([k]) => k === asked) ? asked : (owner ? 'negocio' : 'cuenta');
  const go = (k) => setParams(k === sections[0][0] ? {} : { seccion: k }, { replace: true });

  useEffect(() => { setName(business.name); setCurrency(business.currency); setCode(null); }, [business]);

  const loadLinks = useCallback(async () => {
    const { data } = await supabase.from('telegram_links').select('*').eq('business_id', business.id).order('created_at');
    setLinks(data || []);
  }, [business.id]);

  useEffect(() => { loadLinks(); }, [loadLinks]);

  // Mientras hay un código activo, revisa si ya se vinculó
  useEffect(() => {
    if (!code) return undefined;
    const t = setInterval(loadLinks, 4000);
    return () => clearInterval(t);
  }, [code, loadLinks]);

  async function saveBusiness(e) {
    e.preventDefault();
    const { data, error: err } = await supabase.from('businesses')
      .update({ name: name.trim(), currency }).eq('id', business.id).select(BUSINESS_FIELDS).single();
    if (err) return setError(err.message);
    setBusiness(data);
    setSaved('Guardado ✓');
    setTimeout(() => setSaved(''), 2000);
  }

  async function generateCode() {
    setError('');
    const c = randomCode();
    const { data, error: err } = await supabase.from('link_codes')
      .insert({ code: c, business_id: business.id, user_id: session.user.id }).select().single();
    if (err) return setError(err.message);
    setCode(data);
  }

  async function unlink(l) {
    if (!confirm('¿Desvincular este chat de Telegram?')) return;
    await supabase.from('telegram_links').delete().eq('chat_id', l.chat_id);
    loadLinks();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Configuración</h1><p className="muted">{business.name} · {ROLES[role] || role}</p></div>
        <button className="btn ghost small" onClick={() => supabase.auth.signOut()}>Cerrar sesión</button>
      </header>

      <div className="toolbar">
        <div className="segmented">{sections.map(([k, l]) => <button key={k} className={sec === k ? 'on' : ''} onClick={() => go(k)}>{l}</button>)}</div>
      </div>

      {sec === 'negocio' && (
          <div className="grid-2">
        <div className="card">
          <h3>🏪 Negocio</h3>
          {owner ? (
            <form className="form" onSubmit={saveBusiness}>
              <label>Nombre<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
              <label>Moneda
                <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <div className="row-inline">
                <button className="btn primary">Guardar</button>
                {saved && <span className="pos">{saved}</span>}
              </div>
            </form>
          ) : <p className="muted">Estás en <b>{business.name}</b> como {ROLES[role] || role}. Los datos del negocio los cambia el dueño.</p>}
          <h4>Mis negocios</h4>
          <ul className="list">
            {businesses.map((m) => (
              <li key={m.business.id}>
                <span>{m.business.name} <span className="muted small">· {ROLES[m.role] || m.role}</span></span>
                {m.business.id === business.id ? <span className="badge green">actual</span>
                  : <button className="btn ghost small" onClick={() => switchBusiness(m.business.id)}>Entrar</button>}
              </li>
            ))}
          </ul>
          <button className="btn ghost small" onClick={() => setNewBiz(true)}>+ Crear otro negocio</button>
        </div>
            {role === 'dueno' && <SubscriptionCard business={business} />}
          </div>
      )}
      {sec === 'modulos' && <ModulesCard />}
      {sec === 'usuarios' && <UsersCard />}
      {sec === 'integraciones' && <IntegrationCard business={business} />}
      {sec === 'cuenta' && (
        <div className="grid-2">
        <div className="card">
          <h3>📱 Vincular Telegram</h3>
          <p className="muted">Usá el bot con tu usuario: cada persona vincula su propio chat y el bot respeta su rol.</p>

          {code ? (
            <div className="code-box">
              <div className="muted small">Tu código (vence {dateTime(code.expires_at)})</div>
              <div className="code">{code.code}</div>
              {BOT ? (
                <a className="btn primary" href={`https://t.me/${BOT}?start=${code.code}`} target="_blank" rel="noreferrer">
                  Abrir @{BOT} y vincular
                </a>
              ) : null}
              <p className="small muted">O enviale al bot: <code>/vincular {code.code}</code></p>
            </div>
          ) : (
            <button className="btn primary" onClick={generateCode}>Generar código de vinculación</button>
          )}
          {error && <div className="alert">{error}</div>}

          <h4>{owner ? 'Chats vinculados' : 'Mis chats vinculados'}</h4>
          {links.length === 0 ? <p className="muted small">Ninguno todavía.</p> : (
            <ul className="list">
              {links.map((l) => (
                <li key={l.chat_id}>
                  <span>{l.first_name || 'Chat'} {l.username && <span className="muted">@{l.username}</span>}</span>
                  <button className="btn ghost small" onClick={() => unlink(l)}>Desvincular</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      <div className="card">
        <h3>💬 Comandos del bot</h3>
        <div className="cmd-grid">
          {can('vender') && <div><code>/venta Remera | 2</code><span>Usa el precio cargado (o agregá | precio)</span></div>}
          {can('vender') && <div><code>/hoy</code><span>Tus ventas de hoy</span></div>}
          {can('productos') && <div><code>/alta Remera | 10 | 5000 | 9500 | 3</code><span>Nombre | cantidad | costo | precio | stock mín.</span></div>}
          {can('reponer') && <div><code>/compra Remera | 20 | 4800</code><span>Reponer stock (actualiza costo promedio)</span></div>}
          {can('caja') && <div><code>/gasto 3500 | envío Andreani</code><span>Gastos del negocio</span></div>}
          {can('ajustar') && <div><code>/ajuste Remera | -1 | fallada</code><span>Corregir stock</span></div>}
          {can('ver_costos') && <div><code>/resumen hoy</code><span>hoy · semana · mes · anio</span></div>}
          <div><code>/stock</code> <code>/bajo</code><span>Stock actual y alertas</span></div>
          <div><code>/deshacer</code><span>{can('deshacer') ? 'Borra tu último movimiento' : 'Anula tu última venta de hoy'}</span></div>
        </div>
      </div>
        </div>
      )}

      {newBiz && (
        <Modal wide title="Nuevo negocio" onClose={() => setNewBiz(false)}>
          <NewBusinessForm compact onCreated={(b) => { setNewBiz(false); reload(b.id); }} />
        </Modal>
      )}
    </div>
  );
}

function ModulesCard() {
  const { business, setBusiness, access } = useBusiness();
  const [modules, setModules] = useState([]);
  const [rubros, setRubros] = useState([]);
  const [on, setOn] = useState(business.modules || []);
  const [settings, setSettings] = useState(business.settings || {});
  const [msg, setMsg] = useState('');
  const [entitled, setEntitled] = useState(null);   // módulos que incluye el plan contratado
  useEffect(() => {
    supabase.rpc('entitled_modules', { p_business: business.id }).then(({ data }) => setEntitled(data || null), () => {});
  }, [business.id, business.plan]);
  useEffect(() => {
    supabase.from('modules').select('*').order('sort').then(({ data }) => setModules(data || []));
    supabase.from('rubros').select('*').order('sort').then(({ data }) => setRubros(data || []));
  }, []);
  useEffect(() => { setOn(business.modules || []); setSettings(business.settings || {}); }, [business]);
  const industrial = business.plan === 'industrial';
  const toggle = (code) => setOn((o) => (o.includes(code) ? o.filter((c) => c !== code) : [...o, code]));
  const flash = (t) => { setMsg(t); setTimeout(() => setMsg(''), 2500); };

  async function save(patch) {
    const { data, error } = await supabase.from('businesses').update(patch).eq('id', business.id).select(BUSINESS_FIELDS).single();
    if (error) return flash(error.message);
    await setBusiness(data);
    flash('Guardado ✓');
  }
  async function applyRubro(code) {
    const r = rubros.find((x) => x.code === code);
    if (!r || !confirm(`¿Usar la configuración de "${r.name}"? Se reemplazan los módulos prendidos.`)) return;
    save({ rubro: code, modules: r.modules });
  }
  async function setPlan(plan) {
    try {
      await rpc('set_business_plan', { p_business: business.id, p_plan: plan });
      const { data } = await supabase.from('businesses').select(BUSINESS_FIELDS).eq('id', business.id).single();
      await setBusiness(data);
      flash('Plan actualizado ✓');
    } catch (e) { flash(e.message); }
  }
  const setOpt = (k, v) => setSettings((x) => ({ ...x, [k]: v }));

  const group = (level) => modules.filter((m) => m.level === level).map((m) => {
    const notInPlan = entitled ? !entitled.includes(m.code) : (m.level === 'industrial' && !industrial);
    const locked = m.core || notInPlan;
    return (
      <label key={m.code} className={`mod${locked ? ' locked' : ''}`}>
        <input type="checkbox" checked={on.includes(m.code)} disabled={locked} onChange={() => toggle(m.code)} />
        <span><b>{m.name}</b><br /><span className="muted small">{m.description}{m.core ? ' · siempre activo' : ''}{!m.core && notInPlan ? ' · no está en tu plan' : ''}</span></span>
      </label>
    );
  });

  return (
    <div className="card">
      <h3>🧩 Rubro y módulos</h3>
      <div className="row">
        <label>Rubro
          <select value={business.rubro} onChange={(e) => applyRubro(e.target.value)}>
            {rubros.map((r) => <option key={r.code} value={r.code}>{r.icon} {r.name}</option>)}
          </select>
        </label>
        <label>Plan
          {access?.platform_admin ? (
            <select value={business.plan} onChange={(e) => setPlan(e.target.value)}>
              <option value="basico">Básico</option><option value="industrial">Industrial</option>
            </select>
          ) : <input readOnly value={industrial ? 'Industrial' : 'Básico'} />}
        </label>
      </div>
      <div className="grid-2">
        <div><h4>Básico</h4><div className="mod-list">{group('basico')}</div></div>
        <div>
          <h4>Industrial</h4>
          {!industrial && <p className="muted small">Ubicaciones, lotes, series, recepciones, pedidos y auditoría se suman desde <Link to="/plan">Plan y facturación</Link>.</p>}
          <div className="mod-list">{group('industrial')}</div>
        </div>
      </div>
      <h4>Opciones</h4>
      <div className="mod-list">
        <label className="mod"><input type="checkbox" checked={settings.vendedor_puede_reponer === true} onChange={(e) => setOpt('vendedor_puede_reponer', e.target.checked)} />
          <span><b>Los vendedores pueden reponer</b><br /><span className="muted small">Cargar compras o mercadería que llega (sin ver costos).</span></span></label>
        {on.includes('auditoria') && (
          <label className="mod"><input type="checkbox" checked={settings.conteo_requiere_aprobacion === true} onChange={(e) => setOpt('conteo_requiere_aprobacion', e.target.checked)} />
            <span><b>Los conteos los cierra el dueño</b><br /><span className="muted small">Apagado: el depósito cierra y ajusta solo.</span></span></label>
        )}
        {on.includes('lotes') && on.includes('notificaciones') && (
          <label>Avisar vencimientos con (días de anticipación)
            <input type="number" min="1" value={settings.dias_aviso_vencimiento ?? 30} onChange={(e) => setOpt('dias_aviso_vencimiento', Number(e.target.value) || 30)} />
          </label>
        )}
      </div>
      <div className="row-inline" style={{ marginTop: 12 }}>
        <button className="btn primary" onClick={() => save({ modules: on, settings })}>Guardar módulos y opciones</button>
        {msg && <span className="small">{msg}</span>}
      </div>
    </div>
  );
}

function UsersCard() {
  const { business, session, hasModule, hasDepot } = useBusiness();
  const [members, setMembers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('vendedor');
  const [msg, setMsg] = useState(null);
  const load = useCallback(async () => {
    const [{ data: m }, { data: i }] = await Promise.all([
      supabase.from('business_members').select('*').eq('business_id', business.id).order('created_at'),
      supabase.from('business_invites').select('*').eq('business_id', business.id).is('accepted_at', null).order('created_at'),
    ]);
    setMembers(m || []); setInvites(i || []);
  }, [business.id]);
  useEffect(() => { load(); }, [load]);

  if (!hasModule('multiusuario')) {
    return <div className="card"><h3>👥 Usuarios</h3><p className="muted">Prendé el módulo Multiusuario para invitar vendedores.</p></div>;
  }
  async function invite(e) {
    e.preventDefault();
    setMsg(null);
    try {
      const r = await rpc('invite_member', { p_business: business.id, p_email: email, p_role: role });
      setMsg({ ok: true, text: r.status === 'agregado' ? `${email} ya tenía cuenta: quedó agregado.` : `Invitación lista: que entre al panel con ${email} y ya va a ver el negocio.` });
      setEmail(''); load();
    } catch (err) { setMsg({ ok: false, text: err.message }); }
  }
  async function changeRole(m, r) {
    const { error } = await supabase.from('business_members').update({ role: r }).eq('business_id', business.id).eq('user_id', m.user_id);
    if (error) setMsg({ ok: false, text: error.message }); load();
  }
  async function toggleTask(m, task) {
    const cur = m.tasks || TASKS.map(([k]) => k);
    const tasks = cur.includes(task) ? cur.filter((x) => x !== task) : [...cur, task];
    const { error } = await supabase.from('business_members').update({ tasks }).eq('business_id', business.id).eq('user_id', m.user_id);
    if (error) setMsg({ ok: false, text: /tasks/.test(error.message) ? 'Falta correr migration_008 en Supabase.' : error.message });
    load();
  }
  async function remove(m) {
    if (!confirm(`¿Quitar a ${m.email || 'este usuario'} del negocio?`)) return;
    const { error } = await supabase.from('business_members').delete().eq('business_id', business.id).eq('user_id', m.user_id);
    if (error) setMsg({ ok: false, text: error.message }); load();
  }
  async function cancelInvite(i) {
    await supabase.from('business_invites').delete().eq('id', i.id); load();
  }
  // Encargado y Operario sólo si el negocio usa algo de depósito
  const roles = Object.entries(ROLES).filter(([k]) => !['encargado', 'deposito'].includes(k) || hasDepot);
  return (
    <div className="card">
      <h3>👥 Usuarios</h3>
      <ul className="list">
        {members.map((m) => (
          <li key={m.user_id}>
            <span>
              {m.email || m.user_id}{m.user_id === session.user.id ? ' (vos)' : ''}
              {m.role === 'deposito' && (
                <span className="tasks-check" aria-label="Tareas">
                  {TASKS.map(([k, l, i]) => (
                    <label key={k}><input type="checkbox" checked={(m.tasks || TASKS.map(([x]) => x)).includes(k)} onChange={() => toggleTask(m, k)} /> {i} {l}</label>
                  ))}
                </span>
              )}
            </span>
            <span className="row-inline">
              <select value={m.role} onChange={(e) => changeRole(m, e.target.value)} aria-label="Rol">
                {roles.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              {m.user_id !== session.user.id && <button className="btn ghost small" onClick={() => remove(m)}>Quitar</button>}
            </span>
          </li>
        ))}
        {invites.map((i) => (
          <li key={i.id} className="muted">
            <span>{i.email} · invitado como {ROLES[i.role]}</span>
            <button className="btn ghost small" onClick={() => cancelInvite(i)}>Cancelar</button>
          </li>
        ))}
      </ul>
      <form className="inline-form" onSubmit={invite} style={{ marginTop: 12 }}>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="vendedor@mail.com" /></label>
        <label>Rol<select value={role} onChange={(e) => setRole(e.target.value)}>{roles.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <button className="btn primary">Invitar</button>
      </form>
      <p className="muted small">Vendedor: vende, ve stock y precios, anula sus ventas del día. No ve costos ni ganancias.{hasDepot ? ' Encargado: maneja el depósito (recepción, picking, conteos, ajustes, posiciones y reglas), sin costos ni caja. Operario: hace sólo las tareas que le tildes (recibir, preparar pedidos, contar, mover) desde el celular.' : ''}</p>
      {msg && <div className={msg.ok ? 'notice' : 'alert'}>{msg.text}</div>}
    </div>
  );
}

function IntegrationCard({ business }) {
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState('');
  const [apiKey, setApiKey] = useState('');
  useEffect(() => { rpc('get_api_key', { p_business: business.id }).then(setApiKey, () => setApiKey('')); }, [business.id]);
  const endpoint = API_URL ? `${API_URL}/api/v1/catalog` : '(configurá VITE_API_URL)';

  async function regenerate() {
    if (!confirm('¿Generar una clave nueva? Las tiendas que usen la anterior dejarán de funcionar.')) return;
    const { data, error } = await supabase.rpc('regenerate_api_key', { p_business: business.id });
    if (error) return setMsg(error.message);
    setApiKey(data);
    setMsg('Clave regenerada ✓');
  }

  function copy(text) {
    navigator.clipboard?.writeText(text).then(() => { setMsg('Copiado ✓'); setTimeout(() => setMsg(''), 1500); });
  }

  return (
    <div className="card">
      <h3>🔌 Integración con tiendas online</h3>
      <p className="muted">Tu catálogo (nombre, precio, stock, fotos, medidas y peso) disponible para conectar con tu web de ventas, Tiendanube, WooCommerce o Mercado Libre.</p>
      {!apiKey ? (
        <p className="alert">Falta actualizar la base de datos: corré <code>migration_002_asistente_fotos.sql</code> en Supabase.</p>
      ) : (
        <div className="form">
          <label>Endpoint del catálogo
            <div className="row-inline"><input readOnly value={endpoint} /><button className="btn ghost small" type="button" onClick={() => copy(endpoint)}>Copiar</button></div>
          </label>
          <label>API key (header <code>X-Api-Key</code>)
            <div className="row-inline">
              <input readOnly value={show ? apiKey : '•'.repeat(24)} />
              <button className="btn ghost small" type="button" onClick={() => setShow(!show)}>{show ? 'Ocultar' : 'Ver'}</button>
              <button className="btn ghost small" type="button" onClick={() => copy(apiKey)}>Copiar</button>
            </div>
          </label>
          <div className="row-inline">
            <button className="btn ghost small" type="button" onClick={regenerate}>Regenerar clave</button>
            {API_URL && <a className="btn ghost small" href={`${API_URL}/health`} target="_blank" rel="noreferrer">Diagnóstico del servidor</a>}
            {msg && <span className="pos small">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

const SUB_STATUS = { trial: 'Prueba gratis', activa: 'Activa', pausada: 'Pausada', vencida: 'Vencida', suspendida: 'Suspendida', cancelada: 'Cancelada' };
const PAY_STATUS = { pendiente: 'Pendiente', pagado: 'Pagado', rechazado: 'Rechazado', anulado: 'Anulado' };

/** Suscripción y estado de cuenta del negocio (sólo lectura para el dueño) */
function SubscriptionCard({ business }) {
  const [sub, setSub] = useState(undefined);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    supabase.from('subscriptions').select('*').eq('business_id', business.id).maybeSingle()
      .then(({ data, error }) => setSub(error ? null : data));
    supabase.from('payments').select('*').eq('business_id', business.id).neq('status', 'anulado')
      .order('period', { ascending: false }).limit(12).then(({ data }) => setRows(data || []));
  }, [business.id]);
  if (!sub) return null; // sin migration_004 o sin suscripción
  const pending = rows.filter((r) => r.status === 'pendiente').reduce((s, r) => s + Number(r.amount), 0);
  return (
    <section className="card">
      <h2>Suscripción</h2>
      <dl className="stats">
        <div><dt>Plan</dt><dd>{sub.plan}</dd></div>
        <div><dt>Estado</dt><dd>{SUB_STATUS[sub.status] || sub.status}{sub.status === 'trial' && sub.trial_ends_at ? ` hasta el ${dateOnly(sub.trial_ends_at)}` : ''}</dd></div>
        {Number(sub.amount) > 0 && <div><dt>Abono mensual</dt><dd>{money(sub.amount, sub.currency)}</dd></div>}
        <div><dt>Saldo pendiente</dt><dd className={pending > 0 ? 'text-red' : ''}>{money(pending, sub.currency)}</dd></div>
      </dl>
      {rows.length > 0 && (
        <table className="table compact" style={{ marginTop: 12 }}>
          <thead><tr><th>Mes</th><th>Concepto</th><th className="r">Monto</th><th>Estado</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(`${r.period}T12:00:00`).toLocaleDateString('es-AR', { month: 'short', year: 'numeric' })}</td>
                <td>{r.concept}</td>
                <td className="r">{money(r.amount, r.currency)}</td>
                <td>{PAY_STATUS[r.status] || r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
