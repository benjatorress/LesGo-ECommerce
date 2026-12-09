# LesGo E-Commerce — Agent Guide

## What this is
Microservice project of the LesGo e-commerce. We (@LesGo-ECommerce) are in charge
of the **ecommerce** aspect of the business. This is the **only module in this
repository that agents may edit**: backend, frontend, docker-compose and ecommerce
docs. Other microservices (inventario/reservas, CRM, auth validator, etc.) belong
to other agents/teams — do not modify their code or schemas from here.

## Repo layout
- `backend/` — Node/Express 5 (ESM) REST API. Owns catalog, cart, orders, payments
  (Stripe), complaints, inventory integration.
- `frontend/` — React 19 + Vite + TypeScript. Owns catalog/checkout/cart UI.
- `docker-compose.yml` — backend (:5000) + frontend (:8080).
- `docs/` — plans, handoff notes, sprint docs.

## Token-saving protocol (follow this before doing anything else)
- This file is the entry point; read it fully, then follow its pointers — don't
  re-read it.
- Before answering codebase/architecture questions: check the **graphify** knowledge
  base at `graphify-out/graph.json`.
- If the graph is missing or stale: run `graphify --update` (rebuild after any code
  change) before continuing.
- Prefer graph queries over reading raw source files to save tokens.

## graphify
- Check `graphify-out/graph.json` before answering codebase questions; rebuild after code changes: `graphify --update`.

## Other AGENTS.md files
- This module may have nested `AGENTS.md` files (e.g. per subproject). When working
  inside a subdirectory, read the closest one first and follow it.

## Sibling modules (read-only from here)
- `CRM-SisT2/` — CRM (clients, interactions, follow-ups). See its `AGENTS.md`.
- `Proyecto-SI-2-inv/` — Inventario (product master, stock). See its `AGENTS.md`.
- Other modules (RRHH, Logística, Compras, etc.) are not in this workspace.

## Skills — which one to use (load via `skill` tool when the task matches)
| Situation | Skill to load |
|---|---|
| Any bug, failing test, unexpected behavior | `systematic-debugging` |
| Multi-step implementation before touching code | `writing-plans` |
| Frontend UI design / polish / critique | `impeccable` or `emil-design-eng` |
| UI review against design/a11y guidelines | `web-design-guidelines` |
| Stress-test / break the UI with worst-case data | `break-ui` |
| React/Next performance work | `vercel-react-best-practices` |
| Browser tasks (open/inspect pages) | `browser` |
| Codebase architecture questions | `graphify` |
| Unsure which skill fits the task | `find-skills` |

Do **not** load a skill unless the task actually matches; loading an unused skill
wastes context tokens.

## Tools quick reference
- Backend: `npm test` (node:test), `npm run check`, `npm run dev`.
- Frontend: `npm run build`, `npm run lint`, `npm test` (vitest).
- Infra: `docker compose up` (backend :5000, frontend :8080).

## DB
Backend `.env`: ORDER_REPOSITORY=postgres, DB_ACCESS_ENABLED=true. DB creds in backend/.env (from frontend/.env). Tables: inventario.inv_producto, ecommerce_ventas.ecom_venta.

## Key files
- backend/config/db.js — pg Pool
- backend/repositories/cartRepository.js — joins inventario.inv_producto
- backend/.env.example — config template
