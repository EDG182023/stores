// Datos del titular del servicio que aparecen en la landing, los términos, la
// política de privacidad y el botón de baja. Se cargan como variables de entorno
// en Vercel (Settings → Environment Variables) para no tocar el código.
const env = (k, fallback) => (import.meta.env[k] || '').trim() || fallback;

export const LEGAL = {
  brand: 'StockFácil',
  owner: env('VITE_LEGAL_NAME', '[Nombre o razón social del titular]'),
  cuit: env('VITE_LEGAL_CUIT', '[CUIT]'),
  address: env('VITE_LEGAL_ADDRESS', '[Domicilio legal]'),
  email: env('VITE_SUPPORT_EMAIL', '[email de soporte]'),
  // Número de WhatsApp en formato internacional sin + ni espacios, ej. 5491122334455
  whatsapp: env('VITE_WHATSAPP', ''),
  updated: '12 de diciembre de 2026',
};

export const whatsappUrl = (text = 'Hola! Quiero saber más de StockFácil') =>
  LEGAL.whatsapp ? `https://wa.me/${LEGAL.whatsapp}?text=${encodeURIComponent(text)}` : null;

// Precios de lanzamiento (los mismos que plan_prices de migration_005). Si los cambiás en
// Administración, actualizalos también acá.
export const PLANS = [
  {
    code: 'emprendedor', name: 'Emprendedor', price: 14900,
    tagline: 'Para arrancar con tu emprendimiento',
    features: ['Stock, ventas y caja', 'Variantes (talle, color) y código de barras', 'Hasta 2 usuarios', 'Asistente IA: 150 mensajes por mes', 'Bot de Telegram'],
  },
  {
    code: 'comercio', name: 'Comercio', price: 29900, featured: true,
    tagline: 'Todo lo de un comercio',
    features: ['Todo lo de Emprendedor', 'Hasta 5 usuarios con roles', 'Asistente IA sin tope', 'Avisos de stock bajo', 'Fotos: reconoce el producto'],
  },
  {
    code: 'industrial', name: 'Industrial', price: 69900,
    tagline: 'Depósitos, distribuidoras y fábricas',
    features: ['Todo lo de Comercio', 'Usuarios ilimitados', 'Depósitos y posiciones', 'Lotes, vencimientos y series', 'Pedidos, picking, recepción y auditoría'],
  },
];
