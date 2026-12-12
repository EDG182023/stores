import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import PublicLayout from './PublicLayout.jsx';
import { LEGAL } from '../../lib/legal.js';
import { API_URL } from '../../lib/api.js';
import { supabase } from '../../lib/supabase.js';

/**
 * Botón de baja y de arrepentimiento (Disposición 954/2025): se usa sin iniciar
 * sesión y devuelve en el acto el código de trámite. Si hay sesión del dueño,
 * la suscripción se cancela en el momento.
 */
export default function Baja({ session }) {
  const [params] = useSearchParams();
  const [kind, setKind] = useState(params.get('tipo') === 'arrepentimiento' ? 'arrepentimiento' : 'baja');
  const [email, setEmail] = useState(session?.user?.email || '');
  const [businessName, setBusinessName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (!API_URL) throw new Error('El servicio no está disponible en este momento.');
      const headers = { 'Content-Type': 'application/json' };
      const { data } = await supabase.auth.getSession();
      if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
      const biz = localStorage.getItem('stockfacil-business');
      if (data.session && biz) headers['X-Business-Id'] = biz;
      const res = await fetch(`${API_URL}/api/baja`, {
        method: 'POST', headers, body: JSON.stringify({ kind, email, business_name: businessName, message }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
      setDone(json);
    } catch (err) {
      setError(`${err.message} Si no funciona, escribinos a ${LEGAL.email} y lo hacemos a mano.`);
    } finally {
      setBusy(false);
    }
  }

  const arr = kind === 'arrepentimiento';
  return (
    <PublicLayout loggedIn={Boolean(session)}>
      <article className="legal baja">
        <h1>{arr ? 'Botón de arrepentimiento' : 'Botón de baja'}</h1>
        <div className="segmented">
          <button type="button" className={!arr ? 'on' : ''} onClick={() => { setKind('baja'); setDone(null); }}>Darme de baja</button>
          <button type="button" className={arr ? 'on' : ''} onClick={() => { setKind('arrepentimiento'); setDone(null); }}>Me arrepiento de la compra</button>
        </div>

        {done ? (
          <div className="card">
            <div className="notice">Recibimos tu pedido ✓</div>
            <p>Tu código de trámite es:</p>
            <p className="baja-code">{done.code}</p>
            <p className="muted">Guardalo: sirve como constancia.{' '}
              {done.auto_cancelled
                ? 'La suscripción ya quedó cancelada en Mercado Pago, así que no habrá más cobros.'
                : 'Vamos a procesar el pedido y te confirmamos por email dentro de las 24 horas.'}
              {arr && ' Te devolvemos el total cobrado por el mismo medio de pago.'}
            </p>
          </div>
        ) : (
          <>
            <p className="muted">
              {arr
                ? 'Si contrataste un plan pago hace 10 días corridos o menos, podés arrepentirte sin costo y te devolvemos todo lo cobrado.'
                : 'Podés darte de baja cuando quieras, sin costo. No se hacen más cobros y seguís usando el sistema hasta el fin del período que ya pagaste.'}
              {' '}No hace falta iniciar sesión. Te damos el código de trámite en el momento.
            </p>
            <form className="form card" onSubmit={submit}>
              <label>Email con el que te registraste
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={Boolean(session)} />
              </label>
              {!session && (
                <label>Nombre del negocio (opcional)
                  <input value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
                </label>
              )}
              <label>Comentario (opcional)
                <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Si querés, contanos por qué" />
              </label>
              {session && <p className="muted small">Iniciaste sesión: si sos el dueño del negocio, la suscripción se cancela en el acto.</p>}
              {error && <div className="alert">{error}</div>}
              <button className="btn red" disabled={busy}>{busy ? 'Enviando…' : arr ? 'Arrepentirme' : 'Darme de baja'}</button>
            </form>
            <p className="muted small">Más información en los <Link to="/terminos">términos y condiciones</Link>.</p>
          </>
        )}
      </article>
    </PublicLayout>
  );
}
