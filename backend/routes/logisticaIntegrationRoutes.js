// backend/routes/logisticaIntegrationRoutes.js
//
// API de integración que Ventas expone para Logística (pull). Vive bajo un
// prefijo propio y con token de servicio: NO se reutiliza /api/pedidos, que es
// la API de clientes y exige sesión de cliente.
import express from 'express';
import { requireServiceToken } from '../services/serviceAuth.js';
import {
  getPedidosPagados,
  getPedidoPagadoDetalle
} from '../controllers/logisticaOrdersController.js';

const router = express.Router();

router.use(requireServiceToken);

// 1. Listado de pedidos pagados (polling incremental con ?desde=)
router.get('/pedidos', getPedidosPagados);

// 2. Detalle de un pedido con productos
router.get('/pedidos/:id_pedido', getPedidoPagadoDetalle);

export default router;
