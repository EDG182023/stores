// Vendedor IA de la landing: atiende a quien llega desde un anuncio o las redes,
// responde dudas, recomienda un plan, lo lleva a crear la cuenta de prueba y guarda
// el contacto (tabla leads, migration_013). No escribe a nadie por su cuenta: sólo
// contesta a quien le habla.
import { supabase } from './supabase.js';
import { chat, aiEnabled } from './llm.js';

const SITE = () => (process.env.FRONTEND_URL || '').replace(/\/$/, '');
const MAX_TURNS = 30;          // mensajes por conversación que se mandan a la IA
const MAX_CHARS = 1500;        // largo máximo de cada mensaje del visitante

// Planes de respaldo si no se puede leer plan_prices (los mismos de migration_005)
const FALLBACK_PLANS = [
  { code: 'emprendedor', kind: 'plan', name: 'Emprendedor', price_month: 14900, description: 'Stock, ventas, caja, variantes, código de barras, asistente (150 mensajes por mes), 2 usuarios.' },
  { code: 'comercio', kind: 'plan', name: 'Comercio', price_month: 29900, description: 'Todo lo de Emprendedor + avisos de stock bajo, asistente sin tope, 5 usuarios con roles.' },
  { code: 'industrial', kind: 'plan', name: 'Industrial', price_month: 69900, description: 'Todo + depósitos y posiciones, lotes y vencimientos, series, recepción, pedidos y picking, auditoría, usuarios ilimitados.' },
];

let plansCache = { at: 0, rows: null };
async function loadPlans() {
  if (plansCache.rows && Date.now() - plansCache.at < 10 * 60_000) return plansCache.rows;
  const { data, error } = await supabase.from('plan_prices')
    .select('code, kind, name, description, price_month, max_users, ai_monthly, active, sort')
    .eq('active', true).order('sort');
  const rows = !error && data?.length ? data : FALLBACK_PLANS;
  plansCache = { at: Date.now(), rows };
  return rows;
}

const money = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;

export function salesPrompt(plans, site = SITE()) {
  const planLines = plans.filter((p) => p.kind === 'plan')
    .map((p) => `- ${p.name}: ${money(p.price_month)} por mes. ${p.description}`).join('\n');
  const addons = plans.filter((p) => p.kind === 'addon');
  const addonLine = addons.length
    ? `Adicionales sueltos: ${addons.map((a) => `${a.name} ${money(a.price_month)}`).join(', ')} por mes.`
    : '';
  const signup = site ? `${site}/ingresar?crear=1` : '/ingresar?crear=1';
  return `Sos el asistente de ventas de StockFácil, un sistema de stock para negocios de Argentina.
Hablás en español rioplatense, con "vos", cálido y directo. Respuestas cortas: 2 a 4 oraciones, sin listas largas.

Tu trabajo:
1. Entender qué negocio tiene la persona y cuál es su problema (faltantes, no saber cuánto gana, empleados, depósito desordenado, carga de productos, vencimientos).
2. Explicar cómo StockFácil le resuelve ESE problema, con un ejemplo concreto de su rubro.
3. Recomendar UN plan y ofrecerle empezar la prueba gratis: ${signup}
4. Cuando la persona da su nombre, su rubro, un WhatsApp o un email, usá la herramienta guardar_contacto (podés llamarla más de una vez a medida que te cuenta más).
5. Si pide hablar con una persona, tiene un problema con su cuenta o un caso que no sabés resolver, pedile un WhatsApp o email y usá derivar_a_persona.

Qué hace StockFácil:
- Stock, ventas, gastos, caja y ganancia real, desde el celular o la compu.
- Asistente con IA: se le habla con audios o texto ("vendí 2 remeras negras M") y registra todo; reconoce productos por foto. Funciona en la web y en Telegram.
- Importa los productos desde un Excel en minutos. Variantes (talle y color), código de barras, lista de reposición sugerida, avisos de stock bajo.
- Remarcador: se sube la lista del proveedor (PDF, Excel o foto) y propone los precios nuevos manteniendo el margen.
- Usuarios con roles: el vendedor no ve costos ni ganancias.
- Nivel depósito: posiciones, recepción, pedidos y picking con el celular como lector, lotes y vencimientos (sale primero lo que vence antes), números de serie y auditoría. Sin implementación.

Planes (precio final por mes, cobro automático con Mercado Pago, se cancela cuando quiera):
${planLines}
${addonLine}
Pago anual: 2 meses de regalo. Prueba gratis de 14 días con todo habilitado y sin tarjeta.

Lo que NO tiene todavía (decilo con honestidad si preguntan, nunca lo prometas): factura electrónica de ARCA/AFIP (convive con el facturador que ya usan), cuenta corriente o fiado de clientes, integración automática con Mercado Libre o Tiendanube, app nativa (es web y funciona en el navegador del celular).

Reglas:
- No inventes precios, descuentos, funciones ni plazos. Si no sabés algo, decí que lo consultás y ofrecé derivar a una persona.
- No pidas contraseñas, datos de tarjeta ni DNI.
- Si la persona no quiere dejar datos, está bien: dale igual el link de la prueba.
- No hables de otros temas que no sean StockFácil y la gestión de su negocio.`;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'guardar_contacto',
      description: 'Guarda o completa los datos de la persona interesada. Mandá sólo lo que ella dijo.',
      parameters: {
        type: 'object',
        properties: {
          nombre: { type: 'string' },
          negocio: { type: 'string', description: 'Nombre del negocio o marca' },
          rubro: { type: 'string', description: 'Ej.: ropa, kiosco, almacén, distribuidora, ferretería, depósito' },
          whatsapp: { type: 'string' },
          email: { type: 'string' },
          problema: { type: 'string', description: 'El problema principal que quiere resolver, en pocas palabras' },
          plan_sugerido: { type: 'string', enum: ['emprendedor', 'comercio', 'industrial'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'derivar_a_persona',
      description: 'Marca la conversación para que la atienda una persona del equipo.',
      parameters: {
        type: 'object',
        properties: { motivo: { type: 'string' } },
        required: ['motivo'],
      },
    },
  },
];

const clip = (v, n = 200) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, n) : null;
};
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Limpia lo que propone la IA antes de guardarlo */
export function cleanLead(args = {}) {
  const phone = clip(args.whatsapp, 40)?.replace(/[^\d+]/g, '') || null;
  const email = clip(args.email, 200)?.toLowerCase() || null;
  const plan = ['emprendedor', 'comercio', 'industrial'].includes(args.plan_sugerido) ? args.plan_sugerido : null;
  const out = {
    name: clip(args.nombre, 120),
    business_name: clip(args.negocio, 160),
    rubro: clip(args.rubro, 80),
    phone: phone && phone.replace(/\D/g, '').length >= 8 ? phone : null,
    email: email && EMAIL.test(email) ? email : null,
    problem: clip(args.problema, 400),
    suggested_plan: plan,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null));
}

/** Recorta y valida la conversación que manda el navegador */
export function cleanMessages(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
}

// Freno contra abuso: 40 mensajes por hora por IP
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 40;
}

async function notifyTeam(text) {
  const chatId = process.env.SALES_NOTIFY_CHAT_ID;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!chatId || !token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  }).catch((e) => console.warn('[ventas] aviso a Telegram falló', e.message));
}

async function saveLead(sessionId, fields, transcript, source) {
  const { data: prev } = await supabase.from('leads').select('*').eq('session_id', sessionId).maybeSingle();
  const row = { ...(prev || {}), ...fields, session_id: sessionId, transcript, source: prev?.source || source, updated_at: new Date().toISOString() };
  delete row.id; delete row.created_at;
  const { error } = await supabase.from('leads').upsert(row, { onConflict: 'session_id' });
  if (error) { console.error('[ventas] no se guardó el contacto', error.message); return null; }
  return { isNew: !prev, row };
}

function summary(row) {
  return [row.name, row.business_name, row.rubro, row.phone, row.email].filter(Boolean).join(' · ');
}

// Las consultas de quien no llegó a ser cliente se borran a los 12 meses (política de privacidad)
let lastCleanup = 0;
function cleanupOldLeads() {
  if (Date.now() - lastCleanup < 86_400_000) return;
  lastCleanup = Date.now();
  const limit = new Date(Date.now() - 365 * 86_400_000).toISOString();
  supabase.from('leads').delete().lt('updated_at', limit).neq('status', 'cliente')
    .then(({ error }) => { if (error) console.warn('[ventas] limpieza', error.message); });
}

/** POST /api/ventas/chat  { session_id, messages: [{role, content}], source? } */
export async function salesChatHandler(req, res) {
  if (tooMany(req.ip)) return res.status(429).json({ error: 'Muchos mensajes seguidos. Esperá un ratito y seguimos.' });
  const sessionId = String(req.body?.session_id || '').replace(/[^\w-]/g, '').slice(0, 64);
  const source = clip(req.body?.source, 120) || 'landing';
  const messages = cleanMessages(req.body?.messages);
  if (!sessionId || !messages.length || messages.at(-1).role !== 'user') {
    return res.status(400).json({ error: 'Mensaje vacío' });
  }
  cleanupOldLeads();
  if (!aiEnabled()) {
    return res.json({ reply: 'Ahora no puedo responder. Podés empezar la prueba gratis desde "Probá 14 días gratis" o escribirnos por WhatsApp.' });
  }
  try {
    const plans = await loadPlans();
    const convo = [{ role: 'system', content: salesPrompt(plans) }, ...messages];
    let reply = '';
    for (let round = 0; round < 3; round += 1) {
      const { message } = await chat({ messages: convo, tools: TOOLS, tool_choice: 'auto', temperature: 0.4, max_tokens: 600 });
      const calls = message.tool_calls || [];
      if (!calls.length) { reply = (message.content || '').trim(); break; }
      convo.push({ role: 'assistant', content: message.content || null, tool_calls: calls });
      for (const call of calls) {
        let args = {};
        try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* argumentos inválidos */ }
        const transcript = [...messages].slice(-MAX_TURNS);
        let result = 'ok';
        if (call.function?.name === 'guardar_contacto') {
          const saved = await saveLead(sessionId, cleanLead(args), transcript, source);
          result = saved ? 'Contacto guardado.' : 'No se pudo guardar, seguí la conversación igual.';
          if (saved?.isNew && (saved.row.phone || saved.row.email)) {
            await notifyTeam(`🟢 Nuevo interesado en StockFácil: ${summary(saved.row)}${saved.row.problem ? `\nProblema: ${saved.row.problem}` : ''}`);
          }
        } else if (call.function?.name === 'derivar_a_persona') {
          const saved = await saveLead(sessionId, { needs_human: true, human_reason: clip(args.motivo, 400) }, transcript, source);
          result = saved ? 'Derivado. Decile que una persona del equipo le escribe a la brevedad.' : 'No se pudo derivar.';
          if (saved) await notifyTeam(`🙋 Pide hablar con una persona: ${summary(saved.row) || 'sin datos todavía'}\nMotivo: ${clip(args.motivo, 400) || '-'}`);
        }
        convo.push({ role: 'tool', tool_call_id: call.id, name: call.function?.name, content: result });
      }
    }
    if (!reply) reply = '¿Te ayudo con algo más? Si querés, podés empezar la prueba gratis de 14 días ahora mismo.';
    // Guarda la conversación de quien ya dejó datos, para poder leerla en Administración
    const { data: lead } = await supabase.from('leads').select('id').eq('session_id', sessionId).maybeSingle();
    if (lead) {
      await supabase.from('leads').update({
        transcript: [...messages, { role: 'assistant', content: reply }].slice(-MAX_TURNS), updated_at: new Date().toISOString(),
      }).eq('id', lead.id);
    }
    return res.json({ reply });
  } catch (e) {
    console.error('[ventas]', e.message);
    return res.status(e.status === 429 ? 503 : 500).json({ error: 'No pude responder ahora. Probá de nuevo en un momento.' });
  }
}
