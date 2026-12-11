// backend/routes/finanzasIntegrationRoutes.js
//
// API de integración que Ventas expone para Finanzas. Vive bajo un prefijo
// propio y con token de servicio. NO se reutiliza /api/pedidos, que exige
// sesión de cliente.
import express from 'express';
import { requireServiceTokenFor } from '../services/serviceAuth.js';
import {
  getVentaValidacion,
  confirmarPagoTransferencia
} from '../controllers/finanzasIntegrationController.js';

const router = express.Router();

router.use(requireServiceTokenFor(
  (req) => req.app.locals.finanzasIntegrationApiKey,
  'Finanzas'
));

// Validación de la venta antes de registrar un cobro.
router.get('/:id_venta', getVentaValidacion);

// Confirmación manual de un pago por transferencia (mismo guard de servicio).
router.post('/:id_venta/confirmar-pago', confirmarPagoTransferencia);

export default router;
