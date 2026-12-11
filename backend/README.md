# LesGo E-Commerce — Backend

API Node/Express (ESM) para el e-commerce de LesGo. Usa PostgreSQL (Neon) para
datos de e-Commerce, incluidos carrito, pedidos y precios; Inventario se consulta
por API.

```
backend/
├── app.js                 # armado de Express, locales y middlewares
├── index.js               # arranque (puerto 5000 por defecto)
├── config/db.js           # pool de pg desde DB_HOST/DB_PORT/...
├── routes/                # routers por dominio
├── services/              # inventario, pedidos, CRM, pagos
├── repositories/          # acceso a datos (mock | postgres)
├── adapters/              # mapeadores y clientes HTTP
└── test/                  # node:test
```

## Arranque

```bash
npm install
npm run dev      # node --watch index.js
npm test         # node --test
npm run check    # node --check index.js
```

Las variables de entorno se leen de `backend/.env` (cargado por
`import 'dotenv/config'` en `index.js`). Ese archivo **no** se versiona: el
`.gitignore` ignora `.env` y `.env.*`, salvo `.env.example`.

---

## Inicio de sesión de empleados con RRHH

El endpoint `POST /api/auth/login` reenvía las credenciales al `POST /auth/login`
de RRHH y luego valida el acceso a Ventas con
`GET /auth/modules/ventas/access`, usando el JWT emitido por RRHH. Solo si ambas
comprobaciones tienen éxito se habilita el panel de métricas. No hay fallback a
las cuentas mock de empleados; solo se mantiene el login demo de clientes en
entornos no productivos. El endpoint real de clientes es independiente.

Configura `RRHH_API_URL` con el origen de RRHH (por ejemplo,
`http://localhost:3002` desde el host o `http://host.docker.internal:3002`
desde el contenedor e-Commerce). `RRHH_AUTH_URL` permite sobreescribir ese
origen solo para autenticación; ambos endpoints deben pertenecer a la misma
instancia de RRHH. `RRHH_TIMEOUT_MS` y `RRHH_AUTH_TIMEOUT_MS` controlan sus
tiempos máximos de espera.

### Métricas del panel de Ventas

`GET /api/ventas/metricas` exige `Authorization: Bearer <JWT de RRHH>`. El
backend vuelve a validar con RRHH que la sesión esté vigente y tenga acceso a
Ventas antes de entregar resultados.

- `salesToday`: suma pedidos pagados, enviados o entregados cuya fecha de pedido
  corresponde al día actual en `America/Santiago`.
- `closedOrders`: total de pedidos pagados, enviados o entregados.
- `clientsAttended`: clientes únicos con interacciones CRM asociadas al empleado
  autenticado, consultados desde `GET /api/interacciones?idEmpleado=<id>`.

CRM no expone una relación formal de clientes asignados a un empleado; por eso
el panel presenta clientes atendidos, no clientes asignados. El adaptador usa
`CRM_API_URL` y `CRM_TIMEOUT_MS`.

Si una fuente no responde, sus métricas se devuelven como `null` junto con el
error específico en `errors.ecommerce` o `errors.crm`; las métricas de la otra
fuente siguen disponibles.

---

## Configuración de Stripe

El cobro usa **Stripe Checkout alojado**: el backend crea una sesión, el
navegador se redirige a Stripe y Stripe confirma el pago llamando al webhook.
El backend nunca recibe datos de tarjeta y el frontend no necesita ninguna clave
de Stripe.

### 1. Requisitos

- Cuenta de Stripe en **modo test** que acepte **CLP**.
- [Stripe CLI](https://docs.stripe.com/stripe-cli) instalado, para el webhook
  local (`stripe login`).
- El SDK ya está en `package.json` (`stripe@23.x`); no hay que instalar nada
  extra.

### 2. Variables de entorno

Agregar a `backend/.env`:

```dotenv
# Pagos
PAYMENT_MODE=stripe
PAYMENT_REPOSITORY=postgres
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CURRENCY=clp
APP_BASE_URL=http://localhost:5173

# Persistencia (necesaria para que el pago tenga pedido padre)
DB_ACCESS_ENABLED=true
ORDER_REPOSITORY=postgres
INVENTORY_MODE=catalog-http
```

| Variable | Obligatoria | Default | Para qué |
|---|---|---|---|
| `PAYMENT_MODE` | no | `disabled` | `disabled` \| `stripe` \| `fake`. Con `disabled` el backend arranca sin credenciales y responde `503 PAYMENTS_DISABLED` al cobrar. `fake` es para tests: sesiones y firmas simuladas, sin red. |
| `PAYMENT_REPOSITORY` | no | `mock` | Dónde se registran los intentos de pago (`ecommerce_ventas.ecom_pago`). Requiere `DB_ACCESS_ENABLED=true`. |
| `STRIPE_SECRET_KEY` | sí con `PAYMENT_MODE=stripe` | — | Clave secreta del backend (`sk_test_...`). **Nunca** va al frontend ni al repo. |
| `STRIPE_WEBHOOK_SECRET` | sí para el webhook | — | Secreto de firma (`whsec_...`). Distinto de la API key. Sin él el webhook responde `503 WEBHOOK_NOT_CONFIGURED`. |
| `STRIPE_CURRENCY` | no | `clp` | Moneda de la sesión. **CLP es de cero decimales**: el `amount` es un entero de pesos, nunca se multiplica por 100. |
| `APP_BASE_URL` | no | `http://localhost:5173` | Origen del frontend para `success_url` y `cancel_url`. En despliegue debe ser HTTPS. |

Las claves se obtienen en **Dashboard → Developers → API keys**. La
`pk_test_...` (publishable) **no** se usa con Checkout alojado.

### 3. Webhook en local

Con el backend corriendo en `:5000`, en otra terminal:

```bash
stripe listen \
  --forward-to localhost:5000/api/webhooks/stripe \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired
```

Las versiones recientes del CLI ya no asumen "todos los eventos": hay que
declararlos con `--events` o usar `--all-snapshot` (equivalente al
comportamiento antiguo). `--all-thin` no sirve para estos eventos.

El comando imprime:

```
Your webhook signing secret is whsec_...
```

Cópialo a `STRIPE_WEBHOOK_SECRET` y **reinicia el backend**. Si el CLI se
reinicia y el secreto cambia, vuelve a copiarlo. Para verlo sin dejar el
listener abierto: `stripe listen --print-secret`.

Para disparar un evento de prueba sin hacer el checkout a mano:

```bash
stripe trigger checkout.session.completed
```

### 4. Tarjetas de prueba

| Número | Resultado |
|---|---|
| `4242 4242 4242 4242` | Pago aprobado |
| `4000 0000 0000 9995` | Rechazo por fondos insuficientes |
| `4000 0025 0000 3155` | Requiere autenticación 3D Secure |

Cualquier fecha futura y CVC de 3 dígitos.

### 5. Comprobaciones rápidas

```bash
curl -s localhost:5000/api/health
# { ..., "payments": "stripe", "paymentPersistence": "postgres" }
```

En la base, tras un pago aprobado:

```sql
SELECT estado, monto, pagado_en
FROM ecommerce_ventas.ecom_pago
ORDER BY id_pago DESC
LIMIT 5;

SELECT id_pedido, estado, monto_total
FROM ecommerce_ventas.ecom_pedido
ORDER BY id_pedido DESC
LIMIT 5;
```

### 6. Problemas frecuentes

| Síntoma | Causa habitual |
|---|---|
| `400 INVALID_SIGNATURE` en todos los webhooks | `STRIPE_WEBHOOK_SECRET` viejo o de otro listener; el body se parseó con `express.json()` antes del webhook. |
| `503 WEBHOOK_NOT_CONFIGURED` | Falta `STRIPE_WEBHOOK_SECRET` en el entorno. |
| `503 PAYMENTS_DISABLED` | `PAYMENT_MODE` no es `stripe`. |
| Cobro 100× mayor | Se multiplicó CLP por 100; es moneda de cero decimales. |
| El pedido queda `Pendiente` tras pagar | El webhook no llegó: revisa que `stripe listen` esté corriendo y apuntando al puerto correcto. |

### 7. Secretos en un equipo

- `backend/.env` es local y no se versiona. Cada integrante mantiene el suyo.
- El `whsec_...` de `stripe listen` es **propio de tu sesión de CLI**: no se
  comparte y puede cambiar entre arranques.
- El `whsec_...` de un endpoint del **Dashboard** (staging/producción) sí es
  compartido, pero se distribuye por gestor de contraseñas o secret store, no
  por git, chat ni capturas.
- Si una clave se filtra, se **rota** (Dashboard → endpoint → *Roll secret*, o
  API keys → roll) y se actualiza el entorno.
- El modo `fake` permite que los tests corran sin claves reales ni red.

## Cancelación del pago y liberación de stock

Cuando el cliente retrocede desde Stripe Checkout, la `cancel_url` vuelve a
`?view=checkout&pago=cancelado&session_id=…`. El frontend muestra
"Pago cancelado. Tu carrito se conserva." y llama a
`POST /api/pagos/stripe/session/:sessionId/cancel`. El endpoint:

1. Expira la Checkout Session en Stripe (barrera contra un cobro posterior).
2. Marca el pago como `cancelada` (`ecommerce_ventas.ecom_pago`).
3. Libera la reserva en Inventario (`POST /api/v1/movimientos/liberacion`).
4. Pasa el pedido a `Cancelado` (`ecommerce_ventas.ecom_pedido`).

Es idempotente: repetir la llamada responde `200` sin liberar dos veces. Si el
pago ya estaba `pagada` responde `200` con `pagado: true` y no libera; si está
en `revision` o la reserva ya se despachó (`COMPLETADO`) responde `409`.

El webhook `checkout.session.expired` es la red de seguridad para pestañas
cerradas o el botón atrás: marca el pago `expirada`, libera y cancela el pedido,
**salvo** que el pago ya esté `cancelada` (la reserva ya se liberó).

### Reserva de stock en Inventario

<<<<<<< HEAD
Los movimientos usan la configuración existente del catálogo, sin variables
`INVENTORY_MOVEMENT_*`:

- `INVENTORY_MODE=mock` mantiene reservas simuladas en memoria.
- `INVENTORY_MODE=http` o `catalog-http` activa automáticamente la integración
  HTTP con `INVENTORY_API_URL` e `INVENTORY_API_TOKEN`.
- Las rutas están fijadas al contrato de Inventario:
  `POST /api/v1/movimientos/reserva`,
  `POST /api/v1/movimientos/liberacion` y `GET /api/v1/reservas`.
- Si se configura un modo HTTP sin URL o sin token, el backend falla al iniciar
  en vez de aceptar pedidos sin reserva.
- `INVENTORY_TIMEOUT_MS` controla el timeout de cada llamada.
=======
| Variable | Obligatoria | Default | Para qué |
|---|---|---|---|
| `INVENTORY_MOVEMENT_MODE` | no | `disabled` | `disabled` \| `mock` \| `http`. En producción debe ser `http`. |
| `INVENTORY_MOVEMENT_API_URL` | sí con `http` | — | Origen del backend de Inventario, sin `/api/v1` (ej. `http://host.docker.internal:3000`). |
| `INVENTORY_API_TOKEN` | sí con `http` | — | Token que Inventario exige al E-Commerce. |
| `INVENTORY_EGRESS_PATH` | no | `/api/v1/movimientos/reserva` | Ruta de reserva tras confirmar el pago con tarjeta o aceptar la transferencia. |
| `INVENTORY_RELEASE_PATH` | no | `/api/v1/movimientos/liberacion` | Ruta de liberación (expiración/cancelación). |
| `INVENTORY_RESERVATION_PATH` | no | `/api/v1/reservas` | Consulta del estado de la reserva por `id_pedido`. |
| `INVENTORY_TIMEOUT_MS` | no | `5000` | Timeout de cada llamada. |
>>>>>>> main

## Catálogo desde la API de Inventario (`catalog-http`)

`INVENTORY_MODE=catalog-http` arma `GET /api/productos` con:

1. `GET {INVENTORY_API_URL}{INVENTORY_CATALOG_PATH}` → productos activos con
   `cantidad_disponible` (incluye los que están en 0).
2. `SELECT id_producto, precio_venta FROM ecommerce_ventas.ecom_catalogo`
   (solo `activo` y `precio_venta > 0`, gana el `id_catalogo` más alto).
3. Merge en memoria: Inventario aporta id, nombre, SKU, tema, piezas, imagen y
   stock; e-commerce aporta el precio. Los productos sin precio activo no se
   muestran.

Si Inventario o la BD fallan, la respuesta es `503 INVENTORY_UNAVAILABLE` y el
frontend limpia el catálogo; no hay fixtures de respaldo. Todo el trabajo tiene
un tope de `INVENTORY_CATALOG_BUDGET_MS` (10 s por defecto); el frontend aborta
la consulta a los 12 s.

| Variable | Ejemplo | Para qué |
|---|---|---|
| `INVENTORY_API_URL` | `http://host.docker.internal:3000` | Origen del backend de Inventario. Desde Docker usa el puerto 3000 publicado; sin `/api/v1`. |
| `INVENTORY_CATALOG_PATH` | `/api/v1/productos/catalogo` | Listado público con stock. |
| `INVENTORY_DETAIL_PATH` | `/api/v1/productos/{id}` | Detalle; debe contener `{id}`. |
| `INVENTORY_CATALOG_BUDGET_MS` | `10000` | Tope total del catálogo (Inventario + precios). |
| `DB_ACCESS_ENABLED` | `true` | Obligatorio: el precio se lee de `ecom_catalogo`. |

`inventory.get()` en este modo acepta **solo id numérico de 32 bits** (`404`
para un SKU o un id fuera de rango), porque el detalle de Inventario usa
`ParseIntPipe`. El catálogo y el carrito siempre usan el id numérico. Un
producto inactivo también responde `404`.

Si Inventario no está disponible, agregar o actualizar un ítem del carrito
responde `503` (no `404`); el pedido no se crea porque el checkout vuelve a
validar el stock.

Si el backend e-Commerce corre directamente en el host, usa
`INVENTORY_API_URL=http://localhost:3000`. Si corre en Docker y el backend de
Inventario publica el puerto 3000 del host, usa
`INVENTORY_API_URL=http://host.docker.internal:3000`.

`INVENTORY_FIELD_MAP` no se usa en este modo: el contrato de
`/productos/catalogo` es fijo.

El catálogo y el detalle de Inventario se consultan exclusivamente por API; no
hay modo de acceso directo a sus tablas. El precio se obtiene de
`ecommerce_ventas.ecom_catalogo`.
Rollback: `INVENTORY_MODE=postgres` vuelve a leer las tablas de Inventario
directamente, sin depender de su API.

## Tracking real de Logística

`GET /api/pedidos/cliente/:id` y `GET /api/pedidos/cliente/:idCliente/:idPedido`
agregan `courier`, `numero_seguimiento` y el bloque `logistica` consumiendo la API
REST del módulo de Logística del ERP. Por defecto el modo es `disabled`: el portal
muestra el estado vacío honesto ("sin seguimiento"), sin datos inventados.

| Variable | Default | Para qué |
|---|---|---|
| `LOGISTICA_MODE` | `disabled` | `disabled` \| `http`. `mock` se fuerza solo si `ORDER_REPOSITORY=mock` (fixtures locales de demo/tests). |
| `LOGISTICA_API_URL` | — | Origen del módulo, ej. `http://localhost:3001`. Obligatoria con `LOGISTICA_MODE=http`. |
| `LOGISTICA_TRACKING_PATH` | `/api/logistica/ventas/tracking` | Ruta del endpoint de consulta (alias `/api/ventas-integration/tracking`). |
| `LOGISTICA_TIMEOUT_MS` | `2000` | Timeout por consulta individual. |
| `LOGISTICA_CACHE_TTL_MS` | `60000` | Caché en memoria por pedido; es solo lectura, nada se persiste. |
| `LOGISTICA_MAX_CONCURRENCY` | `4` | Llamadas paralelas al consultar la lista de pedidos. |
| `LOGISTICA_BUDGET_MS` | `1500` | Presupuesto total de la lista; lo que no alcanza queda `null`. |
| `LOGISTICA_API_TOKEN` | — | `Bearer` si Logística protege el endpoint con token de servicio. |

Reglas de integración:

- **Solo lectura**: solo `GET`; nunca se escribe nada, ni en `logistica.*` ni en
  `ecommerce_ventas`. El estado del pedido no se sincroniza con el envío.
- **Degradación honesta**: si Logística no responde, responde `404` o no tiene
  guía, el detalle responde **200** con `logistica: null` (nunca un 5xx).
- **Sin N+1 descontrolado**: la lista consulta tracking solo para pedidos
  `pagada`/`enviada`/`entregada`, con tope de 20 pedidos por request.
- **Privacidad**: al navegador solo llegan 7 campos (`courier`,
  `numero_seguimiento`, `estado_envio`, `fecha_despacho`,
  `fecha_entrega_estimada`, `fecha_entrega`, `eventos`). Se descartan
  `historial_eventos`, `responsable`/`usuario_responsable`, `estado_actual`,
  `precio_envio`, `direccion_destino` y `guia_despacho_id`.

`/api/health` informa `"logistica": "disabled"` (o `"http"` / `"mock"`).

Rollback: `LOGISTICA_MODE=disabled` y reiniciar el backend; la vuelve a mostrar
el estado vacío sin tocar código.

## Pedidos pagados para Logística (integración pull)

Logística **consulta** a Ventas para armar sus OT de picking y despacho. Ventas
expone dos endpoints de solo lectura bajo un prefijo propio, con **token de
servicio** (no es la API de clientes: `/api/pedidos` exige sesión de cliente y
filtra por el `id_cliente` de la sesión).

| Método | Ruta | Qué devuelve |
|---|---|---|
| `GET` | `/api/integracion/logistica/pedidos` | Listado de pedidos pagados (con productos) |
| `GET` | `/api/integracion/logistica/pedidos/:id_pedido` | Detalle de un pedido, pagado o no |

### Autenticación

```http
Authorization: Bearer <LOGISTICA_INTEGRATION_API_KEY>
# o bien
X-Api-Key: <LOGISTICA_INTEGRATION_API_KEY>
```

| Situación | Código |
|---|---|
| Clave no configurada en el entorno | `503 INTEGRATION_NOT_CONFIGURED` |
| Token ausente o distinto | `401 UNAUTHENTICATED` |
| Parámetros inválidos | `400 INVALID_QUERY` / `400 INVALID_ORDER_ID` |
| Pedido inexistente | `404 ORDER_NOT_FOUND` |
| BD no disponible | `503 ORDERS_UNAVAILABLE` |

La comparación es constante en tiempo (`timingSafeEqual` sobre SHA-256).

### Parámetros del listado

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `estado` | string | `pagada` | Solo se admite `pagada` en esta versión. |
| `desde` | ISO-8601 | — | `pagado_en >= desde` (polling incremental). |
| `hasta` | ISO-8601 | — | `pagado_en < hasta`. |
| `limit` | entero | `50` | Entre `1` y `200`. |
| `offset` | entero | `0` | Paginación por desplazamiento. |
| `productos` | `true`\|`false` | `true` | `false` entrega un listado sin el bloque `productos` (usa el detalle). |

### Ejemplo de polling incremental

```bash
# 1) Primer barrido: todos los pagados hasta ahora
curl -H "Authorization: Bearer $CLAVE" \
  "http://localhost:5000/api/integracion/logistica/pedidos?desde=2026-01-01T00:00:00Z&limit=200"

# 2) Barredoras siguientes: desde la última pagado_en vista (mayor estricto al usar hasta)
curl -H "Authorization: Bearer $CLAVE" \
  "http://localhost:5000/api/integracion/logistica/pedidos?desde=2026-12-10T15:30:00.000Z&limit=200"
```

Idempotencia: la fuente es `log_ot_picking.id_pedido` del lado de Logística; un
pedido repetido en dos barridos no debe crear otra OT.

### Forma de un pedido

```json
{
  "id_pedido": 10294,
  "estado": "pagada",
  "fecha_pedido": "2026-12-09",
  "pagado_en": "2026-12-09T15:30:00.000Z",
  "monto_total": 120000,
  "metodo_pago": "tarjeta",
  "observaciones": "",
  "cliente": { "id_cliente": 15, "nombre": "Martín Almeyda", "rut": "17.291.844-3", "telefono": "+56912345678" },
  "direccion_entrega": {
    "calle": "Av. Cuatro Esquinas 1420, Depto 402",
    "numero": null, "depto": null, "referencia": null,
    "comuna": "La Serena", "region": "Coquimbo"
  },
  "envio_seleccionado": { "transportista_id": null, "servicio_id": null },
  "productos": [
    { "id_producto": 112, "sku": "10294-1", "nombre": "Titanic", "cantidad": 1, "precio_unitario": 120000 }
  ]
}
```

Notas de contrato (decisiones tomadas el 2026-12-10):

- **Filtro de estado**: `lower(estado) = 'pagada'`. El flujo de pago escribe
  `Pagada`, pero existen filas semilla en minúscula (`pagada`); comparar en
  minúsculas no pierde ninguna. `enviada`/`entregada` quedan fuera: ya salieron
  y Logística ya tiene su OT.
- **`fecha_pedido`** es `DATE` en la BD, por eso va como `YYYY-MM-DD`. Para
  ordenar y hacer polling usar **`pagado_en`** (puede ser `null` si el pedido no
  tiene pago confirmado, p. ej. transferencia conciliada a mano).
- **`direccion_entrega`** viene en texto libre: `calle` es el texto completo y
  `numero/depto/referencia` van en `null` hasta existir desglose en el checkout.
- **`region`** no está almacenada: se deriva de la comuna con
  `data/comunas-chile.json`; si la comuna no se reconoce, `null`.
- **`envio_seleccionado`** va en `null`: Logística asigna
  `transportista_id`/`servicio_id` al crear la OT.
- **Detalle sin filtro de estado**: un pedido `pendiente` responde `200` con su
  `estado` y `pagado_en: null`, para conciliación; Logística filtra.
- **Solo lectura**: nada de esto escribe en `ecommerce_ventas` ni en
  `logistica.*`.

### Variables

| Variable | Default | Para qué |
|---|---|---|
| `LOGISTICA_INTEGRATION_API_KEY` | — | Clave de servicio. Vacío = `503` (cerrado). |
| `LOGISTICA_ORDERS_MODE` | `postgres` | `postgres` (Neon) \| `mock` (fixtures en memoria). |

`/api/health` informa `"logisticaOrders": "postgres"` (o `"mock"`).

Rollback: vaciar `LOGISTICA_INTEGRATION_API_KEY` (el prefijo queda cerrado con
503) o sacar el montaje del router en `app.js`.

## Cobros a Finanzas (integración de eventos)

Ventas notifica a Finanzas cuando un pago se confirma, y expone un `GET` para que
Finanzas **valide la venta antes de registrar el cobro**. El diseño completo está
en `docs/plans/2026-12-10-finanzas-evento-cobro-y-validacion.md`.

### Flujo

1. Stripe llama a `POST /api/webhooks/stripe`.
2. `markPaid` transiciona el pago a `pagada` una única vez (`transitioned: true`).
3. En esa misma transición se publica el evento `cobro.confirmado` a Finanzas,
   en **paralelo** al CRM: no bloquea el `200` a Stripe. Si Finanzas falla, el
   pago sigue confirmado y se registra el error en el log.

> **Cobertura de métodos de pago.** El evento se emite tanto para **tarjeta**
> (Stripe, automático) como para **transferencia** (mediante la confirmación
> manual descrita más abajo). Los pedidos por transferencia nacen `Pendiente`;
> hasta que se confirman no se notifican a Finanzas ni a Logística.

### Destino del evento

```http
POST {FINANZAS_API_URL}/api/finanzas/integracion/eventos
X-Api-Key: <FINANZAS_API_KEY>
Content-Type: application/json
```

Se usa el receptor común de eventos (`/integracion/eventos`), que autentica
**servicio a servicio** con API Key. El endpoint alternativo
`/api/finanzas/integracion/ecommerce/cobros` existe, pero hoy exige JWT de un
usuario `ADMIN` (sin bypass de API Key), así que un servicio recibiría `401`.
Apunta a él con `FINANZAS_COBRO_PATH` si Finanzas lo habilita para servicios.

Sobre enviado (formato `ecommerce/cobro.confirmado/1`):

```json
{
  "id_evento": "uuid",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-12-09T15:30:00.000Z",
  "fuente": "ecommerce",
  "datos": {
    "id_venta": 10294,
    "id_pedido": 10294,
    "id_cliente": 15,
    "id_pago": "501",
    "monto_total": 120000,
    "metodo_pago": "tarjeta",   // 'tarjeta' (Stripe) o 'transferencia' (confirmación manual)
    "estado_pago": "pagada",
    "fecha_confirmacion": "2026-12-09T15:30:00.000Z",
    "referencia_transaccion": "pi_3N..."
  }
}
```

`id_venta = id_pedido` (relación 1:1 en esta versión). `monto_total` sale del pago
confirmado (`ecom_pago.monto`) ya conciliado por `markPaid`.

### Validación de la venta (`GET`)

Finanzas llama a Ventas antes de registrar el cobro:

| Método | Ruta | Qué devuelve |
|---|---|---|
| `GET` | `/api/integracion/ventas/:id_venta` | `{ id, habilitada, id_pedido, id_cliente, monto_total }` (todo string salvo `habilitada`) |

```http
Authorization: Bearer <FINANZAS_INTEGRATION_API_KEY>
# o bien
X-Api-Key: <FINANZAS_INTEGRATION_API_KEY>
```

`habilitada` es `true` sólo si el pedido está `pagada`. Errores:

| Situación | Código |
|---|---|
| Clave no configurada en el entorno | `503 INTEGRATION_NOT_CONFIGURED` |
| Token ausente o distinto | `401 UNAUTHENTICATED` |
| `id_venta` no numérico o `0` | `400 INVALID_SALE_ID` |
| Venta inexistente | `404 VENTA_INEXISTENTE` |
| BD no disponible | `503 SALES_UNAVAILABLE` |

> Finanzas debe enviar esta clave: su cliente HTTP (`PuenteHttp`) no adjunta
> credenciales por sí solo. Sin la clave, Ventas responde `401` y Finanzas lo
> degrada a `503 VENTA_NO_VERIFICABLE`.

### Confirmación de transferencias (`POST`)

Las transferencias bancarias no pasan por Stripe, así que Ventas no tiene forma
de enterarse del abono por sí solo. Este endpoint es el **único disparador** que
marca el pedido `Pagada`, registra `pagado_en` (que Logística lee para armar sus
OT), reserva el stock y publica `cobro.confirmado` con
`metodo_pago: 'transferencia'`. Si la reserva falla, la confirmación responde
`500`; repetir la llamada reintenta la reserva sin duplicarla.

```http
POST /api/integracion/ventas/:id_venta/confirmar-pago
Authorization: Bearer <FINANZAS_INTEGRATION_API_KEY>
# o bien
X-Api-Key: <FINANZAS_INTEGRATION_API_KEY>
Content-Type: application/json

{
  "fecha_confirmacion": "2026-12-09T15:30:00Z",   // opcional, ISO-8601; default now()
  "referencia_transaccion": "TRX-987654"            // opcional, ≤100; default transfer-<id>
}
```

Respuesta `200`:

```json
{
  "success": true,
  "id_venta": "10294",
  "id_pedido": "10294",
  "ya_confirmado": false,
  "pagado_en": "2026-12-09T15:30:00.000Z",
  "id_pago": "transfer-10294",
  "evento": { "status": 201, "ok": true }
}
```

Comportamiento:

- **Idempotente.** Repetir la llamada devuelve `ya_confirmado: true` y reemite el
  evento con el mismo `id_pago` (`transfer-<id>`); Finanzas deduplica por
  `id_pago`, así que no se registra el cobro dos veces.
- **No revierte el pago si Finanzas falla.** El pedido queda `Pagada`; el campo
  `evento` informa `"pending"` (fallo de red/HTTP) o `"skipped"` (cliente
  `disabled`). Reintentar la llamada reemite el evento.
- Crea/actualiza la fila `ecom_pago` con `stripe_session_id = 'transfer-<id>'` y
  `pagado_en`, en la misma transacción que la transición a `Pagada`.

Errores:

| Situación | Código |
|---|---|
| Clave no configurada en el entorno | `503 INTEGRATION_NOT_CONFIGURED` |
| Token ausente o distinto | `401 UNAUTHENTICATED` |
| `id_venta` no numérico o `0` | `400 INVALID_SALE_ID` |
| `fecha_confirmacion` no parseable | `400 INVALID_CONFIRMATION_DATE` |
| Venta inexistente | `404 VENTA_INEXISTENTE` |
| El pedido no es `transferencia` | `409 PAYMENT_METHOD_NOT_SUPPORTED` |
| El pedido no está `Pendiente` (cancelado, etc.) | `409 ORDER_NOT_PAYABLE` |
| BD no disponible | `503 SALES_UNAVAILABLE` |

### Variables

| Variable | Default | Para qué |
|---|---|---|
| `FINANZAS_API_URL` | — | Base de Finanzas (p. ej. `http://host.docker.internal:3005`). Vacío = cliente `disabled`. |
| `FINANZAS_API_KEY` | — | API Key para el evento. Vacío = cliente `disabled`. |
| `FINANZAS_COBRO_PATH` | `/api/finanzas/integracion/eventos` | Ruta del evento (permite cambiar a `/ecommerce/cobros`). |
| `FINANZAS_API_TIMEOUT_MS` | `5000` | Timeout de la llamada de salida. |
| `FINANZAS_INTEGRATION_ENABLED` | `true` | `false` apaga el envío sin borrar la config. |
| `FINANZAS_INTEGRATION_API_KEY` | — | Clave que protege el `GET` de validación y el `POST` de confirmación de transferencias. Vacío = `503` (cerrado). |

`/api/health` informa `"finanzas": "http"` (o `"disabled"`).

> **Entrega confiable:** hoy el envío es best-effort. Si Finanzas está caída, el
> cobro queda sin registrar y Stripe no reintenta (el pago ya está confirmado).
> La outbox ligera (`ecom_evento_saliente`) del plan (Task 5) **no está
> implementada**; queda como mejora para garantizar "ningún pago sin notificar".
