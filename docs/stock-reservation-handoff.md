# Stock reservation / decrement — handoff document

> **Status (2026-12-07): resolved.** Inventory already implements the reservation
> API we needed: no new contract, no migration, no new tables on either side.
> The official response is [`docs/respuesta-ecommerce-reservas.md`](respuesta-ecommerce-reservas.md).
> The E-Commerce implementation plan is
> [`docs/plans/2026-12-07-validacion-inventario-pagos.md`](plans/2026-12-07-validacion-inventario-pagos.md).
> The former Inventory-side handoff
> ([`docs/plans/2026-12-07-plan-equipo-inventario-reservas.md`](plans/2026-12-07-plan-equipo-inventario-reservas.md))
> is closed.
>
> This document is kept as the problem statement: what was broken, what the
> race was, and how it is now solved.

## 1. Original flow (before the fix)

- Stock was read from `inventario.inv_stock_bodega` as
  `GREATEST(SUM(cantidad_disponible) - SUM(cantidad_reservada), 0)`.
  **This was wrong:** reserving already moves units from `cantidad_disponible`
  to `cantidad_reservada`, so subtracting both counted reserved units twice.
- `orderService.resolveLines` called `inventory.get(id)` per line and rejected
  with `409` when `quantity > product.stock`.
- The order was then inserted into `ecommerce_ventas.ecom_pedido` and
  `ecom_detalle_pedido` **without** reserving or decrementing stock.
- `INVENTORY_MOVEMENT_MODE` defaulted to `disabled`, so even after a payment was
  confirmed, `stripeWebhookService` did not call `registerEgress` and stock was
  never reduced.
- The frontend and `refreshCartStock` were UX guards only: they re-read stock
  and auto-adjust quantities, but they could not make stock authoritative under
  concurrency.

## 2. The race

- Two concurrent orders could both pass the read-then-check in `resolveLines`
  and oversell the last unit, because nothing locked the row between the read
  and the insert.
- A failed, expired, or abandoned payment released nothing, because nothing was
  reserved in the first place.
- A paid order never reduced stock while `INVENTORY_MOVEMENT_MODE=disabled`, so
  the catalog kept showing units that were already sold.

## 3. How it is solved now

Inventory owns the stock and exposes a reservation API. The E-Commerce only
consumes it; it never writes to `inventario.*`.

| Step | Call | Effect |
|---|---|---|
| Order created (`POST /api/pedidos`) | `POST {INVENTORY}/api/v1/movimientos/reserva` with `{ id_pedido, lineas }` | All-or-nothing reserve; `cantidad_disponible -= n`; reservation `PENDIENTE` |
| Stripe session (`POST /api/pagos/stripe/session`) | `GET {INVENTORY}/api/v1/reservas?id_pedido=` | Verify the reservation is still `PENDIENTE`; re-reserve only if missing |
| Payment confirmed (`checkout.session.completed`) | none | Reservation stays `PENDIENTE` until Logística dispatches |
| Session expired / async payment failed | `POST {INVENTORY}/api/v1/movimientos/liberacion` with `{ id_pedido }` | `cantidad_disponible += n`; reservation `ANULADO` |
| Customer returns to the storefront cancelling (`POST /api/pagos/stripe/session/:id/cancel`) | expire the Stripe session, then `POST {INVENTORY}/api/v1/movimientos/liberacion` | Payment `cancelada`, order `Cancelado`; `cantidad_disponible += n`; reservation `ANULADO` |
| Logistics dispatches | outside the E-Commerce | Reservation `COMPLETADO`; stock was already discounted at reserve time |

Key properties:

1. **Reserve at order creation, not at payment.** Prevents charging without stock.
2. **The order must exist first.** Inventory keys the reservation by `id_pedido`,
   so the flow is insert order → reserve. On `409` (no stock) the just-created
   order is discarded; on `503`/timeout it is kept so the retry with the same
   `Idempotency-Key` re-attempts the reserve idempotently.
3. **Idempotent by `id_pedido`.** Retries and webhook replays never double-count.
   A released order cannot be re-reserved: the E-Commerce must create a new order.
4. **No TTL in Inventory.** Release is our responsibility. If the release call
   fails, the webhook returns `500` so Stripe retries it.
5. **Stock shown is `SUM(cantidad_disponible)` only.** Never subtract
   `cantidad_reservada` again.
6. **No egress on paid.** `registerEgress` was removed from the paid webhook; the
   only call that discounts stock is the reservation.
7. **`INVENTORY_MOVEMENT_MODE=postgres` no longer exists.** Modes are
   `disabled` (dev), `mock` (dev/test) and `http` (production).

## 4. Files that change

- `backend/services/orderService.js` — reserve after `orders.create`, discard on
  `409`, keep on `503`.
- `backend/repositories/orderRepository.js` — new `discard(idPedido)` in the mock
  and the adapter list.
- `backend/repositories/postgresOrderRepository.js` — `discard` deletes outbox,
  detail and order in one transaction.
- `backend/services/inventoryMovementService.js` — `reserve`, `release`,
  `getReservation`; error mapping from Inventory's `statusCode`/`message`.
- `backend/services/stripeWebhookService.js` — remove the paid egress; release on
  `checkout.session.expired` and `checkout.session.async_payment_failed`.
- `backend/controllers/pagosController.js` — check the reservation state before
  opening a Stripe session; `409` for released/expired orders.
- `backend/services/paymentService.js` — `expires_at` = 30 min.
- `backend/services/inventoryService.js` and
  `backend/repositories/cartRepository.js` — stock formula fix.
- `backend/lib/errors.js` — propagate `details`.
- `frontend/src/services/http.ts` — `ApiError` with `code`/`details`.
- `frontend/src/components/StockValidationModal.tsx` — blocking modal for
  `STOCK_UNAVAILABLE`.

## 5. Tests

- Last unit: two concurrent orders, only one succeeds.
- Reservation `409`: order is discarded, response is `409 STOCK_UNAVAILABLE`
  with per-line detail.
- Reservation `503`: order is kept; retry with the same key reserves and returns
  the same `id_pedido`.
- Paid webhook does not touch stock.
- Expired / async-failed webhook releases exactly once (replays are idempotent).
- Release failure returns `500` so Stripe retries.
- Released order cannot be paid: `409 ORDER_RESERVATION_RELEASED`.
- Stock queries contain no `cantidad_reservada`.
- Stripe session `expires_at` is ~30 minutes.

## 6. Notes and known debt

- The frontend stock refresh and the `409` handling remain useful as UX, but
  they are not authoritative.
- **Card cancellation is resolved.** When the customer backs out of Stripe
  Checkout, `cancel_url` returns to `?view=checkout&pago=cancelado&session_id=...`.
  The frontend calls `POST /api/pagos/stripe/session/:id/cancel`, which expires
  the Stripe session, marks the payment `cancelada`, sets the order to `Cancelado`
  and releases the reservation. The `checkout.session.expired` webhook is the
  safety net for a closed tab or the back button, and skips release if the payment
  is already `cancelada` (no double release). The remaining debt is **only** about
  bank transfers now.
- **Bank transfers hold stock with no expiry.** A `transferencia` order reserves
  at creation but has no webhook or cancel endpoint. Debt: add
  `POST /api/pedidos/:id/cancelar` (calls `release`) or a job that releases
  unpaid transfers after N days.
- **Orphan `PENDIENTE` reservations.** Inventory never expires them; if Stripe
  stops retrying, reconciliation between both teams is required.
- **The `409` kind is inferred from the message text.** Stock vs. released is
  distinguished by `/cancelad|liberad/i`. Still fail-closed, but a stable `code`
  in Inventory's error body would make it robust.
