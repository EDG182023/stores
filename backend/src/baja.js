// Botón de baja y de arrepentimiento (Disposición 954/2025).
// Se puede usar sin iniciar sesión: se guarda el pedido y se devuelve en el acto
// el código de trámite. Si quien lo pide inició sesión y es el dueño, además se
// cancela la suscripción en Mercado Pago en ese momento.
import crypto from 'node:crypto';
import { supabase } from './supabase.js';
import { getAccess, resolveBusiness } from './access.js';
import { cancelSubscription } from './billing.js';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Código corto y legible, sin letras que se confundan (0/O, 1/I) */
export function requestCode(kind, bytes = crypto.randomBytes(6)) {
  const abc = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const body = [...bytes].map((b) => abc[b % abc.length]).join('');
  return `${kind === 'arrepentimiento' ? 'ARR' : 'BAJA'}-${body}`;
}

// Freno simple contra abuso: 5 pedidos por hora por IP
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 5;
}

async function sessionOwner(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  if (!data?.user) return null;
  const business = await resolveBusiness(data.user.id, req.headers['x-business-id']).catch(() => null);
  if (!business) return { user: data.user };
  const access = await getAccess(business.id, data.user.id).catch(() => null);
  return { user: data.user, business: access?.perms?.includes('configurar') ? business : null };
}

/** POST /api/baja  { kind: 'baja'|'arrepentimiento', email, business_name?, message? } */
export async function bajaHandler(req, res) {
  const b = req.body || {};
  const kind = b.kind === 'arrepentimiento' ? 'arrepentimiento' : 'baja';
  if (tooMany(req.ip)) return res.status(429).json({ error: 'Demasiados pedidos seguidos. Probá en un rato o escribinos.' });
  try {
    const who = await sessionOwner(req);
    const email = String(who?.user?.email || b.email || '').trim().toLowerCase().slice(0, 200);
    if (!EMAIL.test(email)) return res.status(400).json({ error: 'Poné el email con el que te registraste' });

    let autoCancelled = false;
    if (who?.business) {
      await cancelSubscription(who.business.id);
      autoCancelled = true;
    }
    const code = requestCode(kind);
    const { error } = await supabase.from('service_requests').insert({
      code, kind, email,
      user_id: who?.user?.id || null,
      business_id: who?.business?.id || null,
      business_name: String(who?.business?.name || b.business_name || '').slice(0, 200) || null,
      message: String(b.message || '').slice(0, 2000) || null,
      auto_cancelled: autoCancelled,
      status: autoCancelled && kind === 'baja' ? 'resuelta' : 'pendiente',
      resolved_at: autoCancelled && kind === 'baja' ? new Date().toISOString() : null,
    });
    if (error) {
      console.error('[baja]', error.message);
      return res.status(500).json({ error: /service_requests/.test(error.message)
        ? 'Falta correr migration_009 en Supabase.' : 'No se pudo registrar el pedido. Escribinos y lo hacemos a mano.' });
    }
    return res.json({ ok: true, code, kind, auto_cancelled: autoCancelled });
  } catch (e) {
    console.error('[baja]', e.message);
    return res.status(500).json({ error: 'No se pudo registrar el pedido. Escribinos y lo hacemos a mano.' });
  }
}
