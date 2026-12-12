// Suscripción autogestionada con Mercado Pago (suscripciones sin plan asociado).
// El precio lo calcula la base (quote_subscription, con la tabla plan_prices) y
// el estado lo actualizan los avisos (webhooks) de Mercado Pago. Nunca se confía
// en el cuerpo del aviso: siempre se vuelve a pedir el recurso a la API.
import crypto from 'node:crypto';
import express from 'express';
import { supabase } from './supabase.js';

const MP_API = 'https://api.mercadopago.com';
const token = () => (process.env.MP_ACCESS_TOKEN || '').trim();
export const billingEnabled = () => Boolean(token());

async function mp(method, path, body) {
  const res = await fetch(`${MP_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.message || `Mercado Pago respondió ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

/** Valida la firma x-signature de Mercado Pago (si hay MP_WEBHOOK_SECRET) */
export function validSignature({ secret, signature, requestId, dataId }) {
  if (!secret) return true;
  if (!signature) return false;
  const parts = Object.fromEntries(String(signature).split(',').map((p) => p.trim().split('=')));
  if (!parts.ts || !parts.v1) return false;
  const id = /^[a-z0-9]+$/i.test(String(dataId || '')) ? String(dataId).toLowerCase() : dataId;
  let manifest = '';
  if (id) manifest += `id:${id};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(parts.v1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; };
const isoDate = (d) => new Date(d).toISOString().slice(0, 10);

async function quote(sel) {
  const { data, error } = await supabase.rpc('quote_subscription', {
    p_plan: sel.plan, p_addons: sel.addons || [], p_extra_users: sel.extra_users || 0, p_cycle: sel.cycle || 'mensual',
  });
  if (error) throw new Error(error.message);
  return data;
}

/** Aplica en la base un plan pagado (o el estado que informa Mercado Pago) */
async function applySubscription(businessId, patch) {
  const { error } = await supabase.rpc('billing_apply', { p_business: businessId, p_patch: patch });
  if (error) throw new Error(error.message);
}

export const billing = express.Router();

/**
 * Suscribirse o cambiar de plan. Body: { plan, addons[], extra_users, cycle, payer_email }
 * - Si ya tiene una suscripción autorizada en Mercado Pago, se actualiza el monto
 *   y el plan cambia en el momento (el monto nuevo se cobra desde el próximo cobro).
 * - Si no, se crea una suscripción pendiente y se devuelve el link de pago.
 */
billing.post('/subscribe', async (req, res) => {
  if (!req.access?.perms?.includes('configurar')) return res.status(403).json({ error: 'Sólo el dueño maneja el plan' });
  if (!billingEnabled()) return res.status(503).json({ error: 'Los cobros todavía no están configurados (falta MP_ACCESS_TOKEN en el servidor).' });
  const b = req.body || {};
  const sel = {
    plan: String(b.plan || ''),
    addons: Array.isArray(b.addons) ? b.addons.map(String) : [],
    extra_users: Math.max(0, Math.min(100, parseInt(b.extra_users, 10) || 0)),
    cycle: b.cycle === 'anual' ? 'anual' : 'mensual',
  };
  const payerEmail = String(b.payer_email || req.user.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payerEmail)) return res.status(400).json({ error: 'Poné el email de tu cuenta de Mercado Pago' });
  try {
    const q = await quote(sel);           // valida plan y add-ons y da el total
    sel.addons = q.addons;
    const { data: sub } = await supabase.from('subscriptions').select('*').eq('business_id', req.business.id).maybeSingle();
    const reason = `StockFácil ${q.plan_name}${sel.cycle === 'anual' ? ' (anual)' : ''}`.slice(0, 60);

    if (sub?.mp_preapproval_id) {
      const pre = await mp('GET', `/preapproval/${sub.mp_preapproval_id}`).catch(() => null);
      // Mismo ciclo y suscripción vigente: sólo se cambia el monto
      if (pre && ['authorized', 'paused'].includes(pre.status) && (sub.cycle || 'mensual') === sel.cycle) {
        await mp('PUT', `/preapproval/${pre.id}`, { reason, auto_recurring: { transaction_amount: q.total } });
        await applySubscription(req.business.id, { ...sel, amount: q.total, requested: null });
        return res.json({ ok: true, changed: true, total: q.total });
      }
      // Una pendiente que nunca se pagó se descarta. Una vigente (cambio de ciclo)
      // se cancela recién cuando la nueva queda autorizada, para no dejarlo sin plan.
      if (pre?.status === 'pending') {
        await mp('PUT', `/preapproval/${pre.id}`, { status: 'cancelled' }).catch((e) => console.warn('[billing] cancelar', e.message));
      }
    }
    if (sub?.requested?.mp_preapproval_id) {
      await mp('PUT', `/preapproval/${sub.requested.mp_preapproval_id}`, { status: 'cancelled' }).catch(() => {});
    }

    const front = (process.env.FRONTEND_URL || '').replace(/\/$/, '');
    const pre = await mp('POST', '/preapproval', {
      reason,
      external_reference: req.business.id,
      payer_email: payerEmail,
      back_url: `${front}/plan`,
      status: 'pending',
      auto_recurring: {
        frequency: sel.cycle === 'anual' ? 12 : 1,
        frequency_type: 'months',
        transaction_amount: q.total,
        currency_id: 'ARS',
      },
    });
    await applySubscription(req.business.id, {
      payer_email: payerEmail, requested: { ...sel, amount: q.total, mp_preapproval_id: pre.id },
    });
    return res.json({ ok: true, init_point: pre.init_point, total: q.total });
  } catch (e) {
    console.error('[billing/subscribe]', e.message);
    return res.status(e.status && e.status < 500 ? 400 : 500).json({ error: e.message });
  }
});

/** Cancela en Mercado Pago (la vigente y una pendiente) y marca la suscripción como cancelada */
export async function cancelSubscription(businessId) {
  const { data: sub } = await supabase.from('subscriptions').select('mp_preapproval_id, requested').eq('business_id', businessId).maybeSingle();
  if (billingEnabled()) {
    if (sub?.mp_preapproval_id) await mp('PUT', `/preapproval/${sub.mp_preapproval_id}`, { status: 'cancelled' });
    if (sub?.requested?.mp_preapproval_id) {
      await mp('PUT', `/preapproval/${sub.requested.mp_preapproval_id}`, { status: 'cancelled' }).catch(() => {});
    }
  }
  await applySubscription(businessId, { status: 'cancelada', requested: null });
}

/** Cancelar la suscripción (sigue activa hasta el fin del período pagado) */
billing.post('/cancel', async (req, res) => {
  if (!req.access?.perms?.includes('configurar')) return res.status(403).json({ error: 'Sólo el dueño maneja el plan' });
  try {
    await cancelSubscription(req.business.id);
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

const PRE_STATUS = { authorized: 'activa', paused: 'pausada', cancelled: 'cancelada' };

async function onPreapproval(id) {
  const pre = await mp('GET', `/preapproval/${id}`);
  const businessId = pre.external_reference;
  if (!businessId) return;
  const { data: sub } = await supabase.from('subscriptions').select('*').eq('business_id', businessId).maybeSingle();
  if (!sub) return;
  const isNew = sub.requested?.mp_preapproval_id === pre.id;
  // Avisos de una suscripción anterior (ya reemplazada) no cambian nada
  if (!isNew && sub.mp_preapproval_id !== pre.id) return;
  const status = PRE_STATUS[pre.status];
  if (!status) return;
  // La nueva que se cancela antes de pagarse no toca la vigente
  if (isNew && status !== 'activa') {
    if (status === 'cancelada') await applySubscription(businessId, { requested: null });
    return;
  }
  const patch = { status, mp_preapproval_id: pre.id };
  if (isNew) {
    const { mp_preapproval_id: _id, ...sel } = sub.requested;
    Object.assign(patch, sel, { requested: null });
    if (sub.mp_preapproval_id && sub.mp_preapproval_id !== pre.id) {
      await mp('PUT', `/preapproval/${sub.mp_preapproval_id}`, { status: 'cancelled' })
        .catch((e) => console.warn('[billing] cancelar la anterior', e.message));
    }
    const months = sub.requested.cycle === 'anual' ? 12 : 1;
    if (!sub.current_period_end || new Date(sub.current_period_end) < new Date()) {
      patch.current_period_end = isoDate(addMonths(new Date(), months));
    }
  }
  await applySubscription(businessId, patch);
}

async function onAuthorizedPayment(id) {
  const ap = await mp('GET', `/authorized_payments/${id}`);
  const preId = ap.preapproval_id;
  if (!preId) return;
  let { data: sub } = await supabase.from('subscriptions').select('*').eq('mp_preapproval_id', preId).maybeSingle();
  if (!sub) {
    // Primer cobro de una suscripción nueva que todavía no se confirmó
    ({ data: sub } = await supabase.from('subscriptions').select('*').eq('requested->>mp_preapproval_id', preId).maybeSingle());
    if (!sub) return;
    await onPreapproval(preId);
  }
  const payStatus = ap.payment?.status;
  const status = payStatus === 'approved' ? 'pagado'
    : ['rejected', 'cancelled'].includes(payStatus) ? 'rechazado' : 'pendiente';
  const when = new Date(ap.debit_date || ap.date_created || Date.now());
  const cycle = sub.requested?.mp_preapproval_id === preId ? sub.requested.cycle : sub.cycle;
  const months = cycle === 'anual' ? 12 : 1;
  const { error } = await supabase.rpc('billing_record_payment', {
    p_business: sub.business_id,
    p_mp_payment_id: String(ap.payment?.id || `ap-${ap.id}`),
    p_amount: ap.transaction_amount,
    p_status: status,
    p_paid_at: status === 'pagado' ? when.toISOString() : null,
    p_period: isoDate(new Date(when.getFullYear(), when.getMonth(), 1)),
    p_period_end: status === 'pagado' ? isoDate(addMonths(when, months)) : null,
  });
  if (error) throw new Error(error.message);
}

/** Avisos de Mercado Pago. Configurar en Tus integraciones: suscripciones y pagos de suscripciones */
export async function webhook(req, res) {
  const type = req.body?.type || req.query.type || req.query.topic;
  const id = req.body?.data?.id || req.query['data.id'] || req.query.id;
  const ok = validSignature({
    secret: (process.env.MP_WEBHOOK_SECRET || '').trim(),
    signature: req.headers['x-signature'],
    requestId: req.headers['x-request-id'],
    dataId: req.query['data.id'] || id,
  });
  if (!ok) return res.sendStatus(401);
  if (!id || !billingEnabled()) return res.sendStatus(200);
  try {
    if (type === 'subscription_preapproval' || type === 'preapproval') await onPreapproval(id);
    else if (type === 'subscription_authorized_payment' || type === 'authorized_payment') await onAuthorizedPayment(id);
    return res.sendStatus(200);
  } catch (e) {
    console.error('[billing/webhook]', type, id, e.message);
    return res.sendStatus(500); // Mercado Pago reintenta
  }
}

/** Revisión periódica: pruebas vencidas y cobros atrasados (7 días de gracia) */
export function startBillingSweep() {
  const run = () => supabase.rpc('billing_sweep').then(({ error }) => {
    if (error) console.warn('[billing] sweep:', error.message);
  });
  setTimeout(run, 30000);
  return setInterval(run, 60 * 60 * 1000);
}
