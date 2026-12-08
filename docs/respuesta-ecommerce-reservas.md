# Respuesta de Inventario: reservas de stock para e-Commerce

> Respuesta al documento *Stock reservation / decrement — handoff document*. Grupo 2 (Inventario), 07-12-2026.

## Resumen

- **Inventario ya tiene todo lo que pide el diseño objetivo:** reserva todo o nada, sin sobreventa cuando dos pedidos compiten por la última unidad, liberación e idempotencia por pedido. No hace falta ninguna migración ni tabla nueva.
- **Su `main` ya llama a nuestra reserva:** `inventoryMovementService.registerEgress` hace `POST /api/v1/movimientos/reserva` con el contrato correcto. Está apagado porque `INVENTORY_MOVEMENT_MODE=disabled`. Hasta hoy no ha llegado ninguna reserva de e-Commerce a Neon.
- **Hay que corregir 3 cosas del documento:**
  1. El stock que muestran resta dos veces las unidades reservadas.
  2. El stock de Inventario no se puede escribir desde su backend; solo por nuestra API.
  3. El egreso no ocurre al pagar.

  El detalle está en la sección 2.

## 1. Qué hay hoy

| | Inventario | e-Commerce (`main`) |
| --- | --- | --- |
| Reservar | `POST /api/v1/movimientos/reserva` | `registerEgress` la llama tras el pago, pero está apagado (`disabled`) |
| Liberar | `POST /api/v1/movimientos/liberacion` | No existe la llamada |
| Idempotencia | Por `id_pedido`, con un índice único en la BD | Los reintentos del webhook son seguros gracias a la nuestra |
| Concurrencia | `UPDATE ... WHERE cantidad_disponible >= n` dentro de una transacción | No necesitan bloquear nada de su lado |
| Egreso | Lo registra Logística al despachar (`POST /movimientos/despacho`) | No les corresponde |

## 2. Correcciones al documento

### 2.1 El stock que muestran está mal

`inventoryService.js` calcula `SUM(cantidad_disponible) - SUM(cantidad_reservada)`. En nuestro modelo, la reserva **mueve** unidades de disponible a reservado:

| Operación | `cantidad_disponible` | `cantidad_reservada` |
| --- | --- | --- |
| Reserva de n | − n | + n |
| Liberación de n | + n | − n |
| Egreso de n (despacho) | sin cambio | − n |

`cantidad_disponible` ya es lo que se puede vender. Al restarle las reservadas, esas unidades se descuentan dos veces.

En Neon ya hay reservas pendientes, así que hoy muestran menos stock del real.

**Corrección:**
- Usar solo `SUM(cantidad_disponible)`.
- O usar nuestro `GET /api/v1/productos/catalogo` o `GET /api/v1/productos/:id`, que ya devuelven `cantidad_disponible` calculado así.

### 2.2 No escribir en `inventario.inv_stock_bodega`

El diseño propone un `UPDATE inventario.inv_stock_bodega` desde su backend, y menciona un modo `postgres` para los movimientos. Eso rompe el acuerdo entre grupos: **los datos de otro módulo se leen de la BD, pero se escriben solo por su API**. Además:

- **No queda registro:** no se crea el movimiento en `inv_movimiento`, así que no hay trazabilidad, no se puede liberar ni despachar después y no alimenta los KPIs.
- **Afecta todas las bodegas:** el `UPDATE` propuesto filtra solo por `id_producto`, así que sumaría la cantidad reservada en todas las bodegas del producto, no en una.
- **No elige bodegas:** no aplica nuestra regla, que toma la bodega con más stock y reparte el pedido entre varias si una no alcanza.

**Corrección:** usar siempre `POST /movimientos/reserva` y `POST /movimientos/liberacion` (sección 4). No usar el modo `postgres` para los movimientos.

### 2.3 "Convertir la reserva en egreso al pagar" no aplica

El `EGRESO` lo registra **Logística** cuando despacha el pedido: recolecta lo reservado y nosotros lo descontamos. Después del pago, e-Commerce no tiene que hacer nada más con el inventario. El paso 3 del documento se elimina.

## 3. ¿Cuándo reservar? Recomendamos reservar antes del pago

El 09-11 acordamos reservar **después** de confirmar el pago. Su documento muestra bien el problema: si dos clientes pagan la última unidad, el segundo recibe `409` con el pago ya cobrado, y hoy ese error solo queda en un log (`syncInventoryEgress` es *best-effort*).

**Proponemos reservar al crear el pedido, antes de redirigir a Stripe.** Nuestra API sirve para esto sin cambios.

| Momento en e-Commerce | Llamada a Inventario |
| --- | --- |
| Se crea el pedido (antes de abrir el Checkout de Stripe) | `POST /movimientos/reserva`. Si responde `409`, el pedido no se crea y se avisa al cliente que no hay stock |
| Pago confirmado (`checkout.session.completed` con `paid` o `async_payment_succeeded`) | Ninguna. La reserva queda `PENDIENTE` hasta que Logística despacha |
| La sesión expira (`checkout.session.expired`) | `POST /movimientos/liberacion` |
| El pago falla de forma definitiva (`checkout.session.async_payment_failed`) | `POST /movimientos/liberacion` |
| El cliente o el admin cancela un pedido no despachado | `POST /movimientos/liberacion` |

**Cuidado con la liberación:**
- **Un pedido liberado no se puede volver a reservar.** Queda `ANULADO` y una nueva reserva con el mismo `id_pedido` responde `409` ("fue cancelado; cree un pedido nuevo"). Por eso solo se libera cuando el pedido termina sin pago.
- **No se libera ante un rechazo de tarjeta que el cliente puede reintentar** en la misma sesión, como `payment_intent.payment_failed`.
- **Si un cliente quiere pagar un pedido ya liberado,** se crea un pedido nuevo con otro id.
- **Conviene darle una expiración corta a la sesión de Stripe** (`expires_at`, mínimo 30 minutos), para no dejar stock retenido durante 24 horas.

**Si prefieren mantener la reserva después del pago,** el `409` no puede quedar solo en un log: tienen que reembolsar el pago o dejar el pedido en espera y avisar al cliente.

## 4. Contrato de la API

### Datos comunes

- **URL base:** `<URL del backend de Inventario>/api/v1`. En local es `http://localhost:3000/api/v1`.
- **Autenticación:** `Authorization: Bearer <INVENTORY_API_TOKEN>`. La clave de e-Commerce se entrega por un canal privado, nunca por el repo. Sin clave o con una clave incorrecta se responde `401`.
- **Formato de error** (igual en todos los endpoints):

```json
{
  "statusCode": 409,
  "error": "CONFLICT",
  "message": "Stock insuficiente para el producto 10",
  "path": "/api/v1/movimientos/reserva",
  "timestamp": "2026-12-08T01:07:20.163Z"
}
```

En los errores de validación (`400`), `message` es un arreglo con un texto por cada problema.

### `POST /movimientos/reserva`

Reserva todas las líneas de un pedido.

**Request:**

```json
{
  "id_pedido": 777001,
  "lineas": [
    { "id_producto": 10, "cantidad": 30 },
    { "id_producto": 11, "cantidad": 2 }
  ]
}
```

| Campo | Regla |
| --- | --- |
| `id_pedido` | Entero positivo. Es el `id_pedido` de `ecommerce_ventas.ecom_pedido` |
| `lineas` | Arreglo con al menos 1 línea, sin repetir `id_producto` (si un producto va 2 veces, se suman las cantidades en una sola línea) |
| `id_producto` | Entero positivo. Es el `id_producto` de `inventario.inv_producto` (no un UUID) |
| `cantidad` | Entero positivo |

**Comportamiento:**
- **Todo o nada:** si una línea no alcanza, no se reserva ninguna y se responde `409`.
- **Bodegas:** por cada producto se usa la bodega con más stock. Si no alcanza, se completa con la siguiente, y cada bodega queda como una línea en `detalles`.
- **Idempotencia:** si el pedido ya tiene una reserva vigente, se devuelve esa misma reserva, con el mismo `id_movimiento`, sin descontar de nuevo. Esto vale para reintentos y para webhooks repetidos.
  - **El body del reintento no se compara:** si cambian las líneas, se devuelve igual la reserva original.
  - **Dos reintentos simultáneos** también reciben la misma reserva.
- **Sin empleado:** la reserva no lleva empleado (`id_empleado: null`), porque la hace el sistema.

**Respuesta `201`**, tanto en una reserva nueva como en un reintento:

```json
{
  "id_movimiento": 154,
  "id_empleado": null,
  "id_pedido": 777001,
  "id_devolucion": null,
  "fecha_registro": "2026-12-08T01:07:19.869Z",
  "tipo_operacion": "RESERVA",
  "estado": "PENDIENTE",
  "detalles": [
    { "id_detalle": 544, "id_movimiento": 154, "id_producto": 10, "id_bodega": 5, "cantidad": 26 },
    { "id_detalle": 545, "id_movimiento": 154, "id_producto": 10, "id_bodega": 2, "cantidad": 4 },
    { "id_detalle": 546, "id_movimiento": 154, "id_producto": 11, "id_bodega": 4, "cantidad": 2 }
  ]
}
```

En este ejemplo, las 30 unidades del producto 10 se repartieron entre la bodega 5 (26) y la bodega 2 (4).

**Errores:**

| Código | Cuándo | `message` de ejemplo |
| --- | --- | --- |
| `400` | El body no cumple las reglas | `["id_pedido must be an integer number", "lineas no puede repetir un id_producto"]` |
| `401` | Falta la API key o es incorrecta | `Falta la API key (Authorization: Bearer)` |
| `404` | Un producto no existe o está inactivo | `El producto con ID 99999 no existe o está inactivo` |
| `409` | No hay stock suficiente de un producto. No se reserva nada | `Stock insuficiente para el producto 10` |
| `409` | El pedido ya fue liberado (cancelado) | `El pedido 777001 fue cancelado; cree un pedido nuevo` |

### `POST /movimientos/liberacion`

Devuelve a disponible todo lo reservado del pedido, en las mismas bodegas. La reserva queda `ANULADO` y se crea un movimiento `LIBERACION`.

**Request:**

```json
{ "id_pedido": 777001 }
```

**Respuesta `201`:**

```json
{
  "id_movimiento": 156,
  "id_empleado": null,
  "id_pedido": 777001,
  "id_devolucion": null,
  "fecha_registro": "2026-12-08T01:07:20.579Z",
  "tipo_operacion": "LIBERACION",
  "estado": "COMPLETADO",
  "detalles": [
    { "id_detalle": 547, "id_movimiento": 156, "id_producto": 10, "id_bodega": 5, "cantidad": 26 },
    { "id_detalle": 548, "id_movimiento": 156, "id_producto": 10, "id_bodega": 2, "cantidad": 4 },
    { "id_detalle": 549, "id_movimiento": 156, "id_producto": 11, "id_bodega": 4, "cantidad": 2 }
  ]
}
```

**Idempotencia:** si el pedido ya estaba liberado, se devuelve la misma liberación (`201`, mismo `id_movimiento`) y no se suma stock de nuevo.

**Errores:**

| Código | Cuándo | `message` de ejemplo |
| --- | --- | --- |
| `400` | `id_pedido` no es un entero positivo | `["id_pedido must be a positive number"]` |
| `401` | Falta la API key o es incorrecta | `Falta la API key (Authorization: Bearer)` |
| `404` | El pedido no tiene reserva | `El pedido 777099 no tiene una reserva` |
| `409` | El pedido ya se despachó (reserva `COMPLETADO`): no se puede liberar | `La reserva del pedido 777001 está COMPLETADO` |

### `GET /reservas?id_pedido=` (opcional)

Sirve para consultar el estado de la reserva de un pedido: `PENDIENTE`, `COMPLETADO` (despachado) o `ANULADO` (liberado). Usa la misma API key. Responde `404` si el pedido no tiene reserva.

```json
{
  "id_pedido": 777001,
  "id_movimiento": 154,
  "estado": "PENDIENTE",
  "fecha_registro": "2026-12-08T01:07:19.869Z",
  "lineas": [
    { "id_producto": 10, "sku": "60494-1", "nombre_set": "Dump Truck & Front End Loader", "id_bodega": 2, "nombre_bodega": "Bodega Coquimbo", "ubicacion_fisica": "Av. Costanera 2300, Coquimbo", "cantidad": 4 }
  ]
}
```

(El ejemplo muestra solo una de las tres líneas.)

### Stock para el catálogo

`GET /productos/catalogo` y `GET /productos/:id` son públicos, no piden clave, y devuelven `cantidad_disponible` (el total de todas las bodegas).

En la prueba, el producto 10 tenía 41 unidades, bajó a 11 después de reservar 30 y volvió a 41 al liberar.

## 5. Cambios sugeridos en su backend

1. **Variables de entorno:**
   ```
   INVENTORY_MOVEMENT_MODE=http
   INVENTORY_MOVEMENT_API_URL=<URL del backend de Inventario>
   INVENTORY_EGRESS_PATH=/api/v1/movimientos/reserva
   INVENTORY_API_TOKEN=<clave entregada por canal privado>
   ```
2. **Nombre:** renombrar `registerEgress` a algo como `reserve`, porque registra una reserva, no un egreso.
3. **Liberación:** agregar `release(idPedido)`, que haga `POST /api/v1/movimientos/liberacion`, y llamarla en los casos de la tabla de la sección 3.
4. **Reserva antes del pago (si aceptan la sección 3):** mover la llamada de reserva desde el webhook a `createOrder`. Si responde `409`, el pedido no se crea.
5. **Stock del catálogo:** corregir el cálculo según la sección 2.1.
6. **Reintentos:** reintentar ante errores de red o `5xx` es seguro, porque los dos endpoints son idempotentes. No reintentar ante `400`, `404` ni `409`.

## 6. Pruebas sugeridas (de su lista)

| Prueba de su documento | Qué esperar de Inventario |
| --- | --- |
| Última unidad, dos pedidos a la vez | Uno recibe `201` y el otro `409 Stock insuficiente` |
| El pago falla y se libera la reserva | `POST /liberacion` → `201` y el stock vuelve |
| El webhook confirma el pago una sola vez | No se llama a Inventario; la reserva sigue `PENDIENTE` |
| Reintento / idempotencia | La misma reserva o liberación (mismo `id_movimiento`) y el stock no cambia |
| El pedido expira y se libera | Igual que el fallo de pago |

Para probar en Neon, conviene usar ids de pedido reales de `ecom_pedido`.

Los ids desde 900001 ya los ocupa el historial de prueba de Inventario: no usarlos.
