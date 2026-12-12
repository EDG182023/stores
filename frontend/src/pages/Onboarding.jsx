import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { BUSINESS_FIELDS, useBusiness } from '../lib/BusinessContext.jsx';
import { CURRENCIES } from '../lib/format.js';

/** Alta de negocio: una sola pregunta importante, "¿qué vendés?" */
export function NewBusinessForm({ onCreated, compact = false }) {
  const { session } = useBusiness();
  const [rubros, setRubros] = useState([]);
  const [rubro, setRubro] = useState('');
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('ARS');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('rubros').select('*').order('sort').then(({ data, error: err }) => {
      if (err) setError(/rubros/.test(err.message) ? 'Falta actualizar la base: corré migration_003 en Supabase.' : err.message);
      setRubros(data || []);
    });
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (!rubro) return setError('Elegí qué vendés.');
    setBusy(true); setError('');
    const { data, error: err } = await supabase.from('businesses')
      .insert({ owner_id: session.user.id, name: name.trim(), currency, rubro })
      .select(BUSINESS_FIELDS).single();
    setBusy(false);
    if (err) return setError(err.message);
    onCreated(data);
  }

  const chosen = rubros.find((r) => r.code === rubro);
  return (
    <form className="form" onSubmit={submit}>
      <label>¿Qué vendés?</label>
      <div className="rubros">
        {rubros.map((r) => (
          <button type="button" key={r.code} className={`rubro${rubro === r.code ? ' on' : ''}`} onClick={() => setRubro(r.code)}>
            <div className="ico">{r.icon}</div>
            <div className="ttl">{r.name}</div>
            <div className="muted small">{r.description}</div>
          </button>
        ))}
      </div>
      {chosen?.plan === 'industrial' && (
        <p className="notice small">Arrancás con lo básico. Ubicaciones, lotes, pedidos y picking los habilita el administrador de StockFácil.</p>
      )}
      <label>Nombre del negocio
        <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Ej: Kiosco La Esquina" autoFocus={!compact} />
      </label>
      <label>Moneda
        <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary" disabled={busy}>{busy ? 'Creando…' : 'Empezar'}</button>
    </form>
  );
}

export default function Onboarding() {
  const { reload, error } = useBusiness();
  return (
    <div className="auth">
      <div className="auth-card" style={{ maxWidth: 560 }}>
        <div className="brand big"><span>🏪</span> Tu negocio</div>
        <p className="muted">Contanos qué vendés y te armamos el sistema a medida. Si te invitaron a un negocio, entrá con el mismo email de la invitación.</p>
        {error && <div className="alert">{error}</div>}
        <NewBusinessForm onCreated={(b) => reload(b.id)} />
        <button className="link" onClick={() => supabase.auth.signOut()}>Cerrar sesión</button>
      </div>
    </div>
  );
}
