// Avisos (stock bajo, vencimientos, pedidos demorados, conteos) por Telegram a los dueños.
// Los avisos se crean en la base; este proceso los completa y los envía.
import { supabase } from './supabase.js';
import { esc } from './utils.js';

const EVERY_MS = 3 * 60 * 1000;
const ICON = { stock_bajo: '⚠️', vencimiento: '⏰', pedido_demorado: '📦', conteo: '📋' };
let running = false;

export async function notifyTick(telegram) {
  if (running) return;
  running = true;
  try {
    const { data: list, error } = await supabase.from('businesses').select('id').contains('modules', ['notificaciones']);
    if (error) throw error;
    for (const b of list || []) {
      await supabase.rpc('refresh_notifications', { p_business: b.id });
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { data: notes } = await supabase.from('notifications').select('id, kind, title, body')
        .eq('business_id', b.id).is('sent_at', null).gte('created_at', since).order('created_at').limit(20);
      if (!notes?.length) continue;
      const { data: owners } = await supabase.from('business_members').select('user_id')
        .eq('business_id', b.id).eq('role', 'dueno');
      const ownerIds = (owners || []).map((o) => o.user_id);
      const { data: links } = ownerIds.length
        ? await supabase.from('telegram_links').select('chat_id').eq('business_id', b.id).in('user_id', ownerIds)
        : { data: [] };
      const text = notes.map((n) => `${ICON[n.kind] || '🔔'} <b>${esc(n.title)}</b>${n.body ? `\n${esc(n.body)}` : ''}`).join('\n\n');
      for (const l of links || []) {
        await telegram.sendMessage(l.chat_id, text.slice(0, 4000), { parse_mode: 'HTML' })
          .catch((e) => console.warn('[avisos] no se pudo enviar a', l.chat_id, e.message));
      }
      await supabase.from('notifications').update({ sent_at: new Date().toISOString() }).in('id', notes.map((n) => n.id));
    }
  } catch (e) {
    console.warn('[avisos]', e.message || e);
  } finally {
    running = false;
  }
}

export function startNotifier(telegram) {
  setTimeout(() => notifyTick(telegram), 20000);
  return setInterval(() => notifyTick(telegram), EVERY_MS);
}
