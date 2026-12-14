// Asistente IA del negocio: entiende lenguaje natural, fotos y ejecuta acciones con herramientas.
// Funciona con Gemini por defecto (con facturación activa) vía API compatible con OpenAI.
import { chat, aiEnabled, imageDataUrl } from './llm.js';
import {
  UserError, searchProducts, getProduct, createProduct, updateProduct, insertMovement,
  dashboard, lastMovements, deleteMovement, registerDocument, createOrder, voidDocument, myDay, replenishment,
  stockDetail, findLocation, openOrders, dispatchOrder, loadHistory, saveHistory,
} from './actions.js';
import { can, hasModule } from './access.js';
import { supabase, withActor } from './supabase.js';

export { aiEnabled };
const TZ = process.env.TZ_NEGOCIO || 'America/Argentina/Buenos_Aires';
const MAX_STEPS = 10;
// Cuántos productos de una búsqueda se le pasan al modelo: mandar el catálogo entero
// (hasta 150) llenaba el contexto y hacía cada respuesta mucho más lenta.
const MAX_SEARCH_RESULTS = 30;
// Herramientas que sólo leen: si el modelo pide varias juntas se corren en paralelo
const READ_ONLY_TOOLS = new Set([
  'buscar_productos', 'ver_fotos_productos', 'mis_ventas_hoy', 'lista_reposicion', 'resumen_negocio',
  'ultimos_movimientos', 'ver_existencias', 'pedidos_abiertos',
]);
// Texto que ve el usuario mientras el asistente trabaja
const TOOL_STATUS = {
  buscar_productos: 'Buscando productos…', ver_fotos_productos: 'Comparando fotos…', crear_producto: 'Creando el producto…',
  actualizar_producto: 'Actualizando el producto…', registrar_venta: 'Registrando la venta…', mis_ventas_hoy: 'Revisando tus ventas…',
  anular_ticket: 'Anulando el ticket…', registrar_compra: 'Registrando la compra…', lista_reposicion: 'Armando la lista de reposición…',
  registrar_ajuste: 'Ajustando el stock…', registrar_caja: 'Registrando en caja…', resumen_negocio: 'Calculando el resumen…',
  ultimos_movimientos: 'Revisando movimientos…', eliminar_movimiento: 'Deshaciendo el movimiento…', ver_existencias: 'Viendo existencias…',
  transferir: 'Moviendo stock…', pedidos_abiertos: 'Revisando pedidos…', crear_pedido: 'Cargando el pedido…', despachar_pedido: 'Despachando el pedido…',
};


const n = (desc) => ({ type: 'number', description: desc });
const s = (desc) => ({ type: 'string', description: desc });

const PRODUCT_PROPS = {
  nombre: s('Nombre del producto'),
  costo: n('Costo unitario de compra'),
  precio: n('Precio de venta unitario'),
  stock_minimo: n('Stock mínimo para alertas'),
  sku: s('Código interno / SKU'),
  categoria: s('Categoría (ej: Remeras, Velas)'),
  marca: s('Marca'),
  codigo_barras: s('Código de barras EAN/UPC'),
  descripcion: s('Descripción comercial para publicar en tiendas online'),
  peso_kg: n('Peso en kilogramos'),
  largo_cm: n('Largo en cm'),
  ancho_cm: n('Ancho en cm'),
  alto_cm: n('Alto en cm'),
  atributos: {
    type: 'object',
    description: 'Atributos del artículo',
    properties: { talle: s('Talle'), color: s('Color'), material: s('Material'), otros: s('Otros atributos, texto libre') },
  },
  unidad: { type: 'string', enum: ['u', 'kg', 'g', 'l', 'ml', 'm', 'cm', 'caja', 'pack', 'par', 'docena'], description: 'Unidad de medida (u = unidades)' },
  controla_lote: { type: 'boolean', description: 'Pide lote al recibir (nivel industrial)' },
  controla_vencimiento: { type: 'boolean', description: 'Pide vencimiento al recibir (nivel industrial)' },
  controla_serie: { type: 'boolean', description: 'Pide número de serie por unidad (nivel industrial)' },
  usar_foto_adjunta: { type: 'boolean', description: 'true para guardar como foto del producto la imagen que adjuntó el usuario en este mensaje' },
};

const ITEM_BASE = {
  producto_id: s('id del producto'),
  cantidad: n('Cantidad'),
  precio_unitario: n('Precio unitario (venta) o costo unitario (compra). Opcional: si no se indica se usa el cargado.'),
};

function itemSchema(access, { entry = false } = {}) {
  const props = { ...ITEM_BASE };
  if (hasModule(access, 'ubicaciones')) props.ubicacion = s(entry ? 'Código de la ubicación donde se guarda (ej. A-01). Opcional.' : 'Código de la ubicación de donde sale. Opcional.');
  if (hasModule(access, 'lotes')) {
    props.lote = s('Lote');
    if (entry) props.vencimiento = s('Fecha de vencimiento AAAA-MM-DD');
  }
  if (hasModule(access, 'series')) props.serie = s('Número de serie (se carga de a 1 unidad)');
  return { type: 'object', properties: props, required: ['producto_id', 'cantidad'] };
}

/** Herramientas disponibles según rol y módulos del negocio */
function toolsFor(access) {
  const c = (perm) => can(access, perm);
  const m = (mod) => hasModule(access, mod);
  const tools = [
    {
      name: 'buscar_productos',
      description: 'Busca productos del catálogo por texto (nombre, SKU, categoría, marca, descripción, código de barras). Sin texto devuelve todo. Usalo SIEMPRE antes de vender, reponer o editar para obtener el producto_id.',
      input_schema: { type: 'object', properties: { texto: s('Texto a buscar (opcional)'), solo_stock_bajo: { type: 'boolean' } } },
    },
    {
      name: 'ver_fotos_productos',
      description: 'Muestra las fotos de hasta 4 productos para compararlas visualmente con la foto que mandó el usuario.',
      input_schema: { type: 'object', properties: { producto_ids: { type: 'array', items: { type: 'string' }, maxItems: 4 } }, required: ['producto_ids'] },
    },
  ];
  if (c('productos')) {
    tools.push({
      name: 'crear_producto',
      description: 'Da de alta un producto nuevo. Si hay cantidad_inicial se registra como compra (inversión) al costo indicado.',
      input_schema: { type: 'object', properties: { ...PRODUCT_PROPS, cantidad_inicial: n('Stock inicial') }, required: ['nombre'] },
    }, {
      name: 'actualizar_producto',
      description: 'Modifica datos de un producto: precio, costo, medidas, peso, descripción, atributos, foto, unidad. NO cambia el stock.',
      input_schema: { type: 'object', properties: { producto_id: s('id del producto'), ...PRODUCT_PROPS }, required: ['producto_id'] },
    });
  }
  if (c('vender')) {
    tools.push({
      name: 'registrar_venta',
      description: 'Registra una venta (un ticket) con uno o varios productos. Descuenta stock.',
      input_schema: {
        type: 'object',
        properties: {
          items: { type: 'array', items: itemSchema(access), minItems: 1 },
          medio_de_pago: { type: 'string', enum: ['efectivo', 'debito', 'credito', 'transferencia', 'mercadopago', 'otro'] },
          cliente: s('Nombre del cliente (opcional)'),
          nota: s('Nota opcional'),
        },
        required: ['items'],
      },
    }, {
      name: 'mis_ventas_hoy',
      description: 'Lista los tickets que registró este usuario hoy, con su número e id (para consultar o anular).',
      input_schema: { type: 'object', properties: {} },
    }, {
      name: 'anular_ticket',
      description: 'Anula un ticket completo por su id y devuelve el stock. Un vendedor sólo puede anular sus ventas de hoy. Pedí confirmación antes, salvo pedido explícito.',
      input_schema: { type: 'object', properties: { ticket_id: s('id del ticket') }, required: ['ticket_id'] },
    });
  }
  if (c('reponer')) {
    tools.push({
      name: 'registrar_compra',
      description: m('recepciones')
        ? 'Registra la llegada de mercadería (recepción / compra) con uno o varios productos. Suma stock y recalcula el costo promedio.'
        : 'Registra una compra / reposición con uno o varios productos. Suma stock y recalcula el costo promedio.',
      input_schema: {
        type: 'object',
        properties: { items: { type: 'array', items: itemSchema(access, { entry: true }), minItems: 1 }, proveedor: s('Proveedor (opcional)'), nota: s('Nota') },
        required: ['items'],
      },
    });
    if (m('reposicion')) {
      tools.push({
        name: 'lista_reposicion',
        description: 'Productos en el stock mínimo o por debajo, con la cantidad sugerida para reponer.',
        input_schema: { type: 'object', properties: {} },
      });
    }
  }
  if (c('ajustar')) {
    tools.push({
      name: 'registrar_ajuste',
      description: 'Corrige el stock de un producto (+ suma, − resta) por rotura, pérdida, conteo, etc.',
      input_schema: {
        type: 'object',
        properties: { ...itemSchema(access, { entry: true }).properties, cantidad: n('Cantidad a sumar (+) o restar (−)'), motivo: s('Motivo') },
        required: ['producto_id', 'cantidad'],
      },
    });
  }
  if (c('caja') && m('caja')) {
    tools.push({
      name: 'registrar_caja',
      description: 'Registra un gasto del negocio (envíos, alquiler, publicidad, insumos) o un ingreso de dinero que no es venta (aporte, préstamo).',
      input_schema: {
        type: 'object',
        properties: { tipo: { type: 'string', enum: ['gasto', 'ingreso'] }, monto: n('Monto'), descripcion: s('Concepto') },
        required: ['tipo', 'monto', 'descripcion'],
      },
    });
  }
  if (c('ver_costos')) {
    tools.push({
      name: 'resumen_negocio',
      description: 'Métricas del negocio: ventas, ganancia bruta y neta, margen, gastos, invertido, entradas/salidas, balance de caja, valor del stock, más vendidos, stock bajo.',
      input_schema: { type: 'object', properties: { periodo: { type: 'string', enum: ['hoy', 'semana', 'mes', 'anio'] } }, required: ['periodo'] },
    }, {
      name: 'ultimos_movimientos',
      description: 'Lista los últimos movimientos (con su id) para consultar o para deshacer uno.',
      input_schema: { type: 'object', properties: { cantidad: n('Cuántos (máx 30)') } },
    });
  }
  if (c('deshacer')) {
    tools.push({
      name: 'eliminar_movimiento',
      description: 'Deshace un movimiento por id (si es parte de un ticket, anula el ticket completo); el stock se revierte solo. Pedí confirmación antes, salvo pedido explícito.',
      input_schema: { type: 'object', properties: { movimiento_id: s('id') }, required: ['movimiento_id'] },
    });
  }
  if (m('ubicaciones') || m('lotes') || m('series')) {
    tools.push({
      name: 'ver_existencias',
      description: 'Muestra dónde está el stock de un producto: por ubicación, lote, vencimiento y serie.',
      input_schema: { type: 'object', properties: { producto_id: s('id del producto') }, required: ['producto_id'] },
    });
  }
  if (m('ubicaciones') && c('deposito')) {
    tools.push({
      name: 'transferir',
      description: 'Mueve stock de una ubicación a otra (no cambia el total).',
      input_schema: {
        type: 'object',
        properties: { producto_id: s('id'), cantidad: n('Cantidad'), desde: s('Código de ubicación de origen'), hacia: s('Código de ubicación de destino'), lote: s('Lote (opcional)') },
        required: ['producto_id', 'cantidad', 'hacia'],
      },
    });
  }
  if (m('pedidos') && (c('pedidos') || c('deposito'))) {
    tools.push({
      name: 'pedidos_abiertos',
      description: 'Lista los pedidos de clientes que todavía no se despacharon.',
      input_schema: { type: 'object', properties: {} },
    });
    if (c('pedidos')) {
      tools.push({
        name: 'crear_pedido',
        description: 'Carga un pedido de un cliente (no descuenta stock hasta despacharlo). Si el usuario lo dice, guardá a quién se entrega, teléfono, dirección y fecha; no los pidas si no hacen falta.',
        input_schema: {
          type: 'object',
          properties: {
            cliente: s('Cliente o destinatario'), telefono: s('Teléfono o contacto de quien recibe (opcional)'),
            direccion: s('Dirección de entrega (opcional)'), fecha_entrega: s('Fecha de entrega AAAA-MM-DD (opcional)'),
            items: { type: 'array', items: { type: 'object', properties: ITEM_BASE, required: ['producto_id', 'cantidad'] }, minItems: 1 }, nota: s('Nota') },
          required: ['items'],
        },
      });
    }
    if (c('deposito') || c('vender')) {
      tools.push({
        name: 'despachar_pedido',
        description: 'Despacha un pedido por id: genera la venta y descuenta stock (si se preparó con picking, sale lo preparado).',
        input_schema: { type: 'object', properties: { pedido_id: s('id del pedido') }, required: ['pedido_id'] },
      });
    }
  }
  return tools;
}

const toOpenAI = (tools) => tools.map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.input_schema },
}));

const ROLE_TEXT = {
  dueno: 'el dueño (tiene acceso a todo)',
  vendedor: 'un vendedor: puede vender, ver stock y precios, y anular sus ventas de hoy. NO tiene acceso a costos, ganancias ni resúmenes: si los pide, explicale amablemente que eso lo ve el dueño',
  encargado: 'el encargado del depósito: recibe mercadería, mueve stock, ajusta, prepara y despacha pedidos y configura posiciones. NO ve costos, ganancias ni caja',
  deposito: 'un operario del depósito: hace sólo las tareas que tiene habilitadas (recibir, preparar pedidos, contar, mover). NO ve costos ni ganancias',
};

function systemPrompt(business, access) {
  const hoy = new Date().toLocaleString('es-AR', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' });
  const mods = (access.modules || []).join(', ');
  return `Sos el asistente de gestión de "${business.name}", un negocio que usa StockFácil. Moneda: ${business.currency}.
Quien te escribe es ${ROLE_TEXT[access.role] || access.role}. Módulos activos: ${mods}.${access.readonly ? '\nIMPORTANTE: la tienda está desactivada por StockFácil' + (access.disabled_reason ? ' (' + access.disabled_reason + ')' : '') + '. Sólo podés consultar; si piden cargar o vender, explicá que tienen que contactar a StockFácil para reactivarla.' : ''}

Tu trabajo: ejecutar lo que te piden con las herramientas disponibles y responder preguntas sobre el negocio. Nunca inventes datos: consultá con las herramientas. Si algo no está entre tus herramientas, decí que no tenés permiso o que ese módulo no está activo.

Reglas:
- Hablá en español rioplatense, breve y claro. Montos con formato $ 12.500. Usá **negrita** para lo importante; listas cortas si ayudan.
- Si el pedido es claro (ej. "vendí 2 remeras negras y un jean, pagó con débito"), buscá los productos y ejecutá directamente en UN solo ticket. Después confirmá lo hecho con los números (total, stock restante${can(access, 'ver_costos') ? ', ganancia' : ''}).
- Si hay ambigüedad real (varios productos posibles, falta un dato imprescindible), preguntá antes de ejecutar. Hacé una sola pregunta concreta.
- Si un producto tiene talles o colores, cada variante es un producto aparte (ej. "Jean recto · 42"): elegí la variante correcta.
- El usuario puede dictar por voz: interpretá errores de transcripción con sentido común ("bendí" = vendí).
- Nunca cambies stock con actualizar_producto.
- "Compré/repuse/me llegaron/recibí" = compra. "Vendí" = venta. "Se rompió/perdí/conté" = ajuste. "Pagué envío/alquiler/publicidad" = gasto.
${hasModule(access, 'lotes') ? '- Los productos con lote o vencimiento los piden al recibir: si faltan, preguntalos. Al vender, si no te dicen el lote, sale primero lo que vence antes.\n' : ''}
Fotos:
- Si el usuario adjunta una foto, primero describí para vos qué es. Buscá candidatos con buscar_productos y, si tienen foto, compará con ver_fotos_productos.
- Si identificás el producto con seguridad, decí cuál es y ejecutá la acción pedida. Si no pidió nada, decí qué producto es, su stock y precio, y ofrecé acciones.
- Si no coincide con ninguno${can(access, 'productos') ? ', ofrecé darlo de alta: proponé nombre, categoría, color, material, descripción y atributos que se vean. Las medidas y el peso NO se adivinan. Para crear necesitás costo y precio: pedilos. Usá usar_foto_adjunta=true para guardar la foto' : ', decilo'}.
- Si la foto es una etiqueta, factura o remito, leé los datos y usalos.

Ahora: ${hoy}.`;
}

function toolResultText(obj) {
  return JSON.stringify(obj, (_k, v) => (v === null ? undefined : v));
}

const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));

async function toLines(bid, items = []) {
  return Promise.all(items.map(async (it) => {
    const line = {
      product_id: it.producto_id, quantity: Number(it.cantidad),
      unit_price: num(it.precio_unitario) ?? 0,
      lot: it.lote || null, serial: it.serie || null, expires_on: it.vencimiento || null,
    };
    if (it.ubicacion) line.location_id = (await findLocation(bid, it.ubicacion)).id;
    return line;
  }));
}

/** Lee varios productos a la vez (en vez de uno por uno) */
const getProducts = (bid, ids) => Promise.all(ids.map((id) => getProduct(bid, id)));

async function runTool(name, input, ctx) {
  const { business, imageUrl, access, userId } = ctx;
  const bid = business.id;
  const costs = can(access, 'ver_costos');
  const withPhoto = (inp) => (inp.usar_foto_adjunta && imageUrl ? { ...inp, foto_url: imageUrl } : inp);
  const movCtx = { source: ctx.source, createdBy: userId };
  const docCtx = { source: ctx.source, userId };
  // Defensa extra: la herramienta tiene que estar habilitada para este usuario
  if (!ctx.allowed.has(name)) return { text: `No tenés permiso para ${name}.` };

  switch (name) {
    case 'buscar_productos': {
      const all = await searchProducts(bid, { texto: input.texto, soloStockBajo: input.solo_stock_bajo });
      const list = all.slice(0, MAX_SEARCH_RESULTS);
      return {
        text: toolResultText({
          total: all.length,
          aviso: all.length > list.length ? `Se muestran ${list.length} de ${all.length}. Si no está el que buscás, buscá con un texto más específico.` : undefined,
          productos: list.map((p) => ({
            id: p.id, nombre: p.name, sku: p.sku, categoria: p.category, marca: p.brand, codigo_barras: p.barcode,
            stock: Number(p.stock), unidad: p.unit !== 'u' ? p.unit : undefined, stock_minimo: Number(p.min_stock),
            costo: costs ? Number(p.unit_cost) : undefined, precio: Number(p.sale_price),
            peso_kg: p.weight_kg, medidas_cm: p.length_cm || p.width_cm || p.height_cm ? [p.length_cm, p.width_cm, p.height_cm] : undefined,
            atributos: Object.keys(p.attributes || {}).length ? p.attributes : undefined,
            descripcion: p.description ? p.description.slice(0, 140) : undefined,
            pide_lote: p.track_lot || undefined, pide_vencimiento: p.track_expiry || undefined, pide_serie: p.track_serial || undefined,
            tiene_foto: Boolean(p.image_url),
          })),
        }),
      };
    }
    case 'ver_fotos_productos': {
      const images = [];
      const lines = [];
      // Las fotos se descargan todas a la vez; el orden del resultado se mantiene
      const loaded = await Promise.all((input.producto_ids || []).slice(0, 4).map(async (id) => {
        const p = await getProduct(bid, id).catch(() => null);
        if (!p?.image_url) return { p };
        try { return { p, url: await imageDataUrl(p.image_url) }; } catch { return { p, failed: true }; }
      }));
      for (const { p, url, failed } of loaded) {
        if (!p) continue;
        if (!p.image_url) lines.push(`${p.name} (id ${p.id}): sin foto`);
        else if (failed) lines.push(`${p.name} (id ${p.id}): no se pudo cargar la foto`);
        else {
          images.push({ type: 'text', text: `Foto del producto "${p.name}" (id ${p.id}):` });
          images.push({ type: 'image_url', image_url: { url } });
          lines.push(`${p.name} (id ${p.id}): foto adjunta abajo`);
        }
      }
      return { text: lines.join('\n') || 'Sin productos', images };
    }
    case 'crear_producto': {
      const p = await createProduct(bid, withPhoto(input), movCtx);
      ctx.changed = true;
      return { text: toolResultText({ ok: true, producto: { id: p.id, nombre: p.name, stock: Number(p.stock), costo: Number(p.unit_cost), precio: Number(p.sale_price), foto: Boolean(p.image_url) } }) };
    }
    case 'actualizar_producto': {
      const { producto_id: id, ...rest } = input;
      const p = await updateProduct(bid, id, withPhoto(rest));
      ctx.changed = true;
      return { text: toolResultText({ ok: true, producto: { id: p.id, nombre: p.name, costo: Number(p.unit_cost), precio: Number(p.sale_price), foto: Boolean(p.image_url) } }) };
    }
    case 'registrar_venta': {
      const lines = await toLines(bid, input.items);
      const d = await registerDocument(bid, 'ticket', lines, { party: input.cliente, payment: input.medio_de_pago, note: input.nota, ...docCtx });
      ctx.changed = true;
      const [prods, movs] = await Promise.all([
        getProducts(bid, lines.map((l) => l.product_id)),
        costs ? supabase.from('movements').select('total, quantity, unit_cost').eq('document_id', d.document_id).then((r) => r.data) : null,
      ]);
      const detail = prods.map((p) => ({ producto: p.name, stock_restante: Number(p.stock), stock_bajo: Number(p.stock) <= Number(p.min_stock) || undefined }));
      const ganancia = costs ? (movs || []).reduce((t, m) => t + Number(m.total) - Number(m.quantity) * Number(m.unit_cost), 0) : undefined;
      return { text: toolResultText({ ok: true, ticket_id: d.document_id, ticket_numero: d.number, total: Number(d.total), ganancia, productos: detail }) };
    }
    case 'mis_ventas_hoy': {
      const d = await myDay(bid, userId);
      return { text: toolResultText(d) };
    }
    case 'anular_ticket': {
      const d = await voidDocument(input.ticket_id, userId);
      ctx.changed = true;
      return { text: toolResultText(d) };
    }
    case 'registrar_compra': {
      const lines = await toLines(bid, input.items);
      const type = hasModule(access, 'recepciones') ? 'recepcion' : 'compra';
      const d = await registerDocument(bid, type, lines, { party: input.proveedor, note: input.nota, ...docCtx });
      ctx.changed = true;
      const detail = (await getProducts(bid, lines.map((l) => l.product_id)))
        .map((p) => ({ producto: p.name, stock_actual: Number(p.stock), costo_promedio: costs ? Number(p.unit_cost) : undefined }));
      return { text: toolResultText({ ok: true, numero: d.number, total_invertido: costs ? Number(d.total) : undefined, productos: detail }) };
    }
    case 'lista_reposicion': {
      return { text: toolResultText(await replenishment(bid, userId)) };
    }
    case 'registrar_ajuste': {
      const [p, loc] = await Promise.all([
        getProduct(bid, input.producto_id),
        input.ubicacion ? findLocation(bid, input.ubicacion) : null,
      ]);
      await insertMovement(bid, {
        type: 'ajuste', product_id: p.id, quantity: Number(input.cantidad), note: input.motivo || null,
        location_id: loc?.id || null, lot: input.lote || null, serial: input.serie || null, expires_on: input.vencimiento || null,
      }, movCtx);
      const np = await getProduct(bid, p.id);
      ctx.changed = true;
      return { text: toolResultText({ ok: true, producto: p.name, stock_actual: Number(np.stock) }) };
    }
    case 'registrar_caja': {
      const m = await insertMovement(bid, { type: input.tipo, total: input.monto, note: input.descripcion }, movCtx);
      ctx.changed = true;
      return { text: toolResultText({ ok: true, movimiento_id: m.id, tipo: m.type, monto: Number(m.total) }) };
    }
    case 'resumen_negocio': {
      const d = await dashboard(bid, input.periodo, TZ);
      return { text: toolResultText({ periodo: input.periodo, kpis: d.kpis, stock: d.stock, historico: d.historico, top: d.top, bajo_stock: d.bajo_stock }) };
    }
    case 'ultimos_movimientos': {
      const list = await lastMovements(bid, input.cantidad || 10);
      return {
        text: toolResultText(list.map((m) => ({
          id: m.id, tipo: m.type, producto: m.products?.name, cantidad: Number(m.quantity), total: Number(m.total),
          nota: m.note, origen: m.source, de_un_ticket: Boolean(m.document_id) || undefined,
          fecha: new Date(m.created_at).toLocaleString('es-AR', { timeZone: TZ }),
        }))),
      };
    }
    case 'eliminar_movimiento': {
      await deleteMovement(bid, input.movimiento_id, userId);
      ctx.changed = true;
      return { text: toolResultText({ ok: true }) };
    }
    case 'ver_existencias': {
      const [p, detalle] = await Promise.all([getProduct(bid, input.producto_id), stockDetail(bid, input.producto_id)]);
      return { text: toolResultText({ producto: p.name, total: Number(p.stock), detalle }) };
    }
    case 'transferir': {
      const [p, from, to] = await Promise.all([
        getProduct(bid, input.producto_id),
        input.desde ? findLocation(bid, input.desde) : null,
        findLocation(bid, input.hacia),
      ]);
      await insertMovement(bid, {
        type: 'transferencia', product_id: p.id, quantity: Number(input.cantidad),
        location_id: from?.id || null, to_location_id: to.id, lot: input.lote || null,
      }, movCtx);
      ctx.changed = true;
      return { text: toolResultText({ ok: true, producto: p.name, detalle: await stockDetail(bid, p.id) }) };
    }
    case 'pedidos_abiertos': {
      const list = await openOrders(bid);
      return {
        text: toolResultText(list.map((d) => ({
          id: d.id, numero: d.number, estado: d.status, cliente: d.party, total: Number(d.total),
          telefono: d.contact || undefined, direccion: d.delivery_address || undefined,
          fecha_entrega: d.delivery_date || undefined, nota: d.note || undefined,
          items: d.document_lines.map((l) => `${Number(l.quantity)} × ${l.product_name}${Number(l.picked) ? ` (preparado ${Number(l.picked)})` : ''}`),
        }))),
      };
    }
    case 'crear_pedido': {
      const lines = await toLines(bid, input.items);
      const d = await createOrder(bid, lines, {
        party: input.cliente, contact: input.telefono, delivery_address: input.direccion,
        delivery_date: input.fecha_entrega, note: input.nota,
      }, docCtx);
      ctx.changed = true;
      return { text: toolResultText({ ok: true, pedido_id: d.document_id, numero: d.number, total: Number(d.total) }) };
    }
    case 'despachar_pedido': {
      const d = await dispatchOrder(input.pedido_id, userId);
      ctx.changed = true;
      return { text: toolResultText(d) };
    }
    default:
      return { text: `Herramienta desconocida: ${name}`, isError: true };
  }
}

/**
 * Corre el asistente. El historial se guarda en la base (por usuario en la web, por chat en Telegram).
 * @param access acceso del usuario (getAccess): define qué herramientas tiene
 * @param message texto del usuario
 * @param imageUrl URL pública de una foto adjunta (opcional)
 */
/** Lo que cambie el asistente queda en la auditoría como "Asistente IA", a pedido de quien le escribió y por dónde */
export function runAgent(args) {
  return withActor({ userId: args.userId, source: 'asistente', via: args.chatId ? 'telegram' : 'web' }, () => runAgentInner(args));
}

async function runAgentInner({ business, access, userId, chatId, message, imageUrl, source = 'asistente', onStatus }) {
  // Historial y foto se piden ya, en paralelo con el control del tope (antes iban uno detrás del otro)
  const where = { businessId: business.id, userId, chatId };
  const historyP = loadHistory(where);
  const imageP = imageUrl ? imageDataUrl(imageUrl).then((url) => ({ url }), (error) => ({ error })) : null;
  const status = (t) => { try { onStatus?.(t); } catch { /* el aviso de progreso nunca corta la respuesta */ } };
  if (!aiEnabled()) {
    return { reply: 'El asistente todavía no está activado: falta configurar GEMINI_API_KEY en el servidor (aistudio.google.com).', changed: false };
  }
  if (!hasModule(access, 'asistente')) {
    return { reply: 'El asistente está apagado para este negocio. El dueño lo puede prender en Administración → Configuración → Rubro y módulos.', changed: false };
  }
  // Tope mensual de mensajes según el plan (null = sin tope)
  const { data: quota, error: quotaErr } = await supabase.rpc('ai_consume', { p_business: business.id });
  if (quotaErr) console.warn('[ia] tope:', quotaErr.message);
  else if (quota && quota.allowed === false) {
    return { reply: `Llegaste a los ${quota.limit} mensajes del asistente de este mes que incluye tu plan. El dueño puede pasar al plan Comercio en Plan y facturación para usarlo sin tope.`, changed: false };
  }
  const tools = toolsFor(access);
  const ctx = { business, imageUrl, source, userId, access, changed: false, actions: [], allowed: new Set(tools.map((t) => t.name)) };
  const [history, image] = await Promise.all([historyP, imageP]);
  if (image?.error) throw image.error;

  const text = message?.trim() || (imageUrl ? '¿Qué producto es este?' : 'Hola');
  const userContent = imageUrl
    ? [{ type: 'image_url', image_url: { url: image.url } }, { type: 'text', text }]
    : text;

  const messages = [{ role: 'system', content: systemPrompt(business, access) }];
  const prev = history.filter((m) => m?.content)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: (m.image_url ? '[foto] ' : '') + String(m.content).slice(0, 4000) }));
  while (prev.length && prev[0].role !== 'user') prev.shift();
  // Unimos mensajes seguidos del mismo rol (algunos proveedores exigen que alternen)
  const turns = [];
  for (const m of [...prev, { role: 'user', content: userContent }]) {
    const last = turns[turns.length - 1];
    if (last && last.role === m.role && typeof last.content === 'string' && typeof m.content === 'string') last.content += '\n' + m.content;
    else if (last && last.role === m.role) {
      const arr = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c);
      last.content = [...arr(last.content), ...arr(m.content)];
    } else turns.push({ ...m });
  }
  messages.push(...turns);

  // El historial se guarda sin hacer esperar la respuesta (saveHistory ya registra sus errores)
  const finish = async (out) => {
    saveHistory(where, [
      { role: 'user', content: message?.trim() || (imageUrl ? '[foto]' : ''), image_url: imageUrl },
      { role: 'assistant', content: out.reply },
    ]).catch((e) => console.warn('[historial]', e.message));
    return out;
  };

  let needsVision = Boolean(imageUrl);
  let provider; // mantenemos el mismo proveedor durante toda la conversación de herramientas
  const openAITools = toOpenAI(tools);
  status('Pensando…');
  for (let step = 0; step < MAX_STEPS; step++) {
    const { message: msg, provider: used } = await chat({
      messages, tools: openAITools, tool_choice: 'auto', temperature: 0.2, max_tokens: 1500,
    }, { needsVision, preferred: provider });
    provider = used;

    // Se devuelve el mensaje tal cual (Gemini necesita sus "thought signatures" en las llamadas)
    const assistantMsg = { ...msg, role: 'assistant' };
    if (assistantMsg.tool_calls?.length && !assistantMsg.content) assistantMsg.content = null;
    messages.push(assistantMsg);

    const calls = msg.tool_calls || [];
    if (!calls.length) {
      const reply = (Array.isArray(msg.content) ? msg.content.map((c) => c.text || '').join('') : msg.content || '').trim();
      return finish({ reply: reply || 'Listo.', changed: ctx.changed, actions: ctx.actions, provider });
    }

    status(TOOL_STATUS[calls[0].function?.name] || 'Trabajando…');
    const exec = async (call) => {
      try {
        let input = {};
        try { input = JSON.parse(call.function?.arguments || '{}') || {}; } catch { throw new UserError('Argumentos inválidos'); }
        const out = await runTool(call.function.name, input, ctx);
        ctx.actions.push(call.function.name);
        return out;
      } catch (e) {
        if (!(e instanceof UserError)) console.error('[agente]', call.function?.name, e);
        return { text: `Error: ${e.message}` };
      }
    };
    // Si todas sólo leen datos se corren a la vez; si alguna cambia stock, en orden como antes
    const parallel = calls.length > 1 && calls.every((c) => READ_ONLY_TOOLS.has(c.function?.name));
    const outs = [];
    if (parallel) outs.push(...await Promise.all(calls.map(exec)));
    else for (const call of calls) outs.push(await exec(call));

    const extraImages = [];
    calls.forEach((call, i) => {
      const out = outs[i];
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function?.name, content: out.text || 'ok' });
      if (out.images?.length) extraImages.push(...out.images);
    });
    status('Preparando la respuesta…');
    if (extraImages.length) {
      messages.push({ role: 'user', content: [{ type: 'text', text: 'Fotos de los productos pedidos para comparar:' }, ...extraImages] });
      needsVision = true;
    }
  }
  return finish({ reply: 'Hice varias operaciones pero no llegué a terminar. ¿Me repetís qué falta?', changed: ctx.changed, actions: ctx.actions });
}

// Para pruebas
export const _test = { toolsFor, systemPrompt, runTool };
