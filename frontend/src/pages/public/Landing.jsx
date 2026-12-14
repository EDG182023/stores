import { Link } from 'react-router-dom';
import PublicLayout from './PublicLayout.jsx';
import SalesChat from '../../components/SalesChat.jsx';
import { PLANS, whatsappUrl } from '../../lib/legal.js';

const FEATURES = [
  ['🎙️', 'Con un audio', '"Vendí 2 remeras negras" y el stock se actualiza solo. También por Telegram.'],
  ['📸', 'Con una foto', 'Le mostrás un artículo y lo reconoce: te dice cuál es, cuánto queda y a qué precio.'],
  ['💲', 'Remarcá con la lista del proveedor', 'Subís la lista en PDF, Excel o foto y la IA te propone los precios nuevos sin perder margen.'],
  ['📊', 'Ganancia real', 'Ventas, gastos, margen y caja del día, la semana o el mes, desde el celu.'],
  ['📥', 'Sin cargar todo a mano', 'Subí tu planilla de Excel con los productos y empezás en minutos.'],
  ['👥', 'Tu equipo', 'Vendedores, encargados y depósito, cada uno con lo que tiene que ver.'],
  ['🏬', 'Crece con vos', 'Depósitos, lotes, vencimientos, pedidos y picking cuando los necesites.'],
];

export default function Landing({ loggedIn }) {
  const wa = whatsappUrl();
  return (
    <PublicLayout loggedIn={loggedIn}>
      <section className="hero">
        <h1>El stock de tu negocio, con un audio desde el celu</h1>
        <p className="lead muted">Stock, ventas y ganancias para kioscos, tiendas de ropa, almacenes, distribuidoras y depósitos. Con un asistente que entiende lo que le decís.</p>
        <div className="btn-group hero-cta">
          <Link className="btn primary" to="/ingresar?crear=1">Probá 14 días gratis</Link>
          {wa && <a className="btn ghost" href={wa} target="_blank" rel="noreferrer">💬 Consultanos por WhatsApp</a>}
        </div>
        <p className="muted small">Sin tarjeta. Si no te sirve, no pagás nada.</p>
      </section>

      <section className="pub-features">
        {FEATURES.map(([icon, title, text]) => (
          <div key={title} className="card">
            <div className="feat-icon">{icon}</div>
            <h3>{title}</h3>
            <p className="muted">{text}</p>
          </div>
        ))}
      </section>

      <section className="card pub-remarcador">
        <div>
          <span className="badge green">Nuevo</span>
          <h2>Llegó la lista nueva del proveedor: remarcá en 2 minutos</h2>
          <p className="muted">
            Subí el PDF, el Excel o una foto de la lista (o mandala por Telegram). La IA encuentra cada artículo en tu catálogo,
            calcula el costo nuevo con tu descuento e IVA y te propone el precio de venta que mantiene tu margen, redondeado.
            Revisás, tocás <b>Aplicar</b> y listo. Si algo no te convence, lo deshacés.
          </p>
        </div>
        <ol className="muted">
          <li>📄 Subís la lista como te la manda el proveedor</li>
          <li>🔎 Empareja por código o por nombre, aunque se escriban distinto</li>
          <li>💲 Te muestra cuánto subió cada costo y el precio nuevo</li>
          <li>✅ Aplicás todo junto, sin tocar producto por producto</li>
        </ol>
      </section>

      <section id="precios" className="pub-pricing">
        <h2>Precios</h2>
        <p className="muted">14 días gratis con todo habilitado. Después elegís el plan. Precio final por mes; cancelás cuando quieras desde el panel o con el botón de baja.</p>
        <div className="plan-grid">
          {PLANS.map((p) => (
            <div key={p.code} className={`card plan-card${p.featured ? ' on' : ''}`}>
              {p.featured && <span className="badge blue">El más elegido</span>}
              <h3>{p.name}</h3>
              <div className="plan-price">$ {p.price.toLocaleString('es-AR')}<span className="muted small"> / mes</span></div>
              <p className="muted small">{p.tagline}</p>
              <ul className="small">{p.features.map((f) => <li key={f}>{f}</li>)}</ul>
              <Link className={`btn ${p.featured ? 'primary' : 'ghost'}`} to="/ingresar?crear=1">Empezar gratis</Link>
            </div>
          ))}
        </div>
        <p className="muted small">Pago anual: 2 meses de regalo. Cobro mensual automático con Mercado Pago.</p>
      </section>
      <SalesChat />
    </PublicLayout>
  );
}
