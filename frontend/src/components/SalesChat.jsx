import { useEffect, useRef, useState } from 'react';
import { API_URL } from '../lib/api.js';

// Vendedor IA de la landing: responde dudas, recomienda plan y lleva a la prueba gratis.
// Abre solo si la URL trae ?chat=1 (sirve para los anuncios que dicen "preguntale a nuestro asistente").

const KEY = 'sf_sales_chat';
const GREETING = '¡Hola! 👋 Soy el asistente de StockFácil. Contame qué negocio tenés y qué te gustaría resolver (faltantes, saber cuánto ganás, ordenar el depósito…) y te digo cómo te ayuda.';
const SUGGESTIONS = ['Tengo una tienda de ropa', 'Tengo un kiosco o almacén', 'Tengo una distribuidora', '¿Cuánto cuesta?'];

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved?.id && Array.isArray(saved.messages)) return saved;
  } catch { /* nada guardado */ }
  const id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');
  return { id, messages: [] };
}

function sourceFromUrl() {
  const p = new URLSearchParams(window.location.search);
  const parts = ['utm_source', 'utm_campaign', 'utm_content'].map((k) => p.get(k)).filter(Boolean);
  return parts.length ? parts.join(' / ').slice(0, 120) : 'landing';
}

/** Convierte los links del texto en enlaces */
function Text({ text }) {
  const parts = text.split(/(https?:\/\/[^\s)]+|\/ingresar\?crear=1)/g);
  return parts.map((p, i) => (/^(https?:\/\/|\/ingresar)/.test(p)
    ? <a key={i} href={p} target={p.startsWith('/') ? undefined : '_blank'} rel="noreferrer">{p.startsWith('/') ? 'Crear mi cuenta gratis' : p}</a>
    : <span key={i}>{p}</span>));
}

export default function SalesChat() {
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get('chat') === '1');
  const [state, setState] = useState(load);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const source = useRef(sourceFromUrl());

  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  useEffect(() => { listRef.current?.scrollTo(0, listRef.current.scrollHeight); }, [state.messages, busy, open]);
  // Despierta el servidor apenas se abre el chat (Render gratis se duerme)
  useEffect(() => { if (open && API_URL) fetch(`${API_URL}/api/status`).catch(() => {}); }, [open]);

  async function send(text) {
    const content = text.trim();
    if (!content || busy) return;
    setError('');
    const messages = [...state.messages, { role: 'user', content }];
    setState((s) => ({ ...s, messages }));
    setInput('');
    setBusy(true);
    try {
      if (!API_URL) throw new Error('El asistente no está disponible ahora.');
      const res = await fetch(`${API_URL}/api/ventas/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: state.id, messages, source: source.current }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'No pude responder ahora.');
      setState((s) => ({ ...s, messages: [...messages, { role: 'assistant', content: json.reply }] }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button className="fab sales-fab" onClick={() => setOpen(true)} aria-label="Hablar con el asistente">
        💬 <span>¿Dudas? Preguntame</span>
      </button>
    );
  }

  return (
    <div className="assistant" role="dialog" aria-label="Asistente de StockFácil">
      <div className="assistant-head">
        <div>
          <div className="strong">💬 Asistente de StockFácil</div>
          <div className="muted small">Te respondo al instante</div>
        </div>
        <button className="icon-btn" title="Cerrar" onClick={() => setOpen(false)}>✕</button>
      </div>
      <div className="assistant-body" ref={listRef}>
        <div className="bubble bot">{GREETING}</div>
        {!state.messages.length && (
          <div className="chips">
            {SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        {state.messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role === 'assistant' ? 'bot' : 'me'}`}><Text text={m.content} /></div>
        ))}
        {busy && <div className="bubble bot typing"><span /><span /><span /></div>}
      </div>
      {error && <div className="assistant-error">{error}</div>}
      <form className="assistant-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea rows={1} value={input} placeholder="Escribí tu consulta…" maxLength={1500}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); } }} />
        <button className="btn primary" disabled={busy || !input.trim()}>Enviar</button>
      </form>
      <p className="muted small sales-note">No compartas contraseñas ni datos de tarjeta. Ver <a href="/privacidad">privacidad</a>.</p>
    </div>
  );
}
