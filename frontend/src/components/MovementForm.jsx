import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useBusiness } from '../lib/BusinessContext.jsx';
import { ADJUST_REASONS, MOVE_TYPES, flowRules, locLabel, money, num, toNumber } from '../lib/format.js';

const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

/**
 * Formulario único para venta / compra / ajuste / gasto / ingreso.
 * products: lista de productos activos
 */
export default function MovementForm({ products, initialType = 'venta', initialProductId = '', onDone, lockType = false }) {
  const { business, session, hasModule } = useBusiness();
  const rules = flowRules(hasModule, business);
  // Los tipos que este rubro deja cargar sueltos (el resto va por Recepción o Pedidos)
  const allowed = Object.keys(MOVE_TYPES).filter((k) => k !== 'transferencia'
    && !(k === 'compra' && !rules.looseBuy) && !(k === 'venta' && !rules.looseSale));
  const [type, setType] = useState(allowed.includes(initialType) ? initialType : allowed[0]);
  const [reason, setReason] = useState('');
  const [locationId, setLocationId] = useState('');
  const [locations, setLocations] = useState([]);
  const [productId, setProductId] = useState(initialProductId);
  const [quantity, setQuantity] = useState(initialType === 'ajuste' ? '' : '1');
  const [price, setPrice] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(nowLocal());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const needLoc = type === 'ajuste' && rules.adjustLocation;
  useEffect(() => {
    if (!needLoc) return;
    supabase.from('locations').select('id, code, name, zone, kind').eq('business_id', business.id).eq('active', true).order('code')
      .then(({ data }) => setLocations(data || []));
  }, [needLoc, business.id]);

  const product = useMemo(() => products.find((p) => p.id === productId), [products, productId]);
  const isCash = type === 'gasto' || type === 'ingreso';
  const cur = business.currency;

  const defaultPrice = product ? (type === 'venta' ? product.sale_price : product.unit_cost) : 0;
  const unit = price === '' ? Number(defaultPrice) : toNumber(price);
  const q = toNumber(quantity);
  const total = isCash ? toNumber(amount) : type === 'ajuste' ? 0 : q * unit;
  const profit = type === 'venta' && product ? total - q * Number(product.unit_cost) : null;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!isCash && !product) return setError('Elegí un producto.');
    if (isCash && total <= 0) return setError('Ingresá un monto mayor a 0.');
    if (!isCash && q === 0) return setError('La cantidad no puede ser 0.');
    if ((type === 'venta' || type === 'compra') && q < 0) return setError('La cantidad debe ser positiva.');
    const why = [reason === 'Otro' ? '' : reason, note.trim()].filter(Boolean).join(' · ');
    if (type === 'ajuste' && rules.adjustReason && !why) return setError('Elegí el motivo del ajuste.');
    if (needLoc && !locationId) return setError('Elegí la posición donde está la diferencia.');

    setSaving(true);
    const row = {
      business_id: business.id,
      type,
      note: (type === 'ajuste' ? why : note.trim()) || null,
      source: 'web',
      created_by: session.user.id,
      created_at: new Date(date).toISOString(),
    };
    if (isCash) row.total = total;
    else Object.assign(row, { product_id: product.id, quantity: q, unit_price: type === 'ajuste' ? 0 : unit });
    if (needLoc) row.location_id = locationId;

    const { error: err } = await supabase.from('movements').insert(row);
    setSaving(false);
    if (err) return setError(err.message);
    onDone?.();
  }

  return (
    <form onSubmit={submit} className="form">
      {!lockType && (
        <div className="segmented">
          {Object.entries(MOVE_TYPES).filter(([k]) => allowed.includes(k)).map(([k, t]) => (
            <button type="button" key={k} className={type === k ? 'on' : ''} onClick={() => { setType(k); setPrice(''); }}>
              {t.icon} {t.label}
            </button>
          ))}
        </div>
      )}

      {!isCash && (
        <label>Producto
          <select value={productId} onChange={(e) => { setProductId(e.target.value); setPrice(''); }} required>
            <option value="">Elegí un producto…</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — stock {num(p.stock)}</option>
            ))}
          </select>
        </label>
      )}

      {!isCash ? (
        <div className="row">
          <label>Cantidad{type === 'ajuste' && ' (+ suma / − resta)'}
            <input type="number" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
          </label>
          {type !== 'ajuste' && (
            <label>{type === 'venta' ? 'Precio unitario' : 'Costo unitario'}
              <input type="number" step="any" min="0" value={price} placeholder={String(defaultPrice || 0)}
                onChange={(e) => setPrice(e.target.value)} />
            </label>
          )}
        </div>
      ) : (
        <label>Monto
          <input type="number" step="any" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required autoFocus />
        </label>
      )}

      {type === 'ajuste' && (rules.adjustReason || needLoc) && (
        <div className="row">
          {rules.adjustReason && (
            <label>Motivo
              <select value={reason} onChange={(e) => setReason(e.target.value)} required>
                <option value="">Elegí el motivo…</option>
                {ADJUST_REASONS.map((r) => <option key={r}>{r}</option>)}
                <option value="Otro">Otro (escribilo en la nota)</option>
              </select>
            </label>
          )}
          {needLoc && (
            <label>Posición
              <select value={locationId} onChange={(e) => setLocationId(e.target.value)} required>
                <option value="">Elegí la posición…</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{locLabel(l)}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {type === 'ajuste' && rules.adjustReason && (
        <p className="muted small">Para revisar todo un sector o corregir varias cosas juntas usá Depósito → Conteos.</p>
      )}

      <div className="row">
        <label>{isCash ? 'Descripción' : type === 'ajuste' && reason === 'Otro' ? 'Nota (motivo)' : 'Nota (opcional)'}
          <input value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={type === 'gasto' ? 'Ej: envío, alquiler, publicidad' : type === 'ajuste' ? 'Ej: rotura, conteo' : ''} />
        </label>
        <label>Fecha
          <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>

      {type !== 'ajuste' && (
        <div className="summary">
          <span>Total: <b>{money(total, cur)}</b></span>
          {profit !== null && <span className={profit >= 0 ? 'pos' : 'neg'}>Ganancia: {money(profit, cur)}</span>}
          {type === 'venta' && product && q > Number(product.stock) && <span className="neg">Stock insuficiente ({num(product.stock)})</span>}
        </div>
      )}

      {error && <div className="alert">{error}</div>}

      <button className="btn primary" disabled={saving}>
        {saving ? 'Guardando…' : `Registrar ${MOVE_TYPES[type].label.toLowerCase()}`}
      </button>
    </form>
  );
}
