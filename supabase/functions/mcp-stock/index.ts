// =====================================================================
// StockFácil — conector MCP para ChatGPT (Supabase Edge Function "mcp-stock")
//
// Cada pedido llega con el token del usuario que inició sesión desde ChatGPT.
// El cliente de Supabase actúa como ese usuario: las reglas de acceso de
// StockFácil (owns_business) limitan todo a SU negocio, y los triggers de
// movements validan stock, cantidades y costo promedio igual que en la web
// y en Telegram. Los movimientos quedan con source = 'asistente' y
// created_by = 'ChatGPT · <email>'.
// =====================================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@^2.0.0";
import { pipeline } from "npm:@supabase/middleware@1";
import { withOAuthProtectedResource, withSupabase } from "npm:@supabase/server@1";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@^4.3.6";

type Cliente = SupabaseClient;

const TZ = "America/Argentina/Buenos_Aires";
const CAMPOS_PRODUCTO =
  "id, name, sku, barcode, category, brand, stock, min_stock, unit_cost, sale_price, attributes";

type Producto = {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  brand: string | null;
  stock: number;
  min_stock: number;
  unit_cost: number;
  sale_price: number;
  attributes: Record<string, unknown> | null;
};

// ---------- Respuestas ----------
const ok = (datos: unknown) => ({
  content: [{ type: "text" as const, text: typeof datos === "string" ? datos : JSON.stringify(datos, null, 2) }],
});
const fallo = (mensaje: string) => ({
  content: [{ type: "text" as const, text: `Error: ${mensaje}` }],
  isError: true,
});

const conAlerta = (p: Producto) => ({
  ...p,
  stock: Number(p.stock),
  min_stock: Number(p.min_stock),
  bajo_minimo: Number(p.stock) < Number(p.min_stock),
});

// Caracteres que rompen el filtro .or() de PostgREST
const limpiar = (t: string) => t.replace(/[,()%*]/g, " ").trim();

// ---------- Servidor ----------
function crearServidor(supabase: Cliente): McpServer {
  const server = new McpServer({ name: "stockfacil", version: "1.0.0" });

  // Negocio del usuario (las reglas de acceso solo devuelven los suyos)
  let negocioCache: { id: string; name: string; currency: string } | null = null;
  const negocio = async () => {
    if (negocioCache) return negocioCache;
    const { data, error } = await supabase
      .from("businesses")
      .select("id, name, currency")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Tu usuario no tiene un negocio en StockFácil. Crealo primero desde la web.");
    negocioCache = data;
    return data;
  };

  const autor = async () => {
    const { data } = await supabase.auth.getUser();
    return `ChatGPT · ${data.user?.email ?? "usuario"}`;
  };

  const producto = async (productoId: string) => {
    const n = await negocio();
    const { data, error } = await supabase
      .from("products")
      .select(CAMPOS_PRODUCTO)
      .eq("business_id", n.id)
      .eq("id", productoId)
      .eq("active", true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("No encontré ese producto. Buscalo primero con buscar_producto.");
    return data as Producto;
  };

  const ejecutar = async (fn: () => Promise<ReturnType<typeof ok>>) => {
    try {
      return await fn();
    } catch (e) {
      return fallo(e instanceof Error ? e.message : String(e));
    }
  };

  // 1. Buscar productos
  server.registerTool(
    "buscar_producto",
    {
      title: "Buscar producto",
      description:
        "Busca productos activos del negocio por parte del nombre, SKU, código de barras, categoría o marca. " +
        "Usala siempre antes de consultar o registrar movimientos, para obtener el id exacto del producto.",
      inputSchema: z.object({
        texto: z.string().min(1).describe("Parte del nombre, SKU, código de barras, categoría o marca"),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ texto }) =>
      ejecutar(async () => {
        const n = await negocio();
        const t = limpiar(texto);
        if (!t) return fallo("Escribí algo para buscar.");
        const p = `%${t}%`;
        const { data, error } = await supabase
          .from("products")
          .select(CAMPOS_PRODUCTO)
          .eq("business_id", n.id)
          .eq("active", true)
          .or(`name.ilike.${p},sku.ilike.${p},barcode.ilike.${p},category.ilike.${p},brand.ilike.${p}`)
          .order("name")
          .limit(20);
        if (error) return fallo(error.message);
        if (!data.length) return fallo(`No encontré productos que coincidan con "${texto}".`);
        return ok({ negocio: n.name, moneda: n.currency, productos: (data as Producto[]).map(conAlerta) });
      }),
  );

  // 2. Consultar un producto
  server.registerTool(
    "consultar_stock",
    {
      title: "Consultar stock",
      description: "Devuelve stock, mínimo, costo y precio de venta de un producto por su id.",
      inputSchema: z.object({
        producto_id: z.string().uuid().describe("Id del producto (obtenelo con buscar_producto)"),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ producto_id }) => ejecutar(async () => ok(conAlerta(await producto(producto_id)))),
  );

  // 3. Productos bajo el mínimo
  server.registerTool(
    "stock_bajo",
    {
      title: "Productos bajo el mínimo",
      description: "Lista los productos activos cuyo stock está por debajo del stock mínimo.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    () =>
      ejecutar(async () => {
        const n = await negocio();
        const { data, error } = await supabase
          .from("products")
          .select(CAMPOS_PRODUCTO)
          .eq("business_id", n.id)
          .eq("active", true)
          .gt("min_stock", 0)
          .order("name");
        if (error) return fallo(error.message);
        const bajos = (data as Producto[]).map(conAlerta).filter((p) => p.bajo_minimo);
        return ok(bajos.length ? bajos : "No hay productos por debajo del mínimo.");
      }),
  );

  // 4, 5 y 6. Registrar movimientos (los triggers de StockFácil validan y actualizan el stock)
  const registrar = (
    productoId: string,
    tipo: "compra" | "venta" | "ajuste",
    cantidad: number,
    precioUnitario: number | undefined,
    nota: string | undefined,
  ) =>
    ejecutar(async () => {
      const n = await negocio();
      const antes = await producto(productoId);
      const { data, error } = await supabase
        .from("movements")
        .insert({
          business_id: n.id,
          product_id: productoId,
          type: tipo,
          quantity: cantidad,
          unit_price: precioUnitario ?? 0,
          note: nota?.trim() || null,
          source: "asistente",
          created_by: await autor(),
        })
        .select("id, type, quantity, unit_price, total, created_at")
        .single();
      if (error) return fallo(error.message);
      const despues = await producto(productoId);
      return ok({
        movimiento: data,
        producto: despues.name,
        stock_anterior: Number(antes.stock),
        stock_nuevo: Number(despues.stock),
        bajo_minimo: Number(despues.stock) < Number(despues.min_stock),
        moneda: n.currency,
      });
    });

  const confirmar =
    "Antes de llamarla, mostrale al usuario el producto, la cantidad y el precio, y pedile que confirme con un sí.";

  server.registerTool(
    "registrar_compra",
    {
      title: "Registrar compra (entrada)",
      description:
        "Suma stock por una compra o ingreso de mercadería. Actualiza el costo promedio. " +
        `Si no se indica costo unitario, usa el costo cargado. ${confirmar}`,
      inputSchema: z.object({
        producto_id: z.string().uuid().describe("Id del producto"),
        cantidad: z.number().positive().describe("Unidades que ingresan"),
        costo_unitario: z.number().positive().optional().describe("Costo por unidad de esta compra"),
        nota: z.string().optional().describe("Proveedor, remito u orden de compra"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ producto_id, cantidad, costo_unitario, nota }) =>
      registrar(producto_id, "compra", cantidad, costo_unitario, nota),
  );

  server.registerTool(
    "registrar_venta",
    {
      title: "Registrar venta (salida)",
      description:
        "Descuenta stock por una venta o entrega a un cliente. No permite vender más de lo disponible. " +
        `Si no se indica precio, usa el precio de venta cargado. ${confirmar}`,
      inputSchema: z.object({
        producto_id: z.string().uuid().describe("Id del producto"),
        cantidad: z.number().positive().describe("Unidades que salen"),
        precio_unitario: z.number().positive().optional().describe("Precio por unidad de esta venta"),
        nota: z.string().optional().describe("Cliente, presupuesto o remito"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ producto_id, cantidad, precio_unitario, nota }) =>
      registrar(producto_id, "venta", cantidad, precio_unitario, nota),
  );

  server.registerTool(
    "registrar_ajuste",
    {
      title: "Registrar ajuste de stock",
      description:
        "Corrige el stock con una cantidad con signo (positivo suma, negativo resta) y un motivo obligatorio: " +
        "conteo físico, rotura, consumo interno, error de carga. No puede dejar stock negativo. " +
        `Así se corrigen los errores, sin borrar movimientos. ${confirmar}`,
      inputSchema: z.object({
        producto_id: z.string().uuid().describe("Id del producto"),
        cantidad: z.number().refine((v) => v !== 0, "No puede ser 0").describe("Positivo suma, negativo resta"),
        motivo: z.string().min(3).describe("Por qué se ajusta"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ producto_id, cantidad, motivo }) => registrar(producto_id, "ajuste", cantidad, undefined, motivo),
  );

  // 7. Historial de un producto
  server.registerTool(
    "historial",
    {
      title: "Historial de movimientos",
      description: "Últimos movimientos de un producto: fecha, tipo, cantidad, precio, nota, origen y quién lo cargó.",
      inputSchema: z.object({
        producto_id: z.string().uuid().describe("Id del producto"),
        limite: z.number().int().min(1).max(100).default(20),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ producto_id, limite }) =>
      ejecutar(async () => {
        const n = await negocio();
        const { data, error } = await supabase
          .from("movements")
          .select("created_at, type, quantity, unit_price, total, note, source, created_by")
          .eq("business_id", n.id)
          .eq("product_id", producto_id)
          .order("created_at", { ascending: false })
          .limit(limite ?? 20);
        if (error) return fallo(error.message);
        return ok(data.length ? data : "Sin movimientos para ese producto.");
      }),
  );

  // 8. Resumen del negocio (el mismo que el tablero y el /resumen de Telegram)
  server.registerTool(
    "resumen",
    {
      title: "Resumen del negocio",
      description: "Ventas, ganancia, gastos, caja y capital en stock del período.",
      inputSchema: z.object({
        periodo: z.enum(["hoy", "semana", "mes", "anio"]).default("mes"),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ periodo }) =>
      ejecutar(async () => {
        const n = await negocio();
        const { data, error } = await supabase.rpc("get_dashboard_period", {
          p_business: n.id,
          p_period: periodo ?? "mes",
          p_tz: TZ,
        });
        if (error) return fallo(error.message);
        return ok({ negocio: n.name, moneda: n.currency, periodo, ...data });
      }),
  );

  return server;
}

// ---------- Punto de entrada ----------
Deno.serve(
  pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: "user" })],
    async (req, { supabase }) => {
      // Un servidor nuevo por pedido: las Edge Functions no guardan estado
      const handler = createMcpHandler(() => crearServidor(supabase));
      return handler.fetch(req);
    },
  ),
);
