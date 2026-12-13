import { supabase } from './supabase.js';

export const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

// Negocio elegido en el panel: el backend lo usa para saber en cuál operar
let currentBusinessId = null;
export const setCurrentBusinessId = (id) => { currentBusinessId = id; };

async function call(method, path, body, { timeoutMs = 90000 } = {}) {
  if (!API_URL) throw new Error('Falta configurar VITE_API_URL (URL del backend en Render).');
  const { data } = await supabase.auth.getSession();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { Authorization: `Bearer ${data.session?.access_token || ''}` };
    if (currentBusinessId) headers['X-Business-Id'] = currentBusinessId;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${API_URL}${path}`, {
      method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctrl.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
    return json;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('El servidor tardó demasiado. Si estuvo inactivo puede estar "despertando": probá de nuevo.');
    if (e instanceof TypeError) throw new Error('No se pudo conectar con el servidor. Puede estar despertando (plan gratis de Render): esperá unos segundos y reintentá.');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/** Llama al backend (Render) con la sesión del usuario */
export const apiPost = (path, body, opts) => call('POST', path, body ?? {}, opts);
export const apiGet = (path, opts) => call('GET', path, undefined, opts);
export const apiDelete = (path, opts) => call('DELETE', path, undefined, opts);

/** Despierta el backend (en el plan gratis de Render se duerme tras 15 min sin uso) sin esperar respuesta */
let lastWake = 0;
export function wakeServer() {
  if (!API_URL || Date.now() - lastWake < 5 * 60 * 1000) return;
  lastWake = Date.now();
  fetch(`${API_URL}/`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
}

/**
 * POST que va recibiendo avances (NDJSON): llama onStatus con cada {"status"} y devuelve el {"done"} final.
 * Si el servidor todavía responde JSON común (versión anterior), lo devuelve igual.
 */
export async function apiPostStream(path, body, onStatus, { timeoutMs = 90000 } = {}) {
  if (!API_URL) throw new Error('Falta configurar VITE_API_URL (URL del backend en Render).');
  const { data } = await supabase.auth.getSession();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { Authorization: `Bearer ${data.session?.access_token || ''}`, 'Content-Type': 'application/json' };
    if (currentBusinessId) headers['X-Business-Id'] = currentBusinessId;
    const res = await fetch(`${API_URL}${path}`, {
      method: 'POST', headers, body: JSON.stringify({ ...body, stream: true }), signal: ctrl.signal,
    });
    const isStream = (res.headers.get('content-type') || '').includes('ndjson');
    if (!res.ok || !isStream || !res.body) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
      return json;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let result;
    const handle = (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.status) onStatus?.(msg.status);
      if (msg.error) throw new Error(msg.error);
      if (msg.done) result = msg.done;
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      lines.forEach(handle);
    }
    handle(buf);
    if (!result) throw new Error('Se cortó la respuesta del asistente. Probá de nuevo.');
    return result;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('El servidor tardó demasiado. Si estuvo inactivo puede estar "despertando": probá de nuevo.');
    if (e instanceof TypeError) throw new Error('No se pudo conectar con el servidor. Puede estar despertando (plan gratis de Render): esperá unos segundos y reintentá.');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/** Avisa a las páginas que los datos cambiaron (por el asistente) */
export const notifyDataChanged = () => window.dispatchEvent(new Event('stockfacil:changed'));
export function onDataChanged(cb) {
  window.addEventListener('stockfacil:changed', cb);
  return () => window.removeEventListener('stockfacil:changed', cb);
}

/** Llama a una función de la base y lanza el error con su mensaje */
export async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
