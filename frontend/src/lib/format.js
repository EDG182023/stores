export function money(n, currency = 'ARS') {
  try {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency, maximumFractionDigits: 2 })
      .format(Number(n || 0));
  } catch {
    return `$ ${Number(n || 0).toFixed(2)}`;
  }
}

export function compactMoney(n, currency = 'ARS') {
  try {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 })
      .format(Number(n || 0));
  } catch {
    return money(n, currency);
  }
}

export const num = (n) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 }).format(Number(n || 0));

export const dateTime = (d) => new Date(d).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });

export const shortDate = (d) => {
  const [, m, day] = String(d).split('-');
  return `${day}/${m}`;
};

export const margin = (price, cost) => (Number(price) > 0 ? ((price - cost) / price) * 100 : 0);

/** Convierte lo que escribe el usuario ("1.500,50") a número */
export function toNumber(v) {
  if (v === '' || v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  return Number(String(v).replace(',', '.')) || 0;
}

export const MOVE_TYPES = {
  venta:   { label: 'Venta',   icon: '🟢', cls: 'green',  cash: +1 },
  compra:  { label: 'Compra',  icon: '🔵', cls: 'blue',   cash: -1 },
  gasto:   { label: 'Gasto',   icon: '🔴', cls: 'red',    cash: -1 },
  ingreso: { label: 'Ingreso', icon: '🟡', cls: 'yellow', cash: +1 },
  ajuste:  { label: 'Ajuste',  icon: '⚙️', cls: 'gray',   cash: 0 },
  transferencia: { label: 'Transferencia', icon: '↔️', cls: 'gray', cash: 0 },
};

export const UNITS = ['u', 'kg', 'g', 'l', 'ml', 'm', 'cm', 'caja', 'pack', 'par', 'docena'];
export const unitLabel = (u) => (!u || u === 'u' ? '' : ` ${u}`);

export const PAYMENTS = [
  ['efectivo', 'Efectivo'], ['debito', 'Débito'], ['credito', 'Crédito'],
  ['transferencia', 'Transferencia'], ['mercadopago', 'Mercado Pago'], ['otro', 'Otro'],
];

export const ROLES = { dueno: 'Dueño', encargado: 'Encargado', vendedor: 'Vendedor', deposito: 'Operario' };

/** Módulos grandes del menú, cada uno con sus submódulos, siguiendo el recorrido de la
 *  mercadería como en un WMS: se vende o se pide → entra → se prepara → se guarda y controla.
 *  Después las consultas (sólo lectura) y la administración (maestros y configuración).
 *  Las pantallas sin grupo (Inicio, Tablero, Mis tareas) van arriba de todo. */
export const GROUPS = [
  ['ventas', 'Ventas', '🛒'], ['recepcion', 'Recepción', '📥'], ['preparacion', 'Preparación', '🧭'],
  ['deposito', 'Depósito', '🏬'], ['consultas', 'Consultas', '🔎'], ['admin', 'Administración', '🛠️'],
];

/** Tareas que el dueño le puede tildar a un operario */
export const TASKS = [
  ['recibir', 'Recibir', '📥'], ['preparar', 'Preparar pedidos', '🧭'], ['contar', 'Contar', '🔢'], ['mover', 'Mover', '↔️'],
];

/** Módulos que hacen que el negocio "tenga depósito" */
export const DEPOT_MODULES = ['ubicaciones', 'lotes', 'series', 'recepciones', 'pedidos', 'auditoria'];

/** Rubros estructurados (depósito / industria): la mercadería sale siempre por un pedido.
 *  Los no estructurados (kiosco, ropa, tienda…) venden suelto aunque además usen Pedidos. */
export const STRUCTURED_RUBROS = ['industria'];
export const isStructured = (business) => STRUCTURED_RUBROS.includes(business?.rubro);

/** Reglas del flujo según el rubro y los módulos (las mismas que aplica la base, migración 011):
 *  con Recepciones no hay compra suelta; en un rubro estructurado no hay venta suelta ni de
 *  mostrador; y en un depósito el ajuste lleva motivo (y posición si hay Ubicaciones). */
export function flowRules(hasModule, business) {
  // Pedidos solo no cuenta: un kiosco que toma pedidos sigue siendo un comercio simple
  const depot = isStructured(business) || DEPOT_MODULES.filter((m) => m !== 'pedidos').some(hasModule);
  return {
    looseBuy: !hasModule('recepciones'),
    looseSale: !isStructured(business),
    adjustReason: depot,
    adjustLocation: hasModule('ubicaciones'),
  };
}

/** Motivos de ajuste más comunes */
export const ADJUST_REASONS = ['Rotura', 'Vencido', 'Faltante', 'Sobrante', 'Error de carga', 'Muestra / consumo interno'];

export const DOC_STATUS = {
  abierto: { label: 'Abierto', cls: 'blue' }, preparando: { label: 'Preparando', cls: 'yellow' },
  despachado: { label: 'Despachado', cls: 'green' }, cerrado: { label: 'Cerrado', cls: 'green' },
  anulado: { label: 'Anulado', cls: 'gray' },
};

export const dateOnly = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('es-AR') : '');

export const CURRENCIES = ['ARS', 'USD', 'UYU', 'CLP', 'MXN', 'COP', 'PEN', 'BOB', 'PYG', 'EUR'];

/** Posiciones (WMS): tipos y estados de la mercadería */
export const LOC_KINDS = {
  picking: 'Picking', reserva: 'Reserva / pallet', recepcion: 'Recepción (muelle)', despacho: 'Despacho',
};
export const STOCK_STATES = {
  disponible: { label: 'Disponible', cls: 'green' }, cuarentena: { label: 'Cuarentena', cls: 'yellow' },
  danado: { label: 'Dañado', cls: 'red' }, devolucion: { label: 'Devolución', cls: 'gray' },
};
export const PICK_STRATEGIES = {
  auto: 'Automática (FEFO si vence, si no FIFO)', fefo: 'FEFO · vence primero', fifo: 'FIFO · entró primero', lifo: 'LIFO · entró último',
};

/** "A-01-02 · Estante A (zona A)" — código, nombre y zona de una posición */
export function locLabel(l, { zone = true } = {}) {
  if (!l) return '—';
  const code = l.code ?? l.location ?? '';
  const name = l.name ?? l.location_name ?? '';
  return `${code}${name && name.toLowerCase() !== code.toLowerCase() ? ` · ${name}` : ''}${zone && l.zone ? ` (zona ${l.zone})` : ''}`;
}

/** Orden natural de códigos: A-2 antes que A-10 */
export const natCompare = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true, sensitivity: 'base' });
