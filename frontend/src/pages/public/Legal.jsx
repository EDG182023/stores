import { Link } from 'react-router-dom';
import PublicLayout from './PublicLayout.jsx';
import { LEGAL } from '../../lib/legal.js';

// Textos base. Antes de cobrar conviene que los revise un abogado y completar
// los datos del titular (variables VITE_LEGAL_* en Vercel).

export function Terms({ loggedIn }) {
  const L = LEGAL;
  return (
    <PublicLayout loggedIn={loggedIn}>
      <article className="legal">
        <h1>Términos y condiciones</h1>
        <p className="muted">Última actualización: {L.updated}</p>

        <h2>1. Quiénes somos y qué es el servicio</h2>
        <p>{L.brand} es un sistema online de gestión de stock, ventas y caja con un asistente de inteligencia artificial, que se usa desde la web y desde Telegram. Lo presta {L.owner}, CUIT {L.cuit}, con domicilio en {L.address} (en adelante, "nosotros"). Contacto: <a href={`mailto:${L.email}`}>{L.email}</a>.</p>
        <p>Al crear una cuenta aceptás estos términos y la <Link to="/privacidad">política de privacidad</Link>.</p>

        <h2>2. Cuenta</h2>
        <p>Para usar el servicio tenés que registrarte con un email válido y ser mayor de 18 años o actuar en nombre de un negocio. Sos responsable de cuidar tu contraseña y de lo que hagan los usuarios que invites a tu negocio.</p>

        <h2>3. Prueba gratis</h2>
        <p>Cada negocio nuevo tiene 14 días de prueba gratis con todas las funciones, sin cargar tarjeta. Si al terminar no elegís un plan, la cuenta queda en solo lectura: podés ver y exportar tus datos, pero no cargar nuevos. No se borra nada.</p>

        <h2>4. Planes, precios y cobro</h2>
        <ul>
          <li>Los planes y precios vigentes están publicados en la <a href="/#precios">página de precios</a> y en la sección Plan del panel. Son precios finales en pesos argentinos.</li>
          <li>El cobro es automático y se renueva cada mes (o cada año si elegís el pago anual) a través de Mercado Pago, hasta que lo canceles. Nosotros no vemos ni guardamos los datos de tu tarjeta.</li>
          <li>Si cambiás de plan, el cambio se aplica en el momento y el nuevo monto se cobra desde el próximo período, sin prorrateos.</li>
          <li>Si modificamos los precios te avisamos por email con al menos 30 días de anticipación. Si no estás de acuerdo podés darte de baja antes de que se apliquen.</li>
          <li>Si un cobro no se puede hacer, tenés 7 días para regularizarlo. Pasado ese plazo la cuenta queda en solo lectura hasta que se pague; tus datos se conservan.</li>
        </ul>

        <h2>5. Baja del servicio</h2>
        <p>Podés darte de baja cuando quieras, sin costo ni penalidad, desde el <Link to="/baja">Botón de baja</Link> (visible en todas las páginas, sin necesidad de iniciar sesión) o desde Plan → Cancelar suscripción. Te damos un código de trámite en el momento. No se hacen más cobros y seguís usando el sistema hasta el fin del período ya pagado.</p>

        <h2>6. Derecho de arrepentimiento</h2>
        <p>Por tratarse de una contratación a distancia, tenés derecho a revocar la aceptación dentro de los 10 días corridos desde que contrataste el plan pago, sin responsabilidad ni costo alguno (art. 34 de la Ley 24.240 y art. 1110 del Código Civil y Comercial). Lo podés hacer desde el <Link to="/baja?tipo=arrepentimiento">Botón de arrepentimiento</Link>. Te devolvemos el total cobrado por el mismo medio de pago.</p>

        <h2>7. Tus datos son tuyos</h2>
        <p>Los productos, movimientos, clientes y demás información que cargás son de tu propiedad. Los usamos sólo para prestarte el servicio, como explica la <Link to="/privacidad">política de privacidad</Link>. Si te das de baja, conservamos tus datos 90 días por si querés volver o pedir una copia; después los eliminamos, salvo lo que la ley nos obligue a guardar.</p>

        <h2>8. Asistente de inteligencia artificial</h2>
        <p>El asistente interpreta textos, fotos y audios y puede equivocarse. Antes de confirmar operaciones importantes revisá lo que propone. Las cantidades y precios que quedan guardados son los que se ven en el panel.</p>

        <h2>9. Qué no hace {L.brand}</h2>
        <p>{L.brand} no es un controlador fiscal ni emite facturas electrónicas de ARCA. Los tickets y comprobantes que genera son internos y no reemplazan la factura. La información contable y de ganancias es orientativa.</p>

        <h2>10. Uso aceptable</h2>
        <p>No podés usar el servicio para actividades ilegales, intentar acceder a datos de otros negocios, sobrecargar el sistema a propósito ni revender el acceso. Si lo hacés podemos suspender la cuenta, avisándote antes salvo que sea urgente.</p>

        <h2>11. Disponibilidad</h2>
        <p>Trabajamos para que el servicio esté disponible siempre, pero puede haber cortes por mantenimiento o fallas de proveedores. Hacemos copias de seguridad de la base de datos. Si un corte largo te afecta, escribinos.</p>

        <h2>12. Responsabilidad</h2>
        <p>Respondemos por el servicio en los términos de la Ley 24.240 de Defensa del Consumidor cuando corresponda. Fuera de esos casos, no somos responsables por decisiones comerciales tomadas con la información del sistema ni por daños indirectos.</p>

        <h2>13. Cambios en estos términos</h2>
        <p>Si cambiamos estos términos te avisamos por email y en el panel con al menos 15 días de anticipación. Si seguís usando el servicio después, se entienden aceptados; si no, podés darte de baja.</p>

        <h2>14. Ley aplicable y reclamos</h2>
        <p>Rige la ley argentina. Si sos consumidor, es competente la justicia de tu domicilio. Ante cualquier problema escribinos a <a href={`mailto:${L.email}`}>{L.email}</a>; también podés hacer un reclamo en <a href="https://www.argentina.gob.ar/produccion/defensadelconsumidor/formulario" target="_blank" rel="noreferrer">Defensa del Consumidor</a>.</p>
      </article>
    </PublicLayout>
  );
}

export function Privacy({ loggedIn }) {
  const L = LEGAL;
  return (
    <PublicLayout loggedIn={loggedIn}>
      <article className="legal">
        <h1>Política de privacidad</h1>
        <p className="muted">Última actualización: {L.updated}</p>

        <h2>1. Responsable</h2>
        <p>El responsable de la base de datos es {L.owner}, CUIT {L.cuit}, con domicilio en {L.address}. Contacto para temas de datos personales: <a href={`mailto:${L.email}`}>{L.email}</a>. Cumplimos la Ley 25.326 de Protección de Datos Personales.</p>

        <h2>2. Qué datos tratamos</h2>
        <ul>
          <li><b>Tu cuenta:</b> email, contraseña (guardada cifrada, nunca la vemos) y los datos del negocio que cargás (nombre, rubro, moneda).</li>
          <li><b>Lo que cargás en el sistema:</b> productos, fotos, precios, stock, ventas, gastos y, si usás pedidos, los datos de entrega de tus clientes (nombre, teléfono, dirección). Respecto de los datos de tus clientes, vos sos el responsable y nosotros los tratamos por cuenta tuya.</li>
          <li><b>Mensajes al asistente:</b> los textos, fotos y audios que le mandás, y el historial de la conversación.</li>
          <li><b>Telegram:</b> el identificador del chat que vinculás.</li>
          <li><b>Chat de consultas de la página:</b> si nos escribís en el chat de la página principal, la conversación y los datos de contacto que nos dejes (nombre, negocio, rubro, WhatsApp o email), para responderte y hacerte seguimiento.</li>
          <li><b>Pagos:</b> el email de Mercado Pago, el plan y el estado de los cobros. Los datos de la tarjeta los maneja Mercado Pago; nosotros no los recibimos.</li>
          <li><b>Datos técnicos:</b> registros de acceso y errores, para seguridad y para resolver problemas.</li>
        </ul>

        <h2>3. Para qué los usamos</h2>
        <p>Para prestarte el servicio, cobrarlo, darte soporte, avisarte cambios importantes y mantener la seguridad. No vendemos ni alquilamos tus datos y no los usamos para publicidad de terceros.</p>

        <h2>4. Con quién los compartimos</h2>
        <p>Usamos proveedores que procesan datos por cuenta nuestra, sólo para que el servicio funcione:</p>
        <ul>
          <li><b>Supabase</b>: base de datos, usuarios y archivos.</li>
          <li><b>Render</b> y <b>Vercel</b>: servidores donde corre la aplicación.</li>
          <li><b>Google (API de Gemini, nivel pago)</b>: procesa los mensajes, fotos y audios que le mandás al asistente para responderte. En el nivel pago Google no usa ese contenido para entrenar ni mejorar sus productos.</li>
          <li><b>Groq</b> (si está activo): transcripción de audios.</li>
          <li><b>Mercado Pago</b>: cobro de la suscripción.</li>
          <li><b>Telegram</b>: si usás el bot.</li>
        </ul>
        <p>Algunos de estos proveedores guardan los datos fuera de la Argentina (principalmente en Estados Unidos). Al usar el servicio prestás tu consentimiento para esa transferencia, que se hace con proveedores que aplican medidas de seguridad adecuadas. También podemos entregar datos si lo ordena una autoridad competente.</p>

        <h2>5. Cuánto tiempo los guardamos</h2>
        <p>Mientras tengas la cuenta. Si te das de baja, 90 días más por si querés volver o pedir una copia, y después los eliminamos, salvo lo que la ley nos obligue a conservar (por ejemplo, datos de facturación). Las consultas del chat de la página de quien no se registra se borran a los 12 meses, o antes si lo pedís.</p>

        <h2>6. Seguridad</h2>
        <p>La información viaja cifrada (HTTPS), cada negocio sólo puede ver sus propios datos (seguridad a nivel de fila en la base) y las claves de acceso a los servicios se guardan en el servidor, nunca en el navegador.</p>

        <h2>7. Tus derechos</h2>
        <p>Podés pedir acceso, rectificación, actualización o supresión de tus datos escribiendo a <a href={`mailto:${L.email}`}>{L.email}</a> desde el email de tu cuenta. Respondemos el acceso dentro de los 10 días corridos y la rectificación o supresión dentro de los 5 días hábiles. El acceso es gratuito en intervalos no menores a seis meses, salvo interés legítimo (art. 14, inc. 3 de la Ley 25.326).</p>
        <p>La Agencia de Acceso a la Información Pública, en su carácter de Órgano de Control de la Ley 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.</p>

        <h2>8. Cookies y almacenamiento</h2>
        <p>Sólo usamos el almacenamiento del navegador necesario para mantener tu sesión iniciada y recordar el negocio elegido. No usamos cookies de publicidad ni de seguimiento de terceros.</p>

        <h2>9. Menores</h2>
        <p>El servicio está pensado para negocios y no está dirigido a menores de 18 años.</p>

        <h2>10. Cambios</h2>
        <p>Si cambiamos esta política te avisamos por email y en el panel antes de que se aplique. Ver también los <Link to="/terminos">términos y condiciones</Link>.</p>
      </article>
    </PublicLayout>
  );
}
