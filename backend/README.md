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
