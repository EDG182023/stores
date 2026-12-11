import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';

// Pantalla de consentimiento del servidor OAuth de Supabase.
// La usan aplicaciones externas (por ejemplo ChatGPT con el conector "mcp-stock")
// para pedir permiso de acceso a la cuenta de StockFácil del usuario.
// Supabase redirige acá con ?authorization_id=... ; el usuario ya inició sesión (ver App.jsx).
export default function OAuthConsent() {
  const authorizationId = new URLSearchParams(window.location.search).get('authorization_id');
  const [details, setDetails] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authorizationId) {
      setError('Falta el identificador de autorización en la dirección.');
      return;
    }
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error: err }) => {
      if (err) {
        // Sesión vencida o cerrada en el servidor (por ejemplo, tras cambiar la contraseña):
        // se cierra la sesión local y App muestra el login sin perder esta dirección.
        const msg = `${err.code ?? ''} ${err.message ?? ''}`;
        if (/session_not_found|session missing|jwt expired|invalid jwt/i.test(msg)) {
          supabase.auth.signOut({ scope: 'local' });
          return;
        }
        return setError(err.message);
      }
      if (data && !('authorization_id' in data) && data.redirect_url) {
        // Ya había dado permiso antes: vuelve directo a la aplicación
        window.location.href = data.redirect_url;
        return;
      }
      setDetails(data);
    });
  }, [authorizationId]);

  async function decide(approve) {
    setBusy(true);
    setError(null);
    const oauth = supabase.auth.oauth;
    const { data, error: err } = approve
      ? await oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
      : await oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (err) {
      setError(err.message);
      setBusy(false);
      return;
    }
    window.location.href = data.redirect_url;
  }

  const clientName = details?.client?.name || 'Una aplicación';
  let destino = '';
  try { destino = details?.redirect_uri ? new URL(details.redirect_uri).host : ''; } catch { /* ignore */ }

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand big"><span>📦</span> StockFácil</div>
        {error && <div className="alert">{error}</div>}
        {!error && !details && <p className="muted">Cargando…</p>}
        {details && (
          <>
            <p><strong>{clientName}</strong> quiere acceder a tu cuenta de StockFácil.</p>
            <p className="muted">
              Va a poder consultar tus productos y registrar compras, ventas y ajustes en tu negocio,
              a nombre de <strong>{details.user?.email}</strong>.
              {destino && <> Volverás a <strong>{destino}</strong>.</>}
            </p>
            <div className="form">
              <button className="btn primary" disabled={busy} onClick={() => decide(true)}>
                {busy ? '…' : 'Permitir acceso'}
              </button>
              <button className="btn ghost" disabled={busy} onClick={() => decide(false)}>
                Cancelar
              </button>
            </div>
          </>
        )}
        <div className="auth-links">
          <button className="link" onClick={() => supabase.auth.signOut()}>
            No soy yo: cerrar sesión
          </button>
        </div>
      </div>
    </div>
  );
}
