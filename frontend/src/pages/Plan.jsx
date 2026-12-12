import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { apiGet, apiPost, rpc } from '../lib/api.js';
import { money } from '../lib/format.js';

const STATUS = {
  trial: ['Prueba gratis', 'blue'],
  activa: ['Activa', 'green'],
  pausada: ['Pausada', 'yellow'],
  vencida: ['Vencida', 'red'],
  suspendida: ['Suspendida', 'red'],
  cancelada: ['Cancelada', 'gray'],
};
const PAY = { pagado: ['Pagado', 'green'], pendiente: ['Pendiente', 'yellow'], rechazado: ['Rechazado', 'red'], anulado: ['Anulado', 'gray'] };
const fmtDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('es-AR') : '');
const daysLeft = (d) => Math.ceil((new Date(`${String(d).slice(0, 10)}T23:59:59`) - new Date()) / 86400000);

export default function Plan() {
  const { business, session, can, access, reload } = useBusiness();
  const owner = can('configurar');
  const [prices, setPrices] = useState([]);
  const [sub, setSub] = useState(null);
  const [payments, setPayments] = useState([]);
  const [sel, setSel] = useState({ plan: 'comercio', addons: [], extra_users: 0, cycle: 'mensual' });
  const [payerEmail, setPayerEmail] = useState(session.user.email || '');
  const [quote, setQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [billingOn, setBillingOn] = useState(true);

  const load = useCallback(async () => {
    const [p, s, pay] = await Promise.all([
      supabase.from('plan_prices').select('*').eq('active', true).order('sort'),
      supabase.from('subscriptions').select('*').eq('business_id', business.id).maybeSingle(),
      supabase.from('payments').select('*').eq('business_id', business.id).order('created_at', { ascending: false }).limit(24),
    ]);
    if (p.error) setError(/plan_prices/.test(p.error.message) ? 'Falta correr migration_005 en Supabase.' : p.error.message);
    setPrices(p.data || []);
    setSub(s.data || null);
    setPayments(pay.data || []);
    if (s.data && ['activa', 'pausada'].includes(s.data.status) && s.data.plan) {
      setSel({ plan: s.data.plan, addons: s.data.addons || [], extra_users: s.data.extra_users || 0, cycle: s.data.cycle || 'mensual' });
      if (s.data.payer_email) setPayerEmail(s.data.payer_email);
    }
  }, [business.id]);

  useEffect(() => { load(); }, [load]);
  // Si estaba en solo lectura y el pago se confirmó, se recarga el acceso
  useEffect(() => {
    if (sub?.status === 'activa' && access?.active === false) reload(business.id);
  }, [sub?.status, access?.active, reload, business.id]);
  useEffect(() => { apiGet('/status').then((s) => setBillingOn(s.billing !== false), () => {}); }, []);

  // Al volver de Mercado Pago el aviso puede tardar unos segundos: reintenta un rato
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).get('preapproval_id')) return undefined;
    setMsg('¡Gracias! Estamos confirmando el pago con Mercado Pago…');
    let n = 0;
    const t = setInterval(() => { n += 1; load(); if (n > 10) clearInterval(t); }, 4000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!sel.plan || !prices.length) return;
    rpc('quote_subscription', { p_plan: sel.plan, p_addons: sel.addons, p_extra_users: sel.extra_users, p_cycle: sel.cycle })
      .then(setQuote, (e) => setError(e.message));
  }, [sel, prices.length]);

  const plans = useMemo(() => prices.filter((p) => p.kind === 'plan'), [prices]);
  const plan = plans.find((p) => p.code === sel.plan);
  const moduleAddons = prices.filter((p) => p.kind === 'addon' && p.code !== 'usuario_extra'
    && !(plan?.modules || []).includes(p.code));
  const userAddon = prices.find((p) => p.code === 'usuario_extra');
  const toggleAddon = (code) => setSel((s) => ({ ...s, addons: s.addons.includes(code) ? s.addons.filter((c) => c !== code) : [...s.addons, code] }));
  const choosePlan = (code) => setSel((s) => ({ ...s, plan: code, addons: s.addons.filter((a) => !(plans.find((p) => p.code === code)?.modules || []).includes(a)) }));

  const current = sub && ['activa', 'pausada'].includes(sub.status);
  const same = current && sub.plan === sel.plan && sub.cycle === sel.cycle && (sub.extra_users || 0) === sel.extra_users
    && [...(sub.addons || [])].sort().join() === [...sel.addons].sort().join();

  async function subscribe() {
    setError(''); setMsg(''); setBusy(true);
    try {
      const out = await apiPost('/billing/subscribe', { ...sel, payer_email: payerEmail });
      if (out.init_point) { window.location.href = out.init_point; return; }
      setMsg('Plan actualizado ✓ El nuevo monto se cobra desde el próximo mes.');
      await load();
      window.location.reload();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function cancel() {
    if (!confirm('¿Cancelar la suscripción? Podés seguir usando el sistema hasta el fin del período pagado.')) return;
    setBusy(true);
    try { await apiPost('/billing/cancel'); await load(); setMsg('Suscripción cancelada.'); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  const [label, cls] = STATUS[sub?.status] || ['Sin plan', 'gray'];

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Plan y facturación</h1><p className="muted">{business.name}</p></div>
      </header>

      <div className="card">
        <div className="row-inline">
          <h3 style={{ margin: 0 }}>Tu plan</h3>
          <span className={`badge ${cls}`}>{label}</span>
          {sub?.plan && sub.status !== 'trial' && <b>{plans.find((p) => p.code === sub.plan)?.name || sub.plan}</b>}
          {sub?.amount > 0 && sub.status !== 'trial' && <span className="muted">{money(sub.amount)} / {sub.cycle === 'anual' ? 'año' : 'mes'}</span>}
        </div>
        {sub?.status === 'trial' && sub.trial_ends_at && (
          <p className="muted">Tenés todo habilitado. {daysLeft(sub.trial_ends_at) > 0
            ? `Te quedan ${daysLeft(sub.trial_ends_at)} días de prueba (hasta el ${fmtDate(sub.trial_ends_at)}).`
            : 'La prueba terminó.'} Elegí tu plan abajo para seguir usándolo.</p>
        )}
        {current && sub.current_period_end && <p className="muted">Próximo cobro: {fmtDate(sub.current_period_end)}.</p>}
        {access?.active === false && <div className="alert">La cuenta está en solo lectura{access.disabled_reason ? ` (${access.disabled_reason.replace(/^(Pago|Prueba):\s*/, '')})` : ''}. Suscribite para volver a cargar datos. No se borró nada.</div>}
        {sub?.requested && <p className="muted small">Hay un pago pendiente en Mercado Pago. Si ya pagaste, en unos segundos se confirma.</p>}
      </div>

      {!owner ? <p className="muted">El plan lo maneja el dueño del negocio.</p> : (
        <>
          <div className="row-inline" style={{ margin: '16px 0 8px' }}>
            <div className="segmented">
              <button className={sel.cycle === 'mensual' ? 'on' : ''} onClick={() => setSel((s) => ({ ...s, cycle: 'mensual' }))}>Mensual</button>
              <button className={sel.cycle === 'anual' ? 'on' : ''} onClick={() => setSel((s) => ({ ...s, cycle: 'anual' }))}>Anual · 2 meses gratis</button>
            </div>
          </div>

          <div className="plan-grid">
            {plans.map((p) => (
              <button key={p.code} className={`card plan-card${sel.plan === p.code ? ' on' : ''}`} onClick={() => choosePlan(p.code)}>
                <h3>{p.name}</h3>
                <div className="plan-price">{money(sel.cycle === 'anual' ? (p.price_year ?? p.price_month * 10) : p.price_month)}
                  <span className="muted small"> / {sel.cycle === 'anual' ? 'año' : 'mes'}</span></div>
                <p className="muted small">{p.description}</p>
                <ul className="small">
                  <li>{p.max_users ? `Hasta ${p.max_users} usuarios` : 'Usuarios ilimitados'}</li>
                  <li>{p.ai_monthly ? `Asistente IA: ${p.ai_monthly} mensajes por mes` : 'Asistente IA y Telegram sin tope'}</li>
                </ul>
              </button>
            ))}
          </div>

          <div className="grid-2" style={{ marginTop: 14 }}>
            <div className="card">
              <h3>➕ Sumá lo que necesites</h3>
              {moduleAddons.length === 0 ? <p className="muted small">Este plan ya trae todos los módulos.</p> : (
                <div className="mod-list">
                  {moduleAddons.map((a) => (
                    <label key={a.code} className="mod">
                      <input type="checkbox" checked={sel.addons.includes(a.code)} onChange={() => toggleAddon(a.code)} />
                      <span><b>{a.name}</b> · {money(a.price_month)}/mes<br /><span className="muted small">{a.description}</span></span>
                    </label>
                  ))}
                </div>
              )}
              {userAddon && plan?.max_users && (
                <label style={{ marginTop: 10 }}>Usuarios extra ({money(userAddon.price_month)}/mes cada uno)
                  <input type="number" min="0" max="100" value={sel.extra_users}
                    onChange={(e) => setSel((s) => ({ ...s, extra_users: Math.max(0, parseInt(e.target.value, 10) || 0) }))} />
                </label>
              )}
            </div>

            <div className="card">
              <h3>🧾 Resumen</h3>
              {quote && (
                <>
                  <ul className="list">
                    {quote.lines.map((l) => <li key={l.code}><span>{l.name}{l.qty > 1 ? ` × ${l.qty}` : ''}</span><b>{money(l.amount)}</b></li>)}
                    <li><span><b>Total por {sel.cycle === 'anual' ? 'año' : 'mes'}</b></span><b>{money(quote.total)}</b></li>
                  </ul>
                  {quote.suggest && (
                    <div className="alert soft">💡 {quote.suggest.total <= quote.total
                      ? `Con el plan ${quote.suggest.name} pagás ${money(quote.suggest.total)} y tenés todo.`
                      : `Por ${money(quote.suggest.total - quote.total)} más tenés el plan ${quote.suggest.name} con todo incluido.`}
                      <button className="btn small" onClick={() => choosePlan(quote.suggest.code)}>Cambiar</button>
                    </div>
                  )}
                </>
              )}
              {!current && (
                <label>Email de tu cuenta de Mercado Pago
                  <input type="email" value={payerEmail} onChange={(e) => setPayerEmail(e.target.value)} />
                  <span className="muted small">Tiene que ser el mismo con el que vas a pagar.</span>
                </label>
              )}
              {!billingOn && <p className="muted small">Los cobros online todavía no están habilitados.</p>}
              <div className="row-inline" style={{ marginTop: 12 }}>
                <button className="btn primary" disabled={busy || same || !quote || !billingOn} onClick={subscribe}>
                  {current ? (same ? 'Es tu plan actual' : 'Cambiar plan') : 'Suscribirme con Mercado Pago'}
                </button>
                {current && <button className="btn ghost small" disabled={busy} onClick={cancel}>Cancelar suscripción</button>}
              </div>
              {current && !same && <p className="muted small">El cambio se aplica ya y el nuevo monto se cobra desde el próximo mes. Sin prorrateos.</p>}
              {msg && <p className="pos">{msg}</p>}
              {error && <div className="alert">{error}</div>}
            </div>
          </div>

          <div className="card" style={{ marginTop: 14 }}>
            <h3>📄 Estado de cuenta</h3>
            {payments.length === 0 ? <p className="muted small">Todavía no hay cobros.</p> : (
              <ul className="list">
                {payments.map((p) => {
                  const [pl, pc] = PAY[p.status] || [p.status, 'gray'];
                  return (
                    <li key={p.id}>
                      <span>{fmtDate(p.paid_at || p.due_on || p.period)} · {p.concept || 'Suscripción'}</span>
                      <span className="row-inline"><b>{money(p.amount, p.currency || 'ARS')}</b><span className={`badge ${pc}`}>{pl}</span></span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
