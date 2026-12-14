# 📦 StockFácil

App para emprendedores: gestión de stock, ventas, gastos y ganancias desde un **panel web** y un **bot de Telegram**.

| Parte | Tecnología | Deploy |
|---|---|---|
| Base de datos + login | Supabase (Postgres, Auth, RLS, Realtime) | supabase.com |
| Bot de Telegram | Node 20 + Express + Telegraf (webhook) | Render |
| Panel / Dashboard | React + Vite + Recharts | Vercel |

```
stockfacil/
├── supabase/schema.sql   ← tablas, triggers de stock, seguridad, funciones del dashboard
├── backend/              ← bot de Telegram (Render)
├── frontend/             ← panel web (Vercel)
└── render.yaml           ← blueprint de Render
```

## Qué hace

**✨ Asistente IA (web y Telegram)**: hablale o escribile en lenguaje natural ("vendí 2 remeras negras", "pagué 3500 de envío", "¿cómo vengo este mes?"). Mandale una **foto** de un artículo y lo reconoce comparándolo con tu catálogo: te dice cuál es, su stock y precio, y ejecuta lo que pidas (vender, reponer, actualizar la foto) o lo da de alta con nombre, categoría, color y descripción. También entiende **audios** (micrófono en la web y notas de voz en Telegram).

Usa Google Gemini (`gemini-3.5-flash-lite`) por defecto, con **facturación activa** en el proyecto de Google (ver abajo: en el nivel gratis Google puede usar los datos de tus clientes para mejorar sus productos). Opcionalmente Groq (Whisper para audios) y OpenRouter como respaldo automático si un proveedor falla. Los modelos `:free` de OpenRouter quedan apagados salvo `AI_ALLOW_FREE_MODELS=1` (sólo para pruebas sin clientes reales).

**🖼️ Fichas completas**: foto, marca, código de barras, peso, largo/ancho/alto, talle, color, material y descripción comercial.

**💲 Remarcador con IA (migration_012)**: subí la lista de precios del proveedor (PDF, Excel, CSV o una foto) en *Administración → Actualizar precios*, o mandala al bot de Telegram (una foto necesita la palabra "lista" en el texto). La IA lee los artículos, los empareja con tu catálogo (por código del proveedor, SKU o código de barras, y si no por nombre; los dudosos los desempata Gemini) y propone el costo nuevo (con descuento e IVA opcionales) y el precio de venta que mantiene el recargo de cada producto, redondeado. Nada cambia hasta que tocás **Aplicar**; cada lista aplicada se puede deshacer. El costo del proveedor se guarda aparte (`supplier_cost`) y no pisa el costo promedio, así la ganancia histórica no cambia. Sólo el dueño (ver costos + productos). Modelo: `AI_PRICELIST_MODEL` (por defecto el mismo Gemini).

**🔌 Integración con tiendas**: `GET /api/v1/catalog` con header `X-Api-Key` devuelve el catálogo (precio, stock, fotos, medidas, peso) para conectar tu web de ventas.

**Panel web**
- **Dashboard** por período (hoy, 7 y 30 días, mes, año): ventas, ganancia bruta y neta, margen, gastos, invertido en mercadería, entradas/salidas y balance de caja, gráficos diarios, más vendidos, alertas de stock bajo, capital inmovilizado en stock y ganancia potencial, histórico total. Se actualiza solo cuando cargás algo desde Telegram.
- **Productos**: alta/edición, costo, precio, margen, stock mínimo, stock inicial; botones rápidos Vender / Reponer / Ajustar.
- **Movimientos**: ventas, compras, gastos, otros ingresos y ajustes, con filtro y "deshacer" (el stock se revierte solo).
- **Configuración**: datos del negocio, moneda, vincular uno o varios chats de Telegram.

**Bot de Telegram**
```
/alta Remera negra | 10 | 5000 | 9500 | 3   (nombre | cant | costo | precio | stock mín)
/venta Remera negra | 2                     (usa el precio cargado, o agregá | precio)
/compra Remera negra | 20 | 4800            (repone stock y recalcula costo promedio)
/gasto 3500 | envío
/ingreso 20000 | aporte de capital
/ajuste Remera negra | -1 | fallada
/precio Remera negra | 9900
/stock [búsqueda]   /bajo   /resumen hoy|semana|mes|anio   /ultimos   /deshacer
```
Busca productos por nombre parcial o SKU y entiende números como `1.500,50`.

**Reglas de negocio (en la base de datos, no se pueden saltear)**
- El stock sólo cambia con movimientos; no puede quedar negativo.
- La compra recalcula el **costo promedio ponderado**; cada venta guarda el costo del momento, así la ganancia histórica no cambia si después actualizás costos.
- Cada usuario sólo ve su negocio (Row Level Security).

---

## Despliegue paso a paso

### 1) Supabase
1. Creá un proyecto en <https://supabase.com>.
2. **SQL Editor → New query** → pegá todo `supabase/schema.sql` → **Run**.
3. **Authentication → URL Configuration**: en *Site URL* poné la URL de Vercel (la tenés en el paso 4; podés volver después).
4. **Project Settings → API**: copiá `Project URL`, `anon public key` y `service_role key`.

> Si no querés confirmación por email: *Authentication → Providers → Email → Confirm email* desactivado.

Después corré también **`supabase/migration_002_asistente_fotos.sql`** (fotos, medidas, API key) y **`supabase/migration_003_rubros_roles_industrial.sql`** (rubros, módulos, usuarios con roles, tickets, variantes y nivel industrial) y **`supabase/migration_004_admin_plataforma.sql`** (panel de administración, suscripciones, estado de cuenta y tiendas desactivadas) y **`supabase/migration_005_suscripciones.sql`** (planes, precios y suscripción autogestionada con Mercado Pago) y **`supabase/migration_006_pedidos_cabecera.sql`** (cabecera de entrega en los pedidos: a quién, teléfono, dirección, fecha y observaciones). Para el Remarcador con IA corré también **`supabase/migration_012_remarcador.sql`**.

> Dejá activado *Authentication → Providers → Email → Confirm email*: las invitaciones a vendedores se aceptan por email, y la confirmación garantiza que quien entra es el dueño de ese email.

> ⚠️ En Render, `SUPABASE_SERVICE_ROLE_KEY` debe ser la clave **secret** (`sb_secret_...`) o la **service_role**, nunca la publishable. Si la cargás mal, el bot dice "código inválido". Abrí `https://<tu-backend>.onrender.com/health` para verificarlo.

### 2) Bot de Telegram
1. Hablale a **@BotFather** → `/newbot` → elegí nombre y usuario (ej. `MiStockBot`).
2. Guardá el **token**.

### 3) Render (bot)
1. Subí esta carpeta a un repo de GitHub.
2. En Render: **New → Blueprint** → elegí el repo (usa `render.yaml`).
3. Completá las variables:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (la **service_role**, secreta)
   - `TELEGRAM_BOT_TOKEN`
   - `FRONTEND_URL` (URL de Vercel)
   - `GEMINI_API_KEY` — en <https://aistudio.google.com/apikey> (activa el asistente: texto, fotos y audios). **Con clientes pagos, el proyecto de esa clave tiene que tener la facturación activa**: en AI Studio → *Get API key* → en la fila del proyecto, *Set up billing* (o *Billing* en el menú) y vinculá una cuenta de facturación de Google Cloud con tarjeta. La misma clave pasa al nivel pago; no hay que cambiarla en Render. Poné un presupuesto con alerta en Google Cloud → Billing → Budgets.
   - Opcionales: `GROQ_API_KEY` (gratis en <https://console.groq.com>, transcribe audios con Whisper y sirve de respaldo), `OPENROUTER_API_KEY` + `OPENROUTER_MODEL` (un modelo pago; los `:free` sólo con `AI_ALLOW_FREE_MODELS=1`), `AI_MODEL` para cambiar el modelo de Gemini (ej. `gemini-3.6-flash`, mejor visión pero menos cupo diario), `AI_REASONING_EFFORT` (por defecto `low`, que responde más rápido; `medium`/`high` piensa más, `off` usa lo que decida el modelo)
4. Deploy. Render define `RENDER_EXTERNAL_URL` y el bot registra el webhook solo. Verificá `https://tu-servicio.onrender.com/health`.

> En el plan gratis Render "duerme" el servicio tras 15 min sin uso: el primer mensaje puede tardar ~30-50 s en responder. Para evitarlo, usá un plan pago o un ping externo (ej. UptimeRobot a `/health` cada 10 min).

### 4) Vercel (panel)
1. **Add New → Project** → elegí el repo → **Root Directory: `frontend`** (Vercel detecta Vite).
2. Variables de entorno:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY` (la **anon**, nunca la service role)
   - `VITE_TELEGRAM_BOT_USERNAME` (sin @)
   - `VITE_API_URL` (URL del backend en Render, ej. `https://stockfacil-bot.onrender.com`)
   - Datos legales que aparecen en la landing, los términos, la privacidad y el botón de baja: `VITE_LEGAL_NAME` (nombre o razón social), `VITE_LEGAL_CUIT`, `VITE_LEGAL_ADDRESS` (domicilio), `VITE_SUPPORT_EMAIL` y `VITE_WHATSAPP` (ej. `5491122334455`, sin + ni espacios)
3. Deploy. Volvé a Supabase y poné esa URL como *Site URL*.

### 5) Uso
1. Entrá al panel, creá tu cuenta y el negocio.
2. **Configuración → Generar código** → "Abrir en Telegram" (o enviá `/vincular CODIGO` al bot).
3. ¡Listo! Cargá productos y ventas desde donde quieras.

---

## Desarrollo local

```bash
# Backend (sin PUBLIC_URL funciona por polling)
cd backend && cp .env.example .env   # completar
npm install && npm run dev

# Frontend
cd frontend && cp .env.example .env  # completar
npm install && npm run dev           # http://localhost:5173
```

## Rubros, módulos y roles (migration_003)

Al crear un negocio se elige el **rubro** (Ropa, Kiosco, Tienda, Industria). El rubro prende un conjunto de **módulos** que el dueño puede cambiar en *Ajustes → Rubro y módulos*. Lo que está apagado no aparece en el panel, el bot ni el asistente.

| Nivel | Módulos |
|---|---|
| Básico | Stock y productos, Ventas (tickets con varios productos y medio de pago), Reposición (lista sugerida), Caja, Multiusuario, Variantes (talle/color con stock propio), Código de barras, Asistente IA y Telegram, Notificaciones |
| Industrial | Ubicaciones y transferencias, Lotes y vencimientos (sale primero lo que vence antes), Números de serie, Recepciones, Pedidos y picking, Auditoría y conteos |

**Roles**: *Dueño* (todo), *Vendedor* (vende, ve stock y precio de venta, anula sus ventas del día; no ve costos ni ganancias; opcionalmente repone), *Encargado* y *Operario* (ver migration_008). Los permisos se validan en la base (RLS y funciones), así que valen igual en la web, Telegram y el asistente. Cada persona vincula su propio chat de Telegram desde *Ajustes*.

**Plan industrial**: lo habilita un administrador de la plataforma. Agregate una vez en el SQL Editor y después cambiá el plan desde *Ajustes*:

```sql
insert into public.platform_admins(user_id) select id from auth.users where email = 'TU_EMAIL';
```

**Pruebas de la base**: `sudo ./supabase/tests/run_tests.sh` (Postgres local, nunca producción). Prueba la migración sobre datos viejos, idempotencia, permisos por rol, FEFO, series, pedidos, conteos y avisos. El backend tiene una prueba de punta a punta del bot y el asistente (`INTEGRATION=1 npm test` contra una base de prueba).

## Administración de la plataforma (migration_004)

Si estás en `platform_admins`, aparece **Administración** en el menú: todos los negocios con dueño, rubro, suscripción, usuarios, ventas de los últimos 30 días, última actividad y saldo. Desde el detalle de cada negocio podés:

- Cambiar las prestaciones (Básico / Industrial) y la suscripción (plan, monto, estado, día de cobro, prueba hasta, adicionales).
- Ver y cargar el **estado de cuenta**: *Generar abonos del mes* crea el cargo de cada suscripción activa (sin duplicar); después lo marcás pagado (con referencia) o lo anulás.
- Ver los tickets (con sus líneas y quién los hizo) y la auditoría del negocio.
- **Desactivar la tienda** con un motivo: el negocio puede entrar y ver sus datos, pero la base rechaza ventas, cargas e invitaciones, también desde Telegram y el asistente. Se reactiva con un clic.

El dueño de cada negocio ve su suscripción y su estado de cuenta en *Ajustes*. Los días de prueba se cambian en `public.trial_days()`.

> Nota: el conector MCP para ChatGPT sigue pensado para el dueño (registra movimientos directo, que sólo el dueño puede hacer).

## Planes y suscripción autogestionada (migration_005)

Cada negocio arranca con **14 días de prueba con todo habilitado**. En **Plan y facturación** (abajo en el menú) el dueño elige plan, suma add-ons, ve el total en vivo y se suscribe con Mercado Pago.

| Plan | Precio / mes | Incluye |
|---|---|---|
| Emprendedor | $14.900 | Stock, ventas, caja, reposición, variantes, código de barras, asistente (150 mensajes por mes), 2 usuarios |
| Comercio | $29.900 | Todo lo básico + avisos, asistente sin tope, 5 usuarios |
| Industrial | $69.900 | Todo: ubicaciones, lotes, series, recepciones, pedidos, auditoría, rol depósito, usuarios ilimitados |

Add-ons: cada módulo industrial suelto $9.900 y usuario extra $2.900. Pago anual = 10 meses. Si el plan Industrial le sale igual o hasta 10% más, se lo sugiere.

- **Precios**: tabla `plan_prices`. Un administrador la puede editar (SQL Editor o panel) y no hace falta tocar código. Los suscriptos ya activos siguen pagando su monto hasta que cambien de plan.
- **Topes**: los módulos que se pueden prender salen de la suscripción (`entitled_modules`), los usuarios se controlan al invitar y los mensajes del asistente se cuentan por mes (`ai_usage`).
- **Cobro**: suscripción de Mercado Pago sin plan asociado (el monto depende de lo que elige cada uno). Subir o bajar de plan aplica en el momento y el nuevo monto se cobra desde el próximo cobro, sin prorrateo.
- **Vencimientos**: el servidor revisa cada hora (`billing_sweep`). Prueba vencida o cobro atrasado más de 7 días → la cuenta queda en solo lectura (no se borra nada). Al pagar se reactiva sola. Si la desactivó un administrador, no se reactiva sola.

### Configurar Mercado Pago
1. En <https://www.mercadopago.com.ar/developers/panel/app> creá una aplicación (producto: Suscripciones).
2. En Render cargá `MP_ACCESS_TOKEN` (credenciales de producción; para probar, las de prueba).
3. En la aplicación → **Webhooks**: URL `https://<tu-backend>.onrender.com/api/billing/webhook`, eventos **Planes y suscripciones** (`subscription_preapproval` y `subscription_authorized_payment`). Copiá la clave secreta a `MP_WEBHOOK_SECRET` en Render.
4. Listo: el botón *Suscribirme con Mercado Pago* lleva al checkout y, al volver, la cuenta queda activa.

> El email que pone el cliente tiene que ser el de su cuenta de Mercado Pago: Mercado Pago rechaza el pago si no coincide.

## Vendedor IA de la landing (migration_013)

En la página principal hay un chat ("¿Dudas? Preguntame") que atiende a quien llega desde un anuncio o las redes: entiende el rubro y el problema, explica cómo lo resuelve StockFácil, recomienda un plan con los precios de `plan_prices` y lleva a crear la cuenta de prueba. No escribe a nadie por su cuenta: sólo responde a quien le habla.

- Cuando la persona deja nombre, rubro, WhatsApp o email, se guarda en la tabla `leads` y aparece en **Administración → Interesados del chat de la página**, con la conversación y un estado (nuevo, contactado, en prueba, cliente, descartado).
- Si pide hablar con una persona, queda marcado con 🙋.
- Opcional: cargá `SALES_NOTIFY_CHAT_ID` en Render (el id de tu chat de Telegram con el bot) para recibir un aviso por cada interesado nuevo.
- Los anuncios pueden llevar a `https://<tu-landing>/?chat=1&utm_source=meta&utm_campaign=ropa`: el chat se abre solo y guarda de qué anuncio vino.
- Endpoint: `POST /api/ventas/chat` (sin sesión, 40 mensajes por hora por IP). Las consultas de quien no es cliente se borran a los 12 meses.

## Ideas para seguir
- Clientes y ventas a cuenta corriente / fiado.
- Exportar a Excel / PDF.
- Fotos de productos con Supabase Storage.
- Audios por Telegram (transcripción en el servidor).
- Publicar automáticamente en Mercado Libre / Tiendanube usando el catálogo.

## Conector para ChatGPT (MCP)

La función `supabase/functions/mcp-stock` expone el stock del negocio a ChatGPT (y a cualquier cliente MCP):
buscar productos, consultar stock, stock bajo, historial, resumen y registrar compras, ventas y ajustes.
Cada usuario inicia sesión con su cuenta de StockFácil por OAuth; las reglas de acceso y los triggers de
`movements` aplican igual que en la web y en Telegram. Los movimientos quedan con `source = 'asistente'`
y `created_by = 'ChatGPT · <email>'`.

- URL: `https://<ref>.supabase.co/functions/v1/mcp-stock` (publicada con `verify_jwt = false`: la función valida el token).
- Requiere en Supabase: **Authentication → OAuth Server** activado, registro dinámico de clientes y ruta de autorización `/oauth/consent`.
- La pantalla de consentimiento está en `frontend/src/pages/OAuthConsent.jsx`.
- Publicar: `supabase functions deploy mcp-stock --no-verify-jwt`

## Depósito: posiciones, picking y recepción (migration_007)

Corré **`supabase/migration_007_posiciones_picking_recepcion.sql`** (no depende de la 006). Es un WMS simple: todo funciona sin configurar nada y las reglas son opcionales.

- **Posiciones** (menú *Posiciones*, con el módulo de ubicaciones): código, nombre, zona, tipo (picking, reserva, recepción, despacho), estado de la mercadería (disponible, cuarentena, dañado, devolución) y orden de recorrido opcional. *Generar varias* crea una serie (ej. `A-01-01` a `A-05-04`) y *Rótulos* imprime etiquetas con código de barras Code 128 (el código de la posición). La pestaña *Escanear* muestra qué hay en una posición, guarda mercadería ahí o la mueve a otra.
- **Picking** (menú *Picking*, con el módulo de pedidos): arma el recorrido del pedido parada por parada. Se escanea la posición y después el producto (o se toca *Tomé*); al despachar, la venta sale exactamente de donde se tomó. Por defecto: FEFO si el producto vence, si no FIFO; sólo mercadería disponible y sin vencer.
- **Reglas de picking** (por producto, categoría o general): FEFO / FIFO / LIFO, zonas a buscar primero, tipo de posición, estado permitido y días mínimos al vencimiento.
- **Recepción**: proveedor, remito, productos (escaneando el código), lote o serie (varias series separadas por coma), vencimiento y cantidad. La ubicación es *Automática* (reglas de ubicación: donde ya está el producto, primera posición vacía de una zona, o una posición fija) o se elige / escanea a mano. Al registrar muestra dónde guardar cada cosa.
- **Escáner**: lector USB/Bluetooth (funciona como teclado + Enter) o la cámara del celular (📷).

## Roles por trabajo y picking con responsable (migration_008)

Corré **`supabase/migration_008_roles_deposito.sql`** después de la 007, **antes** de publicar el panel nuevo.

| Rol | Abre en | Hace | No ve |
| --- | --- | --- | --- |
| Dueño | Inicio | Todo | — |
| Encargado | Tablero del depósito | Recepción, picking, conteos, ajustes, posiciones y reglas | Costos, caja, plan, usuarios |
| Vendedor | Vender | Vende, toma pedidos, consulta productos | Costos, picking, posiciones, conteos |
| Operario | Mis tareas | Sólo las tareas que el dueño le tilda: recibir, preparar pedidos, contar, mover | Todo lo demás |
| Admin de la plataforma | Administración | Panel de negocios, precios, tickets | — |

- Encargado y Operario se pueden sumar con **cualquier módulo de depósito prendido** (ubicaciones, recepciones, pedidos, lotes, series o conteos), no sólo con el plan Industrial.
- El menú se agrupa en *Vender*, *Stock*, *Depósito* y *Negocio*; los grupos vacíos no aparecen.
- **Picking con responsable**: el pedido queda a nombre de quien lo empieza (o lo toma con *Tomar siguiente pedido*). Otro operario no lo puede tocar; el dueño o el encargado sí, y pueden soltarlo o pasárselo a otro (`take_order`, `release_order`, `take_next_order`). `my_tasks` alimenta *Mis tareas* y el *Tablero*.
- La tarea *recibir* se controla en la base (sin ella no se registran compras ni recepciones). *Preparar*, *contar* y *mover* ordenan las pantallas del operario; en la base siguen bajo el permiso general de depósito.

## Salida a la venta: landing, legales, botón de baja e importación (migration_009)

- **Landing pública** en `/` (sin sesión): qué hace, precios de los tres planes, "Probá 14 días gratis" y botón de WhatsApp. Los precios están en `frontend/src/lib/legal.js`; si los cambiás en Administración → Precios, actualizalos también ahí.
- **Términos y condiciones** (`/terminos`) y **Política de privacidad** (`/privacidad`, Ley 25.326). Son textos base: completá los datos del titular con las variables `VITE_LEGAL_*` y hacelos revisar por un abogado.
- **Botón de baja y de arrepentimiento** (`/baja`, Disposición 954/2025): visible en el pie de todas las páginas públicas, en el login y en el menú del panel; funciona sin iniciar sesión y da el código de trámite en el acto. Si el dueño inició sesión, la suscripción se cancela en Mercado Pago en el momento. Los pedidos aparecen arriba en **Administración** para confirmarlos por email (y devolver lo cobrado en los de arrepentimiento). Corré **`supabase/migration_009_bajas.sql`** (sólo necesita la 004).
- **Importar productos desde Excel o CSV** (Productos → Importar Excel): reconoce los títulos habituales (Nombre, Código, Código de barras, Categoría, Marca, Costo, Precio, Stock, Stock mínimo, Unidad, Descripción), números como `1.500,50`, y trae plantilla descargable. Si el nombre ya existe actualiza precios y datos sin tocar el stock; los nuevos entran con su stock inicial como compra. **Exportar** baja todos los productos en CSV.

## Auditoría detallada (migration_010)

- **Consultas → Auditoría** ahora dice cada cosa en lenguaje claro y con nombres reales: "Movió 125 u de Aceite (AC-1) · GENERAL → 001-001-100", "Entraron 200 u … por Recepción #1", "Recepción #1: Total $ 0 → $ 50.000". Muestra el nombre y el rol de quién lo hizo, cada fila se abre para ver todos los campos (antes → después en los cambios), y se filtra por módulo, acción, persona, fechas y texto. Se puede exportar a CSV.
- Lo que hace el **asistente IA** queda como "🤖 Asistente IA, a pedido de Fulano (Dueño) por Telegram/desde el panel", y lo del bot de Telegram a nombre de la persona vinculada. El servidor manda quién pidió cada cambio y la base sólo lo acepta si viene con la clave secreta del servidor.
- Corré **`supabase/migration_010_auditoria_detallada.sql`** (sólo necesita la 003). Sin la 010 la pantalla igual funciona, pero lo hecho por el servidor se ve como "Sistema o asistente". Los registros viejos no se pueden reasignar.
