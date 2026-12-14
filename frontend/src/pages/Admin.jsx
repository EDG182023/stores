import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { money, dateTime, dateOnly, DOC_STATUS, PAYMENTS } from '../lib/format.js';
import Kpi from '../components/Kpi.jsx';
import Modal from '../components/Modal.jsx';
import { AUDIT_TABLES, AUDIT_ACTIONS, auditTitle, auditWho, auditChangesLine } from '../lib/audit.js';

const RUBROS = { ropa: 'Ropa', kiosco: 'Kiosco', tienda: 'Tienda', industria: 'Industria' };
const SUB_STATUS = { trial: 'Prueba', activa: 'Activa', pausada: 'Pausada', vencida: 'Vencida', suspendida: 'Suspendida', cancelada: 'Cancelada' };
const SUB_TONE = { trial: 'blue', activa: 'green', pausada: 'yellow', vencida: 'red', suspendida: 'red', cancelada: '' };
const PAY_STATUS = { pendiente: 'Pendiente', pagado: 'Pagado', rechazado: 'Rechazado', anulado: 'Anulado' };
const PAY_TONE = { pendiente: 'yellow', pagado: 'green', rechazado: 'red', anulado: '' };
const DOC_ONE = { ticket: 'Ticket', compra: 'Compra', recepcion: 'Recepción', pedido: 'Pedido', conteo: 'Conteo' };
const DOC_TYPES = { ticket: 'Tickets', compra: 'Compras', recepcion: 'Recepciones', pedido: 'Pedidos', conteo: 'Conteos' };
const payLabel = (v) => PAYMENTS.find(([k]) => k === v)?.[1] || v || '';
const ago = (d) => {
  if (!d) return 'Nunca';
  const days = Math.floor((Date.now() - new Date(d)) / 86400000);
  return days <= 0 ? 'Hoy' : days === 1 ? 'Ayer' : `Hace ${days} días`;
};

/** Panel del dueño de StockFácil: todos los negocios, su plan, cobros, tickets y auditoría */
export default function Admin() {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('todos');
  const [open, setOpen] = useState(null);
  const [prices, setPrices] = useState(null);      // plan_prices (migration_005); null si no existe
  const [showPrices, setShowPrices] = useState(false);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc('admin_businesses');
    if (err) { setError(/admin_businesses/.test(err.message) ? 'Falta correr migration_004 en Supabase.' : err.message); return; }
    setList(data || []);
  }, []);
  useEffect(() => { load(); }, [load]);
  const loadPrices = useCallback(async () => {
    const { data, error: err } = await supabase.from('plan_prices').select('*').order('kind', { ascending: false }).order('sort');
    setPrices(err ? null : data);
  }, []);
  useEffect(() => { loadPrices(); }, [loadPrices]);

  const totals = useMemo(() => {
    const l = list || [];
    return {
      total: l.length,
      active: l.filter((b) => b.active).length,
      mrr: l.filter((b) => b.active && b.subscription?.status === 'activa').reduce((s, b) => s + Number(b.subscription.amount || 0), 0),
      debt: l.reduce((s, b) => s + Number(b.balance || 0), 0),
      debtors: l.filter((b) => Number(b.balance) > 0).length,
      trial: l.filter((b) => b.subscription?.status === 'trial').length,
    };
  }, [list]);

  const shown = useMemo(() => (list || []).filter((b) => {
    const t = q.trim().toLowerCase();
    if (t && !`${b.name} ${b.owner_email || ''} ${b.rubro}`.toLowerCase().includes(t)) return false;
    if (filter === 'activos') return b.active;
    if (filter === 'desactivados') return !b.active;
    if (filter === 'deuda') return Number(b.balance) > 0;
    if (filter === 'prueba') return b.subscription?.status === 'trial';
    return true;
  }), [list, q, filter]);

  const generate = async () => {
    setMsg(''); setError('');
    const { data, error: err } = await supabase.rpc('admin_generate_month', {});
    if (err) return setError(err.message);
    setMsg(data === 1 ? 'Se generó 1 abono del mes.' : data ? `Se generaron ${data} abonos del mes.` : 'Los abonos del mes ya estaban generados.');
    load();
  };

  const current = open && list?.find((b) => b.id === open);

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Administración</h1><p className="muted">Todos los negocios de StockFácil.</p></div>
        <div className="btn-group">
          {prices && <button className="btn ghost" onClick={() => setShowPrices(true)}>Precios</button>}
          <button className="btn primary" onClick={generate}>Generar abonos del mes</button>
        </div>
      </header>
      {error && <div className="alert">{error}</div>}
      {msg && <div className="notice">{msg}</div>}
      {list && (
        <section className="kpis">
          <Kpi label="Negocios" value={totals.total} hint={`${totals.active} activos · ${totals.trial} en prueba`} />
          <Kpi label="Ingreso mensual" value={money(totals.mrr)} hint="Suscripciones activas" tone="green" />
          <Kpi label="Por cobrar" value={money(totals.debt)} hint={`${totals.debtors} con saldo pendiente`} tone={totals.debt > 0 ? 'yellow' : undefined} />
          <Kpi label="Desactivados" value={totals.total - totals.active} tone={totals.total - totals.active ? 'red' : undefined} />
        </section>
      )}
      <ServiceRequests />
      <Leads />
      <div className="toolbar">
        <input className="search" placeholder="Buscar negocio o email del dueño" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segmented">
          {[['todos', 'Todos'], ['activos', 'Activos'], ['prueba', 'En prueba'], ['deuda', 'Con deuda'], ['desactivados', 'Desactivados']].map(([k, l]) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </div>
      <div className="card no-pad">
        {!list ? <p className="empty muted">Cargando…</p> : shown.length === 0 ? <p className="empty muted">Sin negocios.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Negocio</th><th>Dueño</th><th>Suscripción</th><th className="r">Usuarios</th><th className="r">Ventas 30 días</th><th>Actividad</th><th className="r">Saldo</th><th>Estado</th></tr></thead>
              <tbody>
                {shown.map((b) => (
                  <tr key={b.id} className="clickable" onClick={() => setOpen(b.id)}>
                    <td><b>{b.name}</b><div className="muted small">{RUBROS[b.rubro] || b.rubro} · {b.plan === 'industrial' ? 'Industrial' : 'Básico'}</div></td>
                    <td className="small">{b.owner_email}</td>
                    <td>{b.subscription ? <><span className={`badge ${SUB_TONE[b.subscription.status] || ''}`}>{SUB_STATUS[b.subscription.status]}</span><div className="muted small">{b.subscription.plan} · {money(b.subscription.amount, b.subscription.currency)}</div></> : '—'}</td>
                    <td className="r">{b.members}</td>
                    <td className="r">{money(b.sales_30d, b.currency)}<div className="muted small">{b.tickets_30d} {Number(b.tickets_30d) === 1 ? 'ticket' : 'tickets'}</div></td>
                    <td className="small nowrap">{ago(b.last_activity)}</td>
                    <td className="r">{Number(b.balance) > 0 ? <b className="text-red">{money(b.balance)}</b> : <span className="muted">{money(0)}</span>}</td>
                    <td>{b.active ? <span className="badge green">Activa</span> : <span className="badge red">Desactivada</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {current && (
        <Modal wide title={current.name} onClose={() => setOpen(null)}>
          <BusinessDetail b={current} onChange={load} plans={(prices || []).filter((p) => p.kind === 'plan')} />
        </Modal>
      )}
      {showPrices && prices && (
        <Modal wide title="Precios de planes y adicionales" onClose={() => setShowPrices(false)}>
          <PricesEditor rows={prices} onChange={loadPrices} />
        </Modal>
      )}
    </div>
  );
}

function BusinessDetail({ b, onChange, plans }) {
  const [tab, setTab] = useState('resumen');
  return (
    <div className="admin-detail">
      <p className="muted small">{RUBROS[b.rubro] || b.rubro} · {b.owner_email} · alta {dateOnly(b.created_at)} · {b.products} productos</p>
      <div className="segmented">
        {[['resumen', 'Plan y estado'], ['cuenta', 'Estado de cuenta'], ['tickets', 'Tickets'], ['auditoria', 'Auditoría']].map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === 'resumen' && <PlanTab b={b} onChange={onChange} plans={plans} />}
      {tab === 'cuenta' && <AccountTab b={b} onChange={onChange} />}
      {tab === 'tickets' && <DocsTab b={b} />}
      {tab === 'auditoria' && <AuditTab b={b} />}
    </div>
  );
}

function PlanTab({ b, onChange, plans }) {
  const s = b.subscription || {};
  const [form, setForm] = useState({
    plan: s.plan || 'basico', amount: s.amount ?? 0, currency: s.currency || 'ARS', status: s.status || 'trial',
    billing_day: s.billing_day || 1, trial_ends_at: s.trial_ends_at || '', notes: s.notes || '', addons: (s.addons || []).join(', '),
  });
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const run = async (fn, ok) => {
    setBusy(true); setMsg(''); setError('');
    const { error: err } = await fn();
    setBusy(false);
    if (err) return setError(err.message);
    setMsg(ok); onChange();
  };

  const saveSub = (e) => {
    e.preventDefault();
    run(() => supabase.rpc('admin_set_subscription', {
      p_business: b.id, p_plan: form.plan, p_amount: Number(form.amount) || 0, p_currency: form.currency,
      p_status: form.status, p_billing_day: Number(form.billing_day) || 1, p_trial_ends_at: form.trial_ends_at || null,
      p_notes: form.notes || null, p_addons: form.addons.split(',').map((x) => x.trim()).filter(Boolean),
    }), 'Suscripción guardada.');
  };

  return (
    <div className="admin-tab">
      {error && <div className="alert">{error}</div>}
      {msg && <div className="notice">{msg}</div>}
      <section className="card">
        <h3>Prestaciones</h3>
        <p className="muted small">Básico: stock, ventas, reposición y usuarios. Industrial: suma ubicaciones, lotes, series, vencimientos, recepciones, pedidos, picking y conteos.</p>
        <div className="btn-group">
          <button className={`btn ${b.plan === 'basico' ? 'primary' : 'ghost'}`} disabled={busy || b.plan === 'basico'}
            onClick={() => run(() => supabase.rpc('set_business_plan', { p_business: b.id, p_plan: 'basico' }), 'Pasó a Básico.')}>Básico</button>
          <button className={`btn ${b.plan === 'industrial' ? 'primary' : 'ghost'}`} disabled={busy || b.plan === 'industrial'}
            onClick={() => run(() => supabase.rpc('set_business_plan', { p_business: b.id, p_plan: 'industrial' }), 'Pasó a Industrial.')}>Industrial</button>
        </div>
      </section>
      <form className="card form" onSubmit={saveSub}>
        <h3>Suscripción</h3>
        <div className="row">
          <label>Plan{plans?.length ? (
            <select value={form.plan} onChange={(e) => {
              const pl = plans.find((x) => x.code === e.target.value);
              setForm({ ...form, plan: e.target.value, amount: pl ? pl.price_month : form.amount });
            }}>
              {!plans.some((x) => x.code === form.plan) && <option value={form.plan}>{form.plan}</option>}
              {plans.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}
            </select>
          ) : <input value={form.plan} onChange={set('plan')} />}</label>
          <label>Monto mensual<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></label>
          <label>Moneda<input value={form.currency} onChange={set('currency')} /></label>
        </div>
        <div className="row">
          <label>Estado<select value={form.status} onChange={set('status')}>{Object.entries(SUB_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>Día de cobro<input type="number" min="1" max="28" value={form.billing_day} onChange={set('billing_day')} /></label>
          <label>Prueba hasta<input type="date" value={form.trial_ends_at || ''} onChange={set('trial_ends_at')} /></label>
        </div>
        <label>Adicionales (separados por coma)<input value={form.addons} onChange={set('addons')} placeholder="asistente, usuarios_extra" /></label>
        <label>Notas<input value={form.notes} onChange={set('notes')} /></label>
        <div><button className="btn primary" disabled={busy}>Guardar suscripción</button></div>
      </form>
      <section className="card">
        <h3>Tienda</h3>
        {b.active ? (
          <>
            <p className="muted small">Si la desactivás, el negocio puede entrar y ver sus datos pero no puede vender ni cargar nada (tampoco desde Telegram).</p>
            <div className="row-inline">
              <input placeholder="Motivo (lo ve el cliente)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn red" disabled={busy}
                onClick={() => run(() => supabase.rpc('admin_set_active', { p_business: b.id, p_active: false, p_reason: reason || null }), 'Tienda desactivada.')}>Desactivar tienda</button>
            </div>
          </>
        ) : (
          <>
            <p>Desactivada {b.disabled_at ? `el ${dateOnly(b.disabled_at)}` : ''}{b.disabled_reason ? ` · ${b.disabled_reason}` : ''}.</p>
            <button className="btn green" disabled={busy}
              onClick={() => run(() => supabase.rpc('admin_set_active', { p_business: b.id, p_active: true }), 'Tienda reactivada.')}>Reactivar tienda</button>
          </>
        )}
      </section>
    </div>
  );
}

function AccountTab({ b, onChange }) {
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState({ amount: b.subscription?.amount || '', concept: 'Abono mensual', period: new Date().toISOString().slice(0, 7) });
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from('payments').select('*').eq('business_id', b.id).order('period', { ascending: false }).order('created_at', { ascending: false });
    if (err) setError(err.message);
    setRows(data || []);
  }, [b.id]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn) => {
    setError('');
    const { error: err } = await fn();
    if (err) return setError(err.message);
    load(); onChange();
  };
  const add = (e) => {
    e.preventDefault();
    act(() => supabase.rpc('admin_add_charge', { p_business: b.id, p_amount: Number(form.amount), p_concept: form.concept, p_period: `${form.period}-01` }));
  };
  const [ref, setRef] = useState('');
  const markPaid = (r) => act(() => supabase.rpc('admin_set_payment_status', { p_payment: r.id, p_status: 'pagado', p_ref: ref || null })).then(() => setRef(''));
  const setStatus = (r, s) => act(() => supabase.rpc('admin_set_payment_status', { p_payment: r.id, p_status: s }));

  return (
    <div className="admin-tab">
      {error && <div className="alert">{error}</div>}
      <div className="row-inline">
        <span>Saldo pendiente: <b className={Number(b.balance) > 0 ? 'text-red' : ''}>{money(b.balance)}</b></span>
        <input placeholder="Referencia del próximo pago (opcional)" value={ref} onChange={(e) => setRef(e.target.value)} />
      </div>
      <form className="row-inline" onSubmit={add}>
        <input type="month" value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} aria-label="Mes" />
        <input placeholder="Concepto" value={form.concept} onChange={(e) => setForm({ ...form, concept: e.target.value })} />
        <input type="number" min="0" step="0.01" placeholder="Monto" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
        <button className="btn primary">Agregar cargo</button>
      </form>
      <div className="card no-pad">
        {!rows ? <p className="empty muted">Cargando…</p> : rows.length === 0 ? <p className="empty muted">Sin cargos todavía.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Mes</th><th>Concepto</th><th className="r">Monto</th><th>Estado</th><th>Pago</th><th></th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{new Date(`${r.period}T12:00:00`).toLocaleDateString('es-AR', { month: 'short', year: 'numeric' })}</td>
                    <td>{r.concept}</td>
                    <td className="r">{money(r.amount, r.currency)}</td>
                    <td><span className={`badge ${PAY_TONE[r.status] || ''}`}>{PAY_STATUS[r.status]}</span></td>
                    <td className="small">{r.paid_at ? dateOnly(r.paid_at) : r.due_on ? `Vence ${dateOnly(r.due_on)}` : ''}{r.payment_ref ? ` · ${r.payment_ref}` : ''}{r.mp_payment_id ? ' · Mercado Pago' : ''}</td>
                    <td className="nowrap">
                      {r.status === 'pendiente' && <><button className="btn small green" onClick={() => markPaid(r)}>Pagado</button> <button className="btn small ghost" onClick={() => setStatus(r, 'anulado')}>Anular</button></>}
                      {r.status === 'pagado' && <button className="btn small ghost" onClick={() => setStatus(r, 'pendiente')}>Deshacer</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function DocsTab({ b }) {
  const [type, setType] = useState('ticket');
  const [rows, setRows] = useState(null);
  const [limit, setLimit] = useState(50);
  const [openId, setOpenId] = useState(null);
  useEffect(() => {
    supabase.rpc('admin_documents', { p_business: b.id, p_type: type || null, p_limit: limit }).then(({ data }) => setRows(data || []));
  }, [b.id, type, limit]);
  return (
    <div className="admin-tab">
      <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Tipo">
        <option value="">Todos los documentos</option>
        {Object.entries(DOC_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="card no-pad">
        {!rows ? <p className="empty muted">Cargando…</p> : rows.length === 0 ? <p className="empty muted">Sin documentos.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Fecha</th><th>Documento</th><th>Quién</th><th>Pago</th><th className="r">Total</th><th>Estado</th></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <Fragment key={d.id}>
                    <tr className="clickable" onClick={() => setOpenId(openId === d.id ? null : d.id)}>
                      <td className="nowrap">{dateTime(d.created_at)}</td>
                      <td>{DOC_ONE[d.type] || d.type} #{d.number}</td>
                      <td>{d.created_by_name || '—'}</td>
                      <td>{payLabel(d.payment_method)}</td>
                      <td className="r">{money(d.total, b.currency)}</td>
                      <td>{DOC_STATUS[d.status] ? <span className={`badge ${DOC_STATUS[d.status].cls}`}>{DOC_STATUS[d.status].label}</span> : d.status}</td>
                    </tr>
                    {openId === d.id && (
                      <tr><td colSpan={6} className="small">
                        {(d.lines || []).map((l, i) => (
                          <div key={i}>{Number(l.quantity)} × {l.product} · {money(l.unit_price, b.currency)}{l.lot ? ` · lote ${l.lot}` : ''}{l.serial ? ` · serie ${l.serial}` : ''}</div>
                        ))}
                        {d.note && <div className="muted">{d.note}</div>}
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {rows && rows.length >= limit && <button className="btn ghost" onClick={() => setLimit(limit + 50)}>Ver más</button>}
    </div>
  );
}

function AuditTab({ b }) {
  const [rows, setRows] = useState(null);
  const [limit, setLimit] = useState(100);
  useEffect(() => {
    supabase.rpc('admin_audit', { p_business: b.id, p_limit: limit }).then(({ data }) => setRows(data || []));
  }, [b.id, limit]);
  return (
    <div className="admin-tab">
      <div className="card no-pad">
        {!rows ? <p className="empty muted">Cargando…</p> : rows.length === 0 ? <p className="empty muted">Sin registros.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Fecha</th><th>Quién</th><th>Qué</th><th>Detalle</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{dateTime(r.created_at)}</td>
                    <td className="small">{auditWho(r).icon} {auditWho(r).name}</td>
                    <td className="nowrap">{AUDIT_TABLES[r.table_name]?.label || r.table_name} · {AUDIT_ACTIONS[r.action]?.label || r.action}</td>
                    <td className="small">{auditTitle(r)}{r.action === 'update' && <div className="muted">{auditChangesLine(r)}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {rows && rows.length >= limit && <button className="btn ghost" onClick={() => setLimit(limit + 100)}>Ver más</button>}
    </div>
  );
}

/** Precios de planes y adicionales (tabla plan_prices de migration_005) */
function PricesEditor({ rows, onChange }) {
  const [edit, setEdit] = useState(() => Object.fromEntries(rows.map((r) => [r.code, { price_month: r.price_month, price_year: r.price_year ?? '', active: r.active }])));
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const set = (code, k, v) => setEdit({ ...edit, [code]: { ...edit[code], [k]: v } });
  const save = async (r) => {
    setMsg(''); setError('');
    const e = edit[r.code];
    const { error: err } = await supabase.from('plan_prices').update({
      price_month: Number(e.price_month) || 0, price_year: e.price_year === '' ? null : Number(e.price_year), active: e.active, updated_at: new Date().toISOString(),
    }).eq('code', r.code);
    if (err) return setError(err.message);
    setMsg(`Precio de ${r.name} guardado.`); onChange();
  };
  return (
    <div className="admin-tab">
      {error && <div className="alert">{error}</div>}
      {msg && <div className="notice">{msg}</div>}
      <p className="muted small">Los cambios valen para las altas y los cambios de plan nuevos. Anual vacío = 10 meses.</p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Nombre</th><th>Tipo</th><th>Mensual</th><th>Anual</th><th>Activo</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.code}>
                <td><b>{r.name}</b><div className="muted small">{r.code}</div></td>
                <td>{r.kind === 'plan' ? 'Plan' : 'Adicional'}</td>
                <td><input type="number" min="0" step="0.01" value={edit[r.code].price_month} onChange={(e) => set(r.code, 'price_month', e.target.value)} aria-label={`Precio mensual ${r.name}`} /></td>
                <td><input type="number" min="0" step="0.01" value={edit[r.code].price_year} onChange={(e) => set(r.code, 'price_year', e.target.value)} aria-label={`Precio anual ${r.name}`} /></td>
                <td><input type="checkbox" checked={edit[r.code].active} onChange={(e) => set(r.code, 'active', e.target.checked)} aria-label={`Activo ${r.name}`} /></td>
                <td><button className="btn small primary" onClick={() => save(r)}>Guardar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Pedidos de baja y arrepentimiento (migration_009). Hay que confirmarlos dentro de las 24 h */
function ServiceRequests() {
  const [rows, setRows] = useState(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    let q = supabase.from('service_requests').select('*').order('created_at', { ascending: false }).limit(50);
    if (!all) q = q.eq('status', 'pendiente');
    const { data, error: err } = await q;
    if (err) { setRows(null); setError(/service_requests/.test(err.message) ? 'Falta correr migration_009 en Supabase para ver los pedidos de baja.' : err.message); return; }
    setError(''); setRows(data || []);
  }, [all]);
  useEffect(() => { load(); }, [load]);

  async function resolve(r) {
    const note = prompt(r.kind === 'arrepentimiento'
      ? 'Nota (ej.: "devuelto $14.900 por Mercado Pago, cancelada")' : 'Nota (opcional)', '');
    if (note === null) return;
    const { error: err } = await supabase.from('service_requests')
      .update({ status: 'resuelta', resolved_at: new Date().toISOString(), admin_note: note || null }).eq('id', r.id);
    if (err) setError(err.message); else load();
  }

  if (error) return <p className="muted small">{error}</p>;
  if (!rows || (!rows.length && !all)) return null;
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>🚪 Pedidos de baja y arrepentimiento</h3>
        <label className="check small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Ver resueltos</label>
      </div>
      <p className="muted small">Confirmá cada uno por email dentro de las 24 horas. En los de arrepentimiento devolvé lo cobrado desde Mercado Pago y cancelá la suscripción.</p>
      <ul className="list">
        {rows.map((r) => (
          <li key={r.id}>
            <span>
              <b>{r.code}</b> · <span className={`badge ${r.kind === 'arrepentimiento' ? 'yellow' : ''}`}>{r.kind === 'arrepentimiento' ? 'Arrepentimiento' : 'Baja'}</span>{' '}
              {r.email}{r.business_name ? ` · ${r.business_name}` : ''} · <span className="muted small">{dateTime(r.created_at)}</span>
              {r.auto_cancelled && <span className="muted small"> · suscripción ya cancelada</span>}
              {r.message && <div className="muted small">“{r.message}”</div>}
              {r.admin_note && <div className="muted small">Nota: {r.admin_note}</div>}
            </span>
            {r.status === 'pendiente' ? <button className="btn small" onClick={() => resolve(r)}>Marcar resuelto</button> : <span className="badge green">Resuelto</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const LEAD_STATUS = [['nuevo', 'Nuevo'], ['contactado', 'Contactado'], ['en_prueba', 'En prueba'], ['cliente', 'Cliente'], ['descartado', 'Descartado']];

/** Interesados que dejó el vendedor IA de la landing (migration_013) */
function Leads() {
  const [rows, setRows] = useState(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const load = useCallback(async () => {
    let q = supabase.from('leads').select('*').order('updated_at', { ascending: false }).limit(100);
    if (!all) q = q.in('status', ['nuevo', 'contactado', 'en_prueba']);
    const { data, error: err } = await q;
    if (err) { setRows(null); setError(/leads/.test(err.message) ? 'Falta correr migration_013 en Supabase para ver los interesados del chat de la página.' : err.message); return; }
    setError(''); setRows(data || []);
  }, [all]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(r, status) {
    const { error: err } = await supabase.from('leads').update({ status, needs_human: status === 'nuevo' ? r.needs_human : false }).eq('id', r.id);
    if (err) setError(err.message); else load();
  }

  if (error) return <p className="muted small">{error}</p>;
  if (!rows) return null;
  const wa = (phone) => `https://wa.me/${phone.replace(/\D/g, '')}`;
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>💬 Interesados del chat de la página ({rows.length})</h3>
        <label className="check small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Ver todos</label>
      </div>
      <p className="muted small">Los deja el asistente de ventas cuando alguien da su contacto. Los marcados con 🙋 pidieron hablar con una persona.</p>
      {!rows.length ? <p className="muted small">Todavía no hay interesados.</p> : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id} style={{ flexWrap: 'wrap' }}>
              <span style={{ flex: 1, minWidth: 240 }}>
                {r.needs_human && <span title={r.human_reason || ''}>🙋 </span>}
                <b>{r.name || 'Sin nombre'}</b>{r.business_name ? ` · ${r.business_name}` : ''}{r.rubro ? ` · ${r.rubro}` : ''}
                {r.suggested_plan && <span className="badge blue" style={{ marginLeft: 6 }}>{r.suggested_plan}</span>}
                <div className="small">
                  {r.phone && <a href={wa(r.phone)} target="_blank" rel="noreferrer">WhatsApp {r.phone}</a>}
                  {r.phone && r.email && ' · '}
                  {r.email && <a href={`mailto:${r.email}`}>{r.email}</a>}
                  <span className="muted"> · {r.source} · {dateTime(r.updated_at)}</span>
                </div>
                {r.problem && <div className="muted small">Problema: {r.problem}</div>}
                {r.needs_human && r.human_reason && <div className="muted small">Pide una persona: {r.human_reason}</div>}
                {open === r.id && (
                  <div className="small" style={{ marginTop: 8, display: 'grid', gap: 4 }}>
                    {(r.transcript || []).map((m, i) => <div key={i}><b>{m.role === 'user' ? 'Cliente' : 'Asistente'}:</b> {m.content}</div>)}
                  </div>
                )}
              </span>
              <span className="row-inline">
                <button className="btn small ghost" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Ocultar chat' : 'Ver chat'}</button>
                <select value={r.status} onChange={(e) => setStatus(r, e.target.value)}>
                  {LEAD_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
