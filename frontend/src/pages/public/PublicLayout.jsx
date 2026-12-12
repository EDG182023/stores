import { Link } from 'react-router-dom';
import { LEGAL, whatsappUrl } from '../../lib/legal.js';

/** Marco de las páginas públicas: cabecera simple y pie con los links legales y el botón de baja */
export default function PublicLayout({ children, loggedIn }) {
  const wa = whatsappUrl();
  return (
    <div className="pub">
      <header className="pub-head">
        <Link to="/" className="brand"><span>📦</span> StockFácil</Link>
        <nav className="pub-nav">
          <a href="/#precios">Precios</a>
          {loggedIn
            ? <Link className="btn primary small" to="/">Ir al panel</Link>
            : <><Link to="/ingresar">Ingresar</Link><Link className="btn primary small" to="/ingresar?crear=1">Probá gratis</Link></>}
        </nav>
      </header>
      <main className="pub-main">{children}</main>
      <footer className="pub-foot">
        <div className="pub-foot-links">
          <Link to="/terminos">Términos y condiciones</Link>
          <Link to="/privacidad">Política de privacidad</Link>
          {wa && <a href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
          <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>
          <Link className="baja-link" to="/baja">Botón de baja</Link>
          <Link className="baja-link" to="/baja?tipo=arrepentimiento">Botón de arrepentimiento</Link>
        </div>
        <p className="muted small">© {new Date().getFullYear()} {LEGAL.owner} · CUIT {LEGAL.cuit} · {LEGAL.address}</p>
        <p className="muted small">
          Defensa de las y los consumidores. Para reclamos ingrese <a href="https://www.argentina.gob.ar/produccion/defensadelconsumidor/formulario" target="_blank" rel="noreferrer">aquí</a>.
        </p>
      </footer>
    </div>
  );
}
