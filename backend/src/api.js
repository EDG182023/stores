import express from 'express';
import { supabase, withActor } from './supabase.js';
import { runAgent, aiEnabled } from './agent.js';
import { transcribe } from './llm.js';
import { getAccess, resolveBusiness } from './access.js';
import { loadHistory } from './actions.js';
import { billing, billingEnabled, webhook } from './billing.js';
import { bajaHandler } from './baja.js';
import { salesChatHandler } from './sales.js';
import { can } from './access.js';
import {
  createProposal, recalcProposal, getProposal, listProposals, applyProposal, undoProposal, fileKind,
} from './remarcador.js';

export const api = express.Router();

// CORS: la autenticación es por token Bearer, así que se puede aceptar cualquier origen
api.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Api-Key, X-Business-Id');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});
api.use(express.json({ limit: '12mb' }));

// Sesiones ya validadas: evita preguntarle a Supabase Auth en cada mensaje (30 s como máximo)
const SESSION_TTL_MS = 30_000;
const sessions = new Map();
async function userFromToken(token) {
  const now = Date.now();
  const hit = sessions.get(token);
  if (hit && hit.until > now) return hit.user;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  if (sessions.size > 500) for (const [k, v] of sessions) if (v.until <= now) sessions.delete(k);
  sessions.set(token, { user: data.user, until: now + SESSION_TTL_MS });
  return data.user;
}

/** Valida el JWT de Supabase y carga el negocio elegido (header X-Business-Id) y el rol del usuario */
async function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Falta iniciar sesión' });
  const user = await userFromToken(token);
  if (!user) return res.status(401).json({ error: 'Sesión vencida, volvé a ingresar' });
  try {
    const wanted = req.headers['x-business-id'];
    // Con el negocio indicado, el acceso se lee a la vez que la lista de negocios
    const [business, guess] = await Promise.all([
      resolveBusiness(user.id, wanted),
      wanted ? getAccess(wanted, user.id).catch(() => null) : null,
    ]);
    if (!business) return res.status(404).json({ error: 'Creá tu negocio primero' });
    const access = business.id === wanted && guess ? guess : await getAccess(business.id, user.id);
    if (!access) return res.status(403).json({ error: 'No tenés acceso a este negocio' });
    req.user = user;
    req.business = business;
    req.access = access;
    // Lo que se escriba en la base durante este pedido queda a nombre de esta persona
    return withActor({ userId: user.id, source: 'web' }, next);
  } catch (e) {
    console.error('[auth]', e.message);
    return res.status(500).json({ error: e.message });
  }
}

api.get('/status', (_req, res) => res.json({ ai: aiEnabled(), billing: billingEnabled() }));

// ---------- Plan y cobros (Mercado Pago) ----------
api.post('/billing/webhook', webhook);   // sin sesión: lo llama Mercado Pago
api.use('/billing', auth, billing);

// ---------- Botón de baja / arrepentimiento (sin sesión obligatoria) ----------
api.post('/baja', bajaHandler);

// ---------- Vendedor IA de la landing (sin sesión) ----------
api.post('/ventas/chat', salesChatHandler);

// ---------- Asistente ----------
const chatError = (e) => (e?.status === 401 || e?.status === 403 ? 'La clave de la IA es inválida (revisá GEMINI_API_KEY en Render).'
  : e?.status === 429 ? 'La IA está saturada en este momento. Probá de nuevo en un minuto.'
    : 'Error del asistente: ' + (e.message || 'desconocido'));

// Con { stream: true } responde NDJSON: líneas {"status": "Buscando productos…"} mientras trabaja
// y al final {"done": {...}} o {"error": "..."}. Sin stream responde el JSON de siempre.
api.post('/chat', auth, async (req, res) => {
  const { message = '', image_url: imageUrl, stream = false } = req.body || {};
  if (!message.trim() && !imageUrl) return res.status(400).json({ error: 'Mensaje vacío' });
  // Sólo se aceptan fotos subidas al Storage del propio negocio
  if (imageUrl && !imageUrl.includes(`/product-images/${req.business.id}/`)) {
    return res.status(400).json({ error: 'Foto no válida' });
  }
  const args = { business: req.business, access: req.access, userId: req.user.id, message, imageUrl, source: 'asistente' };
  if (stream) {
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = (obj) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
    try {
      send({ done: await runAgent({ ...args, onStatus: (status) => send({ status }) }) });
    } catch (e) {
      console.error('[chat]', e);
      send({ error: chatError(e) });
    }
    return res.end();
  }
  try {
    return res.json(await runAgent(args));
  } catch (e) {
    console.error('[chat]', e);
    return res.status(500).json({ error: chatError(e) });
  }
});

// Historial guardado del asistente (por usuario y negocio)
api.get('/chat/history', auth, async (req, res) => {
  const list = await loadHistory({ businessId: req.business.id, userId: req.user.id, limit: 40 });
  return res.json({ messages: list.map((m) => ({ role: m.role, content: m.content, image: m.image_url || undefined })) });
});
api.delete('/chat/history', auth, async (req, res) => {
  const { error } = await supabase.from('assistant_messages').delete()
    .eq('business_id', req.business.id).eq('user_id', req.user.id).is('chat_id', null);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

// ---------- Audio a texto (para navegadores sin dictado) ----------
api.post('/transcribe', auth, async (req, res) => {
  const { audio_base64: b64, mime = 'audio/ogg' } = req.body || {};
  if (!b64) return res.status(400).json({ error: 'Falta el audio' });
  try {
    const text = await transcribe(Buffer.from(b64, 'base64'), mime);
    return res.json({ text });
  } catch (e) {
    console.error('[transcribe]', e.message);
    return res.status(e.status === 429 ? 429 : 500).json({ error: e.message });
  }
});

// ---------- Remarcador con IA: lista del proveedor → precios nuevos ----------
// Sólo quien ve costos y edita productos (el dueño). Nada se aplica sin aprobación.
const canReprice = (req, res, next) => (can(req.access, 'ver_costos') && can(req.access, 'productos')
  ? next() : res.status(403).json({ error: 'Sólo el dueño puede actualizar precios con la lista del proveedor.' }));
const priceError = (res, e) => {
  console.error('[remarcador]', e.message);
  return res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.message || 'Error' });
};

api.get('/prices', auth, canReprice, async (req, res) => {
  try { return res.json({ lists: await listProposals(req.business.id) }); } catch (e) { return priceError(res, e); }
});
api.get('/prices/:id', auth, canReprice, async (req, res) => {
  try { return res.json(await getProposal(req.business.id, req.params.id)); } catch (e) { return priceError(res, e); }
});

// Body: { file_base64, mime, file_name } (PDF, foto, xlsx, csv) o { sheet: [[...]] } (planilla ya leída en el navegador)
// más { supplier?, options? }. Con { stream: true } va mandando avances como /chat.
api.post('/prices/read', auth, canReprice, async (req, res) => {
  const { file_base64: b64, mime = '', file_name: fileName = '', sheet, supplier, options, stream = false } = req.body || {};
  if (!b64 && !Array.isArray(sheet)) return res.status(400).json({ error: 'Falta la lista' });
  if (b64 && !fileKind(mime, fileName)) return res.status(415).json({ error: 'Mandá la lista en PDF, Excel (.xlsx), CSV o una foto.' });
  const args = {
    businessId: req.business.id, userId: req.user.id, source: 'web', supplier, options, fileName,
    sheet: Array.isArray(sheet) ? sheet.slice(0, 5000) : undefined,
    file: b64 ? { buffer: Buffer.from(b64, 'base64'), mime, fileName } : undefined,
  };
  if (!stream) {
    try { return res.json(await createProposal(args)); } catch (e) { return priceError(res, e); }
  }
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = (obj) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
  try {
    send({ done: await createProposal({ ...args, onStatus: (status) => send({ status }) }) });
  } catch (e) {
    console.error('[remarcador]', e.message);
    send({ error: e.message || 'No se pudo leer la lista' });
  }
  return res.end();
});

// Body: { options?, matches?: { [fila]: product_id | null } }
api.post('/prices/:id/recalc', auth, canReprice, async (req, res) => {
  try {
    return res.json(await recalcProposal({ businessId: req.business.id, id: req.params.id, options: req.body?.options, matches: req.body?.matches || {} }));
  } catch (e) { return priceError(res, e); }
});
// Body: { items: [{ product_id, new_price, new_cost, code }] }
api.post('/prices/:id/apply', auth, canReprice, async (req, res) => {
  try { return res.json(await applyProposal({ businessId: req.business.id, id: req.params.id, items: req.body?.items })); } catch (e) { return priceError(res, e); }
});
api.post('/prices/:id/undo', auth, canReprice, async (req, res) => {
  try { return res.json(await undoProposal({ businessId: req.business.id, id: req.params.id })); } catch (e) { return priceError(res, e); }
});

// ---------- Catálogo público para tiendas online ----------
// GET /api/v1/catalog  con header  X-Api-Key: <clave del negocio>  (o ?key=)
api.get('/v1/catalog', async (req, res) => {
  const key = req.headers['x-api-key'] || req.query.key;
  if (!key) return res.status(401).json({ error: 'Falta X-Api-Key' });
  const { data: b } = await supabase.from('businesses').select('id, name, currency').eq('api_key', String(key)).maybeSingle();
  if (!b) return res.status(401).json({ error: 'API key inválida' });
  let q = supabase.from('products')
    .select('id, name, sku, barcode, category, brand, description, sale_price, stock, unit, parent_id, image_url, weight_kg, length_cm, width_cm, height_cm, attributes, updated_at')
    .eq('business_id', b.id).eq('active', true).eq('is_group', false).order('name');
  if (req.query.in_stock === 'true') q = q.gt('stock', 0);
  if (req.query.updated_since) q = q.gte('updated_at', String(req.query.updated_since));
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({
    business: b.name,
    currency: b.currency,
    count: data.length,
    products: data.map((p) => ({
      id: p.id, sku: p.sku, barcode: p.barcode, name: p.name, category: p.category, brand: p.brand,
      description: p.description, price: Number(p.sale_price), stock: Number(p.stock), unit: p.unit,
      group_id: p.parent_id || undefined, image: p.image_url,
      weight_kg: p.weight_kg !== null ? Number(p.weight_kg) : null,
      dimensions_cm: { length: p.length_cm, width: p.width_cm, height: p.height_cm },
      attributes: p.attributes, updated_at: p.updated_at,
    })),
  });
});
