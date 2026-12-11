#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ECOMMERCE_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

# Keep this runner isolated from the real .env files and any exported credentials.
unset DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD DATABASE_URL DB_ACCESS_ENABLED
unset PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
unset ORDER_REPOSITORY PAYMENT_REPOSITORY PAYMENT_MODE STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET
unset INVENTORY_MODE INVENTORY_API_URL INVENTORY_API_TOKEN
unset INVENTORY_MOVEMENT_MODE INVENTORY_MOVEMENT_API_URL
unset CRM_API_URL CRM_API_TOKEN AUTH_VALIDATOR_URL LOGISTICA_API_URL LOGISTICA_MODE LOGISTICA_ORDERS_MODE
export NODE_ENV=test

printf '%s\n' 'E-Commerce simulated E2E: mocked dependencies only; no database writes or live API calls.'

(
  cd "${ECOMMERCE_DIR}/backend"
  node --test \
    test/orders.test.js \
    test/payments.test.js \
    test/logisticaClient.test.js \
    test/logisticaIntegration.test.js
)

(
  cd "${ECOMMERCE_DIR}/frontend"
  npm test -- --run \
    src/catalog-inventario.test.tsx \
    src/checkout-success.test.tsx \
    src/checkout-cancelacion.test.tsx \
    src/components/OrderDetailModal.test.tsx \
    src/components/OrderStatusBadge.test.tsx
  npm test -- --run \
    src/checkout-stripe.test.tsx \
    -t 'crea el pedido, abre la sesión de Stripe y redirige sin vaciar el carrito'
)

printf '%s\n' 'Simulated E2E completed successfully.'
