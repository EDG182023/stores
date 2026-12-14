// Traduce cada registro de auditoría (tabla, acción y cambios crudos) a lenguaje claro:
// quién lo hizo y por dónde, qué pasó con nombres reales y cada campo con su valor antes y después.
import { money, num, dateTime, dateOnly, ROLES, DOC_STATUS, LOC_KINDS, STOCK_STATES, MOVE_TYPES, TASKS, locLabel } from './format.js';

export const AUDIT_TABLES = {
  products: { label: 'Productos', icon: '📦' },
  movements: { label: 'Movimientos de stock', icon: '🔁' },
  documents: { label: 'Comprobantes', icon: '🧾' },
  locations: { label: 'Ubicaciones', icon: '📍' },
  business_members: { label: 'Usuarios', icon: '👤' },
  business_invites: { label: 'Invitaciones', icon: '✉️' },
  businesses: { label: 'Datos del negocio', icon: '🏪' },
  subscriptions: { label: 'Plan y suscripción', icon: '💳' },
  payments: { label: 'Cobros', icon: '💰' },
};
export const AUDIT_ACTIONS = {
  insert: { label: 'Alta', cls: 'green' }, update: { label: 'Cambio', cls: 'blue' }, delete: { label: 'Baja', cls: 'red' },
};
export const AUDIT_SOURCES = {
  web: 'Panel web', asistente: 'Asistente IA', telegram: 'Telegram', sistema: 'Automático del sistema',
};

const DOC_TYPES = { ticket: 'Venta', compra: 'Compra', recepcion: 'Recepción', pedido: 'Pedido', conteo: 'Conteo' };
const SUB_STATUS = { trial: 'Prueba gratis', activa: 'Activa', pausada: 'Pausada', vencida: 'Vencida', suspendida: 'Suspendida', cancelada: 'Cancelada' };
const PAY_STATUS = { pendiente: 'Pendiente', pagado: 'Pagado', rechazado: 'Rechazado', anulado: 'Anulado' };
const SOURCES_MOV = { web: 'panel web', telegram: 'Telegram', asistente: 'asistente IA' };
const PAYMENTS = { efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito', transferencia: 'Transferencia', mercadopago: 'Mercado Pago', otro: 'Otro' };
const TASK_LABEL = Object.fromEntries(TASKS.map(([k, l]) => [k, l]));

/** Nombre legible de cada columna */
const FIELD_LABELS = {
  name: 'Nombre', sku: 'Código (SKU)', category: 'Categoría', brand: 'Marca', barcode: 'Código de barras',
  description: 'Descripción', sale_price: 'Precio de venta', unit_cost: 'Costo', unit_price: 'Precio unitario',
  min_stock: 'Stock mínimo', stock: 'Stock', unit: 'Unidad', image_url: 'Foto', active: 'Activo',
  weight_kg: 'Peso (kg)', length_cm: 'Largo (cm)', width_cm: 'Ancho (cm)', height_cm: 'Alto (cm)', attributes: 'Atributos',
  track_lot: 'Controla lote', track_expiry: 'Controla vencimiento', track_serial: 'Controla serie',
  parent_id: 'Modelo', is_group: 'Es modelo con variantes',
  code: 'Código', zone: 'Zona', kind: 'Tipo de posición', stock_state: 'Estado de la mercadería', pick_seq: 'Orden de picking',
  is_default: 'Ubicación por defecto',
  type: 'Tipo', number: 'Número', status: 'Estado', party: 'Cliente / proveedor', payment_method: 'Medio de pago',
  note: 'Nota', total: 'Total', location_id: 'Ubicación', to_location_id: 'Ubicación destino', closed_at: 'Cerrado el',
  contact: 'Contacto', delivery_address: 'Dirección de entrega', delivery_date: 'Fecha de entrega',
  picker_id: 'Lo prepara', picking_started_at: 'Empezó a prepararse',
  product_id: 'Producto', document_id: 'Comprobante', quantity: 'Cantidad', lot: 'Lote', serial: 'Serie',
  expires_on: 'Vence', source: 'Cargado desde', created_by: 'Cargado por',
  role: 'Rol', email: 'Email', tasks: 'Tareas', user_id: 'Usuario', accepted_at: 'Aceptada el',
  plan: 'Plan', addons: 'Adicionales', amount: 'Monto', currency: 'Moneda', billing_day: 'Día de cobro',
  trial_ends_at: 'Fin de la prueba', current_period_end: 'Pagado hasta', cycle: 'Ciclo', extra_users: 'Usuarios extra',
  payer_email: 'Email de pago', requested: 'Pedido de cambio', mp_preapproval_id: 'Suscripción Mercado Pago', notes: 'Notas',
  period: 'Período', concept: 'Concepto', due_on: 'Vence', paid_at: 'Pagado el', payment_ref: 'Referencia de pago', mp_payment_id: 'Pago Mercado Pago',
  owner_id: 'Dueño', rubro: 'Rubro', modules: 'Módulos', timezone: 'Zona horaria', settings: 'Configuración',
  disabled_at: 'Desactivado el', disabled_reason: 'Motivo de desactivación', created_at: 'Creado el',
};
// Columnas internas que no aportan al leer
const HIDDEN = new Set(['id', 'business_id', 'updated_at']);
const MONEY = new Set(['sale_price', 'unit_cost', 'unit_price', 'total', 'amount']);
const DATES = new Set(['closed_at', 'picking_started_at', 'accepted_at', 'paid_at', 'disabled_at', 'created_at']);
const DAYS = new Set(['delivery_date', 'expires_on', 'trial_ends_at', 'current_period_end', 'period', 'due_on']);
const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)
  || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : s);

export const fieldLabel = (k) => FIELD_LABELS[k] || cap(String(k).replace(/_/g, ' '));

/** Nombre de una persona del negocio, con su rol: "Abiel (Dueño)" */
export function personLabel(L, uid, { role = true } = {}) {
  const m = L.members?.[uid];
  if (!m) return uid ? 'Usuario que ya no está en el negocio' : '—';
  const name = m.name || m.email;
  return role && m.role ? `${name} (${ROLES[m.role] || m.role})` : name;
}

const productName = (L, id, snap) => {
  const p = L.products?.[id];
  if (p) return p.sku ? `${p.name} (${p.sku})` : p.name;
  return snap || (id ? 'producto borrado' : '—');
};
const locName = (L, id) => (id ? (L.locations?.[id] ? locLabel(L.locations[id]) : 'ubicación borrada') : null);
const docName = (L, id, d) => {
  const doc = d || L.documents?.[id];
  if (!doc) return id ? 'comprobante borrado' : null;
  return `${DOC_TYPES[doc.type] || cap(doc.type)} #${doc.number}`;
};
const unitOf = (L, pid) => {
  const u = L.products?.[pid]?.unit;
  return !u || u === 'u' ? 'u' : u;
};

/** Valor legible de un campo, según la columna y la tabla */
export function fieldValue(k, v, { L = {}, table, currency = 'ARS' } = {}) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (MONEY.has(k)) return money(v, currency);
  if (DATES.has(k)) return dateTime(v);
  if (DAYS.has(k)) return dateOnly(v);
  if (k === 'quantity' || k === 'min_stock' || k === 'stock') return num(v);
  if (k === 'product_id' || k === 'parent_id') return productName(L, v);
  if (k === 'location_id' || k === 'to_location_id') return locName(L, v);
  if (k === 'document_id') return docName(L, v);
  if (k === 'picker_id' || k === 'owner_id' || (k === 'user_id' && isUuid(v))) return personLabel(L, v);
  if (k === 'created_by') return isUuid(v) ? personLabel(L, v) : /^\d+$/.test(String(v)) ? `Chat de Telegram ${v}` : String(v);
  if (k === 'role') return ROLES[v] || v;
  if (k === 'tasks' && Array.isArray(v)) return v.map((t) => TASK_LABEL[t] || t).join(', ');
  if (k === 'kind' && table === 'locations') return LOC_KINDS[v] || v;
  if (k === 'stock_state') return STOCK_STATES[v]?.label || v;
  if (k === 'payment_method') return PAYMENTS[v] || v;
  if (k === 'source') return cap(SOURCES_MOV[v] || v);
  if (k === 'status') {
    if (table === 'documents') return DOC_STATUS[v]?.label || v;
    if (table === 'subscriptions') return SUB_STATUS[v] || v;
    if (table === 'payments') return PAY_STATUS[v] || v;
  }
  if (k === 'type' && table === 'movements') return MOVE_TYPES[v]?.label || v;
  if (k === 'type' && table === 'documents') return DOC_TYPES[v] || v;
  if (k === 'image_url') return 'Foto cargada';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return Object.entries(v).map(([a, b]) => `${a}: ${typeof b === 'object' ? JSON.stringify(b) : b}`).join(' · ');
  return String(v);
}

/** Campos para el detalle: en cambios, antes → después; en altas y bajas, la foto del registro */
export function auditFields(r) {
  const c = r.changes || {};
  if (r.action === 'update') {
    return Object.entries(c).filter(([k]) => !HIDDEN.has(k)).map(([k, v]) => ({ key: k, before: v?.antes, after: v?.despues }));
  }
  return Object.entries(c).filter(([k, v]) => !HIDDEN.has(k) && !empty(v)).map(([k, v]) => ({ key: k, value: v }));
}

/** Quién lo hizo: { name, sub, icon, kind } */
export function auditWho(r, L = {}) {
  const c = r.changes || {};
  // Antes de la migración 010 los movimientos ya decían de dónde venían
  const source = r.source || (r.table_name === 'movements' && r.action === 'insert' ? c.source : null)
    || (r.user_id ? 'web' : null);
  const asker = r.on_behalf_of || (isUuid(r.actor) ? r.actor : null);
  if (source === 'asistente') {
    const via = r.via === 'telegram' ? ' por Telegram' : r.via === 'web' ? ' desde el panel' : '';
    return { kind: 'asistente', icon: '🤖', name: 'Asistente IA', sub: asker ? `a pedido de ${personLabel(L, asker)}${via}` : `pedido${via || ' por chat'}` };
  }
  if (source === 'telegram') {
    return { kind: 'telegram', icon: '💬', name: asker ? personLabel(L, asker, { role: false }) : 'Chat de Telegram', sub: `${asker && L.members?.[asker]?.role ? `${ROLES[L.members[asker].role]} · ` : ''}por Telegram` };
  }
  if (r.user_id) {
    const m = L.members?.[r.user_id];
    return { kind: 'web', icon: '👤', name: m ? m.name || m.email : 'Usuario', sub: [m?.role ? ROLES[m.role] || m.role : null, m?.name ? m.email : null].filter(Boolean).join(' · ') || 'Panel web', id: r.user_id };
  }
  if (r.actor && /^\d+$/.test(r.actor)) return { kind: 'telegram', icon: '💬', name: 'Chat de Telegram', sub: `chat ${r.actor}` };
  if (source === 'sistema') return { kind: 'sistema', icon: '⚙️', name: 'Sistema', sub: 'automático (cobros, avisos o procesos internos)' };
  return { kind: 'sistema', icon: '⚙️', name: 'Sistema o asistente', sub: 'registro anterior a la auditoría detallada' };
}

/** Qué pasó, en una frase con nombres reales */
export function auditTitle(r, L = {}, currency = 'ARS') {
  const c = r.changes || {};
  const t = r.table_name;
  const a = r.action;
  const after = (k) => (a === 'update' ? c[k]?.despues : c[k]);
  const m$ = (v) => money(v, currency);

  if (t === 'movements') {
    if (a !== 'insert') {
      const prod = productName(L, L.movements?.[r.row_id]?.product_id);
      return a === 'delete' ? `Se borró un movimiento de ${MOVE_TYPES[c.type]?.label?.toLowerCase() || c.type} de ${productName(L, c.product_id)}` : `Se corrigió un movimiento${prod !== '—' ? ` de ${prod}` : ''}`;
    }
    const p = productName(L, c.product_id);
    const q = `${num(Math.abs(Number(c.quantity || 0)))} ${unitOf(L, c.product_id)}`;
    const from = locName(L, c.location_id);
    const to = locName(L, c.to_location_id);
    const doc = c.document_id ? docName(L, c.document_id) : null;
    const extras = [c.lot ? `lote ${c.lot}` : null, c.serial ? `serie ${c.serial}` : null, c.expires_on ? `vence ${dateOnly(c.expires_on)}` : null];
    switch (c.type) {
      case 'transferencia': return [`Movió ${q} de ${p}`, from && to ? `${from} → ${to}` : to ? `a ${to}` : null, ...extras, doc].filter(Boolean).join(' · ');
      case 'compra': return [`Entraron ${q} de ${p}`, Number(c.unit_price) ? `a ${m$(c.unit_price)} c/u` : null, Number(c.total) ? `total ${m$(c.total)}` : null, from ? `en ${from}` : null, ...extras, doc ? `por ${doc}` : null].filter(Boolean).join(' · ');
      case 'venta': return [`Vendió ${q} de ${p}`, Number(c.unit_price) ? `a ${m$(c.unit_price)} c/u` : null, Number(c.total) ? `total ${m$(c.total)}` : null, from ? `desde ${from}` : null, ...extras, doc].filter(Boolean).join(' · ');
      case 'ajuste': return [`Ajustó el stock de ${p}: ${Number(c.quantity) >= 0 ? '+' : '−'}${q}`, from ? `en ${from}` : null, ...extras, c.note ? `motivo: ${c.note}` : null, doc].filter(Boolean).join(' · ');
      case 'gasto': return [`Gasto de ${m$(c.total)}`, c.note].filter(Boolean).join(' · ');
      case 'ingreso': return [`Ingreso de ${m$(c.total)}`, c.note].filter(Boolean).join(' · ');
      default: return `${cap(c.type)} de ${q} de ${p}`;
    }
  }

  if (t === 'products') {
    const name = c.name && a !== 'update' ? (c.sku ? `${c.name} (${c.sku})` : c.name) : productName(L, r.row_id, c.name?.antes);
    if (a === 'insert') return [`Creó el producto ${name}`, Number(c.sale_price) ? `precio ${m$(c.sale_price)}` : null, c.category ? `categoría ${c.category}` : null].filter(Boolean).join(' · ');
    if (a === 'delete') return `Borró el producto ${name}`;
    if (c.active && c.active.despues === false) return `Dio de baja el producto ${name}`;
    if (c.active && c.active.despues === true) return `Reactivó el producto ${name}`;
    return `Modificó el producto ${name}`;
  }

  if (t === 'documents') {
    const d = a === 'update' ? L.documents?.[r.row_id] : c;
    const name = docName(L, r.row_id, d) || 'Comprobante';
    if (a === 'insert') return [`Se creó ${name}`, c.party ? (c.type === 'ticket' || c.type === 'pedido' ? `cliente ${c.party}` : `proveedor ${c.party}`) : null, Number(c.total) ? `total ${m$(c.total)}` : null, DOC_STATUS[c.status]?.label?.toLowerCase(), c.location_id ? `en ${locName(L, c.location_id)}` : null].filter(Boolean).join(' · ');
    if (a === 'delete') return `Borró ${name}`;
    if (c.status) return `${name}: pasó de ${fieldValue('status', c.status.antes, { table: t })} a ${fieldValue('status', c.status.despues, { table: t })}`;
    return `Modificó ${name}`;
  }

  if (t === 'locations') {
    const loc = a === 'update' ? (L.locations?.[r.row_id] ? locLabel(L.locations[r.row_id]) : c.code?.antes || 'ubicación') : locLabel(c);
    if (a === 'insert') return [`Creó la ubicación ${loc}`, c.kind ? LOC_KINDS[c.kind] || c.kind : null, c.is_default ? 'por defecto' : null].filter(Boolean).join(' · ');
    if (a === 'delete') return `Borró la ubicación ${loc}`;
    if (c.active && c.active.despues === false) return `Desactivó la ubicación ${loc}`;
    return `Modificó la ubicación ${loc}`;
  }

  if (t === 'business_members') {
    const who = a === 'update' ? personLabel(L, r.row_id, { role: false }) : c.name || c.email || personLabel(L, c.user_id, { role: false });
    if (a === 'insert') return `Se sumó ${who}${c.name && c.email ? ` (${c.email})` : ''} como ${ROLES[c.role] || c.role}`;
    if (a === 'delete') return `Quitó a ${who} del negocio (era ${ROLES[c.role] || c.role})`;
    if (c.role) return `Cambió el rol de ${who}: ${ROLES[c.role.antes] || c.role.antes} → ${ROLES[c.role.despues] || c.role.despues}`;
    if (c.tasks) return `Cambió las tareas de ${who}`;
    return `Modificó los datos de ${who}`;
  }

  if (t === 'business_invites') {
    if (a === 'insert') return `Invitó a ${c.email} como ${ROLES[c.role] || c.role}`;
    if (a === 'delete') return `Canceló la invitación de ${c.email}`;
    if (c.accepted_at?.despues) return 'Aceptaron una invitación';
    return 'Modificó una invitación';
  }

  if (t === 'businesses') {
    if (a === 'insert') return [`Creó el negocio «${c.name}»`, c.rubro ? `rubro ${c.rubro}` : null, c.currency].filter(Boolean).join(' · ');
    if (c.modules) return 'Cambió los módulos del negocio';
    if (c.name) return `Renombró el negocio: «${c.name.antes}» → «${c.name.despues}»`;
    return 'Modificó los datos del negocio';
  }

  if (t === 'subscriptions') {
    if (a === 'insert') return [c.status === 'trial' ? `Empezó la prueba gratis del plan ${cap(c.plan)}` : `Se dio de alta el plan ${cap(c.plan)}`, c.trial_ends_at ? `hasta ${dateOnly(c.trial_ends_at)}` : null, Number(c.amount) ? `${m$(c.amount)}/mes` : null].filter(Boolean).join(' · ');
    if (c.plan) return `Cambió de plan: ${cap(c.plan.antes)} → ${cap(c.plan.despues)}`;
    if (c.status) return `Suscripción: ${SUB_STATUS[c.status.antes] || c.status.antes} → ${SUB_STATUS[c.status.despues] || c.status.despues}`;
    return 'Cambió la suscripción';
  }

  if (t === 'payments') {
    if (a === 'insert') return [`Cargo de ${m$(c.amount)}`, c.concept, c.period ? `período ${dateOnly(c.period)}` : null, PAY_STATUS[c.status]?.toLowerCase()].filter(Boolean).join(' · ');
    if (c.status) return `Cobro: ${PAY_STATUS[c.status.antes] || c.status.antes} → ${PAY_STATUS[c.status.despues] || c.status.despues}`;
    return 'Modificó un cobro';
  }

  return `${AUDIT_ACTIONS[a]?.label || a} en ${fieldLabel(t)}`;
}

/** Resumen corto de los campos cambiados, para ver sin abrir la fila */
export function auditChangesLine(r, L = {}, currency = 'ARS') {
  if (r.action !== 'update') return '';
  return auditFields(r).slice(0, 4)
    .map((f) => `${fieldLabel(f.key)}: ${fieldValue(f.key, f.before, { L, table: r.table_name, currency })} → ${fieldValue(f.key, f.after, { L, table: r.table_name, currency })}`)
    .join(' · ') + (auditFields(r).length > 4 ? ' · …' : '');
}

/** Ids que hay que buscar para mostrar nombres en vez de códigos */
export function auditRefs(rows) {
  const ids = { products: new Set(), locations: new Set(), documents: new Set(), movements: new Set() };
  const add = (set, v) => { if (isUuid(v)) set.add(v); };
  const both = (c, k) => (c[k] && typeof c[k] === 'object' && 'despues' in c[k] ? [c[k].antes, c[k].despues] : [c[k]]);
  for (const r of rows) {
    const c = r.changes || {};
    if (r.table_name === 'products') add(ids.products, r.row_id);
    if (r.table_name === 'locations') add(ids.locations, r.row_id);
    if (r.table_name === 'documents') add(ids.documents, r.row_id);
    if (r.table_name === 'movements' && r.action === 'update') add(ids.movements, r.row_id);
    for (const k of ['product_id', 'parent_id']) both(c, k).forEach((v) => add(ids.products, v));
    for (const k of ['location_id', 'to_location_id']) both(c, k).forEach((v) => add(ids.locations, v));
    both(c, 'document_id').forEach((v) => add(ids.documents, v));
  }
  return Object.fromEntries(Object.entries(ids).map(([k, s]) => [k, [...s]]));
}
