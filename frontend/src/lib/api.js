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
